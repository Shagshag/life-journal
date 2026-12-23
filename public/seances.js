/* mes-evenements — séances : ordre du jour, depuis la dernière séance,
   compte rendu après la séance, historique, impression. */
'use strict';

function seancesTriees() { return [...state.journal.seances].sort((a, b) => (b.date || '').localeCompare(a.date || '')); }
function derniereSeance() { return seancesTriees().find(s => s.date && s.date <= aujourdhui()) || null; }
function ordreDuJour() {
  return state.journal.events.filter(e => e.aAborder)
    .sort((a, b) => (a.aAborderOrdre ?? 1e9) - (b.aAborderOrdre ?? 1e9) || (a.aAborderDepuis || '').localeCompare(b.aAborderDepuis || ''));
}
// événements ajoutés au journal (ou datés) depuis la dernière séance
function nouveauxDepuis(dateIso) {
  if (!dateIso) return [];
  return state.journal.events.filter(e => (e.creeLe && e.creeLe.slice(0, 10) > dateIso) || (e.debut?.borneInf && e.debut.borneInf > dateIso))
    .sort(parChrono);
}
function joursEntre(a, b) { return Math.round((parseISO(b) - parseISO(a)) / 86400000); }
function dateEnClair(iso) {
  if (!iso) return '';
  const n = joursEntre(aujourdhui(), iso);
  const rel = n === 0 ? 'aujourd’hui' : n === 1 ? 'demain' : n === -1 ? 'hier' : n > 0 ? `dans ${n} jours` : `il y a ${-n} jours`;
  return `${fmtJoli(iso)} (${rel})`;
}
async function enregistrerEv(ev) { await api('PUT', '/api/events/' + ev.id, ev); }

