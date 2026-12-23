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
  results: new Map(),         // server responses registered by active callers only
  cacheRequested: false,
  key: null,                  // AES key (non-exportable), in memory only
  token: null,                // proof of the passphrase for the PC, in memory only
  refusal: '',                // message if the PC refuses the passphrase
  mem: null,                  // decrypted data; null = locked
  writeChain: Promise.resolve(),
  mutationChain: Promise.resolve(),
  generation: 0,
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
const WORKFLOW_PATHS = new Set(['/api/agenda/reorder', '/api/session-reports']);
const TYPE_LABELS = { events: translate('Événement'), persons: translate('Personne'), seances: translate('Séance'), chapitres: translate('Chapitre'), humeurs: translate('Humeur') };

class OfflineError extends Error {}
class RequestTimeoutError extends OfflineError {}
class AccessRefusedError extends Error {}
class StorageError extends Error {}

// ---------- encrypted storage ----------
// Data is read in memory (decrypted at unlock) and each write is
// re-encrypted to localStorage, in order.
function olRead(k, def) {
  const v = offline.mem?.[k];
  return v === undefined ? def : structuredClone(v);
}
function olRestoreMemory(k, v) {
  if (!offline.mem) return;
  if (v === undefined) delete offline.mem[k];
  else offline.mem[k] = structuredClone(v);
}
// Never nest this lock: use an Unlocked helper inside an existing transaction.
function olSerializeMutation(operation) {
  const run = async () => {
    const value = await operation();
    offline.generation += 1;
    return value;
  };
  const result = offline.mutationChain.then(run, run);
  offline.mutationChain = result.catch(() => {});
  return result;
}

function olWrite(k, v) {
  if (!offline.mem) {
    return Promise.reject(new StorageError(translate('Le stockage sécurisé du téléphone est indisponible.')));
  }
  const snapshot = structuredClone(v);
  offline.mem[k] = snapshot;
  const key = offline.key;
  const write = offline.writeChain.then(async () => {
    if (!key || offline.key !== key || !offline.mem) {
      throw new StorageError(translate('Le stockage sécurisé du téléphone est indisponible.'));
    }
    // Persist this call's snapshot, not a later mutable memory state.
    localStorage.setItem(k, await olEncrypt(snapshot, key));
  });
  // Later writes still run after a failure; callers can await the original
  // promise to receive the error instead of it being swallowed.
  offline.writeChain = write.catch(() => {});
  return write;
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
      let parsed;
      try { parsed = JSON.parse(raw); } catch { localStorage.removeItem(k); continue; }
      await olWrite(k, parsed);
    }
  }
  await offline.writeChain;
  const stored = offline.mem[STORAGE_KEYS.journal];
  if (stored && olQueue().length) await olWrite(STORAGE_KEYS.journal, olReconcileJournal(stored));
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

function olNewId(coll) { return newEntityId(coll); }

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

function olTimeout(method, path) {
  if (path === '/api/ia/completer') return 190000; // local AI can take 180 s
  if (path === '/api/sauvegardes') return 30000;
  if (path.startsWith('/api/sauvegardes/')) return 60000;
  return method === 'GET' ? 6000 : 15000;
}

