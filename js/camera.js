/**
 * camera.js — Kameraläget: titta ut över platsen och se hur det var.
 *
 * Ärlig avgränsning: SGU-modellen har ingen höjd, så vi ritar INTE ett
 * vattenplan i perspektiv. Kameran visar tre saker som modellen faktiskt bär:
 *
 *  1. Status som tonad bild, med appens säkerhetsgrammatik:
 *     troligt = jämn ton, osäkert = randig ton, vet inte = ingen ton.
 *  2. Riktning till den forna strandkanten (eller iskanten) med kompassen,
 *     ritad som en SEKTOR, inte en pil: sektorns bredd är osäkerheten
 *     (strandzonen sett på avståndet + kompassens egen osäkerhet).
 *  3. Text i klartext för det som inte syns (avstånd, väderstreck).
 */

import { compassWord } from './geom.js';
import { TYPES } from './heritage.js';

import { horizonSlots, placeTrees, drawTree, heightOf, seedFor } from './forest.js';

const DEG = Math.PI / 180;
const FOV_DEG = 50; // ungefärlig horisontell bildvinkel i porträtt
const COMPASS_ERR_DEG = 15; // typisk osäkerhet i mobilens kompass
const MAX_HALF_DEG = 70;

export class CameraView {
  /**
   * @param {{video:HTMLVideoElement, canvas:HTMLCanvasElement, caption:HTMLElement}} els
   */
  constructor({ video, canvas, caption }) {
    this.video = video;
    this.canvas = canvas;
    this.caption = caption;
    this.ctx = canvas.getContext('2d');
    this.stream = null;
    this.raf = 0;
    this.running = false;

    this.status = null;
    this.kind = null;
    this.guide = null; // {bearing, distanceM, bandM, target:'strand'|'land'|'iskant'}
    this.places = []; // fornlämningar i närheten
    this.heading = null; // grader, 0 = norr
    this.hasCompass = false;
    this.pitch = null; // grader; 90 = telefonen står rakt upp (porträtt)

    // Skogsridån: statistisk skog för trakten (se forest.js).
    this.forest = null;
    this.forestPoint = null;
    this.slots = null;
    this.slotsSeed = null;
    this.trees = [];
    this.showForest = true;

    this._onOrient = this._onOrient.bind(this);
    this._size = this._size.bind(this);
  }

