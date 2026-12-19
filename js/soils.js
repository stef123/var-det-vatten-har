/**
 * soils.js — Spår av forna sjöar i SGU:s jordartskarta (1:25 000–1:100 000).
 *
 * Sjöar lämnar bottensediment efter sig. Där jordartskartan visar gyttja,
 * gyttjelera eller bleke har det med stor sannolikhet legat en sjö — men
 * kartan säger inte NÄR. Kärrtorv bildas ofta när en grund sjö växer igen,
 * men också där marken försumpats, och mark som "tidvis står under vatten"
 * är ofta stränder kring sänkta eller igenväxande sjöar. Därför två nivåer:
 *   sjo  (gyttja m.m.)            = troligt  — fylld
 *   karr (kärrtorv, torv)          = osäkert  — randig
 *   blot (tidvis under vatten)     = osäkert  — randig
 * Mossetorv tas inte med: högmossar säger lite om forna sjöar.
 *
 * Källa: SGU, Jordarter 1:25 000–1:100 000, OGC API Features (CORS öppen),
 * samling "grundlager", fält jg2 (kod) och jg2_tx (namn). Licens CC0.
 */

const API = 'https://api.sgu.se/oppnadata/jordarter25k-100k/ogc/features/v1/collections';

/** jg2-kod → sort. Exporteras för test. */
export const SOIL_CODES = {
  6: 'sjo', // Gyttja
  16: 'sjo', // Gyttjelera (eller lergyttja)
  2306: 'sjo', // Bleke och kalkgyttja
  5: 'karr', // Kärrtorv
  75: 'karr', // Torv
  8175: 'blot', // Torv, tidvis under vatten
  8186: 'blot', // Lera–silt, tidvis under vatten
  8114: 'blot', // Oklassat område, tidvis under vatten
};

export const SOIL_INFO = {
  sjo: {
    label: 'Sjösediment',
    level: 'troligt',
    text: 'Gyttja, gyttjelera och bleke bildas på botten av sjöar. Här har det sannolikt legat en sjö, men jordartskartan säger inte när.',
  },
  karr: {
    label: 'Kärr och torvmark',
    level: 'osakert',
    text: 'Kärrtorv bildas ofta när en grund sjö växer igen, men också där marken har försumpats. Kanske en forn sjö.',
  },
  blot: {
    label: 'Tidvis under vatten',
    level: 'osakert',
    text: 'Marken står ibland under vatten. Ofta stränder kring sjöar som har sänkts eller håller på att växa igen.',
  },
};

/** Sort för en jordart, eller null om den inte säger något om sjöar. */
export function soilKind(code) {
  return SOIL_CODES[Number(code)] || null;
}

const CQL = `jg2 IN (${Object.keys(SOIL_CODES).join(',')})`;

/** Rutan runt kartvyn, utvidgad till ett rutnät så att cachen kan återanvändas. Exporteras för test. */
export function snapBox([w, s, e, n], step = 0.04) {
  const f = (v, up) => (up ? Math.ceil(v / step) : Math.floor(v / step)) * step;
  return [f(w, false), f(s, false), f(e, true), f(n, true)].map((v) => Number(v.toFixed(4)));
}

const cache = new Map();

/**
 * Sjöspår (polygoner) inom rutan [väst, syd, öst, nord] i WGS84.
 * @returns {Promise<Array>} GeoJSON-features med properties.kind
 */
export function fetchLakeSoils(box) {
  const b = snapBox(box);
  const key = b.join(',');
  if (cache.has(key)) return cache.get(key);
  const q = new URLSearchParams({
    f: 'application/geo+json',
    limit: '1000',
    bbox: key,
    'filter-lang': 'cql-text',
    filter: CQL,
  });
  const p = fetch(`${API}/grundlager/items?${q}`)
    .then((r) => {
      if (!r.ok) throw new Error(`SGU ${r.status}`);
      return r.json();
    })
    .then((j) => (j.features || [])
      .map((f) => ({ ...f, properties: { ...f.properties, kind: soilKind(f.properties.jg2) } }))
      .filter((f) => f.properties.kind));
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  return p;
}

