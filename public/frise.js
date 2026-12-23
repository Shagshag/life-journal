/* mes-evenements — frise chronologique : événements, chapitres de vie,
   lignes par personne / par thème, courbe des émotions et de l'humeur. */
'use strict';

const MOIS = ['janv.','févr.','mars','avr.','mai','juin','juil.','août','sept.','oct.','nov.','déc.'];
const STEP_MS = [86400000, 7*86400000, 30*86400000, 91*86400000, 182*86400000, 365*86400000, 2*365*86400000, 5*365*86400000, 10*365*86400000, 25*365*86400000];
const COULEURS_EV = { exacte: '#2e9e6a', approximative: '#e09a2c', fourchette: '#8b5cf6', periode: '#5b5bd6' };
const COULEURS_CHAPITRES = ['#5b5bd6', '#2e9e6a', '#e09a2c', '#d14343', '#0ea5b7', '#8b5cf6', '#c2649a', '#6b7280'];
const COULEURS_COURBES = ['#d14343', '#5b5bd6', '#e09a2c', '#0ea5b7', '#8b5cf6', '#c2649a'];

function cadrerFrise() {
  const f = state.frise;
  const bornes = state.journal.events.map(evSpan).filter(s => s.connu).flatMap(s => [s.inf, s.sup]);
  for (const c of state.journal.chapitres) { if (c.debut) bornes.push(parseISO(c.debut)); if (c.fin) bornes.push(parseISO(c.fin)); }
  if (bornes.length) {
    const min = Math.min(...bornes), max = Math.max(...bornes);
    const pad = Math.max(365 * 86400000, (max - min) * 0.06);
    f.t0 = min - pad; f.t1 = max + pad;
  } else { const n = Date.now(); f.t0 = n - 10 * 365 * 86400000; f.t1 = n; }
}

