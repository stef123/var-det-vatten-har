/**
 * core.js — Platsens borrkärna: tidslinjen ritad som en stående sedimentkärna.
 *
 * Som en riktig kärna: idag överst, det äldsta (istidens slut) längst ner.
 * Varje lager är ett stickprov ur SGU-modellen (vart tusende år), ritat ±500 år
 * högt — samma bredd som modellens tidsosäkerhet. Säkerhetsgrammatiken
 * (certainty.js): fyllt = troligt, randigt = osäkert, tomt = vet inte,
 * blekt = inte hämtat än.
 *
 * Kärnan är själv ett reglage (role="slider"): dra/tryck med finger eller mus,
 * piltangenter ±100 år, PageUp/PageDown ±1000 år, Home = idag, End = istid.
 */

export const MAX_BP = 13500;
/** Stickproven, från idag (överst) till istid (nederst). */
export const CORE_SAMPLES = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000, 13000];
const HALF = 500; // ± år per lager = tidsosäkerheten
const SVG_NS = 'http://www.w3.org/2000/svg';

const FILL = {
  water: 'var(--layer-water)',
  ice: 'var(--layer-ice)',
  land: 'var(--layer-land)',
};

export class Core {
  /**
   * @param {HTMLElement} root  .core-wrap (role="slider", tabindex="0")
   * @param {{onInput:(bp:number)=>void, onChange:(bp:number)=>void}} handlers
   *        onInput under drag, onChange när man släpper / trycker tangent.
   */
  constructor(root, { onInput, onChange }) {
    this.root = root;
    this.svgHost = root.querySelector('.core-svg');
    this.marker = root.querySelector('.core-marker');
    this.markerLabel = root.querySelector('.core-marker-label');
    this.band = root.querySelector('.core-band');
    this.onInput = onInput;
    this.onChange = onChange;
    this.layers = new Map();
    this.selected = 0;
    this.dragging = false;

    this.ro = new ResizeObserver(() => this.render());
    this.ro.observe(this.svgHost);
    this._bindPointer();
    this._bindKeys();
    this.reset();
  }

  reset(state = 'pending') {
    for (const bp of CORE_SAMPLES) this.layers.set(bp, { state, result: null });
    this.render();
  }

  setLayer(bp, result) {
    if (!this.layers.has(bp)) return;
    if (result === 'loading') this.layers.set(bp, { state: 'loading', result: null });
    else this.layers.set(bp, { state: 'done', result });
    this.render();
  }

  /** Flytta markören. label = kort årtal; valueText = läsbar text för skärmläsare. */
  setSelected(bp, label, valueText) {
    this.selected = bp;
    const pct = (bp / MAX_BP) * 100;
    this.marker.style.top = `${pct}%`;
    const lo = (Math.max(0, bp - HALF) / MAX_BP) * 100;
    const hi = (Math.min(MAX_BP, bp + HALF) / MAX_BP) * 100;
    this.band.style.top = `${lo}%`;
    this.band.style.height = `${hi - lo}%`;
    if (label != null) this.markerLabel.textContent = label;
    this.markerLabel.dataset.edge = pct < 4 ? 'top' : pct > 96 ? 'bottom' : '';
    this.root.setAttribute('aria-valuenow', String(bp));
    if (valueText) this.root.setAttribute('aria-valuetext', valueText);
  }

  // ── Interaktion ──────────────────────────────────────────────────────

  _bpFromEvent(e) {
    const r = this.svgHost.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    return Math.round((f * MAX_BP) / 100) * 100;
  }

