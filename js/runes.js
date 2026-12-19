/**
 * runes.js — Runinskrifter ur Samnordisk runtextdatabas (Uppsala universitet).
 *
 * Databasen visas av RAÄ i söktjänsten Runor, men Runors eget gränssnitt är
 * stängt för andra webbplatser. Samma poster finns öppet i K-samsök:
 *   sök:   ksamsok/api … serviceName=srdb AND boundingBox=/WGS84 "…"
 *   post:  https://kulturarvsdata.se/uu/srdb/jsonld/<id>
 * Varje post har signum, runtext (translitterering, normalisering, engelsk
 * översättning), datering (från–till år), var stenen hittades och var den står
 * idag, samt en länk (owl:sameAs) till RAÄ-lämningen — samma id som appen har.
 *
 * Licens: Samnordisk runtextdatabas, Open Database License (databasen) och
 * Database Contents License (innehållet). Källan anges i appen.
 *
 * Osäkerhet: spannet i dateringen avgör. Smalt (≤ 150 år, t.ex. en stildatering
 * 980–1015) = troligt. Brett (t.ex. bara "vikingatid" 725–1100) = osäkert.
 */

const SEARCH = 'https://kulturarvsdata.se/ksamsok/api';
const RECORD = 'https://kulturarvsdata.se/uu/srdb/jsonld/';
export const MAX_RUNES = 25;

function val(x) {
  if (x == null) return null;
  if (Array.isArray(x)) return x.map(val).filter((v) => v != null);
  if (typeof x === 'object') return x['@value'] != null ? String(x['@value']) : x['@id'] || null;
  return String(x);
}
function one(x) {
  const v = val(x);
  return Array.isArray(v) ? v[0] || null : v;
}
function many(x) {
  const v = val(x);
  return v == null ? [] : Array.isArray(v) ? v : [v];
}

/** "160 e.kr" → 160, "200 f.kr" → -200, annars null. */
export function parseYear(s) {
  if (!s) return null;
  const m = String(s).match(/(\d{1,4})\s*([ef])\.?\s*kr/i);
  if (!m) return null;
  const y = Number(m[1]);
  return m[2].toLowerCase() === 'f' ? -y : y;
}

function point(coordStr) {
  const m = String(coordStr || '').match(/<gml:coordinates[^>]*>\s*([-\d.]+)\s*,\s*([-\d.]+)/);
  return m ? { lon: Number(m[1]), lat: Number(m[2]) } : null;
}

/** Tolka en K-samsök-post (JSON-LD) för en runinskrift. Testbar utan nät. */
export function parseRune(json) {
  const g = (json && json['@graph']) || [];
  const r = {
    id: null, signum: null, label: null, object: null, placering: null, notes: [],
    from: null, to: null, period: null,
    translit: null, normalized: [], translation: null,
    lamningUuids: [], foundAt: null, currentAt: null, runor: null, license: null,
  };
  for (const n of g) {
    const type = n['@type'];
    const t = many(n['soch:type']);
    if (type === 'soch:ItemNumber' && t.includes('Signum')) r.signum = one(n['soch:number']);
    else if (type === 'soch:ItemDescription') {
      const d = one(n['soch:desc']);
      if (t.includes('Placering')) r.placering = d;
      else if (t.includes('Föremålsbeskrivning')) r.object = d;
      else if (t.includes('Anteckningar') && d) r.notes.push(d);
    } else if (type === 'soch:ItemInscription') {
      const text = one(n['soch:text']);
      if (!text || /^…$/.test(text.trim())) continue;
      if (t.some((x) => /^Translitterering|^Transliteration/.test(x))) r.translit = r.translit || text;
      else if (t.some((x) => /^Normalisering|^Normalisation/.test(x))) r.normalized.push(text);
      else if (t.some((x) => /^Översättning|^Translation/.test(x))) r.translation = r.translation || text;
    } else if (type === 'soch:Context') {
      const label = one(n['soch:contextLabel']);
      if (label === 'Skapad') {
        r.from = parseYear(one(n['soch:fromTime']));
        r.to = parseYear(one(n['soch:toTime']));
        r.period = one(n['soch:fromPeriodName']);
      } else if (label === 'Hittad') {
        r.foundAt = point(one(n['soch:coordinates']));
        r.place = one(n['soch:placeName']);
        r.parish = one(n['soch:parishName']);
      } else if (label === 'Flyttad') {
        r.currentAt = point(one(n['soch:coordinates']));
      }
    } else if (type === 'soch:Entity') {
      r.label = one(n['soch:itemLabel']);
      r.runor = one(n['soch:url']);
      const lic = one(n['soch:itemLicense']) || '';
      r.license = /cc0/i.test(lic) ? 'CC0' : null;
      for (const s of many(n['owl:sameAs'])) {
        const m = s.match(/raa\/lamning\/([0-9a-f-]{36})/i);
        if (m) r.lamningUuids.push(m[1].toLowerCase());
      }
      const id = one(n['soch:presentation']) || '';
      const mid = id.match(/<pres:id>([^<]+)</);
      if (mid) r.id = mid[1];
    }
  }
  // Runsvensk normalisering (æ, ʀ) före fornvästnordisk, om båda finns.
  r.normalized.sort((a, b) => Number(/[æʀ]/.test(b)) - Number(/[æʀ]/.test(a)));
  return r;
}

