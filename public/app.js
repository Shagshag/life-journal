/* mes-evenements — vanilla SPA, all data goes through the local API
   which writes to data/journal.json. No external network calls. */
'use strict';

// ---------- global state ----------
const EMPTY_FILTERS = { q: '', person: '', tag: '', emotion: '', precision: '', status: '', yearMin: '', yearMax: '' };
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

const app = document.getElementById('app');
const saveState = document.getElementById('save-state');

const PRECISION_VALUES = ['exacte', 'approximative', 'fourchette', 'inconnue'];
const PRECISION_LABELS = { exacte: 'date exacte', approximative: 'approximative', fourchette: 'fourchette', inconnue: 'date inconnue' };
// fin.precision = 'en-cours': the event is still ongoing (relationship, job…), its end is « today »
const ONGOING = 'en-cours';
const STATUSES = [['en-cours', 'en cours'], ['termine', 'terminé / ponctuel']];
const STATUS_LABELS = Object.fromEntries(STATUSES);

// ---------- API ----------
async function api(method, path, body) {
  // phone: local copy + queue when the PC does not respond (horsligne.js)
  if (typeof offline !== 'undefined' && offline.active) return apiOffline(method, path, body);
  const opt = { method, headers: {} };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  const r = await fetch(path, opt);
  if (r.status === 401) { location.reload(); throw new Error('appareil non autorisé'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  if (method !== 'GET') flashSaved();
  return r.json();
}
async function apiUpload(file) {
  let r;
  try { r = await fetch('/api/attachments?name=' + encodeURIComponent(file.name), { method: 'POST', body: file }); }
  catch { throw new Error('pièces jointes indisponibles hors ligne : le PC ne répond pas'); }
  if (!r.ok) throw new Error('upload échoué');
  flashSaved();
  return r.json();
}
let flashTimer = null;
function flashSaved() {
  saveState.textContent = '✓ enregistré ' + new Date().toLocaleTimeString().slice(0, 5);
  saveState.classList.add('saved');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { saveState.textContent = '● local'; saveState.classList.remove('saved'); }, 2500);
}
async function reload() {
  state.journal = await api('GET', '/api/journal');
  updateDatalists();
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
function frequencies(list) {
  const m = new Map();
  for (const x of list) { const k = x.trim(); if (k) m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).map(x => x[0]);
}
function allTags() { return frequencies(state.journal.events.flatMap(e => e.tags || [])); }
function allEmotions() { return frequencies(state.journal.events.flatMap(e => (e.emotions || []).map(x => x.nom))); }
function sortedPersons() { return [...state.journal.persons].sort((a, b) => a.nom.localeCompare(b.nom, 'fr')); }
function updateDatalists() {
  const opt = (v) => `<option value="${esc(v)}"></option>`;
  document.getElementById('dl-tags').innerHTML = allTags().map(opt).join('');
  document.getElementById('dl-emotions').innerHTML = allEmotions().map(opt).join('');
  document.getElementById('dl-personnes').innerHTML = sortedPersons().map(p => opt(p.nom)).join('');
}

// ---------- date utilities ----------
function parseISO(s) { // "YYYY-MM-DD" -> ms (local midnight)
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1).getTime();
}
function fmtISO(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function fmtPretty(s) { // "2019-06-15" -> "15 juin 2019"
  if (!s) return '';
  const months = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
  const [y, m, d] = s.split('-').map(Number);
  return d + ' ' + months[m - 1] + ' ' + y;
}
function decade(ms) { return Math.floor(new Date(ms).getFullYear() / 10) * 10; }

function evSpan(ev) { // {inf, sup, known}
  const d = ev.debut;
  if (!d || d.precision === 'inconnue' || !d.borneInf) return { inf: null, sup: null, known: false };
  const inf = parseISO(d.borneInf);
  const end = ev.fin;
  let sup = parseISO(d.borneSup) ?? inf;
  if (end && end.borneSup) sup = Math.max(sup, parseISO(end.borneSup));
  if (isOngoing(ev)) sup = Math.max(sup, parseISO(fmtISO(Date.now())));
  return { inf, sup, known: true };
}
function isOngoing(ev) { return ev.fin?.precision === ONGOING; }
function endText(ev) { // end label of a period
  if (isOngoing(ev)) return 'aujourd’hui (en cours)';
  return ev.fin.label || fmtPretty(ev.fin.borneSup || ev.fin.borneInf);
}
function isPeriod(ev) {
  const s = evSpan(ev);
  if (s.known && isOngoing(ev)) return true;
  return s.known && ev.fin && ev.fin.borneInf && (parseISO(ev.fin.borneSup || ev.fin.borneInf) - parseISO(ev.debut.borneInf)) > 3 * 86400000;
}
function personName(id) {
  const p = state.journal.persons.find((x) => x.id === id);
  return p ? p.nom : id;
}
function eventTitle(id) {
  const e = state.journal.events.find((x) => x.id === id);
  return e ? e.titre : id;
}
function findEvent(id) { return state.journal.events.find(e => e.id === id); }
const byChrono = (a, b) => (evSpan(a).inf ?? Infinity) - (evSpan(b).inf ?? Infinity);

// ---------- escaping ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function splitCommas(s) { return s.split(',').map(x => x.trim()).filter(Boolean); }
function dedupe(list) {
  const seen = new Set();
  return list.filter(x => { const k = x.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

// ---------- shared filtering ----------
function passesFilters(ev, f) {
  if (f.person && !(ev.personnes || []).includes(f.person)) return false;
  if (f.tag && !(ev.tags || []).map(t => t.toLowerCase()).includes(f.tag.toLowerCase())) return false;
  if (f.emotion && !(ev.emotions || []).some(e => e.nom.toLowerCase() === f.emotion.toLowerCase())) return false;
  if (f.precision && (ev.debut?.precision || 'inconnue') !== f.precision) return false;
  if (f.status && (f.status === ONGOING) !== isOngoing(ev)) return false;
  const s = evSpan(ev);
  if (f.yearMin) {
    if (!s.known) return false;
    if (new Date(s.sup).getFullYear() < Number(f.yearMin)) return false;
  }
  if (f.yearMax) {
    if (!s.known) return false;
    if (new Date(s.inf).getFullYear() > Number(f.yearMax)) return false;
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
  return [f.q && `texte « ${f.q} »`, f.person && personName(f.person), f.tag && `#${f.tag}`, f.emotion,
    f.precision && PRECISION_LABELS[f.precision], f.status && STATUS_LABELS[f.status], f.yearMin && `à partir de ${f.yearMin}`, f.yearMax && `jusqu’à ${f.yearMax}`]
    .filter(Boolean).join(', ');
}
function showInSearch(filters) {
  state.filters = { ...EMPTY_FILTERS, ...filters };
  location.hash = '#/recherche';
}

// ---------- routing ----------
const RENDERERS = {};   // view -> render function (completed by frise.js, seances.js, reglages.js)
function route() {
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
  document.getElementById('tiroir-titre').textContent = ev ? 'Modifier l’événement' : 'Nouvel événement';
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
  if (!force && drawer.dirty && !confirm('Fermer sans enregistrer vos modifications ?')) return false;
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
      <label for="fe-titre">${isThought ? 'Situation en quelques mots *' : 'Titre *'}</label>
      <input type="text" id="fe-titre" name="titre" required value="${esc(src.titre || '')}" placeholder="${isThought ? 'ex. : mon chef ne m’a pas répondu' : 'En quelques mots : que s’est-il passé ?'}">
      <label class="interrupteur"><input type="checkbox" name="aAborder" ${src.aAborder ? 'checked' : ''}><span></span> À aborder lors de la prochaine séance</label>

      <div class="ligne" style="margin-top:12px">
        <div>${dateField('debut', src.debut, 'Quand ?', false)}</div>
        <div>${dateField('fin', src.fin, 'Jusqu’à quand ?', true)}</div>
      </div>

      <div class="label-ligne">
        <label for="fe-desc">${isThought ? 'Que s’est-il passé ? (faits)' : 'Description'}</label>
        ${(state.journal.reglages.ia?.mode || 'off') !== 'off' ? '<button type="button" class="action secondaire petit bouton-ia" id="btn-ia" title="Propose date, personnes, émotions, tags, lieu à partir du texte">✨ Compléter avec l’IA</button>' : ''}
      </div>
      <textarea id="fe-desc" name="description" placeholder="Ce dont vous vous souvenez : faits, détails, ce que vous avez ressenti…">${esc(src.description || '')}</textarea>
      <p class="aide" id="ia-msg" hidden></p>

      <details class="tcc" ${isThought ? 'open' : ''}>
        <summary>Journal de pensées (TCC) <span class="muted">— analyser une pensée automatique</span></summary>
        <label for="tcc-pensee">Pensée automatique : qu’est-ce qui vous est passé par la tête ?</label>
        <textarea id="tcc-pensee" name="tcc-pensee" style="min-height:60px" placeholder="ex. : « il pense que je suis nul »">${esc(tcc.pensee || '')}</textarea>
        <label>J’y crois à <b class="val-croyance">${tcc.croyance ?? 70}</b> %</label>
        <input type="range" name="tcc-croyance" min="0" max="100" step="5" value="${tcc.croyance ?? 70}">
        <label>Pièges de pensée repérés</label>
        <div class="chips" id="tcc-pieges">${TRAPS.map(([k, l, d]) => `<label class="choix-pers" title="${esc(d)}"><input type="checkbox" value="${k}" ${(tcc.pieges || []).includes(k) ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div>
        <label for="tcc-alt">Pensée alternative, plus nuancée</label>
        <textarea id="tcc-alt" name="tcc-alternative" style="min-height:60px" placeholder="Que dirais-je à un ami dans la même situation ?">${esc(tcc.alternative || '')}</textarea>
        <div class="ligne">
          <div><label>Croyance dans la pensée de départ, après : <b class="val-croyance-apres">${tcc.croyanceApres ?? 40}</b> %</label>
            <input type="range" name="tcc-croyanceApres" min="0" max="100" step="5" value="${tcc.croyanceApres ?? 40}"></div>
          <div><label>Intensité de l’émotion, après : <b class="val-emo-apres">${tcc.emotionApres ?? 5}</b>/10</label>
            <input type="range" name="tcc-emotionApres" min="0" max="10" value="${tcc.emotionApres ?? 5}"></div>
        </div>
      </details>

      <fieldset class="section"><legend>Qui ?</legend>
        <div class="chips" id="pers-checks">
          ${sortedPersons().map(x => personChoiceHtml(x.id, x.nom, selectedIds.has(x.id))).join('')}
          ${(src.newPersons || []).map(name => personChoiceHtml('new:' + name, name + ' (nouveau)', true)).join('')}
        </div>
        <input type="text" id="new-pers" list="dl-personnes" placeholder="Ajouter une personne (nom puis Entrée)" style="margin-top:6px;max-width:320px">
      </fieldset>

      <fieldset class="section"><legend>Ressenti</legend>
        <label>Émotions et intensité (1 = faible, 10 = très forte)</label>
        <div id="emotions-rows"></div>
        <button type="button" class="action secondaire petit" id="btn-add-emo">+ une autre émotion</button>

        <label for="tag-input">Tags / thèmes</label>
        <div class="chips" id="tags-chips"></div>
        <input type="text" id="tag-input" list="dl-tags" placeholder="ajouter un tag (Entrée ou virgule)" style="margin-top:4px;max-width:320px">
      </fieldset>

      <fieldset class="section"><legend>Où, dans quel contexte ?</legend>
        <div class="ligne">
          <div><label for="fe-lieu">Lieu</label><input type="text" id="fe-lieu" name="lieu" value="${esc(src.lieu || '')}"></div>
          <div><label for="fe-ctx">Contexte</label><input type="text" id="fe-ctx" name="contexte" value="${esc(src.contexte || '')}" placeholder="ex. : période d’examens, après le déménagement…"></div>
        </div>
      </fieldset>

      <details ${hasLater ? 'open' : ''}>
        <summary>Pour plus tard : hypothèse, liens, pièces jointes</summary>
        <label for="fe-hyp">Hypothèse (schémas repérés en séance)</label>
        <textarea id="fe-hyp" name="hypothese" style="min-height:50px">${esc(src.hypothese || '')}</textarea>

        <label>Liens avec d’autres événements</label>
        <div id="liens-rows"></div>
        <button type="button" class="action secondaire petit" id="btn-add-lien">+ lien</button>

        <label for="pj-input">Pièces jointes</label>
        <input type="file" id="pj-input" multiple>
        <div class="chips" id="pj-list"></div>
      </details>
    </div>
    <div class="pied">
      <button class="action" type="submit">${ev ? 'Enregistrer' : 'Créer l’événement'}</button>
      <button class="action secondaire" type="button" id="btn-annuler">Annuler</button>
      <span class="muted"><kbd>Ctrl</kbd>+<kbd>Entrée</kbd> pour enregistrer · <kbd>Échap</kbd> pour fermer</span>
      <span class="espace"></span>
      ${ev ? '<button class="action danger petit" type="button" id="btn-suppr">Supprimer</button>' : ''}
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
    exacte: 'Date exacte',
    approximative: 'Approximative (été 2019, vers 2015…)',
    fourchette: 'Entre deux dates',
    inconnue: isEnd ? 'Pas de fin (événement ponctuel)' : 'Je ne sais pas',
  };
  if (isEnd) labels[ONGOING] = 'Toujours en cours';
  const choices = isEnd ? [...PRECISION_VALUES, ONGOING] : PRECISION_VALUES;
  return `
  <div class="champ-date">
    <div class="titre-champ">${title}</div>
    <select name="${prefix}-precision" aria-label="${esc(title)}">
      ${choices.map(p => `<option value="${p}" ${v.precision === p ? 'selected' : ''}>${labels[p]}</option>`).join('')}
    </select>
    <div class="cd-exacte" style="margin-top:6px">
      <input type="date" name="${prefix}-valeur" value="${esc(v.valeur || v.borneInf || '')}" aria-label="date">
    </div>
    <div class="cd-plage" style="margin-top:6px">
      <input type="text" name="${prefix}-label" placeholder="ex. : été 2019, vers 2015, avant 2010" value="${esc(v.precision === 'exacte' ? '' : (v.label || ''))}" aria-label="description de la date">
      <div class="presets cd-presets">
        <input type="number" class="preset-annee" placeholder="année" min="1900" max="2100" aria-label="année" value="${esc((v.borneInf || '').slice(0, 4))}">
        ${[['ete', 'été'], ['printemps', 'printemps'], ['automne', 'automne'], ['hiver', 'hiver'], ['vers', 'vers…'], ['avant', 'avant…'], ['enfance', 'enfance']]
          .map(([k, l]) => `<button type="button" class="action secondaire petit" data-preset="${k}">${l}</button>`).join('')}
      </div>
      <div class="ligne">
        <div><label>au plus tôt</label><input type="date" name="${prefix}-borneInf" value="${esc(v.borneInf || '')}"></div>
        <div><label>au plus tard</label><input type="date" name="${prefix}-borneSup" value="${esc(v.borneSup || '')}"></div>
      </div>
    </div>
    <div class="cd-inconnue aide">${isEnd ? 'Laissez ainsi pour un événement ponctuel.' : 'L’événement sera rangé dans la bande « date inconnue » de la frise. Vous pourrez préciser plus tard.'}</div>
    ${isEnd ? '<div class="cd-en-cours aide">La période s’étend jusqu’à aujourd’hui et continue d’avancer sur la frise. Quand elle se termine, choisissez sa date de fin.</div>' : ''}
  </div>`;
}
const TRAPS = [
  ['tout-ou-rien', 'Tout ou rien', 'Voir les choses en noir ou blanc, sans nuance.'],
  ['generalisation', 'Généralisation', '« Toujours », « jamais » à partir d’un seul fait.'],
  ['filtre', 'Filtre mental', 'Ne retenir que le négatif.'],
  ['disqualifier', 'Disqualifier le positif', '« Ça ne compte pas », « c’était de la chance ».'],
  ['lecture-pensee', 'Lecture de pensée', 'Croire savoir ce que l’autre pense.'],
  ['prediction', 'Erreur de prédiction', 'Prédire que ça va mal se passer.'],
  ['catastrophe', 'Catastrophisme', 'Imaginer le pire scénario.'],
  ['emotionnel', 'Raisonnement émotionnel', '« Je le ressens, donc c’est vrai ».'],
  ['je-dois', '« Je dois »', 'Exigences rigides envers soi ou les autres.'],
  ['etiquette', 'Étiquetage', '« Je suis nul », « il est méchant ».'],
  ['personnalisation', 'Personnalisation', 'Se sentir responsable de tout.'],
];
const TRAP_LABELS = Object.fromEntries(TRAPS.map(([k, l]) => [k, l]));

// Keys are data-preset attribute values (DOM contract): do not rename.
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
      host.querySelector('#form-msg').textContent = 'Indiquez d’abord l’année dans la petite case « année ».';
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
    div.innerHTML = `<input type="text" class="emo-nom" list="dl-emotions" placeholder="ex. : colère, soulagement…" value="${esc(name || '')}" aria-label="émotion">
      <input type="range" class="emo-int" min="1" max="10" value="${intensity || 5}" aria-label="intensité">
      <output>${intensity || 5}</output>
      <button type="button" class="bouton-icone emo-del" aria-label="Retirer cette émotion" title="Retirer">✕</button>`;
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
      `<span class="chip tag-famille">${esc(t)} <button type="button" data-i="${i}" aria-label="Retirer le tag ${esc(t)}">✕</button></span>`).join('');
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
    else checks.insertAdjacentHTML('beforeend', personChoiceHtml(value, existing ? existing.nom : name + ' (nouveau)', true));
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
  const targets = state.journal.events.filter(e => !ev || e.id !== ev.id).sort((a, b) => a.titre.localeCompare(b.titre, 'fr'));
  function renderLinks() {
    linksHost.innerHTML = links.map((l, i) => `
      <div class="ligne-emo">
        <select class="lien-cible" style="flex:1" aria-label="événement lié">
          ${targets.map(e => `<option value="${e.id}" ${l.cible === e.id ? 'selected' : ''}>${esc(e.titre)}</option>`).join('')}
        </select>
        <input type="text" class="lien-type" style="flex:1" placeholder="nature du lien (cause, schéma…)" value="${esc(l.type || '')}" aria-label="nature du lien">
        <button type="button" class="bouton-icone lien-del" data-i="${i}" aria-label="Retirer ce lien">✕</button>
      </div>`).join('');
    linksHost.querySelectorAll('.lien-del').forEach(b => b.addEventListener('click', () => { links.splice(Number(b.dataset.i), 1); renderLinks(); markDirty(); }));
    linksHost.querySelectorAll('.lien-cible').forEach((s, i) => s.addEventListener('change', () => links[i].cible = s.value));
    linksHost.querySelectorAll('.lien-type').forEach((s, i) => s.addEventListener('input', () => links[i].type = s.value));
  }
  renderLinks();
  host.querySelector('#btn-add-lien').addEventListener('click', () => {
    if (!targets.length) { host.querySelector('#form-msg').textContent = 'Aucun autre événement à lier pour l’instant.'; return; }
    links.push({ cible: targets[0].id, type: '' });
    renderLinks();
    linksHost.querySelector('.ligne-emo:last-child select').focus();
  });

  // attachments
  const pjList = host.querySelector('#pj-list');
  let attachments = (ev?.piecesJointes || []).map(x => ({ ...x }));
  function renderAttachments() {
    pjList.innerHTML = attachments.map((x, i) =>
      `<span class="chip"><a href="/api/attachments/${encodeURIComponent(x.id)}" target="_blank">${esc(x.nom)}</a>
       <button type="button" data-i="${i}" aria-label="Retirer">✕</button></span>`).join('');
    pjList.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { attachments.splice(Number(b.dataset.i), 1); renderAttachments(); markDirty(); }));
  }
  host.querySelector('#pj-input').addEventListener('change', async (e) => {
    try {
      for (const f of e.target.files) attachments.push(await apiUpload(f));
    } catch (err) { host.querySelector('#form-msg').textContent = 'Erreur : ' + err.message; }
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
    btnIA.textContent = '✨ Analyse en cours…';
    iaMsg.hidden = false; iaMsg.className = 'aide';
    iaMsg.textContent = state.journal.reglages.ia.mode === 'cloud'
      ? 'Le texte est envoyé à l’API Claude (Anthropic)…' : 'Analyse locale avec Ollama, cela peut prendre une minute…';
    try {
      // Request key « texte » and response keys « modele »/« resultat » are an API contract.
      const { resultat: r, source, modele: model } = await api('POST', '/api/ia/completer', { texte: text });
      const additions = [];
      // date: only if still « je ne sais pas »
      const selDebut = form.querySelector('[name="debut-precision"]');
      if (selDebut.value === 'inconnue' && r.date && r.date.precision !== 'inconnue' && /^\d{4}-\d{2}-\d{2}$/.test(r.date.debut)) {
        const end = /^\d{4}-\d{2}-\d{2}$/.test(r.date.fin) ? r.date.fin : r.date.debut;
        selDebut.value = r.date.precision;
        if (r.date.precision === 'exacte') form.querySelector('[name="debut-valeur"]').value = r.date.debut;
        else {
          form.querySelector('[name="debut-label"]').value = r.date.libelle || '';
          form.querySelector('[name="debut-borneInf"]').value = r.date.debut;
          form.querySelector('[name="debut-borneSup"]').value = end;
        }
        updateDateField(selDebut.closest('.champ-date'));
        additions.push('date (' + (r.date.libelle || fmtPretty(r.date.debut)) + ')');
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
        if (val && !inp.value.trim()) { inp.value = val; additions.push(field + ' : ' + val); }
      }
      if (additions.length) markDirty();
      iaMsg.textContent = additions.length
        ? `Ajouté par l’IA (${source === 'cloud' ? 'Claude' : 'locale'}, ${model}) : ${additions.join(', ')}. Vérifiez avant d’enregistrer.`
        : 'L’IA n’a rien trouvé à ajouter.';
    } catch (err) {
      iaMsg.className = 'msg-erreur';
      iaMsg.textContent = 'IA : ' + err.message;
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
      msg.textContent = 'Le titre est obligatoire.';
      form.querySelector('[name="titre"]').focus();
      return;
    }
    function readDate(prefix) {
      const precision = form.querySelector(`[name="${prefix}-precision"]`).value;
      const dateValue = form.querySelector(`[name="${prefix}-valeur"]`).value || '';
      const label = form.querySelector(`[name="${prefix}-label"]`).value.trim();
      let inf = form.querySelector(`[name="${prefix}-borneInf"]`).value || null;
      let sup = form.querySelector(`[name="${prefix}-borneSup"]`).value || null;
      if (precision === ONGOING) return { precision, valeur: '', label: 'en cours', borneInf: null, borneSup: null };
      if (precision === 'inconnue' || (precision === 'exacte' && !dateValue)) return null;
      if (precision === 'exacte') return { precision, valeur: dateValue, label: fmtPretty(dateValue), borneInf: dateValue, borneSup: dateValue };
      // missing bounds: deduced from a year written in the label (« vers 2015 »)
      if (!inf && !sup) {
        const m = label.match(/\b(1[89]\d\d|20\d\d)\b/);
        if (m) { inf = `${m[1]}-01-01`; sup = `${m[1]}-12-31`; }
      }
      if (inf && !sup) sup = inf;
      if (sup && !inf) inf = sup;
      if (inf && sup && inf > sup) [inf, sup] = [sup, inf];
      if (!inf && !label) return null;
      return { precision, valeur: dateValue, label: label || (inf && sup ? `${fmtPretty(inf)} – ${fmtPretty(sup)}` : ''), borneInf: inf, borneSup: sup };
    }
    const start = readDate('debut') || { precision: 'inconnue', valeur: '', label: 'date inconnue', borneInf: null, borneSup: null };
    if (start.precision !== 'inconnue' && !start.borneInf) {
      msg.textContent = 'Pour placer l’événement sur la frise, indiquez une année ou des dates « au plus tôt / au plus tard ».';
      return;
    }
    const endRead = readDate('fin');
    if (endRead && endRead.borneSup && start.borneInf && endRead.borneSup < start.borneInf) {
      msg.textContent = 'La fin est antérieure au début : vérifiez les dates.';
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
      toast(ev ? 'Modifications enregistrées' : `« ${title} » ajouté au journal`);
      refresh();
    } catch (err) {
      msg.textContent = 'Erreur : ' + err.message;
      btn.disabled = false;
    }
  });

  const del = host.querySelector('#btn-suppr');
  if (del) del.addEventListener('click', async () => {
    if (!confirm(`Supprimer « ${ev.titre} » ?`)) return;
    await api('DELETE', '/api/events/' + ev.id);
    await reload();
    closeEditor(true);
    refresh();
    toast('Événement supprimé', { label: 'Annuler', fn: async () => {
      await api('POST', '/api/events', ev);   // same id: links stay valid
      await reload();
      refresh();
      toast('Événement restauré');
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
  const dateText = !s.known ? 'date inconnue'
    : isPeriod(ev) ? `${fmtPretty(ev.debut.borneInf)} → ${isOngoing(ev) ? 'aujourd’hui' : fmtPretty(ev.fin.borneSup || ev.fin.borneInf)} (${isOngoing(ev) ? 'en cours' : 'période'})`
    : (ev.debut.label || fmtPretty(ev.debut.valeur || ev.debut.borneInf));
  return `<div class="carte-ev ${esc(s.known ? prec : 'inconnue')}" data-ev="${ev.id}" tabindex="0" role="button" title="Ouvrir pour lire ou modifier">
    <span class="titre">${highlight(ev.titre, words)}</span>
    ${s.known && prec !== 'exacte' ? `<span class="badge-prec ${esc(prec)}">${esc(prec)}</span>` : ''}
    ${isOngoing(ev) ? '<span class="badge-prec en-cours" title="Toujours en cours">en cours</span>' : ''}
    ${ev.type === 'pensee' ? '<span class="badge-prec tcc">pensée</span>' : ''}
    ${ev.aAborder ? '<span class="badge-prec seance" title="À aborder lors de la prochaine séance">📌 séance</span>' : ''}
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
  <div class="entete-vue"><h2>Saisie rapide</h2></div>
  <div class="grille-saisie">
  <div class="colonne-principale">
  <div class="panneau">
    <p class="muted" style="margin-top:0">Un titre suffit — tout le reste est facultatif et peut être complété plus tard.
    Idée floue, date inconnue : capturez maintenant, précisez ensuite.</p>
    <form id="form-rapide" autocomplete="off">
      <label for="q-titre">Que s’est-il passé ? *</label>
      <input type="text" id="q-titre" required placeholder="ex. : dispute avec Thomas, rêve étrange…">
      <div class="ligne">
        <div><label for="q-date">Date exacte</label><input type="date" id="q-date"></div>
        <div class="ou">ou</div>
        <div><label for="q-annee">Année approximative</label><input type="number" id="q-annee" min="1900" max="2100" placeholder="ex. : 2015"></div>
      </div>
      <div class="ligne">
        <div><label for="q-emotion">Émotion dominante</label><input type="text" id="q-emotion" list="dl-emotions" placeholder="ex. : colère"></div>
        <div><label for="q-int">Intensité : <b id="q-int-val">5</b>/10</label><input type="range" id="q-int" min="1" max="10" value="5" style="width:100%"></div>
      </div>
      <div class="ligne">
        <div><label for="q-tags">Tags (séparés par des virgules)</label><input type="text" id="q-tags" placeholder="famille, travail…">
          <div class="chips" id="sugg-tags"></div></div>
        <div><label for="q-personnes">Personnes impliquées (séparées par des virgules)</label><input type="text" id="q-personnes" placeholder="noms">
          <div class="chips" id="sugg-pers"></div></div>
      </div>
      <div class="boutons">
        <button class="action" type="submit">Enregistrer</button>
        <button class="action secondaire" type="button" id="btn-complet">Plus de détails…</button>
        <span class="muted">Entrée pour enregistrer · « Plus de détails » reprend ce que vous avez déjà tapé</span>
      </div>
      <p class="msg-erreur" id="q-msg" role="alert"></p>
    </form>
  </div>
  <div class="entete-vue"><h3>Dernières saisies</h3><a href="#/recherche" class="muted">tout voir →</a></div>
  <div id="dernieres"></div>
  </div>
  <aside class="colonne-laterale">
    <div class="panneau" id="carte-humeur"></div>
    <div class="panneau" id="carte-idee"></div>
    <div class="panneau">
      <h3 class="titre-carte">Journal de pensées</h3>
      <p class="muted">Une pensée qui tourne en boucle ? Analysez-la : situation, pensée automatique, pièges, pensée alternative.</p>
      <button class="action secondaire" id="btn-tcc" style="width:100%">🧠 Analyser une pensée</button>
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
      host.innerHTML = available.map(v => `<button type="button" class="chip" title="Ajouter « ${esc(v)} »">+ ${esc(v)}</button>`).join('');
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
      ? { precision: 'exacte', valeur: date, label: fmtPretty(date), borneInf: date, borneSup: date }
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
    const d = readQuickEntry();
    if (!d.titre) { $('q-msg').textContent = 'Donnez au moins un titre.'; $('q-titre').focus(); return; }
    $('q-msg').textContent = '';
    try {
      for (const name of d.newPersons) d.personnes.push((await api('POST', '/api/persons', { nom: name })).id);
      delete d.newPersons;
      const created = await api('POST', '/api/events', d);
      await reload();
      e.target.reset();
      $('q-int-val').textContent = '5';
      suggestions();
      renderLatest();
      $('q-titre').focus();
      toast(`« ${created.titre} » enregistré`, { label: 'Compléter', fn: () => { const ev = findEvent(created.id); if (ev) openEditor(ev); } });
    } catch (err) { $('q-msg').textContent = 'Erreur : ' + err.message; }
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
  el.innerHTML = evs.length ? evs.map(eventCard).join('') : '<p class="muted">Aucun événement pour l’instant.</p>';
}

// =====================================================================
// VIEW 3 — SEARCH & FILTERS
// =====================================================================
function renderSearch() {
  const f = state.filters;
  const opts = (empty, list, current, val = x => x, lib = x => x) =>
    `<option value="">${empty}</option>` + list.map(x => `<option value="${esc(val(x))}" ${current === val(x) ? 'selected' : ''}>${esc(lib(x))}</option>`).join('');
  app.innerHTML = `
  <div class="entete-vue"><h2>Recherche</h2><span class="muted" id="rf-count"></span></div>
  <div class="panneau">
    <div class="barre-filtres">
      <input type="search" id="rf-q" value="${esc(f.q)}" placeholder="Rechercher dans les titres, descriptions, lieux, tags, personnes…" aria-label="Recherche texte">
    </div>
    <div class="barre-filtres" style="margin-top:8px">
      <select id="rf-pers" aria-label="Personne">${opts('Toutes les personnes', sortedPersons(), f.person, p => p.id, p => p.nom)}</select>
      <select id="rf-tag" aria-label="Tag">${opts('Tous les tags', [...allTags()].sort((a, b) => a.localeCompare(b, 'fr')), f.tag)}</select>
      <select id="rf-emo" aria-label="Émotion">${opts('Toutes les émotions', [...allEmotions()].sort((a, b) => a.localeCompare(b, 'fr')), f.emotion)}</select>
      <select id="rf-prec" aria-label="Précision de la date">${opts('Toutes les précisions', PRECISION_VALUES, f.precision, x => x, x => PRECISION_LABELS[x])}</select>
      <select id="rf-statut" aria-label="En cours ou terminé">${opts('En cours ou non', STATUSES, f.status, x => x[0], x => x[1])}</select>
      <input type="number" id="rf-amin" value="${esc(f.yearMin)}" placeholder="depuis (année)" aria-label="depuis l’année">
      <input type="number" id="rf-amax" value="${esc(f.yearMax)}" placeholder="jusqu’à (année)" aria-label="jusqu’à l’année">
      <button type="button" class="lien" id="rf-reset">Réinitialiser</button>
      <span style="flex:1"></span>
      <button type="button" class="action secondaire petit" id="rf-export">Exporter cette sélection →</button>
    </div>
  </div>
  <div id="rf-resultats"></div>`;

  const FIELDS = [['rf-q', 'q'], ['rf-pers', 'person'], ['rf-tag', 'tag'], ['rf-emo', 'emotion'], ['rf-prec', 'precision'], ['rf-statut', 'status'], ['rf-amin', 'yearMin'], ['rf-amax', 'yearMax']];
  const update = () => {
    for (const [id, key] of FIELDS) {
      const el = document.getElementById(id);
      state.filters[key] = el.value;
      if (id !== 'rf-q') el.classList.toggle('actif', !!el.value);
    }
    const results = state.journal.events.filter(ev => passesFilters(ev, state.filters)).sort(byChrono);
    const filterDesc = describeFilters(state.filters);
    document.getElementById('rf-count').textContent = `${results.length} événement(s)${filterDesc ? ' — ' + filterDesc : ''} · ordre chronologique`;
    const words = state.filters.q.split(/\s+/).filter(Boolean);
    document.getElementById('rf-resultats').innerHTML = results.map(ev => eventCard(ev, words)).join('')
      || `<p class="muted">Aucun résultat.${filterDesc ? ' Essayez de retirer un filtre.' : ''}</p>`;
  };
  for (const [id] of FIELDS) document.getElementById(id).addEventListener('input', update);
  document.getElementById('rf-reset').addEventListener('click', () => { state.filters = { ...EMPTY_FILTERS }; renderSearch(); });
  document.getElementById('rf-export').addEventListener('click', () => { location.hash = '#/export'; });
  state.refreshView = update;
  update();
  document.getElementById('rf-q').focus();
}

// =====================================================================
// VIEW 4 — PERSONS
// =====================================================================
function renderPersons() {
  const ps = sortedPersons();
  app.innerHTML = `
  <div class="entete-vue"><h2>Personnes</h2><span class="muted">${ps.length} personne(s)</span></div>
  <form class="panneau" id="np-form" autocomplete="off">
    <div class="ligne" style="align-items:flex-end">
      <div><label for="np-nom">Nom</label><input type="text" id="np-nom" placeholder="Nom de la nouvelle personne"></div>
      <div><label for="np-alias">Alias (facultatif)</label><input type="text" id="np-alias" placeholder="ex. : mon frère"></div>
      <div style="flex:0 0 auto;min-width:0"><button class="action" type="submit">+ Ajouter</button></div>
    </div>
  </form>
  <div class="grille-pers">${ps.map(p => {
    const n = state.journal.events.filter(e => (e.personnes || []).includes(p.id)).length;
    return `<a class="panneau carte-pers" href="#/personne/${encodeURIComponent(p.id)}" style="color:inherit;text-decoration:none">
      <div class="nom" data-initiale="${esc((p.nom.trim()[0] || '?').toUpperCase())}">${esc(p.nom)}</div>
      ${p.alias ? `<div class="muted">${esc(p.alias)}</div>` : ''}
      <div class="muted" style="margin-top:4px">${n} événement(s)</div>
      ${p.note ? `<p class="muted" style="margin:6px 0 0">${esc(p.note.slice(0, 120))}${p.note.length > 120 ? '…' : ''}</p>` : ''}
    </a>`;
  }).join('') || '<p class="muted">Aucune personne enregistrée.</p>'}</div>`;

  document.getElementById('np-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('np-nom').value.trim();
    if (!name) { document.getElementById('np-nom').focus(); return; }
    if (state.journal.persons.some(x => x.nom.toLowerCase() === name.toLowerCase())
      && !confirm(`Une personne nommée « ${name} » existe déjà. L’ajouter quand même ?`)) return;
    await api('POST', '/api/persons', { nom: name, alias: document.getElementById('np-alias').value.trim(), note: '' });
    await reload();
    renderPersons();
    toast(`${name} ajouté(e)`);
    document.getElementById('np-nom').focus();
  });
}

function renderPersonSheet(pid) {
  const p = state.journal.persons.find(x => x.id === pid);
  if (!p) { app.innerHTML = '<p class="muted">Personne introuvable. <a href="#/personnes">Retour à la liste</a></p>'; return; }
  const evs = () => state.journal.events.filter(e => (e.personnes || []).includes(pid)).sort(byChrono);
  app.innerHTML = `
  <p style="margin:0 0 8px"><a href="#/personnes" class="muted">← Toutes les personnes</a></p>
  <div class="entete-vue"><h2 id="fp-titre">${esc(p.nom)}</h2></div>
  <form class="panneau" id="fp-form" style="max-width:680px" autocomplete="off">
    <div class="ligne">
      <div><label for="fp-nom">Nom</label><input type="text" id="fp-nom" value="${esc(p.nom)}"></div>
      <div><label for="fp-alias">Alias</label><input type="text" id="fp-alias" value="${esc(p.alias || '')}"></div>
    </div>
    <label for="fp-note">Note</label><textarea id="fp-note">${esc(p.note || '')}</textarea>
    <div class="boutons">
      <button class="action" type="submit">Enregistrer la fiche</button>
      <span class="espace" style="flex:1"></span>
      <button class="action danger petit" type="button" id="fp-suppr">Supprimer la personne</button>
    </div>
  </form>
  <div class="entete-vue">
    <h3 id="fp-compte"></h3>
    <button class="action secondaire petit" id="fp-nouvel">+ Nouvel événement avec ${esc(p.nom)}</button>
  </div>
  <div id="fp-events"></div>`;

  const updateEvents = () => {
    const list = evs();
    document.getElementById('fp-compte').textContent = `${list.length} événement(s), ordre chronologique`;
    document.getElementById('fp-events').innerHTML = list.map(eventCard).join('') || '<p class="muted">Aucun événement pour l’instant.</p>';
  };
  state.refreshView = updateEvents;
  updateEvents();

  document.getElementById('fp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('fp-nom').value.trim();
    if (!name) { toast('Le nom ne peut pas être vide'); return; }
    await api('PUT', '/api/persons/' + pid, {
      nom: name, alias: document.getElementById('fp-alias').value.trim(), note: document.getElementById('fp-note').value,
    });
    await reload();
    document.getElementById('fp-titre').textContent = name;
    updateEvents();
    toast('Fiche enregistrée');
  });
  document.getElementById('fp-nouvel').addEventListener('click', () => openEditor(null, { personnes: [pid] }));
  document.getElementById('fp-suppr').addEventListener('click', async () => {
    if (!confirm(`Supprimer ${p.nom} ? Ses événements sont conservés.`)) return;
    await api('DELETE', '/api/persons/' + pid);
    await reload();
    location.hash = '#/personnes';
    toast(`${p.nom} supprimé(e)`, { label: 'Annuler', fn: async () => {
      await api('POST', '/api/persons', p);
      await reload();
      refresh();
      toast('Personne restaurée');
    } });
  });
}

// =====================================================================
// VIEW 5 — CROSS-REFERENCES
// =====================================================================
function renderCrossRefs() {
  const evs = state.journal.events;
  const persons = sortedPersons();
  const tags = [...allTags()].sort((a, b) => a.localeCompare(b, 'fr'));

  // tag x person matrix
  let matrix = '<table class="matrice"><tr><th>tag \\ personne</th>' +
    persons.map(p => `<th>${esc(p.nom)}</th>`).join('') + '</tr>';
  for (const t of tags) {
    matrix += `<tr><th>${esc(t)}</th>` + persons.map(p => {
      const n = evs.filter(e => (e.tags || []).includes(t) && (e.personnes || []).includes(p.id)).length;
      return n ? `<td class="cliquable" data-tag="${esc(t)}" data-pers="${p.id}" title="Voir ces ${n} événement(s)">${n}</td>` : '<td class="zero">·</td>';
    }).join('') + '</tr>';
  }
  matrix += '</table>';

  // person x emotion co-occurrence
  const personEmotionMap = new Map();
  for (const e of evs) for (const p of (e.personnes || [])) for (const em of (e.emotions || [])) {
    const k = p + '|' + em.nom;
    personEmotionMap.set(k, (personEmotionMap.get(k) || 0) + 1);
  }
  const topPersonEmotion = [...personEmotionMap.entries()].map(([k, n]) => { const [p, em] = k.split('|'); return { p, em, n }; })
    .filter(x => x.n >= 2).sort((a, b) => b.n - a.n).slice(0, 12);

  // tag x decade co-occurrence
  const tagDecadeMap = new Map();
  for (const e of evs) {
    const s = evSpan(e);
    if (!s.known) continue;
    const dec = decade(s.inf);
    for (const t of (e.tags || [])) {
      const k = t + '|' + dec;
      tagDecadeMap.set(k, (tagDecadeMap.get(k) || 0) + 1);
    }
  }
  const topTagDecade = [...tagDecadeMap.entries()].map(([k, n]) => { const [t, d] = k.split('|'); return { t, d, n }; })
    .filter(x => x.n >= 2).sort((a, b) => b.n - a.n).slice(0, 12);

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
  <div class="entete-vue"><h2>Recoupements</h2><span class="muted">Cliquez sur un chiffre ou une ligne pour voir les événements correspondants.</span></div>
  <div class="panneau"><h3 style="margin-top:0">Matrice tag × personne (nombre d’événements communs)</h3>
    ${tags.length && persons.length ? `<div class="defilement-x">${matrix}</div>` : '<p class="muted">Pas assez de données.</p>'}</div>
  <div class="ligne" style="align-items:flex-start">
    <div class="panneau" style="flex:1"><h3 style="margin-top:0">Co-occurrences fréquentes : personne + émotion</h3>
      ${topPersonEmotion.length ? '<table class="matrice"><tr><th>personne</th><th>émotion</th><th>nb</th></tr>' +
        topPersonEmotion.map(x => `<tr class="cliquable" data-pers="${x.p}" data-emo="${esc(x.em)}"><td>${esc(personName(x.p))}</td><td>${esc(x.em)}</td><td>${x.n}</td></tr>`).join('') + '</table>'
      : '<p class="muted">Aucune co-occurrence répétée (≥ 2).</p>'}</div>
    <div class="panneau" style="flex:1"><h3 style="margin-top:0">Thèmes récurrents par époque : tag × décennie</h3>
      ${topTagDecade.length ? '<table class="matrice"><tr><th>tag</th><th>décennie</th><th>nb</th></tr>' +
        topTagDecade.map(x => `<tr class="cliquable" data-tag="${esc(x.t)}" data-dec="${x.d}"><td>${esc(x.t)}</td><td>années ${esc(x.d)}</td><td>${x.n}</td></tr>`).join('') + '</table>'
      : '<p class="muted">Aucun thème répété sur plusieurs événements d’une même décennie.</p>'}</div>
  </div>
  <div class="panneau"><h3 style="margin-top:0">Grappes d’événements liés</h3>
    ${clusters.length ? clusters.map(c => `<p>${c.map(id => `<a class="lien-ev" data-ev="${id}" tabindex="0">${esc(eventTitle(id))}</a>`).join(' ↔ ')}</p>`).join('')
    : '<p class="muted">Aucun lien entre événements pour l’instant (section « Pour plus tard » d’un événement).</p>'}</div>`;

  app.querySelectorAll('.cliquable').forEach(el => el.addEventListener('click', () => {
    const d = el.dataset;
    showInSearch({
      tag: d.tag || '', person: d.pers || '', emotion: d.emo || '',
      yearMin: d.dec || '', yearMax: d.dec ? String(Number(d.dec) + 9) : '',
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
  <div class="entete-vue"><h2>Export</h2></div>
  <div class="panneau">
    <h3 style="margin-top:0">Préparer la séance</h3>
    <p style="margin:0">${results.length} événement(s) sélectionné(s) —
      ${filterDesc ? `filtres : <b>${esc(filterDesc)}</b>` : 'aucun filtre (tout le journal)'}.
      <a href="#/recherche">Modifier la sélection</a></p>
    <div class="boutons">
      <button class="action" id="ex-txt">Télécharger le texte de séance (.txt)</button>
      <button class="action secondaire" id="ex-copier">Copier le texte</button>
      <button class="action secondaire" id="ex-json-sel">JSON de la sélection (${results.length})</button>
    </div>
  </div>
  <div class="panneau"><h3 style="margin-top:0">Aperçu du texte de séance</h3><pre id="ex-preview" style="white-space:pre-wrap;font-size:12px;max-height:420px;overflow:auto;margin:0">${esc(sessionText(results))}</pre></div>
  <div class="panneau">
    <h3 style="margin-top:0">Sauvegarde complète</h3>
    <p class="muted">Le fichier <code>data/journal.json</code> est déjà sur votre disque, lisible et versionnable.
    Ce bouton en produit une copie téléchargeable identique.</p>
    <button class="action secondaire" id="ex-json">Télécharger le JSON complet</button>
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
    download(new Blob([sessionText(results)], { type: 'text/plain;charset=utf-8' }), 'seance-' + fmtISO(Date.now()) + '.txt');
  });
  document.getElementById('ex-copier').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(sessionText(results)); toast('Texte copié dans le presse-papiers'); }
    catch { toast('Copie impossible — sélectionnez le texte de l’aperçu'); }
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
  lines.push('JOURNAL DE VIE — sélection pour la séance du ' + fmtPretty(fmtISO(Date.now())));
  lines.push('(données personnelles, généré localement — ' + evs.length + ' événement(s))');
  lines.push('');
  const sorted = [...evs].sort(byChrono);
  for (const ev of sorted) {
    const s = evSpan(ev);
    const dateText = !s.known ? '[date inconnue]'
      : isPeriod(ev) ? `[${isOngoing(ev) ? 'en cours depuis' : 'période'} ${ev.debut.label || fmtPretty(ev.debut.borneInf)}${isOngoing(ev) ? '' : ' → ' + endText(ev)}]`
      : `[${ev.debut.precision}] ${ev.debut.label || fmtPretty(ev.debut.valeur || ev.debut.borneInf)}`;
    lines.push('• ' + ev.titre + '  ' + dateText);
    if (ev.lieu) lines.push('  lieu : ' + ev.lieu);
    if (ev.contexte) lines.push('  contexte : ' + ev.contexte);
    if ((ev.personnes || []).length) lines.push('  personnes : ' + ev.personnes.map(personName).join(', '));
    if ((ev.emotions || []).length) lines.push('  émotions : ' + ev.emotions.map(e => e.nom + ' (' + e.intensite + '/10)').join(', '));
    if ((ev.tags || []).length) lines.push('  tags : ' + ev.tags.join(', '));
    if (ev.description) lines.push('  ' + ev.description.replace(/\n/g, '\n  '));
    if (ev.tcc) {
      if (ev.tcc.pensee) lines.push(`  PENSÉE AUTOMATIQUE (${ev.tcc.croyance} %) : ${ev.tcc.pensee}`);
      if ((ev.tcc.pieges || []).length) lines.push('  pièges : ' + ev.tcc.pieges.map(k => TRAP_LABELS[k] || k).join(', '));
      if (ev.tcc.alternative) lines.push(`  PENSÉE ALTERNATIVE : ${ev.tcc.alternative} (croyance de départ ramenée à ${ev.tcc.croyanceApres} %, émotion ${ev.tcc.emotionApres}/10)`);
    }
    if (ev.hypothese) lines.push('  HYPOTHÈSE : ' + ev.hypothese);
    if ((ev.liens || []).length) lines.push('  liens : ' + ev.liens.map(l => eventTitle(l.cible) + (l.type ? ' (' + l.type + ')' : '')).join(' ; '));
    lines.push('');
  }
  return lines.join('\n');
}

// ---------- startup ----------
async function start() {
  // phone: passphrase requested before any reading (encrypted local copy)
  if (typeof offline !== 'undefined' && offline.active) await olUnlock();
  try {
    state.context = await api('GET', '/api/contexte');
    document.body.classList.toggle('distant', !state.context.local);
    await reload();
  } catch (err) {
    app.innerHTML = `<div class="panneau"><b>Impossible de lire le journal.</b><p class="muted">Le serveur local est-il lancé (<code>node server.js</code>) ? Détail : ${esc(err.message)}</p></div>`;
    return;
  }
  route();
}

// =====================================================================
// MOOD OF THE DAY & WRITING IDEAS (displayed on the entry page)
// =====================================================================
function today() { return fmtISO(Date.now()); }
function moodColor(n) { // 1 = soft red … 10 = green
  const h = Math.round(((n - 1) / 9) * 130);
  return `hsl(${h} 60% 52%)`;
}

// mini bar chart of the last N days
function moodChart(days = 30, since = null) {
  const byDate = new Map(state.journal.humeurs.map(h => [h.date, h]));
  const end = Date.now();
  const start = since ? parseISO(since) : end - (days - 1) * 86400000;
  const n = Math.max(14, Math.round((end - Math.min(start, end)) / 86400000) + 1); // at least 2 weeks displayed
  const displayStart = end - (n - 1) * 86400000;
  const W = 300, H = 70, bw = W / n;
  let bars = '', count = 0, total = 0;
  for (let i = 0; i < n; i++) {
    const d = fmtISO(displayStart + i * 86400000);
    const h = byDate.get(d);
    if (!h) { bars += `<rect x="${i * bw + bw * .15}" y="${H - 2}" width="${bw * .7}" height="2" rx="1" class="h-vide"/>`; continue; }
    if (displayStart + i * 86400000 >= start - 43200000) { count++; total += h.note; }
    const hh = (h.note / 10) * (H - 4);
    bars += `<rect x="${i * bw + bw * .15}" y="${H - hh}" width="${bw * .7}" height="${hh}" rx="${Math.min(3, bw * .3)}" fill="${moodColor(h.note)}"><title>${fmtPretty(d)} : ${h.note}/10${h.mot ? ' — ' + esc(h.mot) : ''}</title></rect>`;
  }
  return { svg: `<svg class="graphe-humeur" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Humeur des derniers jours">${bars}</svg>`, average: count ? (total / count) : null, count };
}

function renderMood() {
  const el = document.getElementById('carte-humeur');
  if (!el) return;
  const h = state.journal.humeurs.find(x => x.date === today());
  const chart = moodChart(30);
  el.innerHTML = `
    <h3 class="titre-carte">Comment ça va aujourd’hui ?</h3>
    <div class="echelle-humeur" role="radiogroup" aria-label="Humeur de 1 à 10">
      ${Array.from({ length: 10 }, (_, i) => i + 1).map(n => `<button type="button" role="radio" aria-checked="${h?.note === n}" class="${h?.note === n ? 'choisi' : ''}" style="--c:${moodColor(n)}" data-n="${n}">${n}</button>`).join('')}
    </div>
    <div class="legende-echelle"><span>très mal</span><span>très bien</span></div>
    <input type="text" id="humeur-mot" placeholder="Un mot sur la journée ? (facultatif)" value="${esc(h?.mot || '')}" ${h ? '' : 'hidden'}>
    <div class="entete-vue" style="margin-top:14px"><span class="muted">30 derniers jours</span>
      <span class="muted">${chart.average ? 'moyenne ' + chart.average.toFixed(1) + '/10' : ''}</span></div>
    ${chart.svg}`;
  const save = async (note, mot) => {
    const current = state.journal.humeurs.find(x => x.date === today());
    await api('POST', '/api/humeurs', { date: today(), note: note ?? current?.note, mot: mot ?? current?.mot ?? '' });
    await reload();
  };
  el.querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', async () => {
    await save(Number(b.dataset.n));
    renderMood();
    document.getElementById('humeur-mot')?.focus();
  }));
  const mot = el.querySelector('#humeur-mot');
  mot.addEventListener('change', () => save(null, mot.value.trim()));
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
    <h3 class="titre-carte">Besoin d’une idée ?</h3>
    <p class="question-idee">${esc(qs[ideaIndex])}</p>
    <div class="boutons" style="margin-top:10px">
      <button class="action petit" id="idee-ecrire">Écrire là-dessus</button>
      <button class="action secondaire petit" id="idee-autre">Une autre</button>
    </div>`;
  el.querySelector('#idee-autre').addEventListener('click', () => {
    let n = ideaIndex;
    if (qs.length > 1) while (n === ideaIndex) n = Math.floor(Math.random() * qs.length);
    ideaIndex = n; renderIdea();
  });
  el.querySelector('#idee-ecrire').addEventListener('click', () =>
    openEditor(null, { description: qs[ideaIndex] + '\n\n' }));
}
