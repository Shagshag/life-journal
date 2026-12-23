/* mes-evenements — sessions: agenda, since the last session,
   report after the session, history, printing. */
'use strict';

function sortedSessions() { return [...state.journal.seances].sort((a, b) => (b.date || '').localeCompare(a.date || '')); }
function lastSession() { return sortedSessions().find(s => parseISO(s.date) !== null && s.date <= today()) || null; }
function agenda() {
  return state.journal.events.filter(e => e.aAborder)
    .sort((a, b) => (a.aAborderOrdre ?? 1e9) - (b.aAborderOrdre ?? 1e9) || (a.aAborderDepuis || '').localeCompare(b.aAborderDepuis || ''));
}
// events added to the journal (or dated) since the last session
function newSince(dateIso) {
  if (!dateIso) return [];
  return state.journal.events.filter(e => (e.creeLe && e.creeLe.slice(0, 10) > dateIso) || (e.debut?.borneInf && e.debut.borneInf > dateIso))
    .sort(byChrono);
}
function daysBetween(a, b) {
  const start = parseISO(a), end = parseISO(b);
  return start === null || end === null ? null : Math.round((end - start) / DAY_MS);
}
function describeDate(iso) {
  if (!iso) return '';
  const pretty = fmtPretty(iso);
  const n = daysBetween(today(), iso);
  if (n === null) return pretty || iso;
  const rel = n === 0 ? translate('aujourd’hui') : n === 1 ? translate('demain') : n === -1 ? translate('hier') : n > 0 ? translate('dans {{n}} jours', { n }) : translate('il y a {{n}} jours', { n: -n });
  return `${pretty} (${rel})`;
}
async function saveEvent(ev) { await api('PUT', '/api/events/' + ev.id, ev); }
function revisionMap(items) {
  return Object.fromEntries(items.map((item) => [item.id, item.modifieLe || '-']));
}
function reorderPayload(items) {
  return { ids: items.map((item) => item.id), bases: revisionMap(items) };
}
function sessionReportPayload(data, discussedEvents, nextSession) {
  return { ...data, id: data.id || newEntityId('seances'), prochaineSeance: nextSession, bases: revisionMap(discussedEvents) };
}

