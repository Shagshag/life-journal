/* mes-evenements — vanilla SPA, all data goes through the local API
   which writes to data/journal.json. No external network calls. */
'use strict';

// ---------- global state ----------
const EMPTY_FILTERS = { q: '', person: '', tag: '', emotion: '', precision: '', status: '', yearMin: '', yearMax: '', decade: '' };
const state = {
  journal: { persons: [], events: [], seances: [], chapitres: [], humeurs: [], reglages: {} },
  context: { local: true },      // local = opened from the PC (otherwise: paired phone)
  view: 'saisie',
  filters: { ...EMPTY_FILTERS },
  timeline: {
    t0: null, t1: null,          // visible window (ms)
    fPerson: '', fTag: '', fEmotion: '', fPrecision: '', fStatus: '', fYearMin: '', fYearMax: '',
    layout: 'compacte',          // compacte | personne | tag (data-dispo values, DOM contract)
    curve: false, curveEmotion: '', curveMood: true,
    selection: null,             // event open in the panel
  },
  refreshView: null,             // light refresh of the current view (otherwise: route())
};
let viewGeneration = 0;
let searchTimer = null;
const SEARCH_DEBOUNCE_MS = 120;

const app = document.getElementById('app');
const saveState = document.getElementById('save-state');

const PRECISION_VALUES = ['exacte', 'approximative', 'fourchette', 'inconnue'];
const PRECISION_LABELS = { exacte: translate("date exacte"), approximative: translate("approximative"), fourchette: translate("fourchette"), inconnue: translate("date inconnue") };
// fin.precision = 'en-cours': the event is still ongoing (relationship, job…), its end is « today »
const ONGOING = 'en-cours';
const STATUSES = [['en-cours', translate("en cours")], ['termine', translate("terminé / ponctuel")]];
const STATUS_LABELS = Object.fromEntries(STATUSES);

// ---------- API ----------
function newEntityId(coll) {
  const prefixes = { events: 'ev', persons: 'pers', seances: 'sea', chapitres: 'chap', humeurs: 'hum' };
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return prefixes[coll] + '-' + [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function revisionForRequest(method, path, body) {
  const match = path.match(/^\/api\/(events|persons|seances|chapitres|humeurs)(?:\/([\w-]+))?$/);
  if (!match) return undefined;
  const [, coll, id] = match;
  const list = state.journal[coll] || [];
  const current = id ? list.find((item) => item.id === id)
    : method === 'POST' && coll === 'humeurs' && body?.date ? list.find((item) => item.date === body.date)
      : null;
  return current ? (current.modifieLe || '-') : undefined;
}

async function api(method, path, body) {
  // phone: local copy + queue when the PC does not respond (horsligne.js)
  if (typeof offline !== 'undefined' && offline.active) return apiOffline(method, path, body);
  const opt = { method, headers: {} };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  if (method === 'PUT' || method === 'DELETE' || (method === 'POST' && path === '/api/humeurs')) {
    const base = revisionForRequest(method, path, body);
    if (base !== undefined) opt.headers['X-Base-Modif'] = base;
  }
  const r = await fetch(path, opt);
  if (r.status === 401) { location.reload(); throw new Error(translate("appareil non autorisé")); }
  if (!r.ok) {
    const payload = await r.json().catch(() => ({}));
    const error = new Error(translate(payload.error || r.statusText));
    error.status = r.status;
    error.current = payload.actuel;
    throw error;
  }
  if (method !== 'GET') flashSaved();
  return r.json();
}
async function apiUpload(file) {
  let r;
  try { r = await fetch('/api/attachments?name=' + encodeURIComponent(file.name), { method: 'POST', body: file }); }
  catch { throw new Error(translate("pièces jointes indisponibles hors ligne : le PC ne répond pas")); }
  if (!r.ok) throw new Error(translate("upload échoué"));
  flashSaved();
  return r.json();
}
let flashTimer = null;
function flashSaved() {
  saveState.textContent = translate("✓ enregistré {{time}}", { time: new Date().toLocaleTimeString(getCurrentLanguage()).slice(0, 5) });
  saveState.classList.add('saved');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { saveState.textContent = translate("● local"); saveState.classList.remove('saved'); }, 2500);
}
let reloadGeneration = 0;
async function reload() {
  const generation = ++reloadGeneration;
  try {
    const journal = await api('GET', '/api/journal');
    if (generation !== reloadGeneration) return state.journal;
    state.journal = journal;
    updateDatalists();
    return state.journal;
  } catch (error) {
    if (generation === reloadGeneration) throw error;
    return state.journal;
  }
}
async function withControlsLock(controls, operation) {
  const list = [...controls];
  if (list.some((control) => control.disabled)) return undefined;
  list.forEach((control) => { control.disabled = true; });
  try { return await operation(); }
  finally { list.forEach((control) => { control.disabled = false; }); }
}
function withButtonLock(button, operation) {
  if (!button) return operation();
  return withControlsLock([button], operation);
}
function refresh() {
  if (state.refreshView) state.refreshView(); else route();
}

// ---------- notifications ----------
function toast(msg, action) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.addEventListener('click', () => { t.remove(); action.fn(); });
    t.appendChild(b);
  }
  document.getElementById('toasts').appendChild(t);
  setTimeout(() => t.remove(), action ? 7000 : 3000);
}

// ---------- suggestions (autocompletion) ----------
let indexedJournal = null;
let indexCache = null;
function journalIndex() {
  // Reloads replace the journal object; entities are never mutated in place.
  if (indexedJournal === state.journal) return indexCache;
  const byId = (list) => {
    const map = new Map();
    for (const item of list) if (!map.has(item.id)) map.set(item.id, item);
    return map;
  };
  const persons = byId(state.journal.persons);
  const events = byId(state.journal.events);
  const personEvents = new Map();
  const tagCounts = new Map(), emotionCounts = new Map();
  const increment = (map, value) => {
    const key = value.trim();
    if (key) map.set(key, (map.get(key) || 0) + 1);
  };
  for (const event of state.journal.events) {
    for (const pid of new Set(event.personnes || [])) {
      if (!personEvents.has(pid)) personEvents.set(pid, []);
      personEvents.get(pid).push(event);
    }
    for (const tag of event.tags || []) increment(tagCounts, tag);
    for (const emotion of event.emotions || []) increment(emotionCounts, emotion.nom);
  }
  indexedJournal = state.journal;
  indexCache = { persons, events, personEvents, tagCounts, emotionCounts };
  return indexCache;
}
function frequencyList(counts) {
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], getCurrentLanguage())).map(x => x[0]);
}
function allTags() { return frequencyList(journalIndex().tagCounts); }
function allEmotions() { return frequencyList(journalIndex().emotionCounts); }
function sortedPersons() { return [...state.journal.persons].sort((a, b) => a.nom.localeCompare(b.nom, getCurrentLanguage())); }
function updateDatalists() {
  const opt = (v) => `<option value="${esc(v)}"></option>`;
  document.getElementById('dl-tags').innerHTML = allTags().map(opt).join('');
  document.getElementById('dl-emotions').innerHTML = allEmotions().map(opt).join('');
  document.getElementById('dl-personnes').innerHTML = sortedPersons().map(p => opt(p.nom)).join('');
}

// ---------- date utilities ----------
const DAY_MS = 86400000;
// Date-only values use UTC midnights so calendar arithmetic never crosses DST.
function utcDate(year, month, day) {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month, day);
  return date;
}
function parseISO(s) { // strict "YYYY-MM-DD" -> UTC midnight, or null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = utcDate(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.getTime();
}
function fmtISO(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return String(d.getUTCFullYear()).padStart(4, '0') + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}
function fmtLocalISO(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return String(d.getFullYear()).padStart(4, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const MONTH_NAMES_FR = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
function formatPretty(s, months) {
  if (parseISO(s) === null) return '';
  const [y, m, d] = s.split('-').map(Number);
  return d + ' ' + months[m - 1] + ' ' + y;
}
// Persisted labels remain French and independent of the browser language.
function fmtPrettyFR(s) { return formatPretty(s, MONTH_NAMES_FR); }
// Display-only dates follow the UI language.
function fmtPretty(s) { return formatPretty(s, MONTH_NAMES_FR.map((month) => translate(month))); }
function decade(ms) { return Math.floor(new Date(ms).getUTCFullYear() / 10) * 10; }

function evSpan(ev) { // {inf, sup, known}; malformed legacy dates stay visible as unknown
  const unknown = { inf: null, sup: null, known: false };
  const d = ev.debut;
  if (!d || d.precision === 'inconnue' || !d.borneInf) return unknown;
  const inf = parseISO(d.borneInf);
  if (inf === null) return unknown;
  let sup = d.borneSup ? parseISO(d.borneSup) : inf;
  if (sup === null || sup < inf) return unknown;
  const end = ev.fin;
  if (end && !isOngoing(ev)) {
    const endValue = end.borneSup || end.borneInf;
    if (endValue) {
      const endMs = parseISO(endValue);
      if (endMs === null || endMs < inf) return unknown;
      sup = Math.max(sup, endMs);
    }
  }
  if (isOngoing(ev)) {
    const current = parseISO(today());
    if (current !== null) sup = Math.max(sup, current);
  }
  return { inf, sup, known: true };
}
function isOngoing(ev) { return ev.fin?.precision === ONGOING; }
function endText(ev) { // end label of a period
  if (isOngoing(ev)) return translate("aujourd’hui (en cours)");
  return ev.fin.label || fmtPretty(ev.fin.borneSup || ev.fin.borneInf);
}
function isPeriod(ev) {
  const s = evSpan(ev);
  if (s.known && isOngoing(ev)) return true;
  if (!s.known || !ev.fin?.borneInf) return false;
  const start = parseISO(ev.debut.borneInf);
  const end = parseISO(ev.fin.borneSup || ev.fin.borneInf);
  return start !== null && end !== null && end - start > 3 * DAY_MS;
}
function personName(id) {
  const p = journalIndex().persons.get(id);
  return p ? p.nom : id;
}
function eventTitle(id) {
  const e = journalIndex().events.get(id);
  return e ? e.titre : id;
}
function findEvent(id) { return journalIndex().events.get(id); }
const byChrono = (a, b) => (evSpan(a).inf ?? Infinity) - (evSpan(b).inf ?? Infinity);

// ---------- escaping ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function splitCommas(s) { return s.split(',').map(x => x.trim()).filter(Boolean); }
function normalizedText(value) { return String(value ?? '').trim().toLowerCase(); }
function dedupe(list) {
  const seen = new Set();
  return list.filter(x => { const k = normalizedText(x); if (seen.has(k)) return false; seen.add(k); return true; });
}

// ---------- shared filtering ----------
function passesFilters(ev, f) {
  if (f.person && !(ev.personnes || []).includes(f.person)) return false;
  if (f.tag && !(ev.tags || []).some((tag) => normalizedText(tag) === normalizedText(f.tag))) return false;
  if (f.emotion && !(ev.emotions || []).some((emotion) => normalizedText(emotion.nom) === normalizedText(f.emotion))) return false;
  if (f.precision && (ev.debut?.precision || 'inconnue') !== f.precision) return false;
  if (f.status && (f.status === ONGOING) !== isOngoing(ev)) return false;
  const s = evSpan(ev);
  if (f.decade && (!s.known || decade(s.inf) !== Number(f.decade))) return false;
  if (f.yearMin) {
    if (!s.known) return false;
    if (new Date(s.sup).getUTCFullYear() < Number(f.yearMin)) return false;
  }
  if (f.yearMax) {
    if (!s.known) return false;
    if (new Date(s.inf).getUTCFullYear() > Number(f.yearMax)) return false;
  }
  if (f.q) {
    const hay = [ev.titre, ev.description, ev.lieu, ev.contexte, ev.hypothese, ev.tcc?.pensee, ev.tcc?.alternative,
      ...(ev.tags || []), ...(ev.emotions || []).map(e => e.nom),
      ...(ev.personnes || []).map(personName)]
      .join(' ').toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w))) return false;
  }
  return true;
}
function describeFilters(f) {
  return [f.q && translate("texte « {{query}} »", { query: f.q }), f.person && personName(f.person), f.tag && `#${f.tag}`, f.emotion,
    f.precision && PRECISION_LABELS[f.precision], f.status && STATUS_LABELS[f.status], f.decade && translate("années {{decade}}", { decade: f.decade }), f.yearMin && translate("à partir de {{yearMin}}", { yearMin: f.yearMin }), f.yearMax && translate("jusqu’à {{yearMax}}", { yearMax: f.yearMax })]
    .filter(Boolean).join(', ');
}
function showInSearch(filters) {
  state.filters = { ...EMPTY_FILTERS, ...filters };
  location.hash = '#/recherche';
}

