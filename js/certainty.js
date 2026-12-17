/**
 * certainty.js — Appens gemensamma säkerhetsskala.
 *
 * Varje påstående i appen bär en av fyra nivåer. Nivån visas ALLTID både med
 * ord och med ett mönster (aldrig bara färg), och samma mönster används i
 * kartan, borrkärnan, kameran och skogspanelen:
 *
 *   uppmätt  heldragen linje   observerat idag (kartan, din GPS-position)
 *   troligt  fyllt             modellens bästa bild, utanför osäkerhetszonen
 *   osäkert  randigt           inom osäkerhetszonen / stort felspann
 *   vet inte tomt, prickad kant inga uppgifter
 */

export const LEVELS = {
  matt: {
    key: 'matt',
    label: 'Uppmätt',
    desc: 'Mätt eller observerat i dag, till exempel kartan och din position.',
  },
  troligt: {
    key: 'troligt',
    label: 'Troligt',
    desc: 'Modellens bästa bild. Rimligt säker i stora drag, men inte exakt på metern eller året.',
  },
  osakert: {
    key: 'osakert',
    label: 'Osäkert',
    desc: 'Modellen kan inte avgöra. Det kan ha varit på båda sätten.',
  },
  okant: {
    key: 'okant',
    label: 'Vet inte',
    desc: 'Det finns inga uppgifter här.',
  },
};

/** Säkerhetsnivå för ett strandförskjutningsresultat. */
export function shoreLevel(status, kind = null) {
  // SGU kallar själv sina sjöar (kod 4) ungefärliga ⇒ aldrig mer än osäkert.
  if (status === 'water' && kind === 'sjö') return 'osakert';
  if (status === 'water' || status === 'ice' || status === 'land') return 'troligt';
  if (status === 'uncertain') return 'osakert';
  return 'okant';
}

/** Liten etikett: mönsterruta + ord. */
export function chipHtml(level, extra = '') {
  const l = LEVELS[level] || LEVELS.okant;
  return `<span class="cert cert--${l.key}"><span class="cert-swatch" aria-hidden="true"></span>${l.label}${extra}</span>`;
}

/** Hela skalan som förklaring (samma överallt). */
export function legendHtml({ withMatt = true } = {}) {
  const keys = withMatt ? ['matt', 'troligt', 'osakert', 'okant'] : ['troligt', 'osakert', 'okant'];
  return `<dl class="legend">${keys
    .map(
      (k) => `<div class="legend-row">
        <dt>${chipHtml(k)}</dt>
        <dd>${LEVELS[k].desc}</dd>
      </div>`
    )
    .join('')}</dl>`;
}