// « 2008 » -> 2008-01-01 (début) ou 2008-12-31 (fin) ; « 2008-09 » -> mois ; date complète inchangée
function lireDateSouple(s, estFin) {
  s = (s || '').trim();
  if (/^\d{4}$/.test(s)) return estFin ? `${s}-12-31` : `${s}-01-01`;
  if (/^\d{4}-\d{2}$/.test(s)) {
    if (!estFin) return s + '-01';
    const [y, m] = s.split('-').map(Number);
    return fmtISO(new Date(y, m, 0).getTime());
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return '';
}
function anneeCourte(iso) { return iso ? iso.slice(0, 4) : ''; }

RENDUS.frise = renderFrise;
function renderFrise() {
  const f = state.frise;
  if (f.t0 === null || f.t1 === null) cadrerFrise();

  app.innerHTML = `
  <div class="entete-vue"><h2>Frise chronologique</h2><span class="muted" id="frise-compte"></span></div>
  <div class="panneau">
    <div class="barre-filtres">
      <select id="f-pers" aria-label="Personne"></select>
      <select id="f-tag" aria-label="Tag"></select>
      <select id="f-emo" aria-label="Émotion"></select>
      <select id="f-prec" aria-label="Précision de la date"></select>
      <select id="f-statut" aria-label="En cours ou terminé"></select>
      <input type="number" id="f-amin" placeholder="depuis (année)" aria-label="depuis l’année" value="${esc(f.fAnneeMin)}">
      <input type="number" id="f-amax" placeholder="jusqu’à (année)" aria-label="jusqu’à l’année" value="${esc(f.fAnneeMax)}">
      <button type="button" class="lien" id="f-reset">Réinitialiser les filtres</button>
    </div>
    <div class="frise-controles">
      <button id="z-out" title="Dézoomer" aria-label="Dézoomer">−</button><button id="z-in" title="Zoomer" aria-label="Zoomer">+</button>
      <button id="z-all">Tout voir</button>
      <span class="separateur"></span>
      <div class="segmente" role="radiogroup" aria-label="Disposition">
        ${[['compacte', 'Compacte'], ['personne', 'Par personne'], ['tag', 'Par thème']].map(([v, l]) =>
          `<button type="button" role="radio" data-dispo="${v}" aria-checked="${f.disposition === v}" class="${f.disposition === v ? 'actif' : ''}">${l}</button>`).join('')}
      </div>
      <label class="interrupteur" style="margin:0"><input type="checkbox" id="f-courbe" ${f.courbe ? 'checked' : ''}><span></span> Courbe des émotions</label>
      <select id="f-courbe-emo" aria-label="Émotions de la courbe" ${f.courbe ? '' : 'hidden'}></select>
      <label class="case" ${f.courbe ? '' : 'hidden'} id="f-courbe-hum-l"><input type="checkbox" id="f-courbe-hum" ${f.courbeHumeur ? 'checked' : ''}> humeur du jour</label>
    </div>
    <div id="frise-wrap"><svg id="frise-svg" role="img" aria-label="Frise chronologique des événements"></svg></div>
    <div class="legende">
      <span style="color:var(--exacte)">point = date exacte</span>
      <span style="color:var(--approx)">zone orange = approximative</span>
      <span style="color:var(--fourchette)">zone violette = fourchette</span>
      <span style="color:var(--accent)">barre = période</span>
      <span style="color:var(--inconnue)">gris = date inconnue</span>
      <span class="muted">Molette ou +/− = zoom · glisser = se déplacer · clic = ouvrir</span>
    </div>
  </div>
  <div class="panneau" id="panneau-chapitres"></div>`;

  const $ = (id) => document.getElementById(id);
  const remplirSelects = () => {
    const opts = (vide, liste, courant, val = x => x, lib = x => x) =>
      `<option value="">${vide}</option>` + liste.map(x => `<option value="${esc(val(x))}" ${courant === val(x) ? 'selected' : ''}>${esc(lib(x))}</option>`).join('');
    const alpha = (l) => [...l].sort((a, b) => a.localeCompare(b, 'fr'));
    $('f-pers').innerHTML = opts('Toutes les personnes', personnesTriees(), f.fPersonne, p => p.id, p => p.nom);
    $('f-tag').innerHTML = opts('Tous les tags', alpha(tousTags()), f.fTag);
    $('f-emo').innerHTML = opts('Toutes les émotions', alpha(toutesEmotions()), f.fEmotion);
    $('f-prec').innerHTML = opts('Toutes les précisions', PRECISIONS, f.fPrecision, x => x, x => PRECISION_LIBELLE[x]);
    $('f-statut').innerHTML = opts('En cours ou non', STATUTS, f.fStatut, x => x[0], x => x[1]);
    $('f-courbe-emo').innerHTML = opts('5 émotions principales', alpha(toutesEmotions()), f.courbeEmotion);
  };
  remplirSelects();

  const svg = $('frise-svg');
  const W = () => svg.clientWidth || 1000;
  const ML = () => f.disposition === 'compacte' ? 50 : 140;
  const MR = 20;
  const x = (ms) => ML() + (ms - f.t0) / (f.t1 - f.t0) * (W() - ML() - MR);
  const invx = (px) => f.t0 + (px - ML()) / (W() - ML() - MR) * (f.t1 - f.t0);
  const CHAMPS = [['f-pers', 'fPersonne'], ['f-tag', 'fTag'], ['f-emo', 'fEmotion'], ['f-prec', 'fPrecision'], ['f-statut', 'fStatut'], ['f-amin', 'fAnneeMin'], ['f-amax', 'fAnneeMax']];

  function dessiner() {
    if (!document.contains(svg)) return;
    for (const [id, key] of CHAMPS) $(id).classList.toggle('actif', !!f[key]);
    const filtres = { personne: f.fPersonne, tag: f.fTag, emotion: f.fEmotion, precision: f.fPrecision, statut: f.fStatut, anneeMin: f.fAnneeMin, anneeMax: f.fAnneeMax };
    const tous = state.journal.events;
    const evs = tous.filter(ev => evPasseFiltres(ev, filtres));
    const connusEv = evs.filter(ev => evSpan(ev).connu);
    const inconnus = evs.filter(ev => !evSpan(ev).connu);
    $('frise-compte').textContent =
      `${evs.length} événement(s) affiché(s)${evs.length !== tous.length ? ' sur ' + tous.length : ''}${inconnus.length ? ` · ${inconnus.length} sans date` : ''}`;

    const chapitres = state.journal.chapitres.filter(c => c.debut);
    const Y_AXE = 22;
    const Y0 = chapitres.length ? 52 : 30;     // début de la zone des événements
    const CHAR_W = 5.8, laneH = 24, GAP = 8;

    // ---- géométrie de chaque événement
    const geom = (ev) => {
      const s = evSpan(ev);
      const type = estPeriode(ev) ? 'periode' : ev.debut.precision;
      const labelW = ev.titre.length * CHAR_W + 16;
      const x1 = x(s.inf), x2 = Math.max(x(s.sup), x1 + 5);
      return { ev, x1, x2, type, labelW, inside: type !== 'exacte' && (x2 - x1) > labelW + 10 };
    };
    // ---- rangement en lignes sans chevauchement (étiquettes comprises)
    const ranger = (items) => {
      const lanes = [];
      for (const it of items.sort((a, b) => a.x1 - b.x1)) {
        const finMarqueur = it.type === 'exacte' ? it.x1 + 10 : it.x2;
        const finOccupee = it.inside ? it.x2 : finMarqueur + it.labelW;
        let lane = lanes.find(l => l.lastX < it.x1 - GAP);
        if (!lane) { lane = { lastX: -1e9, y: lanes.length }; lanes.push(lane); }
        it.lane = lane.y; lane.lastX = finOccupee;
      }
      return Math.max(1, lanes.length);
    };

    // ---- groupes : un seul (compacte) ou un par personne / par thème
    let groupes;
    if (f.disposition === 'compacte') groupes = [{ nom: '', evs: connusEv }];
    else {
      const cle = f.disposition === 'personne' ? (ev) => (ev.personnes || []) : (ev) => (ev.tags || []);
      const noms = f.disposition === 'personne'
        ? personnesTriees().map(p => ({ id: p.id, nom: p.nom }))
        : [...new Set(connusEv.flatMap(e => e.tags || []))].sort((a, b) => a.localeCompare(b, 'fr')).map(t => ({ id: t, nom: '#' + t }));
      groupes = noms.map(g => ({ nom: g.nom, evs: connusEv.filter(ev => cle(ev).includes(g.id)) })).filter(g => g.evs.length);
      const sans = connusEv.filter(ev => !cle(ev).length);
      if (sans.length) groupes.push({ nom: f.disposition === 'personne' ? 'Sans personne' : 'Sans thème', evs: sans });
    }
    let y = Y0;
    const items = [];
    for (const g of groupes) {
      const its = g.evs.map(geom);
      const n = ranger(its);
      g.y = y; g.h = n * laneH + (f.disposition === 'compacte' ? 0 : 10);
      for (const it of its) { it.y = y + it.lane * laneH + (f.disposition === 'compacte' ? 0 : 5); items.push(it); }
      y += g.h;
    }
    if (!groupes.length) y += laneH;
    const finEvenements = y + 6;

    // ---- courbe des émotions
    const COURBE_H = f.courbe ? 150 : 0;
    const yCourbe0 = finEvenements + 14;
    const zoneInconnueH = inconnus.length ? 46 : 0;
    const yInconnus = yCourbe0 + (COURBE_H ? COURBE_H + 14 : 0);
    const hauteur = Math.max(160, yInconnus + zoneInconnueH + 12);
    svg.setAttribute('height', hauteur);
    svg.setAttribute('viewBox', `0 0 ${W()} ${hauteur}`);

    let out = `<defs><linearGradient id="grad-en-cours" x1="0" x2="1" y1="0" y2="0">
      <stop offset="0" stop-color="${COULEURS_EV.periode}"/><stop offset="0.85" stop-color="${COULEURS_EV.periode}"/>
      <stop offset="1" stop-color="${COULEURS_EV.periode}" stop-opacity="0.25"/></linearGradient></defs>`;
    // chapitres (en fond)
    chapitres.forEach((c, i) => {
      const a = x(parseISO(c.debut)), b = x(parseISO(c.fin || fmtISO(Date.now())) + 86400000);
      if (b < ML() || a > W() - MR) return;
      const xa = Math.max(a, ML()), xb = Math.min(b, W() - MR);
      const coul = c.couleur || COULEURS_CHAPITRES[i % COULEURS_CHAPITRES.length];
      out += `<rect class="chapitre" data-chap="${c.id}" x="${xa}" y="${Y_AXE + 4}" width="${Math.max(xb - xa, 2)}" height="${hauteur - Y_AXE - 10}" fill="${coul}" opacity="0.07"><title>${esc(c.nom)}</title></rect>
              <rect class="chapitre" data-chap="${c.id}" x="${xa}" y="${Y_AXE + 6}" width="${Math.max(xb - xa, 2)}" height="18" rx="4" fill="${coul}" opacity="0.85"><title>${esc(c.nom)} (${anneeCourte(c.debut)}–${anneeCourte(c.fin) || 'aujourd’hui'})</title></rect>`;
      if (xb - xa > 30) out += `<text class="chap-label" x="${xa + 6}" y="${Y_AXE + 19}" font-size="10.5">${esc(c.nom.slice(0, Math.floor((xb - xa - 10) / 6)))}</text>`;
    });

    // axe du temps
    const span = f.t1 - f.t0;
    const step = STEP_MS.find(s => span / s <= Math.max(4, (W() - ML()) / 90)) || STEP_MS[STEP_MS.length - 1];
    let t = Math.ceil(f.t0 / step) * step;
    while (t <= f.t1) {
      const px = x(t);
      if (px >= ML()) {
        const d = new Date(t);
        const lbl = (step >= 365 * 86400000) ? String(d.getFullYear())
          : (step >= 30 * 86400000) ? MOIS[d.getMonth()] + ' ' + d.getFullYear()
          : d.getDate() + ' ' + MOIS[d.getMonth()];
        out += `<line x1="${px}" y1="${Y_AXE}" x2="${px}" y2="${hauteur - 8}"/>
                <text x="${px}" y="${Y_AXE - 8}" font-size="10" text-anchor="middle">${lbl}</text>`;
      }
      t += step;
    }
    out += `<line class="axe" x1="${ML()}" y1="${Y_AXE}" x2="${W() - MR}" y2="${Y_AXE}"/>`;

    // en-têtes de groupes
    if (f.disposition !== 'compacte') {
      groupes.forEach((g, i) => {
        if (i) out += `<line class="sep-groupe" x1="8" y1="${g.y}" x2="${W() - MR}" y2="${g.y}"/>`;
        out += `<text class="nom-groupe" x="10" y="${g.y + Math.min(g.h / 2, 16) + 4}" font-size="11.5">${esc(g.nom.slice(0, 20))}</text>`;
      });
    }
    if (!evs.length) out += `<text x="${W() / 2}" y="${Y0 + 16}" font-size="13" text-anchor="middle" class="vide">Aucun événement ne correspond aux filtres.</text>`;

    // événements
    for (const it of items) {
      const yy = it.y;
      const c = COULEURS_EV[it.type];
      const titre = esc(it.ev.titre);
      const info = esc(it.ev.debut.label || '');
      const sel = f.selection === it.ev.id ? ' selectionne' : '';
      if (it.type === 'periode') {
        const w = Math.max(it.x2 - it.x1, 10);
        if (estEnCours(it.ev)) {
          // en cours : barre jusqu'à aujourd'hui, extrémité droite en fondu + flèche
          out += `<rect class="ev-item${sel}" data-ev="${it.ev.id}" x="${it.x1}" y="${yy}" width="${w}" height="14" rx="7" fill="url(#grad-en-cours)" opacity="0.85"><title>${titre} — en cours depuis ${info || fmtJoli(it.ev.debut.borneInf)}</title></rect>
                  <path class="fleche-en-cours" d="M${it.x1 + w + 2} ${yy + 2} l6 5 l-6 5" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>`;
        } else {
          out += `<rect class="ev-item${sel}" data-ev="${it.ev.id}" x="${it.x1}" y="${yy}" width="${w}" height="14" rx="7" fill="${c}" opacity="0.85"><title>${titre}</title></rect>`;
        }
        out += it.inside
          ? `<text class="ev-label-in" x="${(it.x1 + it.x2) / 2}" y="${yy + 10.5}" font-size="10.5" text-anchor="middle">${titre}</text>`
          : `<text class="ev-item ev-label" data-ev="${it.ev.id}" x="${it.x2 + (estEnCours(it.ev) ? 14 : 7)}" y="${yy + 10.5}" font-size="10.5">${titre}</text>`;
      } else if (it.type === 'exacte') {
        out += `<circle class="ev-item${sel}" data-ev="${it.ev.id}" cx="${it.x1}" cy="${yy + 7}" r="5.5" fill="${c}" stroke-width="1.5"><title>${titre} — ${info}</title></circle>
                <text class="ev-item ev-label" data-ev="${it.ev.id}" x="${it.x1 + 10}" y="${yy + 10.5}" font-size="10.5">${titre}</text>`;
      } else {
        const op = it.type === 'fourchette' ? 0.16 : 0.26;
        out += `<rect class="ev-item${sel}" data-ev="${it.ev.id}" x="${it.x1}" y="${yy}" width="${Math.max(it.x2 - it.x1, 12)}" height="14" rx="4" fill="${c}" opacity="${op}" stroke="${c}" stroke-opacity="0.55" stroke-width="1"><title>${titre} — ${info}</title></rect>
                <circle class="ev-item" data-ev="${it.ev.id}" cx="${it.x1}" cy="${yy + 7}" r="4" fill="${c}" stroke-width="1"><title>${titre} — ${info}</title></circle>`;
        out += it.inside
          ? `<text class="ev-label" x="${(it.x1 + it.x2) / 2}" y="${yy + 10.5}" font-size="10.5" text-anchor="middle" pointer-events="none">${titre}</text>`
          : `<text class="ev-item ev-label" data-ev="${it.ev.id}" x="${it.x2 + 7}" y="${yy + 10.5}" font-size="10.5">${titre}</text>`;
      }
      if (it.ev.aAborder) out += `<text x="${it.x1 - 4}" y="${yy + 2}" font-size="10" text-anchor="end" class="epingle">📌</text>`;
    }

    // courbe des émotions (intensité au fil du temps) + humeur du jour
    if (COURBE_H) {
      const y0 = yCourbe0, h = COURBE_H - 20;
      const yv = (v) => y0 + 16 + h - (v / 10) * h;
      out += `<rect class="fond-courbe" x="${ML()}" y="${y0}" width="${W() - ML() - MR}" height="${COURBE_H}" rx="8"/>
              <clipPath id="clip-courbe"><rect x="${ML()}" y="${y0}" width="${W() - ML() - MR}" height="${COURBE_H}"/></clipPath>`;
      for (const v of [0, 5, 10]) out += `<text x="${ML() - 6}" y="${yv(v) + 3}" font-size="9" text-anchor="end">${v}</text><line class="grille-courbe" x1="${ML()}" y1="${yv(v)}" x2="${W() - MR}" y2="${yv(v)}"/>`;
      out += '<g clip-path="url(#clip-courbe)">';
      const emos = f.courbeEmotion ? [f.courbeEmotion] : toutesEmotions().slice(0, 5);
      const legende = [];
      emos.forEach((nom, i) => {
        const pts = connusEv.flatMap(ev => (ev.emotions || []).filter(e => e.nom.toLowerCase() === nom.toLowerCase())
          .map(e => { const s = evSpan(ev); return { t: (s.inf + s.sup) / 2, v: e.intensite, ev }; }))
          .sort((a, b) => a.t - b.t);
        if (!pts.length) return;
        const c = COULEURS_COURBES[i % COULEURS_COURBES.length];
        legende.push([nom, c]);
        out += `<polyline class="courbe" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" points="${pts.map(p => `${x(p.t)},${yv(p.v)}`).join(' ')}"/>`;
        for (const p of pts) out += `<circle class="ev-item point-courbe" data-ev="${p.ev.id}" cx="${x(p.t)}" cy="${yv(p.v)}" r="3.5" fill="${c}"><title>${esc(nom)} ${p.v}/10 — ${esc(p.ev.titre)}</title></circle>`;
      });
      if (f.courbeHumeur && state.journal.humeurs.length) {
        const pts = [...state.journal.humeurs].sort((a, b) => a.date.localeCompare(b.date)).map(hm => ({ t: parseISO(hm.date) + 43200000, v: hm.note, hm }));
        legende.push(['humeur du jour', 'var(--attenue)']);
        out += `<polyline class="courbe-humeur" fill="none" stroke-width="1.5" stroke-dasharray="4 3" points="${pts.map(p => `${x(p.t)},${yv(p.v)}`).join(' ')}"/>`;
        for (const p of pts) out += `<circle class="point-humeur" cx="${x(p.t)}" cy="${yv(p.v)}" r="2.5"><title>${fmtJoli(p.hm.date)} : humeur ${p.v}/10${p.hm.mot ? ' — ' + esc(p.hm.mot) : ''}</title></circle>`;
      }
      out += '</g>';
      let lx = ML() + 10;
      for (const [nom, c] of legende) {
        out += `<circle cx="${lx}" cy="${y0 + 11}" r="4" style="fill:${c}"/><text x="${lx + 8}" y="${y0 + 14}" font-size="10.5">${esc(nom)}</text>`;
        lx += nom.length * 6 + 28;
      }
      if (!legende.length) out += `<text x="${ML() + 10}" y="${y0 + 14}" font-size="10.5">Aucune émotion notée sur les événements affichés.</text>`;
    }

    // zone dates inconnues (bande compacte en bas)
    if (inconnus.length) {
      const zy = yInconnus;
      out += `<rect class="zone-inconnue" x="${ML()}" y="${zy}" width="${W() - ML() - MR}" height="${zoneInconnueH - 12}" stroke-dasharray="4 3" rx="6"/>
              <text x="${ML() + 8}" y="${zy + 15}" font-size="10" font-style="italic">date inconnue</text>`;
      const dispo = Math.max(W() - ML() - MR - 100, 80);
      const esp = Math.min(170, dispo / inconnus.length);
      inconnus.forEach((ev, i) => {
        const cx = ML() + 100 + esp * i + esp / 2;
        const sel = f.selection === ev.id ? ' selectionne' : '';
        out += `<circle class="ev-item${sel}" data-ev="${ev.id}" cx="${cx}" cy="${zy + 26}" r="5" fill="#98a2b3" stroke-width="1.2"><title>${esc(ev.titre)}</title></circle>
                <text class="ev-item ev-label" data-ev="${ev.id}" x="${cx + 9}" y="${zy + 30}" font-size="10.5">${esc(ev.titre.slice(0, Math.max(6, Math.floor((esp - 20) / 6))))}</text>`;
      });
    }
    svg.innerHTML = out;
  }
  f.redessiner = dessiner;
  state.majVue = () => { remplirSelects(); dessiner(); renderChapitres(); };
  dessiner();
  renderChapitres();

  // ---- interactions
  svg.addEventListener('click', (e) => {
    if (glisse.aBouge) return;
    const ev = trouverEv(e.target.dataset?.ev);
    if (ev) return ouvrirEditeur(ev);
    const chap = e.target.dataset?.chap;
    if (chap) editerChapitre(chap);
  });
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = svg.getBoundingClientRect();
    zoomer(e.deltaY > 0 ? 1.25 : 0.8, invx((e.clientX - rect.left) * (W() / rect.width)));
  }, { passive: false });
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    glisse.actif = { x: e.clientX, t0: f.t0, t1: f.t1, largeur: W() - ML() - MR, id: e.pointerId };
    glisse.aBouge = false;
  });

  function zoomer(facteur, center = (f.t0 + f.t1) / 2) {
    const minSpan = 30 * 86400000, maxSpan = 120 * 365 * 86400000;
    let n0 = center - (center - f.t0) * facteur, n1 = center + (f.t1 - center) * facteur;
    if (n1 - n0 < minSpan) { const m = (n0 + n1) / 2; n0 = m - minSpan / 2; n1 = m + minSpan / 2; }
    if (n1 - n0 > maxSpan) { const m = (n0 + n1) / 2; n0 = m - maxSpan / 2; n1 = m + maxSpan / 2; }
    f.t0 = n0; f.t1 = n1; dessiner();
  }
  $('z-in').addEventListener('click', () => zoomer(0.7));
  $('z-out').addEventListener('click', () => zoomer(1.4));
  $('z-all').addEventListener('click', () => { cadrerFrise(); dessiner(); });

  for (const [id, key] of CHAMPS) $(id).addEventListener('input', (e) => { f[key] = e.target.value; dessiner(); });
  $('f-reset').addEventListener('click', () => { for (const [, key] of CHAMPS) f[key] = ''; renderFrise(); });
  app.querySelectorAll('[data-dispo]').forEach(b => b.addEventListener('click', () => {
    f.disposition = b.dataset.dispo;
    app.querySelectorAll('[data-dispo]').forEach(x => { x.classList.toggle('actif', x === b); x.setAttribute('aria-checked', x === b); });
    dessiner();
  }));
  $('f-courbe').addEventListener('change', (e) => {
    f.courbe = e.target.checked;
    $('f-courbe-emo').hidden = !f.courbe; $('f-courbe-hum-l').hidden = !f.courbe;
    dessiner();
  });
  $('f-courbe-emo').addEventListener('input', (e) => { f.courbeEmotion = e.target.value; dessiner(); });
  $('f-courbe-hum').addEventListener('change', (e) => { f.courbeHumeur = e.target.checked; dessiner(); });
}

