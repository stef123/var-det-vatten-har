/**
 * ui.js — Binder ihop appen: lägen (kamera/karta), plats, borrkärnan (tiden),
 * svaret, skog och träd.
 *
 * Bärande princip: osäkerhet är en del av svaret. Allt som visas om forntiden
 * får en säkerhetsnivå (certainty.js), i ord och mönster, aldrig bara färg.
 * Inga återvändsgränder: nekad GPS ⇒ tryck på kartan; nekad kamera ⇒ kartan.
 */

import { getPosition, watchPosition } from './geo.js';
import { wgs84ToSweref99TM, isProbablyInSweden } from './proj.js';
import { queryForYear } from './sguClient.js';
import { GPS_ACCURACY_CAP_M } from './uncertainty.js';
import { formatYear, formatYearBP, TIME_UNCERTAINTY_YEARS, calendarYearText } from './time.js';
import { ERAS, periodName, eraForBP } from './eras.js';
import { HistoryMap } from './map.js';
import { CameraView } from './camera.js';
import { Core, CORE_SAMPLES, MAX_BP } from './core.js';
import { LEVELS, shoreLevel, chipHtml, legendHtml } from './certainty.js';
import { loadVegetation, vegetationFor, vegLevel } from './vegetation.js';
import { bearingDeg, compassWord } from './geom.js';
import { fetchNearby, TYPES, glyphSvg } from './heritage.js';
import { findShoreCrossing, compareWithType } from './shoredating.js';
import { loadPollen, nearestSites, siteKind } from './pollen.js';
import { Diorama } from './diorama.js';
import { fetchImages, mayHaveRockArtImages, documentationHistory, METHODS } from './shfa.js';
import { forestModel, speciesText } from './forest.js';
import { raaUuid, fetchDetail, visibilityOf, periodsMentioned, cleanDescription, informative } from './raaDetail.js';
import { fetchRunesNear, runeLevel, runeBp, runeSpanText, whereNow } from './runes.js';
import { NEAREST, findNearest } from './nearest.js';
import { buildShareLink, readShareLink } from './share.js';
import { snapshotMap } from './snapshot.js';
import { fetchFieldNotes, fetchArchiveImages } from './fieldnotes.js';
import { openViewer } from './viewer.js';
import { loadIndex as load3dIndex, forSignum, forRef, attribution as credit3d } from './models3d.js';
import { openModel, GLB_MAX_MB } from './model-viewer.js';
import { startCompass, noteCourse, onHeading, getHeading } from './compass.js';
import { heightAt, elevText } from './elevation.js';
import { Sonar } from './sonar.js';
import { fetchLakeSoils, soilAt, SOIL_INFO, fetchShoreTraces, SHORE_INFO } from './soils.js';

const DEBOUNCE_MS = 150;
const STEP_YEARS = 500;
const PLAY_FRAME_MS = 1300;
const CORE_CONCURRENCY = 2;

const state = {
  point: null,
  source: null, // 'gps' | 'map' | 'lamning'
  placeLabel: null, // namnet på lämningen när platsen är flyttad dit
  home: null, // {point, source, accuracy}: platsen före "Gör till vald plats"
  focus: null, // {id, name, bp, place}: tiden kommer från en lämning
  gps: null, // {point, accuracy, t}: senast kända riktiga position
  follow: false, // platsen följer GPS:en
  showSoils: true, // forna sjöar ur jordartskartan på kartan
  showShores: true, // gamla stränder (strandvallar m.m.) på kartan
  accuracy: null,
  inSweden: false,
  sweref: null,
  yearsBP: 0,
  result: null,
  mode: 'map',
  camera: null,
  cameraOk: false,
  playing: false,
  veg: null,
  vegRes: null,
  showForest: true,
  pollen: [],
  placeSeq: 0,
  places: null, // {status, places, radiusM}
  runes: null, // {key, status, byUuid, extra} — runinskrifter runt platsen
  placeFilter: 'allt', // filtret är borttaget ur gränssnittet: alla lämningar, närmast först
  placeLimit: 8,
};

let els = {};
let map = null;
let diorama = null;
let core = null;
let debounceTimer = null;
let querySeq = 0;

// ── Init ───────────────────────────────────────────────────────────────

export function init() {
  const $ = (id) => document.getElementById(id);
  els = {
    stage: $('stage'),
    tabs: [...document.querySelectorAll('.tabbar [role="tab"]')],
    viewCamera: $('view-camera'),
    view3d: $('view-3d'),
    statusbar: $('statusbar'),
    statusSummary: $('status-summary'),
    main: document.querySelector('main'),
    diorama: $('diorama'),
    dioramaNote: $('diorama-note'),
    map: $('map'),
    mapHint: $('map-hint'),
    mapFallback: $('map-fallback'),
    camera: $('camera'),
    camVideo: $('cam-video'),
    camCanvas: $('cam-canvas'),
    camStart: $('cam-start'),
    camAway: $('cam-away'),
    camAwayText: $('cam-away-text'),
    placesTitle: $('places-title'),
    soilToggle: $('soil-toggle'),
    soilHint: $('soil-hint'),
    soilAt: $('soil-at'),
    camStartBtn: $('cam-start-btn'),
    camCaption: $('cam-caption'),
    camVeg: $('cam-veg'),
    camForest: $('cam-forest'),
    locateBtn: $('locate-btn'),
    placeLine: $('place-line'),
    ctxbar: $('ctxbar'),
    answer: $('answer'),
    yearLabel: $('year-label'),
    yearSub: $('year-sub'),
    railPlay: $('rail-play'),
    stepBack: $('step-back'),
    stepFwd: $('step-fwd'),
    playBtn: $('play-btn'),
    eraChips: $('era-chips'),
    legendChips: $('legend-chips'),
    legendFull: $('legend-full'),
    coreNote: $('core-note'),
    vegBody: $('veg-body'),
    placesBody: $('places-body'),
    nearestType: $('nearest-type'),
    nearestOut: $('nearest-out'),
    placesFilter: $('places-filter'),
  };

  core = new Core(document.querySelector('.core-wrap'), {
    // Under drag: bara etiketter och markör. När man släpper: hämta svaret.
    onInput: (bp) => {
      stopPlay();
      setYear(bp, { query: false });
    },
    onChange: (bp) => {
      stopPlay();
      setYear(bp);
    },
  });

  els.legendChips.innerHTML = ['troligt', 'osakert', 'okant', 'matt'].map((k) => chipHtml(k)).join('');
  els.legendFull.innerHTML = legendHtml();

  buildEras();
  initMap();

  els.tabs.forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab, { fromGesture: true })));
  els.tabs.forEach((t, i) => t.addEventListener('keydown', (e) => {
    // Pilarna flyttar mellan flikarna (vanligt flikmönster).
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const n = els.tabs.length;
    const next = els.tabs[(i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n];
    next.focus();
    setTab(next.dataset.tab, { fromGesture: true });
  }));
  els.viewCamera.addEventListener('click', () => setMode('camera', { fromGesture: true }));
  els.view3d.addEventListener('click', () => setMode('3d'));
  const srcDlg = document.getElementById('sources-dialog');
  document.getElementById('sources-open').addEventListener('click', () => {
    if (srcDlg.showModal) srcDlg.showModal();
    else srcDlg.setAttribute('open', '');
  });
  srcDlg.addEventListener('click', (e) => {
    // Stäng med knappen, eller genom att trycka utanför rutan.
    if (e.target === srcDlg || e.target.closest('[data-close]')) srcDlg.close();
  });
  els.camStartBtn.addEventListener('click', () => startCamera());
  els.locateBtn.addEventListener('click', () => locate({ auto: false }));
  els.camVeg.addEventListener('click', () =>
    document.querySelector('.veg').scrollIntoView({ behavior: 'smooth', block: 'start' })
  );
  els.camForest.addEventListener('click', () => {
    state.showForest = !state.showForest;
    els.camForest.setAttribute('aria-pressed', String(state.showForest));
    if (state.camera) state.camera.showForest = state.showForest;
  });

  els.stepBack.addEventListener('click', () => {
    stopPlay();
    setYear(Math.min(MAX_BP, state.yearsBP + STEP_YEARS));
  });
  els.stepFwd.addEventListener('click', () => {
    stopPlay();
    setYear(Math.max(0, state.yearsBP - STEP_YEARS));
  });
  els.playBtn.addEventListener('click', () => (state.playing ? stopPlay() : play()));
  els.railPlay.addEventListener('click', () => (state.playing ? stopPlay() : play()));

  els.placesFilter.addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    state.placeFilter = b.dataset.filter;
    state.placeLimit = 8;
    renderPlaces();
  });
  els.placesBody.addEventListener('click', onPlacesClick);
  els.nearestOut.addEventListener('click', onPlacesClick);
  els.ctxbar.addEventListener('click', onCtxClick);
  document.getElementById('map-card').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mc]');
    if (!b) return;
    if (b.dataset.mc === 'close') { hideMapCard(); if (map) map.clearTarget(); }
    else if (b.dataset.mc === 'shore') shoreModelCheck(b);
    else if (mapCardId) goToRemain(mapCardId);
  });
  document.getElementById('shore-toggle').addEventListener('change', (e) => {
    state.showShores = e.currentTarget.checked;
    refreshSoils();
  });
  els.soilToggle.addEventListener('change', () => {
    state.showSoils = els.soilToggle.checked;
    refreshSoils();
  });
  document.getElementById('compare-toggle').addEventListener('change', (e) => setCompare(e.currentTarget.checked));
  document.getElementById('snapshot-btn').addEventListener('click', (e) => saveMapImage(e.currentTarget));
  const layersBtn = document.getElementById('layers-btn');
  const layersPanel = document.getElementById('layers-panel');
  layersBtn.addEventListener('click', () => {
    const open = layersPanel.hidden;
    layersPanel.hidden = !open;
    layersBtn.setAttribute('aria-expanded', String(open));
  });
  els.camAway.addEventListener('click', (e) => {
    const b = e.target.closest('[data-away]');
    if (!b) return;
    if (b.dataset.away === 'here') useMyPlace();
    else setMode('3d');
  });
  renderCtx();
  for (const k of NEAREST) els.nearestType.add(new Option(k.label, k.key));
  els.nearestType.addEventListener('change', () => runNearest());

  loadPollen().then((p) => {
    state.pollen = p;
    renderVeg();
    if (map) map.showPollen(p);
  });
  loadVegetation().then((v) => {
    state.veg = v;
    renderVeg();
  });

  setYear(0, { query: false });
  renderVeg();
  setupInstall();
  const shared = readShareLink(location.hash);
  if (shared) applyShareLink(shared);
  else locate({ auto: true });
  // En länk som öppnas medan appen redan är igång.
  window.addEventListener('hashchange', () => {
    const sh = readShareLink(location.hash);
    if (sh) applyShareLink(sh);
  });
}

function initMap() {
  if (!HistoryMap.available()) {
    els.mapFallback.hidden = false;
    els.mapHint.hidden = true;
    return;
  }
  try {
    map = new HistoryMap(els.map, { onPick: (p) => { hideMapCard(); setPoint(p, 'map', null); } });
    map.onPlaceClick = (p) => onMapPlaceClick(p);
    map.onShoreClick = (f, ll) => onMapShoreClick(f, ll);
    map.onViewChange(() => refreshSoilsSoon());
    refreshSoilsSoon();
  } catch (err) {
    console.error('[karta]', err);
    map = null;
    els.mapFallback.hidden = false;
    els.mapHint.hidden = true;
  }
}

function buildEras() {
  els.eraChips.innerHTML = ERAS.map(
    (e) => `<button type="button" class="era" data-bp="${e.bp}" aria-pressed="false">${e.label}</button>`
  ).join('');
  els.eraChips.addEventListener('click', (e) => {
    const b = e.target.closest('.era');
    if (!b) return;
    stopPlay();
    setYear(Number(b.dataset.bp));
  });
}

// ── Lägen: kamera / karta ──────────────────────────────────────────────

/**
 * Flikarna: Utsikt (kamera/3D), Karta, Lämningar, Om platsen.
 * Utsikt och Karta delar scenen; de andra två är läsvyer.
 */
function setTab(tab, { fromGesture = false } = {}) {
  if (tab !== 'karta') hideMapCard();
  state.tab = tab;
  document.body.dataset.tab = tab;
  els.tabs.forEach((t) => {
    const on = t.dataset.tab === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
  });
  if (els.main) els.main.scrollTop = 0;
  if (tab === 'lamningar') { loadRunes(); ensure3d(); }
  if (tab === 'utsikt') setMode(state.view || 'camera', { fromGesture });
  else if (tab === 'karta') setMode('map');
  else stopCamera();
}

function setMode(mode, { fromGesture = false } = {}) {
  state.mode = mode;
  if (mode === 'camera' || mode === '3d') state.view = mode;
  els.stage.dataset.mode = mode;
  els.viewCamera.setAttribute('aria-pressed', String(mode === 'camera'));
  els.view3d.setAttribute('aria-pressed', String(mode === '3d'));
  els.camera.hidden = mode !== 'camera';
  els.diorama.hidden = mode !== '3d';
  if (mode === '3d') {
    stopCamera();
    if (!diorama) diorama = new Diorama(els.diorama, { onStatus: (t) => { els.dioramaNote.textContent = t; } });
    diorama.setForest(currentForest()); // skog och åkrar direkt, inte först vid nästa ändring
    diorama.show(state.point, state.result);
    return;
  }
  if (mode === 'camera') {
    if (updateCamAway()) return;
    // Har kameran fungerat förut kan den startas direkt på klicket.
    if (state.cameraOk && fromGesture) startCamera();
    else if (!state.camera) els.camStart.hidden = false;
  } else {
    stopCamera();
    if (map) setTimeout(() => map.refreshSize(), 0);
  }
}

async function startCamera() {
  if (state.camera) return;
  const cam = new CameraView({ video: els.camVideo, canvas: els.camCanvas, caption: els.camCaption });
  try {
    els.camStart.hidden = true;
    await cam.start();
    state.camera = cam;
    state.cameraOk = true;
    cam.setResult(state.result, guideFor(state.result));
    cam.setPlaces(state.places ? state.places.places : []);
    cam.showForest = state.showForest;
    cam.setForest(currentForest(), state.point);
  } catch (err) {
    cam.stop();
    state.camera = null;
    els.camStart.hidden = false;
    els.camStart.querySelector('p').textContent =
      'Kameran kunde inte starta. Tillåt kameran i webbläsarens inställningar, eller använd kartan.';
  }
}

function stopCamera() {
  if (state.camera) state.camera.stop();
  state.camera = null;
}

// ── Plats ──────────────────────────────────────────────────────────────

async function locate({ auto }) {
  els.locateBtn.disabled = true;
  els.locateBtn.querySelector('span').textContent = 'Söker …';
  try {
    const pos = await getPosition();
    noteGps(pos);
    setPoint({ lat: pos.latitude, lon: pos.longitude }, 'gps', pos.accuracy);
    // Kartan är startfliken; kameran (Utsikt) väljer man själv.
  } catch (err) {
    if (state.point) {
      if (!auto) flashPlace(err.message);
    } else {
      els.placeLine.textContent = map
        ? 'Vi hittade inte din position. Tryck på kartan för att välja en plats.'
        : err.message;
    }
  } finally {
    els.locateBtn.disabled = false;
    els.locateBtn.querySelector('span').textContent = 'Min plats';
  }
}

