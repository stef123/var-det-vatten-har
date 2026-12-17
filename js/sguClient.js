/**
 * sguClient.js — Datalager mot SGU:s öppna OGC API för Strandförskjutningsmodellen.
 *
 * Tjänst (verifierad):
 *   https://api.sgu.se/oppnadata/strandforskjutningsmodell/ogc/features/v1
 *
 * Datamodellen:
 *   - 14 collectioner i hundraårs-buckets: bp1-900, bp1000-1900, …, bp13000-13500
 *     (dvs. 1–13 500 år före 1950).
 *   - Varje feature är en polygon (hav / sjö / inlandsis) för EXAKT en bucket
 *     (properties.bp, t.ex. "8200"), med geometri i WGS84 (CRS84).
 *   - Klass: properties.description ("Hav…", "Sjö…", "Inlandsis") + code
 *     (1 = Hav, 4 = Sjö, 5 = Inlandsis — vi klassificerar på texten, robustast).
 *   - CORS: Access-Control-Allow-Origin: * (fungerar direkt från webbläsaren).
 *
 * Appens logik:
 *   - Punkten testas mot polygonerna (punkt-i-polygon) för valt bucket.
 *   - "Osäkerhetsbandet" är här ett AVSTÅND till strandkanten:
 *     ≤ osäkerhetszonen (se uncertainty.js) från kanten → nära strandkanten; djupare inuti → vatten/is;
 *     längre utanför → land.
 *   - Svaren cachas i minnet (samma punkt + bucket spammade inte API:t).
 */

import {
  pointInPolygon,
  distanceToBoundaryMeters,
  nearestBoundaryPoint,
  bboxAroundPoint,
} from './geom.js';
import { uncertaintyBandMeters, classifyFromProximity } from './uncertainty.js';

// ── Konfiguration ──────────────────────────────────────────────────────
const SGU_BASE_URL =
  'https://api.sgu.se/oppnadata/strandforskjutningsmodell/ogc/features/v1';

/**
 * Bbox-radie (m) runt punkten vid query. Måste vara STÖRRE än osäkerhetszonen,
 * annars kan en strandkant inom zonen missas och punkten felaktigt bli "land".
 * Polygoner som punkten ligger inuti returneras alltid (bbox:en skär dem).
 * Ingen polygon inom radien ⇒ punkten är > radien från all strandkant ⇒ land.
 */
const BBOX_MARGIN_M = 200;
/**
 * Minsta sökradie (m). Större än zonen så att kartan kan visa vattnet runt
 * platsen (≈ en kartvy i zoom 13). Kostar nästan inget extra: havspolygonen
 * hämtas ändå hel så fort den skär sökytan.
 */
export const MAP_CONTEXT_RADIUS_M = 3000;
function bboxRadiusFor(bandM) {
  return Math.max(bandM + BBOX_MARGIN_M, MAP_CONTEXT_RADIUS_M);
}

/**
 * Sökrutan låses till ett rutnät (ca 550 m) och görs lite större, så att
 * närliggande platser (GPS-brus, tryck bredvid) ger exakt samma URL.
 * Då kan service workern återanvända svaret i stället för att fråga SGU igen.
 */
const SNAP_LAT = 0.005; // ≈ 556 m
const SNAP_LON = 0.01; // ≈ 580 m vid 58° N
const SNAP_MARGIN_M = 700; // täcker avståndet från punkten till rutnätsmitten
export function snappedBbox(point, radiusM) {
  const lat = Math.round(point.lat / SNAP_LAT) * SNAP_LAT;
  const lon = Math.round(point.lon / SNAP_LON) * SNAP_LON;
  return bboxAroundPoint(lon, lat, radiusM + SNAP_MARGIN_M).map((v) => Number(v.toFixed(5)));
}

const REQUEST_TIMEOUT_MS = 15000;
const MAX_FEATURES = 200;

// ── År → bucket/collection ─────────────────────────────────────────────

/** 0 = "nu" (modellen har bucket bp=1, år 1949). */
export const YEAR_MIN_BP = 0;
export const YEAR_MAX_BP = 13500;

/** Mappa ett år (BP) till närmaste hundraårs-bucket som modellen har. */
export function bucketForYear(yearsBP) {
  if (yearsBP < 50) return 1; // "nu" → bucket 1 (1949)
  if (yearsBP > 12950) return yearsBP >= 13250 ? 13500 : 13000;
  return Math.round(yearsBP / 100) * 100;
}

