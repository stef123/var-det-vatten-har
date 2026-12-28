/*
 * sw.js — Service worker för PWA-installbarhet (app shell, network-first).
 *
 * Network-first: nya versioner av appen når användaren direkt när nätet
 * finns; cachen används som reserv offline. (Cache-first gjorde att ändringar
 * fastnade tills CACHE_NAME byttes.)
 *
 * Endast appens statiska filer cachas. Svar från SGU, RAÄ och höjdrutor
 * sparas i en separat datacache (se DATA_RULES nedan).
 */

const CACHE_NAME = 'vatten-har-v60';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './js/main.js',
  './js/geo.js',
  './js/proj.js',
  './js/sguClient.js',
  './js/geom.js',
  './js/uncertainty.js',
  './js/camera.js',
  './js/core.js',
  './js/certainty.js',
  './js/vegetation.js',
  './js/heritage.js',
  './js/shoredating.js', './js/pollen.js', './js/shfa.js', './js/forest.js', './js/raaDetail.js', './js/runes.js', './js/nearest.js', './js/soils.js', './js/share.js', './js/snapshot.js', './js/fieldnotes.js', './js/viewer.js', './js/models3d.js', './js/model-viewer.js', './js/mesh-worker.js', './js/stone-scene.js', './js/compass.js', './js/elevation.js', './js/sonar.js', './data/models3d.json', './js/diorama.js', './data/pollen-se.json',
  './fonts/FiraSans-Regular.woff',
  './fonts/FiraSans-Medium.woff',
  './fonts/FiraSans-SemiBold.woff',
  './fonts/Bitter-var.woff',
  './js/ui.js',
  './js/time.js',
  './js/eras.js',
  './js/map.js',
  './icons/icon-192.png',
  './icons/apple-touch-icon.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/favicon-64.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

/*
 * Datacache för externa API:er (överlever appuppdateringar, rensas inte vid
 * versionsbyte). Begränsad i antal poster; äldst sparade tas bort först.
 *   SGU:s modell är statisk          → cache först (frågar bara en gång)
 *   Höjdrutor (Terrarium) är statiska → cache först
 *   RAÄ:s register ändras ibland     → visa sparat, uppdatera i bakgrunden
 */
const DATA_CACHE = 'vatten-har-data-v1';
const DATA_RULES = [
  { test: (u) => u.hostname === 'api.sgu.se', strategy: 'cache-first', max: 240 },
  { test: (u) => u.hostname === 's3.amazonaws.com' && u.pathname.startsWith('/elevation-tiles-prod/'), strategy: 'cache-first', max: 200 },
  { test: (u) => u.hostname === 'pub.raa.se', strategy: 'stale-while-revalidate', max: 80 },
  { test: (u) => u.hostname === 'kulturarvsdata.se', strategy: 'stale-while-revalidate', max: 300 },
];

async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

async function putData(request, response, max) {
  const cache = await caches.open(DATA_CACHE);
  await cache.put(request, response);
  await trim(cache, max);
}

function handleData(event, rule) {
  const { request } = event;
  event.respondWith(
    caches.open(DATA_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached && rule.strategy === 'cache-first') return cached;
      const fresh = fetch(request).then((res) => {
        if (res.ok) event.waitUntil(putData(request, res.clone(), rule.max));
        return res;
      });
      if (cached) {
        event.waitUntil(fresh.catch(() => {}));
        return cached;
      }
      return fresh;
    })
  );
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME && key !== DATA_CACHE).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const rule = DATA_RULES.find((r) => r.test(url));
  if (rule) return handleData(event, rule);
  // Leaflet/proj4 från CDN: stale-while-revalidate, så kartan fungerar vid
  // dålig täckning. (SGU-svar och kartbrickor cachas inte här.)
  if (url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          const fresh = fetch(request)
            .then((res) => {
              if (res.ok || res.type === 'opaque') cache.put(request, res.clone());
              return res;
            })
            .catch(() => cached);
          return cached || fresh;
        })
      )
    );
    return;
  }
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || Response.error()))
  );
});
