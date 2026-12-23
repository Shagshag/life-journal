/* mes-evenements — SPA vanilla, toutes les données passent par l'API locale
   qui écrit dans data/journal.json. Aucun appel réseau externe. */
'use strict';

// ---------- état global ----------
const FILTRES_VIDES = { q: '', personne: '', tag: '', emotion: '', precision: '', statut: '', anneeMin: '', anneeMax: '' };
const state = {
  journal: { persons: [], events: [], seances: [], chapitres: [], humeurs: [], reglages: {} },
  contexte: { local: true },      // local = ouvert depuis le PC (sinon : téléphone appairé)
  vue: 'saisie',
  filtres: { ...FILTRES_VIDES },
  frise: {
    t0: null, t1: null,          // fenêtre visible (ms)
    fPersonne: '', fTag: '', fEmotion: '', fPrecision: '', fStatut: '', fAnneeMin: '', fAnneeMax: '',
    disposition: 'compacte',      // compacte | personne | tag
    courbe: false, courbeEmotion: '', courbeHumeur: true,
    selection: null,              // événement ouvert dans le panneau
  },
  majVue: null,                   // rafraîchissement léger de la vue courante (sinon : route())
};

const app = document.getElementById('app');
const saveState = document.getElementById('save-state');

const PRECISIONS = ['exacte', 'approximative', 'fourchette', 'inconnue'];
const PRECISION_LIBELLE = { exacte: 'date exacte', approximative: 'approximative', fourchette: 'fourchette', inconnue: 'date inconnue' };
// fin.precision = 'en-cours' : l'événement dure toujours (relation, emploi…), sa fin est « aujourd'hui »
const EN_COURS = 'en-cours';
const STATUTS = [['en-cours', 'en cours'], ['termine', 'terminé / ponctuel']];
const STATUT_LIBELLE = Object.fromEntries(STATUTS);

// ---------- API ----------
async function api(method, path, body) {
  // téléphone : copie locale + file d'attente quand le PC ne répond pas (horsligne.js)
  if (typeof HL !== 'undefined' && HL.actif) return apiHL(method, path, body);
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
  majDatalists();
}
function rafraichir() {
  if (state.majVue) state.majVue(); else route();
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

// ---------- suggestions (autocomplétion) ----------
function frequences(liste) {
  const m = new Map();
  for (const x of liste) { const k = x.trim(); if (k) m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).map(x => x[0]);
}
function tousTags() { return frequences(state.journal.events.flatMap(e => e.tags || [])); }
function toutesEmotions() { return frequences(state.journal.events.flatMap(e => (e.emotions || []).map(x => x.nom))); }
function personnesTriees() { return [...state.journal.persons].sort((a, b) => a.nom.localeCompare(b.nom, 'fr')); }
function majDatalists() {
  const opt = (v) => `<option value="${esc(v)}"></option>`;
  document.getElementById('dl-tags').innerHTML = tousTags().map(opt).join('');
  document.getElementById('dl-emotions').innerHTML = toutesEmotions().map(opt).join('');
  document.getElementById('dl-personnes').innerHTML = personnesTriees().map(p => opt(p.nom)).join('');
}

// ---------- utilitaires dates ----------
function parseISO(s) { // "YYYY-MM-DD" -> ms (minuit local)
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1).getTime();
}
function fmtISO(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function fmtJoli(s) { // "2019-06-15" -> "15 juin 2019"
  if (!s) return '';
  const mois = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
  const [y, m, d] = s.split('-').map(Number);
  return d + ' ' + mois[m - 1] + ' ' + y;
}
function decade(ms) { return Math.floor(new Date(ms).getFullYear() / 10) * 10; }

function evSpan(ev) { // {inf, sup, connu}
  const d = ev.debut;
  if (!d || d.precision === 'inconnue' || !d.borneInf) return { inf: null, sup: null, connu: false };
  const inf = parseISO(d.borneInf);
  const fin = ev.fin;
  let sup = parseISO(d.borneSup) ?? inf;
  if (fin && fin.borneSup) sup = Math.max(sup, parseISO(fin.borneSup));
  if (estEnCours(ev)) sup = Math.max(sup, parseISO(fmtISO(Date.now())));
  return { inf, sup, connu: true };
}
function estEnCours(ev) { return ev.fin?.precision === EN_COURS; }
function finTexte(ev) { // libellé de fin d'une période
  if (estEnCours(ev)) return 'aujourd’hui (en cours)';
  return ev.fin.label || fmtJoli(ev.fin.borneSup || ev.fin.borneInf);
}
function estPeriode(ev) {
  const s = evSpan(ev);
  if (s.connu && estEnCours(ev)) return true;
  return s.connu && ev.fin && ev.fin.borneInf && (parseISO(ev.fin.borneSup || ev.fin.borneInf) - parseISO(ev.debut.borneInf)) > 3 * 86400000;
}
function persNom(id) {
  const p = state.journal.persons.find((x) => x.id === id);
  return p ? p.nom : id;
}
function evTitre(id) {
  const e = state.journal.events.find((x) => x.id === id);
  return e ? e.titre : id;
}
function trouverEv(id) { return state.journal.events.find(e => e.id === id); }
const parChrono = (a, b) => (evSpan(a).inf ?? Infinity) - (evSpan(b).inf ?? Infinity);

// ---------- échappement ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function listeVirgules(s) { return s.split(',').map(x => x.trim()).filter(Boolean); }
function sansDoublons(liste) {
  const vus = new Set();
  return liste.filter(x => { const k = x.toLowerCase(); if (vus.has(k)) return false; vus.add(k); return true; });
}

// ---------- filtrage partagé ----------
function evPasseFiltres(ev, f) {
  if (f.personne && !(ev.personnes || []).includes(f.personne)) return false;
  if (f.tag && !(ev.tags || []).map(t => t.toLowerCase()).includes(f.tag.toLowerCase())) return false;
  if (f.emotion && !(ev.emotions || []).some(e => e.nom.toLowerCase() === f.emotion.toLowerCase())) return false;
  if (f.precision && (ev.debut?.precision || 'inconnue') !== f.precision) return false;
  if (f.statut && (f.statut === EN_COURS) !== estEnCours(ev)) return false;
  const s = evSpan(ev);
  if (f.anneeMin) {
    if (!s.connu) return false;
    if (new Date(s.sup).getFullYear() < Number(f.anneeMin)) return false;
  }
  if (f.anneeMax) {
    if (!s.connu) return false;
    if (new Date(s.inf).getFullYear() > Number(f.anneeMax)) return false;
  }
  if (f.q) {
    const hay = [ev.titre, ev.description, ev.lieu, ev.contexte, ev.hypothese, ev.tcc?.pensee, ev.tcc?.alternative,
      ...(ev.tags || []), ...(ev.emotions || []).map(e => e.nom),
      ...(ev.personnes || []).map(persNom)]
      .join(' ').toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w))) return false;
  }
  return true;
}
function descriptionFiltres(f) {
  return [f.q && `texte « ${f.q} »`, f.personne && persNom(f.personne), f.tag && `#${f.tag}`, f.emotion,
    f.precision && PRECISION_LIBELLE[f.precision], f.statut && STATUT_LIBELLE[f.statut], f.anneeMin && `à partir de ${f.anneeMin}`, f.anneeMax && `jusqu’à ${f.anneeMax}`]
    .filter(Boolean).join(', ');
}
function voirDansRecherche(filtres) {
  state.filtres = { ...FILTRES_VIDES, ...filtres };
  location.hash = '#/recherche';
}

// ---------- routing ----------
const RENDUS = {};   // vue -> fonction de rendu (complété par frise.js, seances.js, reglages.js)
function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
  state.majVue = null;
  if (parts[0] === 'personne' && parts[1]) {
    state.vue = 'personnes';
    marquerOnglet();
    fichePersonne(decodeURIComponent(parts[1]));
    return;
  }
  state.vue = RENDUS[parts[0]] ? parts[0] : 'saisie';
  marquerOnglet();
  RENDUS[state.vue]();
}
Object.assign(RENDUS, {
  saisie: () => renderSaisie(), recherche: () => renderRecherche(), personnes: () => renderPersonnes(),
  recoupements: () => renderRecoupements(), export: () => renderExport(),
});
function marquerOnglet() {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.vue === state.vue));
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); route(); });
document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => {
  if (location.hash === '#/' + b.dataset.vue) route(); else location.hash = '#/' + b.dataset.vue;
}));
document.getElementById('btn-nouveau').addEventListener('click', () => ouvrirEditeur(null));

