/**
 * model-viewer.js — Helskärmsvisare för 3D-skanningar av runstenar och hällristningar.
 *
 * STL (Runverket): hämtas och förenklas i en bakgrundstråd (mesh-worker.js).
 * GLB (SHFA): laddas med three.js GLTFLoader; kan visas utan färg.
 *
 * Ljuset är poängen: ett lågt "släpljus" från sidan får inhuggningarna att
 * framträda, som när runologer läser en sten med ficklampa. Ljusets riktning
 * styrs med ett reglage; "Jämnt ljus" visar formen utan skuggor.
 *
 * Styrning: dra = vrid, nyp/mushjul = zooma, två fingrar = flytta,
 * dubbeltryck = tillbaka. Ritar bara när något ändras.
 */

const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';
const GLTF_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/GLTFLoader.js';

const isTouch = () => matchMedia('(pointer: coarse)').matches;
/** Största GLB som laddas (hela filen hamnar i minnet). */
export const GLB_MAX_MB = () => (isTouch() ? 120 : 400);

let dlg = null;
let st = null;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function build() {
  dlg = document.createElement('dialog');
  dlg.className = 'viewer m3d';
  dlg.setAttribute('aria-label', '3D-visare');
  dlg.innerHTML = `
    <div class="viewer-top">
      <span class="viewer-count m3d-title"></span>
      <div class="viewer-tools">
        <button type="button" class="viewer-btn" data-v="flip" aria-label="Vänd modellen">⟲</button>
        <button type="button" class="viewer-btn" data-v="reset" aria-label="Tillbaka till start">⤢</button>
        <button type="button" class="viewer-btn viewer-close" data-v="close" aria-label="Stäng">✕</button>
      </div>
    </div>
    <div class="viewer-stage m3d-stage" tabindex="0" aria-label="3D-modell. Dra för att vrida, nyp för att zooma.">
      <canvas class="m3d-canvas"></canvas>
      <div class="m3d-status" role="status" aria-live="polite">
        <p class="m3d-msg"></p>
        <div class="m3d-bar" hidden><span></span></div>
        <button type="button" class="btn m3d-cancel" data-v="close">Avbryt</button>
      </div>
    </div>
    <div class="viewer-cap m3d-cap">
      <div class="m3d-light">
        <label for="m3d-az">Ljusets riktning</label>
        <input id="m3d-az" type="range" min="0" max="360" step="1" value="300">
        <div class="m3d-modes">
          <button type="button" class="chipbtn" data-v="rake" aria-pressed="true">Släpljus</button>
          <button type="button" class="chipbtn" data-v="even" aria-pressed="false">Jämnt ljus</button>
          <button type="button" class="chipbtn" data-v="grey" aria-pressed="false" hidden>Utan färg</button>
          <button type="button" class="chipbtn m3d-landbtn" data-v="land" aria-pressed="false" hidden>I landskapet</button>
        </div>
        <div class="m3d-modes m3d-years" hidden>
          <button type="button" class="chipbtn" data-v="then" aria-pressed="true">När stenen restes</button>
          <button type="button" class="chipbtn" data-v="now" aria-pressed="false">Idag</button>
        </div>
        <p class="m3d-landinfo" hidden></p>
      </div>
      <p class="viewer-meta m3d-meta"></p>
    </div>`;
  document.body.appendChild(dlg);

  dlg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b || !st) return;
    const v = b.dataset.v;
    if (v === 'close') dlg.close();
    else if (v === 'reset') resetView();
    else if (v === 'flip') { st.flip = !st.flip; resetView(); }
    else if (v === 'rake' || v === 'even') setLightMode(v);
    else if (v === 'grey') toggleGrey(b);
    else if (v === 'land') toggleLand();
    else if (v === 'then' || v === 'now') setYear(v);
  });
  dlg.querySelector('#m3d-az').addEventListener('input', (e) => {
    if (!st) return;
    st.az = Number(e.target.value);
    placeLight();
    draw();
  });
  dlg.addEventListener('close', teardown);
  for (const ev of ['gesturestart', 'gesturechange']) dlg.addEventListener(ev, (e) => e.preventDefault());
  dlg.addEventListener('keydown', (e) => {
    if (!st || !st.group) return;
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'ArrowRight') { rotate((k === 'ArrowLeft' ? -1 : 1) * 0.15, 0); e.preventDefault(); }
    else if (k === 'ArrowUp' || k === 'ArrowDown') { rotate(0, (k === 'ArrowUp' ? -1 : 1) * 0.15); e.preventDefault(); }
    else if (k === '+' || k === '=') { zoom(0.85); e.preventDefault(); }
    else if (k === '-') { zoom(1 / 0.85); e.preventDefault(); }
    else if (k === '0') { resetView(); e.preventDefault(); }
  });
  setupGestures(dlg.querySelector('.m3d-stage'));
  window.addEventListener('resize', () => { if (st && st.renderer) { fitRenderer(); draw(); } });
}