/** Hur säker är dateringen? Spannet avgör. */
export function runeLevel(r) {
  if (!r || r.from == null || r.to == null) return 'okant';
  return r.to - r.from <= 150 ? 'troligt' : 'osakert';
}

/** Mitten av dateringen som år före 1950, avrundat till hundratal (för tidslinjen). */
export function runeBp(r) {
  if (!r || r.from == null || r.to == null) return null;
  return Math.round((1950 - (r.from + r.to) / 2) / 100) * 100;
}

function yearText(y) {
  return y < 0 ? `${-y} f.Kr.` : `${y} e.Kr.`;
}

/** "ca 980–1015 e.Kr." eller "ca 200 f.Kr.–100 e.Kr." */
export function runeSpanText(r) {
  if (!r || r.from == null || r.to == null) return null;
  if (r.from >= 0) return `ca ${r.from}–${r.to} e.Kr.`;
  if (r.to < 0) return `ca ${-r.from}–${-r.to} f.Kr.`;
  return `ca ${yearText(r.from)}–${yearText(r.to)}`;
}

/** Var står stenen idag? Flyttad ⇒ nuvarande läge, annars fyndplatsen. */
export function whereNow(r) {
  return r.currentAt || r.foundAt || null;
}

/** Sök inskrifter i en ruta runt punkten. Ger id:n (högst MAX_RUNES). */
export async function searchRunes(point, radiusM, { text = null, hits = MAX_RUNES } = {}) {
  const dLat = radiusM / 111320;
  const dLon = radiusM / (111320 * Math.cos((point.lat * Math.PI) / 180));
  const box = [point.lon - dLon, point.lat - dLat, point.lon + dLon, point.lat + dLat].map((v) => v.toFixed(5)).join(' ');
  const q = new URLSearchParams({
    method: 'search',
    hitsPerPage: String(hits),
    recordSchema: 'presentation',
    query: `serviceName=srdb AND boundingBox=/WGS84 "${box}"${text ? ` AND text=${text}` : ''}`,
  });
  const res = await fetch(`${SEARCH}?${q}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`K-samsök ${res.status}`);
  const j = await res.json();
  let recs = (j.result && j.result.records && (j.result.records.record || j.result.records)) || [];
  if (!Array.isArray(recs)) recs = [recs];
  const ids = recs
    .map((x) => (x['pres:item'] || (x.record && x.record['pres:item']) || {})['pres:id'])
    .filter(Boolean);
  return { ids, total: (j.result && j.result.totalHits) || ids.length };
}

const cache = new Map();
export function fetchRune(id) {
  if (cache.has(id)) return cache.get(id);
  const p = fetch(RECORD + id, { headers: { Accept: 'application/json' } })
    .then((r) => {
      if (!r.ok) throw new Error(`K-samsök ${r.status}`);
      return r.json();
    })
    .then((j) => ({ ...parseRune(j), id }));
  cache.set(id, p);
  p.catch(() => cache.delete(id));
  return p;
}

/** Hämta inskrifterna runt en punkt, högst tre åt gången. */
export async function fetchRunesNear(point, radiusM) {
  const { ids, total } = await searchRunes(point, radiusM);
  const out = [];
  let i = 0;
  const worker = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try {
        out.push(await fetchRune(id));
      } catch {
        /* en trasig post stoppar inte resten */
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { runes: out, total };
}