function setPoint(point, source, accuracy, { label = null, keepHome = false } = {}) {
  stopPlay();
  if (!keepHome) state.home = null;
  hideMapCard();
  if (source !== 'gps' && state.follow) stopFollow();
  state.placeLabel = source === 'lamning' || source === 'shared' ? label : null;
  state.placeRemainId = null;
  state.focus = null;
  state.placeSeq++;
  state.point = point;
  state.source = source;
  state.accuracy = source === 'gps' ? accuracy : null;
  state.inSweden = isProbablyInSweden(point.lat, point.lon);
  state.sweref = state.inSweden ? safeSweref(point) : null;
  state.result = null;
  if (map) map.setPoint(point, { accuracy: state.accuracy, fly: source !== 'map' });
  els.mapHint.hidden = true;
  renderPlace();
  renderCtx();
  updateCamAway();
  renderSoilAt();
  if (els.placesTitle) els.placesTitle.textContent = source === 'gps' ? 'Fornlämningar nära dig' : 'Fornlämningar nära vald plats';

  if (!state.inSweden) {
    core.reset('idle');
    if (map) map.showFeatures([]);
    els.answer.innerHTML = `<div class="answer-main"><div class="sample" data-status="no_data"></div>
      <div><div class="answer-word">Utanför</div><div class="answer-meta">${chipHtml('okant')}</div></div></div>
      <p class="answer-text">Modellen täcker bara Sverige. Välj en plats i Sverige.</p>`;
    setStatus('Utanför Sverige', 'okant', 'Modellen täcker bara Sverige.');
    renderVeg();
    return;
  }
  refreshResult();
  fillCore();
  renderVeg();
  loadPlaces(1000);
  runNearest();
}

function renderPlace() {
  if (!state.point) return;
  if (state.source === 'gps') {
    let t = `Din plats${state.accuracy ? ` (GPS ±${Math.round(state.accuracy)} m)` : ''}`;
    if (state.accuracy > GPS_ACCURACY_CAP_M) {
      t += '. Positionen är osäker, gå gärna ut i det fria och tryck Min plats igen.';
    }
    els.placeLine.innerHTML = `<span>${t}</span>${chipHtml('matt')}`;
  } else if (state.source === 'lamning') {
    els.placeLine.textContent = `Vald plats: ${state.placeLabel || 'lämningen'}`;
  } else if (state.source === 'shared') {
    els.placeLine.textContent = `Delad plats${state.placeLabel ? `: ${state.placeLabel}` : ''} (från en länk)`;
  } else {
    els.placeLine.textContent = 'Vald plats på kartan';
  }
}

function flashPlace(text) {
  els.placeLine.textContent = text;
  setTimeout(renderPlace, 6000);
}

function safeSweref(p) {
  try {
    return wgs84ToSweref99TM(p.lat, p.lon);
  } catch {
    return null;
  }
}

// ── Borrkärnan: hämta stickprov vart tusende år ────────────────────────

async function fillCore() {
  const seq = state.placeSeq;
  const saveData = navigator.connection && navigator.connection.saveData;
  if (saveData) {
    core.reset('idle');
    els.coreNote.textContent =
      'Sparläge för data är på. Tryck Borra i tiden för att hämta hela kärnan (ca 2–4 MB).';
    return;
  }
  els.coreNote.textContent = '';
  core.reset('pending');
  const queue = [...CORE_SAMPLES];
  const worker = async () => {
    while (queue.length && seq === state.placeSeq) {
      const bp = queue.shift();
      await loadLayer(bp, seq);
    }
  };
  await Promise.all(Array.from({ length: CORE_CONCURRENCY }, worker));
}

async function loadLayer(bp, seq = state.placeSeq) {
  core.setLayer(bp, 'loading');
  let r;
  try {
    r = await fetchResult(bp);
  } catch {
    r = { status: 'error' };
  }
  if (seq === state.placeSeq) core.setLayer(bp, r);
  return r;
}

// ── Tid ────────────────────────────────────────────────────────────────

function setYear(bp, { query = true } = {}) {
  bp = Math.max(0, Math.min(MAX_BP, Math.round(bp / 100) * 100));
  state.yearsBP = bp;
  if (state.focus && state.focus.bp !== bp) clearFocus();

  const main = bp <= 1 ? 'Idag' : formatYear(bp);
  const sub = bp <= 1 ? 'modellens nutid' : `± ${TIME_UNCERTAINTY_YEARS} år · ${periodName(bp)}`;
  els.yearLabel.textContent = main;
  updateCompareLabel();
  els.yearSub.textContent = sub;
  core.setSelected(bp, bp <= 1 ? 'Idag' : main.replace('ca ', ''), bp <= 1 ? 'Idag' : `${main}, ${periodName(bp)}`);

  els.stepBack.disabled = bp >= MAX_BP;
  els.stepFwd.disabled = bp <= 0;
  const active = eraForBP(bp);
  for (const c of els.eraChips.querySelectorAll('.era')) {
    c.setAttribute('aria-pressed', String(!!active && Number(c.dataset.bp) === active.bp));
  }
  renderVeg();
  if (query) refreshResultDebounced();
}

// ── Svaret ─────────────────────────────────────────────────────────────

function refreshResultDebounced() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(refreshResult, DEBOUNCE_MS);
}

function fetchResult(bp) {
  return queryForYear(state.point, bp, state.source === 'gps' ? state.accuracy : null);
}

async function refreshResult() {
  if (!state.point || !state.inSweden) return;
  const seq = ++querySeq;
  els.answer.classList.add('is-loading');
  if (!state.result) {
    els.answer.innerHTML = '<p class="answer-empty"><span class="spinner"></span> Hämtar …</p>';
    els.statusSummary.innerHTML = '<span class="spinner"></span> Hämtar …';
  }
  let r;
  try {
    r = await fetchResult(state.yearsBP);
  } catch {
    r = { status: 'error' };
  }
  if (seq !== querySeq) return;
  showResult(r);
}

function showResult(r) {
  els.answer.classList.remove('is-loading');
  state.result = r;
  renderAnswer(r);
  if (map && r.status !== 'error') map.showFeatures(r.features || [], r.bandM || 0);
  if (state.camera) state.camera.setResult(r, guideFor(r));
  if (diorama && state.mode === '3d' && r.status !== 'error') diorama.show(state.point, r);
  // Skogen beror på både vegetationen och vatten/land — rita om etiketten nu.
  renderCamVeg(state.vegRes);
}

/** Skogsmodellen (statistisk skog) till kameran och 3D-vyn. */
function currentForest() {
  const where = state.result ? state.result.status : null;
  return forestModel(state.vegRes, where === 'error' ? null : where);
}

function pushForest() {
  const m = currentForest();
  if (state.camera) state.camera.setForest(m, state.point);
  if (diorama) diorama.setForest(m);
}

function guideFor(r) {
  if (!r || !r.nearest || r.distanceM == null || !state.point) return null;
  const target = r.status === 'water' ? 'land' : r.status === 'ice' ? 'iskant' : 'strand';
  return {
    bearing: bearingDeg(state.point.lon, state.point.lat, r.nearest.lon, r.nearest.lat),
    distanceM: r.distanceM,
    bandM: r.bandM || 50,
    target,
  };
}

const WORDS = {
  water: { hav: 'Hav', issjö: 'Issjö', sjö: 'Sjö' },
  ice: 'Is',
  land: 'Land',
  uncertain: 'Strandkant',
  no_data: 'Vet inte',
  error: 'Fel',
};

function answerText(r) {
  switch (r.status) {
    case 'water':
      if (r.kind === 'issjö') return 'Här låg en jättestor sjö som dämdes upp av inlandsisen.';
      if (r.kind === 'sjö') return 'Här låg en sjö.';
      return 'Här var det hav. Du hade behövt en båt.';
    case 'ice':
      return 'Här låg inlandsisen. Allt var täckt av is.';
    case 'land':
      return 'Här var det torrt land.';
    case 'uncertain':
      return 'Ungefär här gick strandkanten. Om du stod i vattnet eller på land kan modellen inte avgöra.';
    case 'no_data':
      return 'Modellen har inga uppgifter för den här platsen.';
    default:
      return 'Vi kunde inte hämta uppgifterna just nu.';
  }
}

function renderAnswer(r) {
  const st = r.status;
  const word = st === 'water' ? WORDS.water[r.kind] || 'Vatten' : WORDS[st] || 'Vet inte';
  const bp = r.bucket != null ? (r.bucket <= 1 ? 0 : r.bucket) : state.yearsBP;
  const when = bp <= 1 ? 'idag (enligt modellen)' : `${formatYear(bp)} ± ${TIME_UNCERTAINTY_YEARS} år`;
  const level = st === 'error' ? 'okant' : shoreLevel(st, r.kind);

  let html = `
    <div class="answer-main">
      <div class="sample" data-status="${st}" aria-hidden="true"></div>
      <div>
        <div class="answer-word">${word}</div>
        <div class="answer-meta">${chipHtml(level)}<span>${when}</span></div>
      </div>
    </div>
    <p class="answer-text">${answerText(r)}</p>${
      st === 'water' && r.kind === 'sjö'
        ? `<p class="answer-text fine">Sjöarna i modellen är ungefärliga: de är räknade som vattenfyllda sänkor i terrängen. Sjön kan ha varit mindre, eller en myr.</p>`
        : ''
    }`;

  if (st === 'error') {
    html += `<button type="button" class="btn" id="retry">Försök igen</button>`;
  } else {
    html += howDoWeKnow(r, bp, level, distanceLine(r));
  }
  els.answer.innerHTML = html;
  setStatus(word, level, st === 'error' ? 'Försök igen under Om platsen.' : statusLine(r));
  const retry = document.getElementById('retry');
  if (retry) retry.addEventListener('click', refreshResult);
}

/** Kortaste möjliga avståndsrad för statusraden: "strand ca 1,1 km åt öster". */
function statusLine(r) {
  const d = r.distanceM;
  if (d == null || !r.nearest || !state.point) return r.status === 'land' ? 'långt till vatten' : '';
  const dir = compassWord(bearingDeg(state.point.lon, state.point.lat, r.nearest.lon, r.nearest.lat));
  const what = r.status === 'water' ? 'land' : r.status === 'ice' ? 'iskant' : 'strand';
  return `${what} ${fmtDist(d)} åt ${dir}`;
}

/** Kort svar i statusraden (syns på alla flikar). */
function setStatus(word, level, line) {
  if (!els.statusSummary) return;
  els.statusSummary.innerHTML = `<span class="st-word">${esc(word)}</span>${chipHtml(level)}${
    line ? `<span class="st-line">${line}</span>` : ''
  }`;
}

function distanceLine(r) {
  const d = r.distanceM;
  const dir =
    r.nearest && state.point
      ? ` åt ${compassWord(bearingDeg(state.point.lon, state.point.lat, r.nearest.lon, r.nearest.lat))}`
      : '';
  const pm = r.bandM ? ` <span class="pm">(±\u00a0${r.bandM}\u00a0m)</span>` : '';
  switch (r.status) {
    case 'water':
      return d != null ? `Närmaste land: ${fmtDist(d)}${dir}${pm}` : null;
    case 'ice':
      return d != null ? `Iskanten: ${fmtDist(d)}${dir}${pm}` : null;
    case 'land':
      return d != null
        ? `Närmaste strand: ${fmtDist(d)}${dir}${pm}`
        : `Mer än ${fmtDist(r.searchRadiusM || 3000)} till närmaste vatten.`;
    case 'uncertain':
      return `Strandkanten låg inom ±\u00a0${r.bandM}\u00a0m härifrån.`;
    default:
      return null;
  }
}

function howDoWeKnow(r, bp, level, dist) {
  let p = dist ? `<p class="answer-dist">${dist}</p>` : '';
  p += `<p><strong>${LEVELS[level].label}:</strong> ${LEVELS[level].desc}</p>`;
  p += `<p>Svaret kommer från SGU:s strandförskjutningsmodell. Den bygger på hundratals daterade
    strandlinjer, en modell för landhöjningen och en höjdmodell med 50 m rutor. Därför räknar vi med
    en osäker strandzon på ± ${r.bandM || 50} m${state.source === 'gps' ? ' (modellen plus din GPS)' : ''}.</p>`;
  if (bp > 1) {
    p += `<p>Årtalet kan avvika upp till ca ${TIME_UNCERTAINTY_YEARS} år, eftersom dateringarna bakom modellen
      är osäkra. Vetenskapligt: ${formatYearBP(bp)}.</p>`;
  }
  if (r.kind === 'sjö') p += `<p>Mindre sjöar är extra ungefärliga i modellen.</p>`;
  if (r.note) p += `<p>${r.note}</p>`;
  if (state.sweref) {
    p += `<p class="tech">SWEREF 99 TM ${Math.round(state.sweref.x)}, ${Math.round(state.sweref.y)} ·
      ${state.point.lat.toFixed(5)}, ${state.point.lon.toFixed(5)}</p>`;
  }
  return `<details><summary>Avstånd och hur vi vet det<svg class="ico chev" aria-hidden="true"><use href="#i-down"/></svg></summary>${p}</details>`;
}

function fmtDist(m) {
  const nf = (n, d = 0) => new Intl.NumberFormat('sv-SE', { maximumFractionDigits: d }).format(n);
  if (m < 950) return `ca ${nf(Math.max(10, Math.round(m / 10) * 10))} m`;
  return `ca ${nf(m / 1000, 1)} km`;
}

// ── Borra genom tiden (uppspelning) ────────────────────────────────────

async function play() {
  if (!state.point || !state.inSweden) {
    flashPlace('Välj en plats först: tryck på kartan eller på Min plats.');
    return;
  }
  state.playing = true;
  const seq = ++querySeq;
  els.playBtn.setAttribute('aria-pressed', 'true');
  els.playBtn.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-pause"/></svg><span>Pausa</span>';
  els.railPlay.setAttribute('aria-pressed', 'true');
  els.railPlay.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-pause"/></svg>';
  els.railPlay.setAttribute('aria-label', 'Pausa');

  // Från istid (nederst i kärnan) till idag (överst).
  for (const bp of [...CORE_SAMPLES].reverse()) {
    if (!state.playing || seq !== querySeq) break;
    const t0 = performance.now();
    setYear(bp, { query: false });
    const r = await loadLayer(bp);
    if (!state.playing || seq !== querySeq) break;
    showResult(r);
    const wait = PLAY_FRAME_MS - (performance.now() - t0);
    if (wait > 0) await new Promise((res) => setTimeout(res, wait));
  }
  if (seq === querySeq) resetPlay();
}

function stopPlay() {
  if (!state.playing) return;
  querySeq++;
  resetPlay();
}

function resetPlay() {
  state.playing = false;
  els.playBtn.setAttribute('aria-pressed', 'false');
  els.playBtn.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-play"/></svg><span>Borra i tiden</span>';
  els.railPlay.setAttribute('aria-pressed', 'false');
  els.railPlay.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-play"/></svg>';
  els.railPlay.setAttribute('aria-label', 'Borra i tiden: spela upp från istid till idag');
}

// ── Skog och träd ──────────────────────────────────────────────────────

function pct(x) {
  return Math.round(Math.max(0, Math.min(1, x)) * 100);
}