function setupGestures(stage) {
  const pts = new Map();
  let prev = null;
  let lastTap = 0;
  const snap = () => {
    const p = [...pts.values()];
    if (!p.length) return null;
    const mx = p.reduce((a, b) => a + b.x, 0) / p.length;
    const my = p.reduce((a, b) => a + b.y, 0) / p.length;
    const d = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
    return { n: p.length, mx, my, d };
  };
  stage.addEventListener('pointerdown', (e) => {
    if (!st || !st.group) return;
    try { stage.setPointerCapture(e.pointerId); } catch { /* syntetiska händelser */ }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    prev = snap();
    if (pts.size === 1) {
      const t = Date.now();
      if (t - lastTap < 300) { resetView(); lastTap = 0; } else lastTap = t;
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!st || !st.group || !pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = snap();
    if (!prev || now.n !== prev.n) { prev = now; return; }
    const h = stage.clientHeight || 1;
    if (now.n === 1) {
      rotate(((now.mx - prev.mx) / h) * 3, ((now.my - prev.my) / h) * 3);
    } else {
      if (prev.d > 0 && now.d > 0) zoom(prev.d / now.d);
      pan((now.mx - prev.mx) / h, (now.my - prev.my) / h);
    }
    prev = now;
  });
  const end = (e) => { pts.delete(e.pointerId); prev = snap(); };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('wheel', (e) => {
    if (!st || !st.group) return;
    e.preventDefault();
    zoom(Math.exp(e.deltaY * 0.0012));
  }, { passive: false });
}

function rotate(dx, dy) {
  if (st.view === 'land') {
    st.orbit.az -= dx;
    st.orbit.tilt = Math.min(1.45, Math.max(0.03, st.orbit.tilt + dy * 0.6));
    placeLandCam();
    draw();
    return;
  }
  const T = st.THREE;
  const qx = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), dx);
  const qy = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), dy);
  st.group.quaternion.premultiply(qx).premultiply(qy);
  draw();
}

function zoom(k) {
  if (st.view === 'land') {
    st.orbit.r = Math.min(st.land.size * 0.7, Math.max(2.5, st.orbit.r * k));
    placeLandCam();
    draw();
    return;
  }
  st.dist = Math.min(12, Math.max(0.25, st.dist * k));
  st.camera.position.z = st.dist;
  draw();
}

function pan(dx, dy) {
  if (st.view === 'land') return;
  const s = st.dist * 0.8;
  st.group.position.x += dx * s;
  st.group.position.y -= dy * s;
  draw();
}

function resetView() {
  if (!st || !st.group) return;
  if (st.view === 'land') { st.orbit = landStart(); placeLandCam(); draw(); return; }
  st.group.quaternion.identity();
  if (st.flip) st.group.quaternion.setFromAxisAngle(new st.THREE.Vector3(0, 1, 0), Math.PI);
  st.group.position.set(0, 0, 0);
  st.dist = st.fitDist;
  st.camera.position.set(0, 0, st.dist);
  draw();
}

