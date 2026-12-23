#!/usr/bin/env node
/**
 * mes-evenements — serveur local, AUCUNE dépendance.
 *
 * - Écoute sur 127.0.0.1 (ce PC uniquement).
 * - Accès téléphone (facultatif, désactivé par défaut) : un second port s'ouvre
 *   sur le réseau local / Tailscale, et chaque appareil doit être appairé avec
 *   un code à usage unique affiché sur le PC.
 * - Toutes les données vivent dans ./data/journal.json (lisible, exportable),
 *   ./data/attachments/ (pièces jointes) et ./data/sauvegardes/ (copies quotidiennes).
 *   Les secrets (clé API, appareils appairés) sont à part dans ./data/prive/.
 * - IA facultative : Ollama (local, rien ne sort du PC) ou API Claude (le texte
 *   de l'événement est alors envoyé à Anthropic). Désactivée par défaut.
 *
 * Démarrage :  node server.js   (ou npm start)
 */
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const DATA_DIR = process.env.JOURNAL_DATA_DIR || path.join(ROOT, 'data');
const JOURNAL_FILE = path.join(DATA_DIR, 'journal.json');
const ATT_DIR = path.join(DATA_DIR, 'attachments');
const BACKUP_DIR = path.join(DATA_DIR, 'sauvegardes');
const PRIVE_DIR = path.join(DATA_DIR, 'prive');
const PRIVE_FILE = path.join(PRIVE_DIR, 'prive.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 4317);
const PORT_RESEAU = Number(process.env.PORT_RESEAU || PORT + 10);
const NB_SAUVEGARDES = 30;
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

for (const d of [DATA_DIR, ATT_DIR, BACKUP_DIR, PRIVE_DIR]) fs.mkdirSync(d, { recursive: true });

// ---------- persistance ----------

const QUESTIONS_DEFAUT = [
  'Un souvenir avec ton père ou ta mère dont tu n’as jamais parlé ?',
  'Une fois où tu as évité un conflit. Qu’est-ce qui t’a retenu ?',
  'Quand t’es-tu senti vraiment fier de toi pour la dernière fois ?',
  'Une situation récente où ta réaction t’a surpris ?',
  'Un moment de ton enfance où tu t’es senti seul ?',
  'Une personne qui t’a aidé sans le savoir ?',
  'Une dispute qui revient souvent. Qu’est-ce qui la déclenche ?',
  'Un endroit où tu te sentais en sécurité enfant ?',
  'Une règle de ta famille que tu n’as jamais remise en question ?',
  'Une émotion que tu as du mal à exprimer devant les autres ?',
  'Un rêve qui t’a marqué ?',
  'Une décision que tu regrettes, et ce que tu sais maintenant ?',
  'Ce que tu aimerais que ton entourage comprenne de toi ?',
  'Un moment où tu as dit non, ou aurais voulu le dire ?',
  'Une première fois importante (école, travail, relation…) ?',
  'Ce qui t’a pesé cette semaine ?',
  'Ce qui t’a fait du bien cette semaine ?',
  'Une phrase entendue enfant qui te revient encore ?',
  'Un changement de vie (déménagement, rupture, deuil) et comment tu l’as traversé ?',
  'Une situation où tu t’es senti injustement traité ?',
];

function journalVide() {
  return { version: 2, persons: [], events: [], seances: [], chapitres: [], humeurs: [], reglages: {} };
}
function completer(j) {
  for (const k of ['persons', 'events', 'seances', 'chapitres', 'humeurs']) if (!Array.isArray(j[k])) j[k] = [];
  j.reglages = j.reglages && typeof j.reglages === 'object' ? j.reglages : {};
  const r = j.reglages;
  r.ia = Object.assign({ mode: 'off', modeleLocal: '', modeleCloud: 'claude-opus-5-5' }, r.ia);
  if (!Array.isArray(r.questions) || !r.questions.length) r.questions = QUESTIONS_DEFAUT.slice();
  r.acces = Object.assign({ reseau: false }, r.acces);
  if (!('prochaineSeance' in r)) r.prochaineSeance = '';
  if (!('anneeNaissance' in r)) r.anneeNaissance = null; // sert à dater « quand j'avais 8 ans »
  return j;
}
function loadJournal() {
  try {
    return completer(JSON.parse(fs.readFileSync(JOURNAL_FILE, 'utf8')));
  } catch (e) {
    if (fs.existsSync(JOURNAL_FILE)) throw new Error('journal.json illisible : ' + e.message + ' (voir data/sauvegardes/)');
    return completer(journalVide());
  }
}

function dateDuJour() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// une copie par jour, prise AVANT la première modification de la journée
function sauvegardeDuJour(force) {
  if (!fs.existsSync(JOURNAL_FILE)) return null;
  const nom = 'journal-' + dateDuJour() + (force ? '-' + new Date().toTimeString().slice(0, 8).replace(/:/g, '') : '') + '.json';
  const cible = path.join(BACKUP_DIR, nom);
  if (!force && fs.existsSync(cible)) return null;
  fs.copyFileSync(JOURNAL_FILE, cible);
  // on garde les NB_SAUVEGARDES plus récentes
  const fichiers = listeSauvegardes();
  for (const f of fichiers.slice(NB_SAUVEGARDES)) fs.unlinkSync(path.join(BACKUP_DIR, f.nom));
  return nom;
}
function listeSauvegardes() {
  return fs.readdirSync(BACKUP_DIR)
    .filter((f) => /^journal-.*\.json$/.test(f))
    .map((f) => { const st = fs.statSync(path.join(BACKUP_DIR, f)); return { nom: f, taille: st.size, date: st.mtime.toISOString() }; })
    .sort((a, b) => b.date.localeCompare(a.date));
}

function saveJournal(journal) {
  sauvegardeDuJour(false);
  journal.version = 2;
  const tmp = JOURNAL_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(journal, null, 2), 'utf8');
  fs.renameSync(tmp, JOURNAL_FILE); // atomique
}