async function olFetch(method, path, body, headers = {}, alreadyRetried = false) {
  const opt = { method, headers: { ...headers }, signal: AbortSignal.timeout(olTimeout(method, path)) };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, opt); }
  catch (error) {
    if (error?.name === 'TimeoutError') throw new RequestTimeoutError('timeout');
    throw new OfflineError(error.message);
  }
  // PC on but application stopped: Tailscale answers 502/503; 504 is a timeout.
  if (r.status === 504) throw new RequestTimeoutError('timeout');
  if ([502, 503].includes(r.status)) throw new OfflineError('serveur indisponible');
  if (r.status === 401) { await olForget(); location.reload(); throw new Error(translate('appareil non autorisé')); }
  if (r.status === 423 && !alreadyRetried) {
    // no (or expired) session: open one with the token, then retry
    const s = await olOpenSession();
    if (s === 'ok') return olFetch(method, path, body, headers, true);
    if (s === 'verrouille') throw new Error(translate('journal verrouillé'));
    if (s === 'refus') throw new AccessRefusedError(offline.refusal || translate('appareil non autorisé'));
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
  return method !== 'GET' && (COLLECTION_RE.test(path) || WORKFLOW_PATHS.has(path) || (path === '/api/reglages' && method === 'PUT'));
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
      if (path === '/api/contexte') await olWrite(STORAGE_KEYS.contexte, data);
      if (method !== 'GET') flashSaved();
      return data;
    } catch (e) {
      if (e instanceof RequestTimeoutError) {
        olMarkOnline(false);
        throw new Error(translate('Le PC a mis trop de temps à répondre.'));
      }
      if (!(e instanceof OfflineError)) throw e;
      olMarkOnline(false);
      if (path === '/api/contexte') return olRead(STORAGE_KEYS.contexte, { local: false });
      throw new Error(translate('Indisponible hors ligne : le PC ne répond pas.'));
    }
  }

  // Journal modification: applied to the local copy, then sent.
  // NOTE: queued ops are persisted in localStorage (me.hl.file); their keys
  // (n, method, path, body, base) are a compatibility boundary.
  let op;
  let localResult;
  await olSerializeMutation(async () => {
    const [, coll, id] = path.match(COLLECTION_RE) || [];
    if (method === 'POST' && path === '/api/session-reports' && body && !body.id) body = { ...body, id: olNewId('seances') };
    if (method === 'POST' && coll && !id && body && !body.id) body = { ...body, id: olNewId(coll) };
    const previousJournal = olRead(STORAGE_KEYS.journal, null);
    const previousQueue = olQueue();
    const j = previousJournal ? structuredClone(previousJournal) : structuredClone(state.journal);
    op = { n: Date.now() + '-' + Math.random().toString(36).slice(2, 8), method, path, body };
    if (coll && id && coll !== 'humeurs') {
      // version seen by the phone: used by the server to detect a change made on the PC
      op.base = (j[coll] || []).find(x => x.id === id)?.modifieLe || '-';
    }
    localResult = olApply(j, op);   // throws before any durable write
    const queue = [...previousQueue, op];
    let queueStored = false;
    try {
      // Write-ahead: a crash may leave the snapshot behind, never the queue.
      await olWrite(STORAGE_KEYS.file, queue);
      queueStored = true;
      await olWrite(STORAGE_KEYS.journal, j);
    } catch (error) {
      olRestoreMemory(STORAGE_KEYS.journal, previousJournal);
      if (!queueStored) olRestoreMemory(STORAGE_KEYS.file, previousQueue);
      olUpdateIndicator();
      if (queueStored) {
        throw new Error(translate('La modification est gardée dans la file, mais la copie locale n’a pas pu être mise à jour : {{error}}', { error: error.message }));
      }
      throw new Error(translate('Une modification n’a pas pu être enregistrée : {{error}}', { error: error.message }));
    }

    // Register interest only for this active caller; background results are not retained.
    offline.results.set(op.n, null);
  });
  try { await olSend(); }
  catch (error) { offline.results.delete(op.n); throw error; }
  const result = offline.results.get(op.n);
  offline.results.delete(op.n);
  if (result !== null && result !== undefined) {
    flashSaved();
    return result;
  }
  olUpdateIndicator();
  return localResult;
}

function olWorkflowError(message, current, status = 409) {
  const error = new Error(translate(message));
  error.status = status;
  error.current = current;
  return error;
}

function olWorkflowEntities(j, coll, ids, bases) {
  const list = j[coll] || [];
  return ids.map((id) => {
    const entity = list.find((item) => item.id === id);
    if (!entity) throw olWorkflowError('élément introuvable', null, 404);
    if (bases?.[id] !== (entity.modifieLe || '-')) throw olWorkflowError('modifié ailleurs entre-temps', entity);
    return entity;
  });
}

function olApplyReorder(j, body) {
  const ids = body.ids || [];
  const currentIds = (j.events || []).filter((event) => event.aAborder).map((event) => event.id);
  const requested = new Set(ids);
  if (currentIds.length !== ids.length || currentIds.some((id) => !requested.has(id))) {
    throw olWorkflowError('modifié ailleurs entre-temps', null);
  }
  const events = olWorkflowEntities(j, 'events', ids, body.bases);
  events.forEach((event, index) => { event.aAborderOrdre = index; });
  // Local revisions stay unchanged until the server accepts the operation.
  return { ok: true, events };
}

