'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const I18N_PATH = path.join(ROOT, 'public', 'i18n.js');
const I18N_SOURCE = fs.readFileSync(I18N_PATH, 'utf8');
const {
  EN_MESSAGES,
  FR_MESSAGES,
  detectLanguage,
  translate,
} = require(I18N_PATH);

function placeholders(value) {
  return [...String(value).matchAll(/\{\{(\w+)\}\}/g)]
    .map((match) => match[1])
    .sort();
}

function decodeHtml(value) {
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (entity, name) => {
    if (name[0] !== '#') return entities[name.toLowerCase()];
    const radix = name[1].toLowerCase() === 'x' ? 16 : 10;
    const digits = radix === 16 ? name.slice(2) : name.slice(1);
    return String.fromCodePoint(Number.parseInt(digits, radix));
  });
}

function sourceKeys() {
  const files = [
    'public/app.js',
    'public/frise.js',
    'public/seances.js',
    'public/reglages.js',
    'public/horsligne.js',
    'public/index.html',
    'server.js',
  ];
  const keys = new Map();
  const add = (key, file) => {
    if (!keys.has(key)) keys.set(key, new Set());
    keys.get(key).add(file);
  };

  for (const relative of files) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    const literalPattern = /translate\(\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')/g;
    for (const match of source.matchAll(literalPattern)) {
      const key = vm.runInNewContext(match[1], Object.create(null), { timeout: 1000 });
      add(key, relative);
    }
    const attributePattern = /data-i18n(?:-placeholder|-title|-aria-label|-value|-content)?\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (const match of source.matchAll(attributePattern)) {
      const key = decodeHtml(match[1] ?? match[2]);
      // Server templates can populate the attribute from a fixed message at
      // runtime; those message keys are covered explicitly below.
      if (key.includes('${')) continue;
      add(key, relative);
    }
    assert.doesNotMatch(source, /translate\(\s*translate\(/, `${relative} contains a double translation`);
  }

  // Keys used by startI18n(), dynamic month arrays, AI field labels, and
  // known server errors translated at the client display boundary.
  add('mes-evenements — journal de vie local', 'public/i18n.js');
  const dynamicKeys = {
    'public/app.js': [
      'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
      'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
      'lieu', 'contexte',
      'exacte', 'approximative', 'fourchette', 'inconnue',
    ],
    'public/frise.js': [
      'janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin',
      'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.',
    ],
    'server.js': [
      'appareil non appairé',
      'trop d’essais : réessayez dans 15 minutes',
      'jeton invalide',
      'le PC connaît une autre phrase pour ce téléphone',
      'élément introuvable',
      'modifié ailleurs entre-temps',
      'à faire depuis le PC',
      'Écrivez d’abord un titre ou une description.',
      'Ollama n’est pas lancé ou aucun modèle n’est installé (voir Réglages).',
      'Aucune clé API Claude configurée (voir Réglages).',
      'IA désactivée (voir Réglages).',
      'sauvegarde introuvable',
      'route inconnue',
      'URL invalide',
      'identifiant invalide',
      'requête invalide',
      'journal verrouillé : phrase secrète requise',
      'Ollama n’a pas répondu en 3 minutes : le modèle est trop lourd pour ce PC, essayez-en un plus petit (voir Réglages).',
      'L’IA a refusé de traiter ce texte.',
      'Réponse vide de l’API Claude.',
      'Aucun code valide : générez-en un nouveau sur le PC.',
      'Trop d’essais : générez un nouveau code sur le PC.',
      'Code incorrect.',
    ],
  };
  for (const [file, fileKeys] of Object.entries(dynamicKeys)) {
    for (const key of fileKeys) add(key, file);
  }
  return keys;
}

function fakeElement(attributes = {}) {
  return {
    attributes: { ...attributes },
    textContent: '',
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name)
        ? this.attributes[name]
        : null;
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
  };
}

function browserContext(language) {
  const listeners = new Map();
  const document = {
    documentElement: { lang: '' },
    title: '',
    querySelectorAll: () => [],
  };
  const context = vm.createContext({
    navigator: { languages: [language] },
    document,
    window: {
      addEventListener(type, listener) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(listener);
      },
    },
    location: { reloadCount: 0, reload() { this.reloadCount += 1; } },
  });
  vm.runInContext(I18N_SOURCE, context, { filename: I18N_PATH });
  return { context, document, listeners };
}

