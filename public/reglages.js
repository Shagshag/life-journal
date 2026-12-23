/* mes-evenements — settings: AI, phone access, backups, writing ideas. */
'use strict';

RENDERERS.reglages = renderSettings;
let codeTimer = null;
let aiGeneration = 0;
let backupsGeneration = 0;
let phoneGeneration = 0;

function renderSettings() {
  aiGeneration += 1;
  backupsGeneration += 1;
  phoneGeneration += 1;
  clearInterval(codeTimer);
  const r = state.journal.reglages;
  const local = state.context.local;
  app.innerHTML = `
  <div class="entete-vue"><h2>${esc(translate("Réglages"))}</h2></div>
  ${local ? '' : `<p class="aide" style="margin-bottom:16px">${esc(translate("Certains réglages (accès téléphone, clé API, restauration) ne se changent que depuis le PC."))}</p>`}

  <section class="panneau" id="sec-ia">
    <h3 class="titre-carte">${esc(translate("Assistant IA"))}</h3>
    <p class="muted">${esc(translate("Dans un événement, le bouton « ✨ Compléter avec l’IA » propose la date, les personnes, les émotions, les tags et le lieu à partir du texte. Il n’efface jamais ce que vous avez déjà rempli."))}</p>
    <div class="choix-ia" role="radiogroup">
      ${[['off', translate("Désactivée"), translate("Aucun bouton IA.")],
         ['local', translate("Locale (Ollama)"), translate("Le modèle tourne sur ce PC : rien ne sort de la machine.")],
         ['cloud', translate("API Claude (cloud)"), translate("Plus précise, mais le texte de l’événement est envoyé à Anthropic à chaque clic.")]]
        .map(([v, t, d]) => `<label class="option-ia ${r.ia.mode === v ? 'actif' : ''}"><input type="radio" name="ia-mode" value="${v}" ${r.ia.mode === v ? 'checked' : ''} ${local ? '' : 'disabled'}>
          <b>${esc(t)}</b><span class="muted">${esc(d)}</span></label>`).join('')}
    </div>
    <div id="ia-details" class="ia-details"><p class="muted">${esc(translate("Vérification…"))}</p></div>
  </section>

  ${local ? `<section class="panneau" id="sec-tel">
    <h3 class="titre-carte">${esc(translate("Téléphone"))}</h3>
    <div id="tel-corps"><p class="muted">${esc(translate("Chargement…"))}</p></div>
  </section>` : ''}

  <section class="panneau" id="sec-sauv">
    <h3 class="titre-carte">${esc(translate("Sauvegardes automatiques"))}</h3>
    <p class="muted">${translate("Une copie du journal est faite chaque jour avant la première modification, dans {{dir}}. Les 30 plus récentes sont gardées.", { dir: '<code>data/sauvegardes/</code>' })}</p>
    <div id="sauv-liste"><p class="muted">${esc(translate("Chargement…"))}</p></div>
  </section>

  <section class="panneau" id="sec-vous">
    <h3 class="titre-carte">${esc(translate("Vous"))}</h3>
    <p class="muted">${esc(translate("Votre année de naissance permet à l’assistant IA de dater les souvenirs décrits par un âge (« quand j’avais 8 ans », « au collège »). Elle reste sur ce PC."))}</p>
    <div class="ligne-emo"><input type="number" id="annee-naissance" min="1900" max="${new Date().getFullYear()}" placeholder="${esc(translate("ex. : 1985"))}" value="${esc(r.anneeNaissance ?? '')}" style="max-width:160px" aria-label="${esc(translate("Année de naissance"))}">
      <span class="muted" id="annee-msg"></span></div>
  </section>

  <section class="panneau" id="sec-questions">
    <h3 class="titre-carte">${esc(translate("Idées d’écriture"))}</h3>
    <p class="muted">${esc(translate("Les questions proposées dans « Besoin d’une idée ? » sur la page de saisie. Une par ligne."))}</p>
    <textarea id="questions" style="min-height:220px">${esc((r.questions || []).join('\n'))}</textarea>
    <div class="boutons"><button class="action" id="q-enregistrer">${esc(translate("Enregistrer les questions"))}</button></div>
  </section>`;

  // ----- AI
  const modeInputs = [...app.querySelectorAll('[name="ia-mode"]')];
  modeInputs.forEach((input) => input.addEventListener('change', () => withControlsLock(modeInputs, async () => {
    try {
      await api('PUT', '/api/reglages', { ia: { mode: input.value } });
      await reload();
      app.querySelectorAll('.option-ia').forEach((label) => label.classList.toggle('actif', label.querySelector('input').checked));
      updateAiDetails();
    } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
  })));
  updateAiDetails();

  // ----- birth year
  const yearInput = document.getElementById('annee-naissance');
  yearInput.addEventListener('change', () => withButtonLock(yearInput, async () => {
    const v = yearInput.value.trim();
    const n = Number(v);
    const msg = document.getElementById('annee-msg');
    if (v && (!Number.isInteger(n) || n < 1900 || n > new Date().getFullYear())) { msg.textContent = translate("Année invalide."); return; }
    try {
      await api('PUT', '/api/reglages', { anneeNaissance: v ? n : null });
      await reload();
      msg.textContent = v ? translate("✓ enregistrée") : translate("effacée");
    } catch (error) { msg.textContent = translate("Erreur : {{error}}", { error: error.message }); }
  }));

  // ----- questions
  document.getElementById('q-enregistrer').addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
    const qs = document.getElementById('questions').value.split('\n').map(s => s.trim()).filter(Boolean);
    try {
      await api('PUT', '/api/reglages', { questions: qs });
      await reload();
      toast(translate("{{count}} question(s) enregistrée(s)", { count: qs.length }));
    } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
  }));

  updateBackups();
  if (local) updatePhone();
}

