/* mes-evenements — timeline: events, life chapters,
   rows per person / per theme, emotion and mood curves. */
'use strict';

// Some French abbreviations are identical to full month names and share their
// catalog keys; English therefore uses full names consistently on the axis.
const MONTHS = ['janv.','févr.','mars','avr.','mai','juin','juil.','août','sept.','oct.','nov.','déc.'].map(m => translate(m));
const TIME_STEPS = [
  { unit: 'day', amount: 1, ms: DAY_MS },
  { unit: 'day', amount: 7, ms: 7 * DAY_MS },
  { unit: 'month', amount: 1, ms: 30 * DAY_MS },
  { unit: 'month', amount: 3, ms: 91 * DAY_MS },
  { unit: 'month', amount: 6, ms: 182 * DAY_MS },
  { unit: 'year', amount: 1, ms: 365 * DAY_MS },
  { unit: 'year', amount: 2, ms: 2 * 365 * DAY_MS },
  { unit: 'year', amount: 5, ms: 5 * 365 * DAY_MS },
  { unit: 'year', amount: 10, ms: 10 * 365 * DAY_MS },
  { unit: 'year', amount: 25, ms: 25 * 365 * DAY_MS },
];
// Keys match persisted precision values plus the internal 'periode' type: do not rename.
const EVENT_COLORS = { exacte: '#2e9e6a', approximative: '#e09a2c', fourchette: '#8b5cf6', periode: '#5b5bd6' };
const CHAPTER_COLORS = ['#5b5bd6', '#2e9e6a', '#e09a2c', '#d14343', '#0ea5b7', '#8b5cf6', '#c2649a', '#6b7280'];
const CURVE_COLORS = ['#d14343', '#5b5bd6', '#e09a2c', '#0ea5b7', '#8b5cf6', '#c2649a'];

