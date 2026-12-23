/* mes-evenements — mode hors ligne (téléphone uniquement).
   Quand le PC ne répond pas :
   - le journal est lu depuis la dernière copie gardée sur le téléphone ;
   - chaque modification est appliquée tout de suite à l'écran et mise dans une
     file d'attente, envoyée dans l'ordre dès que le PC répond à nouveau ;
   - si un élément a changé sur le PC entre-temps, rien n'est écrasé : les deux
     versions sont montrées et vous choisissez.
   Sur le PC (127.0.0.1), ce module ne fait rien.
   Données gardées sur le téléphone : localStorage (clés « me.hl.* »),
   CHIFFRÉES (AES-GCM 256) avec une clé tirée d'une phrase secrète demandée à
   l'ouverture (PBKDF2-SHA-256, 600 000 itérations). La phrase n'est jamais
   enregistrée ; la clé ne vit qu'en mémoire, le temps que l'appli est ouverte.
   La même dérivation donne un « jeton » (distinct de la clé) que le PC exige
   avant de livrer la moindre donnée : voir server.js, « phrase secrète ».
   Effacées si l'appareil est déconnecté depuis Réglages sur le PC. */
'use strict';

const HL = {
  // sur le PC, inactif (forçable pour tester : localStorage « me.hl.forcer » = 1)
  actif: !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(location.hostname) || localStorage.getItem('me.hl.forcer') === '1',
  enLigne: true,
  envoi: null,              // envoi en cours (une seule file à la fois)
  resultats: new Map(),     // réponse du serveur par opération envoyée
  cacheDemande: false,
  cle: null,                // clé AES (non exportable), en mémoire seulement
  jeton: null,              // preuve de la phrase pour le PC, en mémoire seulement
  refus: '',                // message si le PC refuse la phrase
  mem: null,                // données déchiffrées ; null = verrouillé
  ecriture: Promise.resolve(),
  cacheLe: 0,               // moment où l'appli est passée en arrière-plan
};
const HL_CRYPTO = { sel: 'me.hl.sel', verif: 'me.hl.verif' };
const HL_ITERATIONS = 600000;
const HL_DELAI_VERROU = 5 * 60 * 1000;   // reverrouillage après 5 min en arrière-plan
const HL_LONGUEUR_MIN = 8;
const HL_CLE = { journal: 'me.hl.journal', file: 'me.hl.file', conflits: 'me.hl.conflits', contexte: 'me.hl.contexte' };
const HL_RE = /^\/api\/(events|persons|seances|chapitres|humeurs)(?:\/([\w-]+))?$/;
const HL_PREFIXE = { events: 'ev', persons: 'pers', seances: 'sea', chapitres: 'chap', humeurs: 'hum' };
const HL_NOM_TYPE = { events: 'Événement', persons: 'Personne', seances: 'Séance', chapitres: 'Chapitre', humeurs: 'Humeur' };

class HorsLigne extends Error {}

// ---------- stockage chiffré ----------
// Les données sont lues en mémoire (déchiffrées au déverrouillage) et chaque
// écriture est rechiffrée vers localStorage, dans l'ordre.
function hlLire(k, def) {
  const v = HL.mem?.[k];
  return v === undefined ? def : structuredClone(v);
}
function hlEcrire(k, v) {
  if (!HL.mem) return Promise.resolve();
  HL.mem[k] = structuredClone(v);
  const cle = HL.cle;
  HL.ecriture = HL.ecriture.then(async () => {
    if (!cle || HL.cle !== cle || !HL.mem || HL.mem[k] === undefined) return;
    localStorage.setItem(k, await hlChiffrer(HL.mem[k], cle));
  }).catch((e) => console.error('chiffrement', e));
  return HL.ecriture;
}

function b64(buf) {
  const o = new Uint8Array(buf); let s = '';
  for (let i = 0; i < o.length; i += 0x8000) s += String.fromCharCode.apply(null, o.subarray(i, i + 0x8000));
  return btoa(s);
}
const deB64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