function setLightMode(mode) {
  st.mode = mode;
  for (const b of dlg.querySelectorAll('[data-v="rake"],[data-v="even"]')) b.setAttribute('aria-pressed', String(b.dataset.v === mode));
  placeLight();
  draw();
}

/** Ljuset sitter fast mot kameran: reglaget vrider det runt bildens mitt. */
function placeLight() {
  if (st.view === 'land' && st.land) {
    st.light.intensity = 0;
    st.hemi.intensity = 0;
    st.land.setSun((st.az + 90) % 360, st.mode === 'rake' ? 14 : 40);
    return;
  }
  const elev = st.mode === 'rake' ? 12 : 55;
  const a = (st.az * Math.PI) / 180, e = (elev * Math.PI) / 180;
  st.light.position.set(Math.cos(a) * Math.cos(e), Math.sin(a) * Math.cos(e), Math.sin(e)).multiplyScalar(10);
  st.light.intensity = st.mode === 'rake' ? 3.2 : 2.0;
  st.hemi.intensity = st.mode === 'rake' ? 0.35 : 0.9;
}

function toggleGrey(btn) {
  st.grey = !st.grey;
  btn.setAttribute('aria-pressed', String(st.grey));
  st.group.traverse((o) => {
    if (!o.isMesh) return;
    if (!o.userData.orig) o.userData.orig = o.material;
    o.material = st.grey ? st.stone : o.userData.orig;
  });
  draw();
}

/* ── Stenen i landskapet ──────────────────────────────────────────── */

function landStart() {
  const H = st.land ? st.land.heightM : 2;
  return { az: 0.6, tilt: 0.18, r: Math.max(7, H * 4) };
}

function placeLandCam() {
  const o = st.orbit;
  const cy = st.land.heightM * 0.5;
  st.camera.position.set(Math.sin(o.az) * Math.cos(o.tilt) * o.r, cy + Math.sin(o.tilt) * o.r, Math.cos(o.az) * Math.cos(o.tilt) * o.r);
  st.camera.lookAt(0, cy, 0);
}

async function toggleLand() {
  const mine = st;
  const btn = dlg.querySelector('[data-v="land"]');
  if (st.view === 'land') {
    st.view = 'stone';
    btn.setAttribute('aria-pressed', 'false');
    st.land.group.visible = false;
    st.group.visible = true;
    st.scene.background = null;
    st.scene.fog = null;
    st.renderer.setClearColor(0x111614);
    st.camera.near = 0.01;
    st.camera.far = 100;
    st.camera.updateProjectionMatrix();
    dlg.querySelector('.m3d-years').hidden = true;
    dlg.querySelector('.m3d-landinfo').hidden = true;
    dlg.querySelector('label[for="m3d-az"]').textContent = 'Ljusets riktning';
    st.camera.position.set(0, 0, st.dist);
    st.camera.lookAt(0, 0, 0);
    placeLight();
    draw();
    return;
  }
  btn.setAttribute('aria-pressed', 'true');
  if (!st.land) {
    status('Bygger landskapet kring fyndplatsen …', null);
    try {
      const { buildLandscape } = await import('./stone-scene.js');
      const mesh = st.group.children[0];
      const land = await buildLandscape(st.THREE, { site: st.item.site, stoneGeo: mesh.geometry, stoneMat: st.stone, heightM: st.heightM });
      if (st !== mine) return;
      st.land = land;
      st.scene.add(land.group);
    } catch {
      if (st !== mine) return;
      btn.setAttribute('aria-pressed', 'false');
      status('Kunde inte hämta terrängen just nu.', null, { error: true });
      setTimeout(() => { if (st === mine) status(null); }, 2500);
      return;
    }
    status(null);
  }
  st.view = 'land';
  st.land.group.visible = true;
  st.group.visible = false;
  st.scene.background = new st.THREE.Color(0xdfe7ea);
  st.scene.fog = new st.THREE.Fog(0xdfe7ea, st.land.size * 0.18, st.land.size * 0.48);
  st.camera.near = 0.1;
  st.camera.far = 5000;
  st.camera.updateProjectionMatrix();
  st.orbit = landStart();
  placeLandCam();
  dlg.querySelector('.m3d-years').hidden = !st.item.site.bp;
  dlg.querySelector('.m3d-landinfo').hidden = false;
  dlg.querySelector('label[for="m3d-az"]').textContent = 'Solens riktning';
  placeLight();
  await setYear(st.item.site.bp ? (st.year || 'then') : 'now');
}

