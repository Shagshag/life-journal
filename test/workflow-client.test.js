'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadPayloadHelpers() {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'seances.js'), 'utf8');
  const start = source.indexOf('function revisionMap');
  const end = source.indexOf('RENDERERS.seances');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ newEntityId: () => 'sea-generated' });
  vm.runInContext(source.slice(start, end), context);
  return context;
}

function loadOffline() {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'horsligne.js'), 'utf8');
  const documentListeners = {};
  const context = vm.createContext({
    console,
    structuredClone,
    location: { hostname: 'localhost' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: {
      addEventListener: (type, listener) => { documentListeners[type] = listener; },
      getElementById: () => null,
      visibilityState: 'visible',
    },
    navigator: {},
    window: { addEventListener() {} },
    isSecureContext: false,
    AbortSignal,
    translate: (message) => message,
    newEntityId: () => 'sea-generated',
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  vm.runInContext(source, context);
  context.documentListeners = documentListeners;
  return context;
}

function setOfflineMemory(context, journal, queue, conflicts = []) {
  context.testJournal = journal;
  context.testQueue = queue;
  context.testConflicts = conflicts;
  context.olEncrypt = async () => 'v1:test';
  vm.runInContext(`offline.mem = {
    [STORAGE_KEYS.journal]: testJournal,
    [STORAGE_KEYS.file]: testQueue,
    [STORAGE_KEYS.conflits]: testConflicts,
  };
  offline.key = {};
  offline.writeChain = Promise.resolve();`, context);
}

function stubOfflineUi(context) {
  context.olMarkOnline = () => {};
  context.olUpdateIndicator = () => {};
  context.olShowConflicts = () => {};
  context.reload = async () => {};
  context.refresh = () => {};
  context.drawerEl = { hidden: true };
  context.toast = () => {};
}

function syntheticJournal() {
  const event = (id, rank) => ({
    id, titre: 'Synthetic ' + id, aAborder: true, aAborderOrdre: rank,
    modifieLe: '2026-01-01T00:00:00.00' + rank + 'Z',
  });
  return {
    version: 2, persons: [], events: [event('ev-a', 0), event('ev-b', 1), event('ev-c', 2)],
    seances: [], chapitres: [], humeurs: [], reglages: { prochaineSeance: '' },
  };
}

function bases(journal) {
  return Object.fromEntries(journal.events.map((event) => [event.id, event.modifieLe]));
}

test('workflow payloads carry entity revisions and an idempotent report ID', () => {
  const context = loadPayloadHelpers();
  const journal = syntheticJournal();
  context.items = [journal.events[2], journal.events[0], journal.events[1]];
  const reorder = plain(vm.runInContext('reorderPayload(items)', context));
  assert.deepEqual(reorder, {
    ids: ['ev-c', 'ev-a', 'ev-b'],
    bases: bases(journal),
  });

  context.data = {
    date: '2026-01-15', notes: 'Notes', compris: 'Understanding', pistes: 'Next steps',
    humeurApres: 7, evenements: ['ev-a'], baseProchaineSeance: '',
  };
  context.discussed = [journal.events[0]];
  const report = plain(vm.runInContext("sessionReportPayload(data, discussed, '2026-02-01')", context));
  assert.equal(report.id, 'sea-generated');
  assert.equal(report.prochaineSeance, '2026-02-01');
  assert.equal(report.baseProchaineSeance, '');
  assert.deepEqual(report.bases, { 'ev-a': journal.events[0].modifieLe });
});

test('offline workflow application is atomic and preserves local revisions', () => {
  const context = loadOffline();
  context.j = syntheticJournal();
  context.op = {
    path: '/api/agenda/reorder', method: 'POST',
    body: { ids: ['ev-c', 'ev-a', 'ev-b'], bases: bases(context.j) },
  };
  vm.runInContext('olApply(j, op)', context);
  assert.deepEqual(context.j.events.slice().sort((a, b) => a.aAborderOrdre - b.aAborderOrdre).map((event) => event.id), ['ev-c', 'ev-a', 'ev-b']);
  assert.equal(context.j.events[0].modifieLe, '2026-01-01T00:00:00.000Z');

  const before = plain(context.j);
  context.op = {
    path: '/api/agenda/reorder', method: 'POST',
    body: { ids: ['ev-a', 'ev-b', 'ev-c'], bases: { ...bases(context.j), 'ev-a': 'stale' } },
  };
  assert.throws(() => vm.runInContext('olApply(j, op)', context), /modifié ailleurs entre-temps/);
  assert.deepEqual(plain(context.j), before);

  context.j = syntheticJournal();
  context.op = {
    path: '/api/session-reports', method: 'POST',
    body: {
      id: 'sea-report', date: '2026-01-15', notes: 'Notes', compris: 'Understanding',
      pistes: 'Next steps', humeurApres: 7, evenements: ['ev-a'],
      prochaineSeance: '2026-02-01', baseProchaineSeance: '',
      bases: { 'ev-a': context.j.events[0].modifieLe },
    },
  };
  vm.runInContext('olApply(j, op)', context);
  assert.equal(context.j.seances.length, 1);
  assert.equal(context.j.seances[0].id, 'sea-report');
  assert.equal(context.j.events[0].aAborder, false);
  assert.equal(context.j.events[0].aAborderOrdre, null);
  assert.equal(context.j.events[0].modifieLe, '2026-01-01T00:00:00.000Z');
  assert.equal(context.j.events[1].aAborder, true);
  assert.equal(context.j.reglages.prochaineSeance, '2026-02-01');

  vm.runInContext('olApply(j, op)', context);
  assert.equal(context.j.seances.length, 1, 'replaying a report must not duplicate it');

  const beforeNextConflict = plain(context.j);
  context.op = { ...context.op, body: { ...context.op.body, id: 'sea-other', baseProchaineSeance: '' } };
  assert.throws(() => vm.runInContext('olApply(j, op)', context), /modifié ailleurs entre-temps/);
  assert.deepEqual(plain(context.j), beforeNextConflict);
});

test('workflow conflict rebasing keeps phone order and appends new PC agenda items', () => {
  const context = loadOffline();
  context.op = {
    path: '/api/agenda/reorder',
    body: { ids: ['ev-b', 'ev-a'], bases: { 'ev-a': 'old-a', 'ev-b': 'old-b' } },
  };
  context.current = syntheticJournal();
  context.current.events[0].modifieLe = '2026-02-01T00:00:00.000Z';
  context.current.events[1].modifieLe = '2026-02-01T00:00:01.000Z';
  context.current.events[2].modifieLe = '2026-02-01T00:00:02.000Z';
  vm.runInContext('olRebaseWorkflow(op, current)', context);
  assert.deepEqual(plain(context.op.body.ids), ['ev-b', 'ev-a', 'ev-c']);
  assert.deepEqual(plain(context.op.body.bases), bases(context.current));

  context.current.events = context.current.events.filter((event) => event.id !== 'ev-a');
  assert.throws(() => vm.runInContext('olRebaseWorkflow(op, current)', context), /modifié ailleurs entre-temps/);
});

test('server revisions update pending bases without overwriting later local edits', () => {
  const context = loadOffline();
  context.j = syntheticJournal();
  context.j.events[0].titre = 'Later phone title';
  context.j.events[0].aAborderOrdre = 0;
  context.queue = [{
    n: 'later', method: 'PUT', path: '/api/events/ev-a', base: 'old-a',
    body: { id: 'ev-a', titre: 'Later phone title' },
  }, {
    n: 'workflow', method: 'POST', path: '/api/agenda/reorder',
    body: { ids: ['ev-a'], bases: { 'ev-a': 'old-a' } },
  }];
  context.entity = { ...context.j.events[0], titre: 'Server title', modifieLe: '2026-03-01T00:00:00.000Z' };
  vm.runInContext("olMergeServerEntity(j, queue, 'events', entity)", context);
  assert.equal(context.j.events[0].titre, 'Later phone title');
  assert.equal(context.j.events[0].modifieLe, '2026-03-01T00:00:00.000Z');
  assert.equal(context.queue[0].base, '2026-03-01T00:00:00.000Z');
  assert.equal(context.queue[1].body.bases['ev-a'], '2026-03-01T00:00:00.000Z');
});

test('server merge reinserts an entity missing after a PC-snapshot restore', () => {
  const context = loadOffline();
  context.j = syntheticJournal();
  context.j.events = context.j.events.filter((event) => event.id !== 'ev-a');
  context.queue = [];
  context.entity = {
    id: 'ev-a', titre: 'Server title', aAborder: true, aAborderOrdre: 0,
    modifieLe: '2026-03-01T00:00:00.000Z',
  };
  vm.runInContext("olMergeServerEntity(j, queue, 'events', entity)", context);
  assert.equal(context.j.events.length, 3);
  assert.equal(context.j.events.find((event) => event.id === 'ev-a').titre, 'Server title');
});

test('a combined conflict pauses later queue operations until resolution', async () => {
  const context = loadOffline();
  const journal = syntheticJournal();
  const workflow = {
    n: 'workflow-1', method: 'POST', path: '/api/agenda/reorder',
    body: { ids: ['ev-a', 'ev-b', 'ev-c'], bases: bases(journal) },
  };
  const later = {
    n: 'later', method: 'PUT', path: '/api/events/ev-a', base: journal.events[0].modifieLe,
    body: { ...journal.events[0], titre: 'Later phone title' },
  };
  setOfflineMemory(context, journal, [workflow, later]);
  stubOfflineUi(context);
  let calls = 0;
  context.olFetch = async () => {
    calls += 1;
    return {
      ok: false, status: 409, statusText: 'Conflict',
      json: async () => ({ error: 'modifié ailleurs entre-temps', actuel: journal.events[0] }),
    };
  };

  assert.equal(await vm.runInContext('olSendQueue()', context), 0);
  assert.equal(calls, 1);
  assert.deepEqual(plain(vm.runInContext('olQueue()', context)).map((op) => op.n), ['later']);
  const conflicts = plain(vm.runInContext('olConflicts()', context));
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].cle, 'workflow/workflow-1');

  assert.equal(await vm.runInContext('olSendQueue()', context), 0);
  assert.equal(calls, 1, 'a pending combined conflict must block later sends');
});

