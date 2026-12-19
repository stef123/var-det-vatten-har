/**
 * heritage.js — Fornlämningar i närheten: runristningar, hällristningar, dösar …
 *
 * Huvudkälla: Riksantikvarieämbetets Kulturmiljöregister (KMR), samma data som
 * Fornsök, via RAÄ:s öppna visningstjänst (WMS GetFeatureInfo, JSON, CORS öppet):
 *   https://pub.raa.se/visning/lamningar_v1/wms
 * Lagret visas bara vid inzoomade skalor (≤ ca 28 m/pixel) och en fråga når
 * ca 1 km ut, så större radier hämtas som ett litet rutnät av frågor.
 * Reserv: OpenStreetMap via Overpass om RAÄ inte svarar.
 *
 * Säkerhet (samma grammatik som resten av appen):
 *  - Position: uppmätt, med registrets egen lägesosäkerhet (± medelfel i m).
 *  - Ålder: TYPISK datering för lämningstypen, inte den enskilda lämningens.
 *    Snäva typer (dös, gånggrift, hällkista, runristning) = troligt; breda
 *    (hög, röse, stensättning, gravfält …) = osäkert; okänd = vet inte.
 *  - "Möjlig fornlämning" är själv en osäkerhet och skrivs ut.
 */

const RAA_WMS = 'https://pub.raa.se/visning/lamningar_v1/wms';
const RAA_LAYERS = 'fornlamning,mojligfornlamning,ovrkulthistlamning';
const RAA_PROPS = 'lamningstyp,namn,raa_nummer,lamningsnummer,antikvarisk_bedomning,inmatning_medelfel_meter,matmetod,url,mittpunkt';
const RAA_QUERY_RADIUS_M = 1400; // bbox-halva vid 101 px ⇒ ≈ 28 m/px (lagrets gräns)
const RAA_REACH_M = 1000; // en fråga träffar säkert inom ca 1 km
const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const TIMEOUT_MS = 20000;
const cache = new Map();

/**
 * Lämningstyper. bp = typisk tidpunkt (år före 1950, jämna hundratal som tidslinjen), from/to = typiskt spann
 * (BP), level = säkerhet för dateringen. Svensk standardindelning, avrundad.
 * glyph = SVG-path i 24×24 (används både i HTML och på canvas via Path2D).
 */