// cartes d'événement : un clic n'importe où sur la carte ouvre l'éditeur
app.addEventListener('click', (e) => {
  const c = e.target.closest('.carte-ev');
  if (!c || e.target.closest('a, button, input, select')) return;
  const ev = trouverEv(c.dataset.ev);
  if (ev) ouvrirEditeur(ev);
});
app.addEventListener('keydown', (e) => {
  const c = e.target.closest?.('.carte-ev');
  if (c && e.target === c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); c.click(); }
});

// raccourcis clavier globaux
document.addEventListener('keydown', (e) => {
  const dansChamp = e.target.closest?.('input, textarea, select, [contenteditable]');
  if (e.key === 'Escape' && !tiroirEl.hidden) { e.preventDefault(); fermerEditeur(); return; }
  if ((e.key === 'Enter') && (e.ctrlKey || e.metaKey) && !tiroirEl.hidden) {
    e.preventDefault();
    tiroirCorps.querySelector('form')?.requestSubmit();
    return;
  }
  if (!dansChamp && tiroirEl.hidden && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'n' || e.key === 'N')) {
    e.preventDefault();
    ouvrirEditeur(null);
  }
});
window.addEventListener('beforeunload', (e) => {
  if (!tiroirEl.hidden && tiroir.sale) { e.preventDefault(); e.returnValue = ''; }
});

// =====================================================================
// PANNEAU D'ÉDITION (partagé par toutes les vues)
// =====================================================================
const tiroirEl = document.getElementById('tiroir');
const tiroirCorps = document.getElementById('tiroir-corps');
const voile = document.getElementById('voile');
const tiroir = { sale: false, retourFocus: null };

voile.addEventListener('click', () => fermerEditeur());
document.getElementById('tiroir-fermer').addEventListener('click', () => fermerEditeur());

/* ev : événement existant (édition) ou null (création).
   prerempli : valeurs initiales pour une création (ex. depuis la saisie rapide). */
function ouvrirEditeur(ev, prerempli) {
  if (!tiroirEl.hidden && !fermerEditeur()) return;
  tiroir.retourFocus = document.activeElement;
  document.getElementById('tiroir-titre').textContent = ev ? 'Modifier l’événement' : 'Nouvel événement';
  tiroirCorps.innerHTML = formEvenementHtml(ev, ev || prerempli || {});
  tiroirEl.hidden = false; voile.hidden = false;
  document.body.classList.add('tiroir-ouvert');
  initFormEvenement(tiroirCorps, ev, prerempli || {});
  tiroir.sale = false;
  state.frise.selection = ev ? ev.id : null;
  state.frise.redessiner?.();
  const t = tiroirCorps.querySelector('[name="titre"]');
  t.focus();
  if (ev) t.setSelectionRange(t.value.length, t.value.length);
}

function fermerEditeur(force) {
  if (tiroirEl.hidden) return true;
  if (!force && tiroir.sale && !confirm('Fermer sans enregistrer vos modifications ?')) return false;
  tiroirEl.hidden = true; voile.hidden = true;
  document.body.classList.remove('tiroir-ouvert');
  tiroirCorps.innerHTML = '';
  tiroir.sale = false;
  if (!force) state.apresCreation = null;   // annulé : on ne vide pas la saisie rapide
  state.frise.selection = null;
  state.frise.redessiner?.();
  if (tiroir.retourFocus && document.contains(tiroir.retourFocus)) tiroir.retourFocus.focus();
  return true;
}