test('a permanent rejection restores the PC snapshot and propagates the error', async () => {
  const context = loadOffline();
  const phoneJournal = syntheticJournal();
  phoneJournal.events[0].titre = 'Unsaved phone title';
  const pcJournal = syntheticJournal();
  pcJournal.events[0].titre = 'Current PC title';
  const rejected = {
    n: 'rejected', method: 'POST', path: '/api/agenda/reorder',
    body: { ids: ['ev-a'], bases: {} },
  };
  const later = {
    n: 'later', method: 'PUT', path: '/api/events/ev-b', base: phoneJournal.events[1].modifieLe,
    body: { ...phoneJournal.events[1], titre: 'Later phone title' },
  };
  setOfflineMemory(context, phoneJournal, [rejected, later]);
  stubOfflineUi(context);
  context.olFetch = async () => ({
    ok: false, status: 400, statusText: 'Bad Request',
    json: async () => ({ error: 'requête invalide' }),
  });
  context.olCurrentJournal = async () => pcJournal;

  await assert.rejects(vm.runInContext('olSendQueue()', context), (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.message, 'requête invalide');
    return true;
  });
  assert.deepEqual(plain(vm.runInContext('olQueue()', context)).map((op) => op.n), ['later']);
  assert.equal(vm.runInContext('olQueue()[0].base', context), phoneJournal.events[1].modifieLe);
  assert.deepEqual(plain(vm.runInContext('olRead(STORAGE_KEYS.journal, null)', context)), pcJournal);
  assert.deepEqual(plain(vm.runInContext('olConflicts()', context)), []);
});