function coalesceRedraw(callback) {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    const run = () => { pending = false; callback(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  };
}

function chapterSpan(c) {
  const inf = parseISO(c.debut);
  if (inf === null) return null;
  const sup = parseISO(c.fin || today());
  return sup === null || sup < inf ? null : { inf, sup };
}
function frameTimeline() {
  const f = state.timeline;
  const bounds = state.journal.events.map(evSpan).filter(s => s.known).flatMap(s => [s.inf, s.sup]);
  for (const c of state.journal.chapitres) {
    const span = chapterSpan(c);
    if (span) bounds.push(span.inf, span.sup);
  }
  if (bounds.length) {
    const min = Math.min(...bounds), max = Math.max(...bounds);
    const pad = Math.max(365 * DAY_MS, (max - min) * 0.06);
    f.t0 = min - pad; f.t1 = max + pad;
  } else { const n = parseISO(today()); f.t0 = n - 10 * 365 * DAY_MS; f.t1 = n; }
}

// « 2008 » -> 2008-01-01 (start) or 2008-12-31 (end); « 2008-09 » -> month; full date unchanged
function parseFlexibleDate(s, isEnd) {
  s = (s || '').trim();
  if (/^\d{4}$/.test(s)) {
    const result = isEnd ? `${s}-12-31` : `${s}-01-01`;
    return parseISO(result) === null ? '' : result;
  }
  if (/^\d{4}-\d{2}$/.test(s)) {
    const start = s + '-01';
    if (parseISO(start) === null) return '';
    if (!isEnd) return start;
    const [year, month] = s.split('-').map(Number);
    return fmtISO(utcDate(year, month, 0).getTime());
  }
  return parseISO(s) === null ? '' : s;
}
function firstTimelineTick(t0, step) {
  if (!Number.isFinite(t0)) return NaN;
  if (step.unit === 'day') {
    const size = step.amount * DAY_MS;
    return Math.ceil(t0 / size) * size;
  }
  const date = new Date(t0);
  if (step.unit === 'month') {
    const monthTick = (value) => {
      const year = Math.floor(value / 12);
      return utcDate(year, value - year * 12, 1).getTime();
    };
    let aligned = Math.ceil((date.getUTCFullYear() * 12 + date.getUTCMonth()) / step.amount) * step.amount;
    let tick = monthTick(aligned);
    if (tick < t0) { aligned += step.amount; tick = monthTick(aligned); }
    return tick;
  }
  let year = Math.ceil(date.getUTCFullYear() / step.amount) * step.amount;
  let tick = utcDate(year, 0, 1).getTime();
  if (tick < t0) { year += step.amount; tick = utcDate(year, 0, 1).getTime(); }
  return tick;
}
function nextTimelineTick(t, step) {
  if (step.unit === 'day') return t + step.amount * DAY_MS;
  const date = new Date(t);
  return step.unit === 'month'
    ? utcDate(date.getUTCFullYear(), date.getUTCMonth() + step.amount, 1).getTime()
    : utcDate(date.getUTCFullYear() + step.amount, 0, 1).getTime();
}
function timelineTickLabel(t, step) {
  const date = new Date(t);
  if (step.unit === 'year') return String(date.getUTCFullYear());
  if (step.unit === 'month') return MONTHS[date.getUTCMonth()] + ' ' + date.getUTCFullYear();
  return date.getUTCDate() + ' ' + MONTHS[date.getUTCMonth()];
}
function shortYear(iso) { return iso ? iso.slice(0, 4) : ''; }

RENDERERS.frise = renderTimeline;
function renderTimeline() {
  const f = state.timeline;
  if (f.t0 === null || f.t1 === null) frameTimeline();

  app.innerHTML = `
  <div class="entete-vue"><h2>${esc(translate('Frise chronologique'))}</h2><span class="muted" id="frise-compte"></span></div>
  <div class="panneau">
    <div class="barre-filtres">
      <select id="f-pers" aria-label="${esc(translate('Personne'))}"></select>
      <select id="f-tag" aria-label="${esc(translate('Tag'))}"></select>
      <select id="f-emo" aria-label="${esc(translate('Émotion'))}"></select>
      <select id="f-prec" aria-label="${esc(translate('Précision de la date'))}"></select>
      <select id="f-statut" aria-label="${esc(translate('En cours ou terminé'))}"></select>
      <input type="number" id="f-amin" placeholder="${esc(translate('depuis (année)'))}" aria-label="${esc(translate('depuis l’année'))}" value="${esc(f.fYearMin)}">
      <input type="number" id="f-amax" placeholder="${esc(translate('jusqu’à (année)'))}" aria-label="${esc(translate('jusqu’à l’année'))}" value="${esc(f.fYearMax)}">
      <button type="button" class="lien" id="f-reset">${esc(translate('Réinitialiser les filtres'))}</button>
    </div>
    <div class="frise-controles">
      <button id="z-out" title="${esc(translate('Dézoomer'))}" aria-label="${esc(translate('Dézoomer'))}">−</button><button id="z-in" title="${esc(translate('Zoomer'))}" aria-label="${esc(translate('Zoomer'))}">+</button>
      <button id="z-all">${esc(translate('Tout voir'))}</button>
      <span class="separateur"></span>
      <div class="segmente" role="radiogroup" aria-label="${esc(translate('Disposition'))}">
        ${[['compacte', translate('Compacte')], ['personne', translate('Par personne')], ['tag', translate('Par thème')]].map(([v, l]) =>
          `<button type="button" role="radio" data-dispo="${v}" aria-checked="${f.layout === v}" class="${f.layout === v ? 'actif' : ''}">${l}</button>`).join('')}
      </div>
      <label class="interrupteur" style="margin:0"><input type="checkbox" id="f-courbe" ${f.curve ? 'checked' : ''}><span></span> ${esc(translate('Courbe des émotions'))}</label>
      <select id="f-courbe-emo" aria-label="${esc(translate('Émotions de la courbe'))}" ${f.curve ? '' : 'hidden'}></select>
      <label class="case" ${f.curve ? '' : 'hidden'} id="f-courbe-hum-l"><input type="checkbox" id="f-courbe-hum" ${f.curveMood ? 'checked' : ''}> ${esc(translate('humeur du jour'))}</label>
    </div>
    <div id="frise-wrap"><svg id="frise-svg" role="img" aria-label="${esc(translate('Frise chronologique des événements'))}"></svg></div>
    <div class="legende">
      <span style="color:var(--exacte)">${esc(translate('point = date exacte'))}</span>
      <span style="color:var(--approx)">${esc(translate('zone orange = approximative'))}</span>
      <span style="color:var(--fourchette)">${esc(translate('zone violette = fourchette'))}</span>
      <span style="color:var(--accent)">${esc(translate('barre = période'))}</span>
      <span style="color:var(--inconnue)">${esc(translate('gris = date inconnue'))}</span>
      <span class="muted">${esc(translate('Molette ou +/− = zoom · glisser = se déplacer · clic = ouvrir'))}</span>
    </div>
  </div>
  <div class="panneau" id="panneau-chapitres"></div>`;

  const $ = (id) => document.getElementById(id);
  const fillSelects = () => {
    const opts = (empty, list, current, val = x => x, lib = x => x) =>
      `<option value="">${esc(empty)}</option>` + list.map(x => `<option value="${esc(val(x))}" ${current === val(x) ? 'selected' : ''}>${esc(lib(x))}</option>`).join('');
    const alpha = (l) => [...l].sort((a, b) => a.localeCompare(b, getCurrentLanguage()));
    $('f-pers').innerHTML = opts(translate('Toutes les personnes'), sortedPersons(), f.fPerson, p => p.id, p => p.nom);
    $('f-tag').innerHTML = opts(translate('Tous les tags'), alpha(allTags()), f.fTag);
    $('f-emo').innerHTML = opts(translate('Toutes les émotions'), alpha(allEmotions()), f.fEmotion);
    $('f-prec').innerHTML = opts(translate('Toutes les précisions'), PRECISION_VALUES, f.fPrecision, x => x, x => PRECISION_LABELS[x]);
    $('f-statut').innerHTML = opts(translate('En cours ou non'), STATUSES, f.fStatus, x => x[0], x => x[1]);
    $('f-courbe-emo').innerHTML = opts(translate('5 émotions principales'), alpha(allEmotions()), f.curveEmotion);
  };
  fillSelects();

  const svg = $('frise-svg');
  const W = () => svg.clientWidth || 1000;
  const ML = () => f.layout === 'compacte' ? 50 : 140;
  const MR = 20;
  const x = (ms) => ML() + (ms - f.t0) / (f.t1 - f.t0) * (W() - ML() - MR);
  const invx = (px) => f.t0 + (px - ML()) / (W() - ML() - MR) * (f.t1 - f.t0);
  const FIELDS = [['f-pers', 'fPerson'], ['f-tag', 'fTag'], ['f-emo', 'fEmotion'], ['f-prec', 'fPrecision'], ['f-statut', 'fStatus'], ['f-amin', 'fYearMin'], ['f-amax', 'fYearMax']];

  function draw() {
    if (!document.contains(svg)) return;
    for (const [id, key] of FIELDS) $(id).classList.toggle('actif', !!f[key]);
    const filters = { person: f.fPerson, tag: f.fTag, emotion: f.fEmotion, precision: f.fPrecision, status: f.fStatus, yearMin: f.fYearMin, yearMax: f.fYearMax };
    const all = state.journal.events;
    const evs = all.filter(ev => passesFilters(ev, filters));
    const knownEvents = evs.filter(ev => evSpan(ev).known);
    const unknownEvents = evs.filter(ev => !evSpan(ev).known);
    $('frise-compte').textContent = translate('{{shown}} événement(s) affiché(s){{sur}}{{sansDate}}', {
      shown: evs.length,
      sur: evs.length !== all.length ? translate(' sur {{total}}', { total: all.length }) : '',
      sansDate: unknownEvents.length ? translate(' · {{count}} sans date', { count: unknownEvents.length }) : '',
    });

    const chapters = state.journal.chapitres.filter(c => chapterSpan(c) !== null);
    const Y_AXE = 22;
    const Y0 = chapters.length ? 52 : 30;     // start of the event zone
    const CHAR_W = 5.8, laneH = 24, GAP = 8;

    // ---- geometry of each event
    const geom = (ev) => {
      const s = evSpan(ev);
      const type = isPeriod(ev) ? 'periode' : ev.debut.precision;
      const labelW = ev.titre.length * CHAR_W + 16;
      const x1 = x(s.inf), x2 = Math.max(x(s.sup), x1 + 5);
      return { ev, x1, x2, type, labelW, inside: type !== 'exacte' && (x2 - x1) > labelW + 10 };
    };
    // ---- row packing without overlap (labels included)
    const arrange = (items) => {
      const lanes = [];
      for (const it of items.sort((a, b) => a.x1 - b.x1)) {
        const markerEnd = it.type === 'exacte' ? it.x1 + 10 : it.x2;
        const occupiedEnd = it.inside ? it.x2 : markerEnd + it.labelW;
        let lane = lanes.find(l => l.lastX < it.x1 - GAP);
        if (!lane) { lane = { lastX: -1e9, y: lanes.length }; lanes.push(lane); }
        it.lane = lane.y; lane.lastX = occupiedEnd;
      }
      return Math.max(1, lanes.length);
    };

    // ---- groups: a single one (compacte) or one per person / per theme
    let groups;
    if (f.layout === 'compacte') groups = [{ name: '', evs: knownEvents }];
    else {
      const keyFn = f.layout === 'personne' ? (ev) => (ev.personnes || []) : (ev) => (ev.tags || []);
      const names = f.layout === 'personne'
        ? sortedPersons().map(p => ({ id: p.id, name: p.nom }))
        : [...new Set(knownEvents.flatMap(e => e.tags || []))].sort((a, b) => a.localeCompare(b, getCurrentLanguage())).map(t => ({ id: t, name: '#' + t }));
      groups = names.map(g => ({ name: g.name, evs: knownEvents.filter(ev => keyFn(ev).includes(g.id)) })).filter(g => g.evs.length);
      const ungrouped = knownEvents.filter(ev => !keyFn(ev).length);
      if (ungrouped.length) groups.push({ name: f.layout === 'personne' ? translate('Sans personne') : translate('Sans thème'), evs: ungrouped });
    }
    let y = Y0;
    const items = [];
    for (const g of groups) {
      const its = g.evs.map(geom);
      const n = arrange(its);
      g.y = y; g.h = n * laneH + (f.layout === 'compacte' ? 0 : 10);
      for (const it of its) { it.y = y + it.lane * laneH + (f.layout === 'compacte' ? 0 : 5); items.push(it); }
      y += g.h;
    }
    if (!groups.length) y += laneH;
    const eventsEndY = y + 6;

    // ---- emotion curve
    const COURBE_H = f.curve ? 150 : 0;
    const curveTopY = eventsEndY + 14;
    const unknownZoneH = unknownEvents.length ? 46 : 0;
    const unknownZoneY = curveTopY + (COURBE_H ? COURBE_H + 14 : 0);
    const height = Math.max(160, unknownZoneY + unknownZoneH + 12);
    svg.setAttribute('height', height);
    svg.setAttribute('viewBox', `0 0 ${W()} ${height}`);

    let out = `<defs><linearGradient id="grad-en-cours" x1="0" x2="1" y1="0" y2="0">
      <stop offset="0" stop-color="${EVENT_COLORS.periode}"/><stop offset="0.85" stop-color="${EVENT_COLORS.periode}"/>
      <stop offset="1" stop-color="${EVENT_COLORS.periode}" stop-opacity="0.25"/></linearGradient></defs>`;
    // chapters (in the background)
    chapters.forEach((c, i) => {
      const span = chapterSpan(c);
      const a = x(span.inf), b = x(span.sup + DAY_MS);
      if (b < ML() || a > W() - MR) return;
      const xa = Math.max(a, ML()), xb = Math.min(b, W() - MR);
      const color = c.couleur || CHAPTER_COLORS[i % CHAPTER_COLORS.length];
      out += `<rect class="chapitre" data-chap="${c.id}" x="${xa}" y="${Y_AXE + 4}" width="${Math.max(xb - xa, 2)}" height="${height - Y_AXE - 10}" fill="${color}" opacity="0.07"><title>${esc(c.nom)}</title></rect>
              <rect class="chapitre" data-chap="${c.id}" x="${xa}" y="${Y_AXE + 6}" width="${Math.max(xb - xa, 2)}" height="18" rx="4" fill="${color}" opacity="0.85"><title>${esc(c.nom)} (${shortYear(c.debut)}–${shortYear(c.fin) || esc(translate('aujourd’hui'))})</title></rect>`;
      if (xb - xa > 30) out += `<text class="chap-label" x="${xa + 6}" y="${Y_AXE + 19}" font-size="10.5">${esc(c.nom.slice(0, Math.floor((xb - xa - 10) / 6)))}</text>`;
    });

    // time axis: approximate steps choose density; real ticks follow the UTC calendar
    const span = f.t1 - f.t0;
    const step = TIME_STEPS.find(s => span / s.ms <= Math.max(4, (W() - ML()) / 90)) || TIME_STEPS[TIME_STEPS.length - 1];
    let t = firstTimelineTick(f.t0, step);
    let tickCount = 0;
    while (t <= f.t1 && tickCount++ < 1000) {
      const px = x(t);
      if (px >= ML()) {
        const lbl = timelineTickLabel(t, step);
        out += `<line x1="${px}" y1="${Y_AXE}" x2="${px}" y2="${height - 8}"/>
                <text x="${px}" y="${Y_AXE - 8}" font-size="10" text-anchor="middle">${lbl}</text>`;
      }
      t = nextTimelineTick(t, step);
    }
    out += `<line class="axe" x1="${ML()}" y1="${Y_AXE}" x2="${W() - MR}" y2="${Y_AXE}"/>`;

    // group headers
    if (f.layout !== 'compacte') {
      groups.forEach((g, i) => {
        if (i) out += `<line class="sep-groupe" x1="8" y1="${g.y}" x2="${W() - MR}" y2="${g.y}"/>`;
        out += `<text class="nom-groupe" x="10" y="${g.y + Math.min(g.h / 2, 16) + 4}" font-size="11.5">${esc(g.name.slice(0, 20))}</text>`;
      });
    }
    if (!evs.length) out += `<text x="${W() / 2}" y="${Y0 + 16}" font-size="13" text-anchor="middle" class="vide">${esc(translate('Aucun événement ne correspond aux filtres.'))}</text>`;

    // events
    for (const it of items) {
      const yy = it.y;
      const c = EVENT_COLORS[it.type];
      const title = esc(it.ev.titre);
      const info = esc(it.ev.debut.label || '');
      const selClass = f.selection === it.ev.id ? ' selectionne' : '';
      if (it.type === 'periode') {
        const w = Math.max(it.x2 - it.x1, 10);
        if (isOngoing(it.ev)) {
          // ongoing: bar up to today, faded right end + arrow
          out += `<rect class="ev-item${selClass}" data-ev="${it.ev.id}" x="${it.x1}" y="${yy}" width="${w}" height="14" rx="7" fill="url(#grad-en-cours)" opacity="0.85"><title>${title} — ${esc(translate('en cours depuis'))} ${info || fmtPretty(it.ev.debut.borneInf)}</title></rect>
                  <path class="fleche-en-cours" d="M${it.x1 + w + 2} ${yy + 2} l6 5 l-6 5" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>`;
        } else {
          out += `<rect class="ev-item${selClass}" data-ev="${it.ev.id}" x="${it.x1}" y="${yy}" width="${w}" height="14" rx="7" fill="${c}" opacity="0.85"><title>${title}</title></rect>`;
        }
        out += it.inside
          ? `<text class="ev-label-in" x="${(it.x1 + it.x2) / 2}" y="${yy + 10.5}" font-size="10.5" text-anchor="middle">${title}</text>`
          : `<text class="ev-item ev-label" data-ev="${it.ev.id}" x="${it.x2 + (isOngoing(it.ev) ? 14 : 7)}" y="${yy + 10.5}" font-size="10.5">${title}</text>`;
      } else if (it.type === 'exacte') {
        out += `<circle class="ev-item${selClass}" data-ev="${it.ev.id}" cx="${it.x1}" cy="${yy + 7}" r="5.5" fill="${c}" stroke-width="1.5"><title>${title} — ${info}</title></circle>
                <text class="ev-item ev-label" data-ev="${it.ev.id}" x="${it.x1 + 10}" y="${yy + 10.5}" font-size="10.5">${title}</text>`;
      } else {
        const op = it.type === 'fourchette' ? 0.16 : 0.26;
        out += `<rect class="ev-item${selClass}" data-ev="${it.ev.id}" x="${it.x1}" y="${yy}" width="${Math.max(it.x2 - it.x1, 12)}" height="14" rx="4" fill="${c}" opacity="${op}" stroke="${c}" stroke-opacity="0.55" stroke-width="1"><title>${title} — ${info}</title></rect>
                <circle class="ev-item" data-ev="${it.ev.id}" cx="${it.x1}" cy="${yy + 7}" r="4" fill="${c}" stroke-width="1"><title>${title} — ${info}</title></circle>`;
        out += it.inside
          ? `<text class="ev-label" x="${(it.x1 + it.x2) / 2}" y="${yy + 10.5}" font-size="10.5" text-anchor="middle" pointer-events="none">${title}</text>`
          : `<text class="ev-item ev-label" data-ev="${it.ev.id}" x="${it.x2 + 7}" y="${yy + 10.5}" font-size="10.5">${title}</text>`;
      }
      if (it.ev.aAborder) out += `<text x="${it.x1 - 4}" y="${yy + 2}" font-size="10" text-anchor="end" class="epingle">📌</text>`;
    }

    // emotion curve (intensity over time) + mood of the day
    if (COURBE_H) {
      const y0 = curveTopY, h = COURBE_H - 20;
      const yv = (v) => y0 + 16 + h - (v / 10) * h;
      out += `<rect class="fond-courbe" x="${ML()}" y="${y0}" width="${W() - ML() - MR}" height="${COURBE_H}" rx="8"/>
              <clipPath id="clip-courbe"><rect x="${ML()}" y="${y0}" width="${W() - ML() - MR}" height="${COURBE_H}"/></clipPath>`;
      for (const v of [0, 5, 10]) out += `<text x="${ML() - 6}" y="${yv(v) + 3}" font-size="9" text-anchor="end">${v}</text><line class="grille-courbe" x1="${ML()}" y1="${yv(v)}" x2="${W() - MR}" y2="${yv(v)}"/>`;
      out += '<g clip-path="url(#clip-courbe)">';
      const emotionNames = f.curveEmotion ? [f.curveEmotion] : allEmotions().slice(0, 5);
      const legend = [];
      emotionNames.forEach((name, i) => {
        const points = knownEvents.flatMap(ev => (ev.emotions || []).filter(e => e.nom.toLowerCase() === name.toLowerCase())
          .map(e => { const s = evSpan(ev); return { t: (s.inf + s.sup) / 2, v: e.intensite, ev }; }))
          .sort((a, b) => a.t - b.t);
        if (!points.length) return;
        const color = CURVE_COLORS[i % CURVE_COLORS.length];
        legend.push([name, color]);
        out += `<polyline class="courbe" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" points="${points.map(p => `${x(p.t)},${yv(p.v)}`).join(' ')}"/>`;
        for (const p of points) out += `<circle class="ev-item point-courbe" data-ev="${p.ev.id}" cx="${x(p.t)}" cy="${yv(p.v)}" r="3.5" fill="${color}"><title>${esc(name)} ${p.v}/10 — ${esc(p.ev.titre)}</title></circle>`;
      });
      if (f.curveMood && state.journal.humeurs.length) {
        const points = [...state.journal.humeurs].flatMap((hm) => {
          const day = parseISO(hm.date);
          return day === null ? [] : [{ t: day + DAY_MS / 2, v: hm.note, hm }];
        }).sort((a, b) => a.t - b.t);
        legend.push([translate('humeur du jour'), 'var(--attenue)']);
        out += `<polyline class="courbe-humeur" fill="none" stroke-width="1.5" stroke-dasharray="4 3" points="${points.map(p => `${x(p.t)},${yv(p.v)}`).join(' ')}"/>`;
        for (const p of points) out += `<circle class="point-humeur" cx="${x(p.t)}" cy="${yv(p.v)}" r="2.5"><title>${fmtPretty(p.hm.date)} : ${esc(translate('humeur'))} ${p.v}/10${p.hm.mot ? ' — ' + esc(p.hm.mot) : ''}</title></circle>`;
      }
      out += '</g>';
      let lx = ML() + 10;
      for (const [name, color] of legend) {
        out += `<circle cx="${lx}" cy="${y0 + 11}" r="4" style="fill:${color}"/><text x="${lx + 8}" y="${y0 + 14}" font-size="10.5">${esc(name)}</text>`;
        lx += name.length * 6 + 28;
      }
      if (!legend.length) out += `<text x="${ML() + 10}" y="${y0 + 14}" font-size="10.5">${esc(translate('Aucune émotion notée sur les événements affichés.'))}</text>`;
    }

    // unknown dates zone (compact band at the bottom)
    if (unknownEvents.length) {
      const zy = unknownZoneY;
      out += `<rect class="zone-inconnue" x="${ML()}" y="${zy}" width="${W() - ML() - MR}" height="${unknownZoneH - 12}" stroke-dasharray="4 3" rx="6"/>
              <text x="${ML() + 8}" y="${zy + 15}" font-size="10" font-style="italic">${esc(translate('date inconnue'))}</text>`;
      const availableWidth = Math.max(W() - ML() - MR - 100, 80);
      const spacing = Math.min(170, availableWidth / unknownEvents.length);
      unknownEvents.forEach((ev, i) => {
        const cx = ML() + 100 + spacing * i + spacing / 2;
        const selClass = f.selection === ev.id ? ' selectionne' : '';
        out += `<circle class="ev-item${selClass}" data-ev="${ev.id}" cx="${cx}" cy="${zy + 26}" r="5" fill="#98a2b3" stroke-width="1.2"><title>${esc(ev.titre)}</title></circle>
                <text class="ev-item ev-label" data-ev="${ev.id}" x="${cx + 9}" y="${zy + 30}" font-size="10.5">${esc(ev.titre.slice(0, Math.max(6, Math.floor((spacing - 20) / 6))))}</text>`;
      });
    }
    svg.innerHTML = out;
  }
  const scheduleDraw = coalesceRedraw(draw);
  f.redraw = scheduleDraw;
  state.refreshView = () => { fillSelects(); scheduleDraw(); renderChapters(); };
  draw();
  renderChapters();

  // ---- interactions
  svg.addEventListener('click', (e) => {
    if (dragState.moved) return;
    const ev = findEvent(e.target.dataset?.ev);
    if (ev) return openEditor(ev);
    const chap = e.target.dataset?.chap;
    if (chap) editChapter(chap);
  });
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = svg.getBoundingClientRect();
    zoom(e.deltaY > 0 ? 1.25 : 0.8, invx((e.clientX - rect.left) * (W() / rect.width)));
  }, { passive: false });
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragState.active = { x: e.clientX, t0: f.t0, t1: f.t1, width: W() - ML() - MR, id: e.pointerId };
    dragState.moved = false;
  });

  function zoom(factor, center = (f.t0 + f.t1) / 2) {
    const minSpan = 30 * DAY_MS, maxSpan = 120 * 365 * DAY_MS;
    let n0 = center - (center - f.t0) * factor, n1 = center + (f.t1 - center) * factor;
    if (n1 - n0 < minSpan) { const m = (n0 + n1) / 2; n0 = m - minSpan / 2; n1 = m + minSpan / 2; }
    if (n1 - n0 > maxSpan) { const m = (n0 + n1) / 2; n0 = m - maxSpan / 2; n1 = m + maxSpan / 2; }
    f.t0 = n0; f.t1 = n1; scheduleDraw();
  }
  $('z-in').addEventListener('click', () => zoom(0.7));
  $('z-out').addEventListener('click', () => zoom(1.4));
  $('z-all').addEventListener('click', () => { frameTimeline(); scheduleDraw(); });

  for (const [id, key] of FIELDS) $(id).addEventListener('input', (e) => { f[key] = e.target.value; scheduleDraw(); });
  $('f-reset').addEventListener('click', () => { for (const [, key] of FIELDS) f[key] = ''; renderTimeline(); });
  app.querySelectorAll('[data-dispo]').forEach(b => b.addEventListener('click', () => {
    f.layout = b.dataset.dispo;
    app.querySelectorAll('[data-dispo]').forEach(x => { x.classList.toggle('actif', x === b); x.setAttribute('aria-checked', x === b); });
    scheduleDraw();
  }));
  $('f-courbe').addEventListener('change', (e) => {
    f.curve = e.target.checked;
    $('f-courbe-emo').hidden = !f.curve; $('f-courbe-hum-l').hidden = !f.curve;
    scheduleDraw();
  });
  $('f-courbe-emo').addEventListener('input', (e) => { f.curveEmotion = e.target.value; scheduleDraw(); });
  $('f-courbe-hum').addEventListener('change', (e) => { f.curveMood = e.target.checked; scheduleDraw(); });
}