const atCache = new Map();

/** Jordarten precis vid en punkt (grundlagret). */
export function soilAt(point) {
  const key = `${point.lat.toFixed(4)},${point.lon.toFixed(4)}`;
  if (atCache.has(key)) return atCache.get(key);
  const dLat = 15 / 111320;
  const dLon = 15 / (111320 * Math.cos((point.lat * Math.PI) / 180));
  const q = new URLSearchParams({
    f: 'application/geo+json',
    limit: '20',
    bbox: [point.lon - dLon, point.lat - dLat, point.lon + dLon, point.lat + dLat].map((v) => v.toFixed(6)).join(','),
  });
  const p = fetch(`${API}/grundlager/items?${q}`)
    .then((r) => {
      if (!r.ok) throw new Error(`SGU ${r.status}`);
      return r.json();
    })
    .then((j) => {
      const fs = j.features || [];
      // Föredra en sjöjordart om flera polygoner möts här.
      const f = fs.find((x) => soilKind(x.properties.jg2)) || fs[0];
      if (!f) return null;
      return { code: f.properties.jg2, name: f.properties.jg2_tx, kind: soilKind(f.properties.jg2) };
    });
  atCache.set(key, p);
  p.catch(() => atCache.delete(key));
  return p;
}

/* ── Gamla stränder: fysiska spår av forntida stränder ───────────────── */
// Samlingen "linjer" (fält sl/sl_tx) och klapperfält i "grundlager" (jg2 = 34).

/** sl-kod → sort. Exporteras för test. */
export const SHORE_CODES = { 3234: 'strandvall', 3331: 'fornstrand', 3336: 'hk' };
const KLAPPER = 34;

export const SHORE_INFO = {
  strandvall: {
    label: 'Strandvall',
    text: 'En vall av sten, grus eller sand som vågorna byggde vid en forntida strand – ett fysiskt spår av att vattnet en gång stod här.',
  },
  fornstrand: {
    label: 'Fornstrand',
    text: 'En tydlig forntida strandlinje i terrängen.',
  },
  hk: {
    label: 'Högsta kustlinjen',
    text: 'Den högsta nivå havet nådde efter istiden. Mark ovanför linjen har aldrig legat under havet.',
  },
  klapper: {
    label: 'Klapper',
    text: 'Rundslipade stenar som vågorna sköljt rena vid en forntida strand.',
  },
};

export function shoreKind(props = {}) {
  if (Number(props.jg2) === KLAPPER) return 'klapper';
  return SHORE_CODES[Number(props.sl)] || null;
}

const shoreCache = new Map();

/** Strandvallar, fornstränder, högsta kustlinjen och klapperfält inom rutan. */
export function fetchShoreTraces(box) {
  const b = snapBox(box);
  const key = b.join(',');
  if (shoreCache.has(key)) return shoreCache.get(key);
  const get = (col, cql) => fetch(`${API}/${col}/items?${new URLSearchParams({
    f: 'application/geo+json', limit: '1000', bbox: key, 'filter-lang': 'cql-text', filter: cql,
  })}`).then((r) => {
    if (!r.ok) throw new Error(`SGU ${r.status}`);
    return r.json();
  });
  const p = Promise.all([
    get('linjer', `sl IN (${Object.keys(SHORE_CODES).join(',')})`),
    get('grundlager', `jg2 = ${KLAPPER}`),
  ]).then(([l, g]) => [...(g.features || []), ...(l.features || [])]
    .map((f) => ({ ...f, properties: { ...f.properties, kind: shoreKind(f.properties) } }))
    .filter((f) => f.properties.kind));
  shoreCache.set(key, p);
  p.catch(() => shoreCache.delete(key));
  return p;
}
