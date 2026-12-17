/**
 * diorama.js — 3D-modell av platsen med den forna vattennivån (steg A).
 *
 * Terräng: Terrarium-höjdplattor (AWS Open Data, Mapzen/Tilezen; global,
 * grov: ca 10–30 m per pixel i Sverige). Höjd = R*256 + G + B/256 − 32768.
 *
 * Vattennivå: uppskattas ur SGU-modellen. Vi läser terränghöjden där SGU:s
 * strandlinje (polygonkanten) går genom utsnittet och tar medianen. Spridningen
 * (kvartilavståndet) blir osäkerhetsbandet ±Δ, minst 5 m. Allt under
 * nivå−Δ ritas som platt vatten, inom ±Δ randigt ("osäkert"), ovanför land.
 *
 * Progressiv förbättring: three.js laddas först när fliken öppnas. Saknas
 * WebGL eller nät visas ett ärligt felmeddelande, resten av appen fungerar.
 */

import { polygonRings } from './geom.js';
import { kindOf } from './sguClient.js';

const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';
const TILE_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const Z = 13;
const CROP = 512; // px i z13 ≈ 5 km i Sverige
const GRID = 128; // hörn per sida
export const EXAGGERATION = 2;
const MIN_DELTA_M = 5;

let threePromise = null;
const loadThree = () => (threePromise ||= import(/* @vite-ignore */ THREE_URL));

/* ── Ren logik (testbar utan WebGL) ─────────────────────────────────── */

export function lonLatToPixel(lon, lat, z = Z) {
  const n = 256 * 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const s = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  return { x, y };
}

export function decodeTerrarium(r, g, b) {
  return r * 256 + g + b / 256 - 32768;
}

/** Meter per pixel vid latitud lat och zoom z. */
export function metersPerPixel(lat, z = Z) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
}

function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

/**
 * Uppskatta vattennivån ur höjder längs strandlinjen.
 * @param {number[]} heights höjder (m) vid strandlinjens hörn i utsnittet
 * @param {'water'|'land'|'ice'|string} statusHere SGU-status vid punkten
 * @param {{min:number,max:number}} range terrängens höjdspann
 * @returns {{level:number, delta:number, basis:'shoreline'|'all_water'|'all_land', n:number}}
 */
export function estimateWaterLevel(heights, statusHere, range) {
  const h = heights.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (h.length >= 5) {
    const level = quantile(h, 0.5);
    const iqr = quantile(h, 0.75) - quantile(h, 0.25);
    return { level, delta: Math.max(MIN_DELTA_M, iqr / 2), basis: 'shoreline', n: h.length };
  }
  // Ingen strandlinje i utsnittet: allt är antingen vatten eller land.
  if (statusHere === 'water') return { level: range.max + 1, delta: MIN_DELTA_M, basis: 'all_water', n: h.length };
  return { level: range.min - 100, delta: MIN_DELTA_M, basis: 'all_land', n: h.length };
}

/* ── Höjddata ───────────────────────────────────────────────────────── */

async function loadTile(z, x, y) {
  const res = await fetch(TILE_URL(z, x, y), { mode: 'cors' });
  if (!res.ok) throw new Error(`Höjdplatta ${res.status}`);
  return createImageBitmap(await res.blob());
}

/** Hämtar höjder i ett CROP×CROP-utsnitt centrerat på punkten. */
async function loadHeights(point) {
  const c = lonLatToPixel(point.lon, point.lat);
  const x0 = Math.round(c.x - CROP / 2);
  const y0 = Math.round(c.y - CROP / 2);
  const tx0 = Math.floor(x0 / 256);
  const ty0 = Math.floor(y0 / 256);
  const tx1 = Math.floor((x0 + CROP - 1) / 256);
  const ty1 = Math.floor((y0 + CROP - 1) / 256);
  const canvas = document.createElement('canvas');
  canvas.width = CROP;
  canvas.height = CROP;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      jobs.push(loadTile(Z, tx, ty).then((bmp) => ctx.drawImage(bmp, tx * 256 - x0, ty * 256 - y0)));
    }
  }
  await Promise.all(jobs);
  const px = ctx.getImageData(0, 0, CROP, CROP).data;
  const h = new Float32Array(CROP * CROP);
  for (let i = 0; i < h.length; i++) h[i] = decodeTerrarium(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
  return { h, x0, y0 };
}