test('a snapshot network failure keeps the rejected operation queued', async () => {
  const context = loadOffline();
  const phoneJournal = syntheticJournal();
  const rejected = {
    n: 'rejected', method: 'POST', path: '/api/agenda/reorder',
    body: { ids: ['ev-a'], bases: {} },
  };
  setOfflineMemory(context, phoneJournal, [rejected]);
  stubOfflineUi(context);
  context.olFetch = async () => ({
    ok: false, status: 400, statusText: 'Bad Request',
    json: async () => ({ error: 'requête invalide' }),
  });
  context.olCurrentJournal = async () => {
    throw vm.runInContext('new OfflineError("fetch failed")', context);
  };

  await assert.rejects(vm.runInContext('olSendQueue()', context), /Indisponible hors ligne : le PC ne répond pas/);
  assert.deepEqual(plain(vm.runInContext('olQueue()', context)).map((op) => op.n), ['rejected']);
  assert.deepEqual(plain(vm.runInContext('olRead(STORAGE_KEYS.journal, null)', context)), phoneJournal);
  assert.deepEqual(plain(vm.runInContext('olConflicts()', context)), []);
});

test('phone and PC conflict choices preserve workflow queue semantics', async () => {
  const setup = () => {
    const context = loadOffline();
    const phoneJournal = syntheticJournal();
    const current = syntheticJournal();
    current.events.forEach((event, index) => { event.modifieLe = `2026-03-01T00:00:0${index}.000Z`; });
    const workflow = {
      n: 'workflow-1', method: 'POST', path: '/api/agenda/reorder',
      body: { ids: ['ev-b', 'ev-a', 'ev-c'], bases: bases(phoneJournal) },
    };
    const later = {
      n: 'later', method: 'PUT', path: '/api/events/ev-a', base: phoneJournal.events[0].modifieLe,
      body: { ...phoneJournal.events[0], titre: 'Later phone title' },
    };
    const conflict = { cle: 'workflow/workflow-1', op: workflow, actuel: null, quand: '2026-03-01T00:00:00.000Z' };
    setOfflineMemory(context, phoneJournal, [later], [conflict]);
    stubOfflineUi(context);
    context.olCurrentJournal = async () => current;
    context.olSend = async () => 0;
    return { context, current, later };
  };

  const phone = setup();
  await vm.runInContext("olResolve('workflow/workflow-1', 'telephone')", phone.context);
  const phoneQueue = plain(vm.runInContext('olQueue()', phone.context));
  assert.equal(phoneQueue.length, 2);
  assert.equal(phoneQueue[0].path, '/api/agenda/reorder');
  assert.equal(phoneQueue[0].body.bases['ev-a'], phone.current.events[0].modifieLe);
  assert.equal(phoneQueue[1].n, 'later');
  assert.equal(phoneQueue[1].base, phone.later.base);
  assert.deepEqual(plain(vm.runInContext('olConflicts()', phone.context)), []);

  const pc = setup();
  await vm.runInContext("olResolve('workflow/workflow-1', 'pc')", pc.context);
  assert.deepEqual(plain(vm.runInContext('olRead(STORAGE_KEYS.journal, null)', pc.context)), pc.current);
  const pcQueue = plain(vm.runInContext('olQueue()', pc.context));
  assert.deepEqual(pcQueue.map((op) => op.n), ['later']);
  assert.equal(pcQueue[0].base, pc.later.base);
  assert.deepEqual(plain(vm.runInContext('olConflicts()', pc.context)), []);
});

