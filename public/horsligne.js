/* mes-evenements — offline mode (phone only).
   When the PC does not respond:
   - the journal is read from the last copy kept on the phone;
   - each modification is applied to the screen right away and put in a
     queue, sent in order as soon as the PC responds again;
   - if an element changed on the PC in the meantime, nothing is overwritten:
     both versions are shown and you choose.
   On the PC (127.0.0.1), this module does nothing.
   Data kept on the phone: localStorage (keys « me.hl.* »),
   ENCRYPTED (AES-GCM 256) with a key derived from a passphrase asked at
   opening (PBKDF2-SHA-256, 600 000 iterations). The passphrase is never
   stored; the key lives only in memory, while the app is open.
   The same derivation gives a « token » (distinct from the key) that the PC
   requires before delivering any data: see server.js, « passphrase ».
   Erased if the device is disconnected from Réglages on the PC. */
'use strict';

const offline = {
  // on the PC, inactive (forceable for testing: localStorage « me.hl.forcer » = 1)
  active: !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(location.hostname) || localStorage.getItem('me.hl.forcer') === '1',
  online: true,
  sending: null,              // send in progress (only one queue at a time)
  results: new Map(),         // server response per sent operation
  cacheRequested: false,
  key: null,                  // AES key (non-exportable), in memory only
  token: null,                // proof of the passphrase for the PC, in memory only
  refusal: '',                // message if the PC refuses the passphrase
  mem: null,                  // decrypted data; null = locked
  writeChain: Promise.resolve(),
  backgroundedAt: 0,          // moment when the app went to the background
};
const CRYPTO_KEYS = { salt: 'me.hl.sel', verifier: 'me.hl.verif' };
const KDF_ITERATIONS = 600000;
const RELOCK_DELAY_MS = 5 * 60 * 1000;   // relock after 5 min in background
const MIN_PASSPHRASE_LEN = 8;
// localStorage keys and the schemas of their values are compatibility
// boundaries (existing phones): do not rename.
const STORAGE_KEYS = { journal: 'me.hl.journal', file: 'me.hl.file', conflits: 'me.hl.conflits', contexte: 'me.hl.contexte' };
const COLLECTION_RE = /^\/api\/(events|persons|seances|chapitres|humeurs)(?:\/([\w-]+))?$/;
const ID_PREFIXES = { events: 'ev', persons: 'pers', seances: 'sea', chapitres: 'chap', humeurs: 'hum' };
const TYPE_LABELS = { events: translate('Événement'), persons: translate('Personne'), seances: translate('Séance'), chapitres: translate('Chapitre'), humeurs: translate('Humeur') };

class OfflineError extends Error {}

// ---------- encrypted storage ----------
// Data is read in memory (decrypted at unlock) and each write is
// re-encrypted to localStorage, in order.
function olRead(k, def) {
  const v = offline.mem?.[k];
  return v === undefined ? def : structuredClone(v);
}
function olWrite(k, v) {
  if (!offline.mem) return Promise.resolve();
  offline.mem[k] = structuredClone(v);
  const key = offline.key;
  offline.writeChain = offline.writeChain.then(async () => {
    if (!key || offline.key !== key || !offline.mem || offline.mem[k] === undefined) return;
    localStorage.setItem(k, await olEncrypt(offline.mem[k], key));
  }).catch((e) => console.error('chiffrement', e));
  return offline.writeChain;
}

function b64(buf) {
  const o = new Uint8Array(buf); let s = '';
  for (let i = 0; i < o.length; i += 0x8000) s += String.fromCharCode.apply(null, o.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

// 512 bits: the first 256 make the encryption key, the next 256 the
// token sent to the PC (one cannot be recovered from the other).
async function olDerive(passphrase, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: salt, iterations: KDF_ITERATIONS, hash: 'SHA-256' }, base, 512));
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const token = b64(bits.slice(32));
  bits.fill(0);
  return { key, token };
}
async function olEncrypt(obj, key = offline.key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return 'v1:' + b64(iv) + ':' + b64(ct);
}
async function olDecrypt(text, key = offline.key) {
  const [v, iv, ct] = text.split(':');
  if (v !== 'v1') throw new Error('format inconnu');
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct));
  return JSON.parse(new TextDecoder().decode(plaintext));
}

