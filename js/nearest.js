/**
 * nearest.js — "Var är närmaste …?" för en vald sorts lämning.
 *
 * Kulturmiljöregistret (RAÄ:s WMS) svarar bara inom ca 1 km från en fråga,
 * hur stor rutan än görs. Därför letar vi ring för ring i ett sexkantsnät av
 * frågepunkter, filtrerat på lämningstyp så att svaren blir små, och slutar
 * så fort den närmaste träffen ligger inom det område som redan är genomsökt.
 * Längst ca 6 km (högst 61 små frågor, bara när användaren ber om det).
 *
 * Runinskrifter tas i stället ur Samnordisk runtextdatabas (K-samsök), som
 * kan sökas i en ruta av valfri storlek — där letar vi upp till 50 km.
 */
import { fetchRaaFeatures, normalizeRaa, classifyRaa, RAA_REACH } from './heritage.js';
import { searchRunes, fetchRune, whereNow } from './runes.js';

export const NEAREST = [
  { key: 'runsten', label: 'runsten', types: ['runsten'], source: 'srdb', text: 'runsten', standing: true },
  { key: 'runinskrift', label: 'runinskrift (även föremål)', types: ['runsten'], source: 'srdb' },
  { key: 'hallristning', label: 'hällristning', types: ['hallristning'], like: ['%hällristning%', '%hällmålning%', '%skålgrop%'] },
  { key: 'rose', label: 'röse', types: ['rose'], like: ['%röse%'] },
  { key: 'gravhog', label: 'gravhög', types: ['gravhog'], like: ['hög%', '%gravhög%'] },
  { key: 'stensattning', label: 'stensättning', types: ['stensattning'], like: ['%stensättning%', '%domarring%', '%treudd%', '%rest sten%', '%resta stenar%'] },
  { key: 'gravfalt', label: 'gravfält', types: ['gravfalt'], like: ['%gravfält%', '%grav- och boplats%'] },
  { key: 'skeppssattning', label: 'skeppssättning', types: ['skeppssattning'], like: ['%skeppssättning%'] },
  { key: 'stenaldersgrav', label: 'dös, gånggrift eller hällkista', types: ['dos', 'ganggrift', 'hallkista'], like: ['dös%', '%gånggrift%', '%hällkista%'] },
  { key: 'fornborg', label: 'fornborg', types: ['fornborg'], like: ['%fornborg%', '%borgruin%', '%vallanläggning%'] },
  { key: 'boplats', label: 'boplats', types: ['boplats'], like: ['%boplats%'] },
];

export const RING_STEP_M = 1650; // ≤ √3 × räckvidden ⇒ cirklarna täcker utan glapp
export const MAX_RING = 4;
const RUNE_BOXES_KM = [1, 2, 5, 10, 25, 50];

/** CQL för en sort. Exporteras för test. */
export function cqlFor(kind) {
  return kind.like.map((l) => `lamningstyp ILIKE '${l.replace(/'/g, "''")}'`).join(' OR ');
}

/** Frågepunkterna i ring k (axiella sexkantskoordinater). Exporteras för test. */
export function ringCenters(point, k, step = RING_STEP_M) {
  const cells = [];
  if (k === 0) cells.push([0, 0]);
  else {
    const dirs = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
    let q = -k, r = k; // start i hörnet "sydväst", gå runt
    for (const [dq, dr] of dirs) {
      for (let i = 0; i < k; i++) {
        cells.push([q, r]);
        q += dq;
        r += dr;
      }
    }
  }
  const mLat = 111320;
  const mLon = 111320 * Math.cos((point.lat * Math.PI) / 180);
  return cells.map(([q, r]) => {
    const x = step * (q + r / 2);
    const y = step * ((r * Math.sqrt(3)) / 2);
    return { lat: point.lat + y / mLat, lon: point.lon + x / mLon };
  });
}

/** Radie som är helt genomsökt efter ring k (m), med marginal. Exporteras för test. */
export function coveredRadius(k, step = RING_STEP_M, reach = RAA_REACH) {
  if (k === 0) return reach * 0.95;
  return (k * step * Math.sqrt(3)) / 2 + reach * 0.4;
}

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const it = items[i++];
        out.push(await fn(it));
      }
    })
  );
  return out;
}

const cache = new Map();

/**
 * Närmaste lämningar av en sort.
 * @returns {Promise<{status:'ok'|'none'|'error', places:Array, searchedM:number, source:string}>}
 */
