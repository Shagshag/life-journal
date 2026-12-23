/* mes-evenements — service worker: keeps the interface on the phone so
   that it opens even when the PC is off.
   - Interface (HTML/CSS/JS/icons): network first (to receive updates),
     kept copy if the PC does not respond.
   - Attachments: never kept (they would not be encrypted).
   - The rest of the API is never intercepted: data is handled by
     horsligne.js (journal copy + queue).
   Caching is only done at the page's request, once the device is
   recognized, to never keep the pairing page instead of the app.
   NOTE: message types ('mettre-en-cache', 'oublier') and the cache name are
   a versioned protocol with separately-cached files: do not rename. */
'use strict';

const CACHE = 'me-interface-v6';
const INTERFACE = [
  '/', '/style.css', '/i18n.js', '/app.js', '/frise.js', '/seances.js', '/reglages.js', '/horsligne.js',
  '/manifest.webmanifest', '/icone.svg', '/icone-192.png', '/icone-512.png',
];
const NETWORK_TIMEOUT = 4000; // beyond this, we consider the PC unreachable

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  // old versions (v1 kept attachments in clear)
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('message', (e) => {
  const data = e.data || {};
  if (data.type === 'mettre-en-cache') e.waitUntil(fillCache());
  if (data.type === 'oublier') e.waitUntil(caches.delete(CACHE));
});

async function fillCache() {
  const c = await caches.open(CACHE);
  await Promise.all(INTERFACE.map(async (u) => {
    try {
      const r = await fetch(u, { cache: 'no-store' });
      if (isAppResponse(u, r)) await c.put(u, r);
    } catch { /* PC unreachable: we keep the old copy */ }
  }));
}

// The pairing page is also served as 200: we only keep the real app.
function isAppResponse(url, r) {
  if (!r || !r.ok || r.redirected) return false;
  const type = r.headers.get('content-type') || '';
  if (/\.(js)$/.test(url)) return type.includes('javascript');
  if (/\.(css)$/.test(url)) return type.includes('css');
  return true;
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('délai')), ms))]);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) return;

  const key = req.mode === 'navigate' ? '/' : url.pathname;
  if (req.mode !== 'navigate' && !INTERFACE.includes(key)) return;

  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const r = await withTimeout(fetch(req), NETWORK_TIMEOUT);
      // PC on but application stopped: Tailscale answers 502
      if (r.status >= 500) throw new Error('serveur indisponible');
      return r; // the copy is only refreshed by fillCache(), recognized device

    } catch (err) {
      const cached = await c.match(key);
      if (cached) return cached;
      throw err;
    }
  })());
});