// Loads data into memory; old unencrypted copies are encrypted on the fly.
async function olLoadMemory() {
  offline.mem = {};
  for (const k of Object.values(STORAGE_KEYS)) {
    const raw = localStorage.getItem(k);
    if (!raw) continue;
    if (raw.startsWith('v1:')) {
      try { offline.mem[k] = await olDecrypt(raw); } catch { localStorage.removeItem(k); }
    } else {
      try { olWrite(k, JSON.parse(raw)); } catch { localStorage.removeItem(k); }
    }
  }
  await offline.writeChain;
}

async function olCreatePassphrase(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  ({ key: offline.key, token: offline.token } = await olDerive(passphrase, salt));
  localStorage.setItem(CRYPTO_KEYS.salt, b64(salt));
  localStorage.setItem(CRYPTO_KEYS.verifier, await olEncrypt('mes-evenements'));
  await olLoadMemory();
}

async function olOpenWith(passphrase) {
  const { key, token } = await olDerive(passphrase, fromB64(localStorage.getItem(CRYPTO_KEYS.salt)));
  try { await olDecrypt(localStorage.getItem(CRYPTO_KEYS.verifier), key); } catch { return false; }
  offline.key = key; offline.token = token;
  await olLoadMemory();
  return true;
}

function olWipeAll() {
  for (const k of [...Object.values(STORAGE_KEYS), ...Object.values(CRYPTO_KEYS)]) localStorage.removeItem(k);
  offline.key = null; offline.mem = null; offline.token = null;
}
function olQueue() { return olRead(STORAGE_KEYS.file, []); }
function olConflicts() { return olRead(STORAGE_KEYS.conflits, []); }

function olNewId(coll) {
  const o = new Uint8Array(6); crypto.getRandomValues(o);
  return ID_PREFIXES[coll] + '-' + [...o].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------- network ----------
// Opens a session with the PC using the token derived from the passphrase.
// Returns a status code: 'ok', 'verrouille', 'horsligne' or 'refus'
// (protocol strings, byte-identical to the original: do not translate).
async function olOpenSession() {
  if (!offline.token) return 'verrouille';
  let r;
  try {
    r = await fetch('/api/acces/deverrouiller', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jeton: offline.token }), signal: AbortSignal.timeout(6000) });
  } catch { return 'horsligne'; }
  if ([502, 503, 504].includes(r.status)) return 'horsligne';
  if (r.status === 401) { await olForget(); location.reload(); return 'refus'; }
  if (r.ok) { if (offline.refusal) { offline.refusal = ''; olUpdateIndicator(); } return 'ok'; }
  const err = (await r.json().catch(() => ({}))).error || r.statusText;
  offline.refusal = r.status === 403
    ? translate('Le PC connaît une autre phrase pour ce téléphone : retirez-le dans Réglages sur le PC puis reliez-le à nouveau.')
    : translate('Le PC refuse la phrase : {{error}}', { error: err });
  return 'refus';
}
function olCloseSession() {
  try { navigator.sendBeacon('/api/acces/verrouiller'); } catch { /* nothing */ }
}

async function olFetch(method, path, body, headers = {}, alreadyRetried = false) {
  const opt = { method, headers: { ...headers }, signal: AbortSignal.timeout(method === 'GET' ? 6000 : 8000) };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, opt); } catch (e) { throw new OfflineError(e.message); }
  // PC on but application stopped: Tailscale answers 502
  if ([502, 503, 504].includes(r.status)) throw new OfflineError('serveur indisponible');
  if (r.status === 401) { await olForget(); location.reload(); throw new Error(translate('appareil non autorisé')); }
  if (r.status === 423 && !alreadyRetried) {
    // no (or expired) session: open one with the token, then retry
    const s = await olOpenSession();
    if (s === 'ok') return olFetch(method, path, body, headers, true);
    if (s === 'verrouille') throw new Error(translate('journal verrouillé'));
    throw new OfflineError(s);
  }
  return r;
}