  _bindPointer() {
    const el = this.root;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      this.dragging = true;
      el.classList.add('is-dragging');
      el.setPointerCapture(e.pointerId);
      this.onInput(this._bpFromEvent(e));
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.onInput(this._bpFromEvent(e));
    });
    const end = (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      el.classList.remove('is-dragging');
      this.onChange(this._bpFromEvent(e));
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', () => {
      this.dragging = false;
      el.classList.remove('is-dragging');
      this.onChange(this.selected);
    });
  }

  _bindKeys() {
    this.root.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 100, ArrowRight: 100, ArrowUp: -100, ArrowLeft: -100, PageDown: 1000, PageUp: -1000 }[e.key];
      let bp = null;
      if (step != null) bp = this.selected + step;
      else if (e.key === 'Home') bp = 0;
      else if (e.key === 'End') bp = MAX_BP;
      if (bp == null) return;
      e.preventDefault();
      this.onChange(Math.max(0, Math.min(MAX_BP, bp)));
    });
  }

  // ── Ritning ──────────────────────────────────────────────────────────

  render() {
    const W = Math.round(this.svgHost.clientWidth);
    const H = Math.round(this.svgHost.clientHeight);
    if (!W || !H) return;
    const y = (bp) => (bp / MAX_BP) * H;

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('aria-hidden', 'true');

    let parts = `
      <defs>
        <pattern id="core-hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="9" height="9" fill="var(--layer-land)"/>
          <rect width="4.5" height="9" fill="var(--layer-water)"/>
        </pattern>
        <pattern id="core-hatch-ice" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="9" height="9" fill="var(--layer-ice)"/>
          <rect width="4.5" height="9" fill="var(--layer-water)"/>
        </pattern>
        <linearGradient id="core-round" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="#000" stop-opacity="0.24"/>
          <stop offset="0.2" stop-color="#000" stop-opacity="0"/>
          <stop offset="0.55" stop-color="#fff" stop-opacity="0.12"/>
          <stop offset="0.85" stop-color="#000" stop-opacity="0"/>
          <stop offset="1" stop-color="#000" stop-opacity="0.3"/>
        </linearGradient>
        <clipPath id="core-clip"><rect x="0" y="0" width="${W}" height="${H}" rx="6"/></clipPath>
      </defs>
      <g clip-path="url(#core-clip)">
      <rect x="0" y="0" width="${W}" height="${H}" fill="var(--clay-pale)"/>`;

    for (const bp of CORE_SAMPLES) {
      const y0 = y(Math.max(0, bp - HALF));
      const y1 = y(Math.min(MAX_BP, bp + HALF));
      parts += this.layerSvg(this.layers.get(bp), y0, y1 - y0, W);
    }
    // Lagergränser (varvens mörka vinterskikt).
    for (const bp of CORE_SAMPLES) {
      const yb = y(Math.min(MAX_BP, bp + HALF));
      if (yb > 1 && yb < H - 1) parts += `<rect x="0" y="${(yb - 1).toFixed(1)}" width="${W}" height="2" fill="var(--ink)" opacity="0.55"/>`;
    }
    parts += `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#core-round)"/></g>
      <rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="6" fill="none" stroke="var(--ink)" stroke-width="1.5"/>`;
    svg.innerHTML = parts;
    this.svgHost.replaceChildren(svg);
  }

  layerSvg(L, y0, h, W) {
    const r = L.result;
    const ys = y0.toFixed(1), hs = h.toFixed(1);
    if (L.state !== 'done') {
      const op = L.state === 'loading' ? 0.18 : 0;
      return `<rect x="0" y="${ys}" width="${W}" height="${hs}" fill="var(--clay-pale)"/>` +
        (op ? `<rect x="0" y="${ys}" width="${W}" height="${hs}" fill="var(--clay)" opacity="${op}"/>` : '');
    }
    const st = r ? r.status : 'error';
    if (st === 'water' || st === 'ice' || st === 'land') {
      // Troligt: fyllt lager med varvpar — ljust silt (sommar) och mörk lera (vinter).
      let s = `<rect x="0" y="${ys}" width="${W}" height="${hs}" fill="${FILL[st]}"/>`;
      const pairs = Math.max(2, Math.floor(h / 7));
      for (let i = 1; i < pairs; i++) {
        const yi = y0 + (h * i) / pairs;
        s += `<rect x="0" y="${(yi - 2).toFixed(1)}" width="${W}" height="1.5" fill="var(--ochre)" opacity="0.22"/>`;
        s += `<rect x="0" y="${yi.toFixed(1)}" width="${W}" height="1" fill="var(--ink)" opacity="0.16"/>`;
      }
      return s;
    }
    if (st === 'uncertain') {
      const pat = r.kind === 'is' ? 'core-hatch-ice' : 'core-hatch';
      return `<rect x="0" y="${ys}" width="${W}" height="${hs}" fill="url(#${pat})"/>`;
    }
    // Vet inte: tomt segment med prickad bläckkant.
    return `<rect x="0" y="${ys}" width="${W}" height="${hs}" fill="var(--surface)"/>
      <rect x="4" y="${(y0 + 3).toFixed(1)}" width="${Math.max(0, W - 8)}" height="${Math.max(0, h - 6).toFixed(1)}" fill="none" stroke="var(--ink)" stroke-width="2" stroke-dasharray="1.5 4" stroke-linecap="round"/>`;
  }
}
