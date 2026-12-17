/**
 * main.js — Bootstrap: initiera UI och registrera service worker (PWA).
 */

import { init } from './ui.js';

init();

// Service worker kräver en säker kontext (https:// eller localhost).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('sw.js')
      .then(() => console.info('[PWA] Service worker registrerad.'))
      .catch((err) => console.warn('[PWA] Service worker kunde inte registreras:', err));
  });
}