function barHtml(label, latin, mean, se, neighbour, fill = 'var(--layer-land)') {
  const lo = Math.max(0, mean - 2 * se);
  const hi = Math.min(1, mean + 2 * se);
  const level = vegLevel(mean, se, neighbour);
  return `<div class="bar-row">
    <div class="bar-label"><span>${label}${latin ? ` <i>${latin}</i>` : ''}</span>
      <span class="bar-value">ca ${pct(mean)} % <span class="pm">(${pct(lo)}–${pct(hi)}\u00a0%)</span></span></div>
    <div class="bar-track" role="img" aria-label="${label}: ungefär ${pct(mean)} procent, troligen mellan ${pct(lo)} och ${pct(hi)} procent. ${LEVELS[level].label}.">
      <div class="bar-fill" style="width:${pct(mean)}%;background:${fill}"></div>
      <div class="bar-range" style="left:${pct(lo)}%;width:${Math.max(1, pct(hi) - pct(lo))}%"></div>
    </div>
    <div>${chipHtml(level)}</div>
  </div>`;
}

function vegEmpty(text) {
  return `<div class="veg-empty">${chipHtml('okant')}<p>${text}</p></div>`;
}

/** Skog = vintergröna (ET) + lövfällande träd (ST); felen läggs ihop kvadratiskt. */
function forestOf(lct) {
  const xs = ['ET', 'ST'].filter((k) => lct[k]);
  if (!xs.length) return null;
  return [
    xs.reduce((a, k) => a + lct[k][0], 0),
    Math.sqrt(xs.reduce((a, k) => a + lct[k][1] ** 2, 0)),
  ];
}

/** Liten etikett i kameran. */
function renderCamVeg(res) {
  state.vegRes = res;
  pushForest();
  const b = els.camVeg;
  if (!b) return;
  if (!state.point || !state.veg) {
    b.hidden = true;
    els.camForest.hidden = true;
    return;
  }
  b.hidden = false;
  const m = currentForest();
  els.camForest.hidden = m.status !== 'ok';
  if (m.status === 'none') {
    b.innerHTML = `<span>${m.reason === 'ice' ? 'Is, ingen skog' : 'Vatten, ingen skog här'}</span>`;
    return;
  }
  if (m.status !== 'ok') {
    b.innerHTML = `<span>Skog</span>${chipHtml('okant')}`;
    return;
  }
  b.innerHTML = `<span>Skog ca ${pct(m.forest)} %</span><span class="cam-veg-sp">${esc(speciesText(m, 2))}</span>${chipHtml(m.level)}`;
}

function renderVeg() {
  renderVegCore();
  if (els.vegBody && state.point && state.pollen.length) {
    els.vegBody.insertAdjacentHTML('beforeend', pollenHtml());
  }
}

/** Belägg: de närmaste pollenproverna (borrkärnorna). */
function pollenHtml() {
  let list = nearestSites(state.pollen, state.point, state.yearsBP);
  let far = false;
  if (!list.length) {
    list = nearestSites(state.pollen, state.point, state.yearsBP, { maxKm: 300, limit: 3 });
    far = true;
  }
  if (!list.length) {
    return `<h3 class="veg-sub">Pollenprover nära dig</h3>
      <div class="veg-empty">${chipHtml('okant')}<p>Inga publicerade pollenprover inom 300 km i Neotoma-databasen.</p></div>`;
  }
  const when = state.yearsBP <= 1 ? 'idag' : formatYear(state.yearsBP);
  const items = list.map((s) => {
    const span = s.ageold == null ? 'ålder ej angiven'
      : `${formatYear(Math.round(s.ageold / 100) * 100)}–${s.ageyoung <= 100 ? 'nutid' : formatYear(Math.round(s.ageyoung / 100) * 100).replace('ca ', '')}`;
    const cov = s.covers == null ? '' : s.covers
      ? ` · <strong>täcker ${when}</strong>` : ` · täcker inte ${when}`;
    const link = s.doi ? `<a href="https://doi.org/${s.doi}" target="_blank" rel="noopener">Data</a>` : '';
    return `<li class="pollen-site">
      <div class="place-name">${esc(s.name)}</div>
      <div class="place-meta">${siteKind(s.description, s.name)} · ${Math.round(s.distanceKm)} km bort${cov}</div>
      <div class="place-date">${chipHtml('matt')} <span>borrkärna, ${span}</span> ${link}</div>
    </li>`;
  }).join('');
  const farNote = far
    ? `<div class="veg-empty">${chipHtml('osakert')}<p>Inga prover inom 120 km. De närmaste ligger långt bort och säger mer om landskapet i stort än om just den här platsen.</p></div>`
    : '';
  return `<h3 class="veg-sub">${far ? 'Närmaste pollenprover' : 'Pollenprover nära dig'}</h3>${farNote}
    <p class="veg-note" style="margin-top:4px">Det här är beläggen: platser där forskare har borrat i sjöar och mossar
    och räknat pollen. Skogsuppskattningen ovan bygger på sådana prover.</p>
    <ol class="place-list">${items}</ol>
    <p class="veg-note">Källa: Neotoma Paleoecology Database / European Pollen Database (CC BY 4.0).</p>`;
}

function renderVegCore() {
  if (!els.vegBody) return;
  const v = state.veg;
  if (!v) {
    els.vegBody.innerHTML = '<p class="answer-empty"><span class="spinner"></span> Laddar …</p>';
    return;
  }
  if (!v.available) {
    renderCamVeg(null);
    els.vegBody.innerHTML = vegEmpty(
      'Skogsdatan är inte inlagd i appen ännu. Tills den finns visar vi inga siffror alls, hellre det än påhittade.'
    );
    return;
  }
  if (!state.point) {
    els.vegBody.innerHTML = '<p class="answer-empty">Välj en plats först.</p>';
    return;
  }
  const res = vegetationFor(v, state.point, state.yearsBP);
  renderCamVeg(res);
  if (res.status === 'no_window') {
    els.vegBody.innerHTML = vegEmpty(
      res.tooOld
        ? 'Pollendatan räcker ca 11 700 år bakåt (till ca 9 750 f.Kr.). För den här tiden vet vi inte hur skogen såg ut.'
        : 'Inget tidsfönster i pollendatan täcker just den här tiden.'
    );
    return;
  }
  if (res.status === 'no_cell') {
    els.vegBody.innerHTML = vegEmpty(
      'Det finns inga pollenprover nära den här platsen för den här tiden, så vi vet inte hur skogen såg ut här.'
    );
    return;
  }

  const forest = forestOf(res.lct);
  const open = res.lct.OL || null;
  let html = '';
  if (res.neighbour) {
    html += `<p class="veg-warn">${chipHtml('osakert')} Här finns inga egna pollenprover. Siffrorna kommer från
      närmaste område med data, ca ${Math.round(res.distanceKm / 10) * 10} km bort.</p>`;
  }
  html += '<div class="bars">';
  if (forest) html += barHtml('Skog', '', forest[0], forest[1], res.neighbour);
  if (open) html += barHtml('Öppen mark', '', open[0], open[1], res.neighbour, 'var(--ochre)');
  html += '</div>';
  if (res.trees.length) {
    html += '<h3 class="veg-sub">Vanligaste träden</h3><div class="bars">';
    for (const t of res.trees) html += barHtml(t.sv, t.latin, t.mean, t.se, res.neighbour);
    html += '</div>';
  }
  if (res.crops.length) {
    html += '<h3 class="veg-sub">Spår av odling</h3><div class="bars">';
    for (const t of res.crops) html += barHtml(t.sv, t.latin, t.mean, t.se, res.neighbour, 'var(--ochre)');
    html += '</div>';
  }
  const w = res.window;
  const span = w.from <= 1700
    ? `${formatYear(w.from)}–${w.to <= 1 ? 'ca 1950' : formatYear(w.to).replace('ca ', '')}`
    : `${formatYear(w.from)}–${formatYear(w.to).replace('ca ', '')}`;
  const local =
    state.result && (state.result.status === 'water' || state.result.status === 'ice')
      ? ' Just här var det vatten eller is; siffrorna gäller landet runt omkring.'
      : '';
  html += `<p class="veg-note">Pollenbaserad uppskattning för ett område på ca 100 × 100 km, inte just den här
    platsen, för perioden ${span}${span.endsWith('.') ? '' : '.'} Det randiga fältet är spannet (± 2 standardfel).${local}
    Källa: LandClim II / REVEALS (Fyfe m.fl. 2021).</p>`;
  els.vegBody.innerHTML = html;
}

// ── Fornlämningar i närheten ───────────────────────────────────────────

const SEVARDA = ['runsten', 'hallristning', 'dos', 'ganggrift', 'hallkista', 'skeppssattning', 'gravhog', 'rose',
  'stensattning', 'gravfalt', 'fornborg', 'boplats'];
const FILTERS = [
  { key: 'sevarda', label: 'Sevärda', types: SEVARDA },
  { key: 'runsten', label: 'Runristningar', types: ['runsten'] },
  { key: 'hallristning', label: 'Hällristningar', types: ['hallristning'] },
  { key: 'gravar', label: 'Gravar', types: ['dos', 'ganggrift', 'hallkista', 'gravhog', 'rose', 'stensattning', 'gravfalt', 'skeppssattning'] },
  { key: 'boplats', label: 'Boplatser', types: ['boplats'] },
  { key: 'borgar', label: 'Fornborgar', types: ['fornborg'] },
  { key: 'allt', label: 'Allt', types: null },
];

async function loadPlaces(radiusM) {
  const seq = state.placeSeq;
  const point = state.point;
  state.places = null;
  state.runes = null;
  els.placesBody.innerHTML = '<p class="answer-empty"><span class="spinner"></span> Letar efter fornlämningar …</p>';
  const res = await fetchNearby(point, radiusM);
  if (seq !== state.placeSeq) return;
  state.places = res;
  if (map) map.showPlaces(res.places.filter((p) => p.type !== 'ovrig').slice(0, 300));
  if (state.camera) state.camera.setPlaces(res.places);
  renderPlaces();
}

function directionWord(p) {
  return `${fmtDist(p.distanceM)} åt ${compassWord(p.bearing)}`;
}

function renderPlaces() {
  const r = state.places;
  if (!r) return;
  // Filter (visa bara de som finns).
  const counts = {};
  for (const p of r.places) counts[p.type] = (counts[p.type] || 0) + 1;
  els.placesFilter.innerHTML = '';

  if (r.status === 'error') {
    els.placesBody.innerHTML = `<div class="veg-empty">${chipHtml('okant')}<p>Kunde inte hämta fornlämningar just nu.</p>
      <button type="button" class="btn" data-act="retry">Försök igen</button></div>`;
    return;
  }
  const f = FILTERS.find((x) => x.key === state.placeFilter) || FILTERS[0];
  const list = r.places.filter((p) => !f.types || f.types.includes(p.type));
  const km = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1 }).format(r.radiusM / 1000);

  let html = '';
  if (!list.length) {
    html += `<div class="veg-empty">${chipHtml('okant')}<p>Inga registrerade lämningar av den här sorten inom ${km} km.
      Det kan ändå finnas lämningar som ingen har hittat eller registrerat än.</p></div>`;
  } else {
    html += '<ol class="place-list">';
    for (const p of list.slice(0, state.placeLimit)) html += placeHtml(p);
    html += '</ol>';
    if (list.length > state.placeLimit) {
      html += `<button type="button" class="btn" data-act="more">Visa fler (${list.length - state.placeLimit})</button>`;
    }
  }
  if (r.radiusM < 2500) {
    html += `<button type="button" class="btn btn--quiet" data-act="wider">Sök längre bort (ca 2,5 km)</button>`;
  }
  html += r.source === 'osm'
    ? `<p class="veg-note">Riksantikvarieämbetet svarade inte, så det här är ett <strong>urval</strong> från
      OpenStreetMap inom ${km} km. Positionerna är ${chipHtml('matt')} punkter; åldern är den <em>typiska</em> för lämningstypen.</p>`
    : `<p class="veg-note">Alla registrerade lämningar inom ${km} km ur Riksantikvarieämbetets Kulturmiljöregister
      (samma data som Fornsök). Positionerna är ${chipHtml('matt')} med registrets lägesosäkerhet. Åldern är den
      <em>typiska</em> för lämningstypen, inte den enskilda lämningens. Allt är inte hittat än.</p>`;
  els.placesBody.innerHTML = html + '<div id="runes-extra"></div>';
  observePlaceDetails();
  openPendingRemain();
  if (state.tab === 'lamningar') { loadRunes(); ensure3d(); }
  applyRunes();
  fillElevations();
  sonarTick(); // lämningarna har laddats – ge ljudet ett mål direkt
}

/* ── Mer om lämningen (Kulturmiljöregistret via K-samsök) ─────────────── */

let detailObserver = null;
const detailQueue = [];
let detailActive = 0;

/** Hämta detaljer bara för kort som syns på skärmen, högst två åt gången. */
function observePlaceDetails() {
  if (detailObserver) detailObserver.disconnect();
  const cards = [...els.placesBody.querySelectorAll('li.place[data-uuid]')];
  if (!cards.length) return;
  const run = () => {
    while (detailActive < 2 && detailQueue.length) {
      const li = detailQueue.shift();
      detailActive++;
      fetchDetail(li.dataset.uuid)
        .then((d) => fillCardDetail(li, d))
        .catch(() => {})
        .finally(() => {
          detailActive--;
          run();
        });
    }
  };
  if (!('IntersectionObserver' in window)) {
    detailQueue.push(...cards.slice(0, 8));
    run();
    return;
  }
  detailObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      detailObserver.unobserve(e.target);
      detailQueue.push(e.target);
    }
    run();
  }, { rootMargin: '200px' });
  cards.forEach((c) => detailObserver.observe(c));
}

const VIS_TEXT = {
  synlig: 'Synlig ovan mark',
  ej_synlig: 'Syns inte ovan mark',
  vatten: 'Under vatten',
};

function periodHtml(per) {
  const span = `${formatYear(1950 - per.from).replace('ca ', '')}–${formatYear(1950 - per.to).replace('ca ', '')}`;
  return `<div class="place-date">${chipHtml('osakert')} <span>Beskrivningen nämner <strong>${esc(per.label)}</strong>${per.questioned ? ' (med frågetecken)' : ''}, ca ${span}</span></div>`;
}

/** Fyll i det lilla på kortet: synlighet och perioder i beskrivningen. */
function fillCardDetail(li, d) {
  if (!li.isConnected) return;
  const vis = visibilityOf(d);
  const slot = li.querySelector('.place-vis');
  if (slot && vis) {
    slot.textContent = VIS_TEXT[vis];
    slot.dataset.vis = vis;
    slot.hidden = false;
  }
  const hint = li.querySelector('.place-hint');
  // Har runtextdatabasen en datering behövs inte gissningen ur beskrivningen.
  const own = findPlace(li.dataset.id);
  if (own && own.rune) return;
  const per = periodsMentioned(d.beskrivning);
  if (hint && per.length) hint.innerHTML = per.map(periodHtml).join('');
}

function detailHtml(d) {
  const rows = [];
  for (const para of cleanDescription(d.beskrivning)) rows.push(`<p class="detail-text">${esc(para)}</p>`);
  const dl = [];
  if (informative('terrang', d.terrang)) dl.push(['Terräng', d.terrang]);
  if (informative('orientering', d.orientering)) dl.push(['Hitta dit', d.orientering]);
  if (informative('aktualitet', d.aktualitet)) dl.push(['Status', d.aktualitet]);
  if (informative('skadestatus', d.skadestatus)) dl.push(['Skador', d.skadestatus]);
  if (informative('undersokning', d.undersokning)) dl.push(['Undersökt', d.undersokning]);
  const where = [d.socken && `${d.socken} socken`, d.kommun && `${d.kommun} kommun`, d.landskap].filter(Boolean).join(', ');
  if (where) dl.push(['Plats', where]);
  if (dl.length) {
    rows.push(`<dl class="detail-dl">${dl.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`);
  }
  if (d.kallor.length) {
    rows.push(`<details class="detail-src"><summary>Skriftliga källor (${d.kallor.length})</summary>${d.kallor.map((k) => `<p>${esc(k)}</p>`).join('')}</details>`);
  }
  const meta = [
    'Källa: Riksantikvarieämbetet, Kulturmiljöregistret via K-samsök',
    d.license,
    d.lastChanged && `senast ändrad ${d.lastChanged}`,
  ].filter(Boolean).join(' · ');
  rows.push(`<p class="fine">${esc(meta)}. Beskrivningarna är inte kvalitetssäkrade.</p>`);
  return rows.join('');
}

