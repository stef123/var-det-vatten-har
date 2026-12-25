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
import { rng, seedFor, pickSpecies, heightOf, FIELD_M, inField } from './forest.js';

/** Träden i 3D är förstorade, annars syns de inte på 5 km. */
export const TREE_ENLARGE = 4;
const TREE_HEIGHT_M = 22; // typisk höjd för ett vuxet "normalträd"
const TREE_CANDIDATES = 7000;
const TREE_COLOR = { gran: 0x2e4a2e, tall: 0x55602f, bjork: 0x7f9c4c, lov: 0x4c7431, buske: 0x6c8a3c, en: 0x2f4a30 };

/**
 * Trädplatser på terrängen (ren logik, testbar): fasta kandidatpunkter per
 * plats; en kandidat bär träd om slumptalet < skogsandelen och marken ligger
 * säkert ovanför vattennivån (ovanför det osäkra bandet).
 * @param {(px:number,py:number)=>number} heightAt höjd (m) i utsnittets pixlar
 */
export function terrainTrees(point, model, heightAt, est, crop, n = TREE_CANDIDATES, skip = null) {
  if (!model || model.status !== 'ok') return [];
  const r = rng(seedFor(point) ^ 0x9e3779b9);
  const out = [];
  for (let i = 0; i < n; i++) {
    const px = r() * (crop - 1);
    const py = r() * (crop - 1);
    const u = r();
    const v = r();
    const s = 0.75 + r() * 0.5;
    if (u >= model.forest) continue;
    const h = heightAt(px, py);
    if (est && h <= est.level + est.delta) continue;
    if (skip && skip(px, py)) continue; // inga träd mitt i en åker
    const sp = pickSpecies(model.species, v);
    if (sp) out.push({ px, py, h, s, species: sp });
  }
  return out;
}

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
export async function loadHeights(point) {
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

export function sample(hm, px, py) {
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
export function shorelineHeights(features, hm, x0, y0) {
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
  uniform float uCrop; uniform float uCropSure; uniform float uField; uniform float uBase;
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
      // Grönt nära vatten-/bottennivån, gråare uppåt (inte grått överallt när havet saknas).
      float t = clamp((vH - max(uLevel, uBase)) / 120.0, 0.0, 1.0);
      c = mix(land, vec3(0.53, 0.56, 0.55), t) * light;
      // Åkrar: andelen rutor = andelen odlad mark i pollendata (platserna påhittade).
      if (uCrop > 0.0 && abs(n.y) > 0.88) {
        vec2 cell = floor(vPos.xz / uField);
        float hsh = fract(sin(cell.x * 127.1 + cell.y * 311.7) * 43758.5453);
        vec2 f = fract(vPos.xz / uField);
        float inside = step(0.07, f.x) * step(f.x, 0.93) * step(0.07, f.y) * step(f.y, 0.93);
        if (hsh < uCrop && inside > 0.5) {
          float furrow = step(0.5, fract(vPos.x / 16.0));
          vec3 crop = mix(vec3(0.80, 0.65, 0.34), vec3(0.69, 0.54, 0.27), furrow);
          if (uCropSure < 0.5) {
            // Osäker andel: randig åker, samma grammatik som överallt.
            float s = step(0.5, fract((vPos.x - vPos.z) / 44.0));
            crop = mix(crop, land, s * 0.65);
          }
          c = crop * light;
        }
      }
    }
    gl_FragColor = vec4(c, 1.0);
  }`;

/**
 * "Du": en liten gubbe (kropp + huvud) i stark orange, en vit ring på marken och
 * etiketten "Du". En svag kopia ritas utan djuptest, så att gubben anas även
 * bakom en kulle. Höjd ≈ h (förstorad, annars syns den inte på 5 km).
 */
function makePerson(THREE, h) {
  const g = new THREE.Group();
  const color = 0xff6a13;
  const parts = (mat) => {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(h * 0.13, h * 0.2, h * 0.62, 12), mat);
    body.position.y = h * 0.31;
    const head = new THREE.Mesh(new THREE.SphereGeometry(h * 0.15, 16, 12), mat);
    head.position.y = h * 0.8;
    return [body, head];
  };
  const solid = new THREE.MeshBasicMaterial({ color });
  const ghost = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthTest: false });
  for (const m of parts(solid)) g.add(m);
  for (const m of parts(ghost)) { m.renderOrder = 10; g.add(m); }
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(h * 0.38, h * 0.5, 40),
    new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthTest: false }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = h * 0.02;
  ring.renderOrder = 9;
  g.add(ring);
  // Etikett "Du" (canvas-sprite, alltid läsbar).
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 64;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#1f1c18';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(8, 8, 112, 48, 10); else ctx.rect(8, 8, 112, 48);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '600 32px "Fira Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Du', 64, 34);
  const tex = new THREE.CanvasTexture(cv);
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  label.scale.set(h * 1.4, h * 0.7, 1);
  label.position.y = h * 1.3;
  label.renderOrder = 11;
  g.add(label);
  return g;
}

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
    this._applyCrops();
    this._placePerson();
    this._buildTrees();
    this.onStatus(statusText(est, result, this.forest));
    this._render();
  }

  /** Gubben står på marken — eller på vattenytan om platsen låg under vatten. */
  _placePerson() {
    if (!this.pin) return;
    let ground = this.here;
    if (this.est) ground = Math.max(ground, this.est.level - this.est.delta);
    this.pin.position.set(0, ground * EXAGGERATION, 0);
  }

  /** Andelen åker till shadern (0 = inga åkrar). */
  _applyCrops() {
    if (!this.mesh) return;
    const u = this.mesh.material.uniforms;
    const c = this.forest && this.forest.status !== 'none' ? this.forest.crops : null;
    const off = !c || (this.result && this.result.status === 'ice');
    u.uCrop.value = off ? 0 : c.share;
    u.uCropSure.value = c && c.level === 'troligt' ? 1 : 0;
  }

  /** Skogsmodell (forestModel) — ritas som träd på marken. */
  setForest(model) {
    this.forest = model;
    if (!this.mesh) return;
    this._applyCrops();
    this._buildTrees();
    if (this.est) this.onStatus(statusText(this.est, this.result, model));
    this._render();
  }

  _buildTrees() {
    const THREE = this.THREE;
    if (!THREE || !this.scene) return;
    for (const m of this.treeMeshes || []) {
      this.scene.remove(m);
      m.dispose && m.dispose();
    }
    this.treeMeshes = [];
    if (!this.forest || this.forest.status !== 'ok' || !this.est) return;
    if (this.result && this.result.status === 'ice') return;
    const { h } = this.hm;
    const mppT = metersPerPixel(this.point.lat);
    const share = this.forest.crops ? this.forest.crops.share : 0;
    const toWorld = (p) => (p / (CROP - 1) - 0.5) * CROP * mppT;
    const skip = share ? (px, py) => inField(toWorld(px), toWorld(py), share) : null;
    const trees = terrainTrees(this.point, this.forest, (px, py) => sample(h, px, py), this.est, CROP, TREE_CANDIDATES, skip);
    if (!trees.length) return;
    if (!this.treeGeo) {
      // Kon för barrträd/en, "klot" på stam för lövträd. Foten i y = 0, höjd 1.
      const cone = new THREE.ConeGeometry(0.28, 1, 6);
      cone.translate(0, 0.5, 0);
      const ball = new THREE.IcosahedronGeometry(0.34, 0);
      ball.translate(0, 0.62, 0);
      this.treeGeo = { cone, ball };
      this.scene.add(new THREE.HemisphereLight(0xf3f5f3, 0x434845, 1.1));
      const sun = new THREE.DirectionalLight(0xffffff, 0.8);
      sun.position.set(-0.5, 1, 0.4);
      this.scene.add(sun);
    }
    const mpp = metersPerPixel(this.point.lat);
    const groups = new Map();
    for (const t of trees) {
      const k = `${t.species.group}|${t.species.level === 'troligt' ? 1 : 0}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    for (const [k, list] of groups) {
      const [group, sure] = k.split('|');
      const geo = group === 'gran' || group === 'en' ? this.treeGeo.cone : this.treeGeo.ball;
      // Osäkert trädslag: halvgenomskinligt (i 3D finns inga ränder att tillgå).
      const mat = new THREE.MeshLambertMaterial({
        color: TREE_COLOR[group] || TREE_COLOR.lov,
        transparent: sure !== '1',
        opacity: sure === '1' ? 1 : 0.45,
        flatShading: true,
      });
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((t, i) => {
        const hgt = TREE_HEIGHT_M * heightOf(group) * EXAGGERATION * TREE_ENLARGE * t.s;
        const x = (t.px / (CROP - 1) - 0.5) * CROP * mpp;
        const z = (t.py / (CROP - 1) - 0.5) * CROP * mpp;
        m4.compose(
          new THREE.Vector3(x, t.h * EXAGGERATION, z),
          q,
          new THREE.Vector3(hgt * 0.9, hgt, hgt * 0.9),
        );
        mesh.setMatrixAt(i, m4);
      });
      mesh.instanceMatrix.needsUpdate = true;
      this.scene.add(mesh);
      this.treeMeshes.push(mesh);
    }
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
      uniforms: {
        uLevel: { value: 0 }, uDelta: { value: 5 }, uEx: { value: EXAGGERATION },
        uCrop: { value: 0 }, uCropSure: { value: 1 }, uField: { value: FIELD_M }, uBase: { value: min },
      },
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.mesh);

    // Du står här: en liten gubbe i stark färg, ring på marken och etiketten "Du".
    if (this.pin) this.scene.remove(this.pin);
    this.here = sample(h, CROP / 2, CROP / 2);
    this.pin = makePerson(THREE, size / 26);
    this.scene.add(this.pin);
    this._placePerson();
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