async function setYear(which) {
  const mine = st;
  st.year = which;
  for (const b of dlg.querySelectorAll('[data-v="then"],[data-v="now"]')) b.setAttribute('aria-pressed', String(b.dataset.v === which));
  const site = st.item.site;
  const bp = which === 'then' ? site.bp : 0;
  const info = dlg.querySelector('.m3d-landinfo');
  info.textContent = 'Hämtar vattennivån ur SGU:s strandförskjutningsmodell …';
  st.water = st.water || {};
  let w = st.water[bp];
  if (!w) {
    try {
      const { waterLevelAt } = await import('./stone-scene.js');
      w = await waterLevelAt(site, bp);
    } catch {
      w = { status: 'error' };
    }
    if (st !== mine) return;
    if (w.status === 'ok') st.water[bp] = w;
  }
  if (st !== mine || st.year !== which) return;
  const H = st.heightM.toLocaleString('sv-SE', { maximumFractionDigits: 1 });
  const when = which === 'then' ? `${site.yearText} (mitten av runtextdatabasens datering ${site.span})` : 'idag';
  const tail = ` Skanningen är ${H} m hög (ibland bara den ristade delen av stenen), i verklig skala bredvid en människa på 1,75 m. Markytan: grov höjdmodell (10–30 m), ingen överhöjning. Stenens riktning i landskapet är okänd${site.moved ? '; den står i dag på en annan plats' : ''}.`;
  if (w.status !== 'ok') {
    st.land.setWater(null);
    info.textContent = `Vattennivån kunde inte hämtas just nu.${tail}`;
  } else {
    const e = w.est;
    const lvl = e.basis === 'all_land' ? null : e.level;
    st.land.setWater(lvl, e.delta);
    const g = st.land.ground;
    let txt;
    if (e.basis === 'all_land') txt = `Inget hav inom ca 5 km ${when}, enligt SGU.`;
    else if (e.basis === 'all_water') txt = `Hela trakten låg under vatten ${when} enligt SGU – stämmer dåligt med att en sten stod här; dateringen eller modellen kan vara osäker.`;
    else {
      const d = Math.round(g - e.level);
      txt = `Vattennivå ${when}: ca ${Math.round(e.level)} m ö.h. ± ${Math.round(e.delta)} m (SGU). Stenens fot ligger ${d >= 0 ? `ca ${d} m över` : `ca ${-d} m under`} den nivån.`;
    }
    info.textContent = txt + tail;
  }
  draw();
}

function fitRenderer() {
  const stage = dlg.querySelector('.m3d-stage');
  const w = stage.clientWidth || 1, h = stage.clientHeight || 1;
  st.renderer.setSize(w, h, false);
  st.camera.aspect = w / h;
  st.camera.updateProjectionMatrix();
}

function draw() {
  if (!st || !st.renderer || st.raf) return;
  st.raf = requestAnimationFrame(() => {
    st.raf = 0;
    st.renderer.render(st.scene, st.camera);
  });
}