RENDERERS.seances = renderSessions;
function renderSessions() {
  const r = state.journal.reglages;
  const last = lastSession();
  const agendaItems = agenda();
  const freshEvents = newSince(last?.date).filter(e => !e.aAborder);
  const mood = last ? moodChart(0, last.date) : moodChart(30);

  app.innerHTML = `
  <div class="entete-vue"><h2>${esc(translate('Séances'))}</h2>
    <button class="action" id="btn-cr">📝 ${esc(translate('Compte rendu d’une séance'))}</button></div>

  <div class="grille-seance">
    <div>
      <div class="panneau">
        <div class="entete-vue">
          <h3 class="titre-carte" style="margin-right:auto">${esc(translate('Prochaine séance'))}</h3>
          <input type="date" id="prochaine" value="${esc(r.prochaineSeance || '')}" aria-label="${esc(translate('Date de la prochaine séance'))}" style="width:auto">
        </div>
        <p class="muted" style="margin:4px 0 0">${r.prochaineSeance ? describeDate(r.prochaineSeance) : esc(translate('Indiquez la date pour la voir ici et sur l’impression.'))}</p>

        <h3>${esc(translate('Ordre du jour'))} <span class="muted">(${agendaItems.length})</span></h3>
        <div id="odj">${agendaItems.length ? agendaItems.map((e, i) => `
          <div class="ligne-odj" data-ev="${e.id}">
            <span class="num">${i + 1}</span>
            <div class="odj-corps"><a class="lien-ev" data-ev="${e.id}" tabindex="0">${esc(e.titre)}</a>
              <div class="muted">${esc(evSpan(e).known ? (e.debut.label || fmtPretty(e.debut.borneInf)) : translate('date inconnue'))}${(e.emotions || []).length ? ' · ' + e.emotions.map(x => esc(x.nom)).join(', ') : ''}${e.type === 'pensee' ? ' · ' + esc(translate('pensée')) : ''}</div></div>
            <button class="bouton-icone" data-monter="${i}" ${i === 0 ? 'disabled' : ''} aria-label="${esc(translate('Monter'))}" title="${esc(translate('Monter'))}">↑</button>
            <button class="bouton-icone" data-descendre="${i}" ${i === agendaItems.length - 1 ? 'disabled' : ''} aria-label="${esc(translate('Descendre'))}" title="${esc(translate('Descendre'))}">↓</button>
            <button class="bouton-icone" data-retirer="${e.id}" aria-label="${esc(translate('Retirer de l’ordre du jour'))}" title="${esc(translate('Retirer'))}">✕</button>
          </div>`).join('') : `<p class="muted">${esc(translate('Rien pour l’instant. Cochez « À aborder lors de la prochaine séance » dans un événement, ou ajoutez-en un ci-dessous.'))}</p>`}
        </div>
        <div class="ajout-odj">
          <input type="text" id="odj-ajout" list="dl-evenements" placeholder="${esc(translate('Ajouter un événement du journal à l’ordre du jour…'))}" autocomplete="off">
          <datalist id="dl-evenements">${state.journal.events.filter(e => !e.aAborder).map(e => `<option value="${esc(e.titre)}"></option>`).join('')}</datalist>
        </div>
        <div class="boutons">
          <button class="action secondaire" id="btn-imprimer">🖨 ${esc(translate('Imprimer / PDF'))}</button>
          <button class="action secondaire" id="btn-copier">${esc(translate('Copier le texte'))}</button>
        </div>
      </div>
    </div>

    <div>
      <div class="panneau">
        <h3 class="titre-carte">${esc(translate('Depuis la dernière séance'))}</h3>
        <p class="muted" style="margin-top:4px">${last ? esc(translate('Dernière séance : ')) + describeDate(last.date) : esc(translate('Aucune séance enregistrée : voici les 30 derniers jours.'))}</p>
        ${last?.pistes ? `<div class="pistes"><b>${esc(translate('Pistes à travailler'))}</b><p>${esc(last.pistes).replace(/\n/g, '<br>')}</p></div>` : ''}
        <div class="entete-vue" style="margin-top:12px"><b style="font-size:13px">${esc(translate('Humeur'))}</b>
          <span class="muted">${mood.average ? esc(translate('moyenne {{avg}}/10 sur {{count}} jour(s)', { avg: mood.average.toFixed(1), count: mood.count })) : esc(translate('pas encore notée'))}</span></div>
        ${mood.svg}
        ${last ? `<h3>${esc(translate('Nouveaux dans le journal'))} <span class="muted">(${freshEvents.length})</span></h3>
          ${freshEvents.length ? freshEvents.map(e => `<div class="ligne-nouveau"><a class="lien-ev" data-ev="${e.id}" tabindex="0">${esc(e.titre)}</a>
            <button class="action secondaire petit" data-ajouter="${e.id}">${esc(translate('+ ordre du jour'))}</button></div>`).join('') : `<p class="muted">${esc(translate('Rien de nouveau.'))}</p>`}` : ''}
      </div>
    </div>
  </div>

  <div id="zone-cr"></div>

  <div class="entete-vue"><h3>${esc(translate('Historique'))} <span class="muted">(${state.journal.seances.length})</span></h3></div>
  <div id="historique">${sortedSessions().map(sessionCard).join('') || `<p class="muted">${esc(translate('Aucune séance enregistrée. Après votre prochaine séance, cliquez sur « Compte rendu ».'))}</p>`}</div>`;

  const $ = (id) => document.getElementById(id);
  state.refreshView = renderSessions;

  $('prochaine').addEventListener('change', async (e) => {
    await api('PUT', '/api/reglages', { prochaineSeance: e.target.value });
    await reload(); renderSessions();
  });

  // agenda: reorder, remove, add
  let agendaBusy = false;
  const mutateAgenda = async (operation) => {
    if (agendaBusy) return;
    agendaBusy = true;
    const controls = [...app.querySelectorAll('#odj button, [data-ajouter], #odj-ajout')];
    controls.forEach((control) => { control.disabled = true; });
    try {
      await operation();
      await reload(); renderSessions();
    } catch (err) {
      if (err.status === 409) {
        try { await reload(); renderSessions(); }
        catch { controls.forEach((control) => { control.disabled = false; }); }
      } else controls.forEach((control) => { control.disabled = false; });
      toast(translate('Erreur : {{error}}', { error: err.message }));
    } finally {
      agendaBusy = false;
    }
  };
  const move = async (i, j) => {
    const items = agenda();
    [items[i], items[j]] = [items[j], items[i]];
    await api('POST', '/api/agenda/reorder', reorderPayload(items));
  };
  app.querySelectorAll('[data-monter]').forEach(b => b.addEventListener('click', () => mutateAgenda(() => move(+b.dataset.monter, +b.dataset.monter - 1))));
  app.querySelectorAll('[data-descendre]').forEach(b => b.addEventListener('click', () => mutateAgenda(() => move(+b.dataset.descendre, +b.dataset.descendre + 1))));
  app.querySelectorAll('[data-retirer]').forEach(b => b.addEventListener('click', () => mutateAgenda(async () => {
    const e = findEvent(b.dataset.retirer);
    await saveEvent({ ...e, aAborder: false });
    toast(translate('Retiré de l’ordre du jour'), { label: translate('Annuler'), fn: async () => { await saveEvent(e); await reload(); renderSessions(); } });
  })));
  const add = async (e) => {
    await saveEvent({ ...e, aAborder: true, aAborderDepuis: new Date().toISOString(), aAborderOrdre: null }); // no rank: goes to the end of the list
  };
  app.querySelectorAll('[data-ajouter]').forEach(b => b.addEventListener('click', () => mutateAgenda(() => add(findEvent(b.dataset.ajouter)))));
  $('odj-ajout').addEventListener('change', (e) => {
    const ev = state.journal.events.find(x => x.titre === e.target.value && !x.aAborder);
    if (ev) mutateAgenda(() => add(ev));
  });
  $('odj-ajout').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = e.target.value.trim().toLowerCase();
    const ev = state.journal.events.find(x => !x.aAborder && x.titre.toLowerCase() === v)
      || state.journal.events.find(x => !x.aAborder && x.titre.toLowerCase().includes(v));
    if (ev) mutateAgenda(() => add(ev)); else toast(translate('Aucun événement ne correspond'));
  });

  app.querySelectorAll('a.lien-ev').forEach(a => {
    const open = () => { const ev = findEvent(a.dataset.ev); if (ev) openEditor(ev); };
    a.addEventListener('click', open);
    a.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
  $('btn-imprimer').addEventListener('click', () => printSheet(preparationHtml()));
  $('btn-copier').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(preparationText()); toast(translate('Préparation copiée dans le presse-papiers')); }
    catch { toast(translate('Copie impossible dans ce navigateur')); }
  });
  $('btn-cr').addEventListener('click', () => reportForm(null));
  app.querySelectorAll('[data-modifier-seance]').forEach(b => b.addEventListener('click', () => reportForm(b.dataset.modifierSeance)));
  app.querySelectorAll('[data-suppr-seance]').forEach(b => b.addEventListener('click', async () => {
    const s = state.journal.seances.find(x => x.id === b.dataset.supprSeance);
    if (!confirm(translate('Supprimer le compte rendu du {{date}} ?', { date: fmtPretty(s.date) }))) return;
    await api('DELETE', '/api/seances/' + s.id);
    await reload(); renderSessions();
    toast(translate('Séance supprimée'), { label: translate('Annuler'), fn: async () => { await api('POST', '/api/seances', s); await reload(); renderSessions(); } });
  }));
}

