/**
 * models3d.js — Öppna 3D-skanningar av runstenar och hällristningar.
 *
 * Källor (båda CC BY 4.0, filerna ligger på Zenodo):
 *  - Riksantikvarieämbetet, Runverket: 3D-data per landskap (STL), skannade
 *    för dokumentation och huggspårsanalys. Matchas mot runinskriftens signum
 *    (t.ex. "Hs 10", "Sö 137", "U Fv1990;33").
 *  - SHFA-3D (Svenskt hällristningsforskningsarkiv): laserskanningar av
 *    hällristningar (GLB). Matchas mot lämningens gamla RAÄ-nummer
 *    (t.ex. "Tanum 146:1").
 *
 * Indexet data/models3d.json byggs med tools/build_models3d.py. norm() här
 * måste ge samma resultat som norm() där.
 */

const INDEX_URL = 'data/models3d.json';
const ZENODO = 'https://zenodo.org';

let indexPromise = null;

/** "Sö Fv1948;282" → "so fv 1948 282". Samma regler som i byggskriptet. */
export function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[öø]/g, 'o')
    .replace(/[äå]/g, 'a')
    .replace(/é/g, 'e')
    .replace(/æ/g, 'ae')
    .replace(/ü/g, 'u')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Börjar namnet med nyckeln, följd av slut eller mellanslag? ("hs 1" ≠ "hs 10 …") */
export function startsWithKey(name, key) {
  return !!key && name.startsWith(key) && (name.length === key.length || name[key.length] === ' ');
}

/** Finns nyckeln som hela ord någonstans i namnet? */
export function containsKey(name, key) {
  return !!key && ` ${name} `.includes(` ${key} `);
}

/**
 * Hällristningar: "Tanum 146:1" matchar titeln "Tanum 146:1 Vitlycke".
 * Ett nummer som slutar på ":1" matchar också en titel utan underdelen
 * ("Kville 157 Torsbo 2"), men bara om nästa ord inte är en siffra.
 */
export function rockMatches(title, ref) {
  const key = norm(ref);
  if (!key) return false;
  if (containsKey(title, key)) return true;
  if (!key.endsWith(' 1')) return false;
  const base = key.slice(0, -2);
  const m = ` ${title} `.indexOf(` ${base} `);
  if (m < 0) return false;
  const next = title.slice(m + base.length).trim().split(' ')[0];
  return !!next && !/^\d/.test(next);
}

export function fileUrl(recordId, file) {
  return `${ZENODO}/api/records/${recordId}/files/${encodeURIComponent(file)}/content`;
}

export function recordUrl(recordId) {
  return `${ZENODO}/records/${recordId}`;
}

export function loadIndex() {
  if (!indexPromise) {
    indexPromise = fetch(INDEX_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`index ${r.status}`);
        return r.json();
      })
      .catch((e) => {
        indexPromise = null;
        throw e;
      });
  }
  return indexPromise;
}

/** Läsbar etikett för en fil: "HS_10_1a_thin03.stl" → "Del 1a". */
export function partLabel(file, signum) {
  const n = norm(file.replace(/\.[a-z0-9]+$/i, ''));
  const rest = n.slice(norm(signum).length).trim()
    .replace(/\b(thin|smooth|closed|holes|hela|merge|update|shfa)\b.*$/, '')
    .replace(/\b1 4\b/, '')
    .trim();
  if (!rest) return 'Hela stenen';
  const nice = rest
    .replace(/^(\d+) ([a-z])\b/, (m, d, l) => `${d}${l}`)
    .replace(/\b(sida|del) ([a-z0-9])\b/, (m, w, x) => `${w} ${x.toUpperCase()}`)
    .replace(/^([a-z])\b/, (m, l) => l.toUpperCase());
  if (/^\d/.test(nice)) return `Del ${nice}`;
  return nice.charAt(0).toUpperCase() + nice.slice(1);
}

/**
 * Modeller för en runinskrift (signum). Returnerar
 * { models: [{url, file, mb, label, set}], images: [{url, file}], set } eller null.
 */
export function forSignum(index, signum) {
  const key = norm(signum);
  if (!key || !index) return null;
  const hits = index.runes.filter((x) => startsWithKey(x.n, key));
  if (!hits.length) return null;
  const set = index.sets[String(hits[0].r)];
  const models = hits.filter((x) => x.k === 'stl')
    .map((x) => ({ url: fileUrl(x.r, x.f), page: recordUrl(x.r), file: x.f, mb: x.mb, label: partLabel(x.f, signum), kind: 'stl' }))
    .sort((a, b) => a.label.localeCompare(b.label, 'sv', { numeric: true }));
  const images = hits.filter((x) => x.k === 'img').map((x) => ({ url: fileUrl(x.r, x.f), file: x.f }));
  if (!models.length && !images.length) return null;
  return { models, images, set, setId: hits[0].r, page: recordUrl(hits[0].r) };
}

/** Modeller för en hällristning (gammalt RAÄ-nummer, t.ex. "Tanum 146:1"). */
export function forRef(index, ref) {
  if (!ref || !index) return null;
  const hits = index.rock.filter((x) => rockMatches(x.n, ref));
  if (!hits.length) return null;
  const models = hits.map((x) => ({
    url: fileUrl(x.r, x.f),
    page: recordUrl(x.r),
    file: x.f,
    mb: x.mb,
    label: x.t,
    thumb: x.th && x.th[0] ? fileUrl(x.r, x.th[0]) : null,
    kind: 'glb',
  })).sort((a, b) => a.label.localeCompare(b.label, 'sv', { numeric: true }));
  return { models, images: [], set: index.sets.shfa, setId: null, page: null };
}

/** Kort källrad (attribution enligt CC BY 4.0). */
export function attribution(found) {
  const s = found && found.set;
  if (!s) return '';
  const by = s.by && s.by.length && s.by[0] !== 'SHFA-3D' ? `${s.by.join(', ')}, ` : '';
  return `3D: ${by}${s.org}${s.y ? ` (${s.y})` : ''}. Licens CC BY 4.0. Via Zenodo.`;
}