function status(msg, frac = null, { error = false } = {}) {
  const box = dlg.querySelector('.m3d-status');
  box.hidden = msg == null;
  box.classList.toggle('is-error', error);
  dlg.querySelector('.m3d-msg').textContent = msg || '';
  const bar = dlg.querySelector('.m3d-bar');
  bar.hidden = frac == null;
  if (frac != null) bar.firstElementChild.style.width = `${Math.round(frac * 100)}%`;
  dlg.querySelector('.m3d-cancel').textContent = error ? 'Stäng' : 'Avbryt';
}

function teardown() {
  document.documentElement.classList.remove('viewer-open');
  if (!st) return;
  if (st.worker) st.worker.terminate();
  clearTimeout(st.workerTimer);
  if (st.abort) st.abort.abort();
  if (st.raf) cancelAnimationFrame(st.raf);
  if (st.scene) st.scene.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    const m = o.material;
    if (m) (Array.isArray(m) ? m : [m]).forEach((x) => { if (x.map) x.map.dispose(); x.dispose(); });
  });
  if (st.renderer) st.renderer.dispose();
  st = null;
}

const mb = (b) => (b / 1e6 >= 10 ? Math.round(b / 1e6) : Math.round(b / 1e5) / 10);

/**
 * Öppna en modell. item: { url, kind:'stl'|'glb', mb, label, title, credit, page }
 */
export async function openModel(item) {
  if (!dlg) build();
  if (st) teardown();
  st = { az: 300, mode: 'rake', grey: false, flip: false, dist: 3, fitDist: 3, view: 'stone', item };
  const mine = st;
  document.documentElement.classList.add('viewer-open');
  dlg.querySelector('.m3d-title').textContent = item.title || '3D-modell';
  const page = item.page ? ` · <a href="${esc(item.page)}" target="_blank" rel="noopener">Zenodo</a>` : '';
  dlg.querySelector('.m3d-meta').innerHTML = `${esc(item.label || '')}${item.label ? ' · ' : ''}${esc(item.credit || '')}${page}`;
  dlg.querySelector('[data-v="grey"]').hidden = item.kind !== 'glb';
  dlg.querySelector('[data-v="grey"]').setAttribute('aria-pressed', 'false');
  dlg.querySelector('[data-v="land"]').hidden = true;
  dlg.querySelector('[data-v="land"]').setAttribute('aria-pressed', 'false');
  dlg.querySelector('.m3d-years').hidden = true;
  dlg.querySelector('.m3d-landinfo').hidden = true;
  dlg.querySelector('label[for="m3d-az"]').textContent = 'Ljusets riktning';
  dlg.querySelector('#m3d-az').value = '300';
  for (const b of dlg.querySelectorAll('[data-v="rake"],[data-v="even"]')) b.setAttribute('aria-pressed', String(b.dataset.v === 'rake'));
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  status(`Hämtar 3D-modellen (${item.mb} MB) …`, 0);

  let THREE;
  try {
    THREE = await import(/* @vite-ignore */ THREE_URL);
  } catch {
    if (st === mine) status('Kunde inte ladda 3D-biblioteket. Kontrollera uppkopplingen.', null, { error: true });
    return;
  }
  if (st !== mine) return;
  st.THREE = THREE;
  const canvas = dlg.querySelector('.m3d-canvas');
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: false });
  } catch {
    status('Den här enheten kan inte visa 3D-grafik (WebGL saknas).', null, { error: true });
    return;
  }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x111614);
  st.renderer = renderer;
  st.scene = new THREE.Scene();
  st.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  st.camera.position.set(0, 0, 3);
  st.hemi = new THREE.HemisphereLight(0xffffff, 0x404040, 0.35);
  st.light = new THREE.DirectionalLight(0xfff4e0, 3.2);
  // ljuset hör till kameran så att "från vänster" alltid är från vänster på skärmen
  st.camera.add(st.light);
  const aim = new THREE.Object3D();
  aim.position.set(0, 0, -1);
  st.camera.add(aim);
  st.light.target = aim;
  st.scene.add(st.camera, st.hemi);
  st.stone = new THREE.MeshStandardMaterial({ color: 0xbdb6a8, roughness: 0.92, metalness: 0, side: THREE.DoubleSide });
  placeLight();
  fitRenderer();

  try {
    const group = item.kind === 'glb' ? await loadGlb(item, mine) : await loadStl(item, mine);
    if (st !== mine || !group) return;
    st.group = group;
    st.scene.add(group);
    // Verklig höjd (Runverkets filer är i millimeter). Bara hela, resta stenar får landskapet.
    if (st.realMm && item.site) {
      const m = st.realMm / 1000;
      if (m >= 0.5 && m <= 6) {
        st.heightM = m;
        dlg.querySelector('[data-v="land"]').hidden = false;
      }
    }
    st.fitDist = 2 / (2 * Math.tan((st.camera.fov * Math.PI) / 360)) * 1.15;
    resetView();
    status(null);
    dlg.querySelector('.m3d-stage').focus({ preventScroll: true });
  } catch (e) {
    if (st === mine) status(String((e && e.message) || e), null, { error: true });
  }
}