function setupOfflineMutation() {
  const context = loadOffline();
  const journal = syntheticJournal();
  setOfflineMemory(context, journal, []);
  stubOfflineUi(context);
  context.olSend = async () => 0;
  context.flashSaved = () => {};
  context.body = { ...journal.events[0], titre: 'Phone update' };
  return { context, journal };
}

test('apiOffline persists the queue before the journal and cleans active results', async () => {
  const { context } = setupOfflineMutation();
  const writes = [];
  context.localStorage.setItem = (key) => { writes.push(key); };
  const result = await vm.runInContext("apiOffline('PUT', '/api/events/ev-a', body)", context);
  assert.equal(result.titre, 'Phone update');
  assert.deepEqual(writes, ['me.hl.file', 'me.hl.journal']);
  assert.equal(vm.runInContext('olQueue().length', context), 1);
  assert.equal(vm.runInContext('olRead(STORAGE_KEYS.journal, null).events[0].titre', context), 'Phone update');
  assert.equal(vm.runInContext('offline.results.size', context), 0);
});

test('a queue write failure leaves no accepted mutation', async () => {
  const { context, journal } = setupOfflineMutation();
  context.localStorage.setItem = (key) => { if (key === 'me.hl.file') throw new Error('quota'); };
  await assert.rejects(vm.runInContext("apiOffline('PUT', '/api/events/ev-a', body)", context), /Une modification/);
  assert.equal(vm.runInContext('olQueue().length', context), 0);
  assert.equal(vm.runInContext('olRead(STORAGE_KEYS.journal, null).events[0].titre', context), journal.events[0].titre);
  assert.equal(vm.runInContext('offline.results.size', context), 0);
});