// 512 bits : les 256 premiers font la clé de chiffrement, les 256 suivants le
// jeton envoyé au PC (on ne peut pas retrouver l'un à partir de l'autre).
async function hlDeriver(phrase, sel) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(phrase.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: sel, iterations: HL_ITERATIONS, hash: 'SHA-256' }, base, 512));
  const cle = await crypto.subtle.importKey('raw', bits.slice(0, 32), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const jeton = b64(bits.slice(32));
  bits.fill(0);
  return { cle, jeton };
}
async function hlChiffrer(obj, cle = HL.cle) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cle, new TextEncoder().encode(JSON.stringify(obj)));
  return 'v1:' + b64(iv) + ':' + b64(ct);
}
async function hlDechiffrer(txt, cle = HL.cle) {
  const [v, iv, ct] = txt.split(':');
  if (v !== 'v1') throw new Error('format inconnu');
  const clair = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deB64(iv) }, cle, deB64(ct));
  return JSON.parse(new TextDecoder().decode(clair));
}

// Charge les données en mémoire ; les anciennes copies non chiffrées sont chiffrées au passage.
async function hlChargerMemoire() {
  HL.mem = {};
  for (const k of Object.values(HL_CLE)) {
    const brut = localStorage.getItem(k);
    if (!brut) continue;
    if (brut.startsWith('v1:')) {
      try { HL.mem[k] = await hlDechiffrer(brut); } catch { localStorage.removeItem(k); }
    } else {
      try { hlEcrire(k, JSON.parse(brut)); } catch { localStorage.removeItem(k); }
    }
  }
  await HL.ecriture;
}

async function hlCreerPhrase(phrase) {
  const sel = crypto.getRandomValues(new Uint8Array(16));
  ({ cle: HL.cle, jeton: HL.jeton } = await hlDeriver(phrase, sel));
  localStorage.setItem(HL_CRYPTO.sel, b64(sel));
  localStorage.setItem(HL_CRYPTO.verif, await hlChiffrer('mes-evenements'));
  await hlChargerMemoire();
}

async function hlOuvrirAvec(phrase) {
  const { cle, jeton } = await hlDeriver(phrase, deB64(localStorage.getItem(HL_CRYPTO.sel)));
  try { await hlDechiffrer(localStorage.getItem(HL_CRYPTO.verif), cle); } catch { return false; }
  HL.cle = cle; HL.jeton = jeton;
  await hlChargerMemoire();
  return true;
}

function hlToutEffacer() {
  for (const k of [...Object.values(HL_CLE), ...Object.values(HL_CRYPTO)]) localStorage.removeItem(k);
  HL.cle = null; HL.mem = null; HL.jeton = null;
}
function hlFile() { return hlLire(HL_CLE.file, []); }
function hlConflits() { return hlLire(HL_CLE.conflits, []); }

function hlNouvelId(coll) {
  const o = new Uint8Array(6); crypto.getRandomValues(o);
  return HL_PREFIXE[coll] + '-' + [...o].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------- réseau ----------
// Ouvre une session auprès du PC avec le jeton tiré de la phrase.
async function hlSession() {
  if (!HL.jeton) return 'verrouille';
  let r;
  try {
    r = await fetch('/api/acces/deverrouiller', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jeton: HL.jeton }), signal: AbortSignal.timeout(6000) });
  } catch { return 'horsligne'; }
  if ([502, 503, 504].includes(r.status)) return 'horsligne';
  if (r.status === 401) { await hlOublier(); location.reload(); return 'refus'; }
  if (r.ok) { if (HL.refus) { HL.refus = ''; hlMajIndicateur(); } return 'ok'; }
  const err = (await r.json().catch(() => ({}))).error || r.statusText;
  HL.refus = r.status === 403
    ? 'Le PC connaît une autre phrase pour ce téléphone : retirez-le dans Réglages sur le PC puis reliez-le à nouveau.'
    : 'Le PC refuse la phrase : ' + err;
  return 'refus';
}
function hlFermerSession() {
  try { navigator.sendBeacon('/api/acces/verrouiller'); } catch { /* rien */ }
}