export const TYPES = {
  runsten: {
    label: 'Runristning', plural: 'Runristningar',
    from: 1050, to: 820, bp: 900, level: 'troligt',
    span: 'oftast vikingatid, ca 900–1130 e.Kr.',
    glyph: 'M8 21V9c0-3.5 1.8-6 4-6s4 2.5 4 6v12M5 21h14M10.5 9.5c2.5.5 2.5 3.5 0 4s-2.5 3.5 0 4',
  },
  hallristning: {
    label: 'Hällristning', plural: 'Hällristningar',
    from: 3650, to: 2450, bp: 3000, level: 'troligt',
    span: 'oftast bronsålder, ca 1700–500 f.Kr.',
    glyph: 'M3 12h18M4 12l3 5h10l3-5M3 12l-1-3M21 12l1-3M8 12V8M12 12V7M16 12V8',
  },
  dos: {
    label: 'Dös', plural: 'Dösar',
    from: 5450, to: 5250, bp: 5400, level: 'troligt',
    span: 'tidig bondestenålder, ca 3500–3300 f.Kr.',
    glyph: 'M3 9.5h18M6 9.5V19M12 9.5V19M18 9.5V19M2 19h20M5 9.5c1-2 13-2 14 0',
  },
  ganggrift: {
    label: 'Gånggrift', plural: 'Gånggrifter',
    from: 5250, to: 4950, bp: 5100, level: 'troligt',
    span: 'bondestenålder, ca 3300–3000 f.Kr.',
    glyph: 'M3 9h12M5 9v10M13 9v10M15 13h6M15 17h6M2 19h20M4 9c1-2 9-2 10 0',
  },
  skeppssattning: {
    label: 'Skeppssättning', plural: 'Skeppssättningar',
    from: 3050, to: 900, bp: 2500, level: 'osakert',
    span: 'yngre bronsålder eller vikingatid',
    glyph: 'M2 12c4-5 16-5 20 0c-4 5-16 5-20 0z',
  },
  hallkista: {
    label: 'Hällkista', plural: 'Hällkistor',
    from: 4300, to: 3650, bp: 4000, level: 'troligt',
    span: 'senneolitikum, ca 2350–1700 f.Kr.',
    glyph: 'M4 9h16M5 9v10M19 9v10M12 9v10M2 19h20M4 9l2-3h12l2 3',
  },
  rose: {
    label: 'Röse', plural: 'Rösen',
    from: 3650, to: 2450, bp: 3000, level: 'osakert',
    span: 'oftast bronsålder, men varierar',
    glyph: 'M3 19l3-5 3 1 3-5 3 3 3-1 3 7zM2 19h20',
  },
  stensattning: {
    label: 'Stensättning', plural: 'Stensättningar',
    from: 3650, to: 900, bp: 2300, level: 'osakert',
    span: 'bronsålder till vikingatid — brett spann',
    glyph: 'M12 6a7 5 0 1 0 0 10a7 5 0 1 0 0-10M5 11h0M19 11h0M12 6h0M12 16h0M7 7.5h0M17 7.5h0M7 14.5h0M17 14.5h0',
  },
  boplats: {
    label: 'Boplats', plural: 'Boplatser',
    from: null, to: null, bp: null, level: 'okant',
    span: 'ålder okänd — stenåldersboplatser låg ofta vid dåtidens strand',
    glyph: 'M4 19l8-12 8 12M8 19l4-6 4 6M2 19h20',
  },
  gravhog: {
    label: 'Gravhög', plural: 'Gravhögar',
    from: 3650, to: 900, bp: 2300, level: 'osakert',
    span: 'bronsålder till vikingatid — brett spann',
    glyph: 'M2 19c2.5-8 17.5-8 20 0M2 19h20',
  },
  gravfalt: {
    label: 'Gravfält', plural: 'Gravfält',
    from: 2450, to: 900, bp: 1700, level: 'osakert',
    span: 'oftast järnålder, ca 500 f.Kr.–1050 e.Kr.',
    glyph: 'M1 19c1.5-5 7.5-5 9 0M8 19c1.5-6 8.5-6 10 0M15 19c1.5-4 6.5-4 8 0M1 19h22',
  },
  fornborg: {
    label: 'Fornborg', plural: 'Fornborgar',
    from: 1750, to: 1350, bp: 1500, level: 'osakert',
    span: 'oftast äldre järnålder, ca 200–600 e.Kr.',
    glyph: 'M3 17c0-6 4-10 9-10s9 4 9 10M6 17c0-4 2.5-7 6-7s6 3 6 7M1 17h22',
  },
  ovrig: {
    label: 'Fornlämning', plural: 'Övriga fornlämningar',
    from: null, to: null, bp: null, level: 'okant',
    span: 'ålder okänd',
    glyph: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 9v6M9 12h6',
  },
};

/** Typ utifrån RAÄ:s lämningstyp (Kulturmiljöregistrets vokabulär). */
export function classifyRaa(lamningstyp = '') {
  const t = String(lamningstyp).toLowerCase();
  if (/runristning|runsten/.test(t)) return 'runsten';
  if (/hällristning|hällmålning|skålgrop/.test(t)) return 'hallristning';
  if (/^dös/.test(t)) return 'dos';
  if (/gånggrift/.test(t)) return 'ganggrift';
  if (/hällkista/.test(t)) return 'hallkista';
  if (/skeppssättning/.test(t)) return 'skeppssattning';
  if (/gravfält|grav- och boplats/.test(t)) return 'gravfalt';
  if (/^hög|gravhög/.test(t)) return 'gravhog';
  if (/röse/.test(t)) return 'rose';
  if (/stensättning|domarring|treudd|resta stenar|rest sten/.test(t)) return 'stensattning';
  if (/fornborg|borgruin|vallanläggning/.test(t)) return 'fornborg';
  if (/boplats/.test(t)) return 'boplats';
  return 'ovrig';
}