test('a snapshot failure keeps the durable queue and reconciles the old snapshot', async () => {
  const { context, journal } = setupOfflineMutation();
  context.localStorage.setItem = (key) => { if (key === 'me.hl.journal') throw new Error('quota'); };
  await assert.rejects(vm.runInContext("apiOffline('PUT', '/api/events/ev-a', body)", context), /gardée dans la file/);
  assert.equal(vm.runInContext('olQueue().length', context), 1);
  assert.equal(vm.runInContext('olRead(STORAGE_KEYS.journal, null).events[0].titre', context), journal.events[0].titre);
  const reconciled = vm.runInContext('olReconcileJournal(olRead(STORAGE_KEYS.journal, null))', context);
  assert.equal(reconciled.events[0].titre, 'Phone update');
});

test('startup reconciles a queue that is ahead of its journal snapshot', async () => {
  const context = loadOffline();
  const journal = syntheticJournal();
  const op = {
    n: 'pending', method: 'PUT', path: '/api/events/ev-a', base: journal.events[0].modifieLe,
    body: { ...journal.events[0], titre: 'Recovered update' },
  };
  const raw = { 'me.hl.journal': JSON.stringify(journal), 'me.hl.file': JSON.stringify([op]) };
  context.localStorage.getItem = (key) => raw[key] || null;
  context.localStorage.setItem = () => {};
  context.olEncrypt = async () => 'v1:test';
  vm.runInContext('offline.key = {}; offline.writeChain = Promise.resolve();', context);
  await vm.runInContext('olLoadMemory()', context);
  assert.equal(vm.runInContext('olRead(STORAGE_KEYS.journal, null).events[0].titre', context), 'Recovered update');
  assert.equal(vm.runInContext('olQueue().length', context), 1);
  const before = vm.runInContext('olRead(STORAGE_KEYS.journal, null).events.length', context);
  vm.runInContext('olWrite(STORAGE_KEYS.journal, olReconcileJournal(olRead(STORAGE_KEYS.journal, null)))', context);
  assert.equal(vm.runInContext('olRead(STORAGE_KEYS.journal, null).events.length', context), before);
});