// ---------- routing ----------
const RENDERERS = {};   // view -> render function (completed by frise.js, seances.js, reglages.js)
function route() {
  viewGeneration += 1;
  clearTimeout(searchTimer);
  const parts = location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
  state.refreshView = null;
  if (parts[0] === 'personne' && parts[1]) {
    state.view = 'personnes';
    markActiveTab();
    renderPersonSheet(decodeURIComponent(parts[1]));
    return;
  }
  state.view = RENDERERS[parts[0]] ? parts[0] : 'saisie';
  markActiveTab();
  RENDERERS[state.view]();
}
Object.assign(RENDERERS, {
  saisie: () => renderQuickEntry(), recherche: () => renderSearch(), personnes: () => renderPersons(),
  recoupements: () => renderCrossRefs(), export: () => renderExport(),
});
function markActiveTab() {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.vue === state.view));
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); route(); });
document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => {
  if (location.hash === '#/' + b.dataset.vue) route(); else location.hash = '#/' + b.dataset.vue;
}));
document.getElementById('btn-nouveau').addEventListener('click', () => openEditor(null));

// event cards: a click anywhere on the card opens the editor
app.addEventListener('click', (e) => {
  const c = e.target.closest('.carte-ev');
  if (!c || e.target.closest('a, button, input, select')) return;
  const ev = findEvent(c.dataset.ev);
  if (ev) openEditor(ev);
});
app.addEventListener('keydown', (e) => {
  const c = e.target.closest?.('.carte-ev');
  if (c && e.target === c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); c.click(); }
});

// global keyboard shortcuts
document.addEventListener('keydown', (e) => {
  const inField = e.target.closest?.('input, textarea, select, [contenteditable]');
  if (e.key === 'Escape' && !drawerEl.hidden) { e.preventDefault(); closeEditor(); return; }
  if ((e.key === 'Enter') && (e.ctrlKey || e.metaKey) && !drawerEl.hidden) {
    e.preventDefault();
    drawerBody.querySelector('form')?.requestSubmit();
    return;
  }
  if (!inField && drawerEl.hidden && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'n' || e.key === 'N')) {
    e.preventDefault();
    openEditor(null);
  }
});
window.addEventListener('beforeunload', (e) => {
  if (!drawerEl.hidden && drawer.dirty) { e.preventDefault(); e.returnValue = ''; }
});

// =====================================================================
// EDITING PANEL (shared by all views)
// =====================================================================
const drawerEl = document.getElementById('tiroir');
const drawerBody = document.getElementById('tiroir-corps');
const overlay = document.getElementById('voile');
const drawer = { dirty: false, returnFocus: null };

overlay.addEventListener('click', () => closeEditor());
document.getElementById('tiroir-fermer').addEventListener('click', () => closeEditor());

/* ev: existing event (edition) or null (creation).
   prefilled: initial values for a creation (e.g. from the quick entry). */
function openEditor(ev, prefilled) {
  if (!drawerEl.hidden && !closeEditor()) return;
  drawer.returnFocus = document.activeElement;
  document.getElementById('tiroir-titre').textContent = ev ? translate("Modifier l’événement") : translate("Nouvel événement");
  drawerBody.innerHTML = eventFormHtml(ev, ev || prefilled || {});
  drawerEl.hidden = false; overlay.hidden = false;
  document.body.classList.add('tiroir-ouvert');
  initEventForm(drawerBody, ev, prefilled || {});
  drawer.dirty = false;
  state.timeline.selection = ev ? ev.id : null;
  state.timeline.redraw?.();
  const t = drawerBody.querySelector('[name="titre"]');
  t.focus();
  if (ev) t.setSelectionRange(t.value.length, t.value.length);
}

function closeEditor(force) {
  if (drawerEl.hidden) return true;
  if (!force && drawer.dirty && !confirm(translate("Fermer sans enregistrer vos modifications ?"))) return false;
  drawerEl.hidden = true; overlay.hidden = true;
  document.body.classList.remove('tiroir-ouvert');
  drawerBody.innerHTML = '';
  drawer.dirty = false;
  if (!force) state.afterCreation = null;   // cancelled: don't clear the quick entry
  state.timeline.selection = null;
  state.timeline.redraw?.();
  if (drawer.returnFocus && document.contains(drawer.returnFocus)) drawer.returnFocus.focus();
  return true;
}