function formEvenementHtml(ev, src) {
  const sel = new Set(src.personnes || []);
  const plusTard = !!(src.hypothese || (src.liens || []).length || (src.piecesJointes || []).length);
  const tcc = src.tcc || {};
  const estPensee = src.type === 'pensee';
  return `
  <form class="formulaire-ev" novalidate>
    <div class="defile">
      <label for="fe-titre">${estPensee ? 'Situation en quelques mots *' : 'Titre *'}</label>
      <input type="text" id="fe-titre" name="titre" required value="${esc(src.titre || '')}" placeholder="${estPensee ? 'ex. : mon chef ne m’a pas répondu' : 'En quelques mots : que s’est-il passé ?'}">
      <label class="interrupteur"><input type="checkbox" name="aAborder" ${src.aAborder ? 'checked' : ''}><span></span> À aborder lors de la prochaine séance</label>

      <div class="ligne" style="margin-top:12px">
        <div>${champDate('debut', src.debut, 'Quand ?', false)}</div>
        <div>${champDate('fin', src.fin, 'Jusqu’à quand ?', true)}</div>
      </div>

      <div class="label-ligne">
        <label for="fe-desc">${estPensee ? 'Que s’est-il passé ? (faits)' : 'Description'}</label>
        ${(state.journal.reglages.ia?.mode || 'off') !== 'off' ? '<button type="button" class="action secondaire petit bouton-ia" id="btn-ia" title="Propose date, personnes, émotions, tags, lieu à partir du texte">✨ Compléter avec l’IA</button>' : ''}
      </div>
      <textarea id="fe-desc" name="description" placeholder="Ce dont vous vous souvenez : faits, détails, ce que vous avez ressenti…">${esc(src.description || '')}</textarea>
      <p class="aide" id="ia-msg" hidden></p>

      <details class="tcc" ${estPensee ? 'open' : ''}>
        <summary>Journal de pensées (TCC) <span class="muted">— analyser une pensée automatique</span></summary>
        <label for="tcc-pensee">Pensée automatique : qu’est-ce qui vous est passé par la tête ?</label>
        <textarea id="tcc-pensee" name="tcc-pensee" style="min-height:60px" placeholder="ex. : « il pense que je suis nul »">${esc(tcc.pensee || '')}</textarea>
        <label>J’y crois à <b class="val-croyance">${tcc.croyance ?? 70}</b> %</label>
        <input type="range" name="tcc-croyance" min="0" max="100" step="5" value="${tcc.croyance ?? 70}">
        <label>Pièges de pensée repérés</label>
        <div class="chips" id="tcc-pieges">${PIEGES.map(([k, l, d]) => `<label class="choix-pers" title="${esc(d)}"><input type="checkbox" value="${k}" ${(tcc.pieges || []).includes(k) ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div>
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
          ${personnesTriees().map(x => choixPersonneHtml(x.id, x.nom, sel.has(x.id))).join('')}
          ${(src.nouvellesPersonnes || []).map(nom => choixPersonneHtml('new:' + nom, nom + ' (nouveau)', true)).join('')}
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

      <details ${plusTard ? 'open' : ''}>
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

function choixPersonneHtml(valeur, nom, coche) {
  return `<label class="choix-pers"><input type="checkbox" name="personne" value="${esc(valeur)}" ${coche ? 'checked' : ''}><span>${esc(nom)}</span></label>`;
}

function champDate(prefix, val, titre, estFin) {
  const v = val || { precision: 'inconnue', valeur: '', label: '', borneInf: null, borneSup: null };
  const libelles = {
    exacte: 'Date exacte',
    approximative: 'Approximative (été 2019, vers 2015…)',
    fourchette: 'Entre deux dates',
    inconnue: estFin ? 'Pas de fin (événement ponctuel)' : 'Je ne sais pas',
  };
  if (estFin) libelles[EN_COURS] = 'Toujours en cours';
  const choix = estFin ? [...PRECISIONS, EN_COURS] : PRECISIONS;
  return `
  <div class="champ-date">
    <div class="titre-champ">${titre}</div>
    <select name="${prefix}-precision" aria-label="${esc(titre)}">
      ${choix.map(p => `<option value="${p}" ${v.precision === p ? 'selected' : ''}>${libelles[p]}</option>`).join('')}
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
    <div class="cd-inconnue aide">${estFin ? 'Laissez ainsi pour un événement ponctuel.' : 'L’événement sera rangé dans la bande « date inconnue » de la frise. Vous pourrez préciser plus tard.'}</div>
    ${estFin ? '<div class="cd-en-cours aide">La période s’étend jusqu’à aujourd’hui et continue d’avancer sur la frise. Quand elle se termine, choisissez sa date de fin.</div>' : ''}
  </div>`;
}

const PIEGES = [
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
const PIEGE_LIBELLE = Object.fromEntries(PIEGES.map(([k, l]) => [k, l]));

const PRESETS = {
  ete: a => ({ label: `été ${a}`, inf: `${a}-06-01`, sup: `${a}-09-30` }),
  hiver: a => ({ label: `hiver ${a}`, inf: `${a}-12-01`, sup: `${Number(a) + 1}-02-28` }),
  printemps: a => ({ label: `printemps ${a}`, inf: `${a}-03-01`, sup: `${a}-05-31` }),
  automne: a => ({ label: `automne ${a}`, inf: `${a}-09-01`, sup: `${a}-11-30` }),
  vers: a => ({ label: `vers ${a}`, inf: `${a}-01-01`, sup: `${a}-12-31` }),
  avant: a => ({ label: `avant ${a}`, inf: '1900-01-01', sup: `${a}-12-31` }),
  enfance: () => ({ label: 'enfance', inf: '1975-01-01', sup: '2005-12-31' }),
};

function majChampDate(box) {
  const p = box.querySelector('select').value;
  box.querySelector('.cd-exacte').hidden = p !== 'exacte';
  box.querySelector('.cd-plage').hidden = !(p === 'approximative' || p === 'fourchette');
  box.querySelector('.cd-presets').hidden = p !== 'approximative';
  box.querySelector('.cd-inconnue').hidden = p !== 'inconnue';
  const enCours = box.querySelector('.cd-en-cours');
  if (enCours) enCours.hidden = p !== EN_COURS;
}

function initFormEvenement(host, ev, prerempli) {
  const form = host.querySelector('.formulaire-ev');
  const marquerSale = () => { tiroir.sale = true; };
  form.addEventListener('input', marquerSale);
  form.addEventListener('change', marquerSale);

  // TCC : valeurs des curseurs affichées en direct
  for (const [nom, cls] of [['tcc-croyance', 'val-croyance'], ['tcc-croyanceApres', 'val-croyance-apres'], ['tcc-emotionApres', 'val-emo-apres']]) {
    const r = form.querySelector(`[name="${nom}"]`);
    r.addEventListener('input', () => { form.querySelector('.' + cls).textContent = r.value; });
  }

  // dates : affichage selon la précision choisie
  host.querySelectorAll('.champ-date').forEach(box => {
    majChampDate(box);
    box.querySelector('select').addEventListener('change', () => {
      majChampDate(box);
      const p = box.querySelector('select').value;
      if (p === 'exacte') box.querySelector('.cd-exacte input').focus();
      if (p === 'approximative') box.querySelector('.preset-annee').focus();
      if (p === 'fourchette') box.querySelector('input[name$="-borneInf"]').focus();
    });
  });
  host.querySelectorAll('[data-preset]').forEach(btn => btn.addEventListener('click', () => {
    const fs = btn.closest('.cd-plage');
    const anneeInput = fs.querySelector('.preset-annee');
    if (!anneeInput.value && btn.dataset.preset !== 'enfance') {
      anneeInput.focus();
      host.querySelector('#form-msg').textContent = 'Indiquez d’abord l’année dans la petite case « année ».';
      return;
    }
    host.querySelector('#form-msg').textContent = '';
    const pr = PRESETS[btn.dataset.preset](anneeInput.value);
    fs.querySelector('input[name$="-label"]').value = pr.label;
    fs.querySelector('input[name$="-borneInf"]').value = pr.inf;
    fs.querySelector('input[name$="-borneSup"]').value = pr.sup;
    marquerSale();
  }));

  // émotions
  const emoRows = host.querySelector('#emotions-rows');
  function addEmo(nom, int) {
    const div = document.createElement('div');
    div.className = 'ligne-emo';
    div.innerHTML = `<input type="text" class="emo-nom" list="dl-emotions" placeholder="ex. : colère, soulagement…" value="${esc(nom || '')}" aria-label="émotion">
      <input type="range" class="emo-int" min="1" max="10" value="${int || 5}" aria-label="intensité">
      <output>${int || 5}</output>
      <button type="button" class="bouton-icone emo-del" aria-label="Retirer cette émotion" title="Retirer">✕</button>`;
    const range = div.querySelector('.emo-int');
    range.addEventListener('input', () => { div.querySelector('output').textContent = range.value; });
    div.querySelector('.emo-del').addEventListener('click', () => { div.remove(); marquerSale(); });
    emoRows.appendChild(div);
    return div;
  }
  const emos = ev?.emotions || prerempli.emotions || [];
  emos.forEach(e => addEmo(e.nom, e.intensite));
  if (!emos.length) addEmo();
  host.querySelector('#btn-add-emo').addEventListener('click', () => addEmo().querySelector('.emo-nom').focus());

  // tags
  const tagsHost = host.querySelector('#tags-chips');
  const tagInput = host.querySelector('#tag-input');
  let tags = [...((ev || prerempli).tags || [])];
  function renderTags() {
    tagsHost.innerHTML = tags.map((t, i) =>
      `<span class="chip tag-famille">${esc(t)} <button type="button" data-i="${i}" aria-label="Retirer le tag ${esc(t)}">✕</button></span>`).join('');
    tagsHost.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { tags.splice(Number(b.dataset.i), 1); renderTags(); marquerSale(); }));
  }
  function ajouterTagsSaisis() {
    const nouveaux = listeVirgules(tagInput.value);
    if (!nouveaux.length) return;
    tags = sansDoublons([...tags, ...nouveaux]);
    tagInput.value = '';
    renderTags();
  }
  tagInput.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ',') && tagInput.value.trim()) { e.preventDefault(); ajouterTagsSaisis(); }
    if (e.key === 'Backspace' && !tagInput.value && tags.length) { tags.pop(); renderTags(); }
  });
  tagInput.addEventListener('change', () => { if (tousTags().includes(tagInput.value.trim())) ajouterTagsSaisis(); });
  tagInput.addEventListener('blur', ajouterTagsSaisis);
  renderTags();

  // personnes : ajout direct (créées à l'enregistrement seulement)
  const persInput = host.querySelector('#new-pers');
  function ajouterPersonneSaisie() {
    const nom = persInput.value.trim();
    if (!nom) return;
    const checks = host.querySelector('#pers-checks');
    const existante = state.journal.persons.find(x => x.nom.toLowerCase() === nom.toLowerCase());
    const valeur = existante ? existante.id : 'new:' + nom;
    const deja = [...checks.querySelectorAll('input')].find(c => c.value === valeur);
    if (deja) deja.checked = true;
    else checks.insertAdjacentHTML('beforeend', choixPersonneHtml(valeur, existante ? existante.nom : nom + ' (nouveau)', true));
    persInput.value = '';
    marquerSale();
  }
  persInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ajouterPersonneSaisie(); } });
  persInput.addEventListener('change', () => {
    if (state.journal.persons.some(x => x.nom.toLowerCase() === persInput.value.trim().toLowerCase())) ajouterPersonneSaisie();
  });

  // liens
  const liensHost = host.querySelector('#liens-rows');
  let liens = (ev?.liens || []).map(l => ({ ...l }));
  const cibles = state.journal.events.filter(e => !ev || e.id !== ev.id).sort((a, b) => a.titre.localeCompare(b.titre, 'fr'));
  function renderLiens() {
    liensHost.innerHTML = liens.map((l, i) => `
      <div class="ligne-emo">
        <select class="lien-cible" style="flex:1" aria-label="événement lié">
          ${cibles.map(e => `<option value="${e.id}" ${l.cible === e.id ? 'selected' : ''}>${esc(e.titre)}</option>`).join('')}
        </select>
        <input type="text" class="lien-type" style="flex:1" placeholder="nature du lien (cause, schéma…)" value="${esc(l.type || '')}" aria-label="nature du lien">
        <button type="button" class="bouton-icone lien-del" data-i="${i}" aria-label="Retirer ce lien">✕</button>
      </div>`).join('');
    liensHost.querySelectorAll('.lien-del').forEach(b => b.addEventListener('click', () => { liens.splice(Number(b.dataset.i), 1); renderLiens(); marquerSale(); }));
    liensHost.querySelectorAll('.lien-cible').forEach((s, i) => s.addEventListener('change', () => liens[i].cible = s.value));
    liensHost.querySelectorAll('.lien-type').forEach((s, i) => s.addEventListener('input', () => liens[i].type = s.value));
  }
  renderLiens();
  host.querySelector('#btn-add-lien').addEventListener('click', () => {
    if (!cibles.length) { host.querySelector('#form-msg').textContent = 'Aucun autre événement à lier pour l’instant.'; return; }
    liens.push({ cible: cibles[0].id, type: '' });
    renderLiens();
    liensHost.querySelector('.ligne-emo:last-child select').focus();
  });

  // pièces jointes
  const pjList = host.querySelector('#pj-list');
  let pjs = (ev?.piecesJointes || []).map(x => ({ ...x }));
  function renderPj() {
    pjList.innerHTML = pjs.map((x, i) =>
      `<span class="chip"><a href="/api/attachments/${encodeURIComponent(x.id)}" target="_blank">${esc(x.nom)}</a>
       <button type="button" data-i="${i}" aria-label="Retirer">✕</button></span>`).join('');
    pjList.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { pjs.splice(Number(b.dataset.i), 1); renderPj(); marquerSale(); }));
  }
  host.querySelector('#pj-input').addEventListener('change', async (e) => {
    try {
      for (const f of e.target.files) pjs.push(await apiUpload(f));
    } catch (err) { host.querySelector('#form-msg').textContent = 'Erreur : ' + err.message; }
    renderPj();
    e.target.value = '';
  });
  renderPj();

  // IA : propose les champs à partir du texte, sans jamais écraser ce qui est déjà rempli
  const btnIA = host.querySelector('#btn-ia');
  if (btnIA) btnIA.addEventListener('click', async () => {
    const iaMsg = host.querySelector('#ia-msg');
    const texte = [form.querySelector('[name="titre"]').value, form.querySelector('[name="description"]').value,
      form.querySelector('[name="tcc-pensee"]').value].map(x => x.trim()).filter(Boolean).join('\n\n');
    btnIA.disabled = true;
    const libelle = btnIA.textContent;
    btnIA.textContent = '✨ Analyse en cours…';
    iaMsg.hidden = false; iaMsg.className = 'aide';
    iaMsg.textContent = state.journal.reglages.ia.mode === 'cloud'
      ? 'Le texte est envoyé à l’API Claude (Anthropic)…' : 'Analyse locale avec Ollama, cela peut prendre une minute…';
    try {
      const { resultat: r, source, modele } = await api('POST', '/api/ia/completer', { texte });
      const ajouts = [];
      // date : seulement si encore « je ne sais pas »
      const selDebut = form.querySelector('[name="debut-precision"]');
      if (selDebut.value === 'inconnue' && r.date && r.date.precision !== 'inconnue' && /^\d{4}-\d{2}-\d{2}$/.test(r.date.debut)) {
        const fin = /^\d{4}-\d{2}-\d{2}$/.test(r.date.fin) ? r.date.fin : r.date.debut;
        selDebut.value = r.date.precision;
        if (r.date.precision === 'exacte') form.querySelector('[name="debut-valeur"]').value = r.date.debut;
        else {
          form.querySelector('[name="debut-label"]').value = r.date.libelle || '';
          form.querySelector('[name="debut-borneInf"]').value = r.date.debut;
          form.querySelector('[name="debut-borneSup"]').value = fin;
        }
        majChampDate(selDebut.closest('.champ-date'));
        ajouts.push('date (' + (r.date.libelle || fmtJoli(r.date.debut)) + ')');
      }
      for (const nom of r.personnes || []) {
        const avant = host.querySelectorAll('#pers-checks input:checked').length;
        persInput.value = nom; ajouterPersonneSaisie();
        if (host.querySelectorAll('#pers-checks input:checked').length > avant) ajouts.push(nom);
      }
      const emosPresentes = new Set([...emoRows.querySelectorAll('.emo-nom')].map(i => i.value.trim().toLowerCase()).filter(Boolean));
      const vides = [...emoRows.querySelectorAll('.ligne-emo')].filter(r2 => !r2.querySelector('.emo-nom').value.trim());
      for (const e of r.emotions || []) {
        if (!e.nom || emosPresentes.has(e.nom.toLowerCase())) continue;
        const int = Math.max(1, Math.min(10, Math.round(e.intensite) || 5));
        const ligne = vides.shift() || addEmo();
        ligne.querySelector('.emo-nom').value = e.nom;
        ligne.querySelector('.emo-int').value = int;
        ligne.querySelector('output').textContent = int;
        ajouts.push(e.nom);
      }
      const nbTags = tags.length;
      tags = sansDoublons([...tags, ...(r.tags || []).map(t => t.trim()).filter(Boolean)]);
      if (tags.length > nbTags) { renderTags(); ajouts.push(...tags.slice(nbTags).map(t => '#' + t)); }
      for (const [champ, val] of [['lieu', r.lieu], ['contexte', r.contexte]]) {
        const inp = form.querySelector(`[name="${champ}"]`);
        if (val && !inp.value.trim()) { inp.value = val; ajouts.push(champ + ' : ' + val); }
      }
      if (ajouts.length) marquerSale();
      iaMsg.textContent = ajouts.length
        ? `Ajouté par l’IA (${source === 'cloud' ? 'Claude' : 'locale'}, ${modele}) : ${ajouts.join(', ')}. Vérifiez avant d’enregistrer.`
        : 'L’IA n’a rien trouvé à ajouter.';
    } catch (err) {
      iaMsg.className = 'msg-erreur';
      iaMsg.textContent = 'IA : ' + err.message;
    } finally { btnIA.disabled = false; btnIA.textContent = libelle; }
  });

  // soumission
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = host.querySelector('#form-msg');
    msg.textContent = '';
    ajouterTagsSaisis();
    ajouterPersonneSaisie();
    const titre = form.querySelector('[name="titre"]').value.trim();
    if (!titre) {
      msg.textContent = 'Le titre est obligatoire.';
      form.querySelector('[name="titre"]').focus();
      return;
    }
    function readDate(prefix) {
      const precision = form.querySelector(`[name="${prefix}-precision"]`).value;
      const valeur = form.querySelector(`[name="${prefix}-valeur"]`).value || '';
      const label = form.querySelector(`[name="${prefix}-label"]`).value.trim();
      let bi = form.querySelector(`[name="${prefix}-borneInf"]`).value || null;
      let bs = form.querySelector(`[name="${prefix}-borneSup"]`).value || null;
      if (precision === EN_COURS) return { precision, valeur: '', label: 'en cours', borneInf: null, borneSup: null };
      if (precision === 'inconnue' || (precision === 'exacte' && !valeur)) return null;
      if (precision === 'exacte') return { precision, valeur, label: fmtJoli(valeur), borneInf: valeur, borneSup: valeur };
      // bornes manquantes : on les déduit d'une année écrite dans le libellé (« vers 2015 »)
      if (!bi && !bs) {
        const m = label.match(/\b(1[89]\d\d|20\d\d)\b/);
        if (m) { bi = `${m[1]}-01-01`; bs = `${m[1]}-12-31`; }
      }
      if (bi && !bs) bs = bi;
      if (bs && !bi) bi = bs;
      if (bi && bs && bi > bs) [bi, bs] = [bs, bi];
      if (!bi && !label) return null;
      return { precision, valeur, label: label || (bi && bs ? `${fmtJoli(bi)} – ${fmtJoli(bs)}` : ''), borneInf: bi, borneSup: bs };
    }
    const debut = readDate('debut') || { precision: 'inconnue', valeur: '', label: 'date inconnue', borneInf: null, borneSup: null };
    if (debut.precision !== 'inconnue' && !debut.borneInf) {
      msg.textContent = 'Pour placer l’événement sur la frise, indiquez une année ou des dates « au plus tôt / au plus tard ».';
      return;
    }
    const finLue = readDate('fin');
    if (finLue && finLue.borneSup && debut.borneInf && finLue.borneSup < debut.borneInf) {
      msg.textContent = 'La fin est antérieure au début : vérifiez les dates.';
      return;
    }
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      // personnes nouvellement saisies : créées maintenant
      const personnes = [];
      for (const c of form.querySelectorAll('[name="personne"]:checked')) {
        if (c.value.startsWith('new:')) {
          const nom = c.value.slice(4);
          const exist = state.journal.persons.find(x => x.nom.toLowerCase() === nom.toLowerCase());
          personnes.push(exist ? exist.id : (await api('POST', '/api/persons', { nom })).id);
        } else personnes.push(c.value);
      }
      const data = {
        titre,
        description: form.querySelector('[name="description"]').value,
        debut,
        fin: finLue,
        personnes,
        lieu: form.querySelector('[name="lieu"]').value.trim(),
        contexte: form.querySelector('[name="contexte"]').value.trim(),
        emotions: [...emoRows.querySelectorAll('.ligne-emo')].map(r => ({
          nom: r.querySelector('.emo-nom').value.trim(),
          intensite: Math.max(1, Math.min(10, Number(r.querySelector('.emo-int').value) || 5)),
        })).filter(x => x.nom),
        tags,
        hypothese: form.querySelector('[name="hypothese"]').value,
        liens: liens.filter(l => l.cible),
        piecesJointes: pjs,
      };
      const tccRempli = form.querySelector('[name="tcc-pensee"]').value.trim() || form.querySelector('[name="tcc-alternative"]').value.trim();
      if (tccRempli) {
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
      // les champs non gérés par le formulaire (creeLe, ordre…) sont conservés
      if (ev) await api('PUT', '/api/events/' + ev.id, { ...ev, ...data });
      else await api('POST', '/api/events', data);
      await reload();
      fermerEditeur(true);
      toast(ev ? 'Modifications enregistrées' : `« ${titre} » ajouté au journal`);
      rafraichir();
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
    fermerEditeur(true);
    rafraichir();
    toast('Événement supprimé', { label: 'Annuler', fn: async () => {
      await api('POST', '/api/events', ev);   // même id : les liens restent valides
      await reload();
      rafraichir();
      toast('Événement restauré');
    } });
  });
  host.querySelector('#btn-annuler').addEventListener('click', () => fermerEditeur());
}