function sessionCard(s) {
  const evs = (s.evenements || []).map(findEvent).filter(Boolean);
  const block = (title, text) => text ? `<div class="bloc-cr"><b>${title}</b><p>${esc(text).replace(/\n/g, '<br>')}</p></div>` : '';
  return `<div class="panneau carte-seance">
    <div class="entete-vue"><h3 style="margin:0">${esc(translate('Séance du'))} ${fmtPretty(s.date)}</h3>
      ${s.humeurApres ? `<span class="muted">${esc(translate('humeur après :'))} ${s.humeurApres}/10</span>` : ''}
      <button class="action secondaire petit" data-modifier-seance="${s.id}">${esc(translate('Modifier'))}</button>
      <button class="bouton-icone" data-suppr-seance="${s.id}" aria-label="${esc(translate('Supprimer'))}" title="${esc(translate('Supprimer'))}">🗑</button></div>
    ${evs.length ? `<div class="chips" style="margin-top:8px">${evs.map(e => `<a class="chip tag-famille lien-ev" data-ev="${e.id}" tabindex="0">${esc(e.titre)}</a>`).join('')}</div>` : ''}
    <div class="grille-cr">${block(esc(translate('Ce qui a été dit')), s.notes)}${block(esc(translate('Ce que j’ai compris')), s.compris)}${block(esc(translate('Pistes à travailler')), s.pistes)}</div>
  </div>`;
}