test('acknowledgement write failures retain the operation for an idempotent retry', async () => {
  const context = loadOffline();
  const journal = syntheticJournal();
  const op = {
    n: 'pending', method: 'PUT', path: '/api/events/ev-a', base: journal.events[0].modifieLe,
    body: { ...journal.events[0], titre: 'Phone update' },
  };
  context.op = op;
  setOfflineMemory(context, journal, [op]);
  stubOfflineUi(context);
  context.result = { ...journal.events[0], titre: 'Server update', modifieLe: '2026-04-01T00:00:00.000Z' };
  context.localStorage.setItem = (key) => { if (key === 'me.hl.file') throw new Error('quota'); };
  await assert.rejects(vm.runInContext('olSucceeded(op, result)', context), /quota/);
  assert.deepEqual(plain(vm.runInContext('olQueue()', context)).map((pending) => pending.n), ['pending']);
  assert.equal(vm.runInContext('olQueue()[0].base', context), journal.events[0].modifieLe);
  assert.equal(vm.runInContext('olRead(STORAGE_KEYS.journal, null).events[0].modifieLe', context), '2026-04-01T00:00:00.000Z');
  assert.equal(vm.runInContext('offline.results.size', context), 0);

  context.localStorage.setItem = () => {};
  await vm.runInContext('olSucceeded(op, result)', context);
  assert.equal(vm.runInContext('olQueue().length', context), 0);
  assert.equal(vm.runInContext('offline.results.size', context), 0, 'background results must not be retained');

  setOfflineMemory(context, journal, [op]);
  vm.runInContext('offline.results.set(op.n, null)', context);
  await vm.runInContext('olSucceeded(op, result)', context);
  assert.equal(vm.runInContext('offline.results.get(op.n).modifieLe', context), '2026-04-01T00:00:00.000Z');
  assert.equal(vm.runInContext('offline.results.size', context), 1, 'only an active caller receives a result');
});

test('route timeouts are distinct from network offline errors', async () => {
  const context = loadOffline();
  assert.equal(vm.runInContext("olTimeout('POST', '/api/ia/completer')", context), 190000);
  assert.equal(vm.runInContext("olTimeout('POST', '/api/sauvegardes')", context), 30000);
  assert.equal(vm.runInContext("olTimeout('POST', '/api/sauvegardes/journal-x.json/restaurer')", context), 60000);
  assert.equal(vm.runInContext("olTimeout('GET', '/api/journal')", context), 6000);
  assert.equal(vm.runInContext("olTimeout('PUT', '/api/events/ev-a')", context), 15000);
  context.fetch = async () => { const error = new Error('timed out'); error.name = 'TimeoutError'; throw error; };
  context.caught = await vm.runInContext("olFetch('POST', '/api/ia/completer', {}).then(() => null, (error) => error)", context);
  assert.equal(vm.runInContext('caught instanceof RequestTimeoutError', context), true);

  setOfflineMemory(context, syntheticJournal(), []);
  stubOfflineUi(context);
  context.olFetch = async () => { throw vm.runInContext('new RequestTimeoutError("timeout")', context); };
  await assert.rejects(vm.runInContext("apiOffline('POST', '/api/ia/completer', {})", context), /Le PC a mis trop de temps à répondre/);
});

test('passphrase refusal stops automatic queue retries', async () => {
  const context = loadOffline();
  vm.runInContext("offline.refusal = 'Phrase refusée'", context);
  context.fetch = async () => ({ status: 423 });
  context.olOpenSession = async () => 'refus';
  context.caught = await vm.runInContext("olFetch('GET', '/api/journal').then(() => null, (error) => error)", context);
  assert.equal(vm.runInContext('caught instanceof AccessRefusedError', context), true);

  const journal = syntheticJournal();
  const op = { n: 'pending', method: 'PUT', path: '/api/events/ev-a', body: journal.events[0] };
  setOfflineMemory(context, journal, [op]);
  stubOfflineUi(context);
  vm.runInContext("offline.refusal = ''", context);
  let calls = 0;
  context.olFetch = async () => {
    calls += 1;
    vm.runInContext("offline.refusal = 'Phrase refusée'", context);
    throw vm.runInContext('new AccessRefusedError("Phrase refusée")', context);
  };
  assert.equal(await vm.runInContext('olSendQueue()', context), 0);
  assert.equal(calls, 1);
  assert.equal(await vm.runInContext('olSendQueue()', context), 0);
  assert.equal(calls, 1, 'the refusal circuit breaker must prevent automatic retries');
  assert.equal(vm.runInContext('olQueue().length', context), 1);
});

