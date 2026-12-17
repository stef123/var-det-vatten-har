/**
 * geom.js — Polygonverktyg (WGS84, lon/lat) för Strandförskjutningsmodellen.
 *
 * Modellen är polygonbaserad (hav/sjö/inlandsis per hundraårsbucket), så appen
 * behöver: punkt-i-polygon, avstånd till polygonkanten (strandkanten, i meter)
 * och en bbox runt punkten för API-queryn.
 *
 * Avstånden beräknas i en lokal euklidisk approximation (equirectangular) vid
 * punktens breddgrad — tillräckligt exakt för avstånd i meterskala.
 */

const M_PER_DEG_LAT = 111320;

function scaleAt(refLat) {
  const rad = (refLat * Math.PI) / 180;
  return { mx: M_PER_DEG_LAT * Math.cos(rad), my: M_PER_DEG_LAT };
}

/**
 * Flata lista av alla rings (utanringar + hål) ur en GeoJSON-geometri.
 * @param {{type:string, coordinates:any}} geom
 * @returns {number[][][]|null}
 */
export function polygonRings(geom) {
  if (!geom) return null;
  if (geom.type === 'Polygon') return geom.coordinates;
  if (geom.type === 'MultiPolygon') return geom.coordinates.flat();
  return null;
}

/**
 * Punkt-i-polygon (raycasting, even-odd över alla rings — hanterar hål).
 * @param {number} lon
 * @param {number} lat
 * @param {{type:string, coordinates:any}} geom
 * @returns {boolean}
 */
export function pointInPolygon(lon, lat, geom) {
  const rings = polygonRings(geom);
  if (!rings) return false;
  const point = [lon, lat];
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      if (yi > point[1] !== yj > point[1] &&
          point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/**
 * Minsta avståndet (meter) från punkten till polygonens gräns.
 * @param {number} lon
 * @param {number} lat
 * @param {{type:string, coordinates:any}} geom
 * @param {number} refLat Breddgrad för den lokala skalningen
 * @returns {number}
 */
export function distanceToBoundaryMeters(lon, lat, geom, refLat) {
  const rings = polygonRings(geom);
  if (!rings) return Infinity;
  const { mx, my } = scaleAt(refLat);
  const px = lon * mx, py = lat * my;
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = ring[j][0] * mx, ay = ring[j][1] * my;
      const bx = ring[i][0] * mx, by = ring[i][1] * my;
      const d = distPointSegment(px, py, ax, ay, bx, by);
      if (d < best) {
        best = d;
        if (best < 1e-9) return 0;
      }
    }
  }
  return best;
}

function distPointSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Bbox (WGS84: [west, south, east, north]) runt en punkt med radie i meter.
 * @param {number} lon
 * @param {number} lat
 * @param {number} radiusM
 * @returns {number[]}
 */
export function bboxAroundPoint(lon, lat, radiusM) {
  const { mx, my } = scaleAt(lat);
  const dl = radiusM / mx;
  const db = radiusM / my;
  return [lon - dl, lat - db, lon + dl, lat + db];
}

/**
 * Närmaste punkt på polygonens gräns (strandkanten) och avståndet dit.
 * @returns {{lon:number, lat:number, distanceM:number}|null}
 */
export function nearestBoundaryPoint(lon, lat, geom, refLat) {
  const rings = polygonRings(geom);
  if (!rings) return null;
  const { mx, my } = scaleAt(refLat);
  const px = lon * mx, py = lat * my;
  let best = { d: Infinity, x: 0, y: 0 };
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = ring[j][0] * mx, ay = ring[j][1] * my;
      const bx = ring[i][0] * mx, by = ring[i][1] * my;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const x = ax + t * dx, y = ay + t * dy;
      const d = Math.hypot(px - x, py - y);
      if (d < best.d) best = { d, x, y };
    }
  }
  if (!isFinite(best.d)) return null;
  return { lon: best.x / mx, lat: best.y / my, distanceM: best.d };
}

/**
 * Kompassriktning (0 = norr, 90 = öster) från punkt A till punkt B, i grader.
 * Lokal approximation — gott nog för kilometeravstånd.
 */
export function bearingDeg(fromLon, fromLat, toLon, toLat) {
  const { mx, my } = scaleAt(fromLat);
  const dx = (toLon - fromLon) * mx;
  const dy = (toLat - fromLat) * my;
  const deg = (Math.atan2(dx, dy) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/** Väderstreck i ord för en kompassriktning. */
export function compassWord(deg) {
  const words = ['norr', 'nordost', 'öster', 'sydost', 'söder', 'sydväst', 'väster', 'nordväst'];
  return words[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}