RENDUS.seances = renderSeances;
function renderSeances() {
  const r = state.journal.reglages;
  const derniere = derniereSeance();
  const odj = ordreDuJour();
  const nouveaux = nouveauxDepuis(derniere?.date).filter(e => !e.aAborder);
  const hum = derniere ? graphiqueHumeur(0, derniere.date) : graphiqueHumeur(30);

  app.innerHTML = `
  <div class="entete-vue"><h2>Séances</h2>
    <button class="action" id="btn-cr">📝 Compte rendu d’une séance</button></div>

  <div class="grille-seance">
    <div>
      <div class="panneau">
        <div class="entete-vue">
          <h3 class="titre-carte" style="margin-right:auto">Prochaine séance</h3>
          <input type="date" id="prochaine" value="${esc(r.prochaineSeance || '')}" aria-label="Date de la prochaine séance" style="width:auto">
        </div>
        <p class="muted" style="margin:4px 0 0">${r.prochaineSeance ? dateEnClair(r.prochaineSeance) : 'Indiquez la date pour la voir ici et sur l’impression.'}</p>

        <h3>Ordre du jour <span class="muted">(${odj.length})</span></h3>
        <div id="odj">${odj.length ? odj.map((e, i) => `
          <div class="ligne-odj" data-ev="${e.id}">
            <span class="num">${i + 1}</span>
            <div class="odj-corps"><a class="lien-ev" data-ev="${e.id}" tabindex="0">${esc(e.titre)}</a>
              <div class="muted">${esc(evSpan(e).connu ? (e.debut.label || fmtJoli(e.debut.borneInf)) : 'date inconnue')}${(e.emotions || []).length ? ' · ' + e.emotions.map(x => esc(x.nom)).join(', ') : ''}${e.type === 'pensee' ? ' · pensée' : ''}</div></div>
            <button class="bouton-icone" data-monter="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Monter" title="Monter">↑</button>
            <button class="bouton-icone" data-descendre="${i}" ${i === odj.length - 1 ? 'disabled' : ''} aria-label="Descendre" title="Descendre">↓</button>
            <button class="bouton-icone" data-retirer="${e.id}" aria-label="Retirer de l’ordre du jour" title="Retirer">✕</button>
          </div>`).join('') : '<p class="muted">Rien pour l’instant. Cochez « À aborder lors de la prochaine séance » dans un événement, ou ajoutez-en un ci-dessous.</p>'}
        </div>
        <div class="ajout-odj">
          <input type="text" id="odj-ajout" list="dl-evenements" placeholder="Ajouter un événement du journal à l’ordre du jour…" autocomplete="off">
          <datalist id="dl-evenements">${state.journal.events.filter(e => !e.aAborder).map(e => `<option value="${esc(e.titre)}"></option>`).join('')}</datalist>
        </div>
        <div class="boutons">
          <button class="action secondaire" id="btn-imprimer">🖨 Imprimer / PDF</button>
          <button class="action secondaire" id="btn-copier">Copier le texte</button>
        </div>
      </div>
    </div>

    <div>
      <div class="panneau">
        <h3 class="titre-carte">Depuis la dernière séance</h3>
        <p class="muted" style="margin-top:4px">${derniere ? 'Dernière séance : ' + dateEnClair(derniere.date) : 'Aucune séance enregistrée : voici les 30 derniers jours.'}</p>
        ${derniere?.pistes ? `<div class="pistes"><b>Pistes à travailler</b><p>${esc(derniere.pistes).replace(/\n/g, '<br>')}</p></div>` : ''}
        <div class="entete-vue" style="margin-top:12px"><b style="font-size:13px">Humeur</b>
          <span class="muted">${hum.moyenne ? `moyenne ${hum.moyenne.toFixed(1)}/10 sur ${hum.compte} jour(s)` : 'pas encore notée'}</span></div>
        ${hum.svg}
        ${derniere ? `<h3>Nouveaux dans le journal <span class="muted">(${nouveaux.length})</span></h3>
          ${nouveaux.length ? nouveaux.map(e => `<div class="ligne-nouveau"><a class="lien-ev" data-ev="${e.id}" tabindex="0">${esc(e.titre)}</a>
            <button class="action secondaire petit" data-ajouter="${e.id}">+ ordre du jour</button></div>`).join('') : '<p class="muted">Rien de nouveau.</p>'}` : ''}
      </div>
    </div>
  </div>

  <div id="zone-cr"></div>

  <div class="entete-vue"><h3>Historique <span class="muted">(${state.journal.seances.length})</span></h3></div>
  <div id="historique">${seancesTriees().map(carteSeance).join('') || '<p class="muted">Aucune séance enregistrée. Après votre prochaine séance, cliquez sur « Compte rendu ».</p>'}</div>`;

  const $ = (id) => document.getElementById(id);
  state.majVue = renderSeances;

  $('prochaine').addEventListener('change', async (e) => {
    await api('PUT', '/api/reglages', { prochaineSeance: e.target.value });
    await reload(); renderSeances();
  });

  // ordre du jour : réordonner, retirer, ajouter
  const deplacer = async (i, j) => {
    const l = ordreDuJour();
    [l[i], l[j]] = [l[j], l[i]];
    await Promise.all(l.map((e, k) => e.aAborderOrdre === k ? null : enregistrerEv({ ...e, aAborderOrdre: k })));
    await reload(); renderSeances();
  };
  app.querySelectorAll('[data-monter]').forEach(b => b.addEventListener('click', () => deplacer(+b.dataset.monter, +b.dataset.monter - 1)));
  app.querySelectorAll('[data-descendre]').forEach(b => b.addEventListener('click', () => deplacer(+b.dataset.descendre, +b.dataset.descendre + 1)));
  app.querySelectorAll('[data-retirer]').forEach(b => b.addEventListener('click', async () => {
    const e = trouverEv(b.dataset.retirer);
    await enregistrerEv({ ...e, aAborder: false });
    await reload(); renderSeances();
    toast('Retiré de l’ordre du jour', { label: 'Annuler', fn: async () => { await enregistrerEv(e); await reload(); renderSeances(); } });
  }));
  const ajouter = async (e) => {
    await enregistrerEv({ ...e, aAborder: true, aAborderDepuis: new Date().toISOString(), aAborderOrdre: null }); // sans rang : va en fin de liste
    await reload(); renderSeances();
  };
  app.querySelectorAll('[data-ajouter]').forEach(b => b.addEventListener('click', () => ajouter(trouverEv(b.dataset.ajouter))));
  $('odj-ajout').addEventListener('change', (e) => {
    const ev = state.journal.events.find(x => x.titre === e.target.value && !x.aAborder);
    if (ev) ajouter(ev);
  });
  $('odj-ajout').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = e.target.value.trim().toLowerCase();
    const ev = state.journal.events.find(x => !x.aAborder && x.titre.toLowerCase() === v)
      || state.journal.events.find(x => !x.aAborder && x.titre.toLowerCase().includes(v));
    if (ev) ajouter(ev); else toast('Aucun événement ne correspond');
  });

  app.querySelectorAll('a.lien-ev').forEach(a => {
    const ouvrir = () => { const ev = trouverEv(a.dataset.ev); if (ev) ouvrirEditeur(ev); };
    a.addEventListener('click', ouvrir);
    a.addEventListener('keydown', (e) => { if (e.key === 'Enter') ouvrir(); });
  });
  $('btn-imprimer').addEventListener('click', () => imprimer(htmlPreparation()));
  $('btn-copier').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(textePreparation()); toast('Préparation copiée dans le presse-papiers'); }
    catch { toast('Copie impossible dans ce navigateur'); }
  });
  $('btn-cr').addEventListener('click', () => formCompteRendu(null));
  app.querySelectorAll('[data-modifier-seance]').forEach(b => b.addEventListener('click', () => formCompteRendu(b.dataset.modifierSeance)));
  app.querySelectorAll('[data-suppr-seance]').forEach(b => b.addEventListener('click', async () => {
    const s = state.journal.seances.find(x => x.id === b.dataset.supprSeance);
    if (!confirm(`Supprimer le compte rendu du ${fmtJoli(s.date)} ?`)) return;
    await api('DELETE', '/api/seances/' + s.id);
    await reload(); renderSeances();
    toast('Séance supprimée', { label: 'Annuler', fn: async () => { await api('POST', '/api/seances', s); await reload(); renderSeances(); } });
  }));
}