// ---------- carte événement (listes) ----------
// texte échappé avec les mots recherchés entourés de <mark>
function surligner(texte, mots) {
  let html = esc(texte);
  if (!mots || !mots.length) return html;
  const motif = mots.map(m => esc(m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return html.replace(new RegExp('(' + motif + ')', 'gi'), '<mark>$1</mark>');
}
function extrait(texte, mots, n = 160) {
  if (!texte) return '';
  let debut = 0;
  if (mots && mots.length) {
    const i = Math.min(...mots.map(m => texte.toLowerCase().indexOf(m.toLowerCase())).filter(i => i >= 0));
    if (Number.isFinite(i) && i > n - 40) debut = Math.max(0, i - 50);
  }
  const morceau = texte.slice(debut, debut + n);
  return (debut ? '…' : '') + surligner(morceau, mots) + (debut + n < texte.length ? '…' : '');
}

function carteEv(ev, mots) {
  if (!Array.isArray(mots)) mots = null; // appel via map(carteEv) : le 2e argument est l'index
  const s = evSpan(ev);
  const prec = ev.debut?.precision || 'inconnue';
  const dateTxt = !s.connu ? 'date inconnue'
    : estPeriode(ev) ? `${fmtJoli(ev.debut.borneInf)} → ${estEnCours(ev) ? 'aujourd’hui' : fmtJoli(ev.fin.borneSup || ev.fin.borneInf)} (${estEnCours(ev) ? 'en cours' : 'période'})`
    : (ev.debut.label || fmtJoli(ev.debut.valeur || ev.debut.borneInf));
  return `<div class="carte-ev ${esc(s.connu ? prec : 'inconnue')}" data-ev="${ev.id}" tabindex="0" role="button" title="Ouvrir pour lire ou modifier">
    <span class="titre">${surligner(ev.titre, mots)}</span>
    ${s.connu && prec !== 'exacte' ? `<span class="badge-prec ${esc(prec)}">${esc(prec)}</span>` : ''}
    ${estEnCours(ev) ? '<span class="badge-prec en-cours" title="Toujours en cours">en cours</span>' : ''}
    ${ev.type === 'pensee' ? '<span class="badge-prec tcc">pensée</span>' : ''}
    ${ev.aAborder ? '<span class="badge-prec seance" title="À aborder lors de la prochaine séance">📌 séance</span>' : ''}
    <div class="meta">${esc(dateTxt)}${ev.lieu ? ' · ' + esc(ev.lieu) : ''}${(ev.personnes || []).length ? ' · ' + ev.personnes.map(p => esc(persNom(p))).join(', ') : ''}</div>
    ${(ev.emotions || []).length || (ev.tags || []).length ? `<div class="meta">${(ev.emotions || []).map(e => `<span class="emotion-chip">${esc(e.nom)} <b>${e.intensite}</b><span class="barre-intensite" style="width:${e.intensite * 4}px"></span></span>`).join(' ')}
      ${(ev.tags || []).map(t => `<span class="chip tag-famille">${esc(t)}</span>`).join(' ')}</div>` : ''}
    ${ev.description ? `<div class="extrait">${extrait(ev.description, mots)}</div>` : ''}
    ${ev.tcc?.pensee ? `<div class="extrait"><i>« ${surligner(ev.tcc.pensee.slice(0, 120), mots)} »</i>${ev.tcc.alternative ? ' → ' + surligner(ev.tcc.alternative.slice(0, 120), mots) : ''}</div>` : ''}
  </div>`;
}

// =====================================================================
// VUE 1 — SAISIE RAPIDE
// =====================================================================
function renderSaisie() {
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
  document.getElementById('btn-tcc').addEventListener('click', () => ouvrirEditeur(null, { type: 'pensee' }));
  renderHumeur();
  renderIdee();

  const $ = (id) => document.getElementById(id);
  const range = $('q-int');
  range.addEventListener('input', () => { $('q-int-val').textContent = range.value; });

  function suggestions() {
    const chipsSugg = (hostId, inputId, valeurs) => {
      const host = $(hostId);
      const deja = new Set(listeVirgules($(inputId).value).map(x => x.toLowerCase()));
      const dispo = valeurs.filter(v => !deja.has(v.toLowerCase())).slice(0, 8);
      host.innerHTML = dispo.map(v => `<button type="button" class="chip" title="Ajouter « ${esc(v)} »">+ ${esc(v)}</button>`).join('');
      host.querySelectorAll('button').forEach((b, i) => b.addEventListener('click', () => {
        const inp = $(inputId);
        inp.value = [...listeVirgules(inp.value), dispo[i]].join(', ');
        suggestions();
        inp.focus();
      }));
    };
    chipsSugg('sugg-tags', 'q-tags', tousTags());
    chipsSugg('sugg-pers', 'q-personnes', personnesTriees().map(p => p.nom));
  }
  $('q-tags').addEventListener('input', suggestions);
  $('q-personnes').addEventListener('input', suggestions);
  $('q-date').addEventListener('input', () => { if ($('q-date').value) $('q-annee').value = ''; });
  $('q-annee').addEventListener('input', () => { if ($('q-annee').value) $('q-date').value = ''; });

  function lireSaisie() {
    const date = $('q-date').value;
    const annee = $('q-annee').value.trim();
    const emo = $('q-emotion').value.trim();
    const noms = sansDoublons(listeVirgules($('q-personnes').value));
    const personnes = [], nouvellesPersonnes = [];
    for (const nom of noms) {
      const p = state.journal.persons.find(x => x.nom.toLowerCase() === nom.toLowerCase());
      if (p) personnes.push(p.id); else nouvellesPersonnes.push(nom);
    }
    const debut = date
      ? { precision: 'exacte', valeur: date, label: fmtJoli(date), borneInf: date, borneSup: date }
      : /^\d{4}$/.test(annee)
        ? { precision: 'approximative', valeur: '', label: `vers ${annee}`, borneInf: `${annee}-01-01`, borneSup: `${annee}-12-31` }
        : { precision: 'inconnue', valeur: '', label: 'date inconnue', borneInf: null, borneSup: null };
    return {
      titre: $('q-titre').value.trim(), description: '', debut, fin: null, personnes, nouvellesPersonnes,
      lieu: '', contexte: '',
      emotions: emo ? [{ nom: emo, intensite: Number(range.value) || 5 }] : [],
      tags: sansDoublons(listeVirgules($('q-tags').value)), hypothese: '', liens: [], piecesJointes: [],
    };
  }

  $('form-rapide').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = lireSaisie();
    if (!d.titre) { $('q-msg').textContent = 'Donnez au moins un titre.'; $('q-titre').focus(); return; }
    $('q-msg').textContent = '';
    try {
      for (const nom of d.nouvellesPersonnes) d.personnes.push((await api('POST', '/api/persons', { nom })).id);
      delete d.nouvellesPersonnes;
      const cree = await api('POST', '/api/events', d);
      await reload();
      e.target.reset();
      $('q-int-val').textContent = '5';
      suggestions();
      renderDernieres();
      $('q-titre').focus();
      toast(`« ${cree.titre} » enregistré`, { label: 'Compléter', fn: () => { const ev = trouverEv(cree.id); if (ev) ouvrirEditeur(ev); } });
    } catch (err) { $('q-msg').textContent = 'Erreur : ' + err.message; }
  });

  $('btn-complet').addEventListener('click', () => {
    const d = lireSaisie();
    ouvrirEditeur(null, d);
    // si l'utilisateur va au bout dans le panneau, on vide la saisie rapide
    state.apresCreation = () => { $('form-rapide')?.reset(); };
  });

  state.majVue = () => {
    if (state.apresCreation && !tiroirEl.hidden) return;
    state.apresCreation?.(); state.apresCreation = null;
    suggestions(); renderDernieres();
  };
  suggestions();
  renderDernieres();
  $('q-titre').focus();
}