function reportForm(id) {
  const s = id ? state.journal.seances.find(x => x.id === id) : null;
  const r = state.journal.reglages;
  const agendaItems = s ? (s.evenements || []).map(findEvent).filter(Boolean) : agenda();
  const defaultDate = s?.date || (r.prochaineSeance && r.prochaineSeance <= today() ? r.prochaineSeance : today());
  const zone = document.getElementById('zone-cr');
  zone.innerHTML = `
  <form class="panneau form-cr" id="form-cr" autocomplete="off">
    <div class="entete-vue"><h3 class="titre-carte" style="margin-right:auto">${s ? esc(translate('Modifier le compte rendu')) : esc(translate('Compte rendu de séance'))}</h3>
      <label style="margin:0">${esc(translate('Date'))}</label><input type="date" id="cr-date" value="${esc(defaultDate)}" required style="width:auto"></div>
    ${agendaItems.length ? `<label>${s ? esc(translate('Événements abordés')) : esc(translate('Événements abordés (décochez ceux qui restent pour la prochaine fois)'))}</label>
      <div class="chips">${agendaItems.map(e => `<label class="choix-pers"><input type="checkbox" name="cr-ev" value="${e.id}" checked><span>${esc(e.titre)}</span></label>`).join('')}</div>` : ''}
    <div class="grille-cr">
      <div><label for="cr-notes">${esc(translate('Ce qui a été dit'))}</label><textarea id="cr-notes" placeholder="${esc(translate('Les sujets, les réactions, les mots importants…'))}">${esc(s?.notes || '')}</textarea></div>
      <div><label for="cr-compris">${esc(translate('Ce que j’ai compris'))}</label><textarea id="cr-compris" placeholder="${esc(translate('Prises de conscience, liens faits pendant la séance…'))}">${esc(s?.compris || '')}</textarea></div>
      <div><label for="cr-pistes">${esc(translate('Pistes à travailler d’ici la prochaine fois'))}</label><textarea id="cr-pistes" placeholder="${esc(translate('Exercices, choses à observer, questions à creuser…'))}">${esc(s?.pistes || '')}</textarea></div>
    </div>
    <div class="ligne">
      <div><label>${esc(translate('Humeur en sortant :'))} <b id="cr-hum-val">${s?.humeurApres || '—'}</b>/10</label>
        <input type="range" id="cr-hum" min="1" max="10" value="${s?.humeurApres || 5}" style="width:100%"></div>
      ${s ? '' : `<div><label for="cr-prochaine">${esc(translate('Prochaine séance le'))}</label><input type="date" id="cr-prochaine"></div>`}
    </div>
    <p class="hl-erreur" id="cr-error" role="alert"></p>
    <div class="boutons">
      <button class="action" type="submit">${esc(translate('Enregistrer le compte rendu'))}</button>
      <button class="action secondaire" type="button" id="cr-annuler">${esc(translate('Annuler'))}</button>
    </div>
  </form>`;
  let moodTouched = !!s?.humeurApres;
  const reportId = s?.id || newEntityId('seances');
  let previousNextSession = r.prochaineSeance || '';
  const range = zone.querySelector('#cr-hum');
  range.addEventListener('input', () => { moodTouched = true; zone.querySelector('#cr-hum-val').textContent = range.value; });
  zone.querySelector('#cr-annuler').addEventListener('click', () => { zone.innerHTML = ''; });
  zone.scrollIntoView({ behavior: 'smooth', block: 'start' });
  zone.querySelector('#cr-notes').focus({ preventScroll: true });
  zone.querySelector('#form-cr').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    submit.disabled = true;
    const checkedIds = [...zone.querySelectorAll('[name="cr-ev"]:checked')].map(c => c.value);
    const data = {
      id: reportId,
      date: zone.querySelector('#cr-date').value || today(),
      notes: zone.querySelector('#cr-notes').value.trim(),
      compris: zone.querySelector('#cr-compris').value.trim(),
      pistes: zone.querySelector('#cr-pistes').value.trim(),
      humeurApres: moodTouched ? Number(range.value) : null,
      evenements: checkedIds,
    };
    try {
      if (s) await api('PUT', '/api/seances/' + s.id, { ...s, ...data });
      else {
        const discussed = checkedIds.map(findEvent).filter(Boolean);
        const next = zone.querySelector('#cr-prochaine').value;
        await api('POST', '/api/session-reports', sessionReportPayload({ ...data, baseProchaineSeance: previousNextSession }, discussed, next || ''));
      }
      await reload();
      renderSessions();
      toast(s ? translate('Compte rendu modifié') : translate('Compte rendu enregistré'));
    } catch (err) {
      if (!s && err.status === 409) {
        try {
          await reload();
          previousNextSession = state.journal.reglages.prochaineSeance || '';
        } catch { /* keep the original conflict visible */ }
      }
      zone.querySelector('#cr-error').textContent = translate('Erreur : {{error}}', { error: err.message });
      submit.disabled = false;
    }
  });
}