async function hlFetch(method, path, body, entetes = {}, dejaReessaye = false) {
  const opt = { method, headers: { ...entetes }, signal: AbortSignal.timeout(method === 'GET' ? 6000 : 8000) };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, opt); } catch (e) { throw new HorsLigne(e.message); }
  // PC allumé mais application arrêtée : Tailscale répond 502
  if ([502, 503, 504].includes(r.status)) throw new HorsLigne('serveur indisponible');
  if (r.status === 401) { await hlOublier(); location.reload(); throw new Error('appareil non autorisé'); }
  if (r.status === 423 && !dejaReessaye) {
    // pas (ou plus) de session : on en rouvre une avec le jeton, puis on réessaie
    const s = await hlSession();
    if (s === 'ok') return hlFetch(method, path, body, entetes, true);
    if (s === 'verrouille') throw new Error('journal verrouillé');
    throw new HorsLigne(s);
  }
  return r;
}

function hlMarquer(enLigne) {
  const avant = HL.enLigne;
  HL.enLigne = enLigne;
  if (avant && !enLigne && !HL.refus) toast('Le PC ne répond pas : vos modifications sont gardées sur ce téléphone.');
  hlMajIndicateur();
}

// ---------- point d'entrée appelé par api() ----------
function hlGardable(method, path) {
  return method !== 'GET' && (HL_RE.test(path) || (path === '/api/reglages' && method === 'PUT'));
}

async function apiHL(method, path, body) {
  if (!HL.mem) throw new Error('journal verrouillé');
  if (method === 'GET' && path === '/api/journal') return hlChargerJournal();

  if (!hlGardable(method, path)) {
    // lectures annexes, IA, sauvegardes, accès : uniquement avec le PC
    try {
      const r = await hlFetch(method, path, body);
      hlMarquer(true);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      const data = await r.json();
      if (path === '/api/contexte') hlEcrire(HL_CLE.contexte, data);
      if (method !== 'GET') flashSaved();
      return data;
    } catch (e) {
      if (!(e instanceof HorsLigne)) throw e;
      hlMarquer(false);
      if (path === '/api/contexte') return hlLire(HL_CLE.contexte, { local: false });
      throw new Error('Indisponible hors ligne : le PC ne répond pas.');
    }
  }

  // Modification du journal : appliquée sur la copie locale, puis envoyée.
  const [, coll, id] = path.match(HL_RE) || [];
  if (method === 'POST' && coll && !id && body && !body.id) body = { ...body, id: hlNouvelId(coll) };
  const j = hlLire(HL_CLE.journal, null) || structuredClone(state.journal);
  const op = { n: Date.now() + '-' + Math.random().toString(36).slice(2, 8), method, path, body };
  if (coll && id && coll !== 'humeurs') {
    // version vue par le téléphone : sert au serveur à repérer un changement fait sur le PC
    op.base = (j[coll] || []).find(x => x.id === id)?.modifieLe || '-';
  }
  const resultatLocal = hlAppliquer(j, op);   // lève une erreur si l'élément n'existe pas
  hlEcrire(HL_CLE.journal, j);
  const file = hlFile(); file.push(op); hlEcrire(HL_CLE.file, file);

  await hlEnvoyer();
  if (HL.resultats.has(op.n)) {
    const r = HL.resultats.get(op.n); HL.resultats.delete(op.n);
    flashSaved();
    return r;
  }
  hlMajIndicateur();
  return resultatLocal;
}

