/**
 * snapshot.js — Spara kartvyn som en bild (PNG), med rubrik och källor.
 *
 * Ritar det som syns i Leaflet-kartan på en canvas: kartbitarna (OSM, laddade
 * med crossOrigin), SVG-lagren (vatten, is, sjöar, stränder – med randmönstren
 * inbakade), canvas-lagren och markörerna. Ingen extern kod behövs.
 */

const HEAD = 56; // rubrikband (CSS-pixlar)
const FOOT = 30; // källrad

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

/** Gör ett fristående SVG (med mönstren från sidan) av ett SVG-element i kartan. */
async function svgToImage(svg, defsEl) {
  const clone = svg.cloneNode(true);
  const r = svg.getBoundingClientRect();
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(r.width));
  clone.setAttribute('height', String(r.height));
  clone.removeAttribute('style');
  if (defsEl) clone.insertBefore(defsEl.cloneNode(true), clone.firstChild);
  const xml = new XMLSerializer().serializeToString(clone);
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
  try {
    return await loadImage(url);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * @param {HTMLElement} container  Leaflet-kartans element
 * @param {{title:string, subtitle:string, credit:string, clipX?:number|null, leftLabel?:string, rightLabel?:string}} o
 * @returns {Promise<Blob>}
 */
export async function snapshotMap(container, o) {
  const box = container.getBoundingClientRect();
  const W = Math.round(box.width);
  const H = Math.round(box.height);
  const k = Math.min(2, window.devicePixelRatio || 1);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * k);
  canvas.height = Math.round((H + HEAD + FOOT) * k);
  const ctx = canvas.getContext('2d');
  ctx.scale(k, k);
  const css = getComputedStyle(document.documentElement);
  const v = (n, d) => (css.getPropertyValue(n) || '').trim() || d;
  const HEAD_BG = v('--head-bg', '#24302d');
  const INK = v('--ink', '#1f1c18');
  const SURFACE = v('--surface', '#f3f5f3');

  // Kartytan
  ctx.save();
  ctx.translate(0, HEAD);
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.clip();
  ctx.fillStyle = '#dfe3e1';
  ctx.fillRect(0, 0, W, H);
  const at = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
  };

  // 1. Kartbitar
  for (const img of container.querySelectorAll('.leaflet-tile-pane img.leaflet-tile')) {
    if (!img.complete || !img.naturalWidth) continue;
    const r = at(img);
    ctx.drawImage(img, r.x, r.y, r.w, r.h);
  }

  // 2. Lager (SVG och canvas) i plan-ordning
  const defs = document.querySelector('#stage svg defs');
  const panes = [...container.querySelectorAll('.leaflet-map-pane > .leaflet-pane')]
    .filter((p) => !/tile-pane|marker-pane|shadow-pane|tooltip-pane|popup-pane/.test(p.className))
    .sort((a, b) => (Number(getComputedStyle(a).zIndex) || 0) - (Number(getComputedStyle(b).zIndex) || 0));
  for (const pane of panes) {
    const isPast = pane.classList.contains('leaflet-past-pane');
    ctx.save();
    if (isPast && o.clipX != null) {
      ctx.beginPath();
      ctx.rect(0, 0, o.clipX, H);
      ctx.clip();
    }
    for (const el of pane.querySelectorAll(':scope > svg, :scope > canvas')) {
      const r = at(el);
      if (el.tagName.toLowerCase() === 'canvas') ctx.drawImage(el, r.x, r.y, r.w, r.h);
      else ctx.drawImage(await svgToImage(el, defs), r.x, r.y, r.w, r.h);
    }
    ctx.restore();
  }

  // 3. Markörer: symboler, grupper, vald plats
  for (const m of container.querySelectorAll('.leaflet-marker-pane .leaflet-marker-icon')) {
    const r = at(m);
    if (r.x + r.w < 0 || r.y + r.h < 0 || r.x > W || r.y > H) continue;
    const glyph = m.querySelector('svg.glyph');
    const dot = m.querySelector('.map-pin-dot');
    if (glyph) {
      const g = at(glyph);
      ctx.fillStyle = INK;
      roundRect(ctx, g.x, g.y, g.w, g.h, 6);
      ctx.fill();
      ctx.strokeStyle = SURFACE;
      ctx.lineWidth = 2;
      ctx.stroke();
      const c = glyph.cloneNode(true);
      c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      c.querySelectorAll('[stroke="currentColor"]').forEach((p) => p.setAttribute('stroke', SURFACE));
      const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(c)], { type: 'image/svg+xml' }));
      try {
        const img = await loadImage(url);
        const pad = g.w * 0.14;
        ctx.drawImage(img, g.x + pad, g.y + pad, g.w - 2 * pad, g.h - 2 * pad);
      } catch { /* hoppa över symbolen */ } finally { URL.revokeObjectURL(url); }
    } else if (dot) {
      const d = at(dot);
      const cs = getComputedStyle(dot);
      ctx.beginPath();
      ctx.arc(d.x + d.w / 2, d.y + d.h / 2, d.w / 2, 0, Math.PI * 2);
      ctx.fillStyle = cs.borderTopColor || SURFACE;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(d.x + d.w / 2, d.y + d.h / 2, d.w / 2 - 5, 0, Math.PI * 2);
      ctx.fillStyle = cs.backgroundColor || '#b5451b';
      ctx.fill();
    } else if (m.classList.contains('map-cluster')) {
      ctx.beginPath();
      ctx.arc(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, 0, Math.PI * 2);
      ctx.fillStyle = INK;
      ctx.fill();
      ctx.strokeStyle = SURFACE;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = SURFACE;
      ctx.font = '600 14px "Fira Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.textContent.trim(), r.x + r.w / 2, r.y + r.h / 2 + 1);
    }
  }

  // 4. Jämförelselinje och etiketter
  if (o.clipX != null) {
    ctx.fillStyle = SURFACE;
    ctx.fillRect(o.clipX - 1.5, 0, 3, H);
    const label = (text, x, align) => {
      ctx.font = '600 13px "Fira Sans", system-ui, sans-serif';
      const w = ctx.measureText(text).width + 16;
      const lx = align === 'right' ? x - w - 8 : x + 8;
      ctx.fillStyle = 'rgba(36,48,45,0.88)';
      roundRect(ctx, lx, 10, w, 26, 5);
      ctx.fill();
      ctx.fillStyle = SURFACE;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, lx + 8, 23);
    };
    if (o.leftLabel) label(o.leftLabel, o.clipX, 'right');
    if (o.rightLabel) label(o.rightLabel, o.clipX, 'left');
  }
  ctx.restore();

  // Rubrik
  ctx.fillStyle = HEAD_BG;
  ctx.fillRect(0, 0, W, HEAD);
  ctx.fillStyle = SURFACE;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '600 20px "Bitter", Georgia, serif';
  ctx.fillText(o.title, 14, 26);
  ctx.font = '400 13px "Fira Sans", system-ui, sans-serif';
  ctx.fillStyle = '#b4c0bb';
  ctx.fillText(o.subtitle, 14, 45);

  // Källor (krävs: OpenStreetMap m.fl.)
  ctx.fillStyle = HEAD_BG;
  ctx.fillRect(0, HEAD + H, W, FOOT);
  ctx.fillStyle = '#b4c0bb';
  ctx.font = '400 11px "Fira Sans", system-ui, sans-serif';
  ctx.fillText(o.credit, 14, HEAD + H + 19, W - 28);

  return new Promise((res, rej) => {
    try {
      canvas.toBlob((b) => (b ? res(b) : rej(new Error('Kunde inte skapa bilden'))), 'image/png');
    } catch (e) {
      rej(e);
    }
  });
}
