/**
 * stone-scene.js — Runstenen i sitt landskap, i verklig skala.
 *
 * Stenen (Runverkets skanning, i millimeter) ställs på markytan där den
 * hittades, med en människa bredvid för skalans skull. Vattnet ritas på den
 * nivå som SGU:s strandförskjutningsmodell ger för året då stenen restes
 * (mitten av runtextdatabasens datering), eller för idag.
 *
 * Ärligt om gränserna (står också i visaren):
 *  - Markytan kommer från en grov global höjdmodell (10–30 m), så småformer
 *    saknas. Ingen överhöjning: formen är verklig men utjämnad.
 *  - Vattennivån uppskattas som i appens 3D-vy: medianhöjden längs SGU:s
 *    strandlinje inom ca 5 km, med osäkerhetsband.
 *  - Skanningen är inte inmätt i landskapet: stenens riktning är okänd.
 */

import { loadHeights, shorelineHeights, estimateWaterLevel, decodeTerrarium, lonLatToPixel } from './diorama.js';
import { queryForYear } from './sguClient.js';

const TILE_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const PATCH_Z = 15;
const PATCH_PX = 200; // ca 480 m vid 60° N
const GRID = 161;

/** Meter per pixel vid zoom z. */
function mpp(lat, z) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
}

/** Ett utsnitt PATCH_PX×PATCH_PX i zoom 15 kring punkten. */
async function loadPatch(point) {
  const c = lonLatToPixel(point.lon, point.lat, PATCH_Z);
  const x0 = Math.round(c.x - PATCH_PX / 2);
  const y0 = Math.round(c.y - PATCH_PX / 2);
  const canvas = document.createElement('canvas');
  canvas.width = PATCH_PX;
  canvas.height = PATCH_PX;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + PATCH_PX - 1) / 256); ty++) {
    for (let tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + PATCH_PX - 1) / 256); tx++) {
      jobs.push(fetch(TILE_URL(PATCH_Z, tx, ty), { mode: 'cors' })
        .then((r) => { if (!r.ok) throw new Error(`Höjdplatta ${r.status}`); return r.blob(); })
        .then(createImageBitmap)
        .then((bmp) => ctx.drawImage(bmp, tx * 256 - x0, ty * 256 - y0)));
    }
  }
  await Promise.all(jobs);
  const px = ctx.getImageData(0, 0, PATCH_PX, PATCH_PX).data;
  const h = new Float32Array(PATCH_PX * PATCH_PX);
  for (let i = 0; i < h.length; i++) h[i] = decodeTerrarium(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
  return { h, m: mpp(point.lat, PATCH_Z), x0, y0, cx: c.x - x0, cy: c.y - y0 };
}