// même logique que le serveur (server.js, CRUD générique et réglages)
function hlAppliquer(j, op) {
  if (op.path === '/api/reglages') {
    const body = structuredClone(op.body || {});
    delete body.acces;
    if (body.ia) delete body.ia.mode;
    j.reglages = j.reglages || {};
    for (const [k, v] of Object.entries(body)) {
      j.reglages[k] = v && typeof v === 'object' && !Array.isArray(v) ? Object.assign({}, j.reglages[k], v) : v;
    }
    return j.reglages;
  }
  const [, coll, id] = op.path.match(HL_RE);
  const liste = j[coll] || (j[coll] = []);
  if (op.method === 'POST' && !id) {
    const body = structuredClone(op.body || {});
    if (coll === 'humeurs' && body.date) {
      const i = liste.findIndex(h => h.date === body.date);
      if (i !== -1) { liste[i] = Object.assign({}, body, { id: liste[i].id, modifieLe: liste[i].modifieLe }); return liste[i]; }
    }
    const existant = liste.find(e => e.id === body.id);
    if (existant) return existant;
    delete body.modifieLe;
    const obj = Object.assign(coll === 'persons' ? { alias: '', note: '' } : {}, body);
    if (coll === 'events' && !obj.creeLe) obj.creeLe = new Date().toISOString();
    liste.push(obj);
    return obj;
  }
  const idx = liste.findIndex(e => e.id === id);
  if (idx === -1) {
    if (op.method === 'DELETE') return { ok: true };
    throw new Error('élément introuvable');
  }
  if (op.method === 'PUT') {
    // on garde la date de modification connue du serveur (voir op.base)
    liste[idx] = Object.assign({}, structuredClone(op.body), { id, modifieLe: liste[idx].modifieLe });
    return liste[idx];
  }
  if (op.method === 'DELETE') { liste.splice(idx, 1); return { ok: true }; }
  throw new Error('opération inconnue');
}

// ---------- lecture du journal ----------
async function hlChargerJournal() {
  if (hlFile().length) await hlEnvoyer();
  if (!hlFile().length) {
    try {
      const r = await hlFetch('GET', '/api/journal');
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      const j = await r.json();
      hlEcrire(HL_CLE.journal, j);
      hlMarquer(true);
      hlPreparerHorsLigne();
      return j;
    } catch (e) {
      if (!(e instanceof HorsLigne)) throw e;
      hlMarquer(false);
    }
  }
  const j = hlLire(HL_CLE.journal, null);
  if (!j) throw new Error(HL.refus || 'le PC ne répond pas et aucune copie du journal n’est encore sur ce téléphone');
  return j;
}

