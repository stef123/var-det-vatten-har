/*
 * sw.js — Service worker för PWA-installbarhet (app shell, network-first).
 *
 * Network-first: nya versioner av appen når användaren direkt när nätet
 * finns; cachen används som reserv offline. (Cache-first gjorde att ändringar
 * fastnade tills CACHE_NAME byttes.)
 *
 * Endast appens statiska filer cachas. SGU:s API (annan origin) cachas
 * medvetet INTE här — datan bör vara någorlunda aktuell och API-svaren
 * hanteras av minnescachen i sguClient.js.
 */

const CACHE_NAME = 'vatten-har-v10';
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
  './js/shoredating.js', './js/pollen.js', './js/diorama.js', './data/pollen-se.json',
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
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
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