async function showDetail(id, btn) {
  const p = findPlace(id);
  const out = scopeOf(btn).querySelector(`[data-info="${cssId(id)}"]`);
  if (!p || !out) return;
  if (out.dataset.open === '1') {
    out.dataset.open = '';
    out.innerHTML = '';
    btn.setAttribute('aria-expanded', 'false');
    setActLabel(btn, 'Mer om lämningen');
    return;
  }
  out.dataset.open = '1';
  btn.setAttribute('aria-expanded', 'true');
  setActLabel(btn, 'Visa mindre');
  out.innerHTML = '<span class="spinner"></span> Hämtar uppgifterna från registret …';
  try {
    const d = await fetchDetail(raaUuid(p));
    out.innerHTML = detailHtml(d);
    const li = out.closest('li.place');
    if (li) fillCardDetail(li, d);
  } catch {
    out.innerHTML = `<div>${chipHtml('okant')}</div><p>Kunde inte hämta uppgifterna just nu. Prova Fornsök-länken.</p>`;
  }
}

/* ── Bilder från platsen (SHFA via K-samsök) ─────────────────────────── */

const photoCache = new Map();

const NO_ARCHIVE = { open: [], closed: [], noImage: [] };

/** Får lämningen bilder från hällristningsarkivet (SHFA)? */
function wantsRockArt(p) {
  return p.source === 'raa' && mayHaveRockArtImages(p);
}

/** Allt bildmaterial för en lämning: SHFA-bilder och RAÄ:s arkiv, hämtat parallellt. */
function getMedia(p) {
  const uuid = p.source === 'raa' ? raaUuid(p) : null;
  return Promise.all([
    wantsRockArt(p) ? getPhotos(p).catch(() => null) : Promise.resolve({ exact: [], near: [] }),
    uuid ? fetchFieldNotes(uuid).catch(() => null) : Promise.resolve([]),
    uuid ? fetchArchiveImages(uuid).catch(() => null) : Promise.resolve(NO_ARCHIVE),
  ]).then(([shfa, notes, imgs]) => ({ shfa, notes, imgs }));
}

function mediaCount(m) {
  const a = m.shfa ? m.shfa.exact.length + m.shfa.near.length : 0;
  const b = m.notes ? m.notes.length : 0;
  const c = m.imgs ? m.imgs.open.length + m.imgs.closed.length + m.imgs.noImage.length : 0;
  return a + b + c;
}