function olMarkOnline(online) {
  const before = offline.online;
  offline.online = online;
  if (before && !online && !offline.refusal) toast(translate('Le PC ne répond pas : vos modifications sont gardées sur ce téléphone.'));
  olUpdateIndicator();
}

// ---------- entry point called by api() ----------
function olStorable(method, path) {
  return method !== 'GET' && (COLLECTION_RE.test(path) || (path === '/api/reglages' && method === 'PUT'));
}

async function apiOffline(method, path, body) {
  if (!offline.mem) throw new Error(translate('journal verrouillé'));
  if (method === 'GET' && path === '/api/journal') return olLoadJournal();

  if (!olStorable(method, path)) {
    // ancillary reads, AI, backups, access: only with the PC
    try {
      const r = await olFetch(method, path, body);
      olMarkOnline(true);
      if (!r.ok) throw new Error(translate((await r.json().catch(() => ({}))).error || r.statusText));
      const data = await r.json();
      if (path === '/api/contexte') olWrite(STORAGE_KEYS.contexte, data);
      if (method !== 'GET') flashSaved();
      return data;
    } catch (e) {
      if (!(e instanceof OfflineError)) throw e;
      olMarkOnline(false);
      if (path === '/api/contexte') return olRead(STORAGE_KEYS.contexte, { local: false });
      throw new Error(translate('Indisponible hors ligne : le PC ne répond pas.'));
    }
  }

  // Journal modification: applied to the local copy, then sent.
  // NOTE: queued ops are persisted in localStorage (me.hl.file); their keys
  // (n, method, path, body, base) are a compatibility boundary.
  const [, coll, id] = path.match(COLLECTION_RE) || [];
  if (method === 'POST' && coll && !id && body && !body.id) body = { ...body, id: olNewId(coll) };
  const j = olRead(STORAGE_KEYS.journal, null) || structuredClone(state.journal);
  const op = { n: Date.now() + '-' + Math.random().toString(36).slice(2, 8), method, path, body };
  if (coll && id && coll !== 'humeurs') {
    // version seen by the phone: used by the server to detect a change made on the PC
    op.base = (j[coll] || []).find(x => x.id === id)?.modifieLe || '-';
  }
  const localResult = olApply(j, op);   // throws if the element does not exist
  olWrite(STORAGE_KEYS.journal, j);
  const queue = olQueue(); queue.push(op); olWrite(STORAGE_KEYS.file, queue);

  await olSend();
  if (offline.results.has(op.n)) {
    const r = offline.results.get(op.n); offline.results.delete(op.n);
    flashSaved();
    return r;
  }
  olUpdateIndicator();
  return localResult;
}

// same logic as the server (server.js, generic CRUD and settings)
function olApply(j, op) {
  if (op.path === '/api/reglages') {
    const body = structuredClone(op.body || {});
    delete body.acces;
    if (body.ia) delete body.ia.mode;
    j.reglages = j.reglages || {};
    for (const [k, v] of Object.entries(body)) {
      j.reglages[k] = v && typeof v === 'object' && !Array.isArray(v) ? Object.assign({}, j.reglages[k], v) : v;
    }
    return j.reglages;
  }
  const [, coll, id] = op.path.match(COLLECTION_RE);
  const list = j[coll] || (j[coll] = []);
  if (op.method === 'POST' && !id) {
    const body = structuredClone(op.body || {});
    if (coll === 'humeurs' && body.date) {
      const i = list.findIndex(h => h.date === body.date);
      if (i !== -1) { list[i] = Object.assign({}, body, { id: list[i].id, modifieLe: list[i].modifieLe }); return list[i]; }
    }
    const existing = list.find(e => e.id === body.id);
    if (existing) return existing;
    delete body.modifieLe;
    const obj = Object.assign(coll === 'persons' ? { alias: '', note: '' } : {}, body);
    if (coll === 'events' && !obj.creeLe) obj.creeLe = new Date().toISOString();
    list.push(obj);
    return obj;
  }
  const idx = list.findIndex(e => e.id === id);
  if (idx === -1) {
    if (op.method === 'DELETE') return { ok: true };
    throw new Error(translate('élément introuvable'));
  }
  if (op.method === 'PUT') {
    // we keep the modification date known to the server (see op.base)
    list[idx] = Object.assign({}, structuredClone(op.body), { id, modifieLe: list[idx].modifieLe });
    return list[idx];
  }
  if (op.method === 'DELETE') { list.splice(idx, 1); return { ok: true }; }
  throw new Error('opération inconnue');
}

