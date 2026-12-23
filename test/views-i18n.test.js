'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const SCRIPTS = ['i18n.js', 'app.js', 'frise.js', 'seances.js', 'reglages.js', 'horsligne.js']
  .map((file) => path.join(ROOT, 'public', file));

function localISO(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const today = localISO();
const journal = {
  version: 2,
  persons: [{ id: 'pers-1', nom: 'Alice', alias: 'Ally', note: 'Synthetic note', creeLe: '2020-01-01T00:00:00.000Z', modifieLe: '2020-01-01T00:00:00.000Z' }],
  events: [
    {
      id: 'ev-1', titre: 'Première rencontre', description: 'Synthetic description', type: 'evenement',
      debut: { precision: 'exacte', valeur: '2020-05-01', label: '', borneInf: '2020-05-01', borneSup: '2020-05-01' },
      fin: null, lieu: 'Paris', contexte: 'Travail', personnes: ['pers-1'],
      emotions: [{ nom: 'joie', intensite: 8 }], tags: ['famille'],
      aAborder: true, aAborderOrdre: 1, aAborderDepuis: '2020-01-01',
      tcc: { pensee: 'Synthetic thought', croyance: 80, pieges: ['tout-ou-rien'], alternative: 'Balanced thought', croyanceApres: 40, emotionApres: 4 },
      hypothese: 'Synthetic hypothesis', liens: [], piecesJointes: [],
      creeLe: '2020-01-01T00:00:00.000Z', modifieLe: '2020-01-01T00:00:00.000Z',
    },
    {
      id: 'ev-2', titre: 'Idée floue', description: '', type: 'evenement',
      debut: { precision: 'inconnue', valeur: '', label: '', borneInf: null, borneSup: null },
      fin: null, personnes: [], emotions: [], tags: [], liens: [], piecesJointes: [],
      creeLe: '2020-01-02T00:00:00.000Z', modifieLe: '2020-01-02T00:00:00.000Z',
    },
    {
      id: 'ev-3', titre: 'Période synthetic', description: '', type: 'evenement',
      debut: { precision: 'approximative', valeur: '', label: 'été 2019', borneInf: '2019-06-01', borneSup: '2019-08-31' },
      fin: { precision: 'en-cours', valeur: '', label: '', borneInf: null, borneSup: null },
      personnes: [], emotions: [], tags: ['travail'], liens: [], piecesJointes: [],
      creeLe: '2020-01-03T00:00:00.000Z', modifieLe: '2020-01-03T00:00:00.000Z',
    },
  ],
  seances: [{ id: 'sea-1', date: '2026-12-01', notes: 'Synthetic notes', compris: 'Synthetic understanding', pistes: 'Synthetic actions', humeurApres: 7, evenements: ['ev-1'], prochaineSeance: '2026-12-20', modifieLe: '2026-12-01T00:00:00.000Z' }],
  chapitres: [{ id: 'chap-1', nom: 'Synthetic chapter', debut: '2000-01-01', fin: '2010-12-31', couleur: '#5b5bd6' }],
  humeurs: [{ id: 'hum-1', date: today, note: 7, mot: 'Synthetic day' }],
  reglages: {
    ia: { mode: 'local', modeleLocal: '', modeleCloud: '' },
    questions: ['Synthetic question?'], acces: { reseau: false },
    prochaineSeance: '2026-12-20', anneeNaissance: 1990,
  },
};

function makeElement(id = '') {
  const target = {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    checked: false,
    open: false,
    files: [],
    dataset: {},
    style: {},
    clientWidth: 1000,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {},
    setAttribute() {}, getAttribute() { return null; },
    querySelector() { return makeElement(); },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {}, blur() {}, click() {}, remove() {}, before() {}, after() {},
    appendChild() {}, scrollIntoView() {}, requestSubmit() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 800 }; },
  };
  return new Proxy(target, {
    get(object, property) {
      if (property in object) return object[property];
      if (property === 'length') return 0;
      if (property === 'then' || property === Symbol.iterator) return undefined;
      return undefined;
    },
    set(object, property, value) { object[property] = value; return true; },
  });
}

