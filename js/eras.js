/**
 * eras.js — Tidsperioder som snabbval och som "var i historien är vi?".
 *
 * Gränserna är ungefärliga och följer den vanliga svenska indelningen
 * (de varierar mellan regioner och forskare). Snabbvalen pekar på ett
 * hundraårssteg mitt i respektive period.
 */

/** Snabbval, ordnade från dåtid (vänster) till nutid (höger). */
export const ERAS = [
  { id: 'istid', label: 'Istidens slut', emoji: '🧊', bp: 13500 },
  { id: 'jagar', label: 'Jägar\u00adstenålder', emoji: '🏹', bp: 8000 },
  { id: 'bonde', label: 'Bonde\u00adstenålder', emoji: '🌾', bp: 5000 },
  { id: 'brons', label: 'Bronsålder', emoji: '🛡️', bp: 3000 },
  { id: 'viking', label: 'Vikingatid', emoji: '⛵', bp: 1000 },
  { id: 'idag', label: 'Idag', emoji: '📍', bp: 0 },
];

/**
 * Vilken period ett år (Cal. BP) ligger i, i bestämd form ("bronsåldern").
 * @param {number} yearsBP
 * @returns {string}
 */
export function periodName(yearsBP) {
  if (yearsBP <= 1) return 'idag';
  const year = 1950 - yearsBP; // astronomiskt år, negativt = f.Kr.
  if (year >= 1520) return 'nyare tiden';
  if (year >= 1050) return 'medeltiden';
  if (year >= 800) return 'vikingatiden';
  if (year >= -500) return 'järnåldern';
  if (year >= -1700) return 'bronsåldern';
  if (year >= -4000) return 'bondestenåldern';
  if (year >= -9500) return 'jägarstenåldern';
  return 'slutet av istiden';
}

/** Snabbvalet som ligger närmast ett givet år (för att markera aktiv knapp). */
export function eraForBP(yearsBP) {
  return ERAS.find((e) => e.bp === yearsBP) || null;
}
