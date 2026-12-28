/**
 * geo.js — Geolokalisering (WGS84, lat/long).
 *
 * Växlar igenom navigator.geolocation.getCurrentPosition med hög noggrannhet
 * och översätter felkoder till vänliga, klassade felmeddelanden på svenska.
 */

/**
 * Hämta användarens position (WGS84).
 * @param {object} [options]
 * @param {number} [options.timeout=15000]
 * @param {number} [options.maximumAge=60000]
 * @returns {Promise<{latitude:number, longitude:number, accuracy:number}>}
 * @throws {Error & {kind:string}} kind: 'unsupported' | 'denied' | 'unavailable' | 'timeout' | 'unknown'
 */
export function getPosition({ timeout = 15000, maximumAge = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(
        Object.assign(new Error('Webbläsaren stödjer inte positionstjänster.'), {
          kind: 'unsupported',
        })
      );
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        });
      },
      (err) => {
        const code = err && err.code;
        let kind = 'unknown';
        let message = 'Kunde inte hämta din position.';

        if (code === 1) {
          kind = 'denied';
          message =
            'Lägesbehörigheten nekades. Tillåt position i webbläsarens inställningar och prova igen.';
        } else if (code === 2) {
          kind = 'unavailable';
          message = 'Positionen kunde inte fastställas. Kontrollera att GPS/LTE är påslaget.';
        } else if (code === 3) {
          kind = 'timeout';
          message = 'Positionstjänsten svarade inte i tid. Prova igen.';
        }

        reject(Object.assign(new Error(message), { kind }));
      },
      { enableHighAccuracy: true, timeout, maximumAge }
    );
  });
}

/**
 * Följ positionen löpande. Ger en funktion som stoppar bevakningen.
 * @param {(p:{latitude:number, longitude:number, accuracy:number})=>void} onPos
 * @param {(err:Error)=>void} [onErr]
 */
export function watchPosition(onPos, onErr = () => {}) {
  if (!('geolocation' in navigator)) {
    onErr(new Error('Webbläsaren stödjer inte positionstjänster.'));
    return () => {};
  }
  const id = navigator.geolocation.watchPosition(
    (pos) => onPos({
      latitude: pos.coords.latitude,
      longitude: pos.coords.longitude,
      accuracy: pos.coords.accuracy,
      heading: pos.coords.heading, // färdriktning (grader) när man rör sig, annars null/NaN
      speed: pos.coords.speed,
    }),
    (err) => onErr(err),
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 }
  );
  return () => navigator.geolocation.clearWatch(id);
}