function loadStl(item, mine) {
  const THREE = st.THREE;
  const target = isTouch() ? 300000 : 800000;
  return new Promise((resolve, reject) => {
    let heard = false;
    let inline = false;
    const onMsg = (m) => {
      if (st !== mine) return;
      heard = true;
      if (m.type === 'progress') {
        if (m.simplifying) status('Förenklar modellen …', 1);
        else {
          const tot = m.total || item.mb * 1e6;
          status(`Hämtar ${mb(m.loaded)} av ${mb(tot)} MB …`, Math.min(1, m.loaded / tot));
        }
      } else if (m.type === 'error') {
        stopWorker();
        reject(new Error(m.message));
      } else if (m.type === 'done') {
        stopWorker();
        resolve(buildStl(THREE, m));
      }
    };
    const stopWorker = () => {
      clearTimeout(st && st.workerTimer);
      if (st && st.worker) { st.worker.terminate(); st.worker = null; }
    };
    // Reserv: samma kod direkt i sidan, om bakgrundstråden inte startar.
    const runInline = async () => {
      if (inline || st !== mine) return;
      inline = true;
      stopWorker();
      try {
        const { run } = await import('./mesh-worker.js');
        await run(item.url, target, (m) => onMsg(m), { yieldEvery: 1 });
      } catch (e) {
        if (st === mine) reject(e);
      }
    };
    try {
      const w = new Worker(new URL('./mesh-worker.js', import.meta.url), { type: 'module' });
      st.worker = w;
      w.onmessage = (e) => onMsg(e.data);
      w.onerror = (e) => { e.preventDefault && e.preventDefault(); runInline(); };
      w.postMessage({ url: item.url, targetTris: target });
      st.workerTimer = setTimeout(() => { if (!heard) runInline(); }, 8000);
    } catch {
      runInline();
    }
  });
}

function buildStl(THREE, m) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
  g.setIndex(new THREE.BufferAttribute(m.index, 1));
  const mesh = new THREE.Mesh(g, st.stone);
  const group = new THREE.Group();
  group.add(mesh);
  const s = m.stats;
  if (s.scale) st.realMm = 2 / s.scale;
  const detail = s.cell ? ` Detaljer mindre än ca ${s.cell < 10 ? s.cell.toFixed(1) : Math.round(s.cell)} mm är utjämnade.` : '';
  const note = s.tris < s.read
    ? `Förenklad: ${s.tris.toLocaleString('sv-SE')} av ${s.read.toLocaleString('sv-SE')} trianglar.${detail}`
    : `${s.tris.toLocaleString('sv-SE')} trianglar.`;
  dlg.querySelector('.m3d-meta').insertAdjacentHTML('beforeend', `<br><span class="m3d-note">${esc(note)}</span>`);
  return group;
}