/** "Bilder och arkiv": ett gemensamt utfällbart avsnitt, uppdelat efter innehåll. */
async function showMedia(id, btn) {
  const p = findPlace(id);
  const out = scopeOf(btn).querySelector(`[data-media="${cssId(id)}"]`);
  if (!p || !out) return;
  if (out.dataset.open === '1') {
    out.dataset.open = '';
    out.innerHTML = '';
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  out.dataset.open = '1';
  btn.setAttribute('aria-expanded', 'true');
  out.innerHTML = '<span class="spinner"></span> Letar bilder och dokument i arkiven …';
  const m = await getMedia(p);
  if (out.dataset.open !== '1') return;
  const failed = !m.shfa || !m.notes || !m.imgs;
  if (!mediaCount(m)) {
    out.innerHTML = `<div>${chipHtml('okant')}</div><p>${failed
      ? 'Kunde inte hämta från arkiven just nu.'
      : 'Arkiven har inga öppna bilder, fältanteckningar eller ritningar för den här lämningen.'}</p>`;
    return;
  }
  let html = '';
  const archive = m.notes && m.imgs ? archiveHtml(m.notes, m.imgs) : '';
  // Dokumentation först (fältanteckningar, äldre foton), sedan hällristningsarkivets bilder.
  if (archive) html += `<section class="media-group"><h4 class="media-title">Riksantikvarieämbetets arkiv</h4>${archive}</section>`;
  if (m.shfa && m.shfa.exact.length + m.shfa.near.length) {
    html += `<section class="media-group"><h4 class="media-title">Hällristningsarkivet (SHFA)</h4>${photosHtml(p, m.shfa)}</section>`;
  }
  if (failed) html += '<p class="fine">Ett av arkiven svarade inte, så något kan saknas. Försök igen senare.</p>';
  html += '<p class="fine">Tryck på en bild för att se den i helskärm och zooma.</p>';
  out.innerHTML = html;
}

/** Bilder per lämning, hämtade en gång (samma löfte delas). */
function getPhotos(p) {
  if (!photoCache.has(p.id)) {
    const pr = fetchImages(p);
    photoCache.set(p.id, pr);
    pr.catch(() => photoCache.delete(p.id));
  }
  return photoCache.get(p.id);
}

/** Har detaljposten något mer än plats och källa att visa? */
function detailHasContent(d) {
  return cleanDescription(d.beskrivning).length > 0 || d.kallor.length > 0 ||
    ['terrang', 'orientering', 'aktualitet', 'skadestatus', 'undersokning'].some((k) => informative(k, d[k]));
}

function greyOut(btn, text) {
  if (!btn || !btn.isConnected) return;
  btn.disabled = true;
  setActLabel(btn, text);
  btn.classList.add('is-empty');
}

/**
 * När ett kort fälls ut: kolla om "Bilder" och "Mer om lämningen" har något
 * att visa, och gråa annars ut knappen. Bara då, så att listan inte frågar
 * arkiven om varje lämning.
 */
function checkCardButtons(li) {
  if (!li || li.dataset.checked) return;
  li.dataset.checked = '1';
  const p = findPlace(li.dataset.id);
  if (!p) return;
  const mb = li.querySelector('[data-act="media"]');
  if (mb) {
    getMedia(p).then((m) => {
      const n = mediaCount(m);
      if (!n && m.shfa && m.notes && m.imgs) greyOut(mb, 'Inga bilder i arkiven');
      else if (n && mb.isConnected) setActLabel(mb, `Bilder och arkiv (${n})`);
    }).catch(() => {});
  }
  const info = li.querySelector('[data-act="info"]');
  if (info && li.dataset.uuid) {
    fetchDetail(li.dataset.uuid).then((d) => {
      if (!detailHasContent(d)) greyOut(info, 'Inga fler uppgifter');
    }).catch(() => {});
  }
}

function photoBtn(ph, i, group, { dated = false } = {}) {
  const who = [ph.byline, ph.year, ph.institution].filter(Boolean).join(', ');
  const alt = `${ph.type}: ${ph.label}${who ? `, ${who}` : ''}`;
  const tag = dated && ph.year ? `${ph.year} · ${ph.type}` : ph.type;
  return `<button type="button" class="photo" data-act="photo" data-group="${group}" data-i="${i}"
      data-large="${esc(ph.large || ph.src)}" data-zoom="${esc(ph.zoom || '')}" data-cap="${esc(alt)}" data-lic="${esc(ph.license)}" data-page="${esc(ph.page || '')}">
    <img src="${esc(ph.src)}" alt="${esc(alt)}" loading="lazy" decoding="async">
    <span class="photo-type">${esc(tag)}</span>
  </button>`;
}

/** Samma häll genom åren: när, hur och varför bilderna skiljer sig. */
function historyHtml(p, hist) {
  const MAX = 24;
  const meth = hist.methods.map((m) => `${m.key === '3d' ? '3D' : m.label.toLowerCase()} (${m.n})`).join(', ');
  const span = hist.from === hist.to ? `${hist.from}` : `${hist.from}–${hist.to}`;
  const shown = hist.timeline.slice(0, MAX);
  const more = hist.timeline.length > MAX ? ` Visar de ${MAX} äldsta av ${hist.timeline.length}.` : '';
  const explain = hist.methods
    .map((m) => `<dt>${esc(m.label)} <span class="pm">· första ${m.first}</span></dt><dd>${esc(METHODS[m.key].text)}</dd>`)
    .join('');
  return `<div class="photos-head"><span><strong>Samma häll genom åren</strong> (${esc(p.id)})</span></div>
    <p class="doc-sum">Dokumenterad ${hist.count} gånger ${span}: ${esc(meth)}.</p>
    <div class="photo-strip photo-strip--time">${shown.map((ph, i) => photoBtn(ph, i, 'h', { dated: true })).join('')}</div>
    <details class="doc-why"><summary>Varför ser bilderna olika ut?</summary>
      <p>Varje metod bär sin egen tolkning. Det man målade upp, ritade av eller såg i släpljus har ändrats med tiden – och med det vad man menar att hällen visar.</p>
      <dl>${explain}</dl></details>
    ${more ? `<p class="fine">${more.trim()}</p>` : ''}`;
}

function photosHtml(p, r) {
  const MAX = 12;
  if (!r.exact.length && !r.near.length) {
    return `<div>${chipHtml('okant')}</div><p>Arkivet har inga öppna bilder från just den här platsen.</p>`;
  }
  let html = '';
  const hist = r.exact.length ? documentationHistory(r.exact) : null;
  if (hist) {
    html += historyHtml(p, hist);
  } else if (r.exact.length) {
    html += `<div class="photos-head">${chipHtml('matt')} <span>Från samma lämning (${esc(p.id)})</span></div>
      <div class="photo-strip">${r.exact.slice(0, MAX).map((ph, i) => photoBtn(ph, i, 'e')).join('')}</div>`;
  }
  if (r.near.length) {
    const n = hist ? 8 : Math.max(0, MAX - r.exact.length);
    if (n) {
      html += `<div class="photos-head">${chipHtml('osakert')} <span>I närheten, kanske en annan häll</span></div>
        <div class="photo-strip">${r.near.slice(0, n).map((ph, i) => photoBtn(ph, i, 'n')).join('')}</div>`;
    }
  }
  const shown = Math.min(MAX, r.exact.length + r.near.length);
  const more = r.exact.length + r.near.length > shown ? ` Visar ${shown} av ${r.exact.length + r.near.length}.` : '';
  html += `<p class="fine">Bilder: Svenskt hällristningsforskningsarkiv (Göteborgs universitet) via K-samsök. Tryck på en bild för fotograf och licens.${more}</p>`;
  return html;
}

function openPhoto(b) {
  // Alla bilder i samma remsa blir en serie att bläddra i.
  const strip = b.closest('.photo-strip') || b.parentElement;
  const btns = [...strip.querySelectorAll('[data-act="photo"]')];
  const items = btns.map((x) => ({
    src: x.dataset.large,
    zoom: x.dataset.zoom || null,
    cap: x.dataset.cap,
    org: x.dataset.org || 'SHFA',
    lic: x.dataset.lic,
    page: x.dataset.page || null,
  }));
  openViewer(items, Math.max(0, btns.indexOf(b)));
}

function placeHtml(p) {
  const T = TYPES[p.type] || TYPES.ovrig;
  const ref = p.ref && !p.name.includes(p.ref) ? ` <span class="place-ref">${esc(p.ref)}</span>` : '';
  const links = [];
  if (p.osmUrl) links.push(actLink(p.osmUrl, 'OpenStreetMap'));
  // Källhänvisning i stället för en knapp: appen visar redan registrets uppgifter.
  const source = p.registry && p.registry.url
    ? `<p class="place-source">Källa: Kulturmiljöregistret, ${esc(p.registry.ref || p.id)} · <a href="${esc(p.registry.url)}" target="_blank" rel="noopener">officiell post i Fornsök</a></p>`
    : '';
  const pos = p.errorM != null ? ` <span class="pm" title="Lägesosäkerhet i registret">· ±\u00a0${Math.max(1, p.errorM)}\u00a0m</span>` : '';
  const maybe = p.bedomning === 'Möjlig fornlämning'
    ? `<div class="place-date">${chipHtml('osakert')} <span>Möjlig fornlämning, behöver utredas</span></div>`
    : '';
  const go =
    T.bp != null
      ? actBtn('go', p.id, 'i-clock', 'Gå till tiden')
      : '';
  const shore = actBtn('shore', p.id, 'i-shore', 'När var det strand här?');
  const uuid = p.source === 'raa' ? raaUuid(p) : null;
  const info = uuid
    ? actBtn('info', p.id, 'i-info', 'Mer om lämningen', ' aria-expanded="false"')
    : '';
  const media = uuid || wantsRockArt(p)
    ? actBtn('media', p.id, 'i-image', 'Bilder och arkiv', ' aria-expanded="false"')
    : '';
  // Hopfälld rad: symbol, namn, avstånd, synlighet. Tryck = resten.
  return `<li class="place" data-id="${p.id}"${uuid ? ` data-uuid="${uuid}"` : ''}>
    <button type="button" class="place-head" data-act="toggle" aria-expanded="false" aria-controls="pb-${domId(p.id)}">
      <span class="place-glyph">${glyphSvg(p.type, 30)}</span>
      <span class="place-main">
        <span class="place-name">${esc(p.name)}${ref}</span>
        <span class="place-meta">${p.name === p.typeLabel ? '' : `${esc(p.typeLabel)} · `}${directionWord(p)}${pos}</span>
        <span class="place-vis" hidden></span>
      </span>
      <svg class="ico place-chev" aria-hidden="true"><use href="#i-down"/></svg>
    </button>
    <div class="place-body" id="pb-${domId(p.id)}">
      ${T.level === 'okant' && T.span === 'ålder okänd' ? '' : `<div class="place-date">${chipHtml(T.level)} <span>${T.span}</span></div>`}${maybe}
      <div class="place-hint"></div>
      <div class="place-then" data-then="${p.id}"></div>
      <div class="place-then" data-shore="${p.id}"></div>
      <div class="place-photos" data-media="${p.id}"></div>
      <div class="place-info" data-info="${p.id}"></div>
      <div class="place-links">${info}${media}${go}${shore}${movetoBtn(p)}${links.join('')}</div>
      ${source}
    </div>
  </li>`;
}

async function onPlacesClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'more') {
    state.placeLimit += 8;
    renderPlaces();
  } else if (act === 'wider') {
    loadPlaces(2500);
  } else if (act === 'retry') {
    loadPlaces(state.places ? state.places.radiusM : 1000);
  } else if (act === 'moveto') {
    const p = findPlace(b.dataset.id);
    if (p) moveToPlace(p);
  } else if (act === 'nmap') {
    showNearestOnMap();
  } else if (act === 'toggle') {
    const li = b.closest('li.place');
    const open = !li.classList.contains('open');
    // Bara en lämning öppen i taget (inom samma lista eller "närmaste"-rutan).
    if (open) {
      const scope = li.closest('#nearest-out') || els.placesBody;
      for (const other of scope.querySelectorAll('li.place.open')) {
        if (other === li) continue;
        other.classList.remove('open');
        const h = other.querySelector('[data-act="toggle"]');
        if (h) h.setAttribute('aria-expanded', 'false');
      }
    }
    li.classList.toggle('open', open);
    b.setAttribute('aria-expanded', String(open));
    if (open) {
      checkCardButtons(li);
      // Håll rubriken synlig när kortet ovanför fälls ihop.
      requestAnimationFrame(() => {
        const r = li.getBoundingClientRect();
        if (r.top < 0 || r.top > window.innerHeight * 0.6) li.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
    }
  } else if (act === 'info') {
    showDetail(b.dataset.id, b);
  } else if (act === 'media') {
    showMedia(b.dataset.id, b);
  } else if (act === 'm3d') {
    show3d(b.dataset.id, b);
  } else if (act === 'm3dopen') {
    open3d(b);
  } else if (act === 'm3dall') {
    b.closest('.m3d-list-wrap').classList.add('is-all');
    b.remove();
  } else if (act === 'photo') {
    openPhoto(b);
  } else if (act === 'go') {
    const p = findPlace(b.dataset.id);
    if (!p) return;
    const T = datingOf(p);
    stopPlay();
    setYear(T.bp);
    setFocus(p, T.bp);
    const out = scopeOf(b).querySelector(`[data-then="${cssId(p.id)}"]`);
    out.innerHTML = '<span class="spinner"></span> Hur var det vid lämningen då?';
    const at = { lat: p.lat, lon: p.lon };
    // Mitten av typens datering + början och slutet, för ett spann.
    const [mid, early, late] = await Promise.all(
      [T.bp, T.from, T.to].map((bp) => queryForYear(at, bp, null).catch(() => ({ status: 'error' })))
    );
    const word = describeAt(mid);
    if (!word) {
      out.innerHTML = `<div>${chipHtml('okant')}</div><p>Vet inte hur det var vid lämningen då.</p>`;
      return;
    }
    // Dateringen och strandläget har var sin osäkerhet — den sämsta gäller.
    const lvl = shoreLevel(mid.status) === 'osakert' || T.level === 'osakert' ? 'osakert' : 'troligt';
    let html = `<div>${chipHtml(lvl)}</div><p><strong>Kring ${formatYear(T.bp).replace('ca ', '')} låg lämningens plats ${word}.</strong></p>`;
    const e = describeAt(early), l = describeAt(late);
    if (e && l) {
      const per = `${formatYear(T.from)}–${formatYear(T.to).replace('ca ', '')}`;
      const what = T.fromRunes ? 'dateringen' : 'den typiska perioden';
      html += e === l
        ? `<p class="pm">Under hela ${what} (${per}): ungefär samma, ${e}.</p>`
        : `<p class="pm">Under ${what} (${per}): från ${e} i början till ${l} i slutet.</p>`;
    }
    out.innerHTML = html;
  } else if (act === 'shore') {
    const p = findPlace(b.dataset.id);
    if (!p) return;
    const T = TYPES[p.type];
    const out = scopeOf(b).querySelector(`[data-shore="${cssId(p.id)}"]`);
    b.disabled = true;
    out.innerHTML = '<span class="spinner"></span> Letar efter när stranden passerade platsen … (hämtar ca 1–3 MB)';
    const at = { lat: p.lat, lon: p.lon };
    const c = await findShoreCrossing(async (bp) => {
      try {
        return (await queryForYear(at, bp, null)).status;
      } catch {
        return 'error';
      }
    });
    b.disabled = false;
    out.innerHTML = shoreDatingHtml(c, T);
    const jump = out.querySelector('[data-jump]');
    if (jump) jump.addEventListener('click', () => { stopPlay(); setYear(Number(jump.dataset.jump)); });
  }
}

/** Kortet knappen sitter i (listan eller "närmaste"), så att svaret hamnar rätt. */
function scopeOf(btn) {
  return (btn && btn.closest('li.place')) || els.placesBody;
}

function findPlace(id) {
  const own = state.places && state.places.places.find((x) => x.id === id);
  if (own) return own;
  const near = state.nearest && state.nearest.places && state.nearest.places.find((x) => x.id === id);
  if (near) return near;
  return state.runes && state.runes.extra ? state.runes.extra.find((x) => x.id === id) : null;
}

/** Datering för "Gå till tiden": runtextdatabasen om den finns, annars lämningstypen. */
function datingOf(p) {
  const r = p.rune;
  const bp = runeBp(r);
  if (bp != null) {
    return {
      bp,
      from: 1950 - r.from,
      to: 1950 - r.to,
      level: runeLevel(r),
      fromRunes: true,
    };
  }
  return TYPES[p.type];
}

/* ── Runinskrifter (Samnordisk runtextdatabas via K-samsök) ─────────────── */

/**
 * Hämtas först när fliken Lämningar öppnas (eller när en ny plats väljs med
 * fliken öppen). Inskrifter som hör till en lämning i listan kopplas dit; övriga
 * (t.ex. i kyrkor eller på museer) visas i ett eget avsnitt.
 */
async function loadRunes() {
  if (!state.point || !state.places || state.places.status === 'error') return;
  const radiusM = state.places.radiusM || 1000;
  const key = `${state.point.lat.toFixed(4)},${state.point.lon.toFixed(4)},${radiusM}`;
  if (state.runes && state.runes.key === key) return;
  state.runes = { key, status: 'loading', byUuid: new Map(), extra: [] };
  const mine = state.runes;
  try {
    const { runes } = await fetchRunesNear(state.point, radiusM);
    if (state.runes !== mine) return;
    const placeUuids = new Map();
    for (const p of state.places.places) {
      const u = raaUuid(p);
      if (u) placeUuids.set(u, p);
    }
    for (const r of runes) {
      const owner = r.lamningUuids.map((u) => placeUuids.get(u)).find(Boolean);
      if (owner) {
        owner.rune = owner.rune || r;
        mine.byUuid.set(raaUuid(owner), r);
        continue;
      }
      const at = whereNow(r);
      if (!at) continue;
      const d = approxDistanceM(state.point, at);
      if (d > radiusM * 1.5) continue;
      mine.extra.push({
        id: `srdb-${r.id}`,
        source: 'srdb',
        type: 'runsten',
        typeLabel: r.object || 'Runinskrift',
        name: r.signum || 'Runinskrift',
        lat: at.lat,
        lon: at.lon,
        distanceM: d,
        bearing: bearingDeg(state.point.lon, state.point.lat, at.lon, at.lat),
        rune: r,
      });
    }
    mine.extra.sort((a, b) => a.distanceM - b.distanceM);
    mine.status = 'ok';
  } catch {
    mine.status = 'error';
  }
  applyRunes();
}

function approxDistanceM(a, b) {
  const dy = (a.lat - b.lat) * 111320;
  const dx = (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

function runeDateHtml(r) {
  const span = runeSpanText(r);
  if (!span) return `${chipHtml('okant')} <span>Runinskrift, odaterad</span>`;
  const per = r.period ? ` (${esc(r.period.toLowerCase())})` : '';
  return `${chipHtml(runeLevel(r))} <span>Runinskriften: ${span}${per}, enligt runtextdatabasen</span>`;
}

function runeBlockHtml(r) {
  const parts = [`<p class="rune-sig"><strong>${esc(r.signum || '')}</strong>${r.place ? ` · ${esc(r.place)}` : ''}</p>`];
  if (r.translit) parts.push(`<p class="rune-translit">${esc(r.translit)}</p>`);
  if (r.normalized[0]) parts.push(`<p class="rune-norm">${esc(r.normalized[0])}</p>`);
  if (r.translation) parts.push(`<p class="rune-trans">”${esc(r.translation)}” <span class="fine">(engelsk översättning)</span></p>`);
  if (r.placering) parts.push(`<p class="fine">Står idag: ${esc(r.placering)}</p>`);
  const link = r.runor ? ` · <a href="${esc(r.runor.replace('app.raa.se/open/runor', 'runor.raa.se'))}" target="_blank" rel="noopener">Runor</a>` : '';
  parts.push(`<p class="fine">Källa: Samnordisk runtextdatabas (Uppsala universitet) via K-samsök${link}</p>`);
  return `<div class="place-rune">${parts.join('')}</div>`;
}

function runeOnlyHtml(p) {
  const r = p.rune;
  const moved = r.currentAt && r.foundAt && approxDistanceM(r.currentAt, r.foundAt) > 200;
  return `<li class="place" data-id="${p.id}">
    <button type="button" class="place-head" data-act="toggle" aria-expanded="false" aria-controls="pb-${domId(p.id)}">
      <span class="place-glyph">${glyphSvg('runsten', 30)}</span>
      <span class="place-main">
        <span class="place-name">${esc(p.name)}</span>
        <span class="place-meta">${esc(p.typeLabel)} · ${directionWord(p)}${moved ? ' · flyttad' : ''}</span>
      </span>
      <svg class="ico place-chev" aria-hidden="true"><use href="#i-down"/></svg>
    </button>
    <div class="place-body" id="pb-${domId(p.id)}">
      ${runeSpanText(r) ? `<div class="place-date">${runeDateHtml(r)}</div>` : ''}
      ${runeBlockHtml(r)}
      <div class="place-then" data-then="${p.id}"></div>
      <div class="place-then" data-shore="${p.id}"></div>
      <div class="place-links">
        ${runeBp(r) != null ? actBtn('go', p.id, 'i-clock', 'Gå till tiden') : ''}
        ${actBtn('shore', p.id, 'i-shore', 'När var det strand här?')}
        ${movetoBtn(p)}
      </div>
    </div>
  </li>`;
}

/** Lägg in inskrifterna i den redan ritade listan. */
function applyRunes() {
  const R = state.runes;
  if (!R || R.status !== 'ok' || !els.placesBody) return;
  for (const [uuid, r] of R.byUuid) {
    const li = els.placesBody.querySelector(`li.place[data-uuid="${uuid}"]`);
    if (!li || li.querySelector('.place-rune')) continue;
    const date = li.querySelector('.place-date');
    if (date) date.innerHTML = runeDateHtml(r);
    const hint = li.querySelector('.place-hint');
    if (hint) hint.innerHTML = '';
    const links = li.querySelector('.place-links');
    if (links) links.insertAdjacentHTML('beforebegin', runeBlockHtml(r));
    const meta = li.querySelector('.place-meta');
    if (meta && r.signum && !meta.textContent.includes(r.signum)) meta.insertAdjacentText('beforeend', ` · ${r.signum}`);
  }
  const box = document.getElementById('runes-extra');
  if (box) {
    box.innerHTML = R.extra.length
      ? `<h3 class="om-sub">Fler runinskrifter i närheten</h3>
         <p class="fine">Inskrifter som inte står som egna lämningar här, t.ex. i kyrkor eller flyttade stenar.</p>
         <ol class="place-list">${R.extra.map(runeOnlyHtml).join('')}</ol>`
      : '';
  }  apply3d();
  fillElevations();
}

function cssId(id) {
  return CSS.escape(id);
}

/** Säkert id-attribut (L1941:12:1 → L1941-12-1). */
function domId(id) {
  return String(id).replace(/[^A-Za-z0-9_-]/g, '-');
}

/** Kort beskrivning av läget vid en plats i ett SGU-svar. */
function describeAt(r) {
  if (!r) return null;
  if (r.status === 'water') return 'under vatten';
  if (r.status === 'ice') return 'under is';
  if (r.status === 'uncertain') return 'vid strandkanten';
  if (r.status === 'land') return r.distanceM != null ? `${fmtDist(r.distanceM)} från stranden` : 'på land, långt från stranden';
  return null;
}

function shoreDatingHtml(c, T) {
  if (c.kind === 'unknown') return `<div>${chipHtml('okant')}</div><p>Modellen kunde inte svara för den här platsen.</p>`;
  if (c.kind === 'never_shore') {
    return `<div>${chipHtml('troligt')}</div><p>${
      c.reason === 'ice'
        ? 'Platsen gick direkt från inlandsis till land. Den låg ovanför högsta kustlinjen och har aldrig legat vid havet.'
        : 'Platsen har varit land sedan istiden och har inte legat vid havet.'
    }</p><p class="pm">Den kan ha legat vid en sjö eller å som modellen inte visar.</p>`;
  }
  const span = `${formatYear(c.from)}–${formatYear(c.to).replace('ca ', '')}`;
  let html = `<div>${chipHtml('osakert')}</div>
    <p><strong>Stranden passerade platsen kring ${formatYear(c.bp).replace('ca ', '')}</strong></p>
    <p class="pm">Någon gång ${span}: dateringen bakom modellen kan avvika ±${TIME_UNCERTAINTY_YEARS} år.</p>`;
  const cmp = compareWithType(c, T);
  if (cmp === 'match') {
    html += `<p>Det stämmer med hur ${T.plural.toLowerCase()} brukar dateras (${T.span}). Lämningen kan ha
      legat vid stranden när den kom till.</p>`;
  } else if (cmp === 'shore_earlier') {
    html += `<p>Det är <em>tidigare</em> än ${T.plural.toLowerCase()} brukar dateras (${T.span}). Stranden hade
      troligen redan dragit sig undan, eller så låg lämningen vid en sjö eller å.</p>`;
  } else if (cmp === 'shore_later') {
    html += `<p>Det är <em>senare</em> än ${T.plural.toLowerCase()} brukar dateras (${T.span}). Då borde platsen ha
      legat under vatten. Antingen är lämningen yngre än typen brukar vara, eller så stämmer modellen dåligt här.</p>`;
  }
  html += `<p class="pm">Metoden förutsätter att lämningen gjordes vid stranden. Den visar senaste gången
    stranden passerade; i södra Sverige kan det ha skett flera gånger.</p>
    <button type="button" class="btn btn--small" data-jump="${c.bp}">Visa i kärnan</button>`;
  return html;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

/* ── Var är närmaste …? ──────────────────────────────────────────────── */

async function runNearest() {
  const key = els.nearestType.value;
  if (map) map.clearTarget();
  state.nearest = null;
  if (!key) { els.nearestOut.innerHTML = ''; return; }
  if (!state.point) {
    els.nearestOut.innerHTML = '<p class="answer-empty">Välj en plats först, på kartan eller med Min plats.</p>';
    return;
  }
  const kind = NEAREST.find((k) => k.key === key);
  const point = state.point;
  const mine = (state.nearest = { key, point, status: 'loading', places: [] });
  const where = kind.source === 'srdb' ? 'runtextdatabasen' : 'registret';
  els.nearestOut.innerHTML = `<p class="answer-empty"><span class="spinner"></span> Letar i ${where} …</p>`;
  const res = await findNearest(point, key, {
    onProgress: (m) => {
      if (state.nearest !== mine) return;
      els.nearestOut.innerHTML = `<p class="answer-empty"><span class="spinner"></span> Letar i ${where} … (${fmtDist(m)} genomsökt)</p>`;
    },
  });
  if (state.nearest !== mine) return;
  Object.assign(mine, res);
  renderNearest(kind);
}

function renderNearest(kind) {
  const R = state.nearest;
  if (R.status === 'error') {
    els.nearestOut.innerHTML = `<div class="veg-empty">${chipHtml('okant')}<p>Kunde inte söka just nu.</p></div>`;
    return;
  }
  const reach = fmtDist(R.searchedM);
  const srcText = R.source === 'srdb'
    ? 'Samnordisk runtextdatabas (Uppsala universitet). Avståndet gäller där inskriften står i dag.'
    : 'Riksantikvarieämbetets Kulturmiljöregister. Allt är inte hittat eller registrerat.';
  if (R.status === 'none') {
    els.nearestOut.innerHTML = `<div class="veg-empty">${chipHtml('okant')}<p>Ingen registrerad ${esc(kind.label)}
      inom ${reach}.${R.partial ? ' Registret svarade inte för hela området.' : ''}</p></div>
      <p class="veg-note">Källa: ${srcText}</p>`;
    return;
  }
  const [first, ...rest] = R.places;
  const card = (p) => (p.source === 'srdb' ? runeOnlyHtml(p) : placeHtml(p)).replace(/pb-/g, 'nb-');
  const from = state.source === 'gps' ? 'från dig' : 'från vald plats';
  let html = `<div class="nearest-head"><p><strong>Närmaste ${esc(kind.label)}:</strong> ${directionWord(first)} ${from}</p>
    <button type="button" class="btn btn--small" data-act="nmap"><svg class="ico" aria-hidden="true"><use href="#i-map"/></svg> Visa på kartan</button></div>
    <ol class="place-list">${card(first).replace('class="place"', 'class="place open"').replace('aria-expanded="false"', 'aria-expanded="true"')}</ol>`;
  if (rest.length) html += `<p class="nearest-sub">Därefter</p><ol class="place-list">${rest.map(card).join('')}</ol>`;
  html += `<p class="veg-note">Källa: ${srcText}${R.partial ? ' Registret svarade inte för hela området; något kan saknas.' : ''}</p>`;
  els.nearestOut.innerHTML = html;
  checkCardButtons(els.nearestOut.querySelector('li.place.open'));
  // Synlighet m.m. för lämningar ur registret, som i listan.
  for (const li of els.nearestOut.querySelectorAll('li.place[data-uuid]')) {
    fetchDetail(li.dataset.uuid).then((d) => fillCardDetail(li, d)).catch(() => {});
  }
  if (map) map.showTarget(R.point, first);
}

function showNearestOnMap() {
  const R = state.nearest;
  if (!R || !R.places || !R.places.length) return;
  setTab('karta');
  if (!map) return;
  setTimeout(() => {
    map.refreshSize();
    map.showTarget(R.point, R.places[0], { fit: true });
  }, 60);
}

/* ── Tid och plats från en lämning ───────────────────────────────────── */

function placeTitle(p) {
  const ref = p.ref && !String(p.name).includes(p.ref) ? ` ${p.ref}` : '';
  return `${p.name}${ref}`;
}

function movetoBtn(p) {
  if (state.point && approxDistanceM(state.point, p) < 15) return '';
  return actBtn('moveto', p.id, 'i-pin', 'Gör till vald plats');
}

/** "Gå till tiden": platsen är kvar, men lämningen pekas ut och tiden får ett namn. */
function setFocus(p, bp) {
  state.focus = { id: p.id, name: placeTitle(p), bp, place: p };
  if (map && state.point) map.showTarget(state.point, p);
  renderCtx();
}

function clearFocus() {
  if (!state.focus) return;
  state.focus = null;
  if (map) map.clearTarget();
  renderCtx();
}

/** Flytta vald plats till lämningen, och kom ihåg var man var. */
function moveToPlace(p) {
  if (!state.point) return;
  if (!state.home) state.home = { point: state.point, source: state.source, accuracy: state.accuracy };
  setPoint({ lat: p.lat, lon: p.lon }, 'lamning', null, { label: placeTitle(p), keepHome: true });
  state.placeRemainId = p.id;
  setTab('karta');
}

function goHome() {
  const h = state.home;
  if (!h) return;
  state.home = null;
  setPoint(h.point, h.source, h.accuracy);
}

function isLive() {
  return state.source === 'gps';
}

/** "2,3 km nordost om dig" — eller null om GPS-läget inte är känt. */
function fromYouText() {
  if (!state.gps || !state.point) return null;
  const d = approxDistanceM(state.gps.point, state.point);
  if (d < 30) return 'där du står';
  const dir = compassWord(bearingDeg(state.gps.point.lon, state.gps.point.lat, state.point.lon, state.point.lat));
  return `${fmtDist(d)} åt ${dir} om dig`;
}

const ICO = (id) => `<svg class="ico" aria-hidden="true"><use href="#${id}"/></svg>`;

const SHARE_BTN = `<button type="button" class="ctx-btn ctx-btn--icon" data-ctx="share" aria-label="Dela platsen" title="Dela platsen"><svg class="ico" aria-hidden="true"><use href="#i-share"/></svg></button>`;

function renderCtx() {
  const rows = [];
  // Platsen: live (fylld) eller förflyttad (ofylld) — samma grammatik som tiden.
  if (!state.point) {
    rows.push(`<div class="ctx-row"><span class="ctx-text"><span class="pl-dot" aria-hidden="true"></span>Ingen plats vald</span>
      <button type="button" class="ctx-btn ctx-btn--main" data-ctx="here">${ICO('i-locate')}Min plats</button></div>`);
  } else if (isLive()) {
    const acc = state.accuracy ? ` · GPS ±${Math.round(state.accuracy)} m` : '';
    rows.push(`<div class="ctx-row"><span class="ctx-text"><span class="pl-dot pl-dot--live" aria-hidden="true"></span><span class="ctx-k">Här</span><span class="ctx-pm">${acc}</span><span class="vh"> (live)</span></span>
      <span class="ctx-acts">${SHARE_BTN}<button type="button" class="ctx-btn ctx-btn--icon" data-ctx="sound" aria-pressed="${!!state.sonarOn}" aria-label="Ljud: klickar tätare när du närmar dig en lämning" title="Ljud: klickar tätare när du närmar dig en lämning">${ICO('i-sound')}</button><button type="button" class="ctx-btn" data-ctx="follow" aria-pressed="${state.follow}">${ICO('i-locate')}${state.follow ? 'Följer dig' : 'Följ mig'}</button></span></div>`);
    if (state.sonarOn) rows.push(`<div class="ctx-row ctx-sonar"><span class="ctx-text" id="sonar-text" aria-live="polite">${esc(state.sonarText || 'Ljud: letar närmaste lämning …')}</span></div>`);
  } else {
    const name = state.source === 'lamning' ? state.placeLabel || 'Lämningen'
      : state.source === 'shared' ? (state.placeLabel ? `Delad: ${state.placeLabel}` : 'Delad plats') : 'Vald plats';
    const rel = fromYouText();
    const back = state.home && state.home.source !== 'gps'
      ? `<button type="button" class="ctx-btn ctx-btn--icon" data-ctx="home" aria-label="Tillbaka till förra platsen" title="Tillbaka till förra platsen">${ICO('i-back')}</button>`
      : '';
    rows.push(`<div class="ctx-row"><span class="ctx-text"><span class="pl-dot" aria-hidden="true"></span><span class="ctx-k">${esc(name)}</span>${rel ? `<span class="ctx-pm"> · ${rel}</span>` : ''}<span class="vh"> (förflyttad)</span></span>
      <span class="ctx-acts">${SHARE_BTN}${back}<button type="button" class="ctx-btn ctx-btn--main" data-ctx="here">${ICO('i-locate')}Min plats</button></span></div>`);
  }
  if (state.focus) {
    const f = state.focus;
    rows.push(`<div class="ctx-row"><span class="ctx-text"><span class="ctx-k">Tiden:</span> ${esc(f.name)}</span>
      <span class="ctx-acts"><button type="button" class="ctx-btn" data-ctx="show">Visa</button>
      <button type="button" class="ctx-btn ctx-btn--icon" data-ctx="clear" aria-label="Sluta peka ut lämningen">${ICO('i-x')}</button></span></div>`);
  }
  els.ctxbar.innerHTML = rows.join('');
  els.ctxbar.hidden = false;
  els.ctxbar.dataset.live = String(!!state.point && isLive() && !state.focus);
}

/** Spara senaste riktiga position och visa den på kartan. */
function noteGps(pos) {
  state.gps = { point: { lat: pos.latitude, lon: pos.longitude }, accuracy: pos.accuracy, t: Date.now() };
  if (map) map.setYou(state.gps.point, pos.accuracy);
  noteCourse(pos.heading, pos.speed);
  sonarTick();
}

/** Till min riktiga plats: senaste GPS om den är färsk, annars fråga GPS:en. */
function useMyPlace() {
  const g = state.gps;
  if (g && Date.now() - g.t < 60000) {
    setPoint(g.point, 'gps', g.accuracy);
    return;
  }
  locate({ auto: false });
}

let stopWatch = null;
const FOLLOW_STEP_M = 40;

function startFollow() {
  if (state.follow) return;
  state.follow = true;
  stopWatch = watchPosition(
    (pos) => {
      noteGps(pos);
      if (!state.follow) return;
      const here = { lat: pos.latitude, lon: pos.longitude };
      if (!isLive()) return;
      // Byt plats först när man gått en bit (och GPS:en är någorlunda säker),
      // så att listor och kartor inte räknas om för varje steg.
      if (approxDistanceM(state.point, here) >= FOLLOW_STEP_M && pos.accuracy <= 100) {
        setPoint(here, 'gps', pos.accuracy);
      } else {
        state.accuracy = pos.accuracy;
        renderCtx();
      }
    },
    (err) => {
      // Bara nekad behörighet stoppar; tillfälliga GPS-glapp väntar vi ut.
      if (err && err.code === 1) { stopFollow(); flashPlace('Appen får inte följa din position.'); }
    }
  );
  renderCtx();
}

function stopFollow() {
  state.follow = false;
  if (stopWatch) stopWatch();
  stopWatch = null;
  renderCtx();
}

/**
 * Kameran visar alltid världen där du står. Är vald plats någon annanstans
 * stämmer inte vattenlinjen och träden i bilden — säg det i stället för att visa fel.
 * @returns {boolean} true om kameran är spärrad
 */
function updateCamAway() {
  const away = !!state.point && !isLive();
  els.camAway.hidden = !away;
  if (away) {
    const name = state.source === 'lamning' ? state.placeLabel || 'en lämning'
      : state.source === 'shared' ? 'en delad plats' : 'en punkt på kartan';
    const rel = fromYouText();
    els.camAwayText.textContent = `Kameran visar det du ser där du står, men vald plats är ${name}${rel ? `, ${rel}` : ''}. Vattenlinjen och träden skulle hamna fel i bilden.`;
    els.camStart.hidden = true;
    if (state.camera) stopCamera();
  } else if (state.mode === 'camera' && !state.camera) {
    els.camStart.hidden = false;
  }
  return away;
}

function onCtxClick(e) {
  const b = e.target.closest('[data-ctx]');
  if (!b) return;
  const a = b.dataset.ctx;
  if (a === 'here' || a === 'follow' || a === 'sound') startCompass(); // iOS frågar bara efter ett tryck
  if (a === 'home') goHome();
  else if (a === 'sound') toggleSonar();
  else if (a === 'here') useMyPlace();
  else if (a === 'share') shareHere();
  else if (a === 'follow') (state.follow ? stopFollow() : startFollow());
  else if (a === 'clear') clearFocus();
  else if (a === 'show' && state.focus) {
    setTab('karta');
    const f = state.focus;
    setTimeout(() => { if (map) { map.refreshSize(); map.showTarget(state.point, f.place, { fit: true }); } }, 60);
  }
}

/* ── Knappar i lämningskorten ────────────────────────────────────────── */

function actBtn(act, id, icon, label, extra = '') {
  return `<button type="button" class="act" data-act="${act}" data-id="${id}"${extra}>` +
    `<svg class="ico" aria-hidden="true"><use href="#${icon}"/></svg><span class="act-label">${label}</span></button>`;
}

function actLink(url, label) {
  return `<a class="act act--link" href="${url}" target="_blank" rel="noopener">` +
    `<svg class="ico" aria-hidden="true"><use href="#i-ext"/></svg><span class="act-label">${label}</span></a>`;
}

function setActLabel(btn, text) {
  const l = btn.querySelector('.act-label');
  if (l) l.textContent = text;
  else btn.textContent = text;
}

/* ── Forna sjöar ur jordartskartan ───────────────────────────────────── */

const SOIL_MIN_ZOOM = 12; // grövre zoom = för stora rutor att hämta
let soilTimer = null;
let soilSeq = 0;

function refreshSoilsSoon() {
  clearTimeout(soilTimer);
  soilTimer = setTimeout(refreshSoils, 350);
}

async function refreshSoils() {
  if (!map) return;
  refreshShores();
  const seq = ++soilSeq;
  if (!state.showSoils) { map.showSoils([]); return; }
  const v = map.view();
  if (!v.box || v.zoom < SOIL_MIN_ZOOM) {
    map.showSoils([]);
    els.soilHint.textContent = 'Zooma in.';
    return;
  }
  els.soilHint.textContent = 'Hämtar …';
  try {
    const fs = await fetchLakeSoils(v.box);
    if (seq !== soilSeq) return;
    map.showSoils(fs);
    els.soilHint.textContent = fs.length
      ? 'Var, inte när.'
      : 'Inga spår här.';
  } catch {
    if (seq !== soilSeq) return;
    els.soilHint.textContent = 'Svarar inte nu.';
  }
}

async function renderSoilAt() {
  const point = state.point;
  if (!point) return;
  if (!state.inSweden) { els.soilAt.innerHTML = ''; return; }
  els.soilAt.innerHTML = '<p class="answer-empty"><span class="spinner"></span> Läser jordartskartan …</p>';
  let s;
  try {
    s = await soilAt(point);
  } catch {
    if (state.point !== point) return;
    els.soilAt.innerHTML = `<div>${chipHtml('okant')}</div><p>Jordartskartan svarar inte just nu.</p>`;
    return;
  }
  if (state.point !== point) return;
  if (!s) {
    els.soilAt.innerHTML = `<div>${chipHtml('okant')}</div><p>Jordartskartan täcker inte platsen i detalj.</p>`;
    return;
  }
  const info = s.kind ? SOIL_INFO[s.kind] : null;
  els.soilAt.innerHTML = info
    ? `<div class="soil-word"><strong>${esc(s.name)}</strong></div>
       <div class="place-date">${chipHtml(info.level)} <span>${esc(info.label)}</span></div>
       <p>${esc(info.text)}</p>`
    : `<div class="soil-word"><strong>${esc(s.name)}</strong></div>
       <p class="pm">Jordarten säger inget om forna sjöar här. Grönblå ytor på kartan visar var det finns sjösediment i närheten.</p>`;
  els.soilAt.insertAdjacentHTML('beforeend', '<p class="fine">Källa: SGU, Jordarter 1:25 000–1:100 000 (CC0).</p>');
}

/* ── Dela en plats (länk) ────────────────────────────────────────────── */
// #p=lat,lon&t=årFöre1950&v=flik&m=vy&l=lämningsid — bara det som är valt.

/** Bygg en delningslänk. Exporteras inte; logiken finns i share.js för test. */
function shareHere() {
  if (!state.point) { flashPlace('Välj en plats först.'); return; }
  if (isLive() && !window.confirm('Länken innehåller din nuvarande position (avrundad till ca 10 m). Vill du dela den?')) return;
  const openLi = state.tab === 'lamningar' ? els.placesBody.querySelector('li.place.open') : null;
  const remain = (state.focus && state.focus.id) || state.placeRemainId || (openLi && openLi.dataset.id) || null;
  const url = buildShareLink(location.origin + location.pathname, {
    point: state.point,
    bp: state.yearsBP,
    tab: state.tab,
    view: state.tab === 'utsikt' ? state.view : null,
    remain,
  });
  const when = state.yearsBP <= 1 ? 'idag' : formatYear(state.yearsBP);
  const what = state.placeLabel || (remain && findPlace(remain) ? placeTitle(findPlace(remain)) : 'En plats');
  const text = `${what}, ${when} – Var det vatten här?`;
  if (navigator.share) {
    navigator.share({ title: 'Var det vatten här?', text, url }).catch(() => {});
    return;
  }
  const done = () => flashPlace('Länken är kopierad.');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done, () => window.prompt('Kopiera länken:', url));
  } else {
    window.prompt('Kopiera länken:', url);
  }
}

let pendingRemain = null;

function applyShareLink(sh) {
  // Länken används en gång; ta bort den så att en omladdning blir som vanligt.
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignoreras */ }
  setPoint(sh.point, 'shared', null, { label: null });
  pendingRemain = sh.remain ? { id: sh.remain, point: state.point } : null;
  if (sh.bp != null) setYear(sh.bp);
  if (sh.tab) setTab(sh.tab);
  if (sh.tab === 'utsikt' && sh.view) setMode(sh.view);
  // Avstånd "från dig" om GPS redan är tillåten – utan att fråga.
  if (navigator.permissions && navigator.permissions.query) {
    navigator.permissions.query({ name: 'geolocation' }).then((st) => {
      if (st.state === 'granted') getPosition().then((pos) => { noteGps(pos); renderCtx(); }).catch(() => {});
    }).catch(() => {});
  }
}

/** När listan är klar: öppna och peka ut lämningen som länken nämnde. */
function openPendingRemain() {
  if (!pendingRemain) return;
  const want = pendingRemain;
  pendingRemain = null; // gäller bara den delade platsen, och bara en gång
  if (want.point !== state.point) return;
  const p = findPlace(want.id);
  if (!p) { flashPlace(`Lämningen i länken (${want.id}) finns inte i listan här.`); return; }
  if (state.source === 'shared' && approxDistanceM(state.point, p) < 15) {
    state.placeLabel = placeTitle(p);
    state.placeRemainId = p.id;
    renderPlace();
    renderCtx();
  }
  if (map) map.showTarget(state.point, p);
  openRemainCard(p.id);
}

/** Fäll ut lämningens kort i listan och visa det (om fliken är öppen). */
function openRemainCard(id) {
  let li = els.placesBody.querySelector(`li.place[data-id="${cssId(id)}"]`);
  // Längre ner än "Visa fler"? Visa listan fram till lämningen.
  if (!li && state.places && state.places.places) {
    const i = state.places.places.findIndex((x) => x.id === id);
    if (i >= state.placeLimit) {
      state.placeLimit = Math.ceil((i + 1) / 8) * 8;
      pendingRemain = null; // undvik att renderPlaces öppnar på nytt
      renderPlaces();
      li = els.placesBody.querySelector(`li.place[data-id="${cssId(id)}"]`);
    }
  }
  if (!li) return false;
  if (!li.classList.contains('open')) {
    const head = li.querySelector('[data-act="toggle"]');
    if (head) head.click();
  }
  if (state.tab === 'lamningar') li.scrollIntoView({ block: 'start' });
  return true;
}

/* ── Lämning på kartan: första trycket visar vad det är, andra tar dig vidare ── */

let mapCardId = null;

function onMapPlaceClick(p) {
  if (mapCardId === p.id) { goToRemain(p.id); return; }
  mapCardId = p.id;
  const el = document.getElementById('map-card');
  const T = datingOf(p);
  const date = p.rune
    ? runeDateHtml(p.rune)
    : T && !(T.level === 'okant' && T.span === 'ålder okänd') ? `${chipHtml(T.level)} <span>${esc(T.span)}</span>` : '';
  const ref = p.ref && !String(p.name).includes(p.ref) ? ` <span class="place-ref">${esc(p.ref)}</span>` : '';
  el.innerHTML = `<div class="map-card-head">
      <span class="place-glyph">${glyphSvg(p.type, 26)}</span>
      <div class="map-card-main">
        <strong class="map-card-name">${esc(p.name)}</strong>${ref}
        <div class="place-meta">${p.typeLabel && p.typeLabel !== p.name ? `${esc(p.typeLabel)} · ` : ''}${directionWord(p)}</div>
      </div>
      <button type="button" class="ctx-btn--icon map-card-x" data-mc="close" aria-label="Stäng"><svg class="ico" aria-hidden="true"><use href="#i-x"/></svg></button>
    </div>
    ${date ? `<div class="place-date">${date}</div>` : ''}
    <button type="button" class="act map-card-go" data-mc="go"><svg class="ico" aria-hidden="true"><use href="#i-stone"/></svg><span class="act-label">Mer om lämningen</span><svg class="ico" aria-hidden="true"><use href="#i-right"/></svg></button>`;
  el.hidden = false;
  if (map) map.showTarget(state.point, p);
}

function hideMapCard() {
  mapCardId = null;
  const el = document.getElementById('map-card');
  if (el) { el.hidden = true; el.innerHTML = ''; }
}

function goToRemain(id) {
  hideMapCard();
  setTab('lamningar');
  if (!openRemainCard(id)) flashPlace('Lämningen finns inte i listan just nu.');
}


/* ── Installera som app ──────────────────────────────────────────────── */
// Android/Chrome/Edge: webbläsarens egen installationsruta (beforeinstallprompt).
// iPhone/iPad: Safari har ingen sådan – visa hur man gör (Dela → Lägg till på hemskärmen).

function isStandalone() {
  return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
}

function setupInstall() {
  const box = document.getElementById('install');
  const btn = document.getElementById('install-btn');
  const text = document.getElementById('install-text');
  if (!box || isStandalone()) return;
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    box.hidden = false;
    btn.hidden = false;
  });
  btn.addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    try { await deferred.userChoice; } catch { /* avbrutet */ }
    deferred = null;
    btn.hidden = true;
  });
  window.addEventListener('appinstalled', () => { box.hidden = true; });
  const ua = navigator.userAgent || '';
  const iOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (iOS) {
    box.hidden = false;
    text.innerHTML = 'Då öppnas den som en egen app, utan adressfält. I Safari: tryck på <strong>•••</strong> bredvid adressfältet, sedan <strong>Dela</strong> <svg class="ico ico--inline" aria-hidden="true"><use href="#i-share"/></svg>, scrolla ner och välj <strong>Lägg till på hemskärmen</strong>. (Har Safari en egen Dela-knapp i verktygsfältet går det också att börja där.)';
  }
}

