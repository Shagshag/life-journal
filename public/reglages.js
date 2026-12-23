/* mes-evenements — settings: AI, phone access, backups, writing ideas. */
'use strict';

RENDERERS.reglages = renderSettings;
let codeTimer = null;

function renderSettings() {
  const r = state.journal.reglages;
  const local = state.context.local;
  app.innerHTML = `
  <div class="entete-vue"><h2>Réglages</h2></div>
  ${local ? '' : '<p class="aide" style="margin-bottom:16px">Certains réglages (accès téléphone, clé API, restauration) ne se changent que depuis le PC.</p>'}

  <section class="panneau" id="sec-ia">
    <h3 class="titre-carte">Assistant IA</h3>
    <p class="muted">Dans un événement, le bouton « ✨ Compléter avec l’IA » propose la date, les personnes, les émotions, les tags et le lieu à partir du texte. Il n’efface jamais ce que vous avez déjà rempli.</p>
    <div class="choix-ia" role="radiogroup">
      ${[['off', 'Désactivée', 'Aucun bouton IA.'],
         ['local', 'Locale (Ollama)', 'Le modèle tourne sur ce PC : rien ne sort de la machine.'],
         ['cloud', 'API Claude (cloud)', 'Plus précise, mais le texte de l’événement est envoyé à Anthropic à chaque clic.']]
        .map(([v, t, d]) => `<label class="option-ia ${r.ia.mode === v ? 'actif' : ''}"><input type="radio" name="ia-mode" value="${v}" ${r.ia.mode === v ? 'checked' : ''} ${local ? '' : 'disabled'}>
          <b>${t}</b><span class="muted">${d}</span></label>`).join('')}
    </div>
    <div id="ia-details" class="ia-details"><p class="muted">Vérification…</p></div>
  </section>

  ${local ? `<section class="panneau" id="sec-tel">
    <h3 class="titre-carte">Téléphone</h3>
    <div id="tel-corps"><p class="muted">Chargement…</p></div>
  </section>` : ''}

  <section class="panneau" id="sec-sauv">
    <h3 class="titre-carte">Sauvegardes automatiques</h3>
    <p class="muted">Une copie du journal est faite chaque jour avant la première modification, dans <code>data/sauvegardes/</code>. Les 30 plus récentes sont gardées.</p>
    <div id="sauv-liste"><p class="muted">Chargement…</p></div>
  </section>

  <section class="panneau" id="sec-vous">
    <h3 class="titre-carte">Vous</h3>
    <p class="muted">Votre année de naissance permet à l’assistant IA de dater les souvenirs décrits par un âge (« quand j’avais 8 ans », « au collège »). Elle reste sur ce PC.</p>
    <div class="ligne-emo"><input type="number" id="annee-naissance" min="1900" max="${new Date().getFullYear()}" placeholder="ex. : 1985" value="${esc(r.anneeNaissance ?? '')}" style="max-width:160px" aria-label="Année de naissance">
      <span class="muted" id="annee-msg"></span></div>
  </section>

  <section class="panneau" id="sec-questions">
    <h3 class="titre-carte">Idées d’écriture</h3>
    <p class="muted">Les questions proposées dans « Besoin d’une idée ? » sur la page de saisie. Une par ligne.</p>
    <textarea id="questions" style="min-height:220px">${esc((r.questions || []).join('\n'))}</textarea>
    <div class="boutons"><button class="action" id="q-enregistrer">Enregistrer les questions</button></div>
  </section>`;

  // ----- AI
  app.querySelectorAll('[name="ia-mode"]').forEach(i => i.addEventListener('change', async () => {
    await api('PUT', '/api/reglages', { ia: { mode: i.value } });
    await reload();
    app.querySelectorAll('.option-ia').forEach(l => l.classList.toggle('actif', l.querySelector('input').checked));
    updateAiDetails();
  }));
  updateAiDetails();

  // ----- birth year
  const yearInput = document.getElementById('annee-naissance');
  yearInput.addEventListener('change', async () => {
    const v = yearInput.value.trim();
    const n = Number(v);
    const msg = document.getElementById('annee-msg');
    if (v && (!Number.isInteger(n) || n < 1900 || n > new Date().getFullYear())) { msg.textContent = 'Année invalide.'; return; }
    await api('PUT', '/api/reglages', { anneeNaissance: v ? n : null });
    await reload();
    msg.textContent = v ? '✓ enregistrée' : 'effacée';
  });

  // ----- questions
  document.getElementById('q-enregistrer').addEventListener('click', async () => {
    const qs = document.getElementById('questions').value.split('\n').map(s => s.trim()).filter(Boolean);
    await api('PUT', '/api/reglages', { questions: qs });
    await reload();
    toast(`${qs.length} question(s) enregistrée(s)`);
  });

  updateBackups();
  if (local) updatePhone();
}

