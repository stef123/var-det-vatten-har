/**
 * raaDetail.js — "Mer om lämningen": samma uppgifter som i Fornsök.
 *
 * Lämningarna hittas via RAÄ:s visningstjänst (heritage.js). Den ger läge och
 * typ men ingen beskrivning. Samma register (Kulturmiljöregistret) finns också
 * publicerat i K-samsök, där varje lämning kan hämtas med sitt id:
 *   https://kulturarvsdata.se/raa/lamning/jsonld/<uuid>
 * Där finns beskrivning, terräng, orientering, placering (synlig ovan mark?),
 * skriftliga källor, status och utbredning. Öppet, CORS tillåtet, CC0.
 *
 * Beskrivningarna är inte kvalitetssäkrade (RAÄ säger det själva). Därför
 * påstår appen aldrig att en lämning ÄR daterad: om texten nämner en period
 * visas den som "Beskrivningen nämner …" och märks osäker.
 */

const BASE = 'https://kulturarvsdata.se/raa/lamning/jsonld/';

/** Lämningens uuid ur RAÄ-länken (pub.raa.se/visa/objekt/lamning/<uuid>). */
export function raaUuid(place) {
  const url = (place && place.registry && place.registry.url) || '';
  const m = url.match(/lamning\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return m ? m[1].toLowerCase() : null;
}

function val(v) {
  if (v == null) return null;
  if (Array.isArray(v)) return v.map(val).filter(Boolean).join(' ');
  if (typeof v === 'object') return v['@value'] != null ? String(v['@value']) : v['@id'] || null;
  return String(v);
}

/**
 * Rensa registrets beskrivning: ta bort standardfrasen om kvalitetssäkring
 * (appen säger det redan en gång), lägg tillbaka mellanslag som försvunnit
 * vid migreringen och dela upp numrerade delar ("2) …") på egna rader.
 * Exporteras för test.
 * @returns {string[]} stycken
 */
export function cleanDescription(text) {
  if (!text) return [];
  let t = String(text)
    .replace(/\s*Beskrivningen är inte kvalitetssäkrad\.?/gi, ' ')
    .replace(/\s*Information(en)? kan saknas, vara felaktig eller inaktuell\.?/gi, ' ')
    .replace(/\s*Se även Inventeringsbok\.?/gi, ' ')
    .replace(/([a-zåäö])\.(?=[A-ZÅÄÖ0-9])/g, '$1. ')
    .replace(/([a-zåäö.])(?=[2-9]\)|1\d\))/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
  return t ? t.split(/ (?=(?:[2-9]|1\d)\) )/).map((s) => s.trim()).filter(Boolean) : [];
}

/** Värden som inte säger något (okänt, eller samma för nästan alla lämningar). */
const UNINFORMATIVE = {
  skadestatus: /^(okänd|ej bedömd|uppgift saknas)$/i,
  undersokning: /^(okänd|ej undersökt|uppgift saknas)$/i,
  aktualitet: /^(bekräftad i fält|okänd|uppgift saknas)$/i,
};
/** Visa bara uppgifter som säger något. Exporteras för test. */
export function informative(key, value) {
  if (!value || !String(value).trim()) return false;
  const re = UNINFORMATIVE[key];
  return !(re && re.test(String(value).trim()));
}

