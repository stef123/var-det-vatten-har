/**
 * compass.js — Åt vilket håll är du vänd? Delas av kartan och ljudspårningen.
 *
 * Källor, i ordning:
 *  1. GPS:ens färdriktning när du går (≥ 1,2 m/s) – stabil och oberoende av
 *     magnetfält, men finns bara i rörelse.
 *  2. Telefonens kompass (deviceorientation). iOS kräver att användaren ger
 *     lov, och frågan får bara ställas efter ett tryck – därför start() från
 *     knapptryck (Min plats, Följ mig, Ljud).
 * Utan källa är riktningen null, och kartan visar bara pricken.
 */

const listeners = new Set();
let heading = null;
let compassH = null;
let gpsH = null;
let gpsT = 0;
let started = false;
let denied = false;

function emit() {
  const h = gpsH != null && Date.now() - gpsT < 4000 ? gpsH : compassH;
  if (h === heading) return;
  heading = h;
  for (const fn of listeners) fn(heading);
}

function smooth(prev, h, k) {
  if (prev == null) return h;
  const d = ((h - prev + 540) % 360) - 180;
  return (prev + d * k + 360) % 360;
}

function onOrient(e) {
  let h = null;
  if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading; // iOS
  else if (e.absolute && typeof e.alpha === 'number') h = (360 - e.alpha) % 360; // Android
  if (h == null || Number.isNaN(h)) return;
  const so = (screen.orientation && screen.orientation.angle) || 0;
  compassH = smooth(compassH, (h + so + 360) % 360, 0.25);
  emit();
}

/** Starta kompassen. Anropa från ett knapptryck (iOS frågar om lov). */
export async function startCompass() {
  if (started || denied) return !denied;
  const DOE = window.DeviceOrientationEvent;
  if (!DOE) return false;
  if (typeof DOE.requestPermission === 'function') {
    try {
      if ((await DOE.requestPermission()) !== 'granted') { denied = true; return false; }
    } catch {
      return false; // inte från ett tryck – försök igen nästa gång
    }
  }
  started = true;
  if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', onOrient, true);
  else window.addEventListener('deviceorientation', onOrient, true);
  return true;
}

/** Kan kompassen startas utan att fråga (Android, dator)? */
export function compassNeedsPermission() {
  const DOE = window.DeviceOrientationEvent;
  return !!(DOE && typeof DOE.requestPermission === 'function');
}

/** Färdriktning från GPS:en (watchPosition). */
export function noteCourse(h, speed) {
  if (typeof h === 'number' && !Number.isNaN(h) && typeof speed === 'number' && speed >= 1.2) {
    gpsH = smooth(gpsH, h, 0.5);
    gpsT = Date.now();
    emit();
  }
}

export function getHeading() {
  return heading;
}

export function onHeading(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