function carteSeance(s) {
  const evs = (s.evenements || []).map(trouverEv).filter(Boolean);
  const bloc = (titre, txt) => txt ? `<div class="bloc-cr"><b>${titre}</b><p>${esc(txt).replace(/\n/g, '<br>')}</p></div>` : '';
  return `<div class="panneau carte-seance">
    <div class="entete-vue"><h3 style="margin:0">Séance du ${fmtJoli(s.date)}</h3>
      ${s.humeurApres ? `<span class="muted">humeur après : ${s.humeurApres}/10</span>` : ''}
      <button class="action secondaire petit" data-modifier-seance="${s.id}">Modifier</button>
      <button class="bouton-icone" data-suppr-seance="${s.id}" aria-label="Supprimer" title="Supprimer">🗑</button></div>
    ${evs.length ? `<div class="chips" style="margin-top:8px">${evs.map(e => `<a class="chip tag-famille lien-ev" data-ev="${e.id}" tabindex="0">${esc(e.titre)}</a>`).join('')}</div>` : ''}
    <div class="grille-cr">${bloc('Ce qui a été dit', s.notes)}${bloc('Ce que j’ai compris', s.compris)}${bloc('Pistes à travailler', s.pistes)}</div>
  </div>`;
}

function formCompteRendu(id) {
  const s = id ? state.journal.seances.find(x => x.id === id) : null;
  const r = state.journal.reglages;
  const odj = s ? (s.evenements || []).map(trouverEv).filter(Boolean) : ordreDuJour();
  const dateDefaut = s?.date || (r.prochaineSeance && r.prochaineSeance <= aujourdhui() ? r.prochaineSeance : aujourdhui());
  const zone = document.getElementById('zone-cr');
  zone.innerHTML = `
  <form class="panneau form-cr" id="form-cr" autocomplete="off">
    <div class="entete-vue"><h3 class="titre-carte" style="margin-right:auto">${s ? 'Modifier le compte rendu' : 'Compte rendu de séance'}</h3>
      <label style="margin:0">Date</label><input type="date" id="cr-date" value="${esc(dateDefaut)}" required style="width:auto"></div>
    ${odj.length ? `<label>${s ? 'Événements abordés' : 'Événements abordés (décochez ceux qui restent pour la prochaine fois)'}</label>
      <div class="chips">${odj.map(e => `<label class="choix-pers"><input type="checkbox" name="cr-ev" value="${e.id}" checked><span>${esc(e.titre)}</span></label>`).join('')}</div>` : ''}
    <div class="grille-cr">
      <div><label for="cr-notes">Ce qui a été dit</label><textarea id="cr-notes" placeholder="Les sujets, les réactions, les mots importants…">${esc(s?.notes || '')}</textarea></div>
      <div><label for="cr-compris">Ce que j’ai compris</label><textarea id="cr-compris" placeholder="Prises de conscience, liens faits pendant la séance…">${esc(s?.compris || '')}</textarea></div>
      <div><label for="cr-pistes">Pistes à travailler d’ici la prochaine fois</label><textarea id="cr-pistes" placeholder="Exercices, choses à observer, questions à creuser…">${esc(s?.pistes || '')}</textarea></div>
    </div>
    <div class="ligne">
      <div><label>Humeur en sortant : <b id="cr-hum-val">${s?.humeurApres || '—'}</b>/10</label>
        <input type="range" id="cr-hum" min="1" max="10" value="${s?.humeurApres || 5}" style="width:100%"></div>
      ${s ? '' : `<div><label for="cr-prochaine">Prochaine séance le</label><input type="date" id="cr-prochaine"></div>`}
    </div>
    <div class="boutons">
      <button class="action" type="submit">Enregistrer le compte rendu</button>
      <button class="action secondaire" type="button" id="cr-annuler">Annuler</button>
    </div>
  </form>`;
  let humTouche = !!s?.humeurApres;
  const range = zone.querySelector('#cr-hum');
  range.addEventListener('input', () => { humTouche = true; zone.querySelector('#cr-hum-val').textContent = range.value; });
  zone.querySelector('#cr-annuler').addEventListener('click', () => { zone.innerHTML = ''; });
  zone.scrollIntoView({ behavior: 'smooth', block: 'start' });
  zone.querySelector('#cr-notes').focus({ preventScroll: true });
  zone.querySelector('#form-cr').addEventListener('submit', async (e) => {
    e.preventDefault();
    const coches = [...zone.querySelectorAll('[name="cr-ev"]:checked')].map(c => c.value);
    const data = {
      date: zone.querySelector('#cr-date').value || aujourdhui(),
      notes: zone.querySelector('#cr-notes').value.trim(),
      compris: zone.querySelector('#cr-compris').value.trim(),
      pistes: zone.querySelector('#cr-pistes').value.trim(),
      humeurApres: humTouche ? Number(range.value) : null,
      evenements: coches,
    };
    if (s) await api('PUT', '/api/seances/' + s.id, { ...s, ...data });
    else {
      await api('POST', '/api/seances', data);
      // les événements abordés quittent l'ordre du jour ; les autres restent pour la prochaine fois
      for (const id2 of coches) { const ev = trouverEv(id2); if (ev?.aAborder) await enregistrerEv({ ...ev, aAborder: false, aAborderOrdre: null }); }
      const proch = zone.querySelector('#cr-prochaine').value;
      await api('PUT', '/api/reglages', { prochaineSeance: proch || '' });
    }
    await reload();
    renderSeances();
    toast(s ? 'Compte rendu modifié' : 'Compte rendu enregistré');
  });
}