function renderDernieres() {
  const el = document.getElementById('dernieres');
  if (!el) return;
  // ordre d'ajout dans le journal : les plus récentes saisies d'abord
  const evs = state.journal.events.slice(-6).reverse();
  el.innerHTML = evs.length ? evs.map(carteEv).join('') : '<p class="muted">Aucun événement pour l’instant.</p>';
}

// =====================================================================
// VUE 3 — RECHERCHE & FILTRES
// =====================================================================
function renderRecherche() {
  const f = state.filtres;
  const opts = (vide, liste, courant, val = x => x, lib = x => x) =>
    `<option value="">${vide}</option>` + liste.map(x => `<option value="${esc(val(x))}" ${courant === val(x) ? 'selected' : ''}>${esc(lib(x))}</option>`).join('');
  app.innerHTML = `
  <div class="entete-vue"><h2>Recherche</h2><span class="muted" id="rf-count"></span></div>
  <div class="panneau">
    <div class="barre-filtres">
      <input type="search" id="rf-q" value="${esc(f.q)}" placeholder="Rechercher dans les titres, descriptions, lieux, tags, personnes…" aria-label="Recherche texte">
    </div>
    <div class="barre-filtres" style="margin-top:8px">
      <select id="rf-pers" aria-label="Personne">${opts('Toutes les personnes', personnesTriees(), f.personne, p => p.id, p => p.nom)}</select>
      <select id="rf-tag" aria-label="Tag">${opts('Tous les tags', [...tousTags()].sort((a, b) => a.localeCompare(b, 'fr')), f.tag)}</select>
      <select id="rf-emo" aria-label="Émotion">${opts('Toutes les émotions', [...toutesEmotions()].sort((a, b) => a.localeCompare(b, 'fr')), f.emotion)}</select>
      <select id="rf-prec" aria-label="Précision de la date">${opts('Toutes les précisions', PRECISIONS, f.precision, x => x, x => PRECISION_LIBELLE[x])}</select>
      <select id="rf-statut" aria-label="En cours ou terminé">${opts('En cours ou non', STATUTS, f.statut, x => x[0], x => x[1])}</select>
      <input type="number" id="rf-amin" value="${esc(f.anneeMin)}" placeholder="depuis (année)" aria-label="depuis l’année">
      <input type="number" id="rf-amax" value="${esc(f.anneeMax)}" placeholder="jusqu’à (année)" aria-label="jusqu’à l’année">
      <button type="button" class="lien" id="rf-reset">Réinitialiser</button>
      <span style="flex:1"></span>
      <button type="button" class="action secondaire petit" id="rf-export">Exporter cette sélection →</button>
    </div>
  </div>
  <div id="rf-resultats"></div>`;

  const CHAMPS = [['rf-q', 'q'], ['rf-pers', 'personne'], ['rf-tag', 'tag'], ['rf-emo', 'emotion'], ['rf-prec', 'precision'], ['rf-statut', 'statut'], ['rf-amin', 'anneeMin'], ['rf-amax', 'anneeMax']];
  const maj = () => {
    for (const [id, key] of CHAMPS) {
      const el = document.getElementById(id);
      state.filtres[key] = el.value;
      if (id !== 'rf-q') el.classList.toggle('actif', !!el.value);
    }
    const res = state.journal.events.filter(ev => evPasseFiltres(ev, state.filtres)).sort(parChrono);
    const desc = descriptionFiltres(state.filtres);
    document.getElementById('rf-count').textContent = `${res.length} événement(s)${desc ? ' — ' + desc : ''} · ordre chronologique`;
    const mots = state.filtres.q.split(/\s+/).filter(Boolean);
    document.getElementById('rf-resultats').innerHTML = res.map(ev => carteEv(ev, mots)).join('')
      || `<p class="muted">Aucun résultat.${desc ? ' Essayez de retirer un filtre.' : ''}</p>`;
  };
  for (const [id] of CHAMPS) document.getElementById(id).addEventListener('input', maj);
  document.getElementById('rf-reset').addEventListener('click', () => { state.filtres = { ...FILTRES_VIDES }; renderRecherche(); });
  document.getElementById('rf-export').addEventListener('click', () => { location.hash = '#/export'; });
  state.majVue = maj;
  maj();
  document.getElementById('rf-q').focus();
}