// ---------- journal reading ----------
async function olLoadJournal() {
  if (olQueue().length) await olSend();
  if (!olQueue().length) {
    try {
      const r = await olFetch('GET', '/api/journal');
      if (!r.ok) throw new Error(translate((await r.json().catch(() => ({}))).error || r.statusText));
      const j = await r.json();
      olWrite(STORAGE_KEYS.journal, j);
      olMarkOnline(true);
      olPrepareOffline();
      return j;
    } catch (e) {
      if (!(e instanceof OfflineError)) throw e;
      olMarkOnline(false);
    }
  }
  const j = olRead(STORAGE_KEYS.journal, null);
  if (!j) throw new Error(offline.refusal || translate('le PC ne répond pas et aucune copie du journal n’est encore sur ce téléphone'));
  return j;
}

// ---------- queue sending ----------
const opKey = (op) => { const m = op.path.match(COLLECTION_RE); return m && m[2] ? m[1] + '/' + m[2] : null; };
function canonical(o) {
  if (Array.isArray(o)) return '[' + o.map(canonical).join(',') + ']';
  if (o && typeof o === 'object') return '{' + Object.keys(o).filter(k => k !== 'modifieLe' && o[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonical(o[k])).join(',') + '}';
  return JSON.stringify(o);
}

function olSend() {
  offline.sending = (offline.sending || Promise.resolve()).then(olSendQueue, olSendQueue);
  return offline.sending;
}

async function olSendQueue() {
  let sent = 0;
  for (;;) {
    const op = olQueue()[0];
    if (!op) break;
    const key = opKey(op);
    const existingConflict = key && olConflicts().find(c => c.cle === key);
    if (existingConflict) {
      // the element already awaits your choice: this modification joins the phone's version
      olAddConflict(op, existingConflict.actuel);
      olDequeue(op);
      continue;
    }
    let r;
    try {
      r = await olFetch(op.method, op.path, op.body, op.base !== undefined ? { 'X-Base-Modif': op.base } : {});
    } catch (e) {
      if (e instanceof OfflineError) { olMarkOnline(false); break; }
      throw e;
    }
    olMarkOnline(true);
    const data = await r.json().catch(() => ({}));
    if (r.ok || (r.status === 404 && op.method === 'DELETE')) {
      olSucceeded(op, r.ok ? data : { ok: true });
    } else if (r.status === 409 && op.method === 'PUT' && canonical(data.actuel) === canonical({ ...op.body, id: data.actuel?.id })) {
      olSucceeded(op, data.actuel);   // replayed send: the modification had already gone through
    } else if (r.status === 409 || (r.status === 404 && op.method === 'PUT')) {
      olAddConflict(op, r.status === 409 ? data.actuel : null);
      olDequeue(op);
      continue;
    } else if (r.status >= 500) {
      break;   // we will retry later
    } else {
      toast(translate('Une modification n’a pas pu être enregistrée : {{error}}', { error: data.error || r.status }));
      olDequeue(op);
      continue;
    }
    sent++;
  }
  olUpdateIndicator();
  return sent;
}

function olDequeue(op) {
  const queue = olQueue().filter(o => o.n !== op.n);
  olWrite(STORAGE_KEYS.file, queue);
  return true;
}

function olSucceeded(op, result) {
  offline.results.set(op.n, result);
  olDequeue(op);
  // the local copy takes the server's version (with its modification date)
  const m = op.path.match(COLLECTION_RE);
  const j = olRead(STORAGE_KEYS.journal, null);
  if (m && j && result && result.id && result.modifieLe) {
    const list = j[m[1]] || [];
    const i = list.findIndex(x => x.id === result.id);
    if (i !== -1 && !olQueue().some(o => opKey(o) === m[1] + '/' + result.id)) list[i] = result;
    else if (i !== -1) list[i].modifieLe = result.modifieLe;
    olWrite(STORAGE_KEYS.journal, j);
  }
  // subsequent modifications of the same element start from the new version
  const key = opKey(op);
  if (key && result && result.modifieLe) {
    const queue = olQueue();
    for (const o of queue) if (opKey(o) === key && o.base !== undefined) o.base = result.modifieLe;
    olWrite(STORAGE_KEYS.file, queue);
  }
}

// ---------- background synchronization ----------
async function olSync() {
  if (!offline.active || !offline.mem) return;
  const wasOffline = !offline.online;
  const sent = await olSend().catch(() => 0);
  if (sent || wasOffline) {
    try { await reload(); } catch { return; }
    if (offline.online) {
      if (drawerEl.hidden) refresh();
      if (wasOffline) toast(sent ? translate('PC de nouveau joignable : modifications envoyées.') : translate('PC de nouveau joignable.'));
    }
  }
  olUpdateIndicator();
}

function olPrepareOffline() {
  if (offline.cacheRequested || !('serviceWorker' in navigator) || !isSecureContext) return;
  offline.cacheRequested = true;
  navigator.serviceWorker.ready.then(reg => reg.active?.postMessage({ type: 'mettre-en-cache' })).catch(() => {});
}

// device disconnected from the PC: we erase everything kept here
async function olForget() {
  olWipeAll();
  try {
    if ('serviceWorker' in navigator) {
      for (const reg of await navigator.serviceWorker.getRegistrations()) { reg.active?.postMessage({ type: 'oublier' }); await reg.unregister(); }
    }
    if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
  } catch { /* nothing */ }
}

// ---------- indicator ----------
let olBar = null;
function olUpdateIndicator() {
  if (!offline.active) return;
  if (!olBar) {
    olBar = document.createElement('div');
    olBar.id = 'hl-etat';
    olBar.setAttribute('role', 'status');
    document.querySelector('header').after(olBar);
  }
  if (!offline.mem) { olBar.hidden = true; return; }
  const n = olQueue().length, c = olConflicts().length;
  let text = '', button = '';
  if (offline.refusal) {
    text = offline.refusal + (n ? ' ' + (n > 1
      ? translate('{{count}} modifications gardées sur ce téléphone.', { count: n })
      : translate('{{count}} modification gardée sur ce téléphone.', { count: n })) : '');
  } else if (c) {
    text = c > 1
      ? translate('{{count}} modifications à vérifier : l’élément a aussi changé sur le PC.', { count: c })
      : translate('{{count}} modification à vérifier : l’élément a aussi changé sur le PC.', { count: c });
    button = `<button type="button" data-hl="conflits">${esc(translate('Voir'))}</button>`;
  } else if (!offline.online) {
    text = n ? (n > 1
      ? translate('Hors ligne — {{count}} modifications gardées sur ce téléphone, envoyées dès que le PC répondra.', { count: n })
      : translate('Hors ligne — {{count}} modification gardée sur ce téléphone, envoyée dès que le PC répondra.', { count: n }))
      : translate('Hors ligne — dernière copie du journal. Vos modifications seront gardées sur ce téléphone.');
  } else if (n) {
    text = n > 1
      ? translate('{{count}} modifications en attente d’envoi.', { count: n })
      : translate('{{count}} modification en attente d’envoi.', { count: n });
    button = `<button type="button" data-hl="reessayer">${esc(translate('Réessayer'))}</button>`;
  }
  olBar.hidden = !text;
  olBar.className = (c || offline.refusal) ? 'conflit' : (!offline.online ? 'hors-ligne' : '');
  olBar.innerHTML = text ? `<span>${esc(text)}</span>${button}` : '';
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('#hl-etat [data-hl]');
  if (!b) return;
  if (b.dataset.hl === 'conflits') olShowConflicts();
  if (b.dataset.hl === 'reessayer') olSync();
});

