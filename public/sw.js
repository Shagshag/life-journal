/* mes-evenements — service worker : garde l'interface sur le téléphone pour
   qu'elle s'ouvre même quand le PC est éteint.
   - Interface (HTML/CSS/JS/icônes) : réseau d'abord (pour recevoir les mises à
     jour), copie gardée si le PC ne répond pas.
   - Pièces jointes : jamais gardées (elles ne seraient pas chiffrées).
   - Le reste de l'API n'est jamais intercepté : les données sont gérées par
     horsligne.js (copie du journal + file d'attente).
   La mise en cache n'est faite qu'à la demande de la page, une fois l'appareil
   reconnu, pour ne jamais garder la page d'appairage à la place de l'appli. */
'use strict';

const CACHE = 'me-interface-v2';
const INTERFACE = [
  '/', '/style.css', '/app.js', '/frise.js', '/seances.js', '/reglages.js', '/horsligne.js',
  '/manifest.webmanifest', '/icone.svg', '/icone-192.png', '/icone-512.png',
];
const DELAI_RESEAU = 4000; // au-delà, on considère le PC injoignable

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  // anciennes versions (la v1 gardait les pièces jointes en clair)
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'mettre-en-cache') e.waitUntil(remplirCache());
  if (d.type === 'oublier') e.waitUntil(caches.delete(CACHE));
});

async function remplirCache() {
  const c = await caches.open(CACHE);
  await Promise.all(INTERFACE.map(async (u) => {
    try {
      const r = await fetch(u, { cache: 'no-store' });
      if (reponseAppli(u, r)) await c.put(u, r);
    } catch { /* PC injoignable : on garde l'ancienne copie */ }
  }));
}

// La page d'appairage est aussi servie en 200 : on ne garde que la vraie appli.
function reponseAppli(url, r) {
  if (!r || !r.ok || r.redirected) return false;
  const type = r.headers.get('content-type') || '';
  if (/\.(js)$/.test(url)) return type.includes('javascript');
  if (/\.(css)$/.test(url)) return type.includes('css');
  return true;
}

function avecDelai(promesse, ms) {
  return Promise.race([promesse, new Promise((_, rej) => setTimeout(() => rej(new Error('délai')), ms))]);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) return;

  const cle = req.mode === 'navigate' ? '/' : url.pathname;
  if (req.mode !== 'navigate' && !INTERFACE.includes(cle)) return;

  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const r = await avecDelai(fetch(req), DELAI_RESEAU);
      // PC allumé mais application arrêtée : Tailscale répond 502
      if (r.status >= 500) throw new Error('serveur indisponible');
      return r; // la copie n'est rafraîchie que par remplirCache(), appareil reconnu

    } catch (err) {
      const copie = await c.match(cle);
      if (copie) return copie;
      throw err;
    }
  })());
});
