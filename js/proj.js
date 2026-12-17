/**
 * proj.js — Koordinatkonvertering WGS84 → SWEREF99 TM (EPSG:3006) via proj4js.
 *
 * Två praktiska detaljer är avgörande här (båda verifierade mot proj4 2.9.2):
 *
 * 1. proj4s dist-bundling (CDN) innehåller INTE EPSG:3006 i sin inbäddade
 *    EPSG-databas (endast ett fåtal koder t.ex. 4326/3857), och dess `omerc`
 *    (den officiella Gauss-Schumacher-formeln för EPSG:3006) returnerar
 *    [null, null] för vanliga punkter. Vi använder därför `tmerc` (sann TM)
 *    med samma parametrar (centralmeridian 21°E, skala 0,9996, falskt öst
 *    500 000 m, Bessel-ellipsoid + towgs84-förskjutning). Skillnaden mellan
 *    tmerc och omerc i Sverige är mindre än ca 1 m — mindre än appens
 *    ±3 m osäkerhetsband, så precisionen räcker för land/vatten-klassning.
 *
 * 2. proj4s definitionsparsning kräver `+`-prefix på nyckel=värde-par.
 *    Utan det throwar proj4 en rå sträng (inte ett Error-objekt), vilket
 *    ger otydliga felmeddelanden.
 */

const SWEREF99_TM = [
  '+proj=tmerc',
  '+lat_0=0',
  '+lon_0=21',
  '+k_0=0.9996',
  '+x_0=500000',
  '+y_0=0',
  '+ellps=bessel',
  '+towgs84=414.10,41.30,103.30,0.15,-0.26,0.12,-2.0',
].join(' ');

/**
 * @returns {Function} proj4-funktionen från CDN-skriptet
 * @throws {Error} om proj4js inte laddats
 */
export function ensureProj() {
  if (typeof window === 'undefined' || typeof window.proj4 !== 'function') {
    throw Object.assign(
      new Error('proj4js kunde inte laddas — kontrollera nätverket/CDN (cdn.jsdelivr.net).'),
      { kind: 'proj-missing' }
    );
  }
  return window.proj4;
}

/**
 * Konvertera WGS84 (lat/long) till SWEREF99 TM (meter).
 * @param {number} lat
 * @param {number} lon
 * @returns {{x:number, y:number}}
 */
export function wgs84ToSweref99TM(lat, lon) {
  const proj4 = ensureProj();
  let out;
  try {
    out = proj4('WGS84', SWEREF99_TM, [lon, lat]);
  } catch (e) {
    // proj4 kan kasta råa strängar (inte Error-objekt) — översätt till något läsbar.
    throw new Error('Koordinatkonverteringen misslyckades. Detalj: ' + String(e).slice(0, 200));
  }
  if (!out || typeof out[0] !== 'number' || typeof out[1] !== 'number' || !isFinite(out[0]) || !isFinite(out[1])) {
    throw new Error('Koordinatkonverteringen gav ett ogiltigt resultat.');
  }
  return { x: out[0], y: out[1] };
}

/**
 * Grovt raktvinkligt gränsområde runt Sverige (inte exakta gränser).
 * Tillräckligt för att utesluta t.ex. Finland, Danmark och havet utanför
 * modellens omfattning, så vi inte skickar meningslösa anrop till SGU.
 */
const SWEDEN_BOUNDS = {
  minLat: 55.2,
  maxLat: 69.2,
  minLon: 10.3,
  maxLon: 24.5,
};

/**
 * @param {number} lat
 * @param {number} lon
 * @returns {boolean}
 */
export function isProbablyInSweden(lat, lon) {
  return (
    lat >= SWEDEN_BOUNDS.minLat &&
    lat <= SWEDEN_BOUNDS.maxLat &&
    lon >= SWEDEN_BOUNDS.minLon &&
    lon <= SWEDEN_BOUNDS.maxLon
  );
}
