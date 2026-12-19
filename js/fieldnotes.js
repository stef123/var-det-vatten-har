/**
 * fieldnotes.js — Fältanteckningar: inskannade uppslag ur inventeringsböckerna
 * (fornminnesinventeringen), via K-samsök. Licens CC0.
 *
 * Uppslagen hittas med lämningens id: describes="http://kulturarvsdata.se/raa/lamning/<uuid>".
 * Bilden finns som JPEG på pub.raa.se/dokumentation/<id>/original/1 (+ /miniatyr).
 */

const API = 'https://kulturarvsdata.se/ksamsok/api';

function asArray(x) {
  return Array.isArray(x) ? x : x ? [x] : [];
}

/** Gör om en K-samsök-post till ett uppslag (testbar utan nät). */
export function parseNote(it) {
  if (!it) return null;
  const service = String(it['pres:service'] || '');
  if (!/^arkiv/.test(service)) return null;
  const id = String(it['pres:entityUri'] || '').split('/').pop();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const label = String(it['pres:itemLabel'] || 'Dokument');
  const page = (label.match(/\((\d+)\)/) || [])[1];
  return {
    id,
    label,
    kind: /inventeringsbok/i.test(label) ? 'inventeringsbok' : service === 'arkiv-bilder' ? 'bild' : 'dokument',
    page: page ? Number(page) : null,
    thumb: `https://pub.raa.se/dokumentation/${id}/original/1/miniatyr`,
    full: `https://pub.raa.se/dokumentation/${id}/original/1`,
    link: `https://pub.raa.se/visa/dokumentation/${id}`,
    license: 'CC0',
  };
}

/** Sortera: inventeringsböcker först, sedan i sidordning. */
export function sortNotes(notes) {
  const rank = { inventeringsbok: 0, dokument: 1, bild: 2 };
  return [...notes].sort((a, b) => rank[a.kind] - rank[b.kind] || (a.page || 0) - (b.page || 0) || a.label.localeCompare(b.label, 'sv'));
}

const cache = new Map();

export function fetchFieldNotes(uuid) {
  if (cache.has(uuid)) return cache.get(uuid);
  const q = new URLSearchParams({
    method: 'search',
    hitsPerPage: '40',
    recordSchema: 'presentation',
    query: `describes="http://kulturarvsdata.se/raa/lamning/${uuid}"`,
  });
  const p = fetch(`${API}?${q}`, { headers: { Accept: 'application/json' } })
    .then((r) => {
      if (!r.ok) throw new Error(`K-samsök ${r.status}`);
      return r.json();
    })
    .then((j) => {
      const recs = asArray(j.result && j.result.records && (j.result.records.record || j.result.records));
      const seen = new Set();
      const notes = recs
        .map((x) => parseNote(x['pres:item'] || (x.record && x.record['pres:item'])))
        .filter((n) => n && !seen.has(n.id) && seen.add(n.id));
      return sortNotes(notes);
    });
  cache.set(uuid, p);
  p.catch(() => cache.delete(uuid));
  return p;
}

/* ── Arkivbilder: foton, ritningar och kartor kopplade till lämningen ─── */
// K-samsök: visualizes="…/raa/lamning/<uuid>", tjänsten arkiv-bilder.
// Licensen anges per bild. Bara öppna licenser visas i appen; övriga räknas
// och länkas till Fornsök (upphovsrätt, icke-kommersiell m.m.).

const OPEN = { cc0: 'CC0', pdmark: 'Fri från upphovsrätt', by: 'CC BY', 'by-sa': 'CC BY-SA' };

export function archiveLicense(url = '') {
  const m = String(url).match(/license#([a-z0-9-]+)/i);
  const key = m ? m[1].toLowerCase() : null;
  return { key, open: !!(key && OPEN[key]), label: (key && OPEN[key]) || (key === 'inc' ? 'Upphovsrättsskyddad' : key ? key.toUpperCase() : 'Okänd licens') };
}

/** Gör om en arkivbild (presentation-JSON) till ett objekt (testbar utan nät). */
export function parseArchiveImage(it) {
  if (!it || it['pres:service'] !== 'arkiv-bilder') return null;
  const id = String(it['pres:entityUri'] || '').split('/').pop();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const img = asArray(it['pres:image'])[0] || {};
  const src = asArray(img['pres:src']);
  const hasImage = src.length > 0;
  const ctx = it['pres:context'] || {};
  const year = (String(ctx['pres:timeLabel'] || '').match(/\b(1[6-9]\d\d|20\d\d)\b/) || [])[1] || null;
  const lic = archiveLicense(img['pres:mediaLicense']);
  const by = img['pres:byline'] && !/^(okänd|-)$/i.test(img['pres:byline']) ? img['pres:byline'] : null;
  return {
    id,
    type: String(it['pres:type'] || 'Bild'),
    label: String(it['pres:itemLabel'] || ''),
    year,
    byline: by,
    license: lic,
    hasImage,
    thumb: (src.find((s) => s.type === 'thumbnail') || {}).content || `https://pub.raa.se/dokumentation/${id}/original/1/miniatyr`,
    full: (src.find((s) => s.type === 'highres') || {}).content || `https://pub.raa.se/dokumentation/${id}/original/1`,
    link: `https://pub.raa.se/visa/dokumentation/${id}`,
  };
}

const imgCache = new Map();

/** @returns {Promise<{open:Array, closed:Array, noImage:Array}>} öppna i årsordning; övriga för länk */
export function fetchArchiveImages(uuid) {
  if (imgCache.has(uuid)) return imgCache.get(uuid);
  const q = new URLSearchParams({
    method: 'search',
    hitsPerPage: '60',
    recordSchema: 'presentation',
    query: `serviceName=arkiv-bilder AND visualizes="http://kulturarvsdata.se/raa/lamning/${uuid}"`,
  });
  const p = fetch(`${API}?${q}`, { headers: { Accept: 'application/json' } })
    .then((r) => {
      if (!r.ok) throw new Error(`K-samsök ${r.status}`);
      return r.json();
    })
    .then((j) => {
      const recs = asArray(j.result && j.result.records && (j.result.records.record || j.result.records));
      const seen = new Set();
      const all = recs
        .map((x) => parseArchiveImage(x['pres:item'] || (x.record && x.record['pres:item'])))
        .filter((n) => n && !seen.has(n.id) && seen.add(n.id));
      const byYear = (a, b) => (Number(a.year) || 9999) - (Number(b.year) || 9999);
      return {
        open: all.filter((x) => x.hasImage && x.license.open).sort(byYear),
        closed: all.filter((x) => x.hasImage && !x.license.open),
        noImage: all.filter((x) => !x.hasImage),
      };
    });
  imgCache.set(uuid, p);
  p.catch(() => imgCache.delete(uuid));
  return p;
}