// ---------- préparation : texte et impression ----------
function textePreparation() {
  const r = state.journal.reglages;
  const derniere = derniereSeance();
  const l = [`PRÉPARATION DE SÉANCE${r.prochaineSeance ? ' — ' + fmtJoli(r.prochaineSeance) : ''}`, ''];
  if (derniere?.pistes) l.push('Pistes de la dernière séance (' + fmtJoli(derniere.date) + ') :', derniere.pistes, '');
  const hum = derniere ? graphiqueHumeur(0, derniere.date) : graphiqueHumeur(30);
  if (hum.moyenne) l.push(`Humeur depuis la dernière séance : ${hum.moyenne.toFixed(1)}/10 en moyenne (${hum.compte} jour(s) notés)`, '');
  l.push('ORDRE DU JOUR');
  l.push(texteSeance(ordreDuJour()).split('\n').slice(3).join('\n'));
  return l.join('\n');
}

function htmlPreparation() {
  const r = state.journal.reglages;
  const derniere = derniereSeance();
  const hum = derniere ? graphiqueHumeur(0, derniere.date) : graphiqueHumeur(30);
  const odj = ordreDuJour();
  const p = (t) => esc(t).replace(/\n/g, '<br>');
  return `
    <h1>Préparation de séance${r.prochaineSeance ? ' — ' + fmtJoli(r.prochaineSeance) : ''}</h1>
    <p class="sous-titre">Journal de vie · imprimé le ${fmtJoli(aujourdhui())}</p>
    ${derniere?.pistes ? `<h2>Pistes de la dernière séance (${fmtJoli(derniere.date)})</h2><p>${p(derniere.pistes)}</p>` : ''}
    ${hum.moyenne ? `<h2>Humeur ${derniere ? 'depuis la dernière séance' : 'des 30 derniers jours'}</h2>
      <p>${hum.moyenne.toFixed(1)}/10 en moyenne, ${hum.compte} jour(s) notés.</p><div class="graphe-imp">${hum.svg}</div>` : ''}
    <h2>Ordre du jour</h2>
    ${odj.length ? odj.map((e, i) => {
      const s = evSpan(e);
      const d = !s.connu ? 'date inconnue' : estPeriode(e) ? `${e.debut.label || fmtJoli(e.debut.borneInf)} → ${finTexte(e)}` : (e.debut.label || fmtJoli(e.debut.valeur || e.debut.borneInf));
      return `<div class="imp-ev"><h3>${i + 1}. ${esc(e.titre)}</h3>
        <p class="meta">${esc(d)}${e.lieu ? ' · ' + esc(e.lieu) : ''}${(e.personnes || []).length ? ' · ' + e.personnes.map(x => esc(persNom(x))).join(', ') : ''}</p>
        ${(e.emotions || []).length ? `<p class="meta">Émotions : ${e.emotions.map(x => `${esc(x.nom)} ${x.intensite}/10`).join(', ')}</p>` : ''}
        ${e.description ? `<p>${p(e.description)}</p>` : ''}
        ${e.tcc?.pensee ? `<p><b>Pensée automatique</b> (${e.tcc.croyance} %) : ${p(e.tcc.pensee)}</p>` : ''}
        ${(e.tcc?.pieges || []).length ? `<p><b>Pièges</b> : ${e.tcc.pieges.map(k => esc(PIEGE_LIBELLE[k] || k)).join(', ')}</p>` : ''}
        ${e.tcc?.alternative ? `<p><b>Pensée alternative</b> : ${p(e.tcc.alternative)}</p>` : ''}
        ${e.hypothese ? `<p><b>Hypothèse</b> : ${p(e.hypothese)}</p>` : ''}
        <div class="notes-vides">Notes :</div></div>`;
    }).join('') : '<p>(vide)</p>'}`;
}

function imprimer(html) {
  let zone = document.getElementById('impression');
  if (!zone) { zone = document.createElement('div'); zone.id = 'impression'; document.body.appendChild(zone); }
  zone.innerHTML = html;
  window.print();
}