function loadPrive() {
  try { return Object.assign({ cleApi: '', appareils: [] }, JSON.parse(fs.readFileSync(PRIVE_FILE, 'utf8'))); }
  catch { return { cleApi: '', appareils: [] }; }
}
function savePrive(p) {
  const tmp = PRIVE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(p, null, 2), 'utf8');
  fs.renameSync(tmp, PRIVE_FILE);
}

function uid(prefix) {
  return prefix + '-' + crypto.randomBytes(6).toString('hex');
}
const hacher = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------- helpers HTTP ----------

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  return JSON.parse((await readBody(req)).toString('utf8') || '{}');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); res.end('interdit'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('introuvable'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
}

// ---------- réseau / appareils ----------

function adressesReseau() {
  const out = [];
  for (const [nom, liste] of Object.entries(os.networkInterfaces())) {
    if (/^(vEthernet|VirtualBox|VMware|docker|br-|veth|Loopback)/i.test(nom)) continue;
    for (const a of liste || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [x, y] = a.address.split('.').map(Number);
      const tailscale = x === 100 && y >= 64 && y <= 127;
      out.push({ ip: a.address, interface: nom, type: tailscale || /tailscale/i.test(nom) ? 'tailscale' : 'local' });
    }
  }
  return out;
}

// code d'appairage : 6 chiffres, 10 minutes, 5 essais
let codeAppairage = null; // { code, expire, essais }
function nouveauCode() {
  codeAppairage = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), expire: Date.now() + 10 * 60000, essais: 0 };
  return codeAppairage;
}
function lireCookie(req, nom) {
  const c = req.headers.cookie || '';
  const m = c.split(/;\s*/).find((x) => x.startsWith(nom + '='));
  return m ? decodeURIComponent(m.slice(nom.length + 1)) : '';
}
// SameSite=Lax et non Strict : une appli posée sur l'écran d'accueil (Firefox
// Android notamment) est ouverte comme un lien venu d'ailleurs, et un cookie
// Strict n'est alors pas envoyé → le téléphone redemandait un code à chaque
// démarrage. Les écritures restent protégées par origineValide().
const cookieAppareil = (jeton) => `me_appareil=${jeton}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${400 * 86400}`;

function appareilAutorise(req) {
  const jeton = lireCookie(req, 'me_appareil');
  if (!jeton) return null;
  const prive = loadPrive();
  const h = hacher(jeton);
  const app = prive.appareils.find((a) => a.hash === h);
  if (app && Date.now() - (app.vuMs || 0) > 3600000) { app.vu = new Date().toISOString(); app.vuMs = Date.now(); savePrive(prive); }
  return app || null;
}

