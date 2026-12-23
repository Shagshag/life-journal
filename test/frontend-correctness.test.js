'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const SETTINGS = fs.readFileSync(path.join(ROOT, 'public', 'reglages.js'), 'utf8');

function slice(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing source slice ${start}`);
  return source.slice(from, to);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ready, fail) => { resolve = ready; reject = fail; });
  return { promise, resolve, reject };
}

const RELOAD = slice(APP, 'let reloadGeneration = 0;', 'async function withControlsLock');
const LOCKS = slice(APP, 'async function withControlsLock', 'function refresh');

test('reload applies only the latest response and suppresses stale failures', async () => {
  const requests = [];
  let datalistUpdates = 0;
  const context = vm.createContext({
    state: { journal: { events: [{ id: 'initial' }] } },
    api: () => { const request = deferred(); requests.push(request); return request.promise; },
    updateDatalists: () => { datalistUpdates += 1; },
  });
  vm.runInContext(RELOAD, context);
  const first = vm.runInContext('reload()', context);
  const second = vm.runInContext('reload()', context);
  requests[1].resolve({ events: [{ id: 'newest' }] });
  await second;
  assert.equal(context.state.journal.events[0].id, 'newest');
  assert.equal(datalistUpdates, 1);
  requests[0].resolve({ events: [{ id: 'stale' }] });
  await first;
  assert.equal(context.state.journal.events[0].id, 'newest');
  assert.equal(datalistUpdates, 1);

  const third = vm.runInContext('reload()', context);
  const fourth = vm.runInContext('reload()', context);
  requests[3].resolve({ events: [{ id: 'latest' }] });
  await fourth;
  requests[2].reject(new Error('stale failure'));
  await third;
  assert.equal(context.state.journal.events[0].id, 'latest');

  const fifth = vm.runInContext('reload()', context);
  requests[4].reject(new Error('latest failure'));
  await assert.rejects(fifth, /latest failure/);
});

test('control locks allow one operation and always re-enable controls', async () => {
  const gate = deferred();
  let calls = 0;
  const controls = [{ disabled: false }, { disabled: false }];
  const context = vm.createContext({ controls, gate, operation: () => { calls += 1; return gate.promise; } });
  vm.runInContext(LOCKS, context);
  const first = vm.runInContext('withControlsLock(controls, operation)', context);
  const second = vm.runInContext('withControlsLock(controls, operation)', context);
  assert.equal(calls, 1);
  assert.equal(controls.every((control) => control.disabled), true);
  await second;
  gate.resolve('done');
  assert.equal(await first, 'done');
  assert.equal(controls.every((control) => !control.disabled), true);

  context.operation = () => Promise.reject(new Error('failure'));
  await assert.rejects(vm.runInContext('withControlsLock(controls, operation)', context), /failure/);
  assert.equal(controls.every((control) => !control.disabled), true);
  context.operation = () => 'without button';
  assert.equal(await vm.runInContext('withButtonLock(null, operation)', context), 'without button');
});

test('cross references preserve pipe labels and normalize case without duplicate counts', () => {
  const context = vm.createContext({
    normalizedText: (value) => String(value ?? '').trim().toLowerCase(),
    evSpan: (event) => ({ known: true, inf: Date.parse(event.debut.borneInf + 'T00:00:00Z') }),
    decade: (ms) => Math.floor(new Date(ms).getUTCFullYear() / 10) * 10,
    getCurrentLanguage: () => 'en',
  });
  vm.runInContext(slice(APP, 'function crossReferenceData', 'function renderCrossRefs'), context);
  context.events = [
    {
      personnes: ['p1', 'p1'], tags: ['A|B', 'a|b'],
      emotions: [{ nom: 'X|Y' }, { nom: 'x|y' }], debut: { borneInf: '2020-01-01' },
    },
    {
      personnes: ['p1'], tags: ['A|B'], emotions: [{ nom: 'X|Y' }], debut: { borneInf: '2021-01-01' },
    },
    {
      personnes: ['p2'], tags: ['other'], emotions: [], debut: { borneInf: '2020-01-01' },
    },
  ];
  const result = vm.runInContext('crossReferenceData(events)', context);
  assert.equal(result.tagEntries.length, 2);
  const pipeTag = result.tagEntries.find((entry) => entry.label.toLowerCase() === 'a|b');
  assert.ok(pipeTag);
  assert.equal(pipeTag.persons.get('p1'), 2);
  assert.equal(result.topPersonEmotion.length, 1);
  assert.equal(result.topPersonEmotion[0].em.toLowerCase(), 'x|y');
  assert.equal(result.topPersonEmotion[0].n, 2);
  assert.equal(result.topTagDecade.length, 1);
  assert.equal(result.topTagDecade[0].t.toLowerCase(), 'a|b');
  assert.equal(result.topTagDecade[0].d, 2020);
  assert.equal(result.topTagDecade[0].n, 2);
});

test('search uses the same case normalization and start-decade predicate', () => {
  const context = vm.createContext({
    normalizedText: (value) => String(value ?? '').trim().toLowerCase(),
    evSpan: () => ({ known: true, inf: Date.parse('2020-01-01T00:00:00Z'), sup: Date.parse('2020-12-31T00:00:00Z') }),
    decade: () => 2020,
    isOngoing: () => false,
    personName: (id) => id,
    ONGOING: 'en-cours',
  });
  vm.runInContext(slice(APP, 'function passesFilters', 'function describeFilters'), context);
  context.event = {
    personnes: ['p1'], tags: ['A|B'], emotions: [{ nom: 'X|Y' }],
    titre: '', description: '', lieu: '', contexte: '', hypothese: '',
  };
  context.filters = {
    person: '', tag: 'a|b', emotion: 'x|y', precision: '', status: '',
    yearMin: '', yearMax: '', decade: '2020', q: '',
  };
  assert.equal(vm.runInContext('passesFilters(event, filters)', context), true);
  context.filters.decade = '2010';
  assert.equal(vm.runInContext('passesFilters(event, filters)', context), false);
});

test('explicit year bounds replace an implicit cross-reference decade', () => {
  const ids = ['rf-q', 'rf-pers', 'rf-tag', 'rf-emo', 'rf-prec', 'rf-statut',
    'rf-amin', 'rf-amax', 'rf-reset', 'rf-export', 'rf-count', 'rf-resultats'];
  const listeners = {};
  const elements = Object.fromEntries(ids.map((id) => [id, {
    value: '', classList: { toggle() {} }, focus() {},
    addEventListener: (type, listener) => { listeners[id] = listener; },
  }]));
  const context = vm.createContext({
    app: { innerHTML: '' },
    state: {
      filters: { q: '', person: '', tag: '', emotion: '', precision: '', status: '', yearMin: '', yearMax: '', decade: '2020' },
      journal: { events: [] }, refreshView: null,
    },
    document: { getElementById: (id) => elements[id] },
    location: { hash: '#/recherche' },
    viewGeneration: 0, searchTimer: null, SEARCH_DEBOUNCE_MS: 120, setTimeout, clearTimeout,
    sortedPersons: () => [], allTags: () => [], allEmotions: () => [],
    PRECISION_VALUES: [], STATUSES: [], PRECISION_LABELS: {},
    translate: (message) => message, esc: (value) => String(value),
    passesFilters: () => true, byChrono: () => 0, eventCard: () => '', describeFilters: () => '',
  });
  vm.runInContext(slice(APP, 'function renderSearch', '// VIEW 4'), context);
  context.renderSearch();
  assert.equal(context.state.filters.decade, '2020');
  elements['rf-amin'].value = '2015';
  listeners['rf-amin']();
  assert.equal(context.state.filters.yearMin, '2015');
  assert.equal(context.state.filters.decade, '');
  context.state.filters.decade = '2020';
  elements['rf-amax'].value = '2025';
  listeners['rf-amax']();
  assert.equal(context.state.filters.yearMax, '2025');
  assert.equal(context.state.filters.decade, '');
});

test('a stale settings response cannot overwrite a newer backup list', async () => {
  const requests = [];
  const element = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const context = vm.createContext({
    backupsGeneration: 0,
    document: { getElementById: () => element, contains: () => true },
    state: { context: { local: false } },
    api: () => { const request = deferred(); requests.push(request); return request.promise; },
    getCurrentLanguage: () => 'en',
    translate: (message) => message,
    esc: (value) => String(value),
    withButtonLock: (button, operation) => operation(),
  });
  vm.runInContext(slice(SETTINGS, 'async function updateBackups', 'async function updatePhone'), context);
  const first = vm.runInContext('updateBackups()', context);
  const second = vm.runInContext('updateBackups()', context);
  requests[1].resolve([{ nom: 'journal-new.json', date: '2026-01-01T00:00:00Z', taille: 1024 }]);
  await second;
  assert.match(element.innerHTML, /<td>new /);
  requests[0].resolve([{ nom: 'journal-old.json', date: '2025-01-01T00:00:00Z', taille: 1024 }]);
  await first;
  assert.match(element.innerHTML, /<td>new /);
  assert.doesNotMatch(element.innerHTML, /<td>old /);
});

test('a stale AI status cannot overwrite newer settings details', async () => {
  const requests = [];
  const element = { innerHTML: '', querySelector: () => null };
  const context = vm.createContext({
    aiGeneration: 0,
    document: { getElementById: () => element, contains: () => true },
    state: { journal: { reglages: { ia: { mode: 'local', modeleLocal: 'synthetic-model' } } } },
    api: () => { const request = deferred(); requests.push(request); return request.promise; },
    translate: (message) => message,
    esc: (value) => String(value),
    withButtonLock: (button, operation) => operation(),
  });
  vm.runInContext(slice(SETTINGS, 'async function updateAiDetails', 'async function updateBackups'), context);
  const first = vm.runInContext('updateAiDetails()', context);
  const second = vm.runInContext('updateAiDetails()', context);
  requests[1].resolve({ local: { disponible: false, modeles: [] } });
  await second;
  const latest = element.innerHTML;
  assert.match(latest, /Ollama n’est pas détecté/);
  requests[0].resolve({ local: { disponible: true, modeles: [] } });
  await first;
  assert.equal(element.innerHTML, latest);
});

test('the new-person form ignores a double submit while saving', async () => {
  const gate = deferred();
  let handler;
  let calls = 0;
  const submit = { disabled: false };
  const form = {
    querySelector: () => submit,
    addEventListener: (type, listener) => { handler = listener; },
  };
  const elements = {
    'np-form': form,
    'np-nom': { value: 'Synthetic person', focus() {} },
    'np-alias': { value: '' },
  };
  const context = vm.createContext({
    app: { innerHTML: '' },
    state: { journal: { persons: [], events: [] } },
    sortedPersons: () => [],
    document: { getElementById: (id) => elements[id] },
    translate: (message) => message,
    esc: (value) => String(value),
    confirm: () => true,
    api: () => { calls += 1; return gate.promise; },
    reload: async () => {},
    toast() {},
  });
  vm.runInContext(LOCKS, context);
  vm.runInContext(slice(APP, 'function renderPersons', 'function renderPersonSheet'), context);
  context.renderPersons();
  context.renderPersons = () => {};
  const event = { preventDefault() {}, currentTarget: form };
  const first = handler(event);
  const second = handler(event);
  assert.equal(calls, 1);
  assert.equal(submit.disabled, true);
  await second;
  gate.resolve({ id: 'pers-new' });
  await first;
  assert.equal(submit.disabled, false);
});