test('detectLanguage follows browser preferences and falls back to French', () => {
  assert.equal(detectLanguage({ languages: ['en-US', 'en'] }), 'en');
  assert.equal(detectLanguage({ languages: ['fr-CA', 'fr'] }), 'fr');
  assert.equal(detectLanguage({ languages: ['de-DE', 'en-GB'] }), 'en');
  assert.equal(detectLanguage({ language: 'EN-us' }), 'en');
  assert.equal(detectLanguage({ language: 'de-DE' }), 'fr');
  assert.equal(detectLanguage({}), 'fr');
  assert.equal(detectLanguage({ languages: [] }), 'fr');
});

test('getCurrentLanguage drives locale-sensitive date formatting', () => {
  const english = browserContext('en-US');
  const french = browserContext('fr-CA');
  assert.equal(vm.runInContext('getCurrentLanguage()', english.context), 'en');
  assert.equal(vm.runInContext('getCurrentLanguage()', french.context), 'fr');
  const expression = 'new Date(2020, 0, 2).toLocaleDateString(getCurrentLanguage())';
  assert.equal(
    vm.runInContext(expression, english.context),
    new Date(2020, 0, 2).toLocaleDateString('en'),
  );
  assert.equal(
    vm.runInContext(expression, french.context),
    new Date(2020, 0, 2).toLocaleDateString('fr'),
  );
});

test('translate localizes messages, interpolates values, and preserves unknown keys', () => {
  assert.equal(translate('Saisie rapide', {}, 'fr'), 'Saisie rapide');
  assert.equal(translate('Saisie rapide', {}, 'en'), 'Quick entry');
  assert.equal(
    translate('JSON de la sélection ({{count}})', { count: 3 }, 'en'),
    'Selection JSON (3)',
  );
  assert.equal(translate('moyenne {{average}}/10', { average: 0 }, 'en'), 'average 0/10');
  assert.equal(translate('moyenne {{average}}/10', {}, 'en'), 'average {{average}}/10');
  assert.equal(translate('Untranslated source', {}, 'en'), 'Untranslated source');
  assert.equal(translate('toString', {}, 'en'), 'toString');
});

test('French and English catalogs have identical keys and placeholders', () => {
  assert.deepEqual(Object.keys(FR_MESSAGES).sort(), Object.keys(EN_MESSAGES).sort());
  assert.ok(Object.keys(EN_MESSAGES).length > 0);
  for (const [source, english] of Object.entries(EN_MESSAGES)) {
    assert.equal(typeof english, 'string', source);
    assert.ok(english.length > 0, source);
    assert.deepEqual(placeholders(english), placeholders(source), source);
    assert.equal(FR_MESSAGES[source], source);
  }
});