// ---------- phrase secrète du téléphone ----------
// Le téléphone chiffre sa copie du journal avec une phrase secrète. Pour que
// le PC ne livre rien à un téléphone appairé mais verrouillé, chaque appareil
// doit aussi prouver qu'il connaît la phrase : il envoie un « jeton » dérivé de
// la phrase (PBKDF2 côté téléphone ; ni la phrase ni la clé de chiffrement ne
// peuvent en être retrouvées). En échange, une session courte est ouverte :
// cookie me_session, fermée dès que l'appli passe en arrière-plan ou se
// verrouille, et au bout de 15 min sans requête. Première phrase reçue d'un
// appareil = phrase enregistrée pour lui. Phrase oubliée : retirer l'appareil
// dans Réglages puis le relier à nouveau.
const SESSION_INACTIVITE = 15 * 60 * 1000;
const sessions = new Map();          // hash(session) -> { appareilId, vuMs }
const echecsPhrase = new Map();      // appareilId -> { n, jusqua }
const ROUTES_SANS_SESSION = new Set(['/api/contexte', '/api/acces/deverrouiller', '/api/acces/verrouiller']);

function sessionValide(req, app) {
  const s = lireCookie(req, 'me_session');
  if (!s) return false;
  const k = hacher(s);
  const e = sessions.get(k);
  if (!e || e.appareilId !== app.id || Date.now() - e.vuMs > SESSION_INACTIVITE) { sessions.delete(k); return false; }
  e.vuMs = Date.now();
  return true;
}

async function gererPhrase(req, res, url, app) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'méthode' });
  if (url.pathname === '/api/acces/verrouiller') {
    const s = lireCookie(req, 'me_session');
    if (s) sessions.delete(hacher(s));
    res.setHeader('Set-Cookie', 'me_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return sendJson(res, 200, { ok: true });
  }
  // /api/acces/deverrouiller { jeton }
  const ech = echecsPhrase.get(app.id);
  if (ech && ech.jusqua > Date.now()) return sendJson(res, 429, { error: 'trop d’essais : réessayez dans 15 minutes' });
  const jeton = String((await readJson(req)).jeton || '');
  if (jeton.length < 32) return sendJson(res, 400, { error: 'jeton invalide' });
  const prive = loadPrive();
  const a = prive.appareils.find((x) => x.id === app.id);
  if (!a) return sendJson(res, 401, { error: 'appareil non appairé' });
  const h = hacher(jeton);
  if (!a.phrase) {
    a.phrase = h; a.phraseLe = new Date().toISOString();
    savePrive(prive);
  } else if (!crypto.timingSafeEqual(Buffer.from(a.phrase, 'hex'), Buffer.from(h, 'hex'))) {
    const n = (ech?.n || 0) + 1;
    echecsPhrase.set(app.id, { n: n >= 10 ? 0 : n, jusqua: n >= 10 ? Date.now() + 15 * 60 * 1000 : 0 });
    return sendJson(res, 403, { error: 'le PC connaît une autre phrase pour ce téléphone' });
  }
  echecsPhrase.delete(app.id);
  const s = crypto.randomBytes(32).toString('base64url');
  sessions.set(hacher(s), { appareilId: app.id, vuMs: Date.now() });
  res.setHeader('Set-Cookie', `me_session=${s}; HttpOnly; SameSite=Strict; Path=/`);
  return sendJson(res, 200, { ok: true });
}

const PAGE_APPAIRAGE = (msg) => `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>mes-evenements — appairage</title>
<style>body{font:16px system-ui,sans-serif;background:#f5f6f8;color:#1d2330;display:grid;place-items:center;min-height:100vh;margin:0;padding:20px;box-sizing:border-box}
@media(prefers-color-scheme:dark){body{background:#111318;color:#e7e9ee}.c{background:#1a1d24!important;border-color:#2c313c!important}input{background:#232731!important;color:#e7e9ee!important;border-color:#3a404d!important}}
.c{background:#fff;border:1px solid #e4e7ec;border-radius:16px;padding:28px;max-width:380px;width:100%;box-shadow:0 6px 24px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 8px}p{color:#667085;font-size:14px;line-height:1.5}
input{font-size:28px;letter-spacing:.3em;text-align:center;width:100%;padding:12px;border:1px solid #d0d5dd;border-radius:10px;box-sizing:border-box;margin:12px 0}
button{width:100%;padding:12px;font-size:16px;font-weight:600;border:0;border-radius:10px;background:#5b5bd6;color:#fff}.e{color:#d14343}</style></head>
<body><form class="c" method="post" action="/appairer"><h1>Relier ce téléphone</h1>
<p>Sur le PC, ouvrez <b>Réglages → Téléphone</b> et cliquez sur « Générer un code ». Saisissez-le ici.</p>
${msg ? `<p class="e">${msg}</p>` : ''}
<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus placeholder="••••••">
<input type="hidden" name="nom" id="nom"><button>Valider</button></form>
<script>document.getElementById('nom').value=(navigator.userAgent.match(/\\(([^;)]+)/)||[])[1]||'téléphone'</script></body></html>`;