// =====================================================================
// VUE 4 — PERSONNES
// =====================================================================
function renderPersonnes() {
  const ps = personnesTriees();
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
    const nom = document.getElementById('np-nom').value.trim();
    if (!nom) { document.getElementById('np-nom').focus(); return; }
    if (state.journal.persons.some(x => x.nom.toLowerCase() === nom.toLowerCase())
      && !confirm(`Une personne nommée « ${nom} » existe déjà. L’ajouter quand même ?`)) return;
    await api('POST', '/api/persons', { nom, alias: document.getElementById('np-alias').value.trim(), note: '' });
    await reload();
    renderPersonnes();
    toast(`${nom} ajouté(e)`);
    document.getElementById('np-nom').focus();
  });
}

function fichePersonne(pid) {
  const p = state.journal.persons.find(x => x.id === pid);
  if (!p) { app.innerHTML = '<p class="muted">Personne introuvable. <a href="#/personnes">Retour à la liste</a></p>'; return; }
  const evs = () => state.journal.events.filter(e => (e.personnes || []).includes(pid)).sort(parChrono);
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

  const majEvs = () => {
    const l = evs();
    document.getElementById('fp-compte').textContent = `${l.length} événement(s), ordre chronologique`;
    document.getElementById('fp-events').innerHTML = l.map(carteEv).join('') || '<p class="muted">Aucun événement pour l’instant.</p>';
  };
  state.majVue = majEvs;
  majEvs();

  document.getElementById('fp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nom = document.getElementById('fp-nom').value.trim();
    if (!nom) { toast('Le nom ne peut pas être vide'); return; }
    await api('PUT', '/api/persons/' + pid, {
      nom, alias: document.getElementById('fp-alias').value.trim(), note: document.getElementById('fp-note').value,
    });
    await reload();
    document.getElementById('fp-titre').textContent = nom;
    majEvs();
    toast('Fiche enregistrée');
  });
  document.getElementById('fp-nouvel').addEventListener('click', () => ouvrirEditeur(null, { personnes: [pid] }));
  document.getElementById('fp-suppr').addEventListener('click', async () => {
    if (!confirm(`Supprimer ${p.nom} ? Ses événements sont conservés.`)) return;
    await api('DELETE', '/api/persons/' + pid);
    await reload();
    location.hash = '#/personnes';
    toast(`${p.nom} supprimé(e)`, { label: 'Annuler', fn: async () => {
      await api('POST', '/api/persons', p);
      await reload();
      rafraichir();
      toast('Personne restaurée');
    } });
  });
}