async function updateAiDetails() {
  const el = document.getElementById('ia-details');
  if (!el) return;
  const r = state.journal.reglages.ia;
  if (r.mode === 'off') { el.innerHTML = ''; return; }
  const status = await api('GET', '/api/ia/etat').catch(() => null);
  if (!status || !document.contains(el)) return;
  // Response keys (disponible, modeles, cleConfiguree) are an API contract.
  if (r.mode === 'local') {
    el.innerHTML = status.local.disponible
      ? (status.local.modeles.length
        ? `<p class="ok">✓ Ollama est lancé.</p>
           <label for="ia-modele-local">Modèle utilisé</label>
           <select id="ia-modele-local" style="max-width:360px">${status.local.modeles.map(m => `<option ${m === r.modeleLocal ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
           <p class="aide">Un modèle de 7 à 14 milliards de paramètres donne de bons résultats en français.</p>`
        : `<p class="msg-erreur">Ollama est lancé mais aucun modèle n’est installé.</p>
           <p class="aide">Dans un terminal, installez un modèle, par exemple : <code>ollama pull mistral-small</code> (≈ 14 Go) ou <code>ollama pull qwen3:8b</code> (≈ 5 Go), puis revenez ici.</p>`)
      : `<p class="msg-erreur">Ollama n’est pas détecté sur ce PC.</p>
         <ol class="aide etapes">
           <li>Téléchargez et installez Ollama depuis <b>ollama.com</b>.</li>
           <li>Dans un terminal : <code>ollama pull qwen3:8b</code> (≈ 5 Go, à faire une seule fois).</li>
           <li>Laissez Ollama tourner, puis <button type="button" class="lien" id="ia-reverifier">vérifiez à nouveau</button>.</li>
         </ol>`;
    const modelSelect = el.querySelector('#ia-modele-local');
    if (modelSelect) {
      if (!r.modeleLocal) { await api('PUT', '/api/reglages', { ia: { modeleLocal: modelSelect.value } }); await reload(); }
      modelSelect.addEventListener('change', async () => { await api('PUT', '/api/reglages', { ia: { modeleLocal: modelSelect.value } }); await reload(); toast('Modèle enregistré'); });
    }
    el.querySelector('#ia-reverifier')?.addEventListener('click', updateAiDetails);
  } else {
    const local = state.context.local;
    el.innerHTML = `
      <div class="alerte">⚠️ Avec ce mode, le titre, la description et la pensée de l’événement sont envoyés à l’API Claude d’Anthropic quand vous cliquez sur le bouton IA, et uniquement à ce moment-là. Le reste du journal ne quitte pas ce PC.</div>
      <p class="${status.cloud.cleConfiguree ? 'ok' : 'msg-erreur'}">${status.cloud.cleConfiguree ? '✓ Clé API configurée.' : 'Aucune clé API configurée.'}</p>
      ${local ? `<label for="ia-cle">Clé API Claude</label>
      <div class="ligne-emo"><input type="password" id="ia-cle" placeholder="${status.cloud.cleConfiguree ? '•••••••• (déjà enregistrée)' : 'sk-ant-…'}" autocomplete="off" style="max-width:420px">
        <button class="action petit" id="ia-cle-ok">Enregistrer</button>
        ${status.cloud.cleConfiguree ? '<button class="action danger petit" id="ia-cle-suppr">Supprimer</button>' : ''}</div>
      <p class="aide">Créez une clé sur <b>console.anthropic.com</b> → API Keys. Elle est stockée sur ce PC dans <code>data/prive/</code>, jamais dans les exports. Coût : une fraction de centime par fiche.</p>` : ''}
      <label for="ia-modele-cloud">Modèle</label>
      <input type="text" id="ia-modele-cloud" value="${esc(r.modeleCloud || 'claude-opus-5-5')}" style="max-width:260px" ${local ? '' : 'disabled'}>`;
    el.querySelector('#ia-cle-ok')?.addEventListener('click', async () => {
      const key = el.querySelector('#ia-cle').value.trim();
      if (!key) return;
      // Request key « cle » is an API contract.
      await api('PUT', '/api/ia/cle', { cle: key });
      toast('Clé API enregistrée'); updateAiDetails();
    });
    el.querySelector('#ia-cle-suppr')?.addEventListener('click', async () => {
      if (!confirm('Supprimer la clé API de ce PC ?')) return;
      await api('DELETE', '/api/ia/cle'); toast('Clé supprimée'); updateAiDetails();
    });
    el.querySelector('#ia-modele-cloud')?.addEventListener('change', async (e) => {
      await api('PUT', '/api/reglages', { ia: { modeleCloud: e.target.value.trim() || 'claude-opus-5-5' } }); await reload(); toast('Modèle enregistré');
    });
  }
}

async function updateBackups() {
  const el = document.getElementById('sauv-liste');
  if (!el) return;
  const list = await api('GET', '/api/sauvegardes').catch(() => []);
  const local = state.context.local;
  // Response keys (nom, taille, date) are an API contract.
  el.innerHTML = `
    ${local ? '<div class="boutons" style="margin-top:0"><button class="action secondaire petit" id="sauv-maintenant">Faire une copie maintenant</button></div>' : ''}
    ${list.length ? `<table class="matrice table-sauv"><tr><th>Copie</th><th>Taille</th>${local ? '<th></th>' : ''}</tr>
      ${list.map(s => `<tr><td>${esc(s.nom.replace(/^journal-|\.json$/g, ''))} <span class="muted">${new Date(s.date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span></td>
        <td>${(s.taille / 1024).toFixed(0)} Ko</td>
        ${local ? `<td><button class="action secondaire petit" data-restaurer="${esc(s.nom)}">Restaurer</button></td>` : ''}</tr>`).join('')}</table>`
      : '<p class="muted">Aucune copie pour l’instant.</p>'}`;
  el.querySelector('#sauv-maintenant')?.addEventListener('click', async () => {
    await api('POST', '/api/sauvegardes'); toast('Copie faite'); updateBackups();
  });
  el.querySelectorAll('[data-restaurer]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm(`Revenir au journal de la copie « ${b.dataset.restaurer} » ?\n\nL’état actuel est d’abord sauvegardé, vous pourrez y revenir.`)) return;
    await api('POST', `/api/sauvegardes/${encodeURIComponent(b.dataset.restaurer)}/restaurer`);
    await reload();
    toast('Journal restauré');
    updateBackups();
  }));
}

async function updatePhone() {
  const el = document.getElementById('tel-corps');
  if (!el) return;
  clearInterval(codeTimer);
  // Response keys (reseau, actif, erreur, adresses, appareils, expire) are an API contract.
  const a = await api('GET', '/api/acces').catch((e) => ({ erreur: e.message }));
  if (!document.contains(el)) return;
  const url = (ip) => `http://${ip}:${a.port}`;
  const wifi = (a.adresses || []).filter(x => x.type === 'local');
  const ts = (a.adresses || []).filter(x => x.type === 'tailscale');
  el.innerHTML = `
    <label class="interrupteur"><input type="checkbox" id="tel-actif" ${a.reseau ? 'checked' : ''}><span></span> Autoriser l’accès depuis mes appareils appairés</label>
    ${a.erreur ? `<p class="msg-erreur">Erreur : ${esc(a.erreur)}</p>` : ''}
    ${a.reseau ? `
      <div class="etapes-tel">
        <div class="etape"><span class="num">1</span><div>
          <b>Ouvrez cette adresse sur le téléphone</b>
          ${wifi.length ? `<p class="muted">À la maison (même Wi-Fi) :</p>${wifi.map(x => `<code class="url">${url(x.ip)}</code>`).join('')}` : '<p class="muted">Aucun réseau Wi-Fi détecté.</p>'}
          ${ts.length ? `<p class="muted">Partout, via Tailscale :</p>${ts.map(x => `<code class="url">${url(x.ip)}</code>`).join('')}`
            : `<p class="aide">Pour y accéder hors de la maison : installez <b>Tailscale</b> (gratuit) sur ce PC et sur le téléphone, connectez-les au même compte, puis revenez ici : une adresse en 100.x.x.x apparaîtra.</p>`}
        </div></div>
        <div class="etape"><span class="num">2</span><div>
          <b>Saisissez le code sur le téléphone</b>
          <div id="tel-code">${a.code ? '' : '<button class="action petit" id="tel-gen">Générer un code</button>'}</div>
        </div></div>
        <div class="etape"><span class="num">3</span><div>
          <b>Ajoutez-la à l’écran d’accueil</b>
          <p class="muted">iPhone : bouton Partager → « Sur l’écran d’accueil ». Android : menu ⋮ → « Ajouter à l’écran d’accueil ».</p>
        </div></div>
      </div>
      <p class="aide">Windows peut demander d’autoriser Node.js sur le réseau : acceptez pour les réseaux <b>privés</b> uniquement. Le PC doit rester allumé avec l’application lancée.</p>
      <h3>Appareils appairés <span class="muted">(${a.appareils.length})</span></h3>
      ${a.appareils.length ? `<div>${a.appareils.map(x => `<div class="ligne-nouveau"><span>📱 ${esc(x.nom)} <span class="muted">· ajouté le ${new Date(x.cree).toLocaleDateString('fr-FR')} · vu ${new Date(x.vu).toLocaleDateString('fr-FR')}</span></span>
        <button class="action danger petit" data-revoquer="${x.id}">Retirer</button></div>`).join('')}</div>`
        : '<p class="muted">Aucun appareil pour l’instant.</p>'}` : `<p class="muted">Désactivé : rien n’est accessible depuis le réseau.</p>`}`;

  el.querySelector('#tel-actif').addEventListener('change', async (e) => {
    await api('PUT', '/api/reglages', { acces: { reseau: e.target.checked } });
    await reload();
    setTimeout(updatePhone, 300);
  });
  const showCode = (c) => {
    const zone = el.querySelector('#tel-code');
    if (!zone) return;
    const update = () => {
      const remaining = Math.max(0, Math.round((c.expire - Date.now()) / 1000));
      if (!remaining) { clearInterval(codeTimer); updatePhone(); return; }
      zone.innerHTML = `<div class="code-appairage">${c.code.slice(0, 3)} ${c.code.slice(3)}</div>
        <p class="muted">Valable ${Math.floor(remaining / 60)} min ${String(remaining % 60).padStart(2, '0')} s, une seule fois. <button type="button" class="lien" id="tel-fini">J’ai terminé</button></p>`;
      zone.querySelector('#tel-fini').addEventListener('click', () => { clearInterval(codeTimer); updatePhone(); });
    };
    update();
    codeTimer = setInterval(() => { if (!document.contains(zone)) return clearInterval(codeTimer); update(); }, 1000);
  };
  if (a.code) showCode(a.code);
  el.querySelector('#tel-gen')?.addEventListener('click', async () => showCode(await api('POST', '/api/acces/code')));
  el.querySelectorAll('[data-revoquer]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Retirer cet appareil ? Il devra être appairé à nouveau.')) return;
    await api('DELETE', '/api/acces/appareils/' + b.dataset.revoquer);
    updatePhone();
  }));
}