export function samplePatch(P, px, py) {
  const n = PATCH_PX;
  const x = Math.max(0, Math.min(n - 1.001, px));
  const y = Math.max(0, Math.min(n - 1.001, py));
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const a = P.h[iy * n + ix], b = P.h[iy * n + ix + 1], c = P.h[(iy + 1) * n + ix], d = P.h[(iy + 1) * n + ix + 1];
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

/** Vattennivå för år bp vid punkten (samma metod som appens 3D-vy). */
export async function waterLevelAt(point, bp) {
  const [result, hm] = await Promise.all([queryForYear(point, bp), loadHeights(point)]);
  if (!result || result.status === 'error') return { status: 'error' };
  const heights = shorelineHeights(result.features, hm.h, hm.x0, hm.y0);
  let min = Infinity, max = -Infinity;
  for (const v of hm.h) { if (v < min) min = v; if (v > max) max = v; }
  const est = estimateWaterLevel(heights, result.status, { min, max });
  return { status: 'ok', est, here: result.status };
}

/**
 * Bygg landskapet. Returnerar { group, stoneTop, ground, size, info }.
 * stoneGeo: geometrin från visaren (enhet: 2 = stenens höjd); heightM: stenens verkliga höjd.
 */
export async function buildLandscape(THREE, { site, stoneGeo, stoneMat, heightM }) {
  const patch = await loadPatch(site);
  const size = PATCH_PX * patch.m;
  const group = new THREE.Group();

  // Mark: ingen överhöjning. Lokala koordinater i meter, x = öster, z = söder.
  const geo = new THREE.PlaneGeometry(size, size, GRID - 1, GRID - 1);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const ground = samplePatch(patch, patch.cx, patch.cy);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const px = patch.cx + x / patch.m, py = patch.cy + z / patch.m;
    pos.setY(i, samplePatch(patch, px, py) - ground);
  }
  geo.computeVertexNormals();
  const colors = new Float32Array(pos.count * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const land = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }));
  group.add(land);

  // Stenen i verklig storlek, foten på marken (lite nedsänkt).
  const s = heightM / 2;
  const box = new THREE.Box3().setFromBufferAttribute(stoneGeo.attributes.position);
  const stone = new THREE.Mesh(stoneGeo, stoneMat);
  stone.scale.setScalar(s);
  stone.position.set(0, -box.min.y * s - 0.08, 0);
  group.add(stone);

  // En människa (1,75 m) en bit bort, för skalan.
  const person = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0x8a6f5a, roughness: 0.9 });
  const cloth = new THREE.MeshStandardMaterial({ color: 0x6d6a66, roughness: 1 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.2, 1.45, 14), cloth);
  body.position.y = 0.725;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), skin);
  head.position.y = 1.6;
  person.add(body, head);
  const offX = Math.max(1.4, heightM * 0.7);
  person.position.set(offX, samplePatch(patch, patch.cx + offX / patch.m, patch.cy) - ground, 0.4);
  group.add(person);

  // Vatten: en plan yta på uppskattad nivå (sätts med setWater).
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshStandardMaterial({ color: 0x2f6f96, roughness: 0.25, metalness: 0, transparent: true, opacity: 0.88 }),
  );
  water.rotation.x = -Math.PI / 2;
  water.visible = false;
  group.add(water);

  const sun = new THREE.DirectionalLight(0xfff1d6, 2.6);
  const sunTarget = new THREE.Object3D();
  group.add(sun, sunTarget);
  sun.target = sunTarget;
  group.add(new THREE.HemisphereLight(0xdfeaf2, 0x5a5040, 0.9));

  const api = {
    group, size, ground, heightM,
    /** Färga marken efter höjd över vattnet och sätt vattenytan. level i m ö.h. (null = inget vatten). */
    setWater(level, delta = 0) {
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i) + ground;
        const above = level == null ? 99 : y - level;
        let r = 0.42, g = 0.50, b = 0.30; // gräs
        if (above < 0) { r = 0.36; g = 0.38; b = 0.33; } // havsbotten
        else if (above < 1.5) { r = 0.62; g = 0.58; b = 0.44; } // strand
        else if (above < 4) { r = 0.47; g = 0.52; b = 0.33; }
        const k = 0.94 + 0.06 * Math.sin(i * 12.9898); // lite liv i ytan
        colors[3 * i] = r * k; colors[3 * i + 1] = g * k; colors[3 * i + 2] = b * k;
      }
      geo.attributes.color.needsUpdate = true;
      water.visible = level != null;
      if (level != null) water.position.y = level - ground;
      api.delta = delta;
    },
    /** Solens riktning (grader, 0 = norr) och höjd över horisonten. */
    setSun(azDeg, elevDeg) {
      const a = (azDeg * Math.PI) / 180, e = (elevDeg * Math.PI) / 180;
      sun.position.set(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)).multiplyScalar(200);
      sunTarget.position.set(0, 0, 0);
    },
    stoneTop: -box.min.y * s + box.max.y * s,
  };
  api.setWater(null);
  api.setSun(200, 25);
  return api;
}