/** Tolka JSON-LD-posten till ett platt objekt (testbar utan nät). */
export function parseDetail(json) {
  const g = (json && json['@graph']) || [];
  const out = {
    beskrivning: null, terrang: null, orientering: null, placering: null,
    skadestatus: null, undersokning: null, aktualitet: null, bedomning: null,
    kallor: [], lamningsnummer: null, raaNummer: null,
    socken: null, kommun: null, landskap: null,
    license: null, lastChanged: null, fornsok: null, hasArea: false,
  };
  for (const n of g) {
    const type = n['@type'];
    const t = val(n['ksam:type']);
    if (type === 'ksam:ItemDescription') {
      const d = val(n['ksam:desc']);
      if (!d) continue;
      if (t === 'Beskrivning') out.beskrivning = d;
      else if (t === 'Terräng') out.terrang = d;
      else if (t === 'Orientering') out.orientering = d;
      else if (t === 'Placering') out.placering = d;
      else if (t === 'Skadestatus') out.skadestatus = d;
      else if (t === 'Undersökningsstatus') out.undersokning = d;
      else if (t && /^Referens/.test(t)) out.kallor.push(d);
    } else if (type === 'ksam:ItemSpecification') {
      const s = val(n['ksam:spec']);
      if (t === 'Aktualitetsstatus') out.aktualitet = s;
      else if (t === 'Antikvarisk bedömning') out.bedomning = s;
    } else if (type === 'ksam:ItemNumber') {
      if (t === 'Lämningsnummer') out.lamningsnummer = val(n['ksam:number']);
      else if (t === 'RAÄ-nummer') out.raaNummer = val(n['ksam:number']);
    } else if (type === 'ksam:Context') {
      out.socken = val(n['ksam:parishName']);
      out.kommun = val(n['ksam:municipalityName']);
      out.landskap = val(n['ksam:provinceName']);
      out.hasArea = /Polygon/.test(val(n['ksam:coordinates']) || '');
    } else if (type === 'ksam:Entity') {
      const lic = val(n['ksam:itemLicense']) || '';
      const m = lic.match(/license#([a-z0-9-]+)/i);
      out.license = m ? m[1].toUpperCase().replace('BY', 'CC BY').replace('CC0', 'CC0') : null;
      out.lastChanged = val(n['ksam:lastChangedDate']);
      out.fornsok = val(n['ksam:url']);
    }
  }
  return out;
}

/**
 * Synlig ovan mark? RAÄ:s "Placering" har värden som "Synlig ovan mark",
 * "Ej synlig ovan mark", "Under vatten" m.fl.
 * @returns {'synlig'|'ej_synlig'|'vatten'|null}
 */
export function visibilityOf(detail) {
  const p = ((detail && detail.placering) || '').toLowerCase();
  if (!p) return null;
  if (p.includes('vatten')) return 'vatten';
  if (/ej synlig|inte synlig|osynlig/.test(p)) return 'ej_synlig';
  if (p.includes('synlig')) return 'synlig';
  return null;
}

/* ── Perioder som kan nämnas i beskrivningen ───────────────────────────
 * År: negativa = f.Kr. Ungefärlig svensk kronologi (södra Sverige).
 * Ordningen spelar roll: de mest specifika fraserna först.
 */
const PERIODS = [
  { re: /förromersk järnålder/, label: 'förromersk järnålder', from: -500, to: 0 },
  { re: /romersk järnålder/, label: 'romersk järnålder', from: 0, to: 400 },
  { re: /folkvandringstid/, label: 'folkvandringstid', from: 400, to: 550 },
  { re: /vendeltid/, label: 'vendeltid', from: 550, to: 800 },
  { re: /vikingatid/, label: 'vikingatid', from: 800, to: 1050 },
  { re: /äldre järnålder/, label: 'äldre järnålder', from: -500, to: 400 },
  { re: /yngre järnålder/, label: 'yngre järnålder', from: 400, to: 1050 },
  { re: /järnålder/, label: 'järnålder', from: -500, to: 1050 },
  { re: /äldre bronsålder/, label: 'äldre bronsålder', from: -1700, to: -1100 },
  { re: /yngre bronsålder/, label: 'yngre bronsålder', from: -1100, to: -500 },
  { re: /bronsålder/, label: 'bronsålder', from: -1700, to: -500 },
  { re: /senneolitikum|senneolitisk/, label: 'senneolitikum', from: -2350, to: -1700 },
  { re: /mellanneolitikum|mellanneolitisk/, label: 'mellanneolitikum', from: -3300, to: -2350 },
  { re: /tidigneolitikum|tidigneolitisk/, label: 'tidigneolitikum', from: -4000, to: -3300 },
  { re: /yngre stenålder|bondestenålder|neolitikum|neolitisk/, label: 'yngre stenålder', from: -4000, to: -1700 },
  { re: /äldre stenålder|jägarstenålder|mesolitikum|mesolitisk/, label: 'äldre stenålder', from: -9500, to: -4000 },
  { re: /stenålder/, label: 'stenålder', from: -9500, to: -1700 },
  { re: /medeltid/, label: 'medeltid', from: 1050, to: 1520 },
];

/**
 * Perioder som nämns i beskrivningen (högst två, de mest specifika).
 * En bredare period som täcks av en mer specifik som redan hittats räknas inte.
 * `questioned` = följs av frågetecken, t.ex. "(bronsålder?)".
 */
export function periodsMentioned(text) {
  if (!text) return [];
  let rest = text.toLowerCase();
  const found = [];
  for (const p of PERIODS) {
    const m = rest.match(p.re);
    if (!m) continue;
    const after = rest.slice(m.index + m[0].length, m.index + m[0].length + 4);
    // Ta bort träffen så att "bronsålder" inte matchas igen efter "äldre bronsålder".
    rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length);
    const covered = found.some((f) => f.from >= p.from && f.to <= p.to);
    if (covered) continue;
    found.push({ ...p, re: undefined, questioned: /^[a-zåäö]*\s*\?/.test(after) });
  }
  return found.slice(0, 2).map(({ label, from, to, questioned }) => ({
    label,
    from,
    to,
    questioned,
    bp: Math.round((1950 - (from + to) / 2) / 100) * 100,
  }));
}

const cache = new Map();

/** Hämta och tolka en lämning. Svaret sparas (minne + service worker). */
export async function fetchDetail(uuid) {
  if (!uuid) throw new Error('saknar id');
  if (cache.has(uuid)) return cache.get(uuid);
  const p = fetch(BASE + uuid, { headers: { Accept: 'application/json' } })
    .then((r) => {
      if (!r.ok) throw new Error(`K-samsök ${r.status}`);
      return r.json();
    })
    .then(parseDetail);
  cache.set(uuid, p);
  p.catch(() => cache.delete(uuid));
  return p;
}