function eventFormHtml(ev, src) {
  const selectedIds = new Set(src.personnes || []);
  const hasLater = !!(src.hypothese || (src.liens || []).length || (src.piecesJointes || []).length);
  const tcc = src.tcc || {};
  const isThought = src.type === 'pensee';
  return `
  <form class="formulaire-ev" novalidate>
    <div class="defile">
      <label for="fe-titre">${isThought ? translate("Situation en quelques mots *") : translate("Titre *")}</label>
      <input type="text" id="fe-titre" name="titre" required value="${esc(src.titre || '')}" placeholder="${isThought ? translate("ex. : mon chef ne m’a pas répondu") : translate("En quelques mots : que s’est-il passé ?")}">
      <label class="interrupteur"><input type="checkbox" name="aAborder" ${src.aAborder ? 'checked' : ''}><span></span> ${esc(translate("À aborder lors de la prochaine séance"))}</label>

      <div class="ligne" style="margin-top:12px">
        <div>${dateField('debut', src.debut, translate("Quand ?"), false)}</div>
        <div>${dateField('fin', src.fin, translate("Jusqu’à quand ?"), true)}</div>
      </div>

      <div class="label-ligne">
        <label for="fe-desc">${isThought ? translate("Que s’est-il passé ? (faits)") : translate("Description")}</label>
        ${(state.journal.reglages.ia?.mode || 'off') !== 'off' ? `<button type="button" class="action secondaire petit bouton-ia" id="btn-ia" title="${esc(translate("Propose date, personnes, émotions, tags, lieu à partir du texte"))}">${esc(translate("✨ Compléter avec l’IA"))}</button>` : ''}
      </div>
      <textarea id="fe-desc" name="description" placeholder="${esc(translate("Ce dont vous vous souvenez : faits, détails, ce que vous avez ressenti…"))}">${esc(src.description || '')}</textarea>
      <p class="aide" id="ia-msg" hidden></p>

      <details class="tcc" ${isThought ? 'open' : ''}>
        <summary>${esc(translate("Journal de pensées (TCC)"))} <span class="muted">${esc(translate("— analyser une pensée automatique"))}</span></summary>
        <label for="tcc-pensee">${esc(translate("Pensée automatique : qu’est-ce qui vous est passé par la tête ?"))}</label>
        <textarea id="tcc-pensee" name="tcc-pensee" style="min-height:60px" placeholder="${esc(translate("ex. : « il pense que je suis nul »"))}">${esc(tcc.pensee || '')}</textarea>
        <label>${esc(translate("J’y crois à"))} <b class="val-croyance">${tcc.croyance ?? 70}</b> %</label>
        <input type="range" name="tcc-croyance" min="0" max="100" step="5" value="${tcc.croyance ?? 70}">
        <label>${esc(translate("Pièges de pensée repérés"))}</label>
        <div class="chips" id="tcc-pieges">${TRAPS.map(([k, l, d]) => `<label class="choix-pers" title="${esc(d)}"><input type="checkbox" value="${k}" ${(tcc.pieges || []).includes(k) ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div>
        <label for="tcc-alt">${esc(translate("Pensée alternative, plus nuancée"))}</label>
        <textarea id="tcc-alt" name="tcc-alternative" style="min-height:60px" placeholder="${esc(translate("Que dirais-je à un ami dans la même situation ?"))}">${esc(tcc.alternative || '')}</textarea>
        <div class="ligne">
          <div><label>${esc(translate("Croyance dans la pensée de départ, après :"))} <b class="val-croyance-apres">${tcc.croyanceApres ?? 40}</b> %</label>
            <input type="range" name="tcc-croyanceApres" min="0" max="100" step="5" value="${tcc.croyanceApres ?? 40}"></div>
          <div><label>${esc(translate("Intensité de l’émotion, après :"))} <b class="val-emo-apres">${tcc.emotionApres ?? 5}</b>/10</label>
            <input type="range" name="tcc-emotionApres" min="0" max="10" value="${tcc.emotionApres ?? 5}"></div>
        </div>
      </details>

      <fieldset class="section"><legend>${esc(translate("Qui ?"))}</legend>
        <div class="chips" id="pers-checks">
          ${sortedPersons().map(x => personChoiceHtml(x.id, x.nom, selectedIds.has(x.id))).join('')}
          ${(src.newPersons || []).map(name => personChoiceHtml('new:' + name, translate("{{name}} (nouveau)", { name }), true)).join('')}
        </div>
        <input type="text" id="new-pers" list="dl-personnes" placeholder="${esc(translate("Ajouter une personne (nom puis Entrée)"))}" style="margin-top:6px;max-width:320px">
      </fieldset>

      <fieldset class="section"><legend>${esc(translate("Ressenti"))}</legend>
        <label>${esc(translate("Émotions et intensité (1 = faible, 10 = très forte)"))}</label>
        <div id="emotions-rows"></div>
        <button type="button" class="action secondaire petit" id="btn-add-emo">${esc(translate("+ une autre émotion"))}</button>

        <label for="tag-input">${esc(translate("Tags / thèmes"))}</label>
        <div class="chips" id="tags-chips"></div>
        <input type="text" id="tag-input" list="dl-tags" placeholder="${esc(translate("ajouter un tag (Entrée ou virgule)"))}" style="margin-top:4px;max-width:320px">
      </fieldset>

      <fieldset class="section"><legend>${esc(translate("Où, dans quel contexte ?"))}</legend>
        <div class="ligne">
          <div><label for="fe-lieu">${esc(translate("Lieu"))}</label><input type="text" id="fe-lieu" name="lieu" value="${esc(src.lieu || '')}"></div>
          <div><label for="fe-ctx">${esc(translate("Contexte"))}</label><input type="text" id="fe-ctx" name="contexte" value="${esc(src.contexte || '')}" placeholder="${esc(translate("ex. : période d’examens, après le déménagement…"))}"></div>
        </div>
      </fieldset>

      <details ${hasLater ? 'open' : ''}>
        <summary>${esc(translate("Pour plus tard : hypothèse, liens, pièces jointes"))}</summary>
        <label for="fe-hyp">${esc(translate("Hypothèse (schémas repérés en séance)"))}</label>
        <textarea id="fe-hyp" name="hypothese" style="min-height:50px">${esc(src.hypothese || '')}</textarea>

        <label>${esc(translate("Liens avec d’autres événements"))}</label>
        <div id="liens-rows"></div>
        <button type="button" class="action secondaire petit" id="btn-add-lien">${esc(translate("+ lien"))}</button>

        <label for="pj-input">${esc(translate("Pièces jointes"))}</label>
        <input type="file" id="pj-input" multiple>
        <div class="chips" id="pj-list"></div>
      </details>
    </div>
    <div class="pied">
      <button class="action" type="submit">${ev ? translate("Enregistrer") : translate("Créer l’événement")}</button>
      <button class="action secondaire" type="button" id="btn-annuler">${esc(translate("Annuler"))}</button>
      <span class="muted"><kbd>Ctrl</kbd>+<kbd>${esc(translate("Entrée"))}</kbd> ${esc(translate("pour enregistrer ·"))} <kbd>${esc(translate("Échap"))}</kbd> ${esc(translate("pour fermer"))}</span>
      <span class="espace"></span>
      ${ev ? `<button class="action danger petit" type="button" id="btn-suppr">${esc(translate("Supprimer"))}</button>` : ''}
      <p class="msg-erreur" id="form-msg" style="width:100%;margin:0" role="alert"></p>
    </div>
  </form>`;
}

function personChoiceHtml(value, name, checked) {
  return `<label class="choix-pers"><input type="checkbox" name="personne" value="${esc(value)}" ${checked ? 'checked' : ''}><span>${esc(name)}</span></label>`;
}

function dateField(prefix, val, title, isEnd) {
  const v = val || { precision: 'inconnue', valeur: '', label: '', borneInf: null, borneSup: null };
  const labels = {
    exacte: translate("Date exacte"),
    approximative: translate("Approximative (été 2019, vers 2015…)"),
    fourchette: translate("Entre deux dates"),
    inconnue: isEnd ? translate("Pas de fin (événement ponctuel)") : translate("Je ne sais pas"),
  };
  if (isEnd) labels[ONGOING] = translate("Toujours en cours");
  const choices = isEnd ? [...PRECISION_VALUES, ONGOING] : PRECISION_VALUES;
  return `
  <div class="champ-date">
    <div class="titre-champ">${title}</div>
    <select name="${prefix}-precision" aria-label="${esc(title)}">
      ${choices.map(p => `<option value="${p}" ${v.precision === p ? 'selected' : ''}>${labels[p]}</option>`).join('')}
    </select>
    <div class="cd-exacte" style="margin-top:6px">
      <input type="date" name="${prefix}-valeur" value="${esc(v.valeur || v.borneInf || '')}" aria-label="${esc(translate("date"))}">
    </div>
    <div class="cd-plage" style="margin-top:6px">
      <input type="text" name="${prefix}-label" placeholder="${esc(translate("ex. : été 2019, vers 2015, avant 2010"))}" value="${esc(v.precision === 'exacte' ? '' : (v.label || ''))}" aria-label="${esc(translate("description de la date"))}">
      <div class="presets cd-presets">
        <input type="number" class="preset-annee" placeholder="${esc(translate("année"))}" min="1900" max="2100" aria-label="${esc(translate("année"))}" value="${esc((v.borneInf || '').slice(0, 4))}">
        ${[['ete', translate("été")], ['printemps', translate("printemps")], ['automne', translate("automne")], ['hiver', translate("hiver")], ['vers', translate("vers…")], ['avant', translate("avant…")], ['enfance', translate("enfance")]]
          .map(([k, l]) => `<button type="button" class="action secondaire petit" data-preset="${k}">${l}</button>`).join('')}
      </div>
      <div class="ligne">
        <div><label>${esc(translate("au plus tôt"))}</label><input type="date" name="${prefix}-borneInf" value="${esc(v.borneInf || '')}"></div>
        <div><label>${esc(translate("au plus tard"))}</label><input type="date" name="${prefix}-borneSup" value="${esc(v.borneSup || '')}"></div>
      </div>
    </div>
    <div class="cd-inconnue aide">${isEnd ? translate("Laissez ainsi pour un événement ponctuel.") : translate("L’événement sera rangé dans la bande « date inconnue » de la frise. Vous pourrez préciser plus tard.")}</div>
    ${isEnd ? `<div class="cd-en-cours aide">${esc(translate("La période s’étend jusqu’à aujourd’hui et continue d’avancer sur la frise. Quand elle se termine, choisissez sa date de fin."))}</div>` : ''}
  </div>`;
}
const TRAPS = [
  ['tout-ou-rien', translate("Tout ou rien"), translate("Voir les choses en noir ou blanc, sans nuance.")],
  ['generalisation', translate("Généralisation"), translate("« Toujours », « jamais » à partir d’un seul fait.")],
  ['filtre', translate("Filtre mental"), translate("Ne retenir que le négatif.")],
  ['disqualifier', translate("Disqualifier le positif"), translate("« Ça ne compte pas », « c’était de la chance ».")],
  ['lecture-pensee', translate("Lecture de pensée"), translate("Croire savoir ce que l’autre pense.")],
  ['prediction', translate("Erreur de prédiction"), translate("Prédire que ça va mal se passer.")],
  ['catastrophe', translate("Catastrophisme"), translate("Imaginer le pire scénario.")],
  ['emotionnel', translate("Raisonnement émotionnel"), translate("« Je le ressens, donc c’est vrai ».")],
  ['je-dois', translate("« Je dois »"), translate("Exigences rigides envers soi ou les autres.")],
  ['etiquette', translate("Étiquetage"), translate("« Je suis nul », « il est méchant ».")],
  ['personnalisation', translate("Personnalisation"), translate("Se sentir responsable de tout.")],
];
const TRAP_LABELS = Object.fromEntries(TRAPS.map(([k, l]) => [k, l]));

// Keys are data-preset attribute values (DOM contract): do not rename.
// Labels are persisted, so they stay French regardless of the UI language.
const PRESETS = {
  ete: a => ({ label: `été ${a}`, inf: `${a}-06-01`, sup: `${a}-09-30` }),
  hiver: a => ({ label: `hiver ${a}`, inf: `${a}-12-01`, sup: `${Number(a) + 1}-02-28` }),
  printemps: a => ({ label: `printemps ${a}`, inf: `${a}-03-01`, sup: `${a}-05-31` }),
  automne: a => ({ label: `automne ${a}`, inf: `${a}-09-01`, sup: `${a}-11-30` }),
  vers: a => ({ label: `vers ${a}`, inf: `${a}-01-01`, sup: `${a}-12-31` }),
  avant: a => ({ label: `avant ${a}`, inf: '1900-01-01', sup: `${a}-12-31` }),
  enfance: () => ({ label: 'enfance', inf: '1975-01-01', sup: '2005-12-31' }),
};

function updateDateField(box) {
  const p = box.querySelector('select').value;
  box.querySelector('.cd-exacte').hidden = p !== 'exacte';
  box.querySelector('.cd-plage').hidden = !(p === 'approximative' || p === 'fourchette');
  box.querySelector('.cd-presets').hidden = p !== 'approximative';
  box.querySelector('.cd-inconnue').hidden = p !== 'inconnue';
  const ongoingEl = box.querySelector('.cd-en-cours');
  if (ongoingEl) ongoingEl.hidden = p !== ONGOING;
}

function initEventForm(host, ev, prefilled) {
  const form = host.querySelector('.formulaire-ev');
  const markDirty = () => { drawer.dirty = true; };
  form.addEventListener('input', markDirty);
  form.addEventListener('change', markDirty);

  // TCC: slider values displayed live
  for (const [name, cls] of [['tcc-croyance', 'val-croyance'], ['tcc-croyanceApres', 'val-croyance-apres'], ['tcc-emotionApres', 'val-emo-apres']]) {
    const r = form.querySelector(`[name="${name}"]`);
    r.addEventListener('input', () => { form.querySelector('.' + cls).textContent = r.value; });
  }

  // dates: display according to the chosen precision
  host.querySelectorAll('.champ-date').forEach(box => {
    updateDateField(box);
    box.querySelector('select').addEventListener('change', () => {
      updateDateField(box);
      const p = box.querySelector('select').value;
      if (p === 'exacte') box.querySelector('.cd-exacte input').focus();
      if (p === 'approximative') box.querySelector('.preset-annee').focus();
      if (p === 'fourchette') box.querySelector('input[name$="-borneInf"]').focus();
    });
  });
  host.querySelectorAll('[data-preset]').forEach(btn => btn.addEventListener('click', () => {
    const fs = btn.closest('.cd-plage');
    const yearInput = fs.querySelector('.preset-annee');
    if (!yearInput.value && btn.dataset.preset !== 'enfance') {
      yearInput.focus();
      host.querySelector('#form-msg').textContent = translate("Indiquez d’abord l’année dans la petite case « année ».");
      return;
    }
    host.querySelector('#form-msg').textContent = '';
    const pr = PRESETS[btn.dataset.preset](yearInput.value);
    fs.querySelector('input[name$="-label"]').value = pr.label;
    fs.querySelector('input[name$="-borneInf"]').value = pr.inf;
    fs.querySelector('input[name$="-borneSup"]').value = pr.sup;
    markDirty();
  }));

  // emotions
  const emotionRows = host.querySelector('#emotions-rows');
  function addEmotion(name, intensity) {
    const div = document.createElement('div');
    div.className = 'ligne-emo';
    div.innerHTML = `<input type="text" class="emo-nom" list="dl-emotions" placeholder="${esc(translate("ex. : colère, soulagement…"))}" value="${esc(name || '')}" aria-label="${esc(translate("émotion"))}">
      <input type="range" class="emo-int" min="1" max="10" value="${intensity || 5}" aria-label="${esc(translate("intensité"))}">
      <output>${intensity || 5}</output>
      <button type="button" class="bouton-icone emo-del" aria-label="${esc(translate("Retirer cette émotion"))}" title="${esc(translate("Retirer"))}">✕</button>`;
    const range = div.querySelector('.emo-int');
    range.addEventListener('input', () => { div.querySelector('output').textContent = range.value; });
    div.querySelector('.emo-del').addEventListener('click', () => { div.remove(); markDirty(); });
    emotionRows.appendChild(div);
    return div;
  }
  const emotions = ev?.emotions || prefilled.emotions || [];
  emotions.forEach(e => addEmotion(e.nom, e.intensite));
  if (!emotions.length) addEmotion();
  host.querySelector('#btn-add-emo').addEventListener('click', () => addEmotion().querySelector('.emo-nom').focus());

  // tags
  const tagsHost = host.querySelector('#tags-chips');
  const tagInput = host.querySelector('#tag-input');
  let tags = [...((ev || prefilled).tags || [])];
  function renderTags() {
    tagsHost.innerHTML = tags.map((t, i) =>
      `<span class="chip tag-famille">${esc(t)} <button type="button" data-i="${i}" aria-label="${esc(translate("Retirer le tag {{tag}}", { tag: t }))}">✕</button></span>`).join('');
    tagsHost.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { tags.splice(Number(b.dataset.i), 1); renderTags(); markDirty(); }));
  }
  function addTypedTags() {
    const newTags = splitCommas(tagInput.value);
    if (!newTags.length) return;
    tags = dedupe([...tags, ...newTags]);
    tagInput.value = '';
    renderTags();
  }
  tagInput.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ',') && tagInput.value.trim()) { e.preventDefault(); addTypedTags(); }
    if (e.key === 'Backspace' && !tagInput.value && tags.length) { tags.pop(); renderTags(); }
  });
  tagInput.addEventListener('change', () => { if (allTags().includes(tagInput.value.trim())) addTypedTags(); });
  tagInput.addEventListener('blur', addTypedTags);
  renderTags();

  // persons: direct add (created only on save)
  const persInput = host.querySelector('#new-pers');
  function addTypedPerson() {
    const name = persInput.value.trim();
    if (!name) return;
    const checks = host.querySelector('#pers-checks');
    const existing = state.journal.persons.find(x => x.nom.toLowerCase() === name.toLowerCase());
    const value = existing ? existing.id : 'new:' + name;
    const already = [...checks.querySelectorAll('input')].find(c => c.value === value);
    if (already) already.checked = true;
    else checks.insertAdjacentHTML('beforeend', personChoiceHtml(value, existing ? existing.nom : translate("{{name}} (nouveau)", { name }), true));
    persInput.value = '';
    markDirty();
  }
  persInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addTypedPerson(); } });
  persInput.addEventListener('change', () => {
    if (state.journal.persons.some(x => x.nom.toLowerCase() === persInput.value.trim().toLowerCase())) addTypedPerson();
  });

  // links
  const linksHost = host.querySelector('#liens-rows');
  let links = (ev?.liens || []).map(l => ({ ...l }));
  let targets = null;
  let optionsHtml = null;
  const linkTargets = () => {
    if (targets === null) targets = state.journal.events.filter(e => !ev || e.id !== ev.id).sort((a, b) => a.titre.localeCompare(b.titre, getCurrentLanguage()));
    return targets;
  };
  const linkOptions = () => {
    if (optionsHtml === null) optionsHtml = linkTargets().map(e => `<option value="${esc(e.id)}">${esc(e.titre)}</option>`).join('');
    return optionsHtml;
  };
  function renderLinks() {
    const options = links.length ? linkOptions() : '';
    linksHost.innerHTML = links.map((l, i) => `
      <div class="ligne-emo">
        <select class="lien-cible" style="flex:1" aria-label="${esc(translate("événement lié"))}">
          ${options}
        </select>
        <input type="text" class="lien-type" style="flex:1" placeholder="${esc(translate("nature du lien (cause, schéma…)"))}" value="${esc(l.type || '')}" aria-label="${esc(translate("nature du lien"))}">
        <button type="button" class="bouton-icone lien-del" data-i="${i}" aria-label="${esc(translate("Retirer ce lien"))}">✕</button>
      </div>`).join('');
    linksHost.querySelectorAll('.lien-del').forEach(b => b.addEventListener('click', () => { links.splice(Number(b.dataset.i), 1); renderLinks(); markDirty(); }));
    linksHost.querySelectorAll('.lien-cible').forEach((s, i) => {
      s.value = links[i].cible;
      if (s.selectedIndex < 0 && s.options.length) s.selectedIndex = 0;
      s.addEventListener('change', () => links[i].cible = s.value);
    });
    linksHost.querySelectorAll('.lien-type').forEach((s, i) => s.addEventListener('input', () => links[i].type = s.value));
  }
  renderLinks();
  host.querySelector('#btn-add-lien').addEventListener('click', () => {
    const available = linkTargets();
    if (!available.length) { host.querySelector('#form-msg').textContent = translate("Aucun autre événement à lier pour l’instant."); return; }
    links.push({ cible: available[0].id, type: '' });
    renderLinks();
    linksHost.querySelector('.ligne-emo:last-child select').focus();
  });

  // attachments
  const pjList = host.querySelector('#pj-list');
  let attachments = (ev?.piecesJointes || []).map(x => ({ ...x }));
  function renderAttachments() {
    pjList.innerHTML = attachments.map((x, i) =>
      `<span class="chip"><a href="/api/attachments/${encodeURIComponent(x.id)}" target="_blank">${esc(x.nom)}</a>
       <button type="button" data-i="${i}" aria-label="${esc(translate("Retirer"))}">✕</button></span>`).join('');
    pjList.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { attachments.splice(Number(b.dataset.i), 1); renderAttachments(); markDirty(); }));
  }
  host.querySelector('#pj-input').addEventListener('change', async (e) => {
    try {
      for (const f of e.target.files) attachments.push(await apiUpload(f));
    } catch (err) { host.querySelector('#form-msg').textContent = translate("Erreur : {{error}}", { error: err.message }); }
    renderAttachments();
    e.target.value = '';
  });
  renderAttachments();

  // AI: proposes fields from the text, never overwrites what is already filled
  const btnIA = host.querySelector('#btn-ia');
  if (btnIA) btnIA.addEventListener('click', async () => {
    const iaMsg = host.querySelector('#ia-msg');
    const text = [form.querySelector('[name="titre"]').value, form.querySelector('[name="description"]').value,
      form.querySelector('[name="tcc-pensee"]').value].map(x => x.trim()).filter(Boolean).join('\n\n');
    btnIA.disabled = true;
    const buttonLabel = btnIA.textContent;
    btnIA.textContent = translate("✨ Analyse en cours…");
    iaMsg.hidden = false; iaMsg.className = 'aide';
    iaMsg.textContent = state.journal.reglages.ia.mode === 'cloud'
      ? translate("Le texte est envoyé à l’API Claude (Anthropic)…") : translate("Analyse locale avec Ollama, cela peut prendre une minute…");
    try {
      // Request key « texte » and response keys « modele »/« resultat » are an API contract.
      const { resultat: r, source, modele: model } = await api('POST', '/api/ia/completer', { texte: text });
      const additions = [];
      // date: only if still « je ne sais pas »
      const selDebut = form.querySelector('[name="debut-precision"]');
      if (selDebut.value === 'inconnue' && r.date && r.date.precision !== 'inconnue' && parseISO(r.date.debut) !== null) {
        const end = parseISO(r.date.fin) !== null ? r.date.fin : r.date.debut;
        selDebut.value = r.date.precision;
        if (r.date.precision === 'exacte') form.querySelector('[name="debut-valeur"]').value = r.date.debut;
        else {
          form.querySelector('[name="debut-label"]').value = r.date.libelle || '';
          form.querySelector('[name="debut-borneInf"]').value = r.date.debut;
          form.querySelector('[name="debut-borneSup"]').value = end;
        }
        updateDateField(selDebut.closest('.champ-date'));
        additions.push(translate("date ({{dateLabel}})", { dateLabel: r.date.libelle || fmtPretty(r.date.debut) }));
      }
      for (const name of r.personnes || []) {
        const before = host.querySelectorAll('#pers-checks input:checked').length;
        persInput.value = name; addTypedPerson();
        if (host.querySelectorAll('#pers-checks input:checked').length > before) additions.push(name);
      }
      const presentEmotions = new Set([...emotionRows.querySelectorAll('.emo-nom')].map(i => i.value.trim().toLowerCase()).filter(Boolean));
      const emptyRows = [...emotionRows.querySelectorAll('.ligne-emo')].filter(r2 => !r2.querySelector('.emo-nom').value.trim());
      for (const e of r.emotions || []) {
        if (!e.nom || presentEmotions.has(e.nom.toLowerCase())) continue;
        const intensity = Math.max(1, Math.min(10, Math.round(e.intensite) || 5));
        const row = emptyRows.shift() || addEmotion();
        row.querySelector('.emo-nom').value = e.nom;
        row.querySelector('.emo-int').value = intensity;
        row.querySelector('output').textContent = intensity;
        additions.push(e.nom);
      }
      const nbTags = tags.length;
      tags = dedupe([...tags, ...(r.tags || []).map(t => t.trim()).filter(Boolean)]);
      if (tags.length > nbTags) { renderTags(); additions.push(...tags.slice(nbTags).map(t => '#' + t)); }
      for (const [field, val] of [['lieu', r.lieu], ['contexte', r.contexte]]) {
        const inp = form.querySelector(`[name="${field}"]`);
        if (val && !inp.value.trim()) { inp.value = val; additions.push(translate("{{field}} : {{fieldValue}}", { field: translate(field), fieldValue: val })); }
      }
      if (additions.length) markDirty();
      iaMsg.textContent = additions.length
        ? translate("Ajouté par l’IA ({{source}}, {{model}}) : {{additions}}. Vérifiez avant d’enregistrer.", { source: source === 'cloud' ? 'Claude' : translate("locale"), model, additions: additions.join(', ') })
        : translate("L’IA n’a rien trouvé à ajouter.");
    } catch (err) {
      iaMsg.className = 'msg-erreur';
      iaMsg.textContent = translate("IA : {{error}}", { error: err.message });
    } finally { btnIA.disabled = false; btnIA.textContent = buttonLabel; }
  });

  // submission
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = host.querySelector('#form-msg');
    msg.textContent = '';
    addTypedTags();
    addTypedPerson();
    const title = form.querySelector('[name="titre"]').value.trim();
    if (!title) {
      msg.textContent = translate("Le titre est obligatoire.");
      form.querySelector('[name="titre"]').focus();
      return;
    }
    let dateError = '';
    function readDate(prefix) {
      const precision = form.querySelector(`[name="${prefix}-precision"]`).value;
      const dateValue = form.querySelector(`[name="${prefix}-valeur"]`).value || '';
      const label = form.querySelector(`[name="${prefix}-label"]`).value.trim();
      let inf = form.querySelector(`[name="${prefix}-borneInf"]`).value || null;
      let sup = form.querySelector(`[name="${prefix}-borneSup"]`).value || null;
      if (precision === ONGOING) return { precision, valeur: '', label: 'en cours', borneInf: null, borneSup: null };
      if (precision === 'inconnue' || (precision === 'exacte' && !dateValue)) return null;
      if (dateValue && parseISO(dateValue) === null) {
        dateError = translate("Date invalide : utilisez le format AAAA-MM-JJ.");
        return null;
      }
      if (precision === 'exacte') return { precision, valeur: dateValue, label: fmtPrettyFR(dateValue), borneInf: dateValue, borneSup: dateValue };
      // missing bounds: deduced from a year written in the label (« vers 2015 »)
      if (!inf && !sup) {
        const m = label.match(/\b(1[89]\d\d|20\d\d)\b/);
        if (m) { inf = `${m[1]}-01-01`; sup = `${m[1]}-12-31`; }
      }
      if (inf && !sup) sup = inf;
      if (sup && !inf) inf = sup;
      if ((inf && parseISO(inf) === null) || (sup && parseISO(sup) === null)) {
        dateError = translate("Date invalide : utilisez le format AAAA-MM-JJ.");
        return null;
      }
      if (inf && sup && inf > sup) {
        dateError = translate("La fin est antérieure au début : vérifiez les dates.");
        return null;
      }
      if (!inf && !label) return null;
      return { precision, valeur: dateValue, label: label || (inf && sup ? `${fmtPrettyFR(inf)} – ${fmtPrettyFR(sup)}` : ''), borneInf: inf, borneSup: sup };
    }
    const start = readDate('debut') || { precision: 'inconnue', valeur: '', label: 'date inconnue', borneInf: null, borneSup: null };
    if (dateError) { msg.textContent = dateError; return; }
    if (start.precision !== 'inconnue' && !start.borneInf) {
      msg.textContent = translate("Pour placer l’événement sur la frise, indiquez une année ou des dates « au plus tôt / au plus tard ».");
      return;
    }
    const endRead = readDate('fin');
    if (dateError) { msg.textContent = dateError; return; }
    if (endRead && endRead.borneSup && start.borneInf && endRead.borneSup < start.borneInf) {
      msg.textContent = translate("La fin est antérieure au début : vérifiez les dates.");
      return;
    }
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      // newly typed persons: created now
      const personIds = [];
      for (const c of form.querySelectorAll('[name="personne"]:checked')) {
        if (c.value.startsWith('new:')) {
          const name = c.value.slice(4);
          const exist = state.journal.persons.find(x => x.nom.toLowerCase() === name.toLowerCase());
          personIds.push(exist ? exist.id : (await api('POST', '/api/persons', { nom: name })).id);
        } else personIds.push(c.value);
      }
      const data = {
        titre: title,
        description: form.querySelector('[name="description"]').value,
        debut: start,
        fin: endRead,
        personnes: personIds,
        lieu: form.querySelector('[name="lieu"]').value.trim(),
        contexte: form.querySelector('[name="contexte"]').value.trim(),
        emotions: [...emotionRows.querySelectorAll('.ligne-emo')].map(r => ({
          nom: r.querySelector('.emo-nom').value.trim(),
          intensite: Math.max(1, Math.min(10, Number(r.querySelector('.emo-int').value) || 5)),
        })).filter(x => x.nom),
        tags,
        hypothese: form.querySelector('[name="hypothese"]').value,
        liens: links.filter(l => l.cible),
        piecesJointes: attachments,
      };
      const tccFilled = form.querySelector('[name="tcc-pensee"]').value.trim() || form.querySelector('[name="tcc-alternative"]').value.trim();
      if (tccFilled) {
        data.type = 'pensee';
        data.tcc = {
          pensee: form.querySelector('[name="tcc-pensee"]').value.trim(),
          croyance: Number(form.querySelector('[name="tcc-croyance"]').value),
          pieges: [...form.querySelectorAll('#tcc-pieges input:checked')].map(c => c.value),
          alternative: form.querySelector('[name="tcc-alternative"]').value.trim(),
          croyanceApres: Number(form.querySelector('[name="tcc-croyanceApres"]').value),
          emotionApres: Number(form.querySelector('[name="tcc-emotionApres"]').value),
        };
      } else { data.type = 'evenement'; data.tcc = null; }
      data.aAborder = form.querySelector('[name="aAborder"]').checked;
      if (data.aAborder && !(ev && ev.aAborder)) data.aAborderDepuis = new Date().toISOString();
      // fields not handled by the form (creeLe, ordre…) are preserved
      if (ev) await api('PUT', '/api/events/' + ev.id, { ...ev, ...data });
      else await api('POST', '/api/events', data);
      await reload();
      closeEditor(true);
      toast(ev ? translate("Modifications enregistrées") : translate("« {{title}} » ajouté au journal", { title }));
      refresh();
    } catch (err) {
      msg.textContent = translate("Erreur : {{error}}", { error: err.message });
      btn.disabled = false;
    }
  });

  const del = host.querySelector('#btn-suppr');
  if (del) del.addEventListener('click', async () => {
    if (!confirm(translate("Supprimer « {{title}} » ?", { title: ev.titre }))) return;
    await api('DELETE', '/api/events/' + ev.id);
    await reload();
    closeEditor(true);
    refresh();
    toast(translate("Événement supprimé"), { label: translate("Annuler"), fn: async () => {
      await api('POST', '/api/events', ev);   // same id: links stay valid
      await reload();
      refresh();
      toast(translate("Événement restauré"));
    } });
  });
  host.querySelector('#btn-annuler').addEventListener('click', () => closeEditor());
}
// ---------- event card (lists) ----------
// escaped text with the searched words wrapped in <mark>
function highlight(text, words) {
  let html = esc(text);
  if (!words || !words.length) return html;
  const pattern = words.map(m => esc(m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return html.replace(new RegExp('(' + pattern + ')', 'gi'), '<mark>$1</mark>');
}
function excerpt(text, words, n = 160) {
  if (!text) return '';
  let start = 0;
  if (words && words.length) {
    const i = Math.min(...words.map(m => text.toLowerCase().indexOf(m.toLowerCase())).filter(i => i >= 0));
    if (Number.isFinite(i) && i > n - 40) start = Math.max(0, i - 50);
  }
  const chunk = text.slice(start, start + n);
  return (start ? '…' : '') + highlight(chunk, words) + (start + n < text.length ? '…' : '');
}

function eventCard(ev, words) {
  if (!Array.isArray(words)) words = null; // called via map(eventCard): the 2nd argument is the index
  const s = evSpan(ev);
  const prec = ev.debut?.precision || 'inconnue';
  const dateText = !s.known ? translate("date inconnue")
    : isPeriod(ev) ? translate("{{start}} → {{end}} ({{status}})", {
      start: fmtPretty(ev.debut.borneInf),
      end: isOngoing(ev) ? translate("aujourd’hui") : fmtPretty(ev.fin.borneSup || ev.fin.borneInf),
      status: isOngoing(ev) ? translate("en cours") : translate("période"),
    })
    : (ev.debut.label || fmtPretty(ev.debut.valeur || ev.debut.borneInf));
  return `<div class="carte-ev ${esc(s.known ? prec : 'inconnue')}" data-ev="${ev.id}" tabindex="0" role="button" title="${esc(translate("Ouvrir pour lire ou modifier"))}">
    <span class="titre">${highlight(ev.titre, words)}</span>
    ${s.known && prec !== 'exacte' ? `<span class="badge-prec ${esc(prec)}">${esc(translate(prec))}</span>` : ''}
    ${isOngoing(ev) ? `<span class="badge-prec en-cours" title="${esc(translate("Toujours en cours"))}">${esc(translate("en cours"))}</span>` : ''}
    ${ev.type === 'pensee' ? `<span class="badge-prec tcc">${esc(translate("pensée"))}</span>` : ''}
    ${ev.aAborder ? `<span class="badge-prec seance" title="${esc(translate("À aborder lors de la prochaine séance"))}">${esc(translate("📌 séance"))}</span>` : ''}
    <div class="meta">${esc(dateText)}${ev.lieu ? ' · ' + esc(ev.lieu) : ''}${(ev.personnes || []).length ? ' · ' + ev.personnes.map(p => esc(personName(p))).join(', ') : ''}</div>
    ${(ev.emotions || []).length || (ev.tags || []).length ? `<div class="meta">${(ev.emotions || []).map(e => `<span class="emotion-chip">${esc(e.nom)} <b>${e.intensite}</b><span class="barre-intensite" style="width:${e.intensite * 4}px"></span></span>`).join(' ')}
      ${(ev.tags || []).map(t => `<span class="chip tag-famille">${esc(t)}</span>`).join(' ')}</div>` : ''}
    ${ev.description ? `<div class="extrait">${excerpt(ev.description, words)}</div>` : ''}
    ${ev.tcc?.pensee ? `<div class="extrait"><i>« ${highlight(ev.tcc.pensee.slice(0, 120), words)} »</i>${ev.tcc.alternative ? ' → ' + highlight(ev.tcc.alternative.slice(0, 120), words) : ''}</div>` : ''}
  </div>`;
}

// =====================================================================
// VIEW 1 — QUICK ENTRY
// =====================================================================
function renderQuickEntry() {
  app.innerHTML = `
  <div class="entete-vue"><h2>${esc(translate("Saisie rapide"))}</h2></div>
  <div class="grille-saisie">
  <div class="colonne-principale">
  <div class="panneau">
    <p class="muted" style="margin-top:0">${esc(translate("Un titre suffit — tout le reste est facultatif et peut être complété plus tard."))}
    ${esc(translate("Idée floue, date inconnue : capturez maintenant, précisez ensuite."))}</p>
    <form id="form-rapide" autocomplete="off">
      <label for="q-titre">${esc(translate("Que s’est-il passé ? *"))}</label>
      <input type="text" id="q-titre" required placeholder="${esc(translate("ex. : dispute avec Thomas, rêve étrange…"))}">
      <div class="ligne">
        <div><label for="q-date">${esc(translate("Date exacte"))}</label><input type="date" id="q-date"></div>
        <div class="ou">${esc(translate("ou"))}</div>
        <div><label for="q-annee">${esc(translate("Année approximative"))}</label><input type="number" id="q-annee" min="1900" max="2100" placeholder="${esc(translate("ex. : 2015"))}"></div>
      </div>
      <div class="ligne">
        <div><label for="q-emotion">${esc(translate("Émotion dominante"))}</label><input type="text" id="q-emotion" list="dl-emotions" placeholder="${esc(translate("ex. : colère"))}"></div>
        <div><label for="q-int">${esc(translate("Intensité :"))} <b id="q-int-val">5</b>/10</label><input type="range" id="q-int" min="1" max="10" value="5" style="width:100%"></div>
      </div>
      <div class="ligne">
        <div><label for="q-tags">${esc(translate("Tags (séparés par des virgules)"))}</label><input type="text" id="q-tags" placeholder="${esc(translate("famille, travail…"))}">
          <div class="chips" id="sugg-tags"></div></div>
        <div><label for="q-personnes">${esc(translate("Personnes impliquées (séparées par des virgules)"))}</label><input type="text" id="q-personnes" placeholder="${esc(translate("noms"))}">
          <div class="chips" id="sugg-pers"></div></div>
      </div>
      <div class="boutons">
        <button class="action" type="submit">${esc(translate("Enregistrer"))}</button>
        <button class="action secondaire" type="button" id="btn-complet">${esc(translate("Plus de détails…"))}</button>
        <span class="muted">${esc(translate("Entrée pour enregistrer · « Plus de détails » reprend ce que vous avez déjà tapé"))}</span>
      </div>
      <p class="msg-erreur" id="q-msg" role="alert"></p>
    </form>
  </div>
  <div class="entete-vue"><h3>${esc(translate("Dernières saisies"))}</h3><a href="#/recherche" class="muted">${esc(translate("tout voir →"))}</a></div>
  <div id="dernieres"></div>
  </div>
  <aside class="colonne-laterale">
    <div class="panneau" id="carte-humeur"></div>
    <div class="panneau" id="carte-idee"></div>
    <div class="panneau">
      <h3 class="titre-carte">${esc(translate("Journal de pensées"))}</h3>
      <p class="muted">${esc(translate("Une pensée qui tourne en boucle ? Analysez-la : situation, pensée automatique, pièges, pensée alternative."))}</p>
      <button class="action secondaire" id="btn-tcc" style="width:100%">${esc(translate("🧠 Analyser une pensée"))}</button>
    </div>
  </aside>
  </div>`;
  document.getElementById('btn-tcc').addEventListener('click', () => openEditor(null, { type: 'pensee' }));
  renderMood();
  renderIdea();

  const $ = (id) => document.getElementById(id);
  const range = $('q-int');
  range.addEventListener('input', () => { $('q-int-val').textContent = range.value; });

  function suggestions() {
    const suggestionChips = (hostId, inputId, values) => {
      const host = $(hostId);
      const already = new Set(splitCommas($(inputId).value).map(x => x.toLowerCase()));
      const available = values.filter(v => !already.has(v.toLowerCase())).slice(0, 8);
      host.innerHTML = available.map(v => `<button type="button" class="chip" title="${esc(translate("Ajouter « {{suggestion}} »", { suggestion: v }))}">+ ${esc(v)}</button>`).join('');
      host.querySelectorAll('button').forEach((b, i) => b.addEventListener('click', () => {
        const inp = $(inputId);
        inp.value = [...splitCommas(inp.value), available[i]].join(', ');
        suggestions();
        inp.focus();
      }));
    };
    suggestionChips('sugg-tags', 'q-tags', allTags());
    suggestionChips('sugg-pers', 'q-personnes', sortedPersons().map(p => p.nom));
  }
  $('q-tags').addEventListener('input', suggestions);
  $('q-personnes').addEventListener('input', suggestions);
  $('q-date').addEventListener('input', () => { if ($('q-date').value) $('q-annee').value = ''; });
  $('q-annee').addEventListener('input', () => { if ($('q-annee').value) $('q-date').value = ''; });

  function readQuickEntry() {
    const date = $('q-date').value;
    const year = $('q-annee').value.trim();
    const emo = $('q-emotion').value.trim();
    const names = dedupe(splitCommas($('q-personnes').value));
    const personIds = [], newPersons = [];
    for (const name of names) {
      const p = state.journal.persons.find(x => x.nom.toLowerCase() === name.toLowerCase());
      if (p) personIds.push(p.id); else newPersons.push(name);
    }
    const start = date
      ? { precision: 'exacte', valeur: date, label: fmtPrettyFR(date), borneInf: date, borneSup: date }
      : /^\d{4}$/.test(year)
        ? { precision: 'approximative', valeur: '', label: `vers ${year}`, borneInf: `${year}-01-01`, borneSup: `${year}-12-31` }
        : { precision: 'inconnue', valeur: '', label: 'date inconnue', borneInf: null, borneSup: null };
    return {
      titre: $('q-titre').value.trim(), description: '', debut: start, fin: null, personnes: personIds, newPersons,
      lieu: '', contexte: '',
      emotions: emo ? [{ nom: emo, intensite: Number(range.value) || 5 }] : [],
      tags: dedupe(splitCommas($('q-tags').value)), hypothese: '', liens: [], piecesJointes: [],
    };
  }

  $('form-rapide').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const d = readQuickEntry();
    if (!d.titre) { $('q-msg').textContent = translate("Donnez au moins un titre."); $('q-titre').focus(); return; }
    $('q-msg').textContent = '';
    await withButtonLock(form.querySelector('[type="submit"]'), async () => {
      try {
        for (const name of d.newPersons) d.personnes.push((await api('POST', '/api/persons', { nom: name })).id);
        delete d.newPersons;
        const created = await api('POST', '/api/events', d);
        await reload();
        form.reset();
        $('q-int-val').textContent = '5';
        suggestions();
        renderLatest();
        $('q-titre').focus();
        toast(translate("« {{title}} » enregistré", { title: created.titre }), { label: translate("Compléter"), fn: () => { const ev = findEvent(created.id); if (ev) openEditor(ev); } });
      } catch (err) {
        try { await reload(); } catch { /* keep the original error visible */ }
        $('q-msg').textContent = translate("Erreur : {{error}}", { error: err.message });
      }
    });
  });

  $('btn-complet').addEventListener('click', () => {
    const d = readQuickEntry();
    openEditor(null, d);
    // if the user goes all the way in the panel, we clear the quick entry
    state.afterCreation = () => { $('form-rapide')?.reset(); };
  });

  state.refreshView = () => {
    if (state.afterCreation && !drawerEl.hidden) return;
    state.afterCreation?.(); state.afterCreation = null;
    suggestions(); renderLatest();
  };
  suggestions();
  renderLatest();
  $('q-titre').focus();
}

function renderLatest() {
  const el = document.getElementById('dernieres');
  if (!el) return;
  // journal insertion order: most recently added first
  const evs = state.journal.events.slice(-6).reverse();
  el.innerHTML = evs.length ? evs.map(eventCard).join('') : `<p class="muted">${esc(translate("Aucun événement pour l’instant."))}</p>`;
}

// =====================================================================
// VIEW 3 — SEARCH & FILTERS
// =====================================================================
function renderSearch() {
  const generation = ++viewGeneration;
  clearTimeout(searchTimer);
  const f = state.filters;
  const opts = (empty, list, current, val = x => x, lib = x => x) =>
    `<option value="">${esc(empty)}</option>` + list.map(x => `<option value="${esc(val(x))}" ${current === val(x) ? 'selected' : ''}>${esc(lib(x))}</option>`).join('');
  app.innerHTML = `
  <div class="entete-vue"><h2>${esc(translate("Recherche"))}</h2><span class="muted" id="rf-count"></span></div>
  <div class="panneau">
    <div class="barre-filtres">
      <input type="search" id="rf-q" value="${esc(f.q)}" placeholder="${esc(translate("Rechercher dans les titres, descriptions, lieux, tags, personnes…"))}" aria-label="${esc(translate("Recherche texte"))}">
    </div>
    <div class="barre-filtres" style="margin-top:8px">
      <select id="rf-pers" aria-label="${esc(translate("Personne"))}">${opts(translate("Toutes les personnes"), sortedPersons(), f.person, p => p.id, p => p.nom)}</select>
      <select id="rf-tag" aria-label="${esc(translate("Tag"))}">${opts(translate("Tous les tags"), [...allTags()].sort((a, b) => a.localeCompare(b, getCurrentLanguage())), f.tag)}</select>
      <select id="rf-emo" aria-label="${esc(translate("Émotion"))}">${opts(translate("Toutes les émotions"), [...allEmotions()].sort((a, b) => a.localeCompare(b, getCurrentLanguage())), f.emotion)}</select>
      <select id="rf-prec" aria-label="${esc(translate("Précision de la date"))}">${opts(translate("Toutes les précisions"), PRECISION_VALUES, f.precision, x => x, x => PRECISION_LABELS[x])}</select>
      <select id="rf-statut" aria-label="${esc(translate("En cours ou terminé"))}">${opts(translate("En cours ou non"), STATUSES, f.status, x => x[0], x => x[1])}</select>
      <input type="number" id="rf-amin" value="${esc(f.yearMin)}" placeholder="${esc(translate("depuis (année)"))}" aria-label="${esc(translate("depuis l’année"))}">
      <input type="number" id="rf-amax" value="${esc(f.yearMax)}" placeholder="${esc(translate("jusqu’à (année)"))}" aria-label="${esc(translate("jusqu’à l’année"))}">
      <button type="button" class="lien" id="rf-reset">${esc(translate("Réinitialiser"))}</button>
      <span style="flex:1"></span>
      <button type="button" class="action secondaire petit" id="rf-export">${esc(translate("Exporter cette sélection →"))}</button>
    </div>
  </div>
  <div id="rf-resultats"></div>`;

  const FIELDS = [['rf-q', 'q'], ['rf-pers', 'person'], ['rf-tag', 'tag'], ['rf-emo', 'emotion'], ['rf-prec', 'precision'], ['rf-statut', 'status'], ['rf-amin', 'yearMin'], ['rf-amax', 'yearMax']];
  const update = () => {
    if (generation !== viewGeneration) return;
    clearTimeout(searchTimer);
    for (const [id, key] of FIELDS) {
      const el = document.getElementById(id);
      state.filters[key] = el.value;
      // An explicit year bound replaces an implicit decade chosen in cross-references.
      if ((id === 'rf-amin' || id === 'rf-amax') && el.value) state.filters.decade = '';
      if (id !== 'rf-q') el.classList.toggle('actif', !!el.value);
    }
    const results = state.journal.events.filter(ev => passesFilters(ev, state.filters)).sort(byChrono);
    const filterDesc = describeFilters(state.filters);
    document.getElementById('rf-count').textContent = filterDesc
      ? translate("{{count}} événement(s) — {{filters}} · ordre chronologique", { count: results.length, filters: filterDesc })
      : translate("{{count}} événement(s) · ordre chronologique", { count: results.length });
    const words = state.filters.q.split(/\s+/).filter(Boolean);
    document.getElementById('rf-resultats').innerHTML = results.map(ev => eventCard(ev, words)).join('')
      || `<p class="muted">${esc(translate("Aucun résultat."))}${filterDesc ? ' ' + esc(translate("Essayez de retirer un filtre.")) : ''}</p>`;
  };
  const scheduleUpdate = () => {
    if (generation !== viewGeneration) return;
    // Keep exports current immediately; only the expensive render is debounced.
    state.filters.q = document.getElementById('rf-q').value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(update, SEARCH_DEBOUNCE_MS);
  };
  for (const [id] of FIELDS) document.getElementById(id).addEventListener('input', id === 'rf-q' ? scheduleUpdate : update);
  document.getElementById('rf-reset').addEventListener('click', () => { state.filters = { ...EMPTY_FILTERS }; renderSearch(); });
  document.getElementById('rf-export').addEventListener('click', () => { location.hash = '#/export'; });
  state.refreshView = () => { clearTimeout(searchTimer); update(); };
  update();
  document.getElementById('rf-q').focus();
}

// =====================================================================
// VIEW 4 — PERSONS
// =====================================================================
function renderPersons() {
  const ps = sortedPersons();
  app.innerHTML = `
  <div class="entete-vue"><h2>${esc(translate("Personnes"))}</h2><span class="muted">${esc(translate("{{count}} personne(s)", { count: ps.length }))}</span></div>
  <form class="panneau" id="np-form" autocomplete="off">
    <div class="ligne" style="align-items:flex-end">
      <div><label for="np-nom">${esc(translate("Nom"))}</label><input type="text" id="np-nom" placeholder="${esc(translate("Nom de la nouvelle personne"))}"></div>
      <div><label for="np-alias">${esc(translate("Alias (facultatif)"))}</label><input type="text" id="np-alias" placeholder="${esc(translate("ex. : mon frère"))}"></div>
      <div style="flex:0 0 auto;min-width:0"><button class="action" type="submit">${esc(translate("+ Ajouter"))}</button></div>
    </div>
  </form>
  <div class="grille-pers">${ps.map(p => {
    const n = (journalIndex().personEvents.get(p.id) || []).length;
    return `<a class="panneau carte-pers" href="#/personne/${encodeURIComponent(p.id)}" style="color:inherit;text-decoration:none">
      <div class="nom" data-initiale="${esc((p.nom.trim()[0] || '?').toUpperCase())}">${esc(p.nom)}</div>
      ${p.alias ? `<div class="muted">${esc(p.alias)}</div>` : ''}
      <div class="muted" style="margin-top:4px">${esc(translate("{{count}} événement(s)", { count: n }))}</div>
      ${p.note ? `<p class="muted" style="margin:6px 0 0">${esc(p.note.slice(0, 120))}${p.note.length > 120 ? '…' : ''}</p>` : ''}
    </a>`;
  }).join('') || `<p class="muted">${esc(translate("Aucune personne enregistrée."))}</p>`}</div>`;

  document.getElementById('np-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('np-nom').value.trim();
    if (!name) { document.getElementById('np-nom').focus(); return; }
    if (state.journal.persons.some(x => x.nom.toLowerCase() === name.toLowerCase())
      && !confirm(translate("Une personne nommée « {{name}} » existe déjà. L’ajouter quand même ?", { name }))) return;
    const form = e.currentTarget;
    await withButtonLock(form.querySelector('[type="submit"]'), async () => {
      try {
        await api('POST', '/api/persons', { nom: name, alias: document.getElementById('np-alias').value.trim(), note: '' });
        await reload();
        renderPersons();
        toast(translate("{{name}} ajouté(e)", { name }));
        document.getElementById('np-nom').focus();
      } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
    });
  });
}

function renderPersonSheet(pid) {
  const p = state.journal.persons.find(x => x.id === pid);
  if (!p) { app.innerHTML = `<p class="muted">${esc(translate("Personne introuvable."))} <a href="#/personnes">${esc(translate("Retour à la liste"))}</a></p>`; return; }
  const evs = () => [...(journalIndex().personEvents.get(pid) || [])].sort(byChrono);
  app.innerHTML = `
  <p style="margin:0 0 8px"><a href="#/personnes" class="muted">${esc(translate("← Toutes les personnes"))}</a></p>
  <div class="entete-vue"><h2 id="fp-titre">${esc(p.nom)}</h2></div>
  <form class="panneau" id="fp-form" style="max-width:680px" autocomplete="off">
    <div class="ligne">
      <div><label for="fp-nom">${esc(translate("Nom"))}</label><input type="text" id="fp-nom" value="${esc(p.nom)}"></div>
      <div><label for="fp-alias">${esc(translate("Alias"))}</label><input type="text" id="fp-alias" value="${esc(p.alias || '')}"></div>
    </div>
    <label for="fp-note">${esc(translate("Note"))}</label><textarea id="fp-note">${esc(p.note || '')}</textarea>
    <div class="boutons">
      <button class="action" type="submit">${esc(translate("Enregistrer la fiche"))}</button>
      <span class="espace" style="flex:1"></span>
      <button class="action danger petit" type="button" id="fp-suppr">${esc(translate("Supprimer la personne"))}</button>
    </div>
  </form>
  <div class="entete-vue">
    <h3 id="fp-compte"></h3>
    <button class="action secondaire petit" id="fp-nouvel">${esc(translate("+ Nouvel événement avec {{name}}", { name: p.nom }))}</button>
  </div>
  <div id="fp-events"></div>`;

  const updateEvents = () => {
    const list = evs();
    document.getElementById('fp-compte').textContent = translate("{{count}} événement(s), ordre chronologique", { count: list.length });
    document.getElementById('fp-events').innerHTML = list.map(eventCard).join('') || `<p class="muted">${esc(translate("Aucun événement pour l’instant."))}</p>`;
  };
  state.refreshView = updateEvents;
  updateEvents();

  document.getElementById('fp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('fp-nom').value.trim();
    if (!name) { toast(translate("Le nom ne peut pas être vide")); return; }
    const form = e.currentTarget;
    await withButtonLock(form.querySelector('[type="submit"]'), async () => {
      try {
        await api('PUT', '/api/persons/' + pid, {
          nom: name, alias: document.getElementById('fp-alias').value.trim(), note: document.getElementById('fp-note').value,
        });
        await reload();
        document.getElementById('fp-titre').textContent = name;
        updateEvents();
        toast(translate("Fiche enregistrée"));
      } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
    });
  });
  document.getElementById('fp-nouvel').addEventListener('click', () => openEditor(null, { personnes: [pid] }));
  document.getElementById('fp-suppr').addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
    if (!confirm(translate("Supprimer {{name}} ? Ses événements sont conservés.", { name: p.nom }))) return;
    try {
      await api('DELETE', '/api/persons/' + pid);
      await reload();
      location.hash = '#/personnes';
      toast(translate("{{name}} supprimé(e)", { name: p.nom }), { label: translate("Annuler"), fn: async () => {
        await api('POST', '/api/persons', p);
        await reload();
        refresh();
        toast(translate("Personne restaurée"));
      } });
    } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
  }));
}

// =====================================================================
// VIEW 5 — CROSS-REFERENCES
// =====================================================================
function crossReferenceData(evs) {
  const matrix = new Map();
  const personEmotion = new Map();
  const tagDecade = new Map();
  for (const e of evs) {
    const eventPersons = new Set(e.personnes || []);
    const eventTags = new Map((e.tags || []).map((tag) => [normalizedText(tag), tag]));
    const eventEmotions = new Map((e.emotions || []).map((emotion) => [normalizedText(emotion.nom), emotion.nom]));
    const span = evSpan(e);
    const dec = span.known ? decade(span.inf) : null;
    for (const [key, label] of eventTags) {
      let entry = matrix.get(key);
      if (!entry) { entry = { label, persons: new Map() }; matrix.set(key, entry); }
      for (const pid of eventPersons) entry.persons.set(pid, (entry.persons.get(pid) || 0) + 1);
      if (dec !== null) {
        let decades = tagDecade.get(key);
        if (!decades) { decades = { label, values: new Map() }; tagDecade.set(key, decades); }
        decades.values.set(dec, (decades.values.get(dec) || 0) + 1);
      }
    }
    for (const pid of eventPersons) {
      let emotions = personEmotion.get(pid);
      if (!emotions) { emotions = new Map(); personEmotion.set(pid, emotions); }
      for (const [key, label] of eventEmotions) {
        const entry = emotions.get(key) || { label, count: 0 };
        entry.count += 1;
        emotions.set(key, entry);
      }
    }
  }
  const tagEntries = [...matrix.values()].sort((a, b) => a.label.localeCompare(b.label, getCurrentLanguage()));
  const topPersonEmotion = [...personEmotion].flatMap(([p, emotions]) =>
    [...emotions.values()].map((entry) => ({ p, em: entry.label, n: entry.count })))
    .filter((x) => x.n >= 2).sort((a, b) => b.n - a.n).slice(0, 12);
  const topTagDecade = [...tagDecade.values()].flatMap((entry) =>
    [...entry.values].map(([d, n]) => ({ t: entry.label, d, n })))
    .filter((x) => x.n >= 2).sort((a, b) => b.n - a.n).slice(0, 12);
  return { tagEntries, topPersonEmotion, topTagDecade };
}

function renderCrossRefs() {
  const evs = state.journal.events;
  const persons = sortedPersons();
  const { tagEntries, topPersonEmotion, topTagDecade } = crossReferenceData(evs);

  // tag x person matrix
  let matrix = '<table class="matrice"><tr><th>tag \\ personne</th>' +
    persons.map(p => `<th>${esc(p.nom)}</th>`).join('') + '</tr>';
  for (const entry of tagEntries) {
    const t = entry.label;
    matrix += `<tr><th>${esc(t)}</th>` + persons.map(p => {
      const n = entry.persons.get(p.id) || 0;
      return n ? `<td class="cliquable" data-tag="${esc(t)}" data-pers="${p.id}" title="${esc(translate("Voir ces {{count}} événement(s)", { count: n }))}">${n}</td>` : '<td class="zero">·</td>';
    }).join('') + '</tr>';
  }
  matrix += '</table>';

  // clusters of linked events
  const adjacency = new Map(evs.map(e => [e.id, new Set()]));
  for (const e of evs) for (const l of (e.liens || [])) {
    if (!adjacency.has(l.cible)) continue;
    adjacency.get(e.id).add(l.cible); adjacency.get(l.cible).add(e.id);
  }
  const seen = new Set(); const clusters = [];
  for (const e of evs) {
    if (seen.has(e.id)) continue;
    const component = []; const stack = [e.id];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id); component.push(id);
      for (const v of adjacency.get(id) || []) stack.push(v);
    }
    if (component.length > 1) clusters.push(component);
  }

  app.innerHTML = `
  <div class="entete-vue"><h2>${esc(translate("Recoupements"))}</h2><span class="muted">${esc(translate("Cliquez sur un chiffre ou une ligne pour voir les événements correspondants."))}</span></div>
  <div class="panneau"><h3 style="margin-top:0">${esc(translate("Matrice tag × personne (nombre d’événements communs)"))}</h3>
    ${tagEntries.length && persons.length ? `<div class="defilement-x">${matrix}</div>` : `<p class="muted">${esc(translate("Pas assez de données."))}</p>`}</div>
  <div class="ligne" style="align-items:flex-start">
    <div class="panneau" style="flex:1"><h3 style="margin-top:0">${esc(translate("Co-occurrences fréquentes : personne + émotion"))}</h3>
      ${topPersonEmotion.length ? `<table class="matrice"><tr><th>${esc(translate("personne"))}</th><th>${esc(translate("émotion"))}</th><th>${esc(translate("nb"))}</th></tr>` +
        topPersonEmotion.map(x => `<tr class="cliquable" data-pers="${x.p}" data-emo="${esc(x.em)}"><td>${esc(personName(x.p))}</td><td>${esc(x.em)}</td><td>${x.n}</td></tr>`).join('') + '</table>'
      : `<p class="muted">${esc(translate("Aucune co-occurrence répétée (≥ 2)."))}</p>`}</div>
    <div class="panneau" style="flex:1"><h3 style="margin-top:0">${esc(translate("Thèmes récurrents par époque : tag × décennie"))}</h3>
      ${topTagDecade.length ? `<table class="matrice"><tr><th>${esc(translate("tag"))}</th><th>${esc(translate("décennie"))}</th><th>${esc(translate("nb"))}</th></tr>` +
        topTagDecade.map(x => `<tr class="cliquable" data-tag="${esc(x.t)}" data-dec="${x.d}"><td>${esc(x.t)}</td><td>${esc(translate("années {{decade}}", { decade: x.d }))}</td><td>${x.n}</td></tr>`).join('') + '</table>'
      : `<p class="muted">${esc(translate("Aucun thème répété sur plusieurs événements d’une même décennie."))}</p>`}</div>
  </div>
  <div class="panneau"><h3 style="margin-top:0">${esc(translate("Grappes d’événements liés"))}</h3>
    ${clusters.length ? clusters.map(c => `<p>${c.map(id => `<a class="lien-ev" data-ev="${id}" tabindex="0">${esc(eventTitle(id))}</a>`).join(' ↔ ')}</p>`).join('')
    : `<p class="muted">${esc(translate("Aucun lien entre événements pour l’instant (section « Pour plus tard » d’un événement)."))}</p>`}</div>`;

  app.querySelectorAll('.cliquable').forEach(el => el.addEventListener('click', () => {
    const d = el.dataset;
    showInSearch({
      tag: d.tag || '', person: d.pers || '', emotion: d.emo || '', decade: d.dec || '',
    });
  }));
  app.querySelectorAll('.lien-ev').forEach(a => {
    const open = () => { const ev = findEvent(a.dataset.ev); if (ev) openEditor(ev); };
    a.addEventListener('click', open);
    a.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
}

// =====================================================================
// VIEW 6 — EXPORT
// =====================================================================
function renderExport() {
  const f = state.filters;
  const results = state.journal.events.filter(ev => passesFilters(ev, f));
  const filterDesc = describeFilters(f);
  app.innerHTML = `
  <div class="entete-vue"><h2>${esc(translate("Export"))}</h2></div>
  <div class="panneau">
    <h3 style="margin-top:0">${esc(translate("Préparer la séance"))}</h3>
    <p style="margin:0">${esc(translate("{{count}} événement(s) sélectionné(s) —", { count: results.length }))}
      ${filterDesc ? `<b>${esc(translate("filtres : {{filters}}", { filters: filterDesc }))}</b>` : translate("aucun filtre (tout le journal)")}.
      <a href="#/recherche">${esc(translate("Modifier la sélection"))}</a></p>
    <div class="boutons">
      <button class="action" id="ex-txt">${esc(translate("Télécharger le texte de séance (.txt)"))}</button>
      <button class="action secondaire" id="ex-copier">${esc(translate("Copier le texte"))}</button>
      <button class="action secondaire" id="ex-json-sel">${esc(translate("JSON de la sélection ({{count}})", { count: results.length }))}</button>
    </div>
  </div>
  <div class="panneau"><h3 style="margin-top:0">${esc(translate("Aperçu du texte de séance"))}</h3><pre id="ex-preview" style="white-space:pre-wrap;font-size:12px;max-height:420px;overflow:auto;margin:0">${esc(sessionText(results))}</pre></div>
  <div class="panneau">
    <h3 style="margin-top:0">${esc(translate("Sauvegarde complète"))}</h3>
    <p class="muted">${translate("Le fichier {{file}} est déjà sur votre disque, lisible et versionnable.", { file: '<code>data/journal.json</code>' })}
    ${esc(translate("Ce bouton en produit une copie téléchargeable identique."))}</p>
    <button class="action secondaire" id="ex-json">${esc(translate("Télécharger le JSON complet"))}</button>
  </div>`;

  document.getElementById('ex-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.journal, null, 2)], { type: 'application/json' });
    download(blob, 'journal-complet.json');
  });
  document.getElementById('ex-json-sel').addEventListener('click', () => {
    const data = { version: 1, persons: state.journal.persons, events: results };
    download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'journal-selection.json');
  });
  document.getElementById('ex-txt').addEventListener('click', () => {
    download(new Blob([sessionText(results)], { type: 'text/plain;charset=utf-8' }), 'seance-' + today() + '.txt');
  });
  document.getElementById('ex-copier').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(sessionText(results)); toast(translate("Texte copié dans le presse-papiers")); }
    catch { toast(translate("Copie impossible — sélectionnez le texte de l’aperçu")); }
  });
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function sessionText(evs) {
  const lines = [];
  lines.push(translate("JOURNAL DE VIE — sélection pour la séance du {{date}}", { date: fmtPretty(today()) }));
  lines.push(translate("(données personnelles, généré localement — {{count}} événement(s))", { count: evs.length }));
  lines.push('');
  const sorted = [...evs].sort(byChrono);
  for (const ev of sorted) {
    const s = evSpan(ev);
    const dateText = !s.known ? translate("[date inconnue]")
      : isPeriod(ev) ? `[${isOngoing(ev) ? translate("en cours depuis") : translate("période")} ${ev.debut.label || fmtPretty(ev.debut.borneInf)}${isOngoing(ev) ? '' : ' → ' + endText(ev)}]`
      : `[${translate(ev.debut.precision)}] ${ev.debut.label || fmtPretty(ev.debut.valeur || ev.debut.borneInf)}`;
    lines.push('• ' + ev.titre + '  ' + dateText);
    if (ev.lieu) lines.push(translate("  lieu : ") + ev.lieu);
    if (ev.contexte) lines.push(translate("  contexte : ") + ev.contexte);
    if ((ev.personnes || []).length) lines.push(translate("  personnes : ") + ev.personnes.map(personName).join(', '));
    if ((ev.emotions || []).length) lines.push(translate("  émotions : ") + ev.emotions.map(e => e.nom + ' (' + e.intensite + '/10)').join(', '));
    if ((ev.tags || []).length) lines.push(translate("  tags : ") + ev.tags.join(', '));
    if (ev.description) lines.push('  ' + ev.description.replace(/\n/g, '\n  '));
    if (ev.tcc) {
      if (ev.tcc.pensee) lines.push(translate("  PENSÉE AUTOMATIQUE ({{belief}} %) : {{thought}}", { belief: ev.tcc.croyance, thought: ev.tcc.pensee }));
      if ((ev.tcc.pieges || []).length) lines.push(translate("  pièges : ") + ev.tcc.pieges.map(k => TRAP_LABELS[k] || k).join(', '));
      if (ev.tcc.alternative) lines.push(translate("  PENSÉE ALTERNATIVE : {{thought}} (croyance de départ ramenée à {{belief}} %, émotion {{intensity}}/10)", { thought: ev.tcc.alternative, belief: ev.tcc.croyanceApres, intensity: ev.tcc.emotionApres }));
    }
    if (ev.hypothese) lines.push(translate("  HYPOTHÈSE : ") + ev.hypothese);
    if ((ev.liens || []).length) lines.push(translate("  liens : ") + ev.liens.map(l => eventTitle(l.cible) + (l.type ? ' (' + l.type + ')' : '')).join(' ; '));
    lines.push('');
  }
  return lines.join('\n');
}

// ---------- startup ----------
async function start() {
  startI18n();
  // phone: passphrase requested before any reading (encrypted local copy)
  if (typeof offline !== 'undefined' && offline.active) await olUnlock();
  try {
    state.context = await api('GET', '/api/contexte');
    document.body.classList.toggle('distant', !state.context.local);
    await reload();
  } catch (err) {
    app.innerHTML = `<div class="panneau"><b>${esc(translate("Impossible de lire le journal."))}</b><p class="muted">${translate("Le serveur local est-il lancé ({{command}}) ? Détail : {{detail}}", { command: '<code>node server.js</code>', detail: esc(err.message) })}</p></div>`;
    return;
  }
  route();
}

// =====================================================================
// MOOD OF THE DAY & WRITING IDEAS (displayed on the entry page)
// =====================================================================
function today() { return fmtLocalISO(Date.now()); }
function moodColor(n) { // 1 = soft red … 10 = green
  const h = Math.round(((n - 1) / 9) * 130);
  return `hsl(${h} 60% 52%)`;
}

// mini bar chart of the last N days; long histories are aggregated for display
const MAX_MOOD_BARS = 62;
function moodChart(days = 30, since = null) {
  const byDate = new Map(state.journal.humeurs.map(h => [h.date, h]));
  const end = parseISO(today());
  if (end === null) return { svg: '', average: null, count: 0 };
  const requestedStart = since ? parseISO(since) : null;
  const start = requestedStart ?? end - (days - 1) * DAY_MS;
  const n = Math.max(14, Math.round((end - Math.min(start, end)) / DAY_MS) + 1); // at least 2 weeks displayed
  const displayStart = end - (n - 1) * DAY_MS;
  const barCount = Math.min(n, MAX_MOOD_BARS);
  const buckets = Array.from({ length: barCount }, () => ({ count: 0, total: 0, first: '', last: '', mot: '' }));
  let count = 0, total = 0;
  for (let i = 0; i < n; i++) {
    const current = displayStart + i * DAY_MS;
    const d = fmtISO(current);
    const h = byDate.get(d);
    if (!h) continue;
    if (current >= start) { count++; total += h.note; }
    const bucket = buckets[Math.min(barCount - 1, Math.floor(i * barCount / n))];
    bucket.count += 1;
    bucket.total += h.note;
    if (!bucket.first) bucket.first = d;
    bucket.last = d;
    if (barCount === n) bucket.mot = h.mot || '';
  }
  const W = 300, H = 70, bw = W / barCount;
  let bars = '';
  buckets.forEach((bucket, i) => {
    if (!bucket.count) { bars += `<rect x="${i * bw + bw * .15}" y="${H - 2}" width="${bw * .7}" height="2" rx="1" class="h-vide"/>`; return; }
    const average = bucket.total / bucket.count;
    const hh = (average / 10) * (H - 4);
    const label = barCount === n
      ? `${fmtPretty(bucket.first)} : ${bucket.total}/10${bucket.mot ? ' — ' + esc(bucket.mot) : ''}`
      : `${fmtPretty(bucket.first)} – ${fmtPretty(bucket.last)} : ${average.toFixed(1)}/10`;
    bars += `<rect x="${i * bw + bw * .15}" y="${H - hh}" width="${bw * .7}" height="${hh}" rx="${Math.min(3, bw * .3)}" fill="${moodColor(average)}"><title>${label}</title></rect>`;
  });
  return { svg: `<svg class="graphe-humeur" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(translate("Humeur des derniers jours"))}">${bars}</svg>`, average: count ? (total / count) : null, count };
}