/** Vilken collection som innehåller bucketen. */
export function collectionForBucket(bucket) {
  if (bucket <= 900) return 'bp1-900';
  if (bucket >= 13000) return 'bp13000-13500'; // sista fönstret är 13 000–13 500
  const windowStart = Math.floor(bucket / 1000) * 1000;
  return `bp${windowStart}-${windowStart + 900}`;
}

// ── Cache ──────────────────────────────────────────────────────────────
// Resultaten innehåller geometrier (~100–500 kB/st) — begränsa antalet.
const CACHE_MAX = 40;
const cache = new Map();
const inflight = new Map(); // samma fråga två gånger samtidigt ⇒ ett anrop

function cachePut(key, value) {
  cache.set(key, value);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

/**
 * Serverfilter per hundraårssteg (CQL). Varje collection innehåller tio steg;
 * utan filter hämtas alla tio (≈1,4 MB i Stockholm) fast bara ett används.
 * Med filter ≈170 kB. Stöds inte filtret faller vi tillbaka och minns det.
 */
let serverFilterWorks = true;

/** Rensa cachen (t.ex. vid felsökning). */
export function clearCache() {
  cache.clear();
}

// ── Offentlig API ──────────────────────────────────────────────────────

/**
 * Fråga modellen: var ligger punkten (hav/sjö/is/land) vid valt år?
 *
 * @param {{lon:number, lat:number}} point WGS84-punkt
 * @param {number} yearsBP År före 1950 (0 = nu)
 * @param {number|null} [gpsAccuracyM] GPS-noggrannhet (m), vidgar osäkerhetszonen
 * @returns {Promise<object>} {
 *   status: 'water'|'land'|'ice'|'uncertain'|'no_data'|'error',
 *   kind: 'hav'|'issjö'|'sjö'|'is'|null, // vilken klass punkten ligger i
 *   distanceM: number|null,          // avstånd till strandkanten (m)
 *   bucket: number,                  // bucketen modellen svarade på
 *   bandM: number,                   // osäkerhetszonens bredd (m)
 *   searchRadiusM: number,           // hur långt ut vi letade efter strand (m)
 *   features: object[],              // GeoJSON-polygoner för vald period (kartan)
 *   collection: string,
 *   sourceUrl: string,
 *   note: string|null,
 * }
 */
export async function queryForYear(point, yearsBP, gpsAccuracyM = null) {
  const bucket = bucketForYear(yearsBP);
  const collection = collectionForBucket(bucket);
  const bandM = uncertaintyBandMeters(gpsAccuracyM);
  const key = `${point.lon.toFixed(5)}|${point.lat.toFixed(5)}|${bucket}|${bandM}`;
  if (cache.has(key)) return cache.get(key);
  if (inflight.has(key)) return inflight.get(key);

  const p = doQuery(point, bucket, collection, bandM)
    .then((result) => {
      // Cacha inte fel — då kan användaren försöka igen.
      if (result.status !== 'error') cachePut(key, result);
      return result;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// ── Internt ────────────────────────────────────────────────────────────

async function doQuery(point, bucket, collection, bandM) {
  const searchRadiusM = bboxRadiusFor(bandM);
  const [west, south, east, north] = snappedBbox(point, searchRadiusM);
  const baseUrl =
    `${SGU_BASE_URL}/collections/${collection}/items` +
    `?bbox=${west},${south},${east},${north}&limit=${MAX_FEATURES}`;
  const filteredUrl =
    baseUrl + `&filter-lang=cql-text&filter=${encodeURIComponent(`bp='${bucket}'`)}`;

  let data;
  let url = serverFilterWorks ? filteredUrl : baseUrl;
  try {
    try {
      data = await fetchJson(url);
    } catch (err) {
      // 4xx på filtrerad fråga ⇒ servern förstår inte filtret: prova utan.
      if (url === filteredUrl && err && err.status >= 400 && err.status < 500) {
        serverFilterWorks = false;
        url = baseUrl;
        data = await fetchJson(url);
      } else {
        throw err;
      }
    }
  } catch (err) {
    return {
      status: 'error',
      kind: null,
      distanceM: null,
      bucket,
      bandM,
      searchRadiusM,
      features: [],
      collection,
      sourceUrl: url,
      note: err && err.message ? `Kunde inte hämta SGU-data: ${err.message}` : 'Kunde inte hämta SGU-data.',
    };
  }

  // Endast features för exakt vald bucket.
  // "Idag" (bucket 1 = 1949): SGU:s sjöar (kod 4) är ungefärliga, uppfyllda
  // lågpunkter i en 50 m-höjdmodell. Dagens verkliga sjöar syns i bakgrundskartan,
  // så modellens sjöar tillför bara fel (fantomsjöar i sänkor, för stora sjöar).
  const features = (data.features || []).filter(
    (f) =>
      f.geometry &&
      String(f.properties?.bp) === String(bucket) &&
      !(bucket === 1 && kindOf(f) === 'sjö')
  );

  // Fler träffar än vi hämtade? Då kan vi ha missat en polygon — säg det ärligt.
  const truncated =
    typeof data.numberMatched === 'number' &&
    data.numberMatched > (data.features || []).length;
  const truncNote = truncated
    ? 'Obs: SGU returnerade fler polygoner än appen hämtade — resultatet kan vara ofullständigt.'
    : null;

  // Ingen polygon i närheten ⇒ punkten är längre än sökradien från all strandkant ⇒ land.
  if (!features.length) {
    return {
      status: 'land',
      kind: null,
      distanceM: null,
      bucket,
      bandM,
      searchRadiusM,
      features: [],
      collection,
      sourceUrl: url,
      note: truncNote,
    };
  }

  // Inuti någon polygon? (närmast kanten vinner vid överlapp)
  let insideKind = null;
  let insideDist = Infinity;
  let insideFeature = null;
  for (const f of features) {
    if (pointInPolygon(point.lon, point.lat, f.geometry)) {
      const d = distanceToBoundaryMeters(point.lon, point.lat, f.geometry, point.lat);
      if (d < insideDist) {
        insideDist = d;
        insideKind = kindOf(f);
        insideFeature = f;
      }
    }
  }

  // Närmaste strandkant (inuti: till sin egen polygon; utanför: till den
  // närmaste polygonen) — både avstånd och punkt (för kamerans riktning).
  let nearest = null;
  const candidates = insideFeature ? [insideFeature] : features;
  for (const f of candidates) {
    const n = nearestBoundaryPoint(point.lon, point.lat, f.geometry, point.lat);
    if (n && (!nearest || n.distanceM < nearest.distanceM)) nearest = n;
  }
  const distanceM = nearest ? nearest.distanceM : Infinity;

  const status = classifyFromProximity(insideKind, distanceM, bandM);
  return {
    status,
    kind: insideKind,
    distanceM: isFinite(distanceM) ? Math.round(distanceM) : null,
    nearest: nearest ? { lon: nearest.lon, lat: nearest.lat } : null,
    bucket,
    bandM,
    searchRadiusM,
    features, // för kartan (endast vald period)
    collection,
    sourceUrl: url,
    note: truncNote,
  };
}

/**
 * Klassificera en feature. Enligt SGU:s produktbeskrivning (v1.0):
 *   code 1 = hav, 2 = issjö (t.ex. Baltiska issjön), 4 = sjö (ungefärlig,
 *   "uppfyllda" lågpunkter), 5 = inlandsis.
 * Faller tillbaka på description-texten om code saknas.
 */
export function kindOf(feature) {
  const p = feature.properties || {};
  const code = Number(p.code ?? p.Code);
  if (code === 1) return 'hav';
  if (code === 2) return 'issjö';
  if (code === 4) return 'sjö';
  if (code === 5) return 'is';
  const d = String(p.description ?? p.Description ?? '');
  if (/inlandsis/i.test(d)) return 'is';
  if (/issj[öo]/i.test(d)) return 'issjö';
  if (/sj[öo]/i.test(d)) return 'sjö';
  if (/hav/i.test(d)) return 'hav';
  return null;
}

/** Hämta JSON med tidsgräns; kastas med {status} på HTTP-fel. */
async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/geo+json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw Object.assign(new Error(`SGU svarade HTTP ${res.status}`), { status: res.status });
    }
    return await res.json();
  } catch (err) {
    if (err && err.status) throw err;
    if (err && err.name === 'AbortError') throw new Error('tidgrip (timeout)');
    throw new Error('nätverksfel/CORS');
  } finally {
    clearTimeout(timer);
  }
}
