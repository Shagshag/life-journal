'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const FRISE = fs.readFileSync(path.join(ROOT, 'public', 'frise.js'), 'utf8');

function slice(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing source slice ${start}`);
  return source.slice(from, to);
}

const INDEX_SOURCE = slice(APP, 'let indexedJournal = null;', 'function updateDatalists');
const LOOKUP_SOURCE = slice(APP, 'function personName', '// ---------- escaping');
const SEARCH_SOURCE = slice(APP, 'function renderSearch', '// VIEW 4');
const REDRAW_SOURCE = slice(FRISE, 'function coalesceRedraw', 'function chapterSpan');
const DATE_SOURCE = slice(APP, 'const DAY_MS', 'function personName');
const MOOD_SOURCE = slice(APP, 'function today()', 'function renderMood');
const LINKS_SOURCE = slice(APP, '  let targets = null;', '  // attachments');

test('journal indexes preserve lookup semantics and invalidate on journal replacement', () => {
  const context = vm.createContext({
    state: {
      journal: {
        persons: [{ id: 'p1', nom: 'Alice' }, { id: 'p1', nom: 'Duplicate' }, { id: 'p2', nom: 'Bob' }],
        events: [
          { id: 'e1', titre: 'First', personnes: ['p1', 'p1'], tags: ['b', 'a', 'a', ' a '], emotions: [{ nom: 'joy' }, { nom: 'joy' }] },
          { id: 'e2', titre: 'Second', personnes: ['p2'], tags: ['b'], emotions: [] },
        ],
      },
    },
    getCurrentLanguage: () => 'en',
    evSpan: () => ({ inf: 0, sup: 0, known: true }),
  });
  vm.runInContext(INDEX_SOURCE, context);
  vm.runInContext(LOOKUP_SOURCE, context);
  assert.equal(vm.runInContext("personName('p1')", context), 'Alice');
  assert.equal(vm.runInContext("personName('missing')", context), 'missing');
  assert.equal(vm.runInContext("eventTitle('e1')", context), 'First');
  assert.equal(vm.runInContext("findEvent('e2').titre", context), 'Second');
  assert.equal(vm.runInContext("journalIndex().personEvents.get('p1').length", context), 1);
  assert.equal(vm.runInContext("journalIndex().personEvents.get('p2').length", context), 1);
  assert.deepEqual(Array.from(vm.runInContext('allTags()', context)), ['a', 'b']);
  assert.deepEqual(Array.from(vm.runInContext('allEmotions()', context)), ['joy']);
  const first = vm.runInContext('journalIndex()', context);
  assert.strictEqual(vm.runInContext('journalIndex()', context), first);

  context.state.journal = { persons: [{ id: 'p1', nom: 'Updated' }], events: [] };
  const second = vm.runInContext('journalIndex()', context);
  assert.notStrictEqual(second, first);
  assert.equal(vm.runInContext("personName('p1')", context), 'Updated');
  assert.equal(vm.runInContext('allTags().length', context), 0);
});

test('text search debounces rendering, keeps filter state current, and rejects stale timers', () => {
  const ids = ['rf-q', 'rf-pers', 'rf-tag', 'rf-emo', 'rf-prec', 'rf-statut',
    'rf-amin', 'rf-amax', 'rf-reset', 'rf-export', 'rf-count', 'rf-resultats'];
  const listeners = {};
  const elements = Object.fromEntries(ids.map((id) => [id, {
    value: '', textContent: '', innerHTML: '', classList: { toggle() {} }, focus() {},
    addEventListener: (type, listener) => { listeners[id] = listener; },
  }]));
  let pending = null;
  let cards = 0;
  const delays = [];
  const context = vm.createContext({
    app: { innerHTML: '' },
    state: {
      filters: { q: '', person: '', tag: '', emotion: '', precision: '', status: '', yearMin: '', yearMax: '', decade: '' },
      journal: { events: [{ id: 'ev1' }] }, refreshView: null,
    },
    document: { getElementById: (id) => elements[id] },
    location: { hash: '#/recherche' },
    viewGeneration: 0, searchTimer: null, SEARCH_DEBOUNCE_MS: 120,
    setTimeout: (callback, delay) => { pending = callback; delays.push(delay); return 1; },
    clearTimeout: () => { pending = null; },
    sortedPersons: () => [], allTags: () => [], allEmotions: () => [],
    PRECISION_VALUES: [], STATUSES: [], PRECISION_LABELS: {},
    translate: (message) => message, esc: (value) => String(value),
    passesFilters: () => true, byChrono: () => 0, describeFilters: () => '',
    eventCard: () => { cards += 1; return '<article>synthetic</article>'; },
  });
  vm.runInContext(SEARCH_SOURCE, context);
  context.renderSearch();
  assert.equal(cards, 1);
  elements['rf-q'].value = 'alpha';
  listeners['rf-q']();
  elements['rf-q'].value = 'alpha beta';
  listeners['rf-q']();
  assert.equal(context.state.filters.q, 'alpha beta');
  assert.equal(cards, 1);
  assert.equal(typeof pending, 'function');
  pending();
  assert.equal(cards, 2);
  assert.deepEqual(delays, [120, 120]);

  elements['rf-q'].value = 'gamma';
  listeners['rf-q']();
  const stale = pending;
  const staleSchedule = listeners['rf-q'];
  context.renderSearch();
  assert.equal(cards, 3);
  elements['rf-q'].value = 'stale input';
  staleSchedule();
  assert.equal(context.state.filters.q, 'gamma');
  stale();
  assert.equal(cards, 3);
});

test('animation-frame redraws are coalesced and have a timer fallback', () => {
  const frames = [];
  let calls = 0;
  const context = vm.createContext({
    requestAnimationFrame: (callback) => { frames.push(callback); return frames.length; },
    setTimeout: (callback) => { frames.push(callback); return 1; },
    callback: () => { calls += 1; },
  });
  vm.runInContext(REDRAW_SOURCE, context);
  const schedule = vm.runInContext('coalesceRedraw(callback)', context);
  schedule(); schedule(); schedule();
  assert.equal(frames.length, 1);
  assert.equal(calls, 0);
  frames.shift()();
  assert.equal(calls, 1);
  schedule();
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(calls, 2);

  const fallbackFrames = [];
  const fallback = vm.createContext({
    setTimeout: (callback) => { fallbackFrames.push(callback); return 1; },
    callback: () => { calls += 1; },
  });
  vm.runInContext(REDRAW_SOURCE, fallback);
  const fallbackSchedule = vm.runInContext('coalesceRedraw(callback)', fallback);
  fallbackSchedule(); fallbackSchedule();
  assert.equal(fallbackFrames.length, 1);
  fallbackFrames.shift()();
  assert.equal(calls, 3);
});

test('long mood histories emit bounded bars while statistics remain exact', () => {
  const context = vm.createContext({
    console,
    translate: (message) => message,
    esc: (value) => String(value),
    state: { journal: { humeurs: [] } },
  });
  vm.runInContext(DATE_SOURCE, context);
  vm.runInContext(MOOD_SOURCE, context);
  context.today = () => '2025-02-03';
  const start = Date.UTC(2024, 0, 1);
  context.state.journal.humeurs = Array.from({ length: 400 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    note: (i % 10) + 1,
    mot: '',
  }));
  context.state.journal.humeurs.push({ date: '2023-12-31', note: 10, mot: '' });
  const chart = vm.runInContext("moodChart(0, '2024-01-01')", context);
  assert.equal(chart.count, 400);
  assert.equal(chart.average, 5.5);
  assert.equal((chart.svg.match(/<rect /g) || []).length, 62);
  assert.match(chart.svg, /–/);
});

test('link targets and option HTML are built lazily and reused across renders', () => {
  let filterCalls = 0;
  let titleReads = 0;
  const events = ['Alpha', 'Beta', 'Gamma'].map((title, i) => ({
    id: `e${i}`,
    get titre() { titleReads += 1; return title; },
  }));
  const originalFilter = events.filter;
  events.filter = function (...args) { filterCalls += 1; return originalFilter.apply(this, args); };
  let addHandler;
  const message = { textContent: '' };
  const button = { addEventListener: (type, handler) => { addHandler = handler; } };
  const context = vm.createContext({
    ev: null,
    links: [],
    linksHost: {
      innerHTML: '',
      querySelectorAll: () => [],
      querySelector: () => ({ focus() {} }),
    },
    host: {
      querySelector: (selector) => selector === '#btn-add-lien' ? button : message,
    },
    state: { journal: { events } },
    getCurrentLanguage: () => 'en',
    translate: (message) => message,
    esc: (value) => String(value),
    markDirty() {},
  });
  vm.runInContext(`function setupLinks() {\n${LINKS_SOURCE}\nreturn { renderLinks, linkTargets, linkOptions };\n}`, context);
  context.setupLinks();
  assert.equal(filterCalls, 0);
  assert.equal(titleReads, 0);
  assert.equal(context.linksHost.innerHTML, '');

  addHandler();
  assert.equal(filterCalls, 1);
  assert.equal(context.links.length, 1);
  assert.equal((context.linksHost.innerHTML.match(/<option /g) || []).length, 3);
  const readsAfterFirstRender = titleReads;
  assert.ok(readsAfterFirstRender > 0);
  addHandler();
  assert.equal(filterCalls, 1);
  assert.equal(titleReads, readsAfterFirstRender);
  assert.equal(context.links.length, 2);
  assert.equal((context.linksHost.innerHTML.match(/<option /g) || []).length, 6);
});