// ---------- conflicts ----------
// NOTE: conflict entries are persisted in localStorage (me.hl.conflits);
// their keys (cle, op, actuel, quand) are a compatibility boundary.
function olAddConflict(op, current) {
  const key = opKey(op);
  const list = olConflicts();
  const i = list.findIndex(c => c.cle === key);
  const c = { cle: key, op, actuel: current, quand: new Date().toISOString() };
  if (i === -1) list.push(c); else list[i] = { ...list[i], op };
  olWrite(STORAGE_KEYS.conflits, list);
}

function olLabel(o) {
  if (!o) return '';
  return o.titre || o.nom || (o.date ? fmtPretty(o.date) : '') || o.id;
}
function olDisplayValue(v) {
  if (v === undefined || v === null || v === '') return '—';
  let s;
  if (typeof v === 'string') s = v;
  else if (Array.isArray(v)) s = v.map(x => typeof x === 'object' ? (x.nom ? x.nom + (x.intensite ? ' ' + x.intensite : '') : (x.label || x.valeur || JSON.stringify(x))) : x).join(', ');
  else if (typeof v === 'object') s = v.label || v.valeur || JSON.stringify(v);
  else s = String(v);
  return s.length > 140 ? s.slice(0, 140) + '…' : s;
}

function olShowConflicts() {
  let dlg = document.getElementById('hl-conflits');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'hl-conflits';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-choix]');
      if (b) { await olResolve(b.dataset.cle, b.dataset.choix); }
      else if (e.target.closest('[data-fermer]')) dlg.close();
    });
  }
  const list = olConflicts();
  if (!list.length) { dlg.open && dlg.close(); return; }
  dlg.innerHTML = `<div class="hl-tete"><h2>${esc(translate('Modifications à vérifier'))}</h2><button type="button" class="bouton-icone" data-fermer aria-label="${esc(translate('Fermer'))}">✕</button></div>
    <p class="muted">${esc(translate('Ces éléments ont été modifiés sur ce téléphone pendant que le PC était injoignable, et aussi sur le PC entre-temps. Choisissez la version à garder.'))}</p>
    ${list.map(c => {
      const [coll] = c.cle.split('/');
      const phone = c.op.method === 'DELETE' ? null : c.op.body;
      const pc = c.actuel;
      let detail;
      if (!phone) detail = `<p>${esc(translate('Sur ce téléphone :'))} <b>${esc(translate('supprimé'))}</b>. ${esc(translate('Sur le PC : modifié depuis.'))}</p>`;
      else if (!pc) detail = `<p>${esc(translate('Sur le PC :'))} <b>${esc(translate('supprimé'))}</b>. ${esc(translate('Sur ce téléphone : modifié.'))}</p>`;
      else {
        const keys = [...new Set([...Object.keys(phone), ...Object.keys(pc)])].filter(k => !['id', 'modifieLe', 'creeLe'].includes(k) && canonical(phone[k]) !== canonical(pc[k]));
        detail = keys.length ? `<table class="hl-diff"><thead><tr><th></th><th>${esc(translate('Téléphone'))}</th><th>${esc(translate('PC'))}</th></tr></thead><tbody>${keys.map(k => `<tr><th>${esc(k)}</th><td>${esc(olDisplayValue(phone[k]))}</td><td>${esc(olDisplayValue(pc[k]))}</td></tr>`).join('')}</tbody></table>`
          : `<p class="muted">${esc(translate('Les deux versions sont identiques.'))}</p>`;
      }
      return `<section class="hl-conflit"><h3>${esc(translate('{{type}} : {{label}}', { type: TYPE_LABELS[coll] || coll, label: olLabel(phone || pc) }))}</h3>${detail}
        <div class="hl-choix">
          <button type="button" data-cle="${esc(c.cle)}" data-choix="telephone">${esc(translate('Garder celle du téléphone'))}</button>
          <button type="button" data-cle="${esc(c.cle)}" data-choix="pc">${esc(translate('Garder celle du PC'))}</button>
        </div></section>`;
    }).join('')}`;
  if (!dlg.open) dlg.showModal();
}