function renderMood() {
  const el = document.getElementById('carte-humeur');
  if (!el) return;
  const h = state.journal.humeurs.find(x => x.date === today());
  const chart = moodChart(30);
  el.innerHTML = `
    <h3 class="titre-carte">${esc(translate("Comment ça va aujourd’hui ?"))}</h3>
    <div class="echelle-humeur" role="radiogroup" aria-label="${esc(translate("Humeur de 1 à 10"))}">
      ${Array.from({ length: 10 }, (_, i) => i + 1).map(n => `<button type="button" role="radio" aria-checked="${h?.note === n}" class="${h?.note === n ? 'choisi' : ''}" style="--c:${moodColor(n)}" data-n="${n}">${n}</button>`).join('')}
    </div>
    <div class="legende-echelle"><span>${esc(translate("très mal"))}</span><span>${esc(translate("très bien"))}</span></div>
    <input type="text" id="humeur-mot" placeholder="${esc(translate("Un mot sur la journée ? (facultatif)"))}" value="${esc(h?.mot || '')}" ${h ? '' : 'hidden'}>
    <div class="entete-vue" style="margin-top:14px"><span class="muted">${esc(translate("30 derniers jours"))}</span>
      <span class="muted">${chart.average ? esc(translate("moyenne {{average}}/10", { average: chart.average.toFixed(1) })) : ''}</span></div>
    ${chart.svg}`;
  const save = async (note, mot) => {
    const current = state.journal.humeurs.find(x => x.date === today());
    await api('POST', '/api/humeurs', { date: today(), note: note ?? current?.note, mot: mot ?? current?.mot ?? '' });
    await reload();
  };
  const showSaveError = (err) => toast(translate("Erreur : {{error}}", { error: err.message }));
  el.querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', async () => {
    if (b.disabled) return;
    const buttons = [...el.querySelectorAll('[data-n]')];
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await save(Number(b.dataset.n));
      renderMood();
      document.getElementById('humeur-mot')?.focus();
    } catch (err) {
      renderMood();
      showSaveError(err);
    }
  }));
  const mot = el.querySelector('#humeur-mot');
  mot.addEventListener('change', async () => {
    mot.disabled = true;
    try { await save(null, mot.value.trim()); } catch (err) { showSaveError(err); } finally { mot.disabled = false; }
  });
  mot.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); mot.blur(); } });
}

let ideaIndex = null;
function renderIdea() {
  const el = document.getElementById('carte-idee');
  if (!el) return;
  const qs = state.journal.reglages.questions || [];
  if (!qs.length) { el.hidden = true; return; }
  if (ideaIndex === null || ideaIndex >= qs.length) ideaIndex = Math.floor(Math.random() * qs.length);
  el.innerHTML = `
    <h3 class="titre-carte">${esc(translate("Besoin d’une idée ?"))}</h3>
    <p class="question-idee">${esc(qs[ideaIndex])}</p>
    <div class="boutons" style="margin-top:10px">
      <button class="action petit" id="idee-ecrire">${esc(translate("Écrire là-dessus"))}</button>
      <button class="action secondaire petit" id="idee-autre">${esc(translate("Une autre"))}</button>
    </div>`;
  el.querySelector('#idee-autre').addEventListener('click', () => {
    let n = ideaIndex;
    if (qs.length > 1) while (n === ideaIndex) n = Math.floor(Math.random() * qs.length);
    ideaIndex = n; renderIdea();
  });
  el.querySelector('#idee-ecrire').addEventListener('click', () =>
    openEditor(null, { description: qs[ideaIndex] + '\n\n' }));
}