  /** Starta kamera + kompass. Måste anropas från en användargest (iOS). */
  async start() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
    } catch (err) {
      throw Object.assign(new Error('Kameran kunde inte starta.'), { kind: 'camera', cause: err });
    }
    this.video.srcObject = this.stream;
    await this.video.play().catch(() => {});

    // iOS kräver uttryckligt tillstånd för rörelsesensorer.
    let granted = true;
    const DOE = window.DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      try {
        granted = (await DOE.requestPermission()) === 'granted';
      } catch {
        granted = false;
      }
    }
    if (granted) {
      if ('ondeviceorientationabsolute' in window) {
        window.addEventListener('deviceorientationabsolute', this._onOrient, true);
      } else {
        window.addEventListener('deviceorientation', this._onOrient, true);
      }
    }

    this._size();
    window.addEventListener('resize', this._size);
    this.running = true;
    const tick = () => {
      this._render();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('deviceorientationabsolute', this._onOrient, true);
    window.removeEventListener('deviceorientation', this._onOrient, true);
    window.removeEventListener('resize', this._size);
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    this.stream = null;
    this.video.srcObject = null;
  }

  /** Uppdatera vad som ska visas. */
  setResult(result, guide) {
    this.status = result ? result.status : null;
    this.kind = result ? result.kind : null;
    this.guide = guide || null;
    this._updateCaption();
    this._placeTrees();
  }

  /** Skogsmodell (forestModel) för platsen. */
  setForest(model, point) {
    this.forest = model;
    if (point) {
      const seed = seedFor(point);
      if (seed !== this.slotsSeed) {
        this.slots = horizonSlots(point);
        this.slotsSeed = seed;
      }
    }
    this._placeTrees();
  }

  _placeTrees() {
    if (!this.slots || !this.forest) {
      this.trees = [];
      return;
    }
    // Åt strandens håll (om den är nära och vi står på land) står inga träd.
    const g = this.guide;
    const sector =
      g && g.target === 'strand' && g.bearing != null && g.distanceM < 1500 && !this.inZone()
        ? { bearing: g.bearing, halfDeg: Math.max(12, this._halfWidthDeg()) }
        : null;
    this.trees = placeTrees(this.slots, this.forest, sector);
  }

  /** Fornlämningar att visa i kompassriktning. */
  setPlaces(places) {
    // Bara typade, sevärda lämningar — annars drunknar bilden (Tanum: hundratals).
    this.places = (places || []).filter((p) => p.type !== 'ovrig' && p.distanceM <= 3000).slice(0, 25);
  }

  // ── Sensorer ─────────────────────────────────────────────────────────

  _onOrient(e) {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading; // iOS
    else if (e.absolute && typeof e.alpha === 'number') h = (360 - e.alpha) % 360; // Android
    if (typeof e.beta === 'number') {
      this.pitch = this.pitch == null ? e.beta : this.pitch + (e.beta - this.pitch) * 0.2;
    }
    if (h == null) return;
    // Justera för skärmens rotation.
    const so = (screen.orientation && screen.orientation.angle) || 0;
    h = (h + so + 360) % 360;
    // Mjuka upp (på cirkeln).
    if (this.heading == null) this.heading = h;
    else {
      const d = ((h - this.heading + 540) % 360) - 180;
      this.heading = (this.heading + d * 0.2 + 360) % 360;
    }
    if (!this.hasCompass) {
      this.hasCompass = true;
      this._updateCaption();
    }
  }

  // ── Ritning ──────────────────────────────────────────────────────────

  _size() {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.canvas.clientWidth * dpr);
    this.canvas.height = Math.round(this.canvas.clientHeight * dpr);
  }

  /** Sektorns halva bredd i grader: strandzonen sedd på avstånd + kompassfel. */
  _halfWidthDeg() {
    const g = this.guide;
    if (!g) return 0;
    const zone = g.distanceM > 0 ? Math.atan2(g.bandM, g.distanceM) / DEG : 90;
    return Math.min(MAX_HALF_DEG, zone + COMPASS_ERR_DEG);
  }

  _render() {
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, W, H);

    // 1. Ton efter status, med säkerhetsgrammatiken.
    const tone =
      this.status === 'water' ? 'rgba(46,108,158,0.42)' :
      this.status === 'ice' ? 'rgba(244,246,247,0.62)' :
      this.status === 'land' ? 'rgba(107,127,62,0.26)' :
      null;
    if (tone) {
      ctx.fillStyle = tone;
      ctx.fillRect(0, 0, W, H);
    } else if (this.status === 'uncertain') {
      // Randig ton = osäkert: vatten och land om vartannat, som i kärnan.
      const step = 22 * dpr;
      this._stripes(ctx, W, H, step, 'rgba(46,108,158,0.40)', 0);
      this._stripes(ctx, W, H, step, 'rgba(107,127,62,0.34)', step);
    }

    // 1a. Skogsridån längs horisonten.
    if (this.showForest && this.trees.length) this._drawForest(ctx, W, H);

    // 1b. Fornlämningar i bildens riktning (oberoende av strandriktningen).
    if (this.heading != null && this.places.length) this._drawPlaces(ctx, W, H, dpr);

    // 2. Riktning till kanten — inte om vi står i själva strandzonen:
    //    där kan modellen inte säga åt vilket håll stranden låg.
    const g = this.guide;
    if (!g || g.bearing == null || this.heading == null || this.inZone()) return;
    let rel = ((g.bearing - this.heading + 540) % 360) - 180; // -180..180
    const half = this._halfWidthDeg();
    const pxPerDeg = W / FOV_DEG;
    const cx = W / 2 + rel * pxPerDeg;
    const minHalf = 14 * dpr; // minst ca 28 CSS-px brett, syns även när det är säkert
    const x0 = cx - Math.max(half * pxPerDeg, minHalf);
    const x1 = cx + Math.max(half * pxPerDeg, minHalf);

    if (x1 < 0 || x0 > W) {
      // Utanför bild: pil i kanten.
      const left = rel < 0;
      const ax = left ? 28 * dpr : W - 28 * dpr;
      const ay = H * 0.5;
      ctx.fillStyle = 'rgba(31,28,24,0.82)';
      ctx.beginPath();
      ctx.arc(ax, ay, 24 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 4 * dpr;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const d = left ? 1 : -1;
      ctx.moveTo(ax + 6 * dpr * d, ay - 10 * dpr);
      ctx.lineTo(ax - 6 * dpr * d, ay);
      ctx.lineTo(ax + 6 * dpr * d, ay + 10 * dpr);
      ctx.stroke();
      return;
    }

    // Sektorn: ett avgränsat fält. Troligt = fyllt rost, osäkert (brett) = randigt rost.
    const wide = half > 35;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, 0, x1 - x0, H);
    ctx.clip();
    if (wide) this._stripes(ctx, W, H, 16 * dpr, 'rgba(181,69,27,0.55)', 0);
    else {
      ctx.fillStyle = 'rgba(181,69,27,0.5)';
      ctx.fillRect(x0, 0, x1 - x0, H);
    }
    ctx.restore();
    // Kanter: tunna bläck+vita linjer = osäkerhetens gränser.
    for (const x of [x0, x1]) if (x > 0 && x < W) this._doubleLine(ctx, x, 0, H, dpr);
    // Fältet fortsätter utanför bilden: pilspets i kanten.
    if (x0 < 0) this._edgeChevron(ctx, 0, H, dpr, -1);
    if (x1 > W) this._edgeChevron(ctx, W, H, dpr, 1);
    // Bästa gissningen: kraftig rostlinje med vit kant och en markering upptill.
    if (cx > 0 && cx < W) this._bestGuess(ctx, cx, H, dpr);
  }

  /** Horisontens höjd i bilden, ur telefonens lutning (beta). */
  _horizonY(W, H) {
    if (this.pitch == null) return H * 0.55;
    const vfov = 2 * Math.atan(Math.tan((FOV_DEG / 2) * DEG) * (H / W)) / DEG;
    const y = H / 2 + (this.pitch - 90) * (H / vfov);
    return Math.max(H * 0.08, Math.min(H * 0.95, y));
  }

  _drawForest(ctx, W, H) {
    const heading = this.heading == null ? 0 : this.heading;
    const pxPerDeg = W / FOV_DEG;
    const hy = this._horizonY(W, H);
    ctx.save();
    for (const t of this.trees) {
      const rel = ((t.az - heading + 540) % 360) - 180;
      const x = W / 2 + rel * pxPerDeg;
      if (x < -80 || x > W + 80) continue;
      const g = t.species.group;
      const h = H * (0.045 + 0.16 * t.depth) * heightOf(g);
      const y = hy + t.depth * H * 0.07;
      ctx.globalAlpha = 0.5 + 0.4 * t.depth;
      drawTree(ctx, g, x, y, h, t.w, t.species.level !== 'troligt');
    }
    ctx.restore();
  }

  _drawPlaces(ctx, W, H, dpr) {
    const pxPerDeg = W / FOV_DEG;
    const visible = [];
    for (const p of this.places) {
      const rel = ((p.bearing - this.heading + 540) % 360) - 180;
      if (Math.abs(rel) > FOV_DEG / 2 + 3) continue;
      visible.push({ p, x: W / 2 + rel * pxPerDeg });
    }
    // Närmast först får etikett; max tre etiketter för att inte skymma bilden.
    visible.sort((a, b) => a.p.distanceM - b.p.distanceM);
    const placed = []; // upptagna etikettrutor
    const bottomLimit = H - 84 * dpr; // ovanför knapparna i scenen
    const hit = (r) => placed.some((q) => r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y);
    visible.forEach(({ p, x }, i) => {
      // Nära = större och lägre, långt bort = mindre och mot horisonten.
      const near = Math.max(0, Math.min(1, 1 - p.distanceM / 5000));
      const s = (28 + 14 * near) * dpr;
      const y = H * (0.36 + 0.16 * near);
      ctx.save();
      ctx.translate(x - s / 2, y - s / 2);
      ctx.fillStyle = 'rgba(31,28,24,0.88)';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2 * dpr;
      roundRect(ctx, 0, 0, s, s, 6 * dpr);
      ctx.fill();
      ctx.stroke();
      ctx.scale(s / 24, s / 24);
      ctx.translate(2.4, 2.4);
      ctx.scale(0.8, 0.8);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke(new Path2D((TYPES[p.type] || TYPES.ovrig).glyph));
      ctx.restore();
      placed.push({ x: x - s / 2, y: y - s / 2, w: s, h: s });
      if (i >= 3) return; // högst tre etiketter
      const label = `${p.name} · ${fmtDist(p.distanceM)}`;
      ctx.font = `600 ${13 * dpr}px "Fira Sans", system-ui, sans-serif`;
      const w = ctx.measureText(label).width + 12 * dpr;
      const h = 22 * dpr;
      const lx = Math.max(4 * dpr, Math.min(W - w - 4 * dpr, x - w / 2));
      // Försök under symbolen, sedan ovanför; annars ingen etikett.
      const tries = [y + s / 2 + 4 * dpr, y - s / 2 - h - 4 * dpr];
      const ly = tries.find((ty) => ty > 0 && ty + h < bottomLimit && !hit({ x: lx, y: ty, w, h }));
      if (ly == null) return;
      placed.push({ x: lx, y: ly, w, h });
      ctx.fillStyle = 'rgba(243,245,243,0.95)';
      roundRect(ctx, lx, ly, w, h, 4 * dpr);
      ctx.fill();
      ctx.fillStyle = '#1f1c18';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + 6 * dpr, ly + h / 2);
    });
  }

  /** Står vi inom strandzonen? Då finns ingen riktning att visa. */
  inZone() {
    const g = this.guide;
    return !!g && g.target === 'strand' && g.distanceM <= g.bandM;
  }

  _stripes(ctx, W, H, step, color, offset) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let x = -H + offset; x < W + H; x += step * 2) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x + step, 0);
      ctx.lineTo(x + step + H, H);
      ctx.lineTo(x + H, H);
      ctx.closePath();
    }
    ctx.fill();
    ctx.restore();
  }

  _bestGuess(ctx, x, H, dpr) {
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 10 * dpr;
    ctx.beginPath();
    ctx.moveTo(x, H * 0.42);
    ctx.lineTo(x, H * 0.9);
    ctx.stroke();
    ctx.strokeStyle = '#b5451b';
    ctx.lineWidth = 6 * dpr;
    ctx.stroke();
    // Markering upptill: rostfärgad triangel som pekar nedåt.
    const s = 12 * dpr, y = H * 0.42 - 4 * dpr;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(x - s - 3 * dpr, y - s - 3 * dpr);
    ctx.lineTo(x + s + 3 * dpr, y - s - 3 * dpr);
    ctx.lineTo(x, y + 4 * dpr);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#b5451b';
    ctx.beginPath();
    ctx.moveTo(x - s, y - s);
    ctx.lineTo(x + s, y - s);
    ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fill();
  }

  _edgeChevron(ctx, x, H, dpr, dir) {
    const cx = x - dir * 18 * dpr, cy = H * 0.55;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [c, w] of [['#1f1c18', 9], ['#ffffff', 4]]) {
      ctx.strokeStyle = c;
      ctx.lineWidth = w * dpr;
      ctx.beginPath();
      ctx.moveTo(cx - dir * 7 * dpr, cy - 12 * dpr);
      ctx.lineTo(cx + dir * 5 * dpr, cy);
      ctx.lineTo(cx - dir * 7 * dpr, cy + 12 * dpr);
      ctx.stroke();
    }
  }

  _doubleLine(ctx, x, y0, y1, dpr) {
    ctx.lineCap = 'butt';
    ctx.strokeStyle = '#1f1c18';
    ctx.lineWidth = 6 * dpr;
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y1);
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
  }

  _updateCaption() {
    const g = this.guide;
    if (!this.caption) return;
    if (!g) {
      this.caption.textContent = '';
      return;
    }
    if (this.inZone()) {
      this.caption.textContent =
        `Du står i den osäkra strandzonen. Stranden låg inom ±${g.bandM} m, men åt vilket håll går inte att säga.`;
      return;
    }
    const what = g.target === 'land' ? 'Närmaste land' : g.target === 'iskant' ? 'Iskanten' : 'Stranden';
    const dist = fmtDist(g.distanceM);
    const dir = compassWord(g.bearing);
    const tail = this.hasCompass
      ? 'Röd linje = bästa gissning, fältet = osäkerhet.'
      : 'Kompassen är inte tillgänglig, så riktningen anges i väderstreck.';
    this.caption.textContent = `${what}: ${dist} åt ${dir}. ${tail}`;
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fmtDist(m) {
  const nf = (n, d = 0) => new Intl.NumberFormat('sv-SE', { maximumFractionDigits: d }).format(n);
  if (m < 950) return `ca ${nf(Math.max(10, Math.round(m / 10) * 10))} m`;
  return `ca ${nf(m / 1000, 1)} km`;
}
