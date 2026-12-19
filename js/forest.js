/**
 * forest.js — "Statistisk skog": skogen i trakten, ritad som trädsilhuetter.
 *
 * Underlaget (LandClim II / REVEALS) säger hur stor andel av trakten
 * (en ruta på ca 60 × 110 km) som var skog, vilka träd som dominerade och hur
 * osäkert det är — men INTE var träden stod. Därför:
 *   – tätheten följer skogsandelen och blandningen följer trädslagen,
 *   – platserna för träden är påhittade (men stabila: samma plats ger samma
 *     utplacering, så skogen "växer" och byter art när man borrar i tiden),
 *   – trädslag med stort felspann ritas randiga (osäkert), och utan data ritas
 *     ingenting alls (vet inte).
 *
 * Används av kameravyn (skogsridån) och 3D-vyn (träd på terrängen).
 */

import { vegLevel } from './vegetation.js';

/** Silhuettgrupp per taxon. */
const GROUP = {
  Picea: 'gran',
  'Abies.alba': 'gran',
  Pinus: 'tall',
  Betula: 'bjork',
  'Corylus.avellana': 'buske',
  Salix: 'buske',
  Juniperus: 'en',
};
export function groupOf(key) {
  return GROUP[key] || 'lov';
}

/** Silhuettens höjd relativt ett "normalträd" (tall/gran = 1). */
const HEIGHT = { gran: 1, tall: 1, bjork: 0.8, lov: 0.9, buske: 0.4, en: 0.45 };
export function heightOf(group) {
  return HEIGHT[group] || 0.8;
}

/**
 * Bygg en skogsmodell ur vegetationFor()-svaret.
 * @param {object|null} res   vegetationFor(...)
 * @param {string|null} where SGU-status vid punkten: 'land' | 'water' | 'ice' | 'uncertain' | ...
 * @returns {{status:'ok'|'none'|'unknown', reason?:string, forest?:number, forestSe?:number,
 *   level?:string, open?:number, species?:Array, neighbour?:boolean, distanceKm?:number}}
 */
export function forestModel(res, where = 'land') {
  if (where === 'ice') return { status: 'none', reason: 'ice' };
  if (where === 'water') return { status: 'none', reason: 'water' };
  if (!res || res.status !== 'ok') return { status: 'unknown', reason: res ? res.status : 'missing' };
  const crops = cropModel(res);
  const xs = ['ET', 'ST'].filter((k) => res.lct && res.lct[k]);
  if (!xs.length) return { status: 'unknown', reason: 'no_lct', crops };
  const forest = xs.reduce((a, k) => a + res.lct[k][0], 0);
  const forestSe = Math.sqrt(xs.reduce((a, k) => a + res.lct[k][1] ** 2, 0));
  const trees = (res.trees || []).filter((t) => t.mean > 0);
  const sum = trees.reduce((a, t) => a + t.mean, 0);
  const species = sum > 0
    ? trees.map((t) => ({
      key: t.key,
      sv: t.sv,
      group: groupOf(t.key),
      share: t.mean / sum,
      level: vegLevel(t.mean, t.se, res.neighbour),
    }))
    : [];
  return {
    status: species.length ? 'ok' : 'unknown',
    reason: species.length ? undefined : 'no_trees',
    crops,
    forest: Math.max(0, Math.min(1, forest)),
    forestSe,
    level: vegLevel(forest, forestSe, res.neighbour),
    open: res.lct.OL ? res.lct.OL[0] : null,
    species,
    neighbour: !!res.neighbour,
    distanceKm: res.distanceKm || 0,
  };
}

/**
 * Odling: summan av odlade växter (sädesslag m.fl.) i REVEALS = andel av
 * marken som var åker. Under 0,2 % räknas som inga spår.
 */
export function cropModel(res) {
  const list = ((res && res.crops) || []).filter((t) => t.mean > 0);
  const share = list.reduce((a, t) => a + t.mean, 0);
  if (share < 0.002) return null;
  const se = Math.sqrt(list.reduce((a, t) => a + (t.se || 0) ** 2, 0));
  return {
    share: Math.min(1, share),
    se,
    level: vegLevel(share, se, res.neighbour),
    names: list.slice(0, 2).map((t) => t.sv.toLowerCase()),
  };
}

/** Åkrarnas rutnät i 3D (meter). Samma hash i JS och i shadern. */
export const FIELD_M = 150;
export function fieldHash(ix, iz) {
  const v = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453;
  return v - Math.floor(v);
}
/** Ligger världspunkten (x, z i meter) i en åker, givet andelen åker? */
export function inField(x, z, share) {
  if (!share) return false;
  return fieldHash(Math.floor(x / FIELD_M), Math.floor(z / FIELD_M)) < share;
}

/** Kort text: "tall 40 %, björk 30 %, ek 15 %" (andel av träden). */
export function speciesText(model, n = 3) {
  if (!model || model.status !== 'ok') return '';
  return model.species
    .slice(0, n)
    .map((s) => `${s.sv.toLowerCase()} ${Math.round(s.share * 100)}\u00a0%`)
    .join(', ');
}

/** Liten deterministisk slumpgenerator (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Frö ur platsen (ca 100 m-rutnät): samma plats ⇒ samma skog. */
export function seedFor(point) {
  const a = Math.round(point.lat * 1000);
  const b = Math.round(point.lon * 1000);
  return (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) >>> 0;
}

/**
 * Fasta "trädplatser" runt hela horisonten. Varje plats har riktning (0–360°),
 * djup (0 = långt bort, 1 = nära) och två slumptal som avgör OM det står ett
 * träd där (mot skogsandelen) och VILKET (mot blandningen).
 */