async function updateAiDetails() {
  const generation = ++aiGeneration;
  const el = document.getElementById('ia-details');
  if (!el) return;
  const r = state.journal.reglages.ia;
  if (r.mode === 'off') { el.innerHTML = ''; return; }
  const status = await api('GET', '/api/ia/etat').catch(() => null);
  if (generation !== aiGeneration || !status || !document.contains(el)) return;
  // Response keys (disponible, modeles, cleConfiguree) are an API contract.
  if (r.mode === 'local') {
    el.innerHTML = status.local.disponible
      ? (status.local.modeles.length
        ? `<p class="ok">${esc(translate("✓ Ollama est lancé."))}</p>
           <label for="ia-modele-local">${esc(translate("Modèle utilisé"))}</label>
           <select id="ia-modele-local" style="max-width:360px">${status.local.modeles.map(m => `<option ${m === r.modeleLocal ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
           <p class="aide">${esc(translate("Un modèle de 7 à 14 milliards de paramètres donne de bons résultats en français."))}</p>`
        : `<p class="msg-erreur">${esc(translate("Ollama est lancé mais aucun modèle n’est installé."))}</p>
           <p class="aide">${translate("Dans un terminal, installez un modèle, par exemple : {{cmd1}} (≈ 14 Go) ou {{cmd2}} (≈ 5 Go), puis revenez ici.", { cmd1: '<code>ollama pull mistral-small</code>', cmd2: '<code>ollama pull qwen3:8b</code>' })}</p>`)
      : `<p class="msg-erreur">${esc(translate("Ollama n’est pas détecté sur ce PC."))}</p>
         <ol class="aide etapes">
           <li>${translate("Téléchargez et installez Ollama depuis {{site}}.", { site: '<b>ollama.com</b>' })}</li>
           <li>${translate("Dans un terminal : {{cmd}} (≈ 5 Go, à faire une seule fois).", { cmd: '<code>ollama pull qwen3:8b</code>' })}</li>
           <li>${translate("Laissez Ollama tourner, puis {{button}}.", { button: `<button type="button" class="lien" id="ia-reverifier">${esc(translate("vérifiez à nouveau"))}</button>` })}</li>
         </ol>`;
    const modelSelect = el.querySelector('#ia-modele-local');
    if (modelSelect) {
      if (!r.modeleLocal) {
        await withButtonLock(modelSelect, async () => {
          try { await api('PUT', '/api/reglages', { ia: { modeleLocal: modelSelect.value } }); await reload(); }
          catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
        });
        if (generation !== aiGeneration || !document.contains(el)) return;
      }
      modelSelect.addEventListener('change', () => withButtonLock(modelSelect, async () => {
        try {
          await api('PUT', '/api/reglages', { ia: { modeleLocal: modelSelect.value } });
          await reload();
          toast(translate("Modèle enregistré"));
        } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
      }));
    }
    el.querySelector('#ia-reverifier')?.addEventListener('click', updateAiDetails);
  } else {
    const local = state.context.local;
    el.innerHTML = `
      <div class="alerte">${esc(translate("⚠️ Avec ce mode, le titre, la description et la pensée de l’événement sont envoyés à l’API Claude d’Anthropic quand vous cliquez sur le bouton IA, et uniquement à ce moment-là. Le reste du journal ne quitte pas ce PC."))}</div>
      <p class="${status.cloud.cleConfiguree ? 'ok' : 'msg-erreur'}">${status.cloud.cleConfiguree ? esc(translate("✓ Clé API configurée.")) : esc(translate("Aucune clé API configurée."))}</p>
      ${local ? `<label for="ia-cle">${esc(translate("Clé API Claude"))}</label>
      <div class="ligne-emo"><input type="password" id="ia-cle" placeholder="${status.cloud.cleConfiguree ? esc(translate("•••••••• (déjà enregistrée)")) : 'sk-ant-…'}" autocomplete="off" style="max-width:420px">
        <button class="action petit" id="ia-cle-ok">${esc(translate("Enregistrer"))}</button>
        ${status.cloud.cleConfiguree ? `<button class="action danger petit" id="ia-cle-suppr">${esc(translate("Supprimer"))}</button>` : ''}</div>
      <p class="aide">${translate("Créez une clé sur {{console}} → API Keys. Elle est stockée sur ce PC dans {{dir}}, jamais dans les exports. Coût : une fraction de centime par fiche.", { console: '<b>console.anthropic.com</b>', dir: '<code>data/prive/</code>' })}</p>` : ''}
      <label for="ia-modele-cloud">${esc(translate("Modèle"))}</label>
      <input type="text" id="ia-modele-cloud" value="${esc(r.modeleCloud || 'claude-opus-5-5')}" style="max-width:260px" ${local ? '' : 'disabled'}>`;
    el.querySelector('#ia-cle-ok')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const key = el.querySelector('#ia-cle').value.trim();
      if (!key) return;
      // Request key « cle » is an API contract.
      try {
        await api('PUT', '/api/ia/cle', { cle: key });
        toast(translate("Clé API enregistrée")); updateAiDetails();
      } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
    }));
    el.querySelector('#ia-cle-suppr')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      if (!confirm(translate("Supprimer la clé API de ce PC ?"))) return;
      try {
        await api('DELETE', '/api/ia/cle'); toast(translate("Clé supprimée")); updateAiDetails();
      } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
    }));
    el.querySelector('#ia-modele-cloud')?.addEventListener('change', (e) => withButtonLock(e.currentTarget, async () => {
      try {
        await api('PUT', '/api/reglages', { ia: { modeleCloud: e.target.value.trim() || 'claude-opus-5-5' } });
        await reload();
        toast(translate("Modèle enregistré"));
      } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
    }));
  }
}

async function updateBackups() {
  const generation = ++backupsGeneration;
  const el = document.getElementById('sauv-liste');
  if (!el) return;
  const list = await api('GET', '/api/sauvegardes').catch(() => []);
  if (generation !== backupsGeneration || !document.contains(el)) return;
  const local = state.context.local;
  // Response keys (nom, taille, date) are an API contract.
  el.innerHTML = `
    ${local ? `<div class="boutons" style="margin-top:0"><button class="action secondaire petit" id="sauv-maintenant">${esc(translate("Faire une copie maintenant"))}</button></div>` : ''}
    ${list.length ? `<table class="matrice table-sauv"><tr><th>${esc(translate("Copie"))}</th><th>${esc(translate("Taille"))}</th>${local ? '<th></th>' : ''}</tr>
      ${list.map(s => `<tr><td>${esc(s.nom.replace(/^journal-|\.json$/g, ''))} <span class="muted">${new Date(s.date).toLocaleString(getCurrentLanguage(), { dateStyle: 'short', timeStyle: 'short' })}</span></td>
        <td>${(s.taille / 1024).toFixed(0)} ${esc(translate("Ko"))}</td>
        ${local ? `<td><button class="action secondaire petit" data-restaurer="${esc(s.nom)}">${esc(translate("Restaurer"))}</button></td>` : ''}</tr>`).join('')}</table>`
      : `<p class="muted">${esc(translate("Aucune copie pour l’instant."))}</p>`}`;
  el.querySelector('#sauv-maintenant')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
    try {
      await api('POST', '/api/sauvegardes'); toast(translate("Copie faite")); updateBackups();
    } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
  }));
  el.querySelectorAll('[data-restaurer]').forEach((button) => button.addEventListener('click', () => withButtonLock(button, async () => {
    if (!confirm(translate("Revenir au journal de la copie « {{name}} » ?\n\nL’état actuel est d’abord sauvegardé, vous pourrez y revenir.", { name: button.dataset.restaurer }))) return;
    try {
      await api('POST', `/api/sauvegardes/${encodeURIComponent(button.dataset.restaurer)}/restaurer`);
      await reload();
      toast(translate("Journal restauré"));
      updateBackups();
    } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
  })));
}

async function updatePhone() {
  const generation = ++phoneGeneration;
  const el = document.getElementById('tel-corps');
  if (!el) return;
  clearInterval(codeTimer);
  // Response keys (reseau, actif, erreur, adresses, appareils, expire) are an API contract.
  const a = await api('GET', '/api/acces').catch((e) => ({ erreur: e.message }));
  if (generation !== phoneGeneration || !document.contains(el)) return;
  const url = (ip) => `http://${ip}:${a.port}`;
  const wifi = (a.adresses || []).filter(x => x.type === 'local');
  const ts = (a.adresses || []).filter(x => x.type === 'tailscale');
  el.innerHTML = `
    <label class="interrupteur"><input type="checkbox" id="tel-actif" ${a.reseau ? 'checked' : ''}><span></span> ${esc(translate("Autoriser l’accès depuis mes appareils appairés"))}</label>
    ${a.erreur ? `<p class="msg-erreur">${esc(translate("Erreur : {{error}}", { error: a.erreur }))}</p>` : ''}
    ${a.reseau ? `
      <div class="etapes-tel">
        <div class="etape"><span class="num">1</span><div>
          <b>${esc(translate("Ouvrez cette adresse sur le téléphone"))}</b>
          ${wifi.length ? `<p class="muted">${esc(translate("À la maison (même Wi-Fi) :"))}</p>${wifi.map(x => `<code class="url">${url(x.ip)}</code>`).join('')}` : `<p class="muted">${esc(translate("Aucun réseau Wi-Fi détecté."))}</p>`}
          ${ts.length ? `<p class="muted">${esc(translate("Partout, via Tailscale :"))}</p>${ts.map(x => `<code class="url">${url(x.ip)}</code>`).join('')}`
            : `<p class="aide">${translate("Pour y accéder hors de la maison : installez {{brand}} (gratuit) sur ce PC et sur le téléphone, connectez-les au même compte, puis revenez ici : une adresse en 100.x.x.x apparaîtra.", { brand: '<b>Tailscale</b>' })}</p>`}
        </div></div>
        <div class="etape"><span class="num">2</span><div>
          <b>${esc(translate("Saisissez le code sur le téléphone"))}</b>
          <div id="tel-code">${a.code ? '' : `<button class="action petit" id="tel-gen">${esc(translate("Générer un code"))}</button>`}</div>
        </div></div>
        <div class="etape"><span class="num">3</span><div>
          <b>${esc(translate("Ajoutez-la à l’écran d’accueil"))}</b>
          <p class="muted">${esc(translate("iPhone : bouton Partager → « Sur l’écran d’accueil ». Android : menu ⋮ → « Ajouter à l’écran d’accueil »."))}</p>
        </div></div>
      </div>
      <p class="aide">${translate("Windows peut demander d’autoriser Node.js sur le réseau : acceptez pour les réseaux {{privacy}} uniquement. Le PC doit rester allumé avec l’application lancée.", { privacy: `<b>${esc(translate("privés"))}</b>` })}</p>
      <h3>${esc(translate("Appareils appairés"))} <span class="muted">(${a.appareils.length})</span></h3>
      ${a.appareils.length ? `<div>${a.appareils.map(x => `<div class="ligne-nouveau"><span>📱 ${esc(x.nom)} <span class="muted">${esc(translate("· ajouté le {{added}} · vu {{seen}}", { added: new Date(x.cree).toLocaleDateString(getCurrentLanguage()), seen: new Date(x.vu).toLocaleDateString(getCurrentLanguage()) }))}</span></span>
        <button class="action danger petit" data-revoquer="${x.id}">${esc(translate("Retirer"))}</button></div>`).join('')}</div>`
        : `<p class="muted">${esc(translate("Aucun appareil pour l’instant."))}</p>`}` : `<p class="muted">${esc(translate("Désactivé : rien n’est accessible depuis le réseau."))}</p>`}`;

  el.querySelector('#tel-actif').addEventListener('change', (e) => withButtonLock(e.currentTarget, async () => {
    try {
      await api('PUT', '/api/reglages', { acces: { reseau: e.target.checked } });
      await reload();
      setTimeout(() => { if (generation === phoneGeneration) updatePhone(); }, 300);
    } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
  }));
  const showCode = (c) => {
    const zone = el.querySelector('#tel-code');
    if (!zone) return;
    const update = () => {
      if (generation !== phoneGeneration) { clearInterval(codeTimer); return; }
      const remaining = Math.max(0, Math.round((c.expire - Date.now()) / 1000));
      if (!remaining) { clearInterval(codeTimer); updatePhone(); return; }
      zone.innerHTML = `<div class="code-appairage">${c.code.slice(0, 3)} ${c.code.slice(3)}</div>
        <p class="muted">${esc(translate("Valable {{min}} min {{sec}} s, une seule fois.", { min: Math.floor(remaining / 60), sec: String(remaining % 60).padStart(2, '0') }))} <button type="button" class="lien" id="tel-fini">${esc(translate("J’ai terminé"))}</button></p>`;
      zone.querySelector('#tel-fini').addEventListener('click', () => { clearInterval(codeTimer); updatePhone(); });
    };
    update();
    codeTimer = setInterval(() => {
      if (generation !== phoneGeneration || !document.contains(zone)) return clearInterval(codeTimer);
      update();
    }, 1000);
  };
  if (a.code) showCode(a.code);
  el.querySelector('#tel-gen')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
    try {
      const code = await api('POST', '/api/acces/code');
      if (generation === phoneGeneration) showCode(code);
    } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
  }));
  el.querySelectorAll('[data-revoquer]').forEach((button) => button.addEventListener('click', () => withButtonLock(button, async () => {
    if (!confirm(translate("Retirer cet appareil ? Il devra être appairé à nouveau."))) return;
    try {
      await api('DELETE', '/api/acces/appareils/' + button.dataset.revoquer);
      updatePhone();
    } catch (error) { toast(translate("Erreur : {{error}}", { error: error.message })); }
  })));
}