function olApplySessionReport(j, body) {
  j.seances = j.seances || [];
  const existing = body.id && j.seances.find((session) => session.id === body.id);
  if (existing) return { session: existing, events: [], prochaineSeance: j.reglages.prochaineSeance || '' };
  if ((j.reglages?.prochaineSeance || '') !== body.baseProchaineSeance) {
    throw olWorkflowError('modifié ailleurs entre-temps', null);
  }
  const ids = body.evenements || [];
  const events = olWorkflowEntities(j, 'events', ids, body.bases);
  const session = {
    id: body.id || olNewId('seances'), date: body.date, notes: body.notes,
    compris: body.compris, pistes: body.pistes, humeurApres: body.humeurApres,
    evenements: [...ids],
  };
  j.seances.push(session);
  for (const event of events) {
    if (!event.aAborder) continue;
    event.aAborder = false;
    event.aAborderOrdre = null;
  }
  j.reglages = j.reglages || {};
  j.reglages.prochaineSeance = body.prochaineSeance || '';
  return { session, events, prochaineSeance: j.reglages.prochaineSeance };
}

// same logic as the server (server.js, generic CRUD, workflows and settings)
function olApply(j, op) {
  if (op.path === '/api/agenda/reorder') return olApplyReorder(j, op.body);
  if (op.path === '/api/session-reports') return olApplySessionReport(j, op.body);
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

function olReconcileJournal(journal) {
  const reconciled = structuredClone(journal);
  // Queue-first persistence can leave a snapshot one operation behind after a
  // crash. Reapply in order; CRUD and workflow application are idempotent.
  for (const op of olQueue()) {
    try { olApply(reconciled, op); }
    catch { break; } // leave the operation queued for normal conflict handling
  }
  return reconciled;
}

// ---------- journal reading ----------
async function olLoadJournal() {
  if (olQueue().length) await olSend();
  if (!olQueue().length) {
    const generation = offline.generation;
    try {
      const r = await olFetch('GET', '/api/journal');
      if (!r.ok) throw new Error(translate((await r.json().catch(() => ({}))).error || r.statusText));
      const j = await r.json();
      const latest = await olSerializeMutation(async () => {
        if (offline.generation !== generation) return null;
        const value = olQueue().length ? olReconcileJournal(j) : j;
        const previousJournal = olRead(STORAGE_KEYS.journal, null);
        try { await olWrite(STORAGE_KEYS.journal, value); }
        catch (error) { olRestoreMemory(STORAGE_KEYS.journal, previousJournal); throw error; }
        return value;
      });
      // A mutation completed during the request: never write its stale response.
      if (latest === null) return olLoadJournal();
      olMarkOnline(true);
      olPrepareOffline();
      return latest;
    } catch (e) {
      if (!(e instanceof OfflineError)) throw e;
      olMarkOnline(false);
    }
  }
  return olSerializeMutation(async () => {
    const stored = olRead(STORAGE_KEYS.journal, null);
    if (!stored) throw new Error(offline.refusal || translate('le PC ne répond pas et aucune copie du journal n’est encore sur ce téléphone'));
    if (!olQueue().length) return stored;
    const reconciled = olReconcileJournal(stored);
    try { await olWrite(STORAGE_KEYS.journal, reconciled); }
    catch (error) { olRestoreMemory(STORAGE_KEYS.journal, stored); throw error; }
    return reconciled;
  });
}

// ---------- queue sending ----------
const opKey = (op) => {
  if (WORKFLOW_PATHS.has(op.path)) return 'workflow/' + op.n;
  const m = op.path.match(COLLECTION_RE);
  return m && m[2] ? m[1] + '/' + m[2] : null;
};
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
  if (offline.refusal) { olUpdateIndicator(); return 0; }
  // A combined change stays atomic while its conflict awaits a choice.
  if (olConflicts().some((conflict) => String(conflict.cle).startsWith('workflow/'))) { olUpdateIndicator(); return 0; }
  for (;;) {
    const op = olQueue()[0];
    if (!op) break;
    const key = opKey(op);
    const existingConflict = key && olConflicts().find(c => c.cle === key);
    if (existingConflict) {
      // the element already awaits your choice: this modification joins the phone's version
      await olAddConflict(op, existingConflict.actuel);
      await olDequeue(op);
      continue;
    }
    let r;
    try {
      r = await olFetch(op.method, op.path, op.body, op.base !== undefined ? { 'X-Base-Modif': op.base } : {});
    } catch (e) {
      if (e instanceof AccessRefusedError) { olUpdateIndicator(); break; }
      if (e instanceof OfflineError) { olMarkOnline(false); break; }
      throw e;
    }
    olMarkOnline(true);
    const data = await r.json().catch(() => ({}));
    if (r.ok || (r.status === 404 && op.method === 'DELETE')) {
      await olSucceeded(op, r.ok ? data : { ok: true });
    } else if (r.status === 409 && op.method === 'PUT' && canonical(data.actuel) === canonical({ ...op.body, id: data.actuel?.id })) {
      await olSucceeded(op, data.actuel);   // replayed send: the modification had already gone through
    } else if (r.status === 409 || (r.status === 404 && (op.method === 'PUT' || WORKFLOW_PATHS.has(op.path)))) {
      await olAddConflict(op, r.status === 409 ? data.actuel : null);
      await olDequeue(op);
      if (WORKFLOW_PATHS.has(op.path)) break;
      continue;
    } else if (r.status >= 500) {
      break;   // we will retry later
    } else {
      const error = new Error(translate(data.error || r.statusText));
      error.status = r.status;
      error.current = data.actuel;
      let current;
      try { current = await olCurrentJournal(); }
      catch (fetchError) {
        if (fetchError instanceof OfflineError) {
          olMarkOnline(false);
          throw new OfflineError(translate('Indisponible hors ligne : le PC ne répond pas.'));
        }
        throw fetchError;
      }
      // Restore the snapshot before dropping the operation. If either write
      // fails, the operation remains queued for a safe retry.
      await olSerializeMutation(async () => {
        const previousJournal = olRead(STORAGE_KEYS.journal, null);
        try { await olWrite(STORAGE_KEYS.journal, current); }
        catch (writeError) { olRestoreMemory(STORAGE_KEYS.journal, previousJournal); throw writeError; }
        await olDequeueUnlocked(op);
      });
      throw error;
    }
    sent++;
  }
  olUpdateIndicator();
  return sent;
}