export function findNearest(point, kindKey, { onProgress } = {}) {
  const key = `${kindKey}|${point.lat.toFixed(4)}|${point.lon.toFixed(4)}`;
  if (cache.has(key)) return cache.get(key);
  const kind = NEAREST.find((k) => k.key === kindKey);
  const p = (kind.source === 'srdb' ? nearestRunes(point, kind, onProgress) : nearestRaa(point, kind, onProgress)).catch(
    () => ({ status: 'error', places: [], searchedM: 0, source: kind.source || 'raa' })
  );
  cache.set(key, p);
  p.then((r) => { if (r.status === 'error') cache.delete(key); });
  return p;
}

async function nearestRaa(point, kind, onProgress) {
  const cql = cqlFor(kind);
  const found = new Map();
  let failures = 0, asked = 0;
  for (let k = 0; k <= MAX_RING; k++) {
    const centers = ringCenters(point, k);
    const lists = await pool(centers, 4, (c) =>
      fetchRaaFeatures(c, cql).catch(() => { failures++; return []; })
    );
    asked += centers.length;
    for (const f of normalizeRaa(lists.flat(), point, Infinity)) {
      if (kind.types.includes(classifyRaa(f.typeLabel))) found.set(f.id, f);
    }
    if (failures && failures === asked) throw new Error('RAÄ svarade inte');
    const covered = coveredRadius(k);
    const list = [...found.values()].sort((a, b) => a.distanceM - b.distanceM);
    if (onProgress) onProgress(covered);
    if (list.length && list[0].distanceM <= covered) {
      return { status: 'ok', places: list.filter((x) => x.distanceM <= covered).slice(0, 3), searchedM: covered, source: 'raa', partial: failures > 0 };
    }
  }
  const searchedM = coveredRadius(MAX_RING);
  return { status: 'none', places: [], searchedM, source: 'raa', partial: failures > 0 };
}

function dist(a, b) {
  const dy = (a.lat - b.lat) * 111320;
  const dx = (a.lon - b.lon) * 111320 * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot(dx, dy);
}
function bearing(a, b) {
  const dy = (b.lat - a.lat) * 111320;
  const dx = (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

/** Gör en runpost till samma form som en lämning i listan. */
export function runeAsPlace(r, point) {
  const at = whereNow(r);
  if (!at) return null;
  return {
    id: `srdb-${r.id}`,
    source: 'srdb',
    type: 'runsten',
    typeLabel: r.object || 'Runinskrift',
    name: r.signum || 'Runinskrift',
    lat: at.lat,
    lon: at.lon,
    distanceM: dist(point, at),
    bearing: bearing(point, at),
    rune: r,
  };
}

/**
 * Står den ute som en sten (eller häll) i landskapet? Mynt, kammar, runben,
 * dopfuntar och stenar i museer räknas inte. Exporteras för test.
 */
export function isStandingStone(r) {
  const obj = String(r.object || '').toLowerCase();
  if (!/runsten|ristad sten|rest sten|runhäll|berghäll|häll|block|stenpelare/.test(obj)) return false;
  if (/gravhäll/.test(obj)) return false; // liggande gravhällar, oftast i kyrkor
  if (/museum|museet|shm\b|magasin|statens historiska/i.test(r.placering || '')) return false;
  return true;
}

async function runesIn(point, halfM, seen, kind) {
  const { ids } = await searchRunes(point, halfM, { text: kind.text || null, hits: 40 });
  const fresh = ids.filter((id) => !seen.has(id));
  fresh.forEach((id) => seen.add(id));
  const recs = await pool(fresh, 3, (id) => fetchRune(id).catch(() => null));
  return recs
    .filter(Boolean)
    .filter((r) => !kind.standing || isStandingStone(r))
    .map((r) => runeAsPlace(r, point))
    .filter(Boolean);
}

async function nearestRunes(point, kind, onProgress) {
  const seen = new Set();
  let list = [];
  for (const km of RUNE_BOXES_KM) {
    const half = km * 1000;
    list = list.concat(await runesIn(point, half, seen, kind));
    if (onProgress) onProgress(half);
    if (!list.length) continue;
    list.sort((a, b) => a.distanceM - b.distanceM);
    // Rutan är kvadratisk: en träff i hörnet kan ligga längre bort än en
    // utanför rutan. Sök en gång till ut till den närmastes avstånd.
    if (list[0].distanceM > half) {
      list = list.concat(await runesIn(point, Math.ceil(list[0].distanceM), seen, kind));
      list.sort((a, b) => a.distanceM - b.distanceM);
    }
    // Samma sten kan stå med flera inskrifter; behåll en per plats.
    const out = [];
    for (const p of list) if (!out.some((o) => dist(o, p) < 15)) out.push(p);
    return { status: 'ok', places: out.slice(0, 3), searchedM: Math.max(half, list[0].distanceM), source: 'srdb' };
  }
  return { status: 'none', places: [], searchedM: RUNE_BOXES_KM.at(-1) * 1000, source: 'srdb' };
}
