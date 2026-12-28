/**
 * elevation.js — Markhöjd i en punkt, för "högre/lägre än du".
 *
 * Källa: samma Terrarium-höjdplattor som 3D-vyn (AWS Open Data), zoom 15.
 * Underlaget i Sverige är grovt (ca 10–30 m), så små skillnader är osäkra:
 * under SAME_M sägs "ungefär samma höjd".
 */

const TILE_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const Z = 15;
export const SAME_M = 3;
const tiles = new Map();

function tileXY(lat, lon) {
  const n = 2 ** Z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x, y };
}

function loadTile(tx, ty) {
  const key = `${tx}/${ty}`;
  if (!tiles.has(key)) {
    const p = fetch(TILE_URL(Z, tx, ty), { mode: 'cors' })
      .then((r) => { if (!r.ok) throw new Error(`höjd ${r.status}`); return r.blob(); })
      .then(createImageBitmap)
      .then((bmp) => {
        const c = document.createElement('canvas');
        c.width = 256; c.height = 256;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        const d = ctx.getImageData(0, 0, 256, 256).data;
        const h = new Float32Array(256 * 256);
        for (let i = 0; i < h.length; i++) h[i] = d[4 * i] * 256 + d[4 * i + 1] + d[4 * i + 2] / 256 - 32768;
        return h;
      });
    p.catch(() => tiles.delete(key));
    tiles.set(key, p);
    if (tiles.size > 40) tiles.delete(tiles.keys().next().value);
  }
  return tiles.get(key);
}

/** Markhöjd (m ö.h.) i punkten, bilinjärt inom plattan. */
export async function heightAt(lat, lon) {
  const { x, y } = tileXY(lat, lon);
  const tx = Math.floor(x), ty = Math.floor(y);
  const h = await loadTile(tx, ty);
  const px = Math.min(254.999, Math.max(0, (x - tx) * 256 - 0.5));
  const py = Math.min(254.999, Math.max(0, (y - ty) * 256 - 0.5));
  const ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
  const a = h[iy * 256 + ix], b = h[iy * 256 + ix + 1], c = h[(iy + 1) * 256 + ix], d = h[(iy + 1) * 256 + ix + 1];
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

/** Text för höjdskillnaden: "ca 12 m högre", "ca 8 m lägre", "ungefär samma höjd". */
export function elevText(diff) {
  if (!Number.isFinite(diff)) return '';
  const d = Math.round(diff);
  if (Math.abs(diff) < SAME_M) return 'ungefär samma höjd';
  return d > 0 ? `ca ${d} m högre` : `ca ${-d} m lägre`;
}
