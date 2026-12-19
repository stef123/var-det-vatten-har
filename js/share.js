/**
 * share.js — Dela en plats som länk: #p=lat,lon&t=år&v=flik&m=vy&l=lämning
 * Koordinater avrundas till 4 decimaler (ca 10 m). Allt utom p är valfritt.
 */

const TABS = ['utsikt', 'karta', 'lamningar', 'om'];
const VIEWS = ['camera', '3d'];

export function buildShareLink(base, { point, bp = 0, tab = null, view = null, remain = null }) {
  const parts = [`p=${point.lat.toFixed(4)},${point.lon.toFixed(4)}`];
  if (bp > 1) parts.push(`t=${Math.round(bp)}`);
  if (tab && TABS.includes(tab)) parts.push(`v=${tab}`);
  if (tab === 'utsikt' && view && VIEWS.includes(view)) parts.push(`m=${view}`);
  if (remain) parts.push(`l=${encodeURIComponent(remain)}`);
  return `${base}#${parts.join('&')}`;
}

/** Läs en länk. Ogiltigt eller utanför rimliga gränser ⇒ null (eller fältet utelämnas). */
export function readShareLink(hash) {
  const h = String(hash || '').replace(/^#/, '');
  if (!h) return null;
  const q = new URLSearchParams(h);
  const m = String(q.get('p') || '').match(/^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) return null;
  const out = { point: { lat, lon } };
  const t = Number(q.get('t'));
  if (Number.isFinite(t) && t > 0 && t <= 20000) out.bp = Math.round(t / 100) * 100;
  const v = q.get('v');
  if (TABS.includes(v)) out.tab = v;
  const mv = q.get('m');
  if (VIEWS.includes(mv)) out.view = mv;
  const l = q.get('l');
  if (l && /^[\w:.\-]{1,60}$/.test(l)) out.remain = l;
  return out;
}