function sample(hm, px, py) {
  const x = Math.max(0, Math.min(CROP - 1.001, px));
  const y = Math.max(0, Math.min(CROP - 1.001, py));
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const a = hm[iy * CROP + ix];
  const b = hm[iy * CROP + ix + 1];
  const c = hm[(iy + 1) * CROP + ix];
  const d = hm[(iy + 1) * CROP + ix + 1];
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

/** Höjder där SGU:s vattenpolygoner har kanter inom utsnittet. */
function shorelineHeights(features, hm, x0, y0) {
  const out = [];
  for (const f of features || []) {
    // Bara hav och issjö: de ligger på en gemensam nivå. Modellens sjöar
    // (kod 4) ligger på egna höjder och är ungefärliga — de ritas inte i 3D än.
    const k = kindOf(f);
    if (k !== 'hav' && k !== 'issjö') continue;
    for (const ring of polygonRings(f.geometry)) {
      for (const [lon, lat] of ring) {
        const p = lonLatToPixel(lon, lat);
        const px = p.x - x0;
        const py = p.y - y0;
        // Hoppa över kanten av utsnittet (där polygoner kan vara klippta).
        if (px > 4 && py > 4 && px < CROP - 4 && py < CROP - 4) out.push(sample(hm, px, py));
      }
    }
  }
  return out;
}

/* ── Rendering ──────────────────────────────────────────────────────── */

const VERT = /* glsl */ `
  uniform float uLevel; uniform float uDelta; uniform float uEx;
  attribute float aH;
  varying float vH; varying vec3 vPos;
  void main() {
    vH = aH;
    float shown = max(aH, uLevel - uDelta);
    vec3 p = vec3(position.x, shown * uEx, position.z);
    vPos = p;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }`;

const FRAG = /* glsl */ `
  uniform float uLevel; uniform float uDelta;
  varying float vH; varying vec3 vPos;
  void main() {
    vec3 water = vec3(0.180, 0.424, 0.620);
    vec3 land  = vec3(0.420, 0.498, 0.243);
    vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos)));
    float light = 0.55 + 0.45 * max(dot(n, normalize(vec3(-0.5, 1.0, 0.4))), 0.0);
    vec3 c;
    if (vH < uLevel - uDelta) {
      c = water;
    } else if (vH <= uLevel + uDelta) {
      // Osäkert: randigt vatten/land, samma grammatik som i resten av appen.
      float s = step(0.5, fract((vPos.x + vPos.z) / 60.0));
      c = mix(water, land * light, s);
    } else {
      float t = clamp((vH - uLevel) / 120.0, 0.0, 1.0);
      c = mix(land, vec3(0.53, 0.56, 0.55), t) * light;
    }
    gl_FragColor = vec4(c, 1.0);
  }`;

export class Diorama {
  constructor(root, { onStatus } = {}) {
    this.root = root;
    this.onStatus = onStatus || (() => {});
    this.canvas = root.querySelector('canvas');
    this.az = Math.PI * 0.25;
    this.tilt = 0.75;
    this.dist = 1;
    this.key = null;
  }

  async show(point, result) {
    this.point = point;
    this.result = result;
    if (!point) return this.onStatus('Välj en plats först.');
    try {
      this.onStatus('Hämtar terräng …');
      const THREE = await loadThree();
      this.THREE = THREE;
      const key = `${point.lon.toFixed(4)},${point.lat.toFixed(4)}`;
      if (key !== this.key) {
        this.hm = await loadHeights(point);
        this.key = key;
        this._build();
      }
      this.update(result);
    } catch (err) {
      this.onStatus('3D-vyn kunde inte laddas (kräver nät och WebGL). Kartan och kameran fungerar ändå.');
      this.failed = true;
    }
  }

  update(result) {
    this.result = result;
    if (!this.mesh) return;
    const { h, x0, y0 } = this.hm;
    const heights = shorelineHeights(result && result.features, h, x0, y0);
    const est = estimateWaterLevel(heights, result && result.status, this.range);
    this.est = est;
    const u = this.mesh.material.uniforms;
    u.uLevel.value = est.level;
    u.uDelta.value = est.delta;
    this.onStatus(statusText(est, result));
    this._render();
  }

  _build() {
    const THREE = this.THREE;
    const { h } = this.hm;
    const mpp = metersPerPixel(this.point.lat);
    const size = CROP * mpp;
    this.size = size;
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
      this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0xdfe3e1);
      this.camera = new THREE.PerspectiveCamera(45, 1, 10, 50000);
      this._bindControls();
      new ResizeObserver(() => this._render()).observe(this.root);
    }
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
    }
    const geo = new THREE.PlaneGeometry(size, size, GRID - 1, GRID - 1);
    geo.rotateX(-Math.PI / 2);
    const aH = new Float32Array(GRID * GRID);
    let min = Infinity;
    let max = -Infinity;
    for (let j = 0; j < GRID; j++) {
      for (let i = 0; i < GRID; i++) {
        const v = sample(h, (i / (GRID - 1)) * (CROP - 1), (j / (GRID - 1)) * (CROP - 1));
        aH[j * GRID + i] = v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    this.range = { min, max };
    geo.setAttribute('aH', new THREE.BufferAttribute(aH, 1));
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uLevel: { value: 0 }, uDelta: { value: 5 }, uEx: { value: EXAGGERATION } },
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.mesh);

    // Du står här: en rostfärgad stav i mitten.
    if (this.pin) this.scene.remove(this.pin);
    const here = sample(h, CROP / 2, CROP / 2);
    const pinH = Math.max(80, (max - min) * EXAGGERATION * 0.25);
    this.pin = new THREE.Mesh(
      new THREE.CylinderGeometry(size / 300, size / 300, pinH, 8),
      new THREE.MeshBasicMaterial({ color: 0xb5451b }),
    );
    this.pin.position.set(0, here * EXAGGERATION + pinH / 2, 0);
    this.scene.add(this.pin);
    this.center = (min + max) / 2 * EXAGGERATION;
  }

  _bindControls() {
    const el = this.canvas;
    const pts = new Map();
    let pinch0 = 0;
    el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); pts.set(e.pointerId, e); });
    el.addEventListener('pointerup', (e) => pts.delete(e.pointerId));
    el.addEventListener('pointercancel', (e) => pts.delete(e.pointerId));
    el.addEventListener('pointermove', (e) => {
      const prev = pts.get(e.pointerId);
      if (!prev) return;
      if (pts.size === 1) {
        this.az -= (e.clientX - prev.clientX) * 0.008;
        this.tilt = Math.min(1.45, Math.max(0.15, this.tilt + (e.clientY - prev.clientY) * 0.006));
      } else if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (pinch0) this.dist = Math.min(2.5, Math.max(0.25, this.dist * (pinch0 / Math.max(1, d))));
        pinch0 = d;
      }
      pts.set(e.pointerId, e);
      this._render();
    });
    el.addEventListener('pointerup', () => { pinch0 = 0; });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.dist = Math.min(2.5, Math.max(0.25, this.dist * (1 + Math.sign(e.deltaY) * 0.1)));
      this._render();
    }, { passive: false });
  }

  /** Vrid modellen så att vy-riktningen motsvarar kompassriktningen (grader). */
  setHeading(deg) {
    this.az = Math.PI - (deg * Math.PI) / 180;
    this._render();
  }

  _render() {
    if (!this.renderer || !this.mesh) return;
    const w = this.root.clientWidth;
    const hgt = this.root.clientHeight;
    if (!w || !hgt) return;
    this.renderer.setSize(w, hgt, false);
    this.camera.aspect = w / hgt;
    this.camera.updateProjectionMatrix();
    const r = this.size * 0.9 * this.dist;
    this.camera.position.set(
      Math.sin(this.az) * Math.cos(this.tilt) * r,
      this.center + Math.sin(this.tilt) * r,
      Math.cos(this.az) * Math.cos(this.tilt) * r,
    );
    this.camera.lookAt(0, this.center, 0);
    this.renderer.render(this.scene, this.camera);
  }
}

export function statusText(est, result) {
  const ex = `Höjder ×${EXAGGERATION}. Terräng: grov global höjdmodell.`;
  if (result && result.status === 'ice') return `Platsen låg under inlandsisen. Isen visas inte i 3D än. ${ex}`;
  if (est.basis === 'all_water') return `Hela utsnittet låg under vatten enligt SGU. ${ex}`;
  if (est.basis === 'all_land') return `Ingen strandlinje inom utsnittet (ca 5 km). ${ex}`;
  return `Vattennivån är uppskattad till ca ${Math.round(est.level)} m ö.h. ± ${Math.round(est.delta)} m (randigt = osäkert). ${ex}`;
}