/* ── Gamla stränder ──────────────────────────────────────────────────── */

let shoreSeq = 0;

async function refreshShores() {
  const seq = ++shoreSeq;
  const hint = document.getElementById('shore-hint');
  if (!state.showShores) { map.showShores([]); return; }
  const v = map.view();
  if (!v.box || v.zoom < SOIL_MIN_ZOOM) { map.showShores([]); hint.textContent = 'Zooma in.'; return; }
  hint.textContent = 'Hämtar …';
  try {
    const fs = await fetchShoreTraces(v.box);
    if (seq !== shoreSeq) return;
    map.showShores(fs);
    hint.textContent = fs.length ? 'Tryck på en linje.' : 'Inga karterade här.';
  } catch {
    if (seq !== shoreSeq) return;
    hint.textContent = 'Svarar inte nu.';
  }
}

let shoreAt = null;

function onMapShoreClick(f, ll) {
  const kind = f.properties.kind;
  const info = SHORE_INFO[kind];
  if (!info) return;
  mapCardId = null;
  shoreAt = ll ? { lat: ll.lat, lon: ll.lng, kind } : null;
  const el = document.getElementById('map-card');
  el.innerHTML = `<div class="map-card-head">
      <span class="sw sw--big sw--${kind === 'hk' ? 'hk' : 'vall'}" aria-hidden="true"></span>
      <div class="map-card-main">
        <strong class="map-card-name">${esc(info.label)}</strong>
        <div class="place-meta">SGU:s jordartskarta · karterad i fält</div>
      </div>
      <button type="button" class="ctx-btn--icon map-card-x" data-mc="close" aria-label="Stäng"><svg class="ico" aria-hidden="true"><use href="#i-x"/></svg></button>
    </div>
    <div class="place-date">${chipHtml('matt')} <span>Spår i terrängen</span></div>
    <p class="map-card-text">${esc(info.text)}</p>
    <div class="shore-check"></div>
    ${shoreAt ? `<button type="button" class="act map-card-go" data-mc="shore"><svg class="ico" aria-hidden="true"><use href="#i-shore"/></svg><span class="act-label">Vad säger modellen här?</span></button>` : ''}`;
  el.hidden = false;
}