const PAGE_FERMEE = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>mes-evenements</title></head><body style="font:16px system-ui;padding:40px;text-align:center;color:#667085">
<h1 style="color:#1d2330;font-size:20px">Accès depuis le téléphone désactivé</h1>
<p>Activez-le sur le PC : Réglages → Téléphone.</p></body></html>`;

async function gererAppairage(req, res) {
  const corps = new URLSearchParams((await readBody(req, 4096)).toString('utf8'));
  const code = (corps.get('code') || '').trim();
  const c = codeAppairage;
  const page = (msg) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE_APPAIRAGE(msg)); };
  if (!c || Date.now() > c.expire) return page('Aucun code valide : générez-en un nouveau sur le PC.');
  if (code !== c.code) {
    c.essais += 1;
    if (c.essais >= 5) codeAppairage = null;
    return page(c.essais >= 5 ? 'Trop d’essais : générez un nouveau code sur le PC.' : 'Code incorrect.');
  }
  codeAppairage = null;
  const jeton = crypto.randomBytes(32).toString('base64url');
  const prive = loadPrive();
  prive.appareils.push({ id: uid('app'), hash: hacher(jeton), nom: (corps.get('nom') || 'téléphone').slice(0, 60), cree: new Date().toISOString(), vu: new Date().toISOString(), vuMs: Date.now() });
  savePrive(prive);
  res.writeHead(303, {
    'Set-Cookie': cookieAppareil(jeton),
    Location: '/',
  });
  res.end();
}

// ---------- IA ----------

const SCHEMA_IA = {
  type: 'object',
  additionalProperties: false,
  required: ['date', 'personnes', 'emotions', 'tags', 'lieu', 'contexte'],
  properties: {
    date: {
      type: 'object', additionalProperties: false,
      required: ['precision', 'libelle', 'debut', 'fin'],
      properties: {
        precision: { type: 'string', enum: ['exacte', 'approximative', 'fourchette', 'inconnue'] },
        libelle: { type: 'string', description: 'ex. « été 2019 », « vers 2015 », vide si inconnue' },
        debut: { type: 'string', description: 'AAAA-MM-JJ, borne la plus tôt possible, vide si inconnue' },
        fin: { type: 'string', description: 'AAAA-MM-JJ, borne la plus tard possible, vide si inconnue' },
      },
    },
    personnes: { type: 'array', items: { type: 'string' } },
    emotions: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['nom', 'intensite'],
        properties: { nom: { type: 'string' }, intensite: { type: 'integer' } } },
    },
    tags: { type: 'array', items: { type: 'string' } },
    lieu: { type: 'string' },
    contexte: { type: 'string' },
  },
};

// Règle d'âge : un âge N couvre deux années civiles (avant puis après l'anniversaire).
// Les calculs sont donnés tout faits : les petits modèles se trompent en arithmétique.
function reglesAge(annee) {
  annee = Number(annee);
  if (!Number.isInteger(annee) || annee < 1900 || annee > 2100) {
    return '- Un âge (« à 8 ans ») ne permet pas de dater sans année de naissance : precision « inconnue », libellé = l\'âge.';
  }
  const ex = [5, 8, 12, 15, 18].map((n) => `${n} ans → ${annee + n}-01-01 à ${annee + n + 1}-12-31`).join(' ; ');
  return `- La personne est née en ${annee}. Un âge N → « approximative », libellé « vers N ans », du 1er janvier de ${annee} + N
  au 31 décembre de ${annee} + N + 1. Exemples : ${ex}. « Enfance » → ${annee + 3}-01-01 à ${annee + 11}-12-31 ;
  « adolescence » → ${annee + 12}-01-01 à ${annee + 18}-12-31. « En CP » → ${annee + 6}-01-01 à ${annee + 7}-12-31 ;
  « au collège » → ${annee + 11}-09-01 à ${annee + 15}-06-30 ; « au lycée » → ${annee + 15}-09-01 à ${annee + 18}-06-30.`;
}

function promptIA(journal, texte) {
  const noms = journal.persons.map((p) => p.nom + (p.alias ? ` (${p.alias})` : '')).join(', ') || 'aucune';
  const tags = [...new Set(journal.events.flatMap((e) => e.tags || []))].join(', ') || 'aucun';
  const emos = [...new Set(journal.events.flatMap((e) => (e.emotions || []).map((x) => x.nom)))].join(', ') || 'aucune';
  const systeme = `Tu aides à remplir la fiche d'un journal de vie personnel, tenu pour préparer des séances de psychologie.
