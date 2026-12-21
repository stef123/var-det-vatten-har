/**
 * viewer.js — Bildvisare i helskärm med egen zoom och panorering.
 *
 * Nyp för att zooma (bara bilden, inte hela sidan), dra för att flytta,
 * dubbeltryck för att zooma in/ut, svep åt sidan för nästa/föregående bild.
 * På dator: mushjul, dra, piltangenter, + och −, 0 = passa in, Esc = stäng.
 * Högupplöst version laddas när man zoomar in (om en sådan finns).
 *
 * items: [{ src, zoom?, cap, org, lic, page }]
 */

const MAX = 8;
let dlg = null;
let st = null; // tillstånd för den öppna visningen
let active = 0; // antal fingrar/pekare på bilden just nu

function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function build() {
  dlg = el('dialog', 'viewer');
  dlg.setAttribute('aria-label', 'Bildvisare');
  dlg.innerHTML = `
    <div class="viewer-top">
      <span class="viewer-count" aria-live="polite"></span>
      <div class="viewer-tools">
        <button type="button" class="viewer-btn" data-v="out" aria-label="Zooma ut">−</button>
        <button type="button" class="viewer-btn" data-v="in" aria-label="Zooma in">+</button>
        <button type="button" class="viewer-btn" data-v="fit" aria-label="Passa in bilden">⤢</button>
        <button type="button" class="viewer-btn viewer-close" data-v="close" aria-label="Stäng">✕</button>
      </div>
    </div>
    <div class="viewer-stage" tabindex="0" aria-label="Bild. Nyp eller dubbeltryck för att zooma.">
      <img class="viewer-img" alt="" draggable="false">
      <span class="viewer-loading" hidden>Laddar högupplöst …</span>
    </div>
    <button type="button" class="viewer-nav viewer-prev" data-v="prev" aria-label="Föregående bild">‹</button>
    <button type="button" class="viewer-nav viewer-next" data-v="next" aria-label="Nästa bild">›</button>
    <div class="viewer-cap"></div>`;
  document.body.appendChild(dlg);

  dlg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    const v = b.dataset.v;
    if (v === 'close') dlg.close();
    else if (v === 'prev') go(-1);
    else if (v === 'next') go(1);
    else if (v === 'in') zoomAtCenter(1.6);
    else if (v === 'out') zoomAtCenter(1 / 1.6);
    else if (v === 'fit') fit();
  });
  dlg.addEventListener('close', () => { document.documentElement.classList.remove('viewer-open'); st = null; });
  dlg.addEventListener('keydown', (e) => {
    if (!st) return;
    if (e.key === 'ArrowLeft' && st.s <= st.fit * 1.01) { go(-1); e.preventDefault(); }
    else if (e.key === 'ArrowRight' && st.s <= st.fit * 1.01) { go(1); e.preventDefault(); }
    else if (e.key === '+' || e.key === '=') { zoomAtCenter(1.4); e.preventDefault(); }
    else if (e.key === '-') { zoomAtCenter(1 / 1.4); e.preventDefault(); }
    else if (e.key === '0') { fit(); e.preventDefault(); }
  });
  // Safari: stoppa sidans egen nyp-zoom medan visaren är öppen.
  for (const ev of ['gesturestart', 'gesturechange']) dlg.addEventListener(ev, (e) => e.preventDefault());

  const stage = dlg.querySelector('.viewer-stage');
  const pts = new Map();
  let start = null;
  let lastTap = 0;

  stage.addEventListener('pointerdown', (e) => {
    if (!st) return;
    try { stage.setPointerCapture(e.pointerId); } catch { /* syntetiska händelser */ }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    active = pts.size;
    start = snapshot(pts);
  });
  stage.addEventListener('pointermove', (e) => {
    if (!st || !pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = snapshot(pts);
    if (!start || now.n !== start.n) { start = now; return; }
    if (now.n === 2) {
      // Nyp: punkten under fingrarnas mittpunkt följer med fingrarna.
      const ns = Math.max(st.fit * 0.8, Math.min(st.fit * MAX, start.s * (now.d / start.d)));
      const ix = (start.mx - start.ox - start.tx) / start.s;
      const iy = (start.my - start.oy - start.ty) / start.s;
      st.s = ns;
      st.tx = now.mx - now.ox - ix * ns;
      st.ty = now.my - now.oy - iy * ns;
      maybeHiRes();
      clamp();
      render();
    } else if (now.n === 1 && st.s > st.fit * 1.01) {
      st.tx = start.tx + (now.mx - start.mx);
      st.ty = start.ty + (now.my - start.my);
      clamp();
      render();
    } else if (now.n === 1) {
      st.swipe = now.mx - start.mx; // svep vid passformad bild
      render();
    }
  });
  const end = (e) => {
    if (!st || !pts.has(e.pointerId)) return;
    const was = snapshot(pts);
    pts.delete(e.pointerId);
    active = pts.size;
    if (!active && st.pendingHi) { applyHi(st.pendingHi); st.pendingHi = null; }
    if (was.n === 1 && start && start.n === 1) {
      const moved = Math.hypot(was.mx - start.mx, was.my - start.my);
      if (st.s <= st.fit * 1.01 && Math.abs(st.swipe || 0) > 60) {
        const dir = st.swipe < 0 ? 1 : -1;
        st.swipe = 0;
        go(dir);
        start = null;
        return;
      }
      st.swipe = 0;
      if (moved < 10) {
        const t = Date.now();
        if (t - lastTap < 320) {
          const r = stage.getBoundingClientRect();
          if (st.s > st.fit * 1.05) fit();
          else zoomAt(was.mx - r.left, was.my - r.top, st.fit * 2.5);
          lastTap = 0;
        } else lastTap = t;
      }
      render();
    }
    start = snapshot(pts);
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('wheel', (e) => {
    if (!st) return;
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, st.s * Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });
  window.addEventListener('resize', () => { if (st) fit(); });
}

function snapshot(pts) {
  const p = [...pts.values()];
  const n = p.length;
  if (!n) return { n: 0 };
  const stage = dlg.querySelector('.viewer-stage').getBoundingClientRect();
  const mx = p.reduce((a, b) => a + b.x, 0) / n;
  const my = p.reduce((a, b) => a + b.y, 0) / n;
  const d = n > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 1;
  return { n, mx, my, d, s: st ? st.s : 1, tx: st ? st.tx : 0, ty: st ? st.ty : 0, ox: stage.left, oy: stage.top };
}

/** Zooma kring punkt (px, py) i scenens koordinater. */
function zoomAt(px, py, ns) {
  const s = Math.max(st.fit * 0.8, Math.min(st.fit * MAX, ns));
  st.tx = px - ((px - st.tx) * s) / st.s;
  st.ty = py - ((py - st.ty) * s) / st.s;
  st.s = s;
  maybeHiRes();
  clamp();
  render();
}

function zoomAtCenter(k) {
  const r = dlg.querySelector('.viewer-stage').getBoundingClientRect();
  zoomAt(r.width / 2, r.height / 2, st.s * k);
}

/** Håll bilden inom scenen (eller centrerad om den är mindre). */
function clamp() {
  const r = dlg.querySelector('.viewer-stage').getBoundingClientRect();
  const w = st.w * st.s;
  const h = st.h * st.s;
  st.tx = w <= r.width ? (r.width - w) / 2 : Math.min(0, Math.max(r.width - w, st.tx));
  st.ty = h <= r.height ? (r.height - h) / 2 : Math.min(0, Math.max(r.height - h, st.ty));
}

function fit() {
  if (!st || !st.w) return;
  const r = dlg.querySelector('.viewer-stage').getBoundingClientRect();
  st.fit = Math.min(r.width / st.w, r.height / st.h);
  st.s = st.fit;
  clamp();
  render();
}

function render() {
  const img = dlg.querySelector('.viewer-img');
  const sw = st.s <= st.fit * 1.01 ? st.swipe || 0 : 0;
  img.style.transform = `translate(${st.tx + sw}px, ${st.ty}px) scale(${st.s})`;
  dlg.classList.toggle('is-zoomed', st.s > st.fit * 1.05);
}

/** Byt till högupplöst bild när man zoomat in förbi skärmens upplösning. */
function maybeHiRes() {
  const it = st.items[st.i];
  if (!it.zoom || it.zoom === it.src || st.hi) return;
  if (st.s * (window.devicePixelRatio || 1) < 1.2) return;
  st.hi = true;
  const img = dlg.querySelector('.viewer-img');
  const load = dlg.querySelector('.viewer-loading');
  const want = st.i;
  load.hidden = false;
  const pre = new Image();
  pre.onload = () => {
    load.hidden = true;
    if (!st || st.i !== want) return;
    if (active) st.pendingHi = pre; // byt först när fingrarna släppt
    else applyHi(pre);
  };
  pre.onerror = () => { load.hidden = true; };
  pre.src = it.zoom;
}

function applyHi(pre) {
  const img = dlg.querySelector('.viewer-img');
  const k = st.w / pre.naturalWidth; // behåll samma storlek på skärmen
  img.src = pre.src;
  st.w = pre.naturalWidth;
  st.h = pre.naturalHeight;
  st.s *= k;
  st.fit *= k;
  img.style.width = `${st.w}px`;
  img.style.height = `${st.h}px`;
  render();
}

function show(i) {
  const it = st.items[i];
  st.i = i;
  st.hi = false;
  st.pendingHi = null;
  st.swipe = 0;
  const img = dlg.querySelector('.viewer-img');
  img.style.transform = '';
  img.alt = it.cap || '';
  st.w = 0;
  img.onload = () => {
    if (!st || st.i !== i || st.w) return;
    st.w = img.naturalWidth;
    st.h = img.naturalHeight;
    img.style.width = `${st.w}px`;
    img.style.height = `${st.h}px`;
    fit();
  };
  img.src = it.src;
  const n = st.items.length;
  dlg.querySelector('.viewer-count').textContent = n > 1 ? `${i + 1} / ${n}` : '';
  dlg.querySelector('.viewer-prev').hidden = n < 2;
  dlg.querySelector('.viewer-next').hidden = n < 2;
  const page = it.page ? ` · <a href="${esc(it.page)}" target="_blank" rel="noopener">Visa i arkivet</a>` : '';
  const orig = it.zoom ? ` · <a href="${esc(it.zoom)}" target="_blank" rel="noopener">Original</a>` : '';
  dlg.querySelector('.viewer-cap').innerHTML = `<p>${esc(it.cap)}</p><p class="viewer-meta">${esc(it.org || '')}${it.lic ? ` · ${esc(it.lic)}` : ''}${page}${orig}</p>`;
}

function go(d) {
  if (!st || st.items.length < 2) return;
  show((st.i + d + st.items.length) % st.items.length);
}

export function openViewer(items, index = 0) {
  if (!items.length) return;
  if (!dlg) build();
  st = { items, i: 0, s: 1, fit: 1, tx: 0, ty: 0, w: 0, h: 0 };
  document.documentElement.classList.add('viewer-open');
  if (dlg.showModal) dlg.showModal();
  else dlg.setAttribute('open', '');
  show(Math.max(0, Math.min(items.length - 1, index)));
  dlg.querySelector('.viewer-stage').focus({ preventScroll: true });
}