// ---------- envoi de la file d'attente ----------
const cleOp = (op) => { const m = op.path.match(HL_RE); return m && m[2] ? m[1] + '/' + m[2] : null; };
function canonique(o) {
  if (Array.isArray(o)) return '[' + o.map(canonique).join(',') + ']';
  if (o && typeof o === 'object') return '{' + Object.keys(o).filter(k => k !== 'modifieLe' && o[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonique(o[k])).join(',') + '}';
  return JSON.stringify(o);
}

function hlEnvoyer() {
  HL.envoi = (HL.envoi || Promise.resolve()).then(hlEnvoyerFile, hlEnvoyerFile);
  return HL.envoi;
}

async function hlEnvoyerFile() {
  let envoyes = 0;
  for (;;) {
    const op = hlFile()[0];
    if (!op) break;
    const cle = cleOp(op);
    const enConflit = cle && hlConflits().find(c => c.cle === cle);
    if (enConflit) {
      // l'élément attend déjà votre choix : cette modification rejoint la version du téléphone
      hlAjouterConflit(op, enConflit.actuel);
      hlRetirerDeFile(op);
      continue;
    }
    let r;
    try {
      r = await hlFetch(op.method, op.path, op.body, op.base !== undefined ? { 'X-Base-Modif': op.base } : {});
    } catch (e) {
      if (e instanceof HorsLigne) { hlMarquer(false); break; }
      throw e;
    }
    hlMarquer(true);
    const data = await r.json().catch(() => ({}));
    if (r.ok || (r.status === 404 && op.method === 'DELETE')) {
      hlReussi(op, r.ok ? data : { ok: true });
    } else if (r.status === 409 && op.method === 'PUT' && canonique(data.actuel) === canonique({ ...op.body, id: data.actuel?.id })) {
      hlReussi(op, data.actuel);   // envoi rejoué : la modification était déjà passée
    } else if (r.status === 409 || (r.status === 404 && op.method === 'PUT')) {
      hlAjouterConflit(op, r.status === 409 ? data.actuel : null);
      hlRetirerDeFile(op);
      continue;
    } else if (r.status >= 500) {
      break;   // on réessaiera plus tard
    } else {
      toast('Une modification n’a pas pu être enregistrée : ' + (data.error || r.status));
      hlRetirerDeFile(op);
      continue;
    }
    envoyes++;
  }
  hlMajIndicateur();
  return envoyes;
}

function hlRetirerDeFile(op) {
  const file = hlFile().filter(o => o.n !== op.n);
  hlEcrire(HL_CLE.file, file);
  return true;
}

function hlReussi(op, resultat) {
  HL.resultats.set(op.n, resultat);
  hlRetirerDeFile(op);
  // la copie locale prend la version du serveur (avec sa date de modification)
  const m = op.path.match(HL_RE);
  const j = hlLire(HL_CLE.journal, null);
  if (m && j && resultat && resultat.id && resultat.modifieLe) {
    const liste = j[m[1]] || [];
    const i = liste.findIndex(x => x.id === resultat.id);
    if (i !== -1 && !hlFile().some(o => cleOp(o) === m[1] + '/' + resultat.id)) liste[i] = resultat;
    else if (i !== -1) liste[i].modifieLe = resultat.modifieLe;
    hlEcrire(HL_CLE.journal, j);
  }
  // les modifications suivantes du même élément partent de la nouvelle version
  const cle = cleOp(op);
  if (cle && resultat && resultat.modifieLe) {
    const file = hlFile();
    for (const o of file) if (cleOp(o) === cle && o.base !== undefined) o.base = resultat.modifieLe;
    hlEcrire(HL_CLE.file, file);
  }
}

// ---------- synchronisation en arrière-plan ----------
async function hlSynchroniser() {
  if (!HL.actif || !HL.mem) return;
  const etaitHorsLigne = !HL.enLigne;
  const envoyes = await hlEnvoyer().catch(() => 0);
  if (envoyes || etaitHorsLigne) {
    try { await reload(); } catch { return; }
    if (HL.enLigne) {
      if (tiroirEl.hidden) rafraichir();
      if (etaitHorsLigne) toast(envoyes ? 'PC de nouveau joignable : modifications envoyées.' : 'PC de nouveau joignable.');
    }
  }
  hlMajIndicateur();
}

function hlPreparerHorsLigne() {
  if (HL.cacheDemande || !('serviceWorker' in navigator) || !isSecureContext) return;
  HL.cacheDemande = true;
  navigator.serviceWorker.ready.then(reg => reg.active?.postMessage({ type: 'mettre-en-cache' })).catch(() => {});
}

// appareil déconnecté depuis le PC : on efface tout ce qui est gardé ici
async function hlOublier() {
  hlToutEffacer();
  try {
    if ('serviceWorker' in navigator) {
      for (const reg of await navigator.serviceWorker.getRegistrations()) { reg.active?.postMessage({ type: 'oublier' }); await reg.unregister(); }
    }
    if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
  } catch { /* rien */ }
}

// ---------- indicateur ----------
let hlBarre = null;
function hlMajIndicateur() {
  if (!HL.actif) return;
  if (!hlBarre) {
    hlBarre = document.createElement('div');
    hlBarre.id = 'hl-etat';
    hlBarre.setAttribute('role', 'status');
    document.querySelector('header').after(hlBarre);
  }
  if (!HL.mem) { hlBarre.hidden = true; return; }
  const n = hlFile().length, c = hlConflits().length;
  const pluriel = (k, s, p) => k + ' ' + (k > 1 ? p : s);
  let txt = '', bouton = '';
  if (HL.refus) {
    txt = HL.refus + (n ? ' ' + pluriel(n, 'modification gardée', 'modifications gardées') + ' sur ce téléphone.' : '');
  } else if (c) {
    txt = pluriel(c, 'modification à vérifier', 'modifications à vérifier') + ' : l’élément a aussi changé sur le PC.';
    bouton = '<button type="button" data-hl="conflits">Voir</button>';
  } else if (!HL.enLigne) {
    txt = n ? 'Hors ligne — ' + pluriel(n, 'modification gardée', 'modifications gardées') + ' sur ce téléphone, envoyée' + (n > 1 ? 's' : '') + ' dès que le PC répondra.'
      : 'Hors ligne — dernière copie du journal. Vos modifications seront gardées sur ce téléphone.';
  } else if (n) {
    txt = pluriel(n, 'modification', 'modifications') + ' en attente d’envoi.';
    bouton = '<button type="button" data-hl="reessayer">Réessayer</button>';
  }
  hlBarre.hidden = !txt;
  hlBarre.className = (c || HL.refus) ? 'conflit' : (!HL.enLigne ? 'hors-ligne' : '');
  hlBarre.innerHTML = txt ? `<span>${esc(txt)}</span>${bouton}` : '';
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('#hl-etat [data-hl]');
  if (!b) return;
  if (b.dataset.hl === 'conflits') hlMontrerConflits();
  if (b.dataset.hl === 'reessayer') hlSynchroniser();
});