À partir du texte d'un souvenir, tu proposes les champs structurés. Réponds en français.
Règles :
- Ne déduis que ce que le texte dit ou laisse clairement entendre ; sinon laisse vide (chaîne vide ou liste vide).
- Date : nous sommes le ${dateDuJour()}. Base-toi UNIQUEMENT sur les indices de date du texte (année, saison, fête, âge, « hier »…).
  Jour précis connu → « exacte » (debut = fin). Période floue → « approximative » avec un libellé repris du texte et des bornes
  qui l'encadrent (une saison = ses mois ; une fête = les jours autour ; une année seule = 1er janvier au 31 décembre).
  Aucun indice de date → « inconnue », champs vides.
${reglesAge(journal.reglages.anneeNaissance)}
- Personnes : réutilise exactement ces noms quand c'est la même personne : ${noms}. Donne le nom seul, sans l'alias entre parenthèses. Sinon, le nom ou le rôle tel qu'écrit (« ma sœur »).
  N'ajoute pas de personnes que le texte ne mentionne pas.
- Émotions : 1 à 4, intensité 1 à 10 selon le ton du texte. Réutilise de préférence : ${emos}.
- Tags : 1 à 4 thèmes courts en minuscules. Réutilise de préférence : ${tags}.
- Lieu : là où la scène s'est passée (pas une destination ni un projet). Lieu et contexte : courts (quelques mots).
- Émotions : utilise des noms (« tristesse », pas « triste »).`;
  return { systeme, utilisateur: texte };
}

async function iaLocale(modele, systeme, utilisateur) {
  const r = await fetch(OLLAMA_URL + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: modele, stream: false, format: SCHEMA_IA,
      // think:false : les modèles « qui réfléchissent » (qwen3…) passent sinon des minutes
      // à raisonner avant de répondre ; num_predict borne la réponse si le modèle s'égare ;
      // keep_alive garde le modèle en mémoire entre deux fiches.
      think: false, keep_alive: '30m',
      options: { temperature: 0.2, num_predict: 500, num_ctx: 4096 },
      messages: [{ role: 'system', content: systeme }, { role: 'user', content: utilisateur }],
    }),
    signal: AbortSignal.timeout(180000),
  }).catch((e) => {
    if (e.name === 'TimeoutError') throw new Error('Ollama n’a pas répondu en 3 minutes : le modèle est trop lourd pour ce PC, essayez-en un plus petit (voir Réglages).');
    throw new Error('Ollama injoignable : ' + e.message);
  });
  if (!r.ok) throw new Error('Ollama : ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  return JSON.parse(j.message.content);
}

// Appel HTTP direct (fetch) : le projet n'a volontairement aucune dépendance npm.
async function iaCloud(cle, modele, systeme, utilisateur) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': cle,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    body: JSON.stringify({
      model: modele,
      max_tokens: 4000,
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA_IA } },
      system: systeme,
      messages: [{ role: 'user', content: utilisateur }],
    }),
    signal: AbortSignal.timeout(120000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('API Claude : ' + (j.error?.message || r.status));
  if (j.stop_reason === 'refusal') throw new Error('L’IA a refusé de traiter ce texte.');
  const bloc = (j.content || []).find((b) => b.type === 'text');
  if (!bloc) throw new Error('Réponse vide de l’API Claude.');
  return JSON.parse(bloc.text);
}

async function etatOllama() {
  try {
    const r = await fetch(OLLAMA_URL + '/api/tags', { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    return { disponible: true, modeles: (j.models || []).map((m) => m.name) };
  } catch { return { disponible: false, modeles: [] }; }
}

// ---------- API ----------

const COLLECTIONS = {
  events: 'ev', persons: 'pers', seances: 'sea', chapitres: 'chap', humeurs: 'hum',
};

async function handleApi(req, res, url, local) {
  const p = url.pathname;
  const method = req.method;
  const journal = loadJournal();

  if (p === '/api/journal' && method === 'GET') return sendJson(res, 200, journal);

  if (p === '/api/contexte' && method === 'GET') {
    return sendJson(res, 200, { local, portReseau: PORT_RESEAU });
  }

  // CRUD générique : /api/<collection>[/:id]
  let m = p.match(/^\/api\/(events|persons|seances|chapitres|humeurs)(?:\/([\w-]+))?$/);
  if (m) {
    const [, coll, id] = m;
    const liste = journal[coll];
    const maintenant = new Date().toISOString();
    if (method === 'POST' && !id) {
      const body = await readJson(req);
      // humeur : une seule par jour, on remplace
      if (coll === 'humeurs' && body.date) {
        const i = liste.findIndex((h) => h.date === body.date);
        if (i !== -1) { liste[i] = Object.assign({ id: liste[i].id }, body, { modifieLe: maintenant }); saveJournal(journal); return sendJson(res, 200, liste[i]); }
      }
      // id déjà présent : envoi rejoué par un téléphone (réponse perdue) → on ne crée pas de doublon
      if (body.id) {
        const existant = liste.find((e) => e.id === body.id);
        if (existant) return sendJson(res, 200, existant);
      }
      const obj = Object.assign({ id: uid(COLLECTIONS[coll]) }, coll === 'persons' ? { alias: '', note: '' } : {}, body, { modifieLe: maintenant });
      if (coll === 'events' && !obj.creeLe) obj.creeLe = maintenant;
      liste.push(obj);
      saveJournal(journal);
      return sendJson(res, 201, obj);
    }
    const idx = liste.findIndex((e) => e.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'élément introuvable' });
    // Modification faite hors ligne : le téléphone indique la version qu'il avait vue.
    // Si l'élément a changé depuis (sur le PC), on refuse au lieu d'écraser.
    const base = req.headers['x-base-modif'];
    if (base !== undefined && base !== (liste[idx].modifieLe || '-')) {
      return sendJson(res, 409, { error: 'modifié ailleurs entre-temps', actuel: liste[idx] });
    }
    if (method === 'PUT') {
      const body = await readJson(req);
      liste[idx] = Object.assign({ id }, body, { modifieLe: maintenant });
      saveJournal(journal);
      return sendJson(res, 200, liste[idx]);
    }
    if (method === 'DELETE') {
      liste.splice(idx, 1);
      saveJournal(journal);
      return sendJson(res, 200, { ok: true });
    }
  }

  // réglages (hors secrets). Les réglages d'accès réseau ne se changent que depuis le PC.
  if (p === '/api/reglages' && method === 'PUT') {
    const body = await readJson(req);
    if (!local) delete body.acces;
    if (!local && body.ia) delete body.ia.mode;
    for (const [k, v] of Object.entries(body)) {
      journal.reglages[k] = v && typeof v === 'object' && !Array.isArray(v) ? Object.assign({}, journal.reglages[k], v) : v;
    }
    saveJournal(journal);
    if (local) majServeurReseau(journal);
    return sendJson(res, 200, journal.reglages);
  }

  // ----- IA -----
  if (p === '/api/ia/etat' && method === 'GET') {
    const ollama = await etatOllama();
    return sendJson(res, 200, {
      mode: journal.reglages.ia.mode,
      local: ollama,
      cloud: { cleConfiguree: !!(loadPrive().cleApi || process.env.ANTHROPIC_API_KEY) },
    });
  }
  if (p === '/api/ia/cle' && (method === 'PUT' || method === 'DELETE')) {
    if (!local) return sendJson(res, 403, { error: 'à faire depuis le PC' });
    const prive = loadPrive();
    prive.cleApi = method === 'PUT' ? String((await readJson(req)).cle || '').trim() : '';
    savePrive(prive);
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/ia/completer' && method === 'POST') {
    const { texte } = await readJson(req);
    if (!texte || !texte.trim()) return sendJson(res, 400, { error: 'Écrivez d’abord un titre ou une description.' });
    const ia = journal.reglages.ia;
    const { systeme, utilisateur } = promptIA(journal, texte.slice(0, 20000));
    if (ia.mode === 'local') {
      let modele = ia.modeleLocal;
      if (!modele) modele = (await etatOllama()).modeles[0];
      if (!modele) return sendJson(res, 400, { error: 'Ollama n’est pas lancé ou aucun modèle n’est installé (voir Réglages).' });
      return sendJson(res, 200, { source: 'local', modele, resultat: await iaLocale(modele, systeme, utilisateur) });
    }
    if (ia.mode === 'cloud') {
      const cle = loadPrive().cleApi || process.env.ANTHROPIC_API_KEY;
      if (!cle) return sendJson(res, 400, { error: 'Aucune clé API Claude configurée (voir Réglages).' });
      const modele = ia.modeleCloud || 'claude-opus-5-5';
      return sendJson(res, 200, { source: 'cloud', modele, resultat: await iaCloud(cle, modele, systeme, utilisateur) });
    }
    return sendJson(res, 400, { error: 'IA désactivée (voir Réglages).' });
  }

  // ----- sauvegardes -----
  if (p === '/api/sauvegardes' && method === 'GET') return sendJson(res, 200, listeSauvegardes());
  if (p === '/api/sauvegardes' && method === 'POST') {
    if (!local) return sendJson(res, 403, { error: 'à faire depuis le PC' });
    return sendJson(res, 201, { nom: sauvegardeDuJour(true) });
  }
  m = p.match(/^\/api\/sauvegardes\/(journal-[\w-]+\.json)\/restaurer$/);
  if (m && method === 'POST') {
    if (!local) return sendJson(res, 403, { error: 'à faire depuis le PC' });
    const src = path.join(BACKUP_DIR, m[1]);
    if (!fs.existsSync(src)) return sendJson(res, 404, { error: 'sauvegarde introuvable' });
    JSON.parse(fs.readFileSync(src, 'utf8')); // vérifie qu'elle est lisible
    const avant = sauvegardeDuJour(true);    // l'état actuel est gardé
    fs.copyFileSync(src, JOURNAL_FILE);
    return sendJson(res, 200, { ok: true, avant });
  }

  // ----- accès téléphone (depuis le PC uniquement) -----
  if (p.startsWith('/api/acces')) {
    if (!local) return sendJson(res, 403, { error: 'à faire depuis le PC' });
    const prive = loadPrive();
    if (p === '/api/acces' && method === 'GET') {
      return sendJson(res, 200, {
        reseau: journal.reglages.acces.reseau,
        actif: !!serveurReseau,
        erreur: erreurReseau,
        port: PORT_RESEAU,
        adresses: adressesReseau(),
        appareils: prive.appareils.map(({ id, nom, cree, vu, phrase }) => ({ id, nom, cree, vu, phrase: !!phrase })),
        code: codeAppairage && Date.now() < codeAppairage.expire ? { code: codeAppairage.code, expire: codeAppairage.expire } : null,
      });
    }
    if (p === '/api/acces/code' && method === 'POST') {
      const c = nouveauCode();
      return sendJson(res, 201, { code: c.code, expire: c.expire });
    }
    m = p.match(/^\/api\/acces\/appareils(?:\/([\w-]+))?$/);
    if (m && method === 'DELETE') {
      prive.appareils = m[1] ? prive.appareils.filter((a) => a.id !== m[1]) : [];
      savePrive(prive);
      for (const [k, e] of sessions) if (!prive.appareils.some((a) => a.id === e.appareilId)) sessions.delete(k);
      return sendJson(res, 200, { ok: true });
    }
  }

  // POST /api/attachments?name=... — corps = octets du fichier
  if (p === '/api/attachments' && method === 'POST') {
    const name = (url.searchParams.get('name') || 'fichier').replace(/[^\w.\-]+/g, '_');
    const buf = await readBody(req);
    const id = uid('pj');
    const ext = path.extname(name);
    const stored = id + ext;
    fs.writeFileSync(path.join(ATT_DIR, stored), buf);
    return sendJson(res, 201, { id: stored, nom: name, taille: buf.length });
  }

  // GET /api/attachments/:file
  m = p.match(/^\/api\/attachments\/([\w.\-]+)$/);
  if (m && method === 'GET') {
    const filePath = path.normalize(path.join(ATT_DIR, m[1]));
    if (!filePath.startsWith(ATT_DIR)) { res.writeHead(403); return res.end(); }
    if (!fs.existsSync(filePath)) { res.writeHead(404); return res.end('introuvable'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    });
    return fs.createReadStream(filePath).pipe(res);
  }

  // GET /api/export.json — export complet du fichier de données
  if (p === '/api/export.json' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="journal-complet.json"',
      'Cache-Control': 'no-store',
    });
    return res.end(fs.readFileSync(JOURNAL_FILE, 'utf8'));
  }

  sendJson(res, 404, { error: 'route inconnue' });
}

// ---------- serveurs ----------

// Protection : une page web malveillante ne doit pas pouvoir écrire dans le journal.
function origineValide(req) {
  const o = req.headers.origin;
  if (!o || req.method === 'GET' || req.method === 'HEAD') return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

function traiter(req, res, local) {
  const url = new URL(req.url, 'http://localhost');
  if (local) {
    // anti « DNS rebinding » : sur le port local, seul l'hôte local est accepté
    const h = (req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(h)) { res.writeHead(403); return res.end('hôte refusé'); }
  } else {
    if (!loadJournal().reglages.acces.reseau) { res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(PAGE_FERMEE); }
    if (url.pathname === '/appairer' && req.method === 'POST') {
      return gererAppairage(req, res).catch(() => { res.writeHead(500); res.end(); });
    }
    const app = appareilAutorise(req);
    if (app) {
      if (url.pathname.startsWith('/api/')) {
        if (url.pathname === '/api/acces/deverrouiller' || url.pathname === '/api/acces/verrouiller') {
          if (!origineValide(req)) { res.writeHead(403); return res.end('origine refusée'); }
          return gererPhrase(req, res, url, app).catch((e) => sendJson(res, 400, { error: String(e.message || e) }));
        }
        // sans phrase vérifiée, aucune donnée (même pour un téléphone appairé)
        if (!ROUTES_SANS_SESSION.has(url.pathname) && !sessionValide(req, app)) {
          return sendJson(res, 423, { error: 'journal verrouillé : phrase secrète requise', verrouille: true });
        }
      }
      // réémis à chaque visite : convertit les anciens cookies Strict et prolonge la durée
      if (url.pathname === '/api/journal') res.setHeader('Set-Cookie', cookieAppareil(lireCookie(req, 'me_appareil')));
    } else {
      if (url.pathname.startsWith('/api/')) return sendJson(res, 401, { error: 'appareil non appairé' });
      if (/\.(webmanifest|png|svg)$/.test(url.pathname)) return serveStatic(req, res, url.pathname);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(PAGE_APPAIRAGE(''));
    }
  }
  if (!origineValide(req)) { res.writeHead(403); return res.end('origine refusée'); }
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url, local).catch((e) => {
      sendJson(res, e.message === 'body too large' ? 413 : 500, { error: String(e.message || e) });
    });
  } else {
    serveStatic(req, res, url.pathname);
  }
}

const server = http.createServer((req, res) => traiter(req, res, true));

let serveurReseau = null;
let erreurReseau = '';
function majServeurReseau(journal) {
  const voulu = !!journal.reglages.acces.reseau;
  if (voulu && !serveurReseau) {
    erreurReseau = '';
    const s = http.createServer((req, res) => traiter(req, res, false));
    s.on('error', (e) => { erreurReseau = e.message; serveurReseau = null; console.error('  Accès réseau : ' + e.message); });
    s.listen(PORT_RESEAU, '0.0.0.0', () => {
      serveurReseau = s;
      console.log('  Accès téléphone ouvert sur le port ' + PORT_RESEAU + ' (appareils appairés uniquement)');
    });
  } else if (!voulu && serveurReseau) {
    serveurReseau.close();
    serveurReseau.closeAllConnections?.();
    serveurReseau = null;
    console.log('  Accès téléphone fermé');
  }
}

server.listen(PORT, HOST, () => {
  sauvegardeDuJour(false);
  console.log('mes-evenements — serveur local démarré');
  console.log('  URL      : http://' + HOST + ':' + PORT);
  console.log('  Données  : ' + JOURNAL_FILE);
  console.log('  Copies   : ' + BACKUP_DIR);
  try { majServeurReseau(loadJournal()); } catch (e) { console.error(e.message); }
});