export function statusText(est, result, forest = null) {
  const trees = forest && forest.status === 'ok'
    ? ` Träden: statistisk skog för trakten (täthet och trädslag från pollendata, platserna påhittade), förstorade ×${TREE_ENLARGE}.`
    : '';
  const c = forest && forest.status !== 'none' ? forest.crops : null;
  const crops = c
    ? ` Åkrar: ca ${Math.max(1, Math.round(c.share * 100))} % av marken var odlad enligt pollendata${c.names.length ? ` (${c.names.join(', ')})` : ''}${c.level === 'troligt' ? '' : ', osäkert (randiga åkrar)'}; platserna påhittade.`
    : '';
  const ex = `Höjder ×${EXAGGERATION}. Terräng: grov global höjdmodell.${trees}${crops} Orange gubbe = du.`;
  if (result && result.status === 'ice') return `Platsen låg under inlandsisen. Isen visas inte i 3D än. ${ex}`;
  if (est.basis === 'all_water') return `Hela utsnittet låg under vatten enligt SGU. ${ex}`;
  if (est.basis === 'all_land') return `Inget hav eller issjö inom utsnittet (ca 5 km); sjöar visas inte i 3D än. ${ex}`;
  return `Vattennivån är uppskattad till ca ${Math.round(est.level)} m ö.h. ± ${Math.round(est.delta)} m (randigt = osäkert). ${ex}`;
}
