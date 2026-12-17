/**
 * time.js — Tidsangivelser för Strandförskjutningsmodellen.
 *
 * Modellen anger kalibrerade år före 1950 (Cal. BP). För en historisk publik är
 * kalenderår (f.Kr./e.Kr.) lättare att relatera till, så vi visar båda.
 *
 * Obs (SGU:s produktbeskrivning): dateringsfelen är generellt 50–500 år, och
 * hundraårsstegen ska läsas som relativa förändringar — inte exakta årtal.
 */

/** Ungefärlig tidsosäkerhet att kommunicera i UI:t (år). */
export const TIME_UNCERTAINTY_YEARS = 500;

/**
 * Cal. BP → kalenderår (negativt = f.Kr.). Det finns inget år 0:
 * 1 e.Kr. föregås direkt av 1 f.Kr.
 * @param {number} yearsBP
 * @returns {number} astronomiskt år (0 = 1 f.Kr., -1 = 2 f.Kr. …)
 */
export function bpToAstronomicalYear(yearsBP) {
  return 1950 - yearsBP;
}

/**
 * Kalenderår som text, t.ex. "ca 6050 f.Kr." eller "ca 1050 e.Kr.".
 * @param {number} yearsBP
 * @returns {string}
 */
export function calendarYearText(yearsBP) {
  const astro = bpToAstronomicalYear(yearsBP);
  const fmt = (n) => new Intl.NumberFormat('sv-SE').format(n);
  // Avrundat ("ca"): vi bortser från att år 0 saknas — modellens tidsosäkerhet
  // är ändå hundratals år, och jämna tal (t.ex. 6050 f.Kr.) är lättare att läsa.
  if (astro <= 0) return `ca ${fmt(-astro || 1)} f.Kr.`;
  return `ca ${fmt(astro)} e.Kr.`;
}

/**
 * Huvudetikett för tidslinjen.
 * @param {number} yearsBP
 * @returns {string}
 */
export function formatYear(yearsBP) {
  if (yearsBP <= 1) return 'Nu (1949)';
  return calendarYearText(yearsBP);
}

/**
 * Sekundär etikett (vetenskaplig tidsangivelse).
 * @param {number} yearsBP
 * @returns {string}
 */
export function formatYearBP(yearsBP) {
  if (yearsBP <= 1) return 'modellens nutid';
  return `${new Intl.NumberFormat('sv-SE').format(yearsBP)} år före 1950`;
}