// ---------- preparation: text and printing ----------
function preparationText() {
  const r = state.journal.reglages;
  const last = lastSession();
  const lines = [translate('PRÉPARATION DE SÉANCE{{date}}', { date: r.prochaineSeance ? ' — ' + fmtPretty(r.prochaineSeance) : '' }), ''];
  if (last?.pistes) lines.push(translate('Pistes de la dernière séance ({{date}}) :', { date: fmtPretty(last.date) }), last.pistes, '');
  const mood = last ? moodChart(0, last.date) : moodChart(30);
  if (mood.average) lines.push(translate('Humeur depuis la dernière séance : {{avg}}/10 en moyenne ({{count}} jour(s) notés)', { avg: mood.average.toFixed(1), count: mood.count }), '');
  lines.push(translate('ORDRE DU JOUR'));
  lines.push(sessionText(agenda()).split('\n').slice(3).join('\n'));
  return lines.join('\n');
}

function preparationHtml() {
  const r = state.journal.reglages;
  const last = lastSession();
  const mood = last ? moodChart(0, last.date) : moodChart(30);
  const agendaItems = agenda();
  const p = (t) => esc(t).replace(/\n/g, '<br>');
  return `
    <h1>${esc(translate('Préparation de séance{{date}}', { date: r.prochaineSeance ? ' — ' + fmtPretty(r.prochaineSeance) : '' }))}</h1>
    <p class="sous-titre">${esc(translate('Journal de vie · imprimé le {{date}}', { date: fmtPretty(today()) }))}</p>
    ${last?.pistes ? `<h2>${esc(translate('Pistes de la dernière séance ({{date}})', { date: fmtPretty(last.date) }))}</h2><p>${p(last.pistes)}</p>` : ''}
    ${mood.average ? `<h2>${esc(translate('Humeur'))} ${last ? esc(translate('depuis la dernière séance')) : esc(translate('des 30 derniers jours'))}</h2>
      <p>${esc(translate('{{avg}}/10 en moyenne, {{count}} jour(s) notés.', { avg: mood.average.toFixed(1), count: mood.count }))}</p><div class="graphe-imp">${mood.svg}</div>` : ''}
    <h2>${esc(translate('Ordre du jour'))}</h2>
    ${agendaItems.length ? agendaItems.map((e, i) => {
      const s = evSpan(e);
      const d = !s.known ? translate('date inconnue') : isPeriod(e) ? `${e.debut.label || fmtPretty(e.debut.borneInf)} → ${endText(e)}` : (e.debut.label || fmtPretty(e.debut.valeur || e.debut.borneInf));
      return `<div class="imp-ev"><h3>${i + 1}. ${esc(e.titre)}</h3>
        <p class="meta">${esc(d)}${e.lieu ? ' · ' + esc(e.lieu) : ''}${(e.personnes || []).length ? ' · ' + e.personnes.map(x => esc(personName(x))).join(', ') : ''}</p>
        ${(e.emotions || []).length ? `<p class="meta">${esc(translate('Émotions :'))} ${e.emotions.map(x => `${esc(x.nom)} ${x.intensite}/10`).join(', ')}</p>` : ''}
        ${e.description ? `<p>${p(e.description)}</p>` : ''}
        ${e.tcc?.pensee ? `<p><b>${esc(translate('Pensée automatique'))}</b> (${e.tcc.croyance} %) : ${p(e.tcc.pensee)}</p>` : ''}
        ${(e.tcc?.pieges || []).length ? `<p><b>${esc(translate('Pièges'))}</b> : ${e.tcc.pieges.map(k => esc(TRAP_LABELS[k] || k)).join(', ')}</p>` : ''}
        ${e.tcc?.alternative ? `<p><b>${esc(translate('Pensée alternative'))}</b> : ${p(e.tcc.alternative)}</p>` : ''}
        ${e.hypothese ? `<p><b>${esc(translate('Hypothèse'))}</b> : ${p(e.hypothese)}</p>` : ''}
        <div class="notes-vides">${esc(translate('Notes :'))}</div></div>`;
    }).join('') : `<p>${esc(translate('(vide)'))}</p>`}`;
}

function printSheet(html) {
  let zone = document.getElementById('impression');
  if (!zone) { zone = document.createElement('div'); zone.id = 'impression'; document.body.appendChild(zone); }
  zone.innerHTML = html;
  window.print();
}