/** Typ utifrån OSM-taggar (svenska konventioner + vanliga varianter). */
export function classify(tags = {}) {
  const t = (k) => String(tags[k] || '').toLowerCase();
  const name = t('name');
  const site = t('archaeological_site') || t('site_type');
  const meg = t('megalith_type');
  if (t('historic') === 'rune_stone') return 'runsten';
  if (site === 'petroglyph' || t('historic') === 'petroglyph' || /hällristning/.test(name)) return 'hallristning';
  if (meg === 'dolmen' || /\bdös\b|dösen/.test(name)) return 'dos';
  if (meg === 'passage_grave' || /gånggrift/.test(name)) return 'ganggrift';
  if (meg === 'ship_setting' || site === 'ship_setting' || /skeppssättning|domarring/.test(name)) {
    return /domarring/.test(name) ? 'gravfalt' : 'skeppssattning';
  }
  if (site === 'hillfort' || t('fortification_type') === 'hillfort' || /fornborg|borg$/.test(name)) return 'fornborg';
  if (site === 'necropolis' || site === 'grave_field' || /gravfält/.test(name)) return 'gravfalt';
  if (t('historic') === 'tumulus' || site === 'tumulus' || /gravhög|hög$|kummel|röse/.test(name)) return 'gravhog';
  return 'ovrig';
}

/** Länk till Fornsök/kulturarvsdata när OSM har en RAÄ-referens. */
export function registryLink(tags = {}) {
  const ref = tags['ref:SE:raa'] || tags['ref:raa'] || '';
  if (/^\d{8,}$/.test(ref)) return { url: `https://kulturarvsdata.se/raa/fmi/html/${ref}`, ref };
  if (ref) return { url: null, ref };
  return null;
}