// =====================================================================
// VUE 5 — RECOUPEMENTS
// =====================================================================
function renderRecoupements() {
  const evs = state.journal.events;
  const persons = personnesTriees();
  const tags = [...tousTags()].sort((a, b) => a.localeCompare(b, 'fr'));

  // matrice tag x personne
  let mat = '<table class="matrice"><tr><th>tag \\ personne</th>' +
    persons.map(p => `<th>${esc(p.nom)}</th>`).join('') + '</tr>';
  for (const t of tags) {
    mat += `<tr><th>${esc(t)}</th>` + persons.map(p => {
      const n = evs.filter(e => (e.tags || []).includes(t) && (e.personnes || []).includes(p.id)).length;
      return n ? `<td class="cliquable" data-tag="${esc(t)}" data-pers="${p.id}" title="Voir ces ${n} événement(s)">${n}</td>` : '<td class="zero">·</td>';
    }).join('') + '</tr>';
  }
  mat += '</table>';

  // co-occurrence personne x émotion
  const mapPE = new Map();
  for (const e of evs) for (const p of (e.personnes || [])) for (const em of (e.emotions || [])) {
    const k = p + '|' + em.nom;
    mapPE.set(k, (mapPE.get(k) || 0) + 1);
  }
  const topPE = [...mapPE.entries()].map(([k, n]) => { const [p, em] = k.split('|'); return { p, em, n }; })
    .filter(x => x.n >= 2).sort((a, b) => b.n - a.n).slice(0, 12);

  // co-occurrence tag x décennie
  const mapTD = new Map();
  for (const e of evs) {
    const s = evSpan(e);
    if (!s.connu) continue;
    const dec = decade(s.inf);
    for (const t of (e.tags || [])) {
      const k = t + '|' + dec;
      mapTD.set(k, (mapTD.get(k) || 0) + 1);
    }
  }
  const topTD = [...mapTD.entries()].map(([k, n]) => { const [t, d] = k.split('|'); return { t, d, n }; })
    .filter(x => x.n >= 2).sort((a, b) => b.n - a.n).slice(0, 12);

  // grappes d'événements liés
  const adj = new Map(evs.map(e => [e.id, new Set()]));
  for (const e of evs) for (const l of (e.liens || [])) {
    if (!adj.has(l.cible)) continue;
    adj.get(e.id).add(l.cible); adj.get(l.cible).add(e.id);
  }
  const vus = new Set(); const clusters = [];
  for (const e of evs) {
    if (vus.has(e.id)) continue;
    const comp = []; const pile = [e.id];
    while (pile.length) {
      const id = pile.pop();
      if (vus.has(id)) continue;
      vus.add(id); comp.push(id);
      for (const v of adj.get(id) || []) pile.push(v);
    }
    if (comp.length > 1) clusters.push(comp);
  }

  app.innerHTML = `
  <div class="entete-vue"><h2>Recoupements</h2><span class="muted">Cliquez sur un chiffre ou une ligne pour voir les événements correspondants.</span></div>
  <div class="panneau"><h3 style="margin-top:0">Matrice tag × personne (nombre d’événements communs)</h3>
    ${tags.length && persons.length ? `<div class="defilement-x">${mat}</div>` : '<p class="muted">Pas assez de données.</p>'}</div>
  <div class="ligne" style="align-items:flex-start">
    <div class="panneau" style="flex:1"><h3 style="margin-top:0">Co-occurrences fréquentes : personne + émotion</h3>
      ${topPE.length ? '<table class="matrice"><tr><th>personne</th><th>émotion</th><th>nb</th></tr>' +
        topPE.map(x => `<tr class="cliquable" data-pers="${x.p}" data-emo="${esc(x.em)}"><td>${esc(persNom(x.p))}</td><td>${esc(x.em)}</td><td>${x.n}</td></tr>`).join('') + '</table>'
      : '<p class="muted">Aucune co-occurrence répétée (≥ 2).</p>'}</div>
    <div class="panneau" style="flex:1"><h3 style="margin-top:0">Thèmes récurrents par époque : tag × décennie</h3>
      ${topTD.length ? '<table class="matrice"><tr><th>tag</th><th>décennie</th><th>nb</th></tr>' +
        topTD.map(x => `<tr class="cliquable" data-tag="${esc(x.t)}" data-dec="${x.d}"><td>${esc(x.t)}</td><td>années ${esc(x.d)}</td><td>${x.n}</td></tr>`).join('') + '</table>'
      : '<p class="muted">Aucun thème répété sur plusieurs événements d’une même décennie.</p>'}</div>
  </div>
  <div class="panneau"><h3 style="margin-top:0">Grappes d’événements liés</h3>
    ${clusters.length ? clusters.map(c => `<p>${c.map(id => `<a class="lien-ev" data-ev="${id}" tabindex="0">${esc(evTitre(id))}</a>`).join(' ↔ ')}</p>`).join('')
    : '<p class="muted">Aucun lien entre événements pour l’instant (section « Pour plus tard » d’un événement).</p>'}</div>`;

  app.querySelectorAll('.cliquable').forEach(el => el.addEventListener('click', () => {
    const d = el.dataset;
    voirDansRecherche({
      tag: d.tag || '', personne: d.pers || '', emotion: d.emo || '',
      anneeMin: d.dec || '', anneeMax: d.dec ? String(Number(d.dec) + 9) : '',
    });
  }));
  app.querySelectorAll('.lien-ev').forEach(a => {
    const ouvrir = () => { const ev = trouverEv(a.dataset.ev); if (ev) ouvrirEditeur(ev); };
    a.addEventListener('click', ouvrir);
    a.addEventListener('keydown', (e) => { if (e.key === 'Enter') ouvrir(); });
  });
}

// =====================================================================
// VUE 6 — EXPORT
// =====================================================================
function renderExport() {
  const f = state.filtres;
  const res = state.journal.events.filter(ev => evPasseFiltres(ev, f));
  const desc = descriptionFiltres(f);
  app.innerHTML = `
  <div class="entete-vue"><h2>Export</h2></div>
  <div class="panneau">
    <h3 style="margin-top:0">Préparer la séance</h3>
    <p style="margin:0">${res.length} événement(s) sélectionné(s) —
      ${desc ? `filtres : <b>${esc(desc)}</b>` : 'aucun filtre (tout le journal)'}.
      <a href="#/recherche">Modifier la sélection</a></p>
    <div class="boutons">
      <button class="action" id="ex-txt">Télécharger le texte de séance (.txt)</button>
      <button class="action secondaire" id="ex-copier">Copier le texte</button>
      <button class="action secondaire" id="ex-json-sel">JSON de la sélection (${res.length})</button>
    </div>
  </div>
  <div class="panneau"><h3 style="margin-top:0">Aperçu du texte de séance</h3><pre id="ex-preview" style="white-space:pre-wrap;font-size:12px;max-height:420px;overflow:auto;margin:0">${esc(texteSeance(res))}</pre></div>
  <div class="panneau">
    <h3 style="margin-top:0">Sauvegarde complète</h3>
    <p class="muted">Le fichier <code>data/journal.json</code> est déjà sur votre disque, lisible et versionnable.
    Ce bouton en produit une copie téléchargeable identique.</p>
    <button class="action secondaire" id="ex-json">Télécharger le JSON complet</button>
  </div>`;

  document.getElementById('ex-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.journal, null, 2)], { type: 'application/json' });
    telecharger(blob, 'journal-complet.json');
  });
  document.getElementById('ex-json-sel').addEventListener('click', () => {
    const data = { version: 1, persons: state.journal.persons, events: res };
    telecharger(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'journal-selection.json');
  });
  document.getElementById('ex-txt').addEventListener('click', () => {
    telecharger(new Blob([texteSeance(res)], { type: 'text/plain;charset=utf-8' }), 'seance-' + fmtISO(Date.now()) + '.txt');
  });
  document.getElementById('ex-copier').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(texteSeance(res)); toast('Texte copié dans le presse-papiers'); }
    catch { toast('Copie impossible — sélectionnez le texte de l’aperçu'); }
  });
}

