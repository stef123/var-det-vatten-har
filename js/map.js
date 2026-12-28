/**
 * map.js — Karta (Leaflet + OpenStreetMap).
 *
 *  - Tryck på kartan ⇒ välj plats (callback onPick).
 *  - Visar vald plats med en stor, tydlig nål (syns i solljus).
 *  - Ritar SGU-polygonerna för vald period: hav/sjö i blått, inlandsis i vitt.
 *
 * Leaflet laddas från CDN. Saknas det (offline, CDN-fel) ska appen ändå gå
 * att använda med GPS — se HistoryMap.available().
 */

import { kindOf } from './sguClient.js';
import { glyphSvg } from './heritage.js';

const SWEDEN_VIEW = { center: [62.3, 16.5], zoom: 5 };
const PLACE_ZOOM = 13;

// Samma säkerhetsgrammatik som borrkärnan: fyllt = troligt, randig zon = osäkert.
const STYLE = {
  // Ingen kantlinje: en heldragen linje betyder "uppmätt" i appens grammatik.
  water: { stroke: false, weight: 0, fillColor: '#2e6c9e', fillOpacity: 0.45 },
  // Modellens ungefärliga sjöar: randiga = osäkert (samma grammatik som överallt).
  lake: { stroke: false, weight: 0, fillColor: 'url(#hatch-lake)', fillOpacity: 1 },
  ice: { stroke: false, weight: 0, fillColor: '#f4f6f7', fillOpacity: 0.8 },
};
// Forna sjöar ur jordartskartan: annan färg (grönblå) än modellens vatten.
// Sjösediment = troligt (fyllt), kärr/tidvis under vatten = osäkert (randigt).
// Gamla stränder: ockra (sand och sten). Heldragen = karterad i fält.
const SHORE_STYLE = {
  strandvall: { color: '#a87a2a', weight: 4, opacity: 0.95, lineCap: 'round' },
  fornstrand: { color: '#a87a2a', weight: 3, opacity: 0.95, dashArray: '2 6', lineCap: 'round' },
  hk: { color: '#b5451b', weight: 3, opacity: 0.9, dashArray: '10 6' },
  klapper: { stroke: false, fillColor: '#c8a05a', fillOpacity: 0.5 },
};
const SOIL_STYLE = {
  sjo: { stroke: false, weight: 0, fillColor: '#2b7a78', fillOpacity: 0.42 },
  karr: { stroke: false, weight: 0, fillColor: 'url(#hatch-sed)', fillOpacity: 1 },
  blot: { stroke: false, weight: 0, fillColor: 'url(#hatch-sed)', fillOpacity: 1 },
};
const ZONE = { color: '#b5451b', opacity: 0.5, fill: false, lineCap: 'butt', dashArray: '5 5' };

export class HistoryMap {
  /** @returns {boolean} om Leaflet finns laddat */
  static available() {
    return typeof window !== 'undefined' && typeof window.L === 'object' && !!window.L.map;
  }

