/**
 * uncertainty.js — Logik för osäkerhetszonen kring den modellerade strandkanten.
 *
 * Varför inte en skarp gräns? SGU:s Strandförskjutningsmodell (v1.0, 2022) bygger
 * på en höjdmodell med 50 m upplösning, och tröskelhöjderna har ett fel på upp
 * till ca 5 m i höjd. I flack terräng kan 5 m i höjd motsvara hundratals meter i
 * sidled. SGU skriver själva att modellen ger en generaliserad, regional bild och
 * inte är avsedd för detaljerade lokala studier.
 *
 * Zonen beräknas därför som:
 *
 *   band = MODEL_HORIZONTAL_M (minst en höjdmodellcell)
 *        + GPS-noggrannheten (om den är känd)
 *
 *   [ land ]     > band utanför vatten/is-polygonerna
 *   [ okänt ]    ≤ band från strandkanten (åt båda håll)
 *   [ vatten ]   > band inuti en hav/sjö-polygon (motsvarande för is)
 *
 * MODEL_HORIZONTAL_M är en medveten, försiktig miniminivå — justera gärna.
 */

/** Minsta osäkerhet i sidled från modellen själv (m) ≈ en 50 m-cell. */
export const MODEL_HORIZONTAL_M = 50;

/** Tak för hur mycket GPS-osäkerhet vi räknar in (m). Sämre fix ⇒ visa varning. */
export const GPS_ACCURACY_CAP_M = 500;

/**
 * Osäkerhetszonens bredd (m) för en given GPS-noggrannhet.
 * @param {number|null|undefined} gpsAccuracyM
 * @returns {number}
 */
export function uncertaintyBandMeters(gpsAccuracyM) {
  const gps =
    typeof gpsAccuracyM === 'number' && isFinite(gpsAccuracyM) && gpsAccuracyM > 0
      ? Math.min(gpsAccuracyM, GPS_ACCURACY_CAP_M)
      : 0;
  return Math.round(MODEL_HORIZONTAL_M + gps);
}

/**
 * Klassificera utifrån var punkten ligger i förhållande till strandkanten.
 *
 * @param {string|null} kind Klass punkten ligger i ('hav'|'issjö'|'sjö'|'is'),
 *        null om den ligger utanför alla polygoner.
 * @param {number} distanceM Avstånd till närmaste strandkant (m).
 *        Infinity = ingen strandkant inom sökradien.
 * @param {number} bandM Osäkerhetszonens bredd (m).
 * @returns {'water'|'land'|'ice'|'uncertain'|'no_data'}
 */
export function classifyFromProximity(kind, distanceM, bandM) {
  if (typeof distanceM !== 'number' || Number.isNaN(distanceM)) return 'no_data';
  if (distanceM <= bandM) return 'uncertain';
  if (kind === 'is') return 'ice';
  if (kind === 'hav' || kind === 'sjö' || kind === 'issjö') return 'water';
  return 'land';
}

/** Etiketter/emoji per status (svenskt UI). */
export const STATUS_META = {
  water: { label: 'Vatten', emoji: '💧' },
  land: { label: 'Land', emoji: '🏞️' },
  ice: { label: 'Inlandsis', emoji: '🧊' },
  uncertain: { label: 'Nära strandkanten', emoji: '🌫️' },
  no_data: { label: 'Data saknas här', emoji: '—' },
  error: { label: 'Fel', emoji: '⚠️' },
};

/** Läsbar etikett för klassen, null annars. */
export function kindLabel(kind) {
  if (kind === 'hav') return 'hav';
  if (kind === 'issjö') return 'issjö';
  if (kind === 'sjö') return 'sjö';
  if (kind === 'is') return 'inlandsis';
  return null;
}

/**
 * CSS-gradient för band-visualiseringen i UI-kortet:
 * strandkanten (transparent) → djupt (mättad blå/vatten).
 * @returns {string}
 */
export function bandCssGradient() {
  const c = '37, 99, 235';
  return `linear-gradient(to bottom,
    rgba(${c}, 0) 0%,
    rgba(${c}, 0.18) 45%,
    rgba(${c}, 0.55) 78%,
    rgba(${c}, 0.9) 100%)`;
}

/**
 * Mappa avstånd till strandkanten (m) till position 0..1 i bandet
 * (0 = precis vid strandkanten, 1 = "djupt"/klart). Kantas mot ändarna.
 * @param {number|null} distanceM
 * @param {number} bandM
 * @returns {number}
 */
export function distanceToBandPosition(distanceM, bandM) {
  if (typeof distanceM !== 'number' || !isFinite(distanceM)) return 1;
  return Math.min(1, Math.max(0, distanceM / (2 * bandM)));
}