function telecharger(blob, nom) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = nom;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function texteSeance(evs) {
  const lignes = [];
  lignes.push('JOURNAL DE VIE — sélection pour la séance du ' + fmtJoli(fmtISO(Date.now())));
  lignes.push('(données personnelles, généré localement — ' + evs.length + ' événement(s))');
  lignes.push('');
  const tri = [...evs].sort(parChrono);
  for (const ev of tri) {
    const s = evSpan(ev);
    const dateTxt = !s.connu ? '[date inconnue]'
      : estPeriode(ev) ? `[${estEnCours(ev) ? 'en cours depuis' : 'période'} ${ev.debut.label || fmtJoli(ev.debut.borneInf)}${estEnCours(ev) ? '' : ' → ' + finTexte(ev)}]`
      : `[${ev.debut.precision}] ${ev.debut.label || fmtJoli(ev.debut.valeur || ev.debut.borneInf)}`;
    lignes.push('• ' + ev.titre + '  ' + dateTxt);
    if (ev.lieu) lignes.push('  lieu : ' + ev.lieu);
    if (ev.contexte) lignes.push('  contexte : ' + ev.contexte);
    if ((ev.personnes || []).length) lignes.push('  personnes : ' + ev.personnes.map(persNom).join(', '));
    if ((ev.emotions || []).length) lignes.push('  émotions : ' + ev.emotions.map(e => e.nom + ' (' + e.intensite + '/10)').join(', '));
    if ((ev.tags || []).length) lignes.push('  tags : ' + ev.tags.join(', '));
    if (ev.description) lignes.push('  ' + ev.description.replace(/\n/g, '\n  '));
    if (ev.tcc) {
      if (ev.tcc.pensee) lignes.push(`  PENSÉE AUTOMATIQUE (${ev.tcc.croyance} %) : ${ev.tcc.pensee}`);
      if ((ev.tcc.pieges || []).length) lignes.push('  pièges : ' + ev.tcc.pieges.map(k => PIEGE_LIBELLE[k] || k).join(', '));
      if (ev.tcc.alternative) lignes.push(`  PENSÉE ALTERNATIVE : ${ev.tcc.alternative} (croyance de départ ramenée à ${ev.tcc.croyanceApres} %, émotion ${ev.tcc.emotionApres}/10)`);
    }
    if (ev.hypothese) lignes.push('  HYPOTHÈSE : ' + ev.hypothese);
    if ((ev.liens || []).length) lignes.push('  liens : ' + ev.liens.map(l => evTitre(l.cible) + (l.type ? ' (' + l.type + ')' : '')).join(' ; '));
    lignes.push('');
  }
  return lignes.join('\n');
}

// ---------- démarrage ----------
async function demarrer() {
  // téléphone : phrase secrète demandée avant toute lecture (copie locale chiffrée)
  if (typeof HL !== 'undefined' && HL.actif) await hlDeverrouiller();
  try {
    state.contexte = await api('GET', '/api/contexte');
    document.body.classList.toggle('distant', !state.contexte.local);
    await reload();
  } catch (err) {
    app.innerHTML = `<div class="panneau"><b>Impossible de lire le journal.</b><p class="muted">Le serveur local est-il lancé (<code>node server.js</code>) ? Détail : ${esc(err.message)}</p></div>`;
    return;
  }
  route();
}

// =====================================================================
// HUMEUR DU JOUR & IDÉES D'ÉCRITURE (affichées sur la page de saisie)
// =====================================================================
function aujourdhui() { return fmtISO(Date.now()); }
function couleurHumeur(n) { // 1 = rouge doux … 10 = vert
  const h = Math.round(((n - 1) / 9) * 130);
  return `hsl(${h} 60% 52%)`;
}

// mini-graphique en barres des N derniers jours
function graphiqueHumeur(jours = 30, depuis = null) {
  const parDate = new Map(state.journal.humeurs.map(h => [h.date, h]));
  const fin = Date.now();
  const debut = depuis ? parseISO(depuis) : fin - (jours - 1) * 86400000;
  const n = Math.max(14, Math.round((fin - Math.min(debut, fin)) / 86400000) + 1); // au moins 2 semaines affichées
  const debutAff = fin - (n - 1) * 86400000;
  const W = 300, H = 70, bw = W / n;
  let barres = '', compte = 0, total = 0;
  for (let i = 0; i < n; i++) {
    const d = fmtISO(debutAff + i * 86400000);
    const h = parDate.get(d);
    if (!h) { barres += `<rect x="${i * bw + bw * .15}" y="${H - 2}" width="${bw * .7}" height="2" rx="1" class="h-vide"/>`; continue; }
    if (debutAff + i * 86400000 >= debut - 43200000) { compte++; total += h.note; }
    const hh = (h.note / 10) * (H - 4);
    barres += `<rect x="${i * bw + bw * .15}" y="${H - hh}" width="${bw * .7}" height="${hh}" rx="${Math.min(3, bw * .3)}" fill="${couleurHumeur(h.note)}"><title>${fmtJoli(d)} : ${h.note}/10${h.mot ? ' — ' + esc(h.mot) : ''}</title></rect>`;
  }
  return { svg: `<svg class="graphe-humeur" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Humeur des derniers jours">${barres}</svg>`, moyenne: compte ? (total / compte) : null, compte };
}

function renderHumeur() {
  const el = document.getElementById('carte-humeur');
  if (!el) return;
  const h = state.journal.humeurs.find(x => x.date === aujourdhui());
  const g = graphiqueHumeur(30);
  el.innerHTML = `
    <h3 class="titre-carte">Comment ça va aujourd’hui ?</h3>
    <div class="echelle-humeur" role="radiogroup" aria-label="Humeur de 1 à 10">
      ${Array.from({ length: 10 }, (_, i) => i + 1).map(n => `<button type="button" role="radio" aria-checked="${h?.note === n}" class="${h?.note === n ? 'choisi' : ''}" style="--c:${couleurHumeur(n)}" data-n="${n}">${n}</button>`).join('')}
    </div>
    <div class="legende-echelle"><span>très mal</span><span>très bien</span></div>
    <input type="text" id="humeur-mot" placeholder="Un mot sur la journée ? (facultatif)" value="${esc(h?.mot || '')}" ${h ? '' : 'hidden'}>
    <div class="entete-vue" style="margin-top:14px"><span class="muted">30 derniers jours</span>
      <span class="muted">${g.moyenne ? 'moyenne ' + g.moyenne.toFixed(1) + '/10' : ''}</span></div>
    ${g.svg}`;
  const enregistrer = async (note, mot) => {
    const actuel = state.journal.humeurs.find(x => x.date === aujourdhui());
    await api('POST', '/api/humeurs', { date: aujourdhui(), note: note ?? actuel?.note, mot: mot ?? actuel?.mot ?? '' });
    await reload();
  };
  el.querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', async () => {
    await enregistrer(Number(b.dataset.n));
    renderHumeur();
    document.getElementById('humeur-mot')?.focus();
  }));
  const mot = el.querySelector('#humeur-mot');
  mot.addEventListener('change', () => enregistrer(null, mot.value.trim()));
  mot.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); mot.blur(); } });
}

let indexIdee = null;
function renderIdee() {
  const el = document.getElementById('carte-idee');
  if (!el) return;
  const qs = state.journal.reglages.questions || [];
  if (!qs.length) { el.hidden = true; return; }
  if (indexIdee === null || indexIdee >= qs.length) indexIdee = Math.floor(Math.random() * qs.length);
  el.innerHTML = `
    <h3 class="titre-carte">Besoin d’une idée ?</h3>
    <p class="question-idee">${esc(qs[indexIdee])}</p>
    <div class="boutons" style="margin-top:10px">
      <button class="action petit" id="idee-ecrire">Écrire là-dessus</button>
      <button class="action secondaire petit" id="idee-autre">Une autre</button>
    </div>`;
  el.querySelector('#idee-autre').addEventListener('click', () => {
    let n = indexIdee;
    if (qs.length > 1) while (n === indexIdee) n = Math.floor(Math.random() * qs.length);
    indexIdee = n; renderIdee();
  });
  el.querySelector('#idee-ecrire').addEventListener('click', () =>
    ouvrirEditeur(null, { description: qs[indexIdee] + '\n\n' }));
}