async function olDequeueUnlocked(op) {
  const previous = olQueue();
  const queue = previous.filter((pending) => pending.n !== op.n);
  try {
    await olWrite(STORAGE_KEYS.file, queue);
    return true;
  } catch (error) {
    olRestoreMemory(STORAGE_KEYS.file, previous);
    throw error;
  }
}

function olDequeue(op) {
  return olSerializeMutation(() => olDequeueUnlocked(op));
}

function olOperationAffects(op, coll, id) {
  const match = op.path.match(COLLECTION_RE);
  if (match && match[1] === coll) {
    if (match[2]) return match[2] === id;
    if (op.method === 'POST' && op.body?.id === id) return true;
  }
  if (op.path === '/api/agenda/reorder') return coll === 'events' && (op.body.ids || []).includes(id);
  if (op.path === '/api/session-reports') {
    return (coll === 'events' && (op.body.evenements || []).includes(id))
      || (coll === 'seances' && op.body.id === id);
  }
  return false;
}

function olMergeServerEntity(j, queue, coll, entity) {
  if (!entity?.id || !entity.modifieLe) return;
  const list = j[coll] || (j[coll] = []);
  const index = list.findIndex((item) => item.id === entity.id);
  const pending = queue.some((op) => olOperationAffects(op, coll, entity.id));
  if (index === -1) { if (!pending) list.push(structuredClone(entity)); }
  else if (pending) list[index].modifieLe = entity.modifieLe;
  else list[index] = structuredClone(entity);
  for (const op of queue) {
    if (op.base !== undefined && opKey(op) === coll + '/' + entity.id) op.base = entity.modifieLe;
    if (op.body?.bases && Object.prototype.hasOwnProperty.call(op.body.bases, entity.id)) {
      op.body.bases[entity.id] = entity.modifieLe;
    }
  }
}

