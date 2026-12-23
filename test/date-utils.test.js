'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const FRISE = fs.readFileSync(path.join(ROOT, 'public', 'frise.js'), 'utf8');
const SEANCES = fs.readFileSync(path.join(ROOT, 'public', 'seances.js'), 'utf8');

function slice(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing source slice ${start}`);
  return source.slice(from, to);
}

const DATE_SOURCE = slice(APP, 'const DAY_MS', 'function personName');
const MOOD_SOURCE = slice(APP, 'function today()', 'function renderMood');
const DAYS_SOURCE = slice(SEANCES, 'function daysBetween', 'async function saveEvent');
const SESSION_SOURCE = slice(SEANCES, 'function sortedSessions', 'function agenda');
const TIMELINE_SOURCE = slice(FRISE, 'const TIME_STEPS', 'RENDERERS.frise');

function baseContext() {
  const context = vm.createContext({
    console,
    ONGOING: 'en-cours',
    translate: (message) => message,
    esc: (value) => String(value),
    MONTHS: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    state: { journal: { events: [], chapitres: [], humeurs: [] }, timeline: { t0: null, t1: null } },
  });
  vm.runInContext(DATE_SOURCE, context);
  return context;
}

function registerTests() {
  test('strict ISO parsing rejects impossible dates and evSpan isolates legacy errors', () => {
    const context = baseContext();
    const invalid = ['2023-02-29', '2024-02-30', '2024-13-01', '2024-00-01', '2024-01-00', '2024-1-01', 'not-a-date'];
    for (const value of invalid) assert.equal(vm.runInContext(`parseISO(${JSON.stringify(value)})`, context), null, value);
    assert.equal(vm.runInContext("parseISO('2024-02-29')", context), Date.UTC(2024, 1, 29));
    assert.equal(vm.runInContext("fmtISO(parseISO('2024-03-10') + DAY_MS)", context), '2024-03-11');
    assert.equal(vm.runInContext("decade(parseISO('2020-01-01'))", context), 2020);
    assert.equal(vm.runInContext("fmtPrettyFR('2024-02-30')", context), '');

    context.event = { debut: { precision: 'exacte', borneInf: '2024-02-30', borneSup: '2024-02-30' }, fin: null };
    const invalidSpan = vm.runInContext('evSpan(event)', context);
    assert.equal(invalidSpan.inf, null);
    assert.equal(invalidSpan.sup, null);
    assert.equal(invalidSpan.known, false);
    context.event = { debut: { precision: 'fourchette', borneInf: '2024-05-10', borneSup: '2024-01-01' }, fin: null };
    assert.equal(vm.runInContext('evSpan(event).known', context), false);
    context.event = {
      debut: { precision: 'exacte', borneInf: '2024-02-29', borneSup: '2024-02-29' },
      fin: { precision: 'exacte', borneInf: '2024-03-02', borneSup: '2024-03-02' },
    };
    const span = vm.runInContext('evSpan(event)', context);
    assert.equal(span.known, true);
    assert.equal(span.inf, Date.UTC(2024, 1, 29));
    assert.equal(span.sup, Date.UTC(2024, 2, 2));
    context.event.fin = { precision: 'exacte', borneInf: '2024-02-30', borneSup: '2024-02-30' };
    assert.equal(vm.runInContext('evSpan(event).known', context), false);

    context.today = () => '2024-03-11';
    context.event = {
      debut: { precision: 'exacte', borneInf: '2024-03-01', borneSup: '2024-03-01' },
      fin: { precision: 'en-cours', borneInf: null, borneSup: null },
    };
    assert.equal(vm.runInContext('evSpan(event).sup', context), Date.UTC(2024, 2, 11));

    vm.runInContext(DAYS_SOURCE, context);
    vm.runInContext(SESSION_SOURCE, context);
    assert.equal(vm.runInContext("daysBetween('2024-03-09', '2024-03-11')", context), 2);
    assert.equal(vm.runInContext("describeDate('2024-02-30')", context), '2024-02-30');
    context.today = () => '2024-03-10';
    assert.equal(vm.runInContext("describeDate('2024-03-11')", context), '11 mars 2024 (demain)');
    context.state.journal.seances = [
      { id: 'invalid', date: '2024-02-30' },
      { id: 'valid', date: '2024-01-01' },
      { id: 'future', date: '2025-01-01' },
    ];
    assert.equal(vm.runInContext('lastSession().id', context), 'valid');
  });

  test('editor validation rejects invalid and reversed dates without swapping them', () => {
    const context = baseContext();
    context.msg = { textContent: '' };
    context.values = {};
    context.form = { querySelector: (selector) => ({ value: context.values[selector] ?? '' }) };
    const validation = slice(APP, '    let dateError = \'\';', '    const btn = form.querySelector');
    vm.runInContext(`function validateDate() {\n${validation}\nreturn { start, endRead, dateError };\n}`, context);
    const setDate = (prefix, precision, value, inf = '', sup = '') => {
      context.values[`[name="${prefix}-precision"]`] = precision;
      context.values[`[name="${prefix}-valeur"]`] = value;
      context.values[`[name="${prefix}-label"]`] = '';
      context.values[`[name="${prefix}-borneInf"]`] = inf;
      context.values[`[name="${prefix}-borneSup"]`] = sup;
    };

    setDate('debut', 'exacte', '2024-02-30');
    setDate('fin', 'inconnue', '');
    assert.equal(vm.runInContext('validateDate()', context), undefined);
    assert.equal(context.msg.textContent, 'Date invalide : utilisez le format AAAA-MM-JJ.');

    context.msg.textContent = '';
    setDate('debut', 'fourchette', '', '2024-05-10', '2024-01-01');
    assert.equal(vm.runInContext('validateDate()', context), undefined);
    assert.equal(context.msg.textContent, 'La fin est antérieure au début : vérifiez les dates.');

    context.msg.textContent = '';
    setDate('debut', 'exacte', '2024-05-10');
    setDate('fin', 'exacte', '2024-01-01');
    assert.equal(vm.runInContext('validateDate()', context), undefined);
    assert.equal(context.msg.textContent, 'La fin est antérieure au début : vérifiez les dates.');

    context.msg.textContent = '';
    setDate('debut', 'exacte', '2024-02-29');
    setDate('fin', 'inconnue', '');
    const valid = vm.runInContext('validateDate()', context);
    assert.equal(valid.dateError, '');
    assert.equal(valid.start.borneInf, '2024-02-29');
    assert.equal(valid.start.label, '29 février 2024');

    setDate('debut', 'exacte', '2024-02-29');
    setDate('fin', 'exacte', '2023-02-29');
    assert.equal(vm.runInContext('validateDate()', context), undefined);
    assert.equal(context.msg.textContent, 'Date invalide : utilisez le format AAAA-MM-JJ.');
  });

  test('flexible dates and timeline ticks follow real calendar months and years', () => {
    const context = baseContext();
    vm.runInContext(TIMELINE_SOURCE, context);
    const flexible = (value, end) => vm.runInContext(`parseFlexibleDate(${JSON.stringify(value)}, ${end})`, context);
    assert.equal(flexible('2024', false), '2024-01-01');
    assert.equal(flexible('2024', true), '2024-12-31');
    assert.equal(flexible('2024-02', false), '2024-02-01');
    assert.equal(flexible('2024-02', true), '2024-02-29');
    assert.equal(flexible('2023-02', true), '2023-02-28');
    assert.equal(flexible('2024-04', true), '2024-04-30');
    assert.equal(flexible('2024-02-29', false), '2024-02-29');
    for (const value of ['2024-13', '2024-00', '2024-02-30', '2023-02-29', '2024-01-01x']) {
      assert.equal(flexible(value, false), '', value);
      assert.equal(flexible(value, true), '', value);
    }

    const step = (unit, amount) => vm.runInContext(`TIME_STEPS.find(s => s.unit === '${unit}' && s.amount === ${amount})`, context);
    const month = step('month', 1), quarter = step('month', 3), year = step('year', 5), day = step('day', 1);
    context.month = month; context.quarter = quarter; context.year = year; context.day = day;
    assert.equal(vm.runInContext("fmtISO(firstTimelineTick(parseISO('2024-01-15'), month))", context), '2024-02-01');
    assert.equal(vm.runInContext("fmtISO(nextTimelineTick(parseISO('2024-02-01'), month))", context), '2024-03-01');
    assert.equal(vm.runInContext("fmtISO(firstTimelineTick(parseISO('2024-01-15'), quarter))", context), '2024-04-01');
    assert.equal(vm.runInContext("fmtISO(firstTimelineTick(parseISO('2021-06-15'), year))", context), '2025-01-01');
    assert.equal(vm.runInContext("fmtISO(nextTimelineTick(parseISO('2025-01-01'), year))", context), '2030-01-01');
    assert.equal(vm.runInContext("fmtISO(firstTimelineTick(parseISO('2024-03-09') + DAY_MS / 2, day))", context), '2024-03-10');
    assert.equal(vm.runInContext("fmtISO(nextTimelineTick(parseISO('2024-03-10'), day))", context), '2024-03-11');
    assert.equal(vm.runInContext("timelineTickLabel(parseISO('2025-01-01'), year)", context), '2025');
    assert.equal(vm.runInContext("timelineTickLabel(parseISO('2024-02-01'), month)", context), 'Feb 2024');
    assert.equal(vm.runInContext("timelineTickLabel(parseISO('2024-03-10'), day)", context), '10 Mar');

    context.today = () => '2024-03-11';
    context.chapter = { debut: '2024-02-30', fin: '' };
    assert.equal(vm.runInContext('chapterSpan(chapter)', context), null);
    context.chapter = { debut: '2024-02-01', fin: '2024-01-01' };
    assert.equal(vm.runInContext('chapterSpan(chapter)', context), null);
    context.chapter = { debut: '2024-02-01', fin: '2024-02-29' };
    assert.equal(vm.runInContext('chapterSpan(chapter).sup', context), Date.UTC(2024, 1, 29));
    context.chapter = { debut: '2024-02-01', fin: '' };
    assert.equal(vm.runInContext('chapterSpan(chapter).sup', context), Date.UTC(2024, 2, 11));
  });

  test('UTC date arithmetic and mood charts survive DST in real timezones', () => {
    for (const timezone of ['UTC', 'America/New_York', 'Europe/Paris']) {
      const result = timezoneProbe(timezone, '2024-03-11T04:00:00Z');
      assert.equal(result.utcToday, '2024-03-11', timezone);
      assert.equal(result.localToday, '2024-03-11', timezone);
      assert.equal(result.nextDay, '2024-03-11', timezone);
      assert.equal(result.springDays, 2, timezone);
      assert.equal(result.fallDays, 2, timezone);
      assert.equal(result.mood.count, 3, timezone);
      assert.equal(result.mood.average, 4, timezone);
      assert.deepEqual(result.mood.titles, ['9 mars 2024', '10 mars 2024', '11 mars 2024'], timezone);
    }
  });

  test('local today remains distinct from the UTC date-only formatter', () => {
    const utc = timezoneProbe('UTC', '2024-03-10T00:30:00Z');
    const newYork = timezoneProbe('America/New_York', '2024-03-10T00:30:00Z');
    assert.equal(utc.utcToday, '2024-03-10');
    assert.equal(utc.localToday, '2024-03-10');
    assert.equal(newYork.utcToday, '2024-03-10');
    assert.equal(newYork.localToday, '2024-03-09');
  });
}

function timezoneProbe(timezone, instant) {
  const result = spawnSync(process.execPath, [__filename], {
    encoding: 'utf8',
    env: { ...process.env, DATE_UTILS_CHILD: '1', TZ: timezone, FIXED_INSTANT: instant },
  });
  assert.equal(result.status, 0, `${timezone}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function runChildProbe() {
  const instant = Date.parse(process.env.FIXED_INSTANT);
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [instant])); }
    static now() { return instant; }
  }
  const context = vm.createContext({
    console,
    Date: FixedDate,
    ONGOING: 'en-cours',
    translate: (message) => message,
    esc: (value) => String(value),
    state: {
      journal: {
        humeurs: [
          { date: '2024-03-09', note: 2, mot: '' },
          { date: '2024-03-10', note: 4, mot: '' },
          { date: '2024-03-11', note: 6, mot: '' },
        ],
      },
    },
  });
  vm.runInContext(DATE_SOURCE, context);
  vm.runInContext(MOOD_SOURCE, context);
  vm.runInContext(DAYS_SOURCE, context);
  const result = vm.runInContext(`(() => {
    const chart = moodChart(0, '2024-03-09');
    return {
      utcToday: fmtISO(Date.now()),
      localToday: today(),
      nextDay: fmtISO(parseISO('2024-03-10') + DAY_MS),
      springDays: daysBetween('2024-03-09', '2024-03-11'),
      fallDays: daysBetween('2024-11-02', '2024-11-04'),
      mood: {
        count: chart.count,
        average: chart.average,
        titles: [...chart.svg.matchAll(/<title>(.*?) :/g)].map(match => match[1]),
      },
    };
  })()`, context);
  process.stdout.write(JSON.stringify(result));
}

if (process.env.DATE_UTILS_CHILD === '1') runChildProbe();
else registerTests();