  /**
   * @param {HTMLElement} el
   * @param {{onPick:(p:{lat:number,lon:number})=>void}} opts
   */
  constructor(el, { onPick }) {
    const L = window.L;
    this.L = L;
    this.onPick = onPick;

    this.map = L.map(el, {
      preferCanvas: true, // stora polygoner ritas snabbare på canvas
      zoomControl: true,
      attributionControl: true,
    }).setView(SWEDEN_VIEW.center, SWEDEN_VIEW.zoom);

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      crossOrigin: 'anonymous', // så att kartbilden kan sparas (canvas blir inte "smutsig")
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · <a href="https://www.sgu.se">SGU</a> · RAÄ',
    }).addTo(this.map);
    // Kort källrad (Leaflet nämns under Källor och licenser) så att den inte skymmer knapparna.
    if (this.map.attributionControl && this.map.attributionControl.setPrefix) this.map.attributionControl.setPrefix(false);

    // Skalstock (meter/km) uppe till vänster under zoomknapparna.
    if (L.control && L.control.scale) L.control.scale({ imperial: false, maxWidth: 120, position: 'topleft' }).addTo(this.map);

    // Egna lager-plan: "past" = tidens vatten/is (kan klippas vid jämförelse),
    // "shores" = gamla stränder ovanpå.
    const pane = (name, z) => {
      if (!this.map.createPane) return undefined;
      const el = this.map.createPane(name);
      el.style.zIndex = String(z);
      return name;
    };
    this.pastPane = pane('past', 405);
    this.shorePane = pane('shores', 420);
    const svgIn = (p) => (L.svg ? L.svg({ padding: 0.3, pane: p }) : undefined);

    // SVG så att randmönstret (url(#…)) fungerar; ritas under tidens vatten.
    const svg = L.svg ? L.svg({ padding: 0.3 }) : undefined;
    this.soilLayer = L.geoJSON(null, {
      style: (f) => SOIL_STYLE[f.properties.kind] || SOIL_STYLE.karr,
      interactive: false,
      renderer: svg,
    }).addTo(this.map);

    // Gamla stränder: ritas ovanpå tidens vatten (de är spår i terrängen).
    this.shoreLayer = null; // skapas efter dataLayer, se nedan

    this.dataLayer = L.geoJSON(null, {
      style: (f) => { const k = kindOf(f); return k === 'is' ? STYLE.ice : k === 'sjö' ? STYLE.lake : STYLE.water; },
      interactive: false,
      pane: this.pastPane,
      renderer: svgIn(this.pastPane), // randiga sjöar kräver SVG
    }).addTo(this.map);
    this.shoreLayer = L.geoJSON(null, {
      pane: this.shorePane,
      renderer: svgIn(this.shorePane),
      style: (f) => SHORE_STYLE[f.properties.kind] || SHORE_STYLE.strandvall,
      bubblingMouseEvents: false,
      onEachFeature: (f, layer) => {
        if (layer.on) layer.on('click', (e) => this.onShoreClick && this.onShoreClick(f, e && e.latlng));
      },
    }).addTo(this.map);
    // Osäker strandzon: kanten ritad lika bred som zonen (±band meter), randig.
    this.zoneLayer = L.geoJSON(null, {
      style: () => ({ ...ZONE, weight: this.zoneWeight() }),
      interactive: false,
      pane: this.pastPane,
      renderer: svgIn(this.pastPane),
    }).addTo(this.map);
    this.compareOn = false;
    this.compareX = 0;
    this.map.on('move zoom resize', () => this.updateClip());
    this.bandM = 0;
    this.map.on('zoomend', () => this.zoneLayer.setStyle({ ...ZONE, weight: this.zoneWeight() }));

    this.marker = null;
    this.accuracyCircle = null;

    this.map.on('click', (e) => this.onPick({ lat: e.latlng.lat, lon: e.latlng.lng }));
  }

  /**
   * Visa vald plats.
   * @param {{lat:number, lon:number}} point
   * @param {{accuracy?:number|null, fly?:boolean}} [opts]
   */
  setPoint(point, { accuracy = null, fly = true } = {}) {
    const L = this.L;
    const latlng = [point.lat, point.lon];
    if (!this.marker) {
      this.marker = L.marker(latlng, {
        icon: L.divIcon({
          className: 'map-pin',
          html: '<div class="map-pin-dot"></div>',
          iconSize: [34, 34],
          iconAnchor: [17, 17],
        }),
        keyboard: false,
        interactive: false,
      }).addTo(this.map);
    } else {
      this.marker.setLatLng(latlng);
    }

    if (this.accuracyCircle) {
      this.accuracyCircle.remove();
      this.accuracyCircle = null;
    }
    if (accuracy && accuracy > 15) {
      this.accuracyCircle = L.circle(latlng, {
        radius: accuracy,
        color: '#1f1c18',
        weight: 1,
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(this.map);
    }

    if (fly) {
      this.map.setView(latlng, Math.max(this.map.getZoom(), PLACE_ZOOM));
    }
  }

  /** Fornlämningar som små symboler (positionen är uppmätt). */
  showPlaces(places = []) {
    const L = this.L;
    if (!this.placeLayer) {
      // Täta lämningar (t.ex. hundratals hällristningar i Tanum) slås ihop till en siffra.
      this.placeLayer = L.markerClusterGroup
        ? L.markerClusterGroup({
          maxClusterRadius: 44,
          disableClusteringAtZoom: 17,
          showCoverageOnHover: false,
          spiderfyOnMaxZoom: true,
          iconCreateFunction: (c) => {
            const n = c.getChildCount();
            const s = n < 10 ? 34 : n < 100 ? 40 : 46;
            return L.divIcon({ className: 'map-cluster', html: `<span>${n}</span>`, iconSize: [s, s] });
          },
        }).addTo(this.map)
        : L.layerGroup().addTo(this.map);
    }
    this.placeLayer.clearLayers();
    for (const p of places) {
      L.marker([p.lat, p.lon], {
        icon: L.divIcon({ className: 'map-place', html: glyphSvg(p.type, 22), iconSize: [32, 32], iconAnchor: [16, 16] }),
        title: p.name,
        keyboard: true,
        bubblingMouseEvents: false,
      })
        .on('click', () => this.onPlaceClick && this.onPlaceClick(p))
        .addTo(this.placeLayer);
    }
  }

  /** Spår av forna sjöar (jordartskartan). */
  showSoils(features = []) {
    this.soilLayer.clearLayers();
    if (features.length) this.soilLayer.addData({ type: 'FeatureCollection', features });
  }

  /** Gamla stränder (strandvallar, högsta kustlinjen, klapper). */
  showShores(features = []) {
    this.shoreLayer.clearLayers();
    if (features.length) this.shoreLayer.addData({ type: 'FeatureCollection', features });
  }

  /* ── Jämför: tidens vatten till vänster om reglaget, dagens karta till höger ── */

  setCompare(on, x = null) {
    this.compareOn = on;
    if (x != null) this.compareX = x;
    this.updateClip();
  }

  setCompareX(x) {
    this.compareX = x;
    this.updateClip();
  }

  updateClip() {
    const pane = this.map.getPane && this.map.getPane('past');
    if (!pane) return;
    if (!this.compareOn) { pane.style.clip = ''; return; }
    const nw = this.map.containerPointToLayerPoint([0, 0]);
    const se = this.map.containerPointToLayerPoint(this.map.getSize());
    const x = this.map.containerPointToLayerPoint([this.compareX, 0]).x;
    pane.style.clip = `rect(${nw.y}px, ${x}px, ${se.y}px, ${nw.x}px)`;
  }

  /** Kartvyns ruta [väst, syd, öst, nord] och zoomnivå. */
  view() {
    const b = this.map.getBounds ? this.map.getBounds() : null;
    return {
      zoom: this.map.getZoom(),
      box: b ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] : null,
    };
  }

  /** Anropa fn när kartan flyttats eller zoomats klart. */
  onViewChange(fn) {
    this.map.on('moveend', () => fn());
  }

  /** Din riktiga position (GPS): blå prick, skild från vald plats. Med riktning: en ljuskägla. */
  setYou(point, accuracy = null) {
    const L = this.L;
    if (!this.youDot) {
      this.youHalo = L.circle([point.lat, point.lon], { radius: 10, color: '#1f6fd1', weight: 1, fillColor: '#1f6fd1', fillOpacity: 0.12, interactive: false }).addTo(this.map);
      this.youDot = L.marker([point.lat, point.lon], {
        icon: L.divIcon({
          className: 'you-marker',
          html: `<span class="you-cone" hidden><svg viewBox="0 0 80 80" aria-hidden="true"><defs><radialGradient id="you-g" cx="40" cy="40" r="40" gradientUnits="userSpaceOnUse"><stop offset="0.15" stop-color="#1f6fd1" stop-opacity="0.55"/><stop offset="1" stop-color="#1f6fd1" stop-opacity="0"/></radialGradient></defs><path d="M40 40 L18 4 A40 40 0 0 1 62 4 Z" fill="url(#you-g)"/></svg></span><span class="you-dot"></span>`,
          iconSize: [80, 80],
          iconAnchor: [40, 40],
        }),
        keyboard: false,
        zIndexOffset: 900,
        interactive: true,
      }).bindTooltip('Du', { direction: 'top', offset: [0, -8] }).addTo(this.map);
      if (this.youHeading != null) this.setHeading(this.youHeading);
    }
    this.youDot.setLatLng([point.lat, point.lon]);
    this.youHalo.setLatLng([point.lat, point.lon]);
    this.youHalo.setRadius(Math.max(5, accuracy || 10));
  }

  /** Åt vilket håll du är vänd (grader, 0 = norr), eller null. */
  setHeading(deg) {
    this.youHeading = deg;
    const el = this.youDot && this.youDot.getElement && this.youDot.getElement();
    if (!el) return;
    const cone = el.querySelector('.you-cone');
    if (!cone) return;
    cone.hidden = deg == null;
    if (deg != null) cone.style.transform = `rotate(${deg}deg)`;
  }

  /** Markera en sökt lämning: tydlig symbol + streckad linje från vald plats. */
  showTarget(from, place, { fit = false } = {}) {
    const L = this.L;
    this.clearTarget();
    if (!place) return;
    this.targetLayer = L.layerGroup().addTo(this.map);
    L.polyline([[from.lat, from.lon], [place.lat, place.lon]], {
      color: '#1f1c18', weight: 2, dashArray: '6 6', interactive: false,
    }).addTo(this.targetLayer);
    L.marker([place.lat, place.lon], {
      icon: L.divIcon({ className: 'map-place map-target', html: glyphSvg(place.type, 26), iconSize: [40, 40], iconAnchor: [20, 20] }),
      title: place.name,
      keyboard: false,
      zIndexOffset: 1000,
    })
      .bindTooltip(place.name, { direction: 'top', offset: [0, -18], permanent: true })
      .addTo(this.targetLayer);
    if (fit) this.fitTarget(from, place);
  }

  fitTarget(from, place) {
    this.map.fitBounds(this.L.latLngBounds([[from.lat, from.lon], [place.lat, place.lon]]), { padding: [48, 48], maxZoom: 16 });
  }

  clearTarget() {
    if (this.targetLayer) this.targetLayer.remove();
    this.targetLayer = null;
  }

  /** Pollenprover (borrkärnor) som små ringar — "uppmätt" belägg. */
  showPollen(sites = []) {
    const L = this.L;
    if (this.pollenLayer) this.pollenLayer.remove();
    this.pollenLayer = L.layerGroup().addTo(this.map);
    for (const s of sites) {
      L.circleMarker([s.lat, s.lon], {
        radius: 7, color: '#1f1c18', weight: 2, fillColor: '#c8a05a', fillOpacity: 1, interactive: true,
      })
        .bindTooltip(`Pollenprov: ${s.name}`, { direction: 'top' })
        .addTo(this.pollenLayer);
    }
  }

  /** Linjebredd i px som motsvarar 2 × bandM i verkligheten vid aktuell zoom. */
  zoneWeight() {
    if (!this.bandM) return 0;
    const lat = this.map.getCenter().lat;
    const mPerPx = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, this.map.getZoom() + 8);
    return Math.max(2, Math.min(60, (2 * this.bandM) / mPerPx));
  }

  /** Rita polygonerna för vald period (ersätter tidigare) + osäker strandzon. */
  showFeatures(features, bandM = 0) {
    this.bandM = bandM;
    this.dataLayer.clearLayers();
    this.zoneLayer.clearLayers();
    if (features && features.length) {
      const fc = { type: 'FeatureCollection', features };
      this.dataLayer.addData(fc);
      if (bandM) this.zoneLayer.addData(fc);
    }
  }

  /** Anropa när kartans storlek ändrats (t.ex. efter layoutbyte). */
  refreshSize() {
    this.map.invalidateSize();
  }
}
