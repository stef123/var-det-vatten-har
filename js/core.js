/**
 * core.js — Platsens borrkärna: tidslinjen ritad som en liggande sedimentkärna.
 *
 * Varje lager är ett stickprov ur SGU-modellen (vart tusende år), ritat ±500 år
 * brett — samma bredd som modellens tidsosäkerhet. Lagret ritas med appens
 * säkerhetsgrammatik (se certainty.js):
 *
 *   fyllt   = troligt (vatten / is / land)
 *   randigt = osäkert (platsen ligger i strandzonen)
 *   tomt    = vet inte (inga uppgifter / kunde inte hämtas)
 *   blekt   = inte hämtat än
 *
 * Interaktion: ett genomskinligt <input type="range"> ligger över kärnan, så
 * dra, tryck och tangentbord fungerar som en vanlig reglage (och tillgängligt).
 */

export const MAX_BP = 13500;
/** Stickproven, från istid (vänster) till idag (höger). */
export const CORE_SAMPLES = [13000, 12000, 11000, 10000, 9000, 8000, 7000, 6000, 5000, 4000, 3000, 2000, 1000, 0];
const HALF = 500; // ± år per lager = tidsosäkerheten

const SVG_NS = 'http://www.w3.org/2000/svg';
const H = 72; // kärnans höjd i px

const FILL = {
  water: 'var(--layer-water)',
  ice: 'var(--layer-ice)',
  land: 'var(--layer-land)',
};

export class Core {
  /**
   * @param {HTMLElement} root  .core-wrap
   * @param {HTMLInputElement} range  överliggande reglage
   */
  constructor(root, range) {
    this.root = root;
    this.range = range;
    this.svgHost = root.querySelector('.core-svg');
    this.marker = root.querySelector('.core-marker');
    this.markerLabel = root.querySelector('.core-marker-label');
    this.band = root.querySelector('.core-band');
    this.layers = new Map(); // sampleBP -> {state, result}
    this.selected = 0;
    this.width = 0;

    this.ro = new ResizeObserver(() => this.render());
    this.ro.observe(this.svgHost);
    this.reset();
  }

  /** Töm kärnan (ny plats). state: 'pending' (hämtas strax) | 'idle' (hämtas ej automatiskt). */
  reset(state = 'pending') {
    for (const bp of CORE_SAMPLES) this.layers.set(bp, { state, result: null });
    this.render();
  }

  /** Sätt ett lagers resultat (eller 'loading'). */
  setLayer(bp, result) {
    if (!this.layers.has(bp)) return;
    if (result === 'loading') this.layers.set(bp, { state: 'loading', result: null });
    else this.layers.set(bp, { state: 'done', result });
    this.render();
  }

  layerSummary() {
    return CORE_SAMPLES.map((bp) => ({ bp, ...this.layers.get(bp) }));
  }

  setSelected(bp, label) {
    this.selected = bp;
    const pct = ((MAX_BP - bp) / MAX_BP) * 100;
    this.marker.style.left = `${pct}%`;
    // Mjukt fält ±500 år runt markören = tidsosäkerheten.
    const lo = ((MAX_BP - Math.min(MAX_BP, bp + HALF)) / MAX_BP) * 100;
    const hi = ((MAX_BP - Math.max(0, bp - HALF)) / MAX_BP) * 100;
    this.band.style.left = `${lo}%`;
    this.band.style.width = `${hi - lo}%`;
    if (label != null) this.markerLabel.textContent = label;
    // Håll etiketten inom kärnan i kanterna.
    this.markerLabel.dataset.edge = pct < 12 ? 'left' : pct > 88 ? 'right' : '';
  }