async function olResolve(key, choice) {
  const list = olConflicts();
  const c = list.find(x => x.cle === key);
  olWrite(STORAGE_KEYS.conflits, list.filter(x => x.cle !== key));
  if (c && choice === 'telephone') {
    const [coll, id] = key.split('/');
    const base = c.actuel ? (c.actuel.modifieLe || '-') : undefined;
    let op;
    if (c.op.method === 'DELETE') op = c.actuel ? { method: 'DELETE', path: c.op.path, base } : null;
    else if (c.actuel) op = { method: 'PUT', path: c.op.path, body: c.op.body, base };
    else op = { method: 'POST', path: '/api/' + coll, body: { ...c.op.body, id } };  // deleted on the PC: we recreate it
    if (op) {
      op.n = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      const queue = olQueue(); queue.push(op); olWrite(STORAGE_KEYS.file, queue);
    }
  }
  await olSend().catch(() => 0);
  try { await reload(); if (drawerEl.hidden) refresh(); } catch { /* offline */ }
  olShowConflicts();
  olUpdateIndicator();
}

// ---------- locking ----------
// Called by start() before any reading: resolves once the key is obtained.
function olUnlock() {
  // a session left open (reload, other tab) must not exempt from the
  // passphrase: we close it first
  const closing = fetch('/api/acces/verrouiller', { method: 'POST', signal: AbortSignal.timeout(4000) }).catch(() => {});
  return new Promise((resolve) => {
    document.body.classList.add('hl-verrouille');
    const el = document.createElement('div');
    el.id = 'hl-verrou';
    document.body.appendChild(el);
    if (!window.isSecureContext || !crypto.subtle) {
      // browser encryption only exists in HTTPS: http://…:4327 address for example
      el.innerHTML = `<div class="hl-carte"><div class="hl-cadenas" aria-hidden="true">🔒</div><h1>${esc(translate('Adresse non sécurisée'))}</h1>
        <p class="muted">${esc(translate('Le journal chiffré ne s’ouvre que par l’adresse HTTPS de Tailscale (https://…ts.net), pas par une adresse en http://.'))}</p></div>`;
      return;
    }
    const show = (msg = '') => {
      const firstTime = !localStorage.getItem(CRYPTO_KEYS.salt) || !localStorage.getItem(CRYPTO_KEYS.verifier);
      el.innerHTML = `<form class="hl-carte" autocomplete="off">
        <div class="hl-cadenas" aria-hidden="true">🔒</div>
        <h1>${esc(firstTime ? translate('Choisissez une phrase secrète') : translate('Journal verrouillé'))}</h1>
        <p class="muted">${esc(firstTime
          ? translate('Elle chiffre la copie du journal gardée sur ce téléphone. Elle n’est enregistrée nulle part : notez-la ailleurs si besoin. Préférez plusieurs mots (ex. : « tilleul bleu sous la pluie ») à un code court.')
          : translate('Saisissez votre phrase secrète pour ouvrir le journal.'))}</p>
        <input type="password" name="p1" placeholder="${esc(translate('Phrase secrète'))}" required autofocus minlength="${firstTime ? MIN_PASSPHRASE_LEN : 1}" aria-label="${esc(translate('Phrase secrète'))}">
        ${firstTime ? `<input type="password" name="p2" placeholder="${esc(translate('La même, une deuxième fois'))}" required aria-label="${esc(translate('Confirmer la phrase secrète'))}">` : ''}
        <p class="hl-erreur" role="alert">${esc(msg)}</p>
        <button type="submit" class="action">${esc(firstTime ? translate('Chiffrer et ouvrir') : translate('Ouvrir'))}</button>
        ${firstTime ? '' : `<button type="button" class="hl-oubli" data-oubli>${esc(translate('Phrase oubliée ?'))}</button>`}
      </form>`;
      const f = el.querySelector('form');
      f.p1.focus();
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const p1 = f.p1.value;
        if (firstTime) {
          if (p1.length < MIN_PASSPHRASE_LEN) return show(translate('Au moins {{count}} caractères.', { count: MIN_PASSPHRASE_LEN }));
          if (p1 !== f.p2.value) return show(translate('Les deux saisies sont différentes.'));
        }
        const b = f.querySelector('button[type=submit]');
        b.disabled = true; b.textContent = translate('Déverrouillage…');
        try {
          if (firstTime) await olCreatePassphrase(p1);
          else if (!(await olOpenWith(p1))) return show(translate('Phrase incorrecte.'));
        } catch (err) { return show(translate('Erreur : {{error}}', { error: err.message })); }
        await closing;
        await olOpenSession();   // proof of the passphrase to the PC (refusal shown in the banner)
        el.remove();
        document.body.classList.remove('hl-verrouille');
        olUpdateIndicator();
        resolve();
      });
      el.querySelector('[data-oubli]')?.addEventListener('click', () => {
        if (!confirm(translate('Effacer la copie du journal gardée sur ce téléphone et choisir une nouvelle phrase ?\n\nLes modifications pas encore envoyées au PC seront perdues. Le PC connaît l’ancienne phrase : il faudra aussi retirer ce téléphone dans Réglages sur le PC, puis le relier à nouveau avec un code.'))) return;
        olWipeAll();
        show();
      });
    };
    show();
  });
}