// ---------- conflits ----------
function hlAjouterConflit(op, actuel) {
  const cle = cleOp(op);
  const liste = hlConflits();
  const i = liste.findIndex(c => c.cle === cle);
  const c = { cle, op, actuel, quand: new Date().toISOString() };
  if (i === -1) liste.push(c); else liste[i] = { ...liste[i], op };
  hlEcrire(HL_CLE.conflits, liste);
}

function hlLibelle(o) {
  if (!o) return '';
  return o.titre || o.nom || (o.date ? fmtJoli(o.date) : '') || o.id;
}
function hlValeur(v) {
  if (v === undefined || v === null || v === '') return '—';
  let s;
  if (typeof v === 'string') s = v;
  else if (Array.isArray(v)) s = v.map(x => typeof x === 'object' ? (x.nom ? x.nom + (x.intensite ? ' ' + x.intensite : '') : (x.label || x.valeur || JSON.stringify(x))) : x).join(', ');
  else if (typeof v === 'object') s = v.label || v.valeur || JSON.stringify(v);
  else s = String(v);
  return s.length > 140 ? s.slice(0, 140) + '…' : s;
}

function hlMontrerConflits() {
  let dlg = document.getElementById('hl-conflits');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'hl-conflits';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-choix]');
      if (b) { await hlResoudre(b.dataset.cle, b.dataset.choix); }
      else if (e.target.closest('[data-fermer]')) dlg.close();
    });
  }
  const liste = hlConflits();
  if (!liste.length) { dlg.open && dlg.close(); return; }
  dlg.innerHTML = `<div class="hl-tete"><h2>Modifications à vérifier</h2><button type="button" class="bouton-icone" data-fermer aria-label="Fermer">✕</button></div>
    <p class="muted">Ces éléments ont été modifiés sur ce téléphone pendant que le PC était injoignable, et aussi sur le PC entre-temps. Choisissez la version à garder.</p>
    ${liste.map(c => {
      const [coll] = c.cle.split('/');
      const tel = c.op.method === 'DELETE' ? null : c.op.body;
      const pc = c.actuel;
      let detail;
      if (!tel) detail = '<p>Sur ce téléphone : <b>supprimé</b>. Sur le PC : modifié depuis.</p>';
      else if (!pc) detail = '<p>Sur le PC : <b>supprimé</b>. Sur ce téléphone : modifié.</p>';
      else {
        const cles = [...new Set([...Object.keys(tel), ...Object.keys(pc)])].filter(k => !['id', 'modifieLe', 'creeLe'].includes(k) && canonique(tel[k]) !== canonique(pc[k]));
        detail = cles.length ? `<table class="hl-diff"><thead><tr><th></th><th>Téléphone</th><th>PC</th></tr></thead><tbody>${cles.map(k => `<tr><th>${esc(k)}</th><td>${esc(hlValeur(tel[k]))}</td><td>${esc(hlValeur(pc[k]))}</td></tr>`).join('')}</tbody></table>`
          : '<p class="muted">Les deux versions sont identiques.</p>';
      }
      return `<section class="hl-conflit"><h3>${esc(HL_NOM_TYPE[coll] || coll)} : ${esc(hlLibelle(tel || pc))}</h3>${detail}
        <div class="hl-choix">
          <button type="button" data-cle="${esc(c.cle)}" data-choix="telephone">Garder celle du téléphone</button>
          <button type="button" data-cle="${esc(c.cle)}" data-choix="pc">Garder celle du PC</button>
        </div></section>`;
    }).join('')}`;
  if (!dlg.open) dlg.showModal();
}