function response(data) {
  return {
    ok: true, status: 200, statusText: 'OK', redirected: false,
    headers: { get: () => 'application/json' },
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

async function fetchStub(url) {
  const route = String(url);
  if (route === '/api/contexte') return response({ local: true, portReseau: 4327 });
  if (route === '/api/journal') return response(journal);
  if (route === '/api/sauvegardes') return response([]);
  if (route === '/api/acces') return response({ reseau: false, actif: false, erreur: '', port: 4327, adresses: [], appareils: [], code: null });
  if (route === '/api/ia/etat') return response({ mode: 'local', local: { disponible: false, modeles: [] }, cloud: { cleConfiguree: false } });
  return response({ ok: true });
}

function createApp(language) {
  const elements = new Map();
  const getElement = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  const document = {
    documentElement: { lang: '' },
    title: '',
    body: makeElement('body'),
    activeElement: null,
    visibilityState: 'visible',
    getElementById: getElement,
    querySelector: () => makeElement(),
    querySelectorAll: () => [],
    createElement: () => makeElement(),
    addEventListener() {}, contains: () => true,
  };
  const sandbox = {
    console, fetch: fetchStub, crypto: webcrypto, AbortSignal, structuredClone,
    TextEncoder, TextDecoder, btoa, atob, URL, URLSearchParams, Blob, queueMicrotask,
    document,
    location: { hostname: '127.0.0.1', hash: '', reload() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { languages: [language], language, userAgent: 'synthetic', clipboard: { writeText: async () => {} }, sendBeacon() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    isSecureContext: false, addEventListener() {}, scrollTo() {}, print() {}, confirm: () => true,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  const context = vm.createContext(sandbox);
  for (const file of SCRIPTS) vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  vm.runInContext(`state.journal = ${JSON.stringify(journal)}; state.context = { local: true }; startI18n();`, context);
  return { context, document, elements, getElement, app: getElement('app') };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

const routes = [
  ['', ['Saisie rapide', 'Comment ça va aujourd’hui ?', 'Besoin d’une idée ?'], ['Quick entry', 'How are you today?', 'Need an idea?']],
  ['#/frise', ['Frise chronologique', 'Réinitialiser les filtres'], ['Timeline', 'Reset filters']],
  ['#/seances', ['Prochaine séance', 'Ordre du jour', 'Historique'], ['Next session', 'Agenda', 'History']],
  ['#/recherche', ['<h2>Recherche</h2>', 'Rechercher dans les titres, descriptions, lieux, tags, personnes…', 'Exporter cette sélection →'], ['<h2>Search</h2>', 'Search titles, descriptions, locations, tags, people…', 'Export this selection →']],
  ['#/personnes', ['<h2>Personnes</h2>', 'Nom de la nouvelle personne', 'Aucune personne enregistrée.'], ['<h2>People</h2>', 'New person’s name', 'No people saved.']],
  ['#/recoupements', ['<h2>Recoupements</h2>', 'Matrice tag × personne (nombre d’événements communs)', 'Co-occurrences fréquentes : personne + émotion'], ['<h2>Cross-references</h2>', 'Tag × person matrix (number of shared events)', 'Frequent co-occurrences: person + emotion']],
  ['#/export', ['<h2>Export</h2>', 'Sauvegarde complète', 'Télécharger le JSON complet', '[exacte]'], ['<h2>Export</h2>', 'Full backup', 'Download full JSON', '[exact]']],
  ['#/reglages', ['Assistant IA', 'Sauvegardes automatiques'], ['AI assistant', 'Automatic backups']],
  ['#/personne/pers-1', ['← Toutes les personnes', 'Enregistrer la fiche'], ['← All people', 'Save record']],
];

async function checkLanguage(language) {
  const app = createApp(language);
  const english = language.startsWith('en');
  assert.equal(vm.runInContext('fmtPrettyFR("2019-06-15")', app.context), '15 juin 2019');
  assert.equal(vm.runInContext('fmtPretty("2019-06-15")', app.context), english ? '15 June 2019' : '15 juin 2019');
  assert.equal(vm.runInContext('PRESETS.ete(2019).label', app.context), 'été 2019');
  assert.equal(vm.runInContext('PRESETS.vers(2015).label', app.context), 'vers 2015');
  assert.equal(vm.runInContext('PRESETS.enfance().label', app.context), 'enfance');
  const results = {};
  for (const [route, frenchExpected, englishExpected] of routes) {
    app.context.location.hash = route;
    vm.runInContext('route()', app.context);
    await flush();
    const html = [app.app.innerHTML, ...[...app.elements.values()].map((element) => `${element.innerHTML}\n${element.textContent}`)].join('\n');
    assert.ok(app.app.innerHTML.length > 0, `${language} ${route} rendered empty content`);
    const expected = english ? englishExpected : frenchExpected;
    for (const text of expected) {
      // The persons view intentionally contains Alice, so the empty-state
      // assertion is checked only when it is expected to be visible.
      if (route === '#/personnes' && text === (english ? 'No people saved.' : 'Aucune personne enregistrée.')) continue;
      assert.ok(html.includes(text), `${language} ${route} missing ${JSON.stringify(text)}`);
    }
    results[route || '(default)'] = html.length;
  }

  // Async settings details must also be localized after their fetches resolve.
  app.context.location.hash = '#/reglages';
  vm.runInContext('route()', app.context);
  await flush();
  const aiDetails = app.getElement('ia-details').innerHTML;
  assert.ok(aiDetails.includes(english ? 'Ollama is not detected on this PC.' : 'Ollama n’est pas détecté sur ce PC.'), aiDetails);

  // The editor preserves technical values while translating visible labels.
  app.getElement('tiroir').hidden = true;
  vm.runInContext('openEditor(null)', app.context);
  const editor = app.getElement('tiroir-corps').innerHTML;
  assert.ok(editor.includes(english ? 'Create event' : 'Créer l’événement'));
  assert.ok(editor.includes(english ? '✨ Complete with AI' : '✨ Compléter avec l’IA'));
  assert.ok(editor.includes('data-preset="ete"'));
  assert.ok(editor.includes('value="exacte"'));
  assert.ok(app.getElement('tiroir-titre').textContent.includes(english ? 'New event' : 'Nouvel événement'));

  // Offline indicator: exact French plurals and natural English plurals.
  vm.runInContext(`offline.active = true; offline.mem = {}; offline.refusal = ''; offline.online = false;
    olConflicts = () => []; olQueue = () => [{ id: 1 }]; olUpdateIndicator();`, app.context);
  let indicator = vm.runInContext('olBar.innerHTML', app.context);
  assert.ok(indicator.includes(english ? '1 change kept on this phone' : '1 modification gardée sur ce téléphone'), indicator);
  vm.runInContext('olQueue = () => [{ id: 1 }, { id: 2 }]; olUpdateIndicator();', app.context);
  indicator = vm.runInContext('olBar.innerHTML', app.context);
  assert.ok(indicator.includes(english ? '2 changes kept on this phone' : '2 modifications gardées sur ce téléphone'));

  vm.runInContext('offline.online = true; olQueue = () => [{ id: 1 }]; olUpdateIndicator();', app.context);
  indicator = vm.runInContext('olBar.innerHTML', app.context);
  assert.ok(indicator.includes(english ? '1 change waiting to be sent.' : '1 modification en attente d’envoi.'));
  vm.runInContext('olQueue = () => [{ id: 1 }, { id: 2 }]; olUpdateIndicator();', app.context);
  indicator = vm.runInContext('olBar.innerHTML', app.context);
  assert.ok(indicator.includes(english ? '2 changes waiting to be sent.' : '2 modifications en attente d’envoi.'));

  vm.runInContext('olQueue = () => []; olConflicts = () => [{ id: 1 }]; olUpdateIndicator();', app.context);
  indicator = vm.runInContext('olBar.innerHTML', app.context);
  assert.ok(indicator.includes(english ? '1 change to review:' : '1 modification à vérifier :'));
  vm.runInContext('olConflicts = () => [{ id: 1 }, { id: 2 }]; olUpdateIndicator();', app.context);
  indicator = vm.runInContext('olBar.innerHTML', app.context);
  assert.ok(indicator.includes(english ? '2 changes to review:' : '2 modifications à vérifier :'));

  return results;
}

test('all application views render in French and English with synthetic data', async (t) => {
  const french = await checkLanguage('fr-FR');
  const english = await checkLanguage('en-US');
  t.diagnostic(`Rendered ${Object.keys(french).length} routes in FR and EN, plus editor, async settings, and offline plurals`);
});