test('only manual retry clears a refusal for a new sync attempt', async () => {
  const context = loadOffline();
  setOfflineMemory(context, syntheticJournal(), []);
  stubOfflineUi(context);
  vm.runInContext("offline.active = true; offline.online = true; offline.refusal = 'Phrase refusée'", context);
  let calls = 0;
  context.olSend = async () => { calls += 1; return 0; };
  await vm.runInContext('olSync()', context);
  assert.equal(calls, 0);
  assert.equal(vm.runInContext('offline.refusal', context), 'Phrase refusée');
  await vm.runInContext('olSync(true)', context);
  assert.equal(calls, 1);
  assert.equal(vm.runInContext('offline.refusal', context), '');
});

test('concurrent phone edits serialize snapshots without losing queued effects', async () => {
  const context = loadOffline();
  const journal = syntheticJournal();
  setOfflineMemory(context, journal, []);
  stubOfflineUi(context);
  context.olSend = async () => 0;
  context.flashSaved = () => {};
  const gates = [];
  const writes = [];
  context.olEncrypt = () => {
    let resolve;
    const promise = new Promise((ready) => { resolve = ready; });
    gates.push({ promise, resolve });
    return promise;
  };
  context.localStorage.setItem = (key) => { writes.push(key); };
  context.bodyA = { id: 'ev-new', titre: 'Created on phone' };
  context.bodyB = { ...journal.events[0], titre: 'Updated on phone' };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  const first = vm.runInContext("apiOffline('POST', '/api/events', bodyA)", context);
  await flush();
  assert.equal(gates.length, 1);
  const second = vm.runInContext("apiOffline('PUT', '/api/events/ev-a', bodyB)", context);
  await flush();
  assert.equal(gates.length, 1, 'the second snapshot must wait for the first mutation');
  gates[0].resolve('v1:test'); await flush();
  assert.equal(gates.length, 2);
  gates[1].resolve('v1:test'); await flush();
  assert.equal(gates.length, 3);
  gates[2].resolve('v1:test'); await flush();
  assert.equal(gates.length, 4);
  gates[3].resolve('v1:test');
  await Promise.all([first, second]);

  assert.deepEqual(writes, ['me.hl.file', 'me.hl.journal', 'me.hl.file', 'me.hl.journal']);
  assert.equal(vm.runInContext("olRead(STORAGE_KEYS.journal, null).events.some((event) => event.id === 'ev-new')", context), true);
  assert.equal(vm.runInContext('olRead(STORAGE_KEYS.journal, null).events[0].titre', context), 'Updated on phone');
  assert.equal(vm.runInContext('olQueue().length', context), 2);

  context.olEncrypt = async () => 'v1:test';
  context.bodyC = { id: 'ev-new', titre: 'Edited immediately' };
  await vm.runInContext("apiOffline('PUT', '/api/events/ev-new', bodyC)", context);
  assert.equal(vm.runInContext("olRead(STORAGE_KEYS.journal, null).events.find((event) => event.id === 'ev-new').titre", context), 'Edited immediately');
});

test('permanent rejection keeps the operation when the PC snapshot write fails', async () => {
  const context = loadOffline();
  const phoneJournal = syntheticJournal();
  const rejected = {
    n: 'rejected', method: 'POST', path: '/api/agenda/reorder',
    body: { ids: ['ev-a'], bases: {} },
  };
  setOfflineMemory(context, phoneJournal, [rejected]);
  stubOfflineUi(context);
  context.olFetch = async () => ({
    ok: false, status: 400, statusText: 'Bad Request',
    json: async () => ({ error: 'requête invalide' }),
  });
  context.olCurrentJournal = async () => syntheticJournal();
  context.localStorage.setItem = (key) => { if (key === 'me.hl.journal') throw new Error('quota'); };
  await assert.rejects(vm.runInContext('olSendQueue()', context), /quota/);
  assert.deepEqual(plain(vm.runInContext('olQueue()', context)).map((op) => op.n), ['rejected']);
  assert.deepEqual(plain(vm.runInContext('olRead(STORAGE_KEYS.journal, null)', context)), phoneJournal);
});