/** Jämför spåret med SGU-modellen: när passerade stranden här? */
async function shoreModelCheck(btn) {
  if (!shoreAt) return;
  const at = shoreAt;
  const out = btn.parentElement.querySelector('.shore-check');
  btn.disabled = true;
  out.innerHTML = '<p class="pm"><span class="spinner"></span> Frågar modellen år för år …</p>';
  const c = await findShoreCrossing(async (bp) => {
    try { return (await queryForYear(at, bp, null)).status; } catch { return 'error'; }
  });
  if (shoreAt !== at) return;
  btn.hidden = true;
  out.innerHTML = shoreTraceHtml(c, at.kind);
  const jump = out.querySelector('[data-jump]');
  if (jump) jump.addEventListener('click', () => { stopPlay(); setYear(Number(jump.dataset.jump)); });
}

function shoreTraceHtml(c, kind) {
  if (c.kind === 'unknown') return `<p>${chipHtml('okant')} Modellen kunde inte svara här.</p>`;
  if (c.kind === 'never_shore') {
    return `<p>${chipHtml('osakert')} <strong>Modellen säger att havet aldrig nådde hit.</strong></p>
      <p class="pm">Spåret och modellen säger emot varandra. Stranden kan ha legat vid en issjö eller sjö,
      eller så är modellen för grov just här. Det är så belägg prövar en modell.</p>`;
  }
  const when = formatYear(c.bp).replace('ca ', '');
  const span = `${formatYear(c.from)}–${formatYear(c.to).replace('ca ', '')}`;
  const lead = kind === 'hk'
    ? `Enligt modellen stod havet som högst här kring ${when}.`
    : `Enligt modellen passerade stranden här kring ${when}.`;
  return `<p>${chipHtml('osakert')} <strong>${lead}</strong></p>
    <p class="pm">Någon gång ${span}. Stämmer det är ${kind === 'hk' ? 'linjen' : 'vallen'} ett spår av just den stranden;
    i södra Sverige kan stranden ha passerat flera gånger.</p>
    <button type="button" class="btn btn--small" data-jump="${c.bp}">Visa den tiden</button>`;
}

/* ── Jämför med idag (reglage över kartan) ───────────────────────────── */

let compareEl = null;
let compareFrac = 0.5;

function ensureCompareEl() {
  if (compareEl || !map) return compareEl;
  const host = map.map.getContainer();
  compareEl = document.createElement('div');
  compareEl.className = 'compare';
  compareEl.hidden = true;
  compareEl.innerHTML = `<div class="compare-line"></div>
    <button type="button" class="compare-handle" role="slider" aria-label="Flytta gränsen mellan vald tid och idag"
      aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"><span aria-hidden="true">‹ ›</span></button>
    <span class="compare-lbl compare-lbl--l"></span><span class="compare-lbl compare-lbl--r">Idag</span>`;
  host.appendChild(compareEl);
  if (window.L && L.DomEvent) {
    L.DomEvent.disableClickPropagation(compareEl);
    L.DomEvent.disableScrollPropagation(compareEl);
  }
  const handle = compareEl.querySelector('.compare-handle');
  const move = (clientX) => {
    const r = host.getBoundingClientRect();
    setCompareFrac((clientX - r.left) / r.width);
  };
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    handle.setPointerCapture(e.pointerId);
    const onMove = (ev) => move(ev.clientX);
    const onUp = () => { handle.removeEventListener('pointermove', onMove); handle.removeEventListener('pointerup', onUp); };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
  });
  handle.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.2 : 0.05;
    if (e.key === 'ArrowLeft') { setCompareFrac(compareFrac - step); e.preventDefault(); }
    if (e.key === 'ArrowRight') { setCompareFrac(compareFrac + step); e.preventDefault(); }
  });
  map.map.on('resize', () => setCompareFrac(compareFrac));
  return compareEl;
}

function setCompareFrac(f) {
  compareFrac = Math.max(0, Math.min(1, f));
  if (!compareEl || !map) return;
  const w = map.map.getContainer().clientWidth;
  const x = Math.round(compareFrac * w);
  compareEl.style.setProperty('--x', `${x}px`);
  compareEl.querySelector('.compare-handle').setAttribute('aria-valuenow', String(Math.round(compareFrac * 100)));
  map.setCompareX(x);
}

function setCompare(on) {
  if (!map) return;
  const el = ensureCompareEl();
  el.hidden = !on;
  map.setCompare(on);
  if (on) {
    updateCompareLabel();
    setCompareFrac(compareFrac);
  }
}

function updateCompareLabel() {
  if (!compareEl) return;
  compareEl.querySelector('.compare-lbl--l').textContent = state.yearsBP <= 1 ? 'Idag (modellen)' : formatYear(state.yearsBP);
}

/* ── Spara kartbild ──────────────────────────────────────────────────── */

