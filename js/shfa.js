/**
 * shfa.js — Bilder från platsen: Svenskt hällristningsforskningsarkiv (SHFA)
 * via K-samsök (kulturarvsdata.se). Öppet API, ingen nyckel, CORS tillåtet.
 *
 * Lämningsnumret (t.ex. L1967:3294) går inte att söka på direkt, så vi söker
 * i en liten ruta runt lämningen och sorterar sedan:
 *   exact — bildens lämningsnummer = lämningens  → säkert samma lämning
 *   near  — annan/okänd lämning i närheten       → osäkert vilken häll
 *
 * Bildernas "thumbnail" i K-samsök är originalet (flera MB). Vi använder
 * därför arkivets IIIF-server och ber om en lagom storlek.
 * Bara bilder med öppen licens visas (CC BY, CC BY-SA, CC0, public domain).
 */

const API = 'https://kulturarvsdata.se/ksamsok/api';
const OPEN = {
  by: 'CC BY',
  'by-sa': 'CC BY-SA',
  cc0: 'CC0',
  pdmark: 'Fri från upphovsrätt',
};

export function licenseOf(url = '') {
  const m = String(url).match(/license#([a-z0-9-]+)/i);
  const key = m ? m[1].toLowerCase() : null;
  return key && OPEN[key] ? { key, label: OPEN[key] } : null;
}

export function iiifSized(highres, px) {
  if (!highres || !/\/iiif\//.test(highres)) return null;
  return highres.replace(/\/full\/[^/]+\/0\/default\.jpg$/, `/full/!${px},${px}/0/default.jpg`);
}

function asArray(x) {
  return Array.isArray(x) ? x : x ? [x] : [];
}

function distM(a, b) {
  const dy = (a.lat - b.lat) * 111320;
  const dx = (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

/** Gör om en post (recordSchema=presentation, JSON) till ett bildobjekt. */
export function parseItem(it) {
  const img = asArray(it['pres:image'])[0];
  if (!img) return null;
  const lic = licenseOf(img['pres:mediaLicense']);
  if (!lic) return null;
  const src = asArray(img['pres:src']);
  const hi = (src.find((s) => s.type === 'highres') || {}).content;
  const small = iiifSized(hi, 480);
  if (!small) return null;
  const coord = it['georss:where'] && it['georss:where']['gml:Point'] &&
    it['georss:where']['gml:Point']['gml:coordinates'];
  const c = coord && String(coord.content || coord).split(',').map(Number);
  const desc = String(it['pres:description'] || '');
  const year = (desc.match(/Årtal:\s*(\d{4})/) || [])[1] || null;
  const html = asArray(it['pres:representations'] && it['pres:representations']['pres:representation'])
    .find((r) => r.format === 'HTML');
  return {
    id: String(it['pres:id']),
    lamning: it['pres:idLabel'] || null,
    type: it['pres:type'] || 'Bild',
    label: it['pres:itemLabel'] || '',
    byline: img['pres:byline'] && img['pres:byline'] !== '-' ? img['pres:byline'] : null,
    year,
    license: lic.label,
    src: small,
    large: iiifSized(hi, 1400),
    page: html ? html.content.replace(/^http:/, 'https:') : null,
    lat: c && Number.isFinite(c[1]) ? c[1] : null,
    lon: c && Number.isFinite(c[0]) ? c[0] : null,
  };
}

/** Sortera bilder i samma lämning / i närheten (testbar utan nät). */
export function sortImages(items, place, radiusM) {
  const exact = [];
  const near = [];
  const seen = new Set();
  for (const p of items) {
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    if (p.lamning && place.id && p.lamning === place.id) exact.push(p);
    else if (p.lat != null && distM(place, p) <= radiusM) near.push(p);
  }
  const order = (a, b) => (a.type === 'Foto' ? 0 : 1) - (b.type === 'Foto' ? 0 : 1);
  return { exact: exact.sort(order), near: near.sort((a, b) => distM(place, a) - distM(place, b)) };
}

/** Lämningstyper där arkivet troligen har bilder. */
export function mayHaveRockArtImages(place) {
  return place.type === 'hallristning' || place.type === 'runsten' ||
    /häll|skålgrop|run/i.test(place.typeLabel || '');
}

export async function fetchImages(place, { radiusM } = {}) {
  const r = radiusM || Math.max(80, (place.errorM || 0) * 2 + 40);
  const dLat = r / 111320;
  const dLon = r / (111320 * Math.cos((place.lat * Math.PI) / 180));
  const box = [place.lon - dLon, place.lat - dLat, place.lon + dLon, place.lat + dLat]
    .map((v) => v.toFixed(5)).join(' ');
  const q = new URLSearchParams({
    method: 'search',
    hitsPerPage: '60',
    recordSchema: 'presentation',
    query: `serviceOrganization=shfa AND boundingBox=/WGS84 "${box}"`,
  });
  const res = await fetch(`${API}?${q}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`K-samsök ${res.status}`);
  const j = await res.json();
  const recs = asArray(j.result && j.result.records && (j.result.records.record || j.result.records));
  const items = recs.map((x) => parseItem(x['pres:item'] || (x.record && x.record['pres:item']) || {}));
  return { ...sortImages(items, place, r), total: (j.result && j.result.totalHits) || 0, radiusM: r };
}