// glisser-déplacer (souris, doigt, stylet) : écouteurs posés une seule fois
const glisse = { actif: null, aBouge: false };
window.addEventListener('pointermove', (e) => {
  const d = glisse.actif;
  if (!d || e.pointerId !== d.id) return;
  const dx = e.clientX - d.x;
  if (!glisse.aBouge && Math.abs(dx) > 4) {
    glisse.aBouge = true;
    const svg = document.getElementById('frise-svg');
    svg?.classList.add('glisse');
    try { svg?.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
  }
  if (!glisse.aBouge) return;
  const dms = -dx / d.largeur * (d.t1 - d.t0);
  state.frise.t0 = d.t0 + dms; state.frise.t1 = d.t1 + dms;
  state.frise.redessiner?.();
});
const finGlisse = () => {
  glisse.actif = null;
  document.getElementById('frise-svg')?.classList.remove('glisse');
  setTimeout(() => { glisse.aBouge = false; }, 0);
};
window.addEventListener('pointerup', finGlisse);
window.addEventListener('pointercancel', finGlisse);
window.addEventListener('resize', () => { if (state.vue === 'frise') state.frise.redessiner?.(); });

// ---------- chapitres de vie ----------
let chapitreEdite = null;
function editerChapitre(id) {
  chapitreEdite = id;
  renderChapitres();
  const p = document.getElementById('panneau-chapitres');
  p?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  p?.querySelector('#ch-nom')?.focus();
}
function renderChapitres() {
  const el = document.getElementById('panneau-chapitres');
  if (!el) return;
  const chs = [...state.journal.chapitres].sort((a, b) => (a.debut || '').localeCompare(b.debut || ''));
  const c = chs.find(x => x.id === chapitreEdite) || null;
  const coulDefaut = COULEURS_CHAPITRES[chs.length % COULEURS_CHAPITRES.length];
  el.innerHTML = `
    <div class="entete-vue"><h3 style="margin:0">Chapitres de vie</h3>
      <span class="muted">De grandes périodes (enfance, études, un lieu, une relation) affichées en fond de frise.</span></div>
    <div class="liste-chapitres">
      ${chs.map(x => `<button type="button" class="chip-chapitre ${x.id === chapitreEdite ? 'actif' : ''}" data-id="${x.id}" style="--c:${x.couleur}">
        <i></i>${esc(x.nom)} <span class="muted">${anneeCourte(x.debut)}–${anneeCourte(x.fin) || 'auj.'}</span></button>`).join('') || '<span class="muted">Aucun chapitre pour l’instant.</span>'}
    </div>
    <form id="form-chapitre" class="ligne form-chapitre" autocomplete="off">
      <div style="flex:2"><label for="ch-nom">${c ? 'Modifier le chapitre' : 'Nouveau chapitre'}</label><input type="text" id="ch-nom" placeholder="ex. : Années collège, Vie à Paris…" value="${esc(c?.nom || '')}"></div>
      <div><label for="ch-debut">Début</label><input type="text" id="ch-debut" placeholder="2008 ou 2008-09" value="${esc(c?.debut || '')}"></div>
      <div><label for="ch-fin">Fin</label><input type="text" id="ch-fin" placeholder="vide = en cours" value="${esc(c?.fin || '')}"></div>
      <div style="flex:0 0 auto;min-width:0"><label>Couleur</label><div class="palette">
        ${COULEURS_CHAPITRES.map(col => `<label><input type="radio" name="ch-coul" value="${col}" ${(c?.couleur || coulDefaut) === col ? 'checked' : ''}><span style="background:${col}"></span></label>`).join('')}
      </div></div>
      <div class="boutons" style="flex:0 0 auto;min-width:0;margin-top:0;align-self:flex-end">
        <button class="action" type="submit">${c ? 'Enregistrer' : '+ Ajouter'}</button>
        ${c ? '<button class="action secondaire" type="button" id="ch-annuler">Annuler</button><button class="action danger petit" type="button" id="ch-suppr">Supprimer</button>' : ''}
      </div>
    </form>
    <p class="msg-erreur" id="ch-msg"></p>`;
  el.querySelectorAll('.chip-chapitre').forEach(b => b.addEventListener('click', () => editerChapitre(b.dataset.id)));
  el.querySelector('#form-chapitre').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = el.querySelector('#ch-msg');
    const nom = el.querySelector('#ch-nom').value.trim();
    const debut = lireDateSouple(el.querySelector('#ch-debut').value, false);
    const finSaisie = el.querySelector('#ch-fin').value.trim();
    const fin = finSaisie ? lireDateSouple(finSaisie, true) : '';
    if (!nom) { msg.textContent = 'Donnez un nom au chapitre.'; return; }
    if (!debut || (finSaisie && !fin)) { msg.textContent = 'Dates attendues : une année (2008), un mois (2008-09) ou une date (2008-09-01).'; return; }
    if (fin && fin < debut) { msg.textContent = 'La fin est avant le début.'; return; }
    const data = { nom, debut, fin, couleur: el.querySelector('[name="ch-coul"]:checked')?.value || coulDefaut };
    if (c) await api('PUT', '/api/chapitres/' + c.id, data); else await api('POST', '/api/chapitres', data);
    await reload();
    chapitreEdite = null;
    renderChapitres(); state.frise.redessiner?.();
    toast(c ? 'Chapitre modifié' : `Chapitre « ${nom} » ajouté`);
  });
  el.querySelector('#ch-annuler')?.addEventListener('click', () => { chapitreEdite = null; renderChapitres(); });
  el.querySelector('#ch-suppr')?.addEventListener('click', async () => {
    if (!confirm(`Supprimer le chapitre « ${c.nom} » ? Les événements ne sont pas touchés.`)) return;
    await api('DELETE', '/api/chapitres/' + c.id);
    await reload();
    chapitreEdite = null;
    renderChapitres(); state.frise.redessiner?.();
    toast('Chapitre supprimé', { label: 'Annuler', fn: async () => { await api('POST', '/api/chapitres', c); await reload(); renderChapitres(); state.frise.redessiner?.(); } });
  });
}