async function saveMapImage(btn) {
  if (!map) return;
  const label = btn.querySelector('.act-label');
  const was = label.textContent;
  btn.disabled = true;
  label.textContent = 'Skapar bild …';
  try {
    const when = state.yearsBP <= 1 ? 'idag' : formatYear(state.yearsBP);
    const where = !state.point ? '' : isLive() ? 'Här'
      : state.placeLabel || (state.source === 'shared' ? 'Delad plats' : 'Vald plats');
    const comparing = compareEl && !compareEl.hidden;
    const host = map.map.getContainer();
    const blob = await snapshotMap(host, {
      title: 'Var det vatten här?',
      subtitle: [where, comparing ? `${when} jämfört med idag` : when].filter(Boolean).join(' · '),
      credit: '© OpenStreetMap-bidragsgivare · Forntida vatten och jordarter: SGU · Fornlämningar: RAÄ · stef123.github.io/var-det-vatten-har',
      clipX: comparing ? Math.round(compareFrac * host.clientWidth) : null,
      leftLabel: comparing ? (state.yearsBP <= 1 ? 'Idag (modellen)' : formatYear(state.yearsBP)) : null,
      rightLabel: comparing ? 'Idag' : null,
    });
    const name = `var-det-vatten-har-${state.yearsBP <= 1 ? 'idag' : `${Math.round(state.yearsBP)}-bp`}.png`;
    const file = new File([blob], name, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Var det vatten här?' }).catch(() => {});
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
  } catch (e) {
    flashPlace('Kunde inte skapa kartbilden just nu.');
  } finally {
    btn.disabled = false;
    label.textContent = was;
  }
}

/* ── Fältanteckningar (inventeringsböcker) ───────────────────────────── */

/** RAÄ-arkivets del: fältanteckningar, dokument, foton och ritningar. Tom sträng om inget finns. */
function archiveHtml(notes, imgs) {
  if (!notes.length && !imgs.open.length && !imgs.closed.length && !imgs.noImage.length) return '';
  let html = '';
  const books = notes.filter((n) => n.kind === 'inventeringsbok');
  const docs = notes.filter((n) => n.kind !== 'inventeringsbok');
  notes = books;
  if (notes.length) {
    const btns = notes.map((n, i) => `<button type="button" class="photo photo--doc" data-act="photo" data-group="d" data-i="${i}"
        data-large="${esc(n.full)}" data-cap="${esc(n.label)}" data-lic="${esc(n.license)}" data-org="Riksantikvarieämbetet" data-page="${esc(n.link)}">
        <img src="${esc(n.thumb)}" alt="${esc(n.label)}" loading="lazy" decoding="async">
        <span class="photo-type">${n.kind === 'inventeringsbok' ? `Uppslag${n.page ? ` ${n.page}` : ''}` : 'Dokument'}</span>
      </button>`).join('');
    html += `<div class="photos-head"><span><strong>Fältanteckningar</strong> från fornminnesinventeringen</span></div>
      <div class="photo-strip">${btns}</div>
      <p class="fine">Handskrivna uppslag ur inventeringsböckerna (CC0). Ett uppslag kan gälla flera lämningar; året står ofta på uppslaget.</p>`;
  }
  if (docs.length) {
    // Övriga dokument (t.ex. protokoll, rapporter) är ofta PDF – länka i stället för att visa bild.
    html += `<div class="photos-head"><span><strong>Dokument</strong> i arkivet</span></div>
      <ul class="doc-list">${docs.map((n) => `<li><a href="${esc(n.link)}" target="_blank" rel="noopener"><svg class="ico" aria-hidden="true"><use href="#i-notes"/></svg>${esc(n.label)}</a></li>`).join('')}</ul>`;
  }
  if (imgs.open.length) {
    const btns = imgs.open.map((m, i) => {
      const cap = [m.type, m.label, m.byline, m.year].filter(Boolean).join(', ');
      const tag = m.year ? `${m.year} · ${m.type}` : m.type;
      return `<button type="button" class="photo${/ritning|karta|teckning/i.test(m.type) ? ' photo--doc' : ''}" data-act="photo" data-group="a" data-i="${i}"
        data-large="${esc(m.full)}" data-cap="${esc(cap)}" data-lic="${esc(m.license.label)}" data-org="Riksantikvarieämbetet" data-page="${esc(m.link)}">
        <img src="${esc(m.thumb)}" alt="${esc(cap)}" loading="lazy" decoding="async">
        <span class="photo-type">${esc(tag)}</span>
      </button>`;
    }).join('');
    html += `<div class="photos-head"><span><strong>Foton och ritningar</strong> i arkivet</span></div>
      <div class="photo-strip">${btns}</div>`;
  }
  if (imgs.closed.length) {
    const first = imgs.closed[0];
    html += `<p class="fine">${imgs.open.length ? 'Ytterligare ' : ''}${imgs.closed.length} ${imgs.closed.length === 1 ? 'bild' : 'bilder'} har begränsad licens
      (till exempel upphovsrättsskyddade) och visas inte här. <a href="${esc(first.link)}" target="_blank" rel="noopener">Se i Fornsök</a>.</p>`;
  }
  if (imgs.noImage.length) {
    const list = imgs.noImage.map((m) => `${esc(m.type.toLowerCase())}${m.year ? ` ${m.year}` : ''}`).join(', ');
    html += `<p class="fine">Arkivet listar även ${imgs.noImage.length} ${imgs.noImage.length === 1 ? 'post' : 'poster'} utan inskannad bild (${list}).
      <a href="${esc(imgs.noImage[0].link)}" target="_blank" rel="noopener">Se i Fornsök</a>.</p>`;
  }
  html += '<p class="fine">Källa: Riksantikvarieämbetets arkiv via K-samsök.</p>';
  return html;
}


/* ── 3D-skanningar (Runverket och SHFA via Zenodo) ───────────────────── */

let index3d = null;
let index3dTried = false;
const found3d = new Map();

function ensure3d() {
  if (index3d || index3dTried) { apply3d(); return; }
  index3dTried = true;
  load3dIndex().then((ix) => { index3d = ix; apply3d(); }).catch(() => { index3dTried = false; });
}

/** Finns det 3D-skanningar för lämningen? Runinskrift → signum, annars gammalt RAÄ-nummer. */
function find3d(p) {
  if (!index3d || !p) return null;
  const sig = p.rune && p.rune.signum;
  const key = `${sig || ''}|${p.ref || ''}`;
  if (found3d.has(p.id) && found3d.get(p.id).key === key) return found3d.get(p.id).found;
  let found = sig ? forSignum(index3d, sig) : null;
  if (!found && p.ref && p.source === 'raa') found = forRef(index3d, p.ref);
  found3d.set(p.id, { key, found });
  return found;
}

/** Lägg till knappen "3D-skanning" på kort som har en modell. */
function apply3d() {
  if (!index3d) return;
  for (const li of document.querySelectorAll('li.place')) {
    if (li.querySelector('[data-act="m3d"]')) continue;
    const p = findPlace(li.dataset.id);
    const f = find3d(p);
    if (!f || !f.models.length) continue;
    const links = li.querySelector('.place-links');
    if (!links) continue;
    const btn = actBtn('m3d', p.id, 'i-box', `3D-skanning (${f.models.length})`, ' aria-expanded="false"');
    const media = links.querySelector('[data-act="media"]');
    if (media) media.insertAdjacentHTML('afterend', btn);
    else links.insertAdjacentHTML('afterbegin', btn);
    links.insertAdjacentHTML('beforebegin', `<div class="place-photos" data-m3d="${esc(p.id)}"></div>`);
  }
}

const MAX_3D_ROWS = 8;

function show3d(id, btn) {
  const p = findPlace(id);
  const out = scopeOf(btn).querySelector(`[data-m3d="${cssId(id)}"]`);
  const f = find3d(p);
  if (!out || !f) return;
  if (out.dataset.open === '1') {
    out.dataset.open = '';
    out.innerHTML = '';
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  out.dataset.open = '1';
  btn.setAttribute('aria-expanded', 'true');
  const touch = matchMedia('(pointer: coarse)').matches;
  const isRune = f.models[0].kind === 'stl';
  const rows = f.models.map((m, i) => {
    const tooBig = m.kind === 'glb' && m.mb > GLB_MAX_MB();
    const size = `${m.mb >= 10 ? Math.round(m.mb) : m.mb} MB`;
    const thumb = m.thumb ? `<img class="m3d-thumb" src="${esc(m.thumb)}" alt="" loading="lazy" decoding="async">` : '';
    const action = tooBig
      ? `<span class="fine">För stor att visa här</span>`
      : `<button type="button" class="act act--small" data-act="m3dopen" data-id="${esc(id)}" data-i="${i}"><svg class="ico" aria-hidden="true"><use href="#i-box"/></svg><span class="act-label">Visa i 3D</span></button>`;
    return `<li class="m3d-row${i >= MAX_3D_ROWS ? ' is-extra' : ''}">${thumb}<span class="m3d-name">${esc(m.label)}<span class="fine"> · ${size}</span></span>
      ${action}<a class="m3d-dl" href="${esc(m.page)}" target="_blank" rel="noopener" aria-label="${esc(m.label)} på Zenodo"><svg class="ico" aria-hidden="true"><use href="#i-ext"/></svg></a></li>`;
  }).join('');
  const more = f.models.length > MAX_3D_ROWS
    ? `<button type="button" class="btn btn--ghost m3d-more" data-act="m3dall">Visa alla ${f.models.length}</button>` : '';
  const big = f.models.some((m) => m.mb > 100);
  const intro = isRune
    ? 'Runverket på Riksantikvarieämbetet har skannat stenen för att kunna jämföra huggspår mellan ristare. Vrid modellen och flytta släpljuset så framträder runorna.'
    : 'Laserskanning av hällen från Svenskt hällristningsforskningsarkiv. Prova "Utan färg" och släpljus för att se själva inhuggningarna.';
  const dev = touch ? 'telefon' : 'dator';
  const warn = big
    ? `<p class="fine m3d-warn">Filerna är forskarnas originalskanningar och kan vara mycket stora. ${isRune
      ? `Appen hämtar filen och förenklar den i din ${dev}`
      : `Appen hämtar hela filen till din ${dev}`}${touch ? ', så använd gärna wifi' : ''}.</p>`
    : '';
  const imgs = f.images.length
    ? `<div class="photos-head"><span><strong>Bilder ur skanningen</strong></span></div>
       <div class="photo-strip">${f.images.map((im, i) => `<button type="button" class="photo" data-act="photo" data-group="m3d" data-i="${i}"
         data-large="${esc(im.url)}" data-cap="${esc(im.file.replace(/\.[a-z]+$/i, ''))}" data-lic="CC BY 4.0" data-org="${esc(f.set.org)}" data-page="${esc(f.page || '')}">
         <img src="${esc(im.url)}" alt="${esc(im.file)}" loading="lazy" decoding="async"><span class="photo-type">Skanning</span></button>`).join('')}</div>`
    : '';
  const doi = f.set.doi ? ` <a href="https://doi.org/${esc(f.set.doi)}" target="_blank" rel="noopener">doi:${esc(f.set.doi)}</a>` : '';
  out.innerHTML = `<section class="media-group"><h4 class="media-title">3D-skanning</h4>
    <p class="fine">${intro}</p>${warn}
    <div class="m3d-list-wrap"><ul class="m3d-list">${rows}</ul>${more}</div>
    ${imgs}
    <p class="fine">${esc(credit3d(f))}${doi}</p></section>`;
}

function open3d(b) {
  const p = findPlace(b.dataset.id);
  const f = find3d(p);
  const m = f && f.models[Number(b.dataset.i)];
  if (!m) return;
  openModel({ ...m, title: p.rune && p.rune.signum ? p.rune.signum : p.name, credit: credit3d(f), site: m.kind === 'stl' ? stoneSite(p) : null });
}

/** Var och när stenen restes, för "I landskapet": fyndplatsen och mitten av dateringen. */
function stoneSite(p) {
  const r = p.rune;
  const at = (r && (r.foundAt || r.currentAt)) || (Number.isFinite(p.lat) ? { lat: p.lat, lon: p.lon } : null);
  if (!at) return null;
  const bp = r ? runeBp(r) : null;
  const moved = !!(r && r.foundAt && r.currentAt && approxDistanceM(r.foundAt, r.currentAt) > 200);
  return {
    lat: at.lat,
    lon: at.lon,
    bp: bp != null && bp > 0 ? bp : null,
    yearText: r && r.from != null && r.to != null ? runeMidText(r) : null,
    span: r ? runeSpanText(r) : null,
    moved,
  };
}

/** Mitten av dateringen som text, t.ex. "ca 998 e.Kr." (vattennivån hämtas för närmaste hundratal). */
function runeMidText(r) {
  const y = Math.round((r.from + r.to) / 2);
  return y > 0 ? `ca ${y} e.Kr.` : `ca ${1 - y} f.Kr.`;
}


/* ── Riktning på kartan ──────────────────────────────────────────────── */

onHeading((h) => {
  if (map) map.setHeading(h);
  sonarTick();
});
// Försök starta kompassen direkt (Android/dator). iOS kräver ett tryck och
// svarar nej här – då startas den i stället av Min plats, Följ mig eller Ljud.
startCompass().catch(() => {});

/* ── Ljudspårning (handsfree) ───────────────────────────────────────── */

async function toggleSonar() {
  if (state.sonarOn) {
    state.sonar.stop();
    clearInterval(state.sonarIv);
    state.sonarOn = false;
    renderCtx();
    return;
  }
  state.sonar = state.sonar || new Sonar();
  try {
    await state.sonar.start();
  } catch (e) {
    alert(String((e && e.message) || e));
    return;
  }
  state.sonarOn = true;
  state.sonarText = '';
  state.sonarStart = Date.now();
  if (!isLive()) useMyPlace();
  if (!state.follow) startFollow();
  renderCtx();
  sonarTick();
  // GPS:en rapporterar sällan när man står still – räkna om målet regelbundet ändå
  clearInterval(state.sonarIv);
  state.sonarIv = setInterval(sonarTick, 2000);
}

let sonarElevFor = null;
let sonarElevTxt = '';

/** Närmaste lämning från din riktiga position (eller den du pekat ut), till ljudet. */
function sonarTick() {
  if (!state.sonarOn || !state.sonar) return;
  const g = state.gps && state.gps.point;
  if (!g) { setSonarText('Ljud: väntar på GPS …'); return; }
  let best = null;
  if (state.focus && state.focus.place && Number.isFinite(state.focus.place.lat)) {
    best = { p: state.focus.place, d: approxDistanceM(g, state.focus.place) };
  } else if (state.places && state.places.places) {
    for (const p of state.places.places) {
      if (p.type === 'ovrig' || !Number.isFinite(p.lat)) continue;
      const d = approxDistanceM(g, p);
      if (!best || d < best.d) best = { p, d };
    }
  }
  if (!best) {
    state.sonar.update(null);
    setSonarText(state.places ? 'Ljud: inga lämningar inom 1 km – ett dovt ljud var femte sekund betyder att ljudet är på.' : 'Ljud: letar lämningar …');
    return;
  }
  const brg = bearingDeg(g.lon, g.lat, best.p.lon, best.p.lat);
  const h = getHeading();
  state.sonar.update({ id: best.p.id, distanceM: best.d, rel: h == null ? null : brg - h });
  const key = `${best.p.id}`;
  if (sonarElevFor !== key) {
    sonarElevFor = key;
    sonarElevTxt = '';
    Promise.all([heightAt(g.lat, g.lon), heightAt(best.p.lat, best.p.lon)])
      .then(([a, b]) => { if (sonarElevFor === key) { sonarElevTxt = elevText(b - a); sonarTick(); } })
      .catch(() => {});
  }
  const name = best.p.name || best.p.typeLabel || 'Lämning';
  const dist = best.d < 10 ? 'du är framme' : `${fmtDist(best.d)} åt ${compassWord(brg)}`;
  setSonarText(`Ljud: ${name} · ${dist}${sonarElevTxt ? ` · ${sonarElevTxt}` : ''}`);
}

function setSonarText(t) {
  // de första sekunderna: påminn om ljudlöst läge, som tystar ljudet
  if (state.sonarStart && Date.now() - state.sonarStart < 8000) t += ' Hörs inget? Kolla att telefonen inte står på ljudlöst.';
  if (t === state.sonarText) return;
  state.sonarText = t;
  const el = document.getElementById('sonar-text');
  if (el) el.textContent = t;
}

/* ── Höjd: ligger lämningen högre eller lägre än du? ─────────────────── */

let elevSeq = 0;

async function fillElevations() {
  const ref = state.point;
  if (!ref) return;
  const seq = ++elevSeq;
  const key = `${ref.lat.toFixed(5)},${ref.lon.toFixed(5)}`;
  let h0;
  try { h0 = await heightAt(ref.lat, ref.lon); } catch { return; }
  const lis = [...document.querySelectorAll('li.place')].slice(0, 60);
  for (const li of lis) {
    if (seq !== elevSeq) return;
    if (li.dataset.elevKey === key) continue;
    const p = findPlace(li.dataset.id);
    const meta = li.querySelector('.place-meta');
    if (!p || !meta || !Number.isFinite(p.lat)) continue;
    let h1;
    try { h1 = await heightAt(p.lat, p.lon); } catch { continue; }
    if (seq !== elevSeq) return;
    const t = elevText(h1 - h0);
    if (!t) continue;
    const who = isLive() ? 'du' : 'vald plats';
    const txt = t.startsWith('ungefär') ? `${t} som ${who}` : `${t} än ${who}`;
    let span = meta.querySelector('.place-elev');
    if (!span) {
      span = document.createElement('span');
      span.className = 'place-elev';
      meta.appendChild(span);
    }
    span.textContent = ` · ${txt}`;
    span.title = 'Ur en grov höjdmodell (10–30 m) – små skillnader är osäkra';
    li.dataset.elevKey = key;
  }
}