  render() {
    const W = Math.round(this.svgHost.clientWidth);
    if (!W) return;
    this.width = W;
    const x = (bp) => ((MAX_BP - bp) / MAX_BP) * W;

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = `
      <defs>
        <pattern id="core-hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="9" height="9" fill="var(--layer-land)"/>
          <rect width="4.5" height="9" fill="var(--layer-water)"/>
        </pattern>
        <pattern id="core-hatch-ice" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="9" height="9" fill="var(--layer-ice)"/>
          <rect width="4.5" height="9" fill="var(--layer-water)"/>
        </pattern>
        <linearGradient id="core-round" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#000" stop-opacity="0.22"/>
          <stop offset="0.18" stop-color="#000" stop-opacity="0"/>
          <stop offset="0.55" stop-color="#fff" stop-opacity="0.10"/>
          <stop offset="0.85" stop-color="#000" stop-opacity="0"/>
          <stop offset="1" stop-color="#000" stop-opacity="0.28"/>
        </linearGradient>
        <clipPath id="core-clip"><rect x="0" y="0" width="${W}" height="${H}" rx="6"/></clipPath>
      </defs>`;

    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('clip-path', 'url(#core-clip)');
    // Botten: lera (det som syns där inget lager ritats).
    g.innerHTML = `<rect x="0" y="0" width="${W}" height="${H}" fill="var(--clay-pale)"/>`;

    let parts = '';
    for (const bp of CORE_SAMPLES) {
      const L = this.layers.get(bp);
      const x0 = x(Math.min(MAX_BP, bp + HALF));
      const x1 = x(Math.max(0, bp - HALF));
      const w = x1 - x0;
      parts += this.layerSvg(L, x0, w);
    }
    // Lagergränser (varvens mörka vinterskikt).
    for (const bp of CORE_SAMPLES) {
      const xb = x(Math.max(0, bp - HALF));
      if (xb > 1 && xb < W - 1) parts += `<rect x="${(xb - 1).toFixed(1)}" y="0" width="2" height="${H}" fill="var(--ink)" opacity="0.55"/>`;
    }
    // Cylinderform.
    parts += `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#core-round)"/>`;
    g.innerHTML += parts;
    svg.appendChild(g);
    svg.innerHTML += `<rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="6" fill="none" stroke="var(--ink)" stroke-width="1.5"/>`;

    this.svgHost.replaceChildren(svg);
  }

  layerSvg(L, x0, w) {
    const r = L.result;
    const xs = x0.toFixed(1), ws = w.toFixed(1);
    if (L.state !== 'done') {
      // Inte hämtat än / hämtas: blek lera (laddas = något mörkare).
      const op = L.state === 'loading' ? 0.18 : 0;
      return `<rect x="${xs}" y="0" width="${ws}" height="${H}" fill="var(--clay-pale)"/>` +
        (op ? `<rect x="${xs}" y="0" width="${ws}" height="${H}" fill="var(--clay)" opacity="${op}"/>` : '');
    }
    const st = r ? r.status : 'error';
    if (st === 'water' || st === 'ice' || st === 'land') {
      // Troligt: fyllt lager med varvpar — ljust silt (sommar) och mörk lera (vinter).
      let s = `<rect x="${xs}" y="0" width="${ws}" height="${H}" fill="${FILL[st]}"/>`;
      const pairs = Math.max(2, Math.floor(w / 7));
      for (let i = 1; i < pairs; i++) {
        const xi = x0 + (w * i) / pairs;
        s += `<rect x="${(xi - 2).toFixed(1)}" y="0" width="1.5" height="${H}" fill="var(--ochre)" opacity="0.22"/>`;
        s += `<rect x="${xi.toFixed(1)}" y="0" width="1" height="${H}" fill="var(--ink)" opacity="0.16"/>`;
      }
      return s;
    }
    if (st === 'uncertain') {
      const pat = r.kind === 'is' ? 'core-hatch-ice' : 'core-hatch';
      return `<rect x="${xs}" y="0" width="${ws}" height="${H}" fill="url(#${pat})"/>`;
    }
    // Vet inte: tomt segment med prickad bläckkant.
    return `<rect x="${xs}" y="0" width="${ws}" height="${H}" fill="var(--surface)"/>
      <rect x="${(x0 + 3).toFixed(1)}" y="5" width="${Math.max(0, w - 6).toFixed(1)}" height="${H - 10}" fill="none" stroke="var(--ink)" stroke-width="2" stroke-dasharray="1.5 4" stroke-linecap="round"/>`;
  }
}