export function horizonSlots(point, n = 240) {
  const r = rng(seedFor(point));
  const slots = [];
  for (let i = 0; i < n; i++) {
    slots.push({ az: (i / n) * 360 + r() * (360 / n), depth: r() ** 1.6, u: r(), v: r(), w: 0.8 + r() * 0.5 });
  }
  return slots.sort((a, b) => a.depth - b.depth); // längst bort först
}

/** Välj trädslag för ett slumptal v ∈ [0,1) enligt blandningen. */
export function pickSpecies(species, v) {
  let acc = 0;
  for (const s of species) {
    acc += s.share;
    if (v < acc) return s;
  }
  return species[species.length - 1] || null;
}

/**
 * Vilka platser bär träd? Skogsandelen avgör tätheten. Åt strandens håll
 * (om stranden är nära) står inga träd — där låg vatten.
 * @param {Array} slots horizonSlots()
 * @param {object} model forestModel()
 * @param {{bearing:number, halfDeg:number}|null} waterSector
 */
export function placeTrees(slots, model, waterSector = null) {
  if (!model || model.status !== 'ok') return [];
  const out = [];
  for (const s of slots) {
    if (s.u >= model.forest) continue;
    if (waterSector) {
      const d = Math.abs(((s.az - waterSector.bearing + 540) % 360) - 180);
      if (d <= waterSector.halfDeg) continue;
    }
    const sp = pickSpecies(model.species, s.v);
    if (sp) out.push({ ...s, species: sp });
  }
  return out;
}

/* ── Silhuetter (canvas 2D) ──────────────────────────────────────────── */

const INK = {
  gran: '#1d2a1d',
  tall: '#2b2c1d',
  bjork: '#3c4b2b',
  lov: '#2f3f20',
  buske: '#47562b',
  en: '#26321f',
};

let hatchCache = null;
function hatch(ctx) {
  if (hatchCache && hatchCache.ctx === ctx) return hatchCache.p;
  const c = document.createElement('canvas');
  c.width = c.height = 8;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(29,42,29,0.8)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(-2, 10);
  g.lineTo(10, -2);
  g.moveTo(6, 10);
  g.lineTo(10, 6);
  g.moveTo(-2, 2);
  g.lineTo(2, -2);
  g.stroke();
  const p = ctx.createPattern(c, 'repeat');
  hatchCache = { ctx, p };
  return p;
}

function oval(ctx, cx, cy, rx, ry) {
  ctx.moveTo(cx + rx, cy);
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
}

/** Rita en trädsilhuett med foten i (x, y) och höjden h (px). */
export function drawTree(ctx, group, x, y, h, w = 1, uncertain = false) {
  ctx.beginPath();
  const t = h * 0.05; // stamtjocklek
  switch (group) {
    case 'gran': {
      const b = h * 0.32 * w;
      ctx.moveTo(x, y - h);
      for (let k = 1; k <= 4; k++) {
        const yy = y - h + (h * 0.9 * k) / 4;
        const bb = (b * k) / 4;
        ctx.lineTo(x + bb, yy);
        ctx.lineTo(x + bb * 0.55, yy);
      }
      ctx.lineTo(x + t, y - h * 0.1);
      ctx.lineTo(x + t, y);
      ctx.lineTo(x - t, y);
      ctx.lineTo(x - t, y - h * 0.1);
      for (let k = 4; k >= 1; k--) {
        const yy = y - h + (h * 0.9 * k) / 4;
        const bb = (b * k) / 4;
        ctx.lineTo(x - bb * 0.55, yy);
        ctx.lineTo(x - bb, yy);
      }
      ctx.closePath();
      break;
    }
    case 'tall': {
      // Hög, rak stam och en oregelbunden krona upptill.
      ctx.rect(x - t * 0.8, y - h * 0.78, t * 1.6, h * 0.78);
      oval(ctx, x - h * 0.09 * w, y - h * 0.78, h * 0.16 * w, h * 0.11);
      oval(ctx, x + h * 0.09 * w, y - h * 0.84, h * 0.15 * w, h * 0.11);
      oval(ctx, x, y - h * 0.92, h * 0.13 * w, h * 0.09);
      break;
    }
    case 'bjork': {
      ctx.rect(x - t * 0.7, y - h * 0.6, t * 1.4, h * 0.6);
      oval(ctx, x, y - h * 0.62, h * 0.14 * w, h * 0.38);
      break;
    }
    case 'buske': {
      oval(ctx, x, y - h * 0.4, h * 0.55 * w, h * 0.4);
      break;
    }
    case 'en': {
      oval(ctx, x, y - h * 0.5, h * 0.14 * w, h * 0.5);
      break;
    }
    default: {
      // lövträd: stam + bred, klumpig krona
      ctx.rect(x - t, y - h * 0.42, t * 2, h * 0.42);
      oval(ctx, x, y - h * 0.64, h * 0.34 * w, h * 0.34);
      oval(ctx, x - h * 0.2 * w, y - h * 0.48, h * 0.2 * w, h * 0.17);
      oval(ctx, x + h * 0.21 * w, y - h * 0.5, h * 0.19 * w, h * 0.16);
    }
  }
  if (uncertain) {
    // Osäkert trädslag: randig fyllning + kontur (samma grammatik som överallt).
    // Små avlägsna träd: bara ljus fyllning + kontur (ränder blir brus på några pixlar).
    ctx.fillStyle = 'rgba(243,245,243,0.5)';
    ctx.fill('nonzero');
    if (h > 34) {
      ctx.fillStyle = hatch(ctx);
      ctx.fill('nonzero');
    }
    ctx.strokeStyle = INK[group] || INK.lov;
    ctx.lineWidth = Math.max(1.5, h * 0.02);
    ctx.stroke();
  } else {
    ctx.fillStyle = INK[group] || INK.lov;
    ctx.fill('nonzero');
  }
}