function distM(a, b) {
  const dy = (a.lat - b.lat) * 111320;
  const dx = (a.lon - b.lon) * 111320 * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

export function bearing(a, b) {
  const dy = (b.lat - a.lat) * 111320;
  const dx = (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

function bboxAround(c, r) {
  const dLat = r / 111320;
  const dLon = r / (111320 * Math.cos((c.lat * Math.PI) / 180));
  // WMS 1.3.0 + EPSG:4326 = axelordning lat,lon
  return [c.lat - dLat, c.lon - dLon, c.lat + dLat, c.lon + dLon].map((v) => v.toFixed(5)).join(',');
}

function raaUrl(center, cql = null) {
  const q = new URLSearchParams({
    service: 'WMS', version: '1.3.0', request: 'GetFeatureInfo',
    layers: RAA_LAYERS, query_layers: RAA_LAYERS, crs: 'EPSG:4326',
    bbox: bboxAround(center, RAA_QUERY_RADIUS_M), width: '101', height: '101', i: '50', j: '50',
    info_format: 'application/json', feature_count: '300', buffer: '50', propertyName: RAA_PROPS,
  });
  // Ett filter per lager (GeoServer), åtskilda med semikolon.
  if (cql) q.set('CQL_FILTER', RAA_LAYERS.split(',').map(() => cql).join(';'));
  return `${RAA_WMS}?${q}`;
}

/** Hur långt en enda fråga säkert når (m). */
export const RAA_REACH = RAA_REACH_M;

/** En fråga runt en punkt, valfritt filtrerad på lämningstyp (CQL). Ger GeoJSON-features. */
export async function fetchRaaFeatures(center, cql = null) {
  const j = await fetchJson(raaUrl(center, cql));
  return j.features || [];
}

/** Frågepunkter: en för ca 1 km, sju (sexhörning) för ca 2 km. */
function queryCenters(point, radiusM) {
  if (radiusM <= RAA_REACH_M) return [point];
  const step = 1600; // m mellan mittpunkterna
  const out = [point];
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3;
    out.push({
      lat: point.lat + (step * Math.cos(a)) / 111320,
      lon: point.lon + (step * Math.sin(a)) / (111320 * Math.cos((point.lat * Math.PI) / 180)),
    });
  }
  return out;
}

const BEDOMNING = {
  Fornlämning: 'Fornlämning',
  'Möjlig fornlämning': 'Möjlig fornlämning',
  'Övrig kulturhistorisk lämning': 'Övrig kulturhistorisk lämning',
};

/** Normalisera RAÄ GeoJSON till lista (inom radien, sorterad). Exporteras för test. */
export function normalizeRaa(features, point, radiusM) {
  const seen = new Set();
  const out = [];
  for (const f of features || []) {
    const p = f.properties || {};
    const c = (f.geometry && f.geometry.type === 'Point' && f.geometry.coordinates) ||
      (p.mittpunkt && p.mittpunkt.coordinates);
    if (!c) continue;
    const key = p.lamningsnummer || p.url || f.id;
    if (seen.has(key)) continue;
    seen.add(key);
    const pos = { lat: c[1], lon: c[0] };
    const d = distM(point, pos);
    if (d > radiusM) continue;
    const type = classifyRaa(p.lamningstyp);
    out.push({
      id: key,
      type,
      typeLabel: p.lamningstyp || TYPES[type].label,
      name: p.namn || p.lamningstyp || TYPES[type].label,
      ref: p.raa_nummer || p.lamningsnummer || null,
      bedomning: BEDOMNING[p.antikvarisk_bedomning] || p.antikvarisk_bedomning || null,
      errorM: typeof p.inmatning_medelfel_meter === 'number' ? p.inmatning_medelfel_meter : null,
      method: p.matmetod || null,
      lat: pos.lat,
      lon: pos.lon,
      distanceM: d,
      bearing: bearing(point, pos),
      registry: p.url ? { url: p.url, ref: p.raa_nummer || p.lamningsnummer } : null,
      wikipedia: null,
      osmUrl: null,
      source: 'raa',
    });
  }
  return out.sort((a, b) => a.distanceM - b.distanceM);
}

/** Normalisera Overpass-svar (reserv) till samma form. Exporteras för test. */
export function normalize(json, point) {
  const seen = new Set();
  const out = [];
  for (const el of (json && json.elements) || []) {
    const lat = el.lat ?? (el.center && el.center.lat);
    const lon = el.lon ?? (el.center && el.center.lon);
    if (lat == null || lon == null) continue;
    const tags = el.tags || {};
    const ref = tags['ref:SE:raa'] || tags['ref:raa'];
    const key = ref || `${el.type}/${el.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const type = classify(tags);
    const pos = { lat, lon };
    const T = TYPES[type];
    out.push({
      id: `${el.type}/${el.id}`,
      type,
      typeLabel: T.label,
      name: tags.name || (tags.ref ? `${T.label} ${tags.ref}` : T.label),
      ref: tags.ref || null,
      bedomning: null,
      errorM: null,
      method: null,
      lat,
      lon,
      distanceM: distM(point, pos),
      bearing: bearing(point, pos),
      registry: registryLink(tags),
      wikipedia: tags.wikipedia || null,
      osmUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    });
  }
  return out.sort((a, b) => a.distanceM - b.distanceM);
}

async function fetchJson(url, init) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRaa(point, radiusM) {
  const results = await Promise.all(queryCenters(point, radiusM).map((c) => fetchJson(raaUrl(c))));
  return normalizeRaa(results.flatMap((r) => r.features || []), point, radiusM);
}

function osmQuery(point, radiusM) {
  const a = `(around:${Math.round(radiusM)},${point.lat.toFixed(5)},${point.lon.toFixed(5)})`;
  return `[out:json][timeout:20];(
    nwr["historic"~"^(rune_stone|archaeological_site|tumulus|petroglyph)$"]${a};
    nwr["historic"="fort"]["fortification_type"="hillfort"]${a};
  );out center tags 150;`;
}

async function fetchOsm(point, radiusM) {
  const body = 'data=' + encodeURIComponent(osmQuery(point, radiusM));
  let lastErr = null;
  for (const url of ENDPOINTS) {
    try {
      const json = await fetchJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      return normalize(json, point).map((p) => ({ ...p, source: 'osm' }));
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Overpass svarade inte');
}

/**
 * Hämta lämningar inom radiusM (m). RAÄ först, OpenStreetMap som reserv.
 * @returns {Promise<{status:'ok'|'error', source:'raa'|'osm'|null, places:Array, radiusM:number}>}
 */
export async function fetchNearby(point, radiusM = 1000) {
  const key = `${point.lat.toFixed(4)}|${point.lon.toFixed(4)}|${radiusM}`;
  if (cache.has(key)) return cache.get(key);
  let result;
  try {
    result = { status: 'ok', source: 'raa', places: await fetchRaa(point, radiusM), radiusM };
  } catch (err) {
    console.warn('[lämningar] RAÄ svarade inte, provar OpenStreetMap:', err);
    try {
      result = { status: 'ok', source: 'osm', places: await fetchOsm(point, radiusM), radiusM };
    } catch (err2) {
      console.warn('[lämningar]', err2);
      return { status: 'error', source: null, places: [], radiusM };
    }
  }
  cache.set(key, result);
  return result;
}

/** Liten SVG-symbol för en typ. */
export function glyphSvg(type, size = 28) {
  const g = (TYPES[type] || TYPES.ovrig).glyph;
  return `<svg class="glyph" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="${g}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