test('persisted date label paths use language-independent formatting', () => {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const presets = source.slice(source.indexOf('const PRESETS'), source.indexOf('function updateDateField'));
  assert.doesNotMatch(presets, /label:\s*translate\(/);
  assert.ok(presets.includes('label: `été ${a}`'));
  assert.ok(presets.includes("label: 'enfance'"));

  const readDate = source.slice(source.indexOf('function readDate(prefix)'), source.indexOf("const start = readDate('debut')"));
  assert.doesNotMatch(readDate, /fmtPretty\(/);
  assert.ok(readDate.includes('label: fmtPrettyFR(dateValue)'));
  assert.ok(readDate.includes('fmtPrettyFR(inf)'));
  assert.ok(readDate.includes('fmtPrettyFR(sup)'));

  const quickEntry = source.slice(source.indexOf('function readQuickEntry()'), source.indexOf("$('form-rapide').addEventListener"));
  assert.doesNotMatch(quickEntry, /label:\s*(?:fmtPretty|translate)\(/);
  assert.ok(quickEntry.includes('label: fmtPrettyFR(date)'));
  assert.ok(quickEntry.includes('label: `vers ${year}`'));
});

test('timeline month labels are consistent in English', () => {
  const abbreviatedToFull = {
    'janv.': 'janvier', 'févr.': 'février', mars: 'mars', 'avr.': 'avril',
    mai: 'mai', juin: 'juin', 'juil.': 'juillet', 'août': 'août',
    'sept.': 'septembre', 'oct.': 'octobre', 'nov.': 'novembre', 'déc.': 'décembre',
  };
  for (const [axisKey, fullKey] of Object.entries(abbreviatedToFull)) {
    assert.equal(EN_MESSAGES[axisKey], EN_MESSAGES[fullKey], axisKey);
  }
});

test('every literal translate() key and static data-i18n key is cataloged', () => {
  const keys = sourceKeys();
  const missing = [];
  for (const [key, files] of keys) {
    if (!Object.prototype.hasOwnProperty.call(EN_MESSAGES, key)
      || !Object.prototype.hasOwnProperty.call(FR_MESSAGES, key)) {
      missing.push(`${key} (${[...files].join(', ')})`);
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(keys.size > 0);
});

test('applyStaticTranslations handles text and all supported attributes', () => {
  const { context } = browserContext('en-US');
  const text = fakeElement({ 'data-i18n': 'Saisie rapide' });
  const cases = [
    ['placeholder', 'data-i18n-placeholder', 'Recherche…', 'placeholder'],
    ['title', 'data-i18n-title', 'Réglages', 'title'],
    ['aria', 'data-i18n-aria-label', 'Fermer (Échap)', 'aria-label'],
    ['value', 'data-i18n-value', 'Enregistrer', 'value'],
    ['content', 'data-i18n-content', 'Mon journal', 'content'],
  ].map(([name, dataAttribute, source, targetAttribute]) => ({
    name,
    targetAttribute,
    element: fakeElement({ [dataAttribute]: source }),
  }));
  const root = {
    querySelectorAll(selector) {
      if (selector === '[data-i18n]') return [text];
      const found = cases.find(({ element }) => selector === `[${Object.keys(element.attributes)[0]}]`);
      return found ? [found.element] : [];
    },
  };
  context.root = root;
  vm.runInContext('applyStaticTranslations(root)', context);
  assert.equal(text.textContent, 'Quick entry');
  for (const { name, targetAttribute, element } of cases) {
    const expected = translate(element.attributes[Object.keys(element.attributes)[0]], {}, 'en');
    assert.equal(element.attributes[targetAttribute], expected, name);
  }
});

test('startI18n sets language and title, translates static HTML, and reloads once on language change', () => {
  const { context, document, listeners } = browserContext('en-GB');
  vm.runInContext('startI18n(); startI18n();', context);
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(document.title, 'mes-evenements — local life journal');
  assert.equal(listeners.get('languagechange').length, 1);
  listeners.get('languagechange')[0]();
  assert.equal(context.location.reloadCount, 1);
});

test('the application loads i18n.js before its dependent scripts', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const i18nPosition = html.indexOf('<script src="i18n.js"></script>');
  assert.ok(i18nPosition >= 0);
  for (const file of ['app.js', 'frise.js', 'seances.js', 'reglages.js', 'horsligne.js']) {
    const position = html.indexOf(`<script src="${file}"></script>`);
    assert.ok(position > i18nPosition, `${file} must load after i18n.js`);
  }
});