// drag to pan (mouse, finger, stylus): listeners attached only once
const dragState = { active: null, moved: false };
window.addEventListener('pointermove', (e) => {
  const d = dragState.active;
  if (!d || e.pointerId !== d.id) return;
  const dx = e.clientX - d.x;
  if (!dragState.moved && Math.abs(dx) > 4) {
    dragState.moved = true;
    const svg = document.getElementById('frise-svg');
    svg?.classList.add('glisse');
    try { svg?.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
  }
  if (!dragState.moved) return;
  const dms = -dx / d.width * (d.t1 - d.t0);
  state.timeline.t0 = d.t0 + dms; state.timeline.t1 = d.t1 + dms;
  state.timeline.redraw?.();
});
const endDrag = () => {
  dragState.active = null;
  document.getElementById('frise-svg')?.classList.remove('glisse');
  setTimeout(() => { dragState.moved = false; }, 0);
};
window.addEventListener('pointerup', endDrag);
window.addEventListener('pointercancel', endDrag);
window.addEventListener('resize', () => { if (state.view === 'frise') state.timeline.redraw?.(); });

// ---------- life chapters ----------
let editedChapterId = null;
function editChapter(id) {
  editedChapterId = id;
  renderChapters();
  const p = document.getElementById('panneau-chapitres');
  p?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  p?.querySelector('#ch-nom')?.focus();
}
function renderChapters() {
  const el = document.getElementById('panneau-chapitres');
  if (!el) return;
  const chs = [...state.journal.chapitres].sort((a, b) => (a.debut || '').localeCompare(b.debut || ''));
  const c = chs.find(x => x.id === editedChapterId) || null;
  const defaultColor = CHAPTER_COLORS[chs.length % CHAPTER_COLORS.length];
  el.innerHTML = `
    <div class="entete-vue"><h3 style="margin:0">${esc(translate('Chapitres de vie'))}</h3>
      <span class="muted">${esc(translate('De grandes périodes (enfance, études, un lieu, une relation) affichées en fond de frise.'))}</span></div>
    <div class="liste-chapitres">
      ${chs.map(x => `<button type="button" class="chip-chapitre ${x.id === editedChapterId ? 'actif' : ''}" data-id="${x.id}" style="--c:${x.couleur}">
        <i></i>${esc(x.nom)} <span class="muted">${shortYear(x.debut)}–${shortYear(x.fin) || esc(translate('auj.'))}</span></button>`).join('') || `<span class="muted">${esc(translate('Aucun chapitre pour l’instant.'))}</span>`}
    </div>
    <form id="form-chapitre" class="ligne form-chapitre" autocomplete="off">
      <div style="flex:2"><label for="ch-nom">${c ? esc(translate('Modifier le chapitre')) : esc(translate('Nouveau chapitre'))}</label><input type="text" id="ch-nom" placeholder="${esc(translate('ex. : Années collège, Vie à Paris…'))}" value="${esc(c?.nom || '')}"></div>
      <div><label for="ch-debut">${esc(translate('Début'))}</label><input type="text" id="ch-debut" placeholder="${esc(translate('2008 ou 2008-09'))}" value="${esc(c?.debut || '')}"></div>
      <div><label for="ch-fin">${esc(translate('Fin'))}</label><input type="text" id="ch-fin" placeholder="${esc(translate('vide = en cours'))}" value="${esc(c?.fin || '')}"></div>
      <div style="flex:0 0 auto;min-width:0"><label>${esc(translate('Couleur'))}</label><div class="palette">
        ${CHAPTER_COLORS.map(col => `<label><input type="radio" name="ch-coul" value="${col}" ${(c?.couleur || defaultColor) === col ? 'checked' : ''}><span style="background:${col}"></span></label>`).join('')}
      </div></div>
      <div class="boutons" style="flex:0 0 auto;min-width:0;margin-top:0;align-self:flex-end">
        <button class="action" type="submit">${c ? esc(translate('Enregistrer')) : esc(translate('+ Ajouter'))}</button>
        ${c ? `<button class="action secondaire" type="button" id="ch-annuler">${esc(translate('Annuler'))}</button><button class="action danger petit" type="button" id="ch-suppr">${esc(translate('Supprimer'))}</button>` : ''}
      </div>
    </form>
    <p class="msg-erreur" id="ch-msg"></p>`;
  el.querySelectorAll('.chip-chapitre').forEach(b => b.addEventListener('click', () => editChapter(b.dataset.id)));
  el.querySelector('#form-chapitre').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = el.querySelector('#ch-msg');
    const name = el.querySelector('#ch-nom').value.trim();
    const start = parseFlexibleDate(el.querySelector('#ch-debut').value, false);
    const endInput = el.querySelector('#ch-fin').value.trim();
    const end = endInput ? parseFlexibleDate(endInput, true) : '';
    if (!name) { msg.textContent = translate('Donnez un nom au chapitre.'); return; }
    if (!start || (endInput && !end)) { msg.textContent = translate('Dates attendues : une année (2008), un mois (2008-09) ou une date (2008-09-01).'); return; }
    if (end && end < start) { msg.textContent = translate('La fin est avant le début.'); return; }
    const data = { nom: name, debut: start, fin: end, couleur: el.querySelector('[name="ch-coul"]:checked')?.value || defaultColor };
    await withButtonLock(el.querySelector('[type="submit"]'), async () => {
      try {
        if (c) await api('PUT', '/api/chapitres/' + c.id, data); else await api('POST', '/api/chapitres', data);
        await reload();
        editedChapterId = null;
        renderChapters(); state.timeline.redraw?.();
        toast(c ? translate('Chapitre modifié') : translate('Chapitre « {{name}} » ajouté', { name }));
      } catch (error) { msg.textContent = translate('Erreur : {{error}}', { error: error.message }); }
    });
  });
  el.querySelector('#ch-annuler')?.addEventListener('click', () => { editedChapterId = null; renderChapters(); });
  el.querySelector('#ch-suppr')?.addEventListener('click', async () => {
    if (!confirm(translate('Supprimer le chapitre « {{name}} » ? Les événements ne sont pas touchés.', { name: c.nom }))) return;
    await api('DELETE', '/api/chapitres/' + c.id);
    await reload();
    editedChapterId = null;
    renderChapters(); state.timeline.redraw?.();
    toast(translate('Chapitre supprimé'), { label: translate('Annuler'), fn: async () => { await api('POST', '/api/chapitres', c); await reload(); renderChapters(); state.timeline.redraw?.(); } });
  });
}