async function hlResoudre(cle, choix) {
  const liste = hlConflits();
  const c = liste.find(x => x.cle === cle);
  hlEcrire(HL_CLE.conflits, liste.filter(x => x.cle !== cle));
  if (c && choix === 'telephone') {
    const [coll, id] = cle.split('/');
    const base = c.actuel ? (c.actuel.modifieLe || '-') : undefined;
    let op;
    if (c.op.method === 'DELETE') op = c.actuel ? { method: 'DELETE', path: c.op.path, base } : null;
    else if (c.actuel) op = { method: 'PUT', path: c.op.path, body: c.op.body, base };
    else op = { method: 'POST', path: '/api/' + coll, body: { ...c.op.body, id } };  // supprimé sur le PC : on le recrée
    if (op) {
      op.n = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      const file = hlFile(); file.push(op); hlEcrire(HL_CLE.file, file);
    }
  }
  await hlEnvoyer().catch(() => 0);
  try { await reload(); if (tiroirEl.hidden) rafraichir(); } catch { /* hors ligne */ }
  hlMontrerConflits();
  hlMajIndicateur();
}

// ---------- verrouillage ----------
// Appelé par demarrer() avant toute lecture : se résout une fois la clé obtenue.
function hlDeverrouiller() {
  // une session laissée ouverte (rechargement, autre onglet) ne doit pas
  // dispenser de la phrase : on la ferme avant tout
  const fermeture = fetch('/api/acces/verrouiller', { method: 'POST', signal: AbortSignal.timeout(4000) }).catch(() => {});
  return new Promise((resolve) => {
    document.body.classList.add('hl-verrouille');
    const el = document.createElement('div');
    el.id = 'hl-verrou';
    document.body.appendChild(el);
    if (!window.isSecureContext || !crypto.subtle) {
      // le chiffrement du navigateur n'existe qu'en HTTPS : adresse http://…:4327 par exemple
      el.innerHTML = `<div class="hl-carte"><div class="hl-cadenas" aria-hidden="true">🔒</div><h1>Adresse non sécurisée</h1>
        <p class="muted">Le journal chiffré ne s’ouvre que par l’adresse HTTPS de Tailscale (https://…ts.net), pas par une adresse en http://.</p></div>`;
      return;
    }
    const afficher = (msg = '') => {
      const premiere = !localStorage.getItem(HL_CRYPTO.sel) || !localStorage.getItem(HL_CRYPTO.verif);
      el.innerHTML = `<form class="hl-carte" autocomplete="off">
        <div class="hl-cadenas" aria-hidden="true">🔒</div>
        <h1>${premiere ? 'Choisissez une phrase secrète' : 'Journal verrouillé'}</h1>
        <p class="muted">${premiere
          ? 'Elle chiffre la copie du journal gardée sur ce téléphone. Elle n’est enregistrée nulle part : notez-la ailleurs si besoin. Préférez plusieurs mots (ex. : « tilleul bleu sous la pluie ») à un code court.'
          : 'Saisissez votre phrase secrète pour ouvrir le journal.'}</p>
        <input type="password" name="p1" placeholder="Phrase secrète" required autofocus minlength="${premiere ? HL_LONGUEUR_MIN : 1}" aria-label="Phrase secrète">
        ${premiere ? '<input type="password" name="p2" placeholder="La même, une deuxième fois" required aria-label="Confirmer la phrase secrète">' : ''}
        <p class="hl-erreur" role="alert">${esc(msg)}</p>
        <button type="submit" class="action">${premiere ? 'Chiffrer et ouvrir' : 'Ouvrir'}</button>
        ${premiere ? '' : '<button type="button" class="hl-oubli" data-oubli>Phrase oubliée ?</button>'}
      </form>`;
      const f = el.querySelector('form');
      f.p1.focus();
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const p1 = f.p1.value;
        if (premiere) {
          if (p1.length < HL_LONGUEUR_MIN) return afficher(`Au moins ${HL_LONGUEUR_MIN} caractères.`);
          if (p1 !== f.p2.value) return afficher('Les deux saisies sont différentes.');
        }
        const b = f.querySelector('button[type=submit]');
        b.disabled = true; b.textContent = 'Déverrouillage…';
        try {
          if (premiere) await hlCreerPhrase(p1);
          else if (!(await hlOuvrirAvec(p1))) return afficher('Phrase incorrecte.');
        } catch (err) { return afficher('Erreur : ' + err.message); }
        await fermeture;
        await hlSession();   // preuve de la phrase auprès du PC (refus affiché dans le bandeau)
        el.remove();
        document.body.classList.remove('hl-verrouille');
        hlMajIndicateur();
        resolve();
      });
      el.querySelector('[data-oubli]')?.addEventListener('click', () => {
        if (!confirm('Effacer la copie du journal gardée sur ce téléphone et choisir une nouvelle phrase ?\n\nLes modifications pas encore envoyées au PC seront perdues. Le PC connaît l’ancienne phrase : il faudra aussi retirer ce téléphone dans Réglages sur le PC, puis le relier à nouveau avec un code.')) return;
        hlToutEffacer();
        afficher();
      });
    };
    afficher();
  });
}