async function loadGlb(item, mine) {
  const THREE = st.THREE;
  if (item.mb > GLB_MAX_MB()) throw new Error(`Filen är för stor (${item.mb} MB) för att visas här. Ladda ner den från Zenodo i stället.`);
  const { GLTFLoader } = await import(/* @vite-ignore */ GLTF_URL);
  st.abort = new AbortController();
  const res = await fetch(item.url, { signal: st.abort.signal });
  if (!res.ok || !res.body) throw new Error(`Kunde inte hämta filen (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || item.mb * 1e6;
  const reader = res.body.getReader();
  const parts = [];
  let loaded = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    if (st !== mine) { reader.cancel(); return null; }
    status(`Hämtar ${mb(loaded)} av ${mb(total)} MB …`, Math.min(1, loaded / total));
  }
  status('Bygger modellen …', 1);
  const buf = new Uint8Array(loaded);
  let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  parts.length = 0;
  const gltf = await new GLTFLoader().parseAsync(buf.buffer, '');
  if (st !== mine) return null;
  const root = gltf.scene;
  root.traverse((n) => {
    if (!n.isMesh) return;
    if (!n.geometry.attributes.normal) n.geometry.computeVertexNormals();
    (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => { m.side = THREE.DoubleSide; });
  });
  // centrera och vrid som STL-modellerna: största utbredning upp, minsta mot kameran
  root.updateMatrixWorld(true);
  const pts = [];
  const v = new THREE.Vector3();
  root.traverse((n) => {
    if (!n.isMesh) return;
    const p = n.geometry.attributes.position;
    const step = Math.max(1, Math.floor(p.count / 20000));
    for (let i = 0; i < p.count; i += step) {
      v.fromBufferAttribute(p, i).applyMatrix4(n.matrixWorld);
      pts.push(v.x, v.y, v.z);
    }
  });
  const { center, basis, scale } = pca(pts);
  const inner = new THREE.Group();
  inner.add(root);
  root.position.sub(new THREE.Vector3(...center));
  const align = new THREE.Group();
  const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(...basis[0]), new THREE.Vector3(...basis[1]), new THREE.Vector3(...basis[2])).transpose();
  align.quaternion.setFromRotationMatrix(m);
  align.scale.setScalar(scale);
  align.add(inner);
  const group = new THREE.Group();
  group.add(align);
  return group;
}

/** PCA på punktmoln: x = mellanaxel, y = största, z = minsta (höger hand). */
function pca(P) {
  const n = P.length / 3;
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < P.length; i += 3) { mx += P[i]; my += P[i + 1]; mz += P[i + 2]; }
  mx /= n; my /= n; mz /= n;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < P.length; i += 3) {
    const d = [P[i] - mx, P[i + 1] - my, P[i + 2] - mz];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a][b] += d[a] * d[b];
  }
  const E = jacobi(C);
  const ord = [0, 1, 2].sort((a, b) => E.values[b] - E.values[a]);
  const ey = E.vectors[ord[0]], ex = E.vectors[ord[1]];
  const ez = [ex[1] * ey[2] - ex[2] * ey[1], ex[2] * ey[0] - ex[0] * ey[2], ex[0] * ey[1] - ex[1] * ey[0]];
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    const y = (P[i] - mx) * ey[0] + (P[i + 1] - my) * ey[1] + (P[i + 2] - mz) * ey[2];
    lo = Math.min(lo, y); hi = Math.max(hi, y);
  }
  return { center: [mx, my, mz], basis: [ex, ey, ez], scale: 2 / Math.max(1e-9, hi - lo) };
}

function jacobi(A) {
  const a = A.map((r) => r.slice());
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 30; sweep++) {
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-30) continue;
        const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
        for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
        for (let k = 0; k < 3; k++) { const x = V[k][p], y = V[k][q]; V[k][p] = c * x - s * y; V[k][q] = s * x + c * y; }
      }
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: [0, 1, 2].map((j) => [V[0][j], V[1][j], V[2][j]]) };
}