// Locks without reloading the page (a form in progress stays under the veil).
async function olLock() {
  if (!offline.mem) return;
  await offline.writeChain;
  olCloseSession();
  offline.key = null; offline.mem = null; offline.token = null;
  state.journal = { persons: [], events: [], seances: [], chapitres: [], humeurs: [], reglages: {} };
  app.innerHTML = '';
  olUpdateIndicator();
  await olUnlock();
  try { await reload(); } catch { /* nothing */ }
  route();
}

// ---------- startup ----------
if (offline.active) {
  if ('serviceWorker' in navigator && isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  window.addEventListener('online', olSync);
  document.addEventListener('visibilitychange', () => {
    // in background: the PC closes the session (the token stays in memory, to return without retyping)
    if (document.visibilityState === 'hidden') { offline.backgroundedAt = Date.now(); if (offline.token) olCloseSession(); return; }
    if (offline.mem && offline.backgroundedAt && Date.now() - offline.backgroundedAt > RELOCK_DELAY_MS) olLock();
    else olSync();
  });
  window.addEventListener('pagehide', () => { if (offline.token) olCloseSession(); });
  setInterval(() => { if (offline.mem && (!offline.online || olQueue().length)) olSync(); }, 20000);
  // lock button in the header
  const lockButton = document.createElement('button');
  lockButton.type = 'button'; lockButton.id = 'hl-bouton-verrou'; lockButton.className = 'bouton-icone';
  lockButton.title = translate('Verrouiller le journal'); lockButton.setAttribute('aria-label', translate('Verrouiller le journal'));
  lockButton.textContent = '🔒';
  lockButton.addEventListener('click', olLock);
  document.getElementById('btn-nouveau')?.before(lockButton);
  document.addEventListener('DOMContentLoaded', olUpdateIndicator);
  setTimeout(olUpdateIndicator, 0);
}