function olWorkflowSucceeded(op, result, j, queue) {
  if (!j || !result) return false;
  if (op.path === '/api/session-reports') olMergeServerEntity(j, queue, 'seances', result.session);
  for (const event of result.events || []) olMergeServerEntity(j, queue, 'events', event);
  if (op.path === '/api/session-reports') {
    const settingsPending = queue.some((pending) => pending.path === '/api/session-reports'
      || (pending.path === '/api/reglages' && pending.body && 'prochaineSeance' in pending.body));
    if (!settingsPending) {
      j.reglages = j.reglages || {};
      j.reglages.prochaineSeance = result.prochaineSeance || '';
    }
  }
  return true;
}

function olSucceeded(op, result) {
  return olSerializeMutation(async () => {
    const previousJournal = olRead(STORAGE_KEYS.journal, null);
    const previousQueue = olQueue();
    const queue = structuredClone(previousQueue.filter((pending) => pending.n !== op.n));
    const journal = previousJournal ? structuredClone(previousJournal) : null;
    let journalChanged = false;
    if (WORKFLOW_PATHS.has(op.path)) journalChanged = olWorkflowSucceeded(op, result, journal, queue);
    else {
      // Missing entities are reinserted after a PC-snapshot restore.
      const match = op.path.match(COLLECTION_RE);
      if (match && journal && result?.id && result.modifieLe) {
        olMergeServerEntity(journal, queue, match[1], result);
        journalChanged = true;
      }
    }
    let journalStored = false;
    try {
      if (journalChanged) {
        await olWrite(STORAGE_KEYS.journal, journal);
        journalStored = true;
      }
      await olWrite(STORAGE_KEYS.file, queue);
    } catch (error) {
      if (!journalStored) olRestoreMemory(STORAGE_KEYS.journal, previousJournal);
      olRestoreMemory(STORAGE_KEYS.file, previousQueue);
      throw error;
    }
    if (offline.results.has(op.n)) offline.results.set(op.n, result);
  });
}

// ---------- background synchronization ----------
async function olSync(retryRefusal = false) {
  if (!offline.active || !offline.mem) return;
  if (offline.refusal && !retryRefusal) return;
  if (retryRefusal) offline.refusal = '';
  const wasOffline = !offline.online;
  let sent;
  try { sent = await olSend(); }
  catch (error) {
    if (error instanceof OfflineError) olMarkOnline(false);
    else toast(translate('Une modification n’a pas pu être enregistrée : {{error}}', { error: error.message }));
    olUpdateIndicator();
    return;
  }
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
    button = `<button type="button" data-hl="reessayer">${esc(translate('Réessayer'))}</button>`;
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
  if (b.dataset.hl === 'reessayer') olSync(true);
});

// ---------- conflicts ----------
// NOTE: conflict entries are persisted in localStorage (me.hl.conflits);
// their keys (cle, op, actuel, quand) are a compatibility boundary.
function olAddConflict(op, current) {
  return olSerializeMutation(async () => {
    const key = opKey(op);
    const previous = olConflicts();
    const list = structuredClone(previous);
    const i = list.findIndex((conflict) => conflict.cle === key);
    const conflict = { cle: key, op, actuel: current, quand: new Date().toISOString() };
    if (i === -1) list.push(conflict); else list[i] = { ...list[i], op: conflict.op };
    try { await olWrite(STORAGE_KEYS.conflits, list); }
    catch (error) { olRestoreMemory(STORAGE_KEYS.conflits, previous); throw error; }
  });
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
      if (String(c.cle).startsWith('workflow/')) {
        const label = c.op.path === '/api/agenda/reorder' ? translate('Ordre du jour') : translate('Compte rendu de séance');
        return `<section class="hl-conflit"><h3>${esc(label)}</h3>
          <p>${esc(translate('Cette modification groupée est en conflit avec une version plus récente sur le PC. Les écritures suivantes attendent ce choix.'))}</p>
          <div class="hl-choix">
            <button type="button" data-cle="${esc(c.cle)}" data-choix="telephone">${esc(translate('Garder celle du téléphone'))}</button>
            <button type="button" data-cle="${esc(c.cle)}" data-choix="pc">${esc(translate('Garder celle du PC'))}</button>
          </div></section>`;
      }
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

async function olCurrentJournal() {
  const response = await olFetch('GET', '/api/journal');
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(translate(payload.error || response.statusText));
  }
  olMarkOnline(true);
  return response.json();
}

