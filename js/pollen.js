/**
 * pollen.js — Pollenprover som belägg (Neotoma / European Pollen Database).
 *
 * Neotomas API saknar CORS, så appen läser ett förbehandlat utdrag:
 * data/pollen-se.json (uttag via api.neotomadb.org v2.0, CC BY 4.0).
 * Varje rad är en provserie (borrkärna) med plats, höjd och åldersspann
 * (kalibrerade år före 1950 när "calibrated" = 1).
 *
 * Det här är det appen VET (uppmätt: här har någon borrat och räknat pollen),
 * till skillnad från modellerna. Skogsuppskattningen (REVEALS) bygger på
 * sådana prover.
 */

const URL = 'data/pollen-se.json';
let loading = null;

export function loadPollen() {
  if (!loading) {
    loading = fetch(URL)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => (d && Array.isArray(d.rows) ? d.rows.map(toSite) : []))
      .catch(() => []);
  }
  return loading;
}

function toSite(r) {
  const [siteid, name, lat, lon, alt, datasetid, ageold, ageyoung, calibrated, doi, description] = r;
  return { siteid, name, lat, lon, alt, datasetid, ageold, ageyoung, calibrated: !!calibrated, doi, description };
}

function km(a, b) {
  const dy = (a.lat - b.lat) * 111.32;
  const dx = (a.lon - b.lon) * 111.32 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(dx, dy);
}

/**
 * Närmaste provserier (en per lokal), med om de täcker vald tid.
 * @returns {Array<{...site, distanceKm:number, covers:boolean|null}>}
 */
export function nearestSites(sites, point, bp, { maxKm = 120, limit = 4 } = {}) {
  const seen = new Map();
  for (const s of sites) {
    const d = km(point, s);
    if (d > maxKm) continue;
    const covers = s.ageold == null ? null : bp <= s.ageold && bp >= Math.max(-100, s.ageyoung);
    const prev = seen.get(s.siteid);
    // En rad per lokal: föredra den serie som täcker vald tid.
    if (!prev || (covers && !prev.covers)) seen.set(s.siteid, { ...s, distanceKm: d, covers });
  }
  return [...seen.values()].sort((a, b) => a.distanceKm - b.distanceKm).slice(0, limit);
}

/** Svensk etikett för lokaltyp utifrån Neotomas engelska beskrivning. */
export function siteKind(desc = '', name = '') {
  const t = `${desc} ${name}`.toLowerCase();
  if (/bog|mire|fen|moss|peat|myr/.test(t)) return 'mosse/myr';
  if (/lake|sjö|sjon|tjärn|träsk|vatn|javri|jávri|pool|kettle|göl|gyl/.test(t)) return 'sjö';
  return 'lokal';
}
