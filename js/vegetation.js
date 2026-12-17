/**
 * vegetation.js — Skog och trädslag från LandClim II / REVEALS.
 *
 * Källa: Fyfe m.fl. 2022, PANGAEA.937075 (CC BY 4.0); metod: Githumbi m.fl.
 * 2022, ESSD 14:1581. Pollenbaserad rekonstruktion av vegetationstäcke i
 * rutor om 1° × 1° (≈ 100 km) för 25 tidsfönster under de senaste 11 700 åren,
 * med standardfel per ruta, taxon och fönster.
 *
 * Läser data/vegetation-se.json (skapas av tools/make_vegetation.py ur
 * originalfilen i data-raw/). Saknas filen ⇒ { available: false } och appen
 * visar ett ärligt tomläge, aldrig påhittade siffror.
 *
 * Bara rutor med pollenlokaler har en rekonstruktion. Saknar platsens egen
 * ruta data används närmaste ruta med data (inom NEIGHBOUR_MAX_KM) — och
 * resultatet märks då alltid som osäkert, med avståndet utskrivet.
 */

const URL = 'data/vegetation-se.json';
const NEIGHBOUR_MAX_KM = 250;
let loading = null;

export function loadVegetation() {
  if (!loading) {
    loading = fetch(URL)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => (data && Array.isArray(data.cells) ? { available: true, data } : { available: false }))
      .catch(() => ({ available: false }));
  }
  return loading;
}

function windowIndexFor(windows, bp) {
  for (let i = 0; i < windows.length; i++) {
    const w = windows[i];
    const hi = Math.max(w.from, w.to), lo = Math.min(w.from, w.to);
    if (bp >= lo && bp <= hi) return i;
  }
  return -1;
}

function km(aLat, aLon, bLat, bLon) {
  const dy = (aLat - bLat) * 111.32;
  const dx = (aLon - bLon) * 111.32 * Math.cos(((aLat + bLat) / 2) * (Math.PI / 180));
  return Math.hypot(dx, dy);
}

/** Avkoda en ruta/fönster ur det kompakta formatet. */
function decode(data, entry) {
  const lct = {};
  (data.lctOrder || ['ET', 'ST', 'OL']).forEach((k, i) => {
    lct[k] = [entry.lct[2 * i] / 100, entry.lct[2 * i + 1] / 100];
  });
  const taxa = [];
  for (let i = 0; i < entry.t.length; i += 3) {
    const key = data.taxaOrder[entry.t[i]];
    taxa.push({ key, ...data.taxa[key], mean: entry.t[i + 1] / 100, se: entry.t[i + 2] / 100 });
  }
  taxa.sort((a, b) => b.mean - a.mean);
  return { lct, taxa };
}

/**
 * Vegetationen för en plats och tid.
 * @returns {{status:'ok'|'no_window'|'no_cell'|'missing', …}}
 */
export function vegetationFor(veg, point, bp) {
  if (!veg || !veg.available) return { status: 'missing' };
  const { data } = veg;
  const wi = windowIndexFor(data.windows, bp);
  if (wi < 0) {
    const oldest = Math.max(...data.windows.map((w) => Math.max(w.from, w.to)));
    return { status: 'no_window', oldest, tooOld: bp > oldest };
  }

  const key = String(wi);
  const own = data.cells.find(
    (c) => Math.abs(c.lon - point.lon) <= 0.5 && Math.abs(c.lat - point.lat) <= 0.5
  );
  let cell = own && own.w[key] ? own : null;
  let distanceKm = 0;
  if (!cell) {
    let best = null;
    for (const c of data.cells) {
      if (!c.w[key]) continue;
      const d = km(point.lat, point.lon, c.lat, c.lon);
      if (!best || d < best.d) best = { c, d };
    }
    if (!best || best.d > NEIGHBOUR_MAX_KM) return { status: 'no_cell', window: data.windows[wi] };
    cell = best.c;
    distanceKm = best.d;
  }

  const { lct, taxa } = decode(data, cell.w[key]);
  return {
    status: 'ok',
    window: data.windows[wi],
    neighbour: distanceKm > 0,
    distanceKm,
    lct,
    trees: taxa.filter((t) => t.tree).slice(0, 5),
    crops: taxa.filter((t) => t.crop),
    source: data.source,
  };
}

/**
 * Säkerhetsnivå för ett REVEALS-värde: relativt felspann, och alltid osäkert
 * om värdet kommer från en grannruta.
 */
export function vegLevel(mean, se, neighbour = false) {
  if (mean == null || se == null) return 'okant';
  if (neighbour) return 'osakert';
  const rel = mean > 0 ? se / mean : Infinity;
  return rel <= 0.5 ? 'troligt' : 'osakert';
}