function olRebaseWorkflow(op, current) {
  const byId = new Map((current.events || []).map((event) => [event.id, event]));
  if (op.path === '/api/agenda/reorder') {
    const currentIds = (current.events || []).filter((event) => event.aAborder).map((event) => event.id);
    const currentSet = new Set(currentIds);
    if (op.body.ids.some((id) => !currentSet.has(id))) throw olWorkflowError('modifié ailleurs entre-temps', null);
    const requested = new Set(op.body.ids);
    op.body.ids = [...op.body.ids, ...currentIds.filter((id) => !requested.has(id))];
  } else {
    op.body.baseProchaineSeance = current.reglages?.prochaineSeance || '';
  }
  const ids = op.path === '/api/agenda/reorder' ? op.body.ids : op.body.evenements;
  if (ids.some((id) => !byId.has(id))) throw olWorkflowError('modifié ailleurs entre-temps', null);
  op.body.bases = Object.fromEntries(ids.map((id) => [id, byId.get(id).modifieLe || '-']));
  return op;
}

async function olResolve(key, choice) {
  let resolved = false;
  try {
    resolved = await olSerializeMutation(async () => {
      const list = olConflicts();
      const conflict = list.find((item) => item.cle === key);
      if (!conflict) return false;
      const workflow = key.startsWith('workflow/');
      const previousQueue = olQueue();
      const previousJournal = olRead(STORAGE_KEYS.journal, null);
      const write = async (storageKey, value, previous) => {
        try { await olWrite(storageKey, value); }
        catch (error) { olRestoreMemory(storageKey, previous); throw error; }
      };
      const removeResolution = async () => {
        const queue = previousQueue.filter((op) => op.n !== conflict.op.n);
        if (queue.length !== previousQueue.length) await write(STORAGE_KEYS.file, queue, previousQueue);
      };
      if (workflow) {
        // This user-initiated read stays inside the short transaction so the
        // resolution cannot be based on a snapshot superseded while awaiting it.
        const current = await olCurrentJournal();
        if (choice === 'telephone') {
          const op = olRebaseWorkflow(structuredClone(conflict.op), current);
          op.n = conflict.op.n; // stable across a retry after a partial storage failure
          const queue = previousQueue.filter((pending) => pending.n !== op.n);
          queue.unshift(op);
          await write(STORAGE_KEYS.file, queue, previousQueue);
        } else {
          await removeResolution();
          await write(STORAGE_KEYS.journal, structuredClone(current), previousJournal);
        }
      } else if (choice === 'telephone') {
        const [coll, id] = key.split('/');
        const base = conflict.actuel ? (conflict.actuel.modifieLe || '-') : undefined;
        let op;
        if (conflict.op.method === 'DELETE') op = conflict.actuel ? { method: 'DELETE', path: conflict.op.path, base } : null;
        else if (conflict.actuel) op = { method: 'PUT', path: conflict.op.path, body: conflict.op.body, base };
        else op = { method: 'POST', path: '/api/' + coll, body: { ...conflict.op.body, id } };
        if (op) {
          op.n = conflict.op.n;
          const queue = previousQueue.filter((pending) => pending.n !== op.n);
          queue.push(op);
          await write(STORAGE_KEYS.file, queue, previousQueue);
        }
      } else {
        await removeResolution();
        const [coll, id] = key.split('/');
        const journal = previousJournal ? structuredClone(previousJournal) : null;
        if (journal) {
          const items = journal[coll] || [];
          const index = items.findIndex((item) => item.id === id);
          if (conflict.actuel) {
            if (index === -1) items.push(structuredClone(conflict.actuel));
            else items[index] = structuredClone(conflict.actuel);
          } else if (index !== -1) items.splice(index, 1);
          journal[coll] = items;
          await write(STORAGE_KEYS.journal, journal, previousJournal);
        }
      }
      await write(STORAGE_KEYS.conflits, list.filter((item) => item.cle !== key), list);
      return true;
    });
  } catch (error) {
    if (error instanceof OfflineError) olMarkOnline(false);
    toast(translate('Erreur : {{error}}', { error: error.message }));
    olShowConflicts();
    olUpdateIndicator();
    return;
  }
  if (!resolved) return;
  try { await olSend(); }
  catch (error) { toast(translate('Une modification n’a pas pu être enregistrée : {{error}}', { error: error.message })); }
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
  window.addEventListener('online', () => olSync());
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
