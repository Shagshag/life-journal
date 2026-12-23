/* mes-evenements — service worker: keeps the interface on the phone so
   that it opens even when the PC is off.
   - Interface (HTML/CSS/JS/icons): network first (to receive updates),
     kept copy if the PC does not respond.
   - Attachments: never kept (they would not be encrypted).
   - The rest of the API is never intercepted: data is handled by
     horsligne.js (journal copy + queue).
   New files are complete and validated in a staging cache before they
   replace the working cache. Old caches are deleted only after promotion.
   NOTE: message types ('mettre-en-cache', 'oublier') and the cache name are
   a versioned protocol with separately-cached files: do not rename. */
'use strict';

const CACHE_VERSION = 11;
const CACHE = 'me-interface-v' + CACHE_VERSION;
const STAGING = CACHE + '-staging';
const BACKUP = CACHE + '-backup';
const PROMOTION_MARKER = '__promotion__';
const INTERFACE = [
  '/', '/style.css', '/i18n.js', '/app.js', '/frise.js', '/seances.js', '/reglages.js', '/horsligne.js',
  '/manifest.webmanifest', '/icone.svg', '/icone-192.png', '/icone-512.png',
];
const NETWORK_TIMEOUT = 4000; // beyond this, we consider the PC unreachable
let cacheMutation = Promise.resolve();

function mutateCache(operation) {
  const result = cacheMutation.then(operation, operation);
  cacheMutation = result.catch(() => {});
  return result;
}

self.addEventListener('install', (event) => event.waitUntil(
  mutateCache(() => fillCache(STAGING)).then(() => self.skipWaiting()),
));

self.addEventListener('activate', (event) => event.waitUntil(mutateCache(async () => {
  await promoteCache(STAGING, CACHE);
  // Delete only older caches owned by this app, after a complete promotion.
  for (const key of await caches.keys()) {
    const match = key.match(/^me-interface-v(\d+)/);
    if (key !== CACHE && match && Number(match[1]) <= CACHE_VERSION) await caches.delete(key);
  }
  await self.clients.claim();
})));

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'mettre-en-cache') {
    event.waitUntil(mutateCache(async () => {
      await fillCache(STAGING);
      await promoteCache(STAGING, CACHE);
      await caches.delete(STAGING);
    }));
  }
  if (data.type === 'oublier') {
    event.waitUntil(mutateCache(async () => {
      await caches.delete(CACHE);
      await caches.delete(STAGING);
      await caches.delete(BACKUP);
    }));
  }
});

async function fillCache(cacheName) {
  const cache = await caches.open(cacheName);
  // Fetch and validate every response before changing the destination cache.
  const responses = await Promise.all(INTERFACE.map(async (url) => {
    const response = await fetchWithTimeout(url, NETWORK_TIMEOUT, { cache: 'no-store' });
    if (!await isAppResponse(url, response)) throw new Error('invalid interface response: ' + url);
    return [url, response];
  }));
  for (const [url, response] of responses) await cache.put(url, response);
  for (const url of INTERFACE) if (!await cache.match(url)) throw new Error('incomplete interface cache: ' + url);
}

async function restorePromotion(targetName) {
  const backupName = targetName + '-backup';
  if (!(await caches.keys()).includes(backupName)) return false;
  const backup = await caches.open(backupName);
  // The marker is written last, so an incomplete backup is never restored.
  if (!await backup.match(PROMOTION_MARKER)) return false;
  const target = await caches.open(targetName);
  for (const url of INTERFACE) {
    const previous = await backup.match(url);
    if (previous) await target.put(url, previous);
    else await target.delete(url);
  }
  await caches.delete(backupName);
  return true;
}

async function promoteCache(sourceName, targetName) {
  const source = await caches.open(sourceName);
  const responses = [];
  for (const url of INTERFACE) {
    const response = await source.match(url);
    if (!response) throw new Error('incomplete staged interface: ' + url);
    responses.push([url, response]);
  }
  await restorePromotion(targetName);
  const target = await caches.open(targetName);
  const backupName = targetName + '-backup';
  await caches.delete(backupName);
  const backup = await caches.open(backupName);
  for (const url of INTERFACE) {
    const previous = await target.match(url);
    if (previous) await backup.put(url, previous);
  }
  await backup.put(PROMOTION_MARKER, responses[0][1].clone());
  try {
    for (const [url, response] of responses) await target.put(url, response);
    for (const url of INTERFACE) if (!await target.match(url)) throw new Error('incomplete working interface: ' + url);
  } catch (error) {
    await restorePromotion(targetName);
    throw error;
  }
  await caches.delete(backupName);
}

// Pairing and closed pages also return 200: only the real app shell is valid.
async function isAppResponse(url, response) {
  if (!response || !response.ok || response.redirected) return false;
  const type = response.headers.get('content-type') || '';
  if (/\.js$/.test(url)) return type.includes('javascript');
  if (/\.css$/.test(url)) return type.includes('css');
  if (url === '/') {
    const html = await response.clone().text();
    return html.includes('<main id="app"') && html.includes('src="app.js"');
  }
  return true;
}

async function fetchWithTimeout(request, ms, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try { return await fetch(request, { ...options, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  const key = request.mode === 'navigate' ? '/' : url.pathname;
  if (request.mode !== 'navigate' && !INTERFACE.includes(key)) return;

  event.respondWith((async () => {
    await mutateCache(() => restorePromotion(CACHE));
    const cache = await caches.open(CACHE);
    try {
      const response = await fetchWithTimeout(request, NETWORK_TIMEOUT);
      if (response.status >= 500) throw new Error('serveur indisponible');
      return response;
    } catch (error) {
      const cached = await cache.match(key);
      if (cached) return cached;
      throw error;
    }
  })());
});
