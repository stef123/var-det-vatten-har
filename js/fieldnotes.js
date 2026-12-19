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