test('a stale journal response is discarded when a mutation finishes during fetch', async () => {
  const context = loadOffline();
  const journal = syntheticJournal();
  setOfflineMemory(context, journal, []);
  stubOfflineUi(context);
  context.olPrepareOffline = () => {};
  context.olSend = async () => 0;
  context.flashSaved = () => {};
  context.body = { ...journal.events[0], titre: 'Phone update' };
  const stale = syntheticJournal();
  stale.events[0].titre = 'Stale server';
  const fresh = syntheticJournal();
  fresh.events[0].titre = 'Fresh server';
  let resolveFirst;
  let calls = 0;
  context.olFetch = () => {
    calls += 1;
    if (calls === 1) return new Promise((resolve) => { resolveFirst = resolve; });
    return Promise.resolve({ ok: true, json: async () => fresh });
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const loading = vm.runInContext('olLoadJournal()', context);
  await flush();
  assert.equal(calls, 1);
  await vm.runInContext("apiOffline('PUT', '/api/events/ev-a', body)", context);
  await vm.runInContext('olDequeue(olQueue()[0])', context);
  resolveFirst({ ok: true, json: async () => stale });
  const result = await loading;
  assert.equal(calls, 2);
  assert.equal(result.events[0].titre, 'Fresh server');
  assert.equal(vm.runInContext('olRead(STORAGE_KEYS.journal, null).events[0].titre', context), 'Fresh server');
});

test('writes after a secure session wipe fail instead of reporting success', async () => {
  const context = loadOffline();
  setOfflineMemory(context, syntheticJournal(), []);
  vm.runInContext('olWipeAll()', context);
  await assert.rejects(vm.runInContext('olWrite(STORAGE_KEYS.journal, {})', context), /stockage sécurisé/);
});

test('a reload write failure restores the previous in-memory journal', async () => {
  const context = loadOffline();
  const journal = syntheticJournal();
  const op = {
    n: 'pending', method: 'PUT', path: '/api/events/ev-a', base: journal.events[0].modifieLe,
    body: { ...journal.events[0], titre: 'Unsaved reconciliation' },
  };
  setOfflineMemory(context, journal, [op]);
  stubOfflineUi(context);
  context.olSend = async () => 0;
  context.localStorage.setItem = (key) => { if (key === 'me.hl.journal') throw new Error('quota'); };
  await assert.rejects(vm.runInContext('olLoadJournal()', context), /quota/);
  assert.deepEqual(plain(vm.runInContext('olRead(STORAGE_KEYS.journal, null)', context)), journal);
  assert.equal(vm.runInContext('olQueue().length', context), 1);
});

test('the refusal indicator exposes a working manual retry button', async () => {
  const context = loadOffline();
  setOfflineMemory(context, syntheticJournal(), []);
  const bar = { hidden: true, className: '', innerHTML: '', setAttribute() {} };
  context.document.createElement = () => bar;
  context.document.querySelector = () => ({ after() {} });
  context.esc = (value) => String(value);
  vm.runInContext("offline.active = true; offline.refusal = 'Phrase refusée'; olUpdateIndicator()", context);
  assert.match(bar.innerHTML, /data-hl="reessayer"/);
  assert.match(bar.innerHTML, /Réessayer/);
  let retry = false;
  context.olSync = async (manual) => { retry = manual; };
  await context.documentListeners.click({
    target: { closest: () => ({ dataset: { hl: 'reessayer' } }) },
  });
  assert.equal(retry, true);
});