// Verrouille sans recharger la page (un formulaire en cours reste sous le voile).
async function hlVerrouiller() {
  if (!HL.mem) return;
  await HL.ecriture;
  hlFermerSession();
  HL.cle = null; HL.mem = null; HL.jeton = null;
  state.journal = { persons: [], events: [], seances: [], chapitres: [], humeurs: [], reglages: {} };
  app.innerHTML = '';
  hlMajIndicateur();
  await hlDeverrouiller();
  try { await reload(); } catch { /* rien */ }
  route();
}

// ---------- démarrage ----------
if (HL.actif) {
  if ('serviceWorker' in navigator && isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  window.addEventListener('online', hlSynchroniser);
  document.addEventListener('visibilitychange', () => {
    // en arrière-plan : le PC ferme la session (le jeton reste en mémoire, pour revenir sans ressaisir)
    if (document.visibilityState === 'hidden') { HL.cacheLe = Date.now(); if (HL.jeton) hlFermerSession(); return; }
    if (HL.mem && HL.cacheLe && Date.now() - HL.cacheLe > HL_DELAI_VERROU) hlVerrouiller();
    else hlSynchroniser();
  });
  window.addEventListener('pagehide', () => { if (HL.jeton) hlFermerSession(); });
  setInterval(() => { if (HL.mem && (!HL.enLigne || hlFile().length)) hlSynchroniser(); }, 20000);
  // bouton cadenas dans l'en-tête
  const bVerrou = document.createElement('button');
  bVerrou.type = 'button'; bVerrou.id = 'hl-bouton-verrou'; bVerrou.className = 'bouton-icone';
  bVerrou.title = 'Verrouiller le journal'; bVerrou.setAttribute('aria-label', 'Verrouiller le journal');
  bVerrou.textContent = '🔒';
  bVerrou.addEventListener('click', hlVerrouiller);
  document.getElementById('btn-nouveau')?.before(bVerrou);
  document.addEventListener('DOMContentLoaded', hlMajIndicateur);
  setTimeout(hlMajIndicateur, 0);
}
