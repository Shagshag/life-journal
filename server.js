#!/usr/bin/env node
/**
 * mes-evenements — local server, NO dependencies.
 *
 * - Listens on 127.0.0.1 (this PC only).
 * - Phone access (optional, disabled by default): a second port opens
 *   on the local network / Tailscale, and each device must be paired with
 *   a one-time code displayed on the PC.
 * - All data lives in ./data/journal.json (readable, exportable),
 *   ./data/attachments/ (attachments) and ./data/sauvegardes/ (daily copies).
 *   Secrets (API key, paired devices) are kept apart in ./data/prive/.
 * - Optional AI: Ollama (local, nothing leaves the PC) or Claude API (only
 *   the current event text and generic rules are sent to Anthropic). Disabled by default.
 *
 * Start:  node server.js   (or npm start)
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
const PRIVATE_DIR = path.join(DATA_DIR, 'prive');
const PRIVATE_FILE = path.join(PRIVATE_DIR, 'prive.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 4317);
const NETWORK_PORT = Number(process.env.PORT_RESEAU || PORT + 10);
const MAX_BACKUPS = 30;
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

for (const d of [DATA_DIR, ATT_DIR, BACKUP_DIR, PRIVATE_DIR]) fs.mkdirSync(d, { recursive: true });

// ---------- persistence ----------

const DEFAULT_QUESTIONS = [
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

function emptyJournal() {
  return { version: 2, persons: [], events: [], seances: [], chapitres: [], humeurs: [], reglages: {} };
}
function applyDefaults(j) {
  for (const k of ['persons', 'events', 'seances', 'chapitres', 'humeurs']) if (!Array.isArray(j[k])) j[k] = [];
  j.reglages = j.reglages && typeof j.reglages === 'object' ? j.reglages : {};
  const r = j.reglages;
  r.ia = Object.assign({ mode: 'off', modeleLocal: '', modeleCloud: 'claude-opus-5-5' }, r.ia);
  if (!Array.isArray(r.questions) || !r.questions.length) r.questions = DEFAULT_QUESTIONS.slice();
  r.acces = Object.assign({ reseau: false }, r.acces);
  if (!('prochaineSeance' in r)) r.prochaineSeance = '';
  if (!('anneeNaissance' in r)) r.anneeNaissance = null; // used to date « quand j'avais 8 ans »
  return j;
}
function loadJournal() {
  try {
    return applyDefaults(JSON.parse(fs.readFileSync(JOURNAL_FILE, 'utf8')));
  } catch (e) {
    if (fs.existsSync(JOURNAL_FILE)) throw new Error('journal.json illisible : ' + e.message + ' (voir data/sauvegardes/)');
    return applyDefaults(emptyJournal());
  }
}

let mutationQueue = Promise.resolve();
function serializeMutation(operation) {
  const result = mutationQueue.then(operation);
  // A failed operation is returned to its caller but must not block later ones.
  mutationQueue = result.catch(() => {});
  return result;
}

function uniqueTempPath(file) {
  return `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
}

function atomicWriteFile(file, data) {
  const tmp = uniqueTempPath(file);
  let renamed = false;
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    fs.renameSync(tmp, file);
    renamed = true;
  } finally {
    if (!renamed) { try { fs.unlinkSync(tmp); } catch { /* already absent */ } }
  }
}

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function rotateBackups(preserve = []) {
  const files = listBackups();
  const keep = new Set(preserve.filter(Boolean));
  // Pinned files count toward the limit; fill the remaining slots newest-first.
  for (const f of files) {
    if (keep.size >= MAX_BACKUPS) break;
    keep.add(f.nom);
  }
  for (const f of files) if (!keep.has(f.nom)) fs.unlinkSync(path.join(BACKUP_DIR, f.nom));
}

// one copy per day, taken BEFORE the first modification of the day
function dailyBackup(force, preserve = []) {
  if (!fs.existsSync(JOURNAL_FILE)) return null;
  const name = 'journal-' + todayStr() + (force ? '-' + new Date().toTimeString().slice(0, 8).replace(/:/g, '') + '-' + crypto.randomBytes(4).toString('hex') : '') + '.json';
  const target = path.join(BACKUP_DIR, name);
  if (!force && fs.existsSync(target)) return null;
  atomicWriteFile(target, fs.readFileSync(JOURNAL_FILE));
  rotateBackups([name, ...preserve]);
  return name;
}
// Response keys (nom, taille, date) are an API contract: do not rename.
function listBackups() {
  return fs.readdirSync(BACKUP_DIR)
    .filter((f) => /^journal-.*\.json$/.test(f))
    .map((f) => { const st = fs.statSync(path.join(BACKUP_DIR, f)); return { nom: f, taille: st.size, date: st.mtime.toISOString() }; })
    .sort((a, b) => b.date.localeCompare(a.date));
}

function saveJournal(journal) {
  dailyBackup(false);
  journal.version = 2;
  atomicWriteFile(JOURNAL_FILE, JSON.stringify(journal, null, 2));
}

function loadPrivate() {
  try { return Object.assign({ cleApi: '', appareils: [] }, JSON.parse(fs.readFileSync(PRIVATE_FILE, 'utf8'))); }
  catch { return { cleApi: '', appareils: [] }; }
}
function savePrivate(p) {
  atomicWriteFile(PRIVATE_FILE, JSON.stringify(p, null, 2));
}

function uid(prefix) {
  return prefix + '-' + crypto.randomBytes(6).toString('hex');
}
let lastModificationMs = 0;
function modificationNow() {
  // Revisions must differ even for multiple writes in the same millisecond.
  lastModificationMs = Math.max(Date.now(), lastModificationMs + 1);
  return new Date(lastModificationMs).toISOString();
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------- HTTP helpers ----------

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

async function streamUpload(req, filePath, limit = 25 * 1024 * 1024) {
  const tmp = uniqueTempPath(filePath);
  let handle = null;
  let closed = false;
  let renamed = false;
  let size = 0;
  const close = async () => {
    if (closed || !handle) return;
    await handle.close();
    closed = true;
  };
  try {
    handle = await fs.promises.open(tmp, 'wx');
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error('body too large');
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, null);
        if (!bytesWritten) throw new Error('upload write failed');
        offset += bytesWritten;
      }
    }
    await close();
    await fs.promises.rename(tmp, filePath);
    renamed = true;
    return size;
  } finally {
    await close().catch(() => {});
    if (!renamed) await fs.promises.rm(tmp, { force: true }).catch(() => {});
  }
}

// Escape a server-controlled value before embedding it in HTML text or an
// attribute value. Browsers unescape attribute values when parsing, so a
// data-i18n key stays the exact catalog key. No value is ever interpolated
// into inline JavaScript.
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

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

function isInsideDir(dir, target) {
  const parent = path.resolve(dir);
  const candidate = path.resolve(target);
  return candidate === parent || candidate.startsWith(parent + path.sep);
}

function serveStatic(req, res, urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch {
    return sendJson(res, 400, { error: 'URL invalide' });
  }
  if (rel.includes('\0')) return sendJson(res, 400, { error: 'URL invalide' });
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!isInsideDir(PUBLIC_DIR, filePath)) {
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

// ---------- network / devices ----------

function networkAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/^(vEthernet|VirtualBox|VMware|docker|br-|veth|Loopback)/i.test(name)) continue;
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [x, y] = a.address.split('.').map(Number);
      const tailscale = x === 100 && y >= 64 && y <= 127;
      out.push({ ip: a.address, interface: name, type: tailscale || /tailscale/i.test(name) ? 'tailscale' : 'local' });
    }
  }
  return out;
}

// pairing code: 6 digits, 10 minutes, 5 attempts
let pairingCode = null; // { code, expiresAt, attempts }
function generatePairingCode() {
  pairingCode = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), expiresAt: Date.now() + 10 * 60000, attempts: 0 };
  return pairingCode;
}
function readCookie(req, name) {
  const c = req.headers.cookie || '';
  const m = c.split(/;\s*/).find((x) => x.startsWith(name + '='));
  if (!m) return '';
  try { return decodeURIComponent(m.slice(name.length + 1)); } catch { return ''; }
}
// SameSite=Lax and not Strict: an app placed on the home screen (Firefox
// Android in particular) is opened like a link from elsewhere, and a Strict
// cookie is then not sent → the phone used to ask for a code at every
// startup. Writes remain protected by validOrigin().
const deviceCookie = (token) => `me_appareil=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${400 * 86400}`;

async function authorizedDevice(req) {
  const token = readCookie(req, 'me_appareil');
  if (!token) return null;
  const h = sha256(token);
  return serializeMutation(() => {
    const privateData = loadPrivate();
    const device = privateData.appareils.find((a) => a.hash === h);
    if (device && Date.now() - (device.vuMs || 0) > 3600000) {
      device.vu = new Date().toISOString();
      device.vuMs = Date.now();
      savePrivate(privateData);
    }
    return device || null;
  });
}

// ---------- phone passphrase ----------
// The phone encrypts its copy of the journal with a passphrase. So that
// the PC delivers nothing to a paired but locked phone, each device must
// also prove it knows the passphrase: it sends a « token » derived from
// the passphrase (PBKDF2 on the phone side; neither the passphrase nor the
// encryption key can be recovered from it). In exchange, a short session is
// opened: cookie me_session, closed as soon as the app goes to the
// background or locks, and after 15 min without a request. First passphrase
// received from a device = passphrase recorded for it. Forgotten passphrase:
// remove the device in Réglages then pair it again.
const SESSION_INACTIVITY_MS = 15 * 60 * 1000;
const sessions = new Map();           // hash(session) -> { deviceId, lastActivityMs }
const passphraseFailures = new Map(); // deviceId -> { count, until }
const SESSIONLESS_ROUTES = new Set(['/api/contexte', '/api/acces/deverrouiller', '/api/acces/verrouiller']);

function validSession(req, device) {
  const s = readCookie(req, 'me_session');
  if (!s) return false;
  const k = sha256(s);
  const e = sessions.get(k);
  if (!e || e.deviceId !== device.id || Date.now() - e.lastActivityMs > SESSION_INACTIVITY_MS) { sessions.delete(k); return false; }
  e.lastActivityMs = Date.now();
  return true;
}

async function handlePassphrase(req, res, url, device) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'méthode' });
  if (url.pathname === '/api/acces/verrouiller') {
    const s = readCookie(req, 'me_session');
    if (s) sessions.delete(sha256(s));
    res.setHeader('Set-Cookie', 'me_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return sendJson(res, 200, { ok: true });
  }
  // /api/acces/deverrouiller { jeton } — request key « jeton » is an API contract
  const token = String((await readJson(req)).jeton || '');
  if (token.length < 32) return sendJson(res, 400, { error: 'jeton invalide' });
  const outcome = await serializeMutation(() => {
    const failure = passphraseFailures.get(device.id);
    if (failure && failure.until > Date.now()) return { status: 429, payload: { error: 'trop d’essais : réessayez dans 15 minutes' } };
    const privateData = loadPrivate();
    const a = privateData.appareils.find((x) => x.id === device.id);
    if (!a) return { status: 401, payload: { error: 'appareil non appairé' } };
    const h = sha256(token);
    if (!a.phrase) {
      a.phrase = h; a.phraseLe = new Date().toISOString();
      savePrivate(privateData);
    } else if (!crypto.timingSafeEqual(Buffer.from(a.phrase, 'hex'), Buffer.from(h, 'hex'))) {
      const n = (failure?.count || 0) + 1;
      passphraseFailures.set(device.id, { count: n >= 10 ? 0 : n, until: n >= 10 ? Date.now() + 15 * 60 * 1000 : 0 });
      return { status: 403, payload: { error: 'le PC connaît une autre phrase pour ce téléphone' } };
    }
    passphraseFailures.delete(device.id);
    return {};
  });
  if (outcome.status) return sendJson(res, outcome.status, outcome.payload);
  const s = crypto.randomBytes(32).toString('base64url');
  sessions.set(sha256(s), { deviceId: device.id, lastActivityMs: Date.now() });
  res.setHeader('Set-Cookie', `me_session=${s}; HttpOnly; SameSite=Strict; Path=/`);
  return sendJson(res, 200, { ok: true });
}

const PAIRING_PAGE = (msg) => `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title data-i18n="mes-evenements — appairage">mes-evenements — appairage</title>
<style>body{font:16px system-ui,sans-serif;background:#f5f6f8;color:#1d2330;display:grid;place-items:center;min-height:100vh;margin:0;padding:20px;box-sizing:border-box}
@media(prefers-color-scheme:dark){body{background:#111318;color:#e7e9ee}.c{background:#1a1d24!important;border-color:#2c313c!important}input{background:#232731!important;color:#e7e9ee!important;border-color:#3a404d!important}}
.c{background:#fff;border:1px solid #e4e7ec;border-radius:16px;padding:28px;max-width:380px;width:100%;box-shadow:0 6px 24px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 8px}p{color:#667085;font-size:14px;line-height:1.5}
input{font-size:28px;letter-spacing:.3em;text-align:center;width:100%;padding:12px;border:1px solid #d0d5dd;border-radius:10px;box-sizing:border-box;margin:12px 0}
button{width:100%;padding:12px;font-size:16px;font-weight:600;border:0;border-radius:10px;background:#5b5bd6;color:#fff}.e{color:#d14343}</style></head>
<body><form class="c" method="post" action="/appairer"><h1 data-i18n="Relier ce téléphone">Relier ce téléphone</h1>
<p><span data-i18n="Sur le PC, ouvrez">Sur le PC, ouvrez</span> <b data-i18n="Réglages → Téléphone">Réglages → Téléphone</b> <span data-i18n="et cliquez sur « Générer un code ». Saisissez-le ici.">et cliquez sur « Générer un code ». Saisissez-le ici.</span></p>
${msg ? `<p class="e" data-i18n="${escapeHtml(msg)}">${escapeHtml(msg)}</p>` : ''}
<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus placeholder="••••••">
<input type="hidden" name="nom" id="nom"><button data-i18n="Valider">Valider</button></form>
<script src="/i18n.js"></script>
<script>if(typeof applyStaticTranslations==='function'){document.documentElement.lang=currentLanguage;applyStaticTranslations();}</script>
<script>document.getElementById('nom').value=(navigator.userAgent.match(/\\(([^;)]+)/)||[])[1]||'téléphone'</script></body></html>`;

const CLOSED_PAGE = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>mes-evenements</title></head><body style="font:16px system-ui;padding:40px;text-align:center;color:#667085">
<h1 style="color:#1d2330;font-size:20px" data-i18n="Accès depuis le téléphone désactivé">Accès depuis le téléphone désactivé</h1>
<p data-i18n="Activez-le sur le PC : Réglages → Téléphone.">Activez-le sur le PC : Réglages → Téléphone.</p>
<script src="/i18n.js"></script>
<script>if(typeof applyStaticTranslations==='function'){document.documentElement.lang=currentLanguage;applyStaticTranslations();}</script>
</body></html>`;

async function handlePairing(req, res) {
  const body = new URLSearchParams((await readBody(req, 4096)).toString('utf8'));
  const code = (body.get('code') || '').trim();
  const outcome = await serializeMutation(() => {
    const c = pairingCode;
    if (!c || Date.now() > c.expiresAt) return { message: 'Aucun code valide : générez-en un nouveau sur le PC.' };
    if (code !== c.code) {
      c.attempts += 1;
      if (c.attempts >= 5) pairingCode = null;
      return { message: c.attempts >= 5 ? 'Trop d’essais : générez un nouveau code sur le PC.' : 'Code incorrect.' };
    }
    pairingCode = null;
    const token = crypto.randomBytes(32).toString('base64url');
    const privateData = loadPrivate();
    privateData.appareils.push({ id: uid('app'), hash: sha256(token), nom: (body.get('nom') || 'téléphone').slice(0, 60), cree: new Date().toISOString(), vu: new Date().toISOString(), vuMs: Date.now() });
    savePrivate(privateData);
    return { token };
  });
  if (outcome.message) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(PAIRING_PAGE(outcome.message));
  }
  res.writeHead(303, {
    'Set-Cookie': deviceCookie(outcome.token),
    Location: '/',
  });
  res.end();
}

// ---------- AI ----------

const AI_SCHEMA = {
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

// Age rule: an age N covers two calendar years (before then after the birthday).
// The calculations are given ready-made: small models make arithmetic mistakes.
function ageRules(year) {
  year = Number(year);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) {
    return '- Un âge (« à 8 ans ») ne permet pas de dater sans année de naissance : precision « inconnue », libellé = l\'âge.';
  }
  const ex = [5, 8, 12, 15, 18].map((n) => `${n} ans → ${year + n}-01-01 à ${year + n + 1}-12-31`).join(' ; ');
  return `- La personne est née en ${year}. Un âge N → « approximative », libellé « vers N ans », du 1er janvier de ${year} + N
  au 31 décembre de ${year} + N + 1. Exemples : ${ex}. « Enfance » → ${year + 3}-01-01 à ${year + 11}-12-31 ;
  « adolescence » → ${year + 12}-01-01 à ${year + 18}-12-31. « En CP » → ${year + 6}-01-01 à ${year + 7}-12-31 ;
  « au collège » → ${year + 11}-09-01 à ${year + 15}-06-30 ; « au lycée » → ${year + 15}-09-01 à ${year + 18}-06-30.`;
}

function buildAiPrompt(journal, text, { includeJournalContext = true } = {}) {
  // Cloud prompts must not disclose the journal: only the current text and
  // generic rules are shared. Local Ollama keeps the richer matching context.
  const names = includeJournalContext ? journal.persons.map((p) => p.nom + (p.alias ? ` (${p.alias})` : '')).join(', ') || 'aucune' : '';
  const tags = includeJournalContext ? [...new Set(journal.events.flatMap((e) => e.tags || []))].join(', ') || 'aucun' : '';
  const emotionNames = includeJournalContext ? [...new Set(journal.events.flatMap((e) => (e.emotions || []).map((x) => x.nom)))].join(', ') || 'aucune' : '';
  const peopleRule = includeJournalContext
    ? `réutilise exactement ces noms quand c'est la même personne : ${names}. Donne le nom seul, sans l'alias entre parenthèses. Sinon, le nom ou le rôle tel qu'écrit (« ma sœur »).`
    : `utilise le nom ou le rôle tel qu'écrit dans le texte (« ma sœur »), sans chercher à identifier une personne du journal.`;
  const emotionContext = includeJournalContext ? ` Réutilise de préférence : ${emotionNames}.` : '';
  const tagContext = includeJournalContext ? ` Réutilise de préférence : ${tags}.` : '';
  const system = `Tu aides à remplir la fiche d'un journal de vie personnel, tenu pour préparer des séances de psychologie.
À partir du texte d'un souvenir, tu proposes les champs structurés. Réponds en français.
Règles :
- Ne déduis que ce que le texte dit ou laisse clairement entendre ; sinon laisse vide (chaîne vide ou liste vide).
- Date : nous sommes le ${todayStr()}. Base-toi UNIQUEMENT sur les indices de date du texte (année, saison, fête, âge, « hier »…).
  Jour précis connu → « exacte » (debut = fin). Période floue → « approximative » avec un libellé repris du texte et des bornes
  qui l'encadrent (une saison = ses mois ; une fête = les jours autour ; une année seule = 1er janvier au 31 décembre).
  Aucun indice de date → « inconnue », champs vides.
${ageRules(includeJournalContext ? journal.reglages.anneeNaissance : null)}
- Personnes : ${peopleRule}
  N'ajoute pas de personnes que le texte ne mentionne pas.
- Émotions : 1 à 4, intensité 1 à 10 selon le ton du texte.${emotionContext}
- Tags : 1 à 4 thèmes courts en minuscules.${tagContext}
- Lieu : là où la scène s'est passée (pas une destination ni un projet). Lieu et contexte : courts (quelques mots).
- Émotions : utilise des noms (« tristesse », pas « triste »).`;
  return { system, user: text };
}

async function aiLocal(model, system, user) {
  const r = await fetch(OLLAMA_URL + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model, stream: false, format: AI_SCHEMA,
      // think:false: « thinking » models (qwen3…) would otherwise spend minutes
      // reasoning before answering; num_predict bounds the response if the model strays;
      // keep_alive keeps the model in memory between two fills.
      think: false, keep_alive: '30m',
      options: { temperature: 0.2, num_predict: 500, num_ctx: 4096 },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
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

// Direct HTTP call (fetch): the project intentionally has no npm dependency.
async function aiCloud(key, model, system, user) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    body: JSON.stringify({
      model: model,
      max_tokens: 4000,
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: AI_SCHEMA } },
      system: system,
      messages: [{ role: 'user', content: user }],
    }),
    signal: AbortSignal.timeout(120000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('API Claude : ' + (j.error?.message || r.status));
  if (j.stop_reason === 'refusal') throw new Error('L’IA a refusé de traiter ce texte.');
  const block = (j.content || []).find((b) => b.type === 'text');
  if (!block) throw new Error('Réponse vide de l’API Claude.');
  return JSON.parse(block.text);
}

async function ollamaStatus() {
  try {
    const r = await fetch(OLLAMA_URL + '/api/tags', { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    return { available: true, models: (j.models || []).map((m) => m.name) };
  } catch { return { available: false, models: [] }; }
}

// ---------- API ----------

const COLLECTIONS = {
  events: 'ev', persons: 'pers', seances: 'sea', chapitres: 'chap', humeurs: 'hum',
};

async function handleApi(req, res, url, local) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/journal' && method === 'GET') return sendJson(res, 200, loadJournal());

  if (p === '/api/contexte' && method === 'GET') {
    return sendJson(res, 200, { local, portReseau: NETWORK_PORT });
  }

  // Agenda reordering is one atomic mutation, not one request per event.
  if (p === '/api/agenda/reorder' && method === 'POST') {
    const body = await readJson(req);
    return serializeMutation(() => {
      const journal = loadJournal();
      if (!body || !Array.isArray(body.ids) || body.ids.length > 1000
        || !body.bases || typeof body.bases !== 'object' || Array.isArray(body.bases)) {
        return sendJson(res, 400, { error: 'requête invalide' });
      }
      const ids = body.ids;
      if (ids.some((id) => typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) || new Set(ids).size !== ids.length) {
        return sendJson(res, 400, { error: 'identifiant invalide' });
      }
      const byId = new Map(journal.events.map((event) => [event.id, event]));
      if (ids.some((id) => !byId.has(id))) return sendJson(res, 404, { error: 'élément introuvable' });
      const currentIds = journal.events.filter((event) => event.aAborder).map((event) => event.id);
      const requestedSet = new Set(ids);
      if (currentIds.length !== ids.length || currentIds.some((id) => !requestedSet.has(id))) {
        return sendJson(res, 409, { error: 'modifié ailleurs entre-temps', actuel: null, agenda: currentIds });
      }
      const currentOrder = journal.events.filter((event) => event.aAborder)
        .sort((a, b) => (a.aAborderOrdre ?? 1e9) - (b.aAborderOrdre ?? 1e9)
          || (a.aAborderDepuis || '').localeCompare(b.aAborderDepuis || ''))
        .map((event) => event.id);
      // A retry after a lost response is a no-op, even though revisions changed.
      if (currentOrder.every((id, index) => id === ids[index])) {
        return sendJson(res, 200, { ok: true, events: ids.map((id) => byId.get(id)) });
      }
      for (const id of ids) {
        const event = byId.get(id);
        if (body.bases[id] !== (event.modifieLe || '-')) {
          return sendJson(res, 409, { error: 'modifié ailleurs entre-temps', actuel: event });
        }
      }
      let changed = false;
      ids.forEach((id, index) => {
        const event = byId.get(id);
        if (event.aAborderOrdre === index) return;
        event.aAborderOrdre = index;
        event.modifieLe = modificationNow();
        changed = true;
      });
      if (changed) saveJournal(journal);
      return sendJson(res, 200, { ok: true, events: ids.map((id) => byId.get(id)) });
    });
  }

  // Creating a report, clearing discussed events, and setting the next session
  // must succeed or fail together. A client-generated ID makes retries idempotent.
  if (p === '/api/session-reports' && method === 'POST') {
    const body = await readJson(req);
    return serializeMutation(() => {
      const journal = loadJournal();
      if (!body || (body.id !== undefined && (typeof body.id !== 'string' || !/^[\w-]{1,64}$/.test(body.id)))) {
        return sendJson(res, 400, { error: 'identifiant invalide' });
      }
      if (body.id) {
        const existing = journal.seances.find((session) => session.id === body.id);
        if (existing) return sendJson(res, 200, { session: existing, events: [], prochaineSeance: journal.reglages.prochaineSeance || '' });
      }
      const ids = body.evenements;
      if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)
        || !Array.isArray(ids) || ids.length > 1000 || new Set(ids).size !== ids.length
        || ids.some((id) => typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id))
        || ['notes', 'compris', 'pistes'].some((key) => typeof body[key] !== 'string')
        || !(body.humeurApres === null || (Number.isInteger(body.humeurApres) && body.humeurApres >= 1 && body.humeurApres <= 10))
        || typeof body.prochaineSeance !== 'string'
        || (body.prochaineSeance && !/^\d{4}-\d{2}-\d{2}$/.test(body.prochaineSeance))
        || typeof body.baseProchaineSeance !== 'string'
        || !body.bases || typeof body.bases !== 'object' || Array.isArray(body.bases)) {
        return sendJson(res, 400, { error: 'requête invalide' });
      }
      if ((journal.reglages.prochaineSeance || '') !== body.baseProchaineSeance) {
        return sendJson(res, 409, {
          error: 'modifié ailleurs entre-temps', actuel: null,
          prochaineSeance: journal.reglages.prochaineSeance || '',
        });
      }
      const byId = new Map(journal.events.map((event) => [event.id, event]));
      if (ids.some((id) => !byId.has(id))) return sendJson(res, 404, { error: 'élément introuvable' });
      for (const id of ids) {
        const event = byId.get(id);
        if (body.bases[id] !== (event.modifieLe || '-')) {
          return sendJson(res, 409, { error: 'modifié ailleurs entre-temps', actuel: event });
        }
      }
      const session = {
        id: body.id || uid('sea'),
        date: body.date,
        notes: body.notes,
        compris: body.compris,
        pistes: body.pistes,
        humeurApres: body.humeurApres,
        evenements: [...ids],
        modifieLe: modificationNow(),
      };
      journal.seances.push(session);
      for (const id of ids) {
        const event = byId.get(id);
        if (!event.aAborder) continue;
        event.aAborder = false;
        event.aAborderOrdre = null;
        event.modifieLe = modificationNow();
      }
      journal.reglages.prochaineSeance = body.prochaineSeance;
      saveJournal(journal);
      return sendJson(res, 201, {
        session,
        events: ids.map((id) => byId.get(id)),
        prochaineSeance: journal.reglages.prochaineSeance,
      });
    });
  }

  // Generic CRUD: /api/<collection>[/:id]
  let m = p.match(/^\/api\/(events|persons|seances|chapitres|humeurs)(?:\/([\w-]+))?$/);
  if (m) {
    const [, coll, id] = m;
    if (method === 'POST' && !id) {
      const body = await readJson(req);
      return serializeMutation(() => {
        const journal = loadJournal();
        const list = journal[coll];
        const now = modificationNow();
        if (body.id !== undefined && (typeof body.id !== 'string' || !/^[\w-]{1,64}$/.test(body.id))) {
          return sendJson(res, 400, { error: 'identifiant invalide' });
        }
        // mood: only one per day, we replace it without changing its ID
        if (coll === 'humeurs' && body.date) {
          const i = list.findIndex((h) => h.date === body.date);
          if (i !== -1) {
            const base = req.headers['x-base-modif'];
            if (base !== undefined && base !== (list[i].modifieLe || '-')) {
              return sendJson(res, 409, { error: 'modifié ailleurs entre-temps', actuel: list[i] });
            }
            list[i] = Object.assign({}, body, { id: list[i].id, modifieLe: now });
            saveJournal(journal);
            return sendJson(res, 200, list[i]);
          }
        }
        // id already present: replayed send from a phone (lost response) → don't create a duplicate
        if (body.id) {
          const existing = list.find((e) => e.id === body.id);
          if (existing) return sendJson(res, 200, existing);
        }
        const obj = Object.assign({ id: uid(COLLECTIONS[coll]) }, coll === 'persons' ? { alias: '', note: '' } : {}, body, { modifieLe: now });
        if (coll === 'events' && !obj.creeLe) obj.creeLe = now;
        list.push(obj);
        saveJournal(journal);
        return sendJson(res, 201, obj);
      });
    }
    if ((method === 'PUT' || method === 'DELETE') && id) {
      const body = method === 'PUT' ? await readJson(req) : null;
      return serializeMutation(() => {
        const journal = loadJournal();
        const list = journal[coll];
        const idx = list.findIndex((e) => e.id === id);
        if (idx === -1) return sendJson(res, 404, { error: 'élément introuvable' });
        // Check the revision only after reloading the latest state in the queue.
        const base = req.headers['x-base-modif'];
        if (base !== undefined && base !== (list[idx].modifieLe || '-')) {
          return sendJson(res, 409, { error: 'modifié ailleurs entre-temps', actuel: list[idx] });
        }
        const now = modificationNow();
        if (method === 'PUT') {
          list[idx] = Object.assign({}, body, { id, modifieLe: now });
          saveJournal(journal);
          return sendJson(res, 200, list[idx]);
        }
        list.splice(idx, 1);
        saveJournal(journal);
        return sendJson(res, 200, { ok: true });
      });
    }
    // Preserve the existing errors for unsupported methods on these routes.
    const journal = loadJournal();
    const list = journal[coll];
    const idx = list.findIndex((e) => e.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'élément introuvable' });
    const base = req.headers['x-base-modif'];
    if (base !== undefined && base !== (list[idx].modifieLe || '-')) {
      return sendJson(res, 409, { error: 'modifié ailleurs entre-temps', actuel: list[idx] });
    }
  }

  // settings (excluding secrets). Network access settings only change from the PC.
  if (p === '/api/reglages' && method === 'PUT') {
    const body = await readJson(req);
    if (!local) delete body.acces;
    if (!local && body.ia) delete body.ia.mode;
    return serializeMutation(() => {
      const journal = loadJournal();
      for (const [k, v] of Object.entries(body)) {
        journal.reglages[k] = v && typeof v === 'object' && !Array.isArray(v) ? Object.assign({}, journal.reglages[k], v) : v;
      }
      saveJournal(journal);
      if (local) updateNetworkServer(journal);
      return sendJson(res, 200, journal.reglages);
    });
  }

  // ----- AI -----
  if (p === '/api/ia/etat' && method === 'GET') {
    const journal = loadJournal();
    const ollama = await ollamaStatus();
    // Response keys (disponible, modeles, cleConfiguree) are an API contract.
    return sendJson(res, 200, {
      mode: journal.reglages.ia.mode,
      local: { disponible: ollama.available, modeles: ollama.models },
      cloud: { cleConfiguree: !!(loadPrivate().cleApi || process.env.ANTHROPIC_API_KEY) },
    });
  }
  if (p === '/api/ia/cle' && (method === 'PUT' || method === 'DELETE')) {
    if (!local) return sendJson(res, 403, { error: 'à faire depuis le PC' });
    const key = method === 'PUT' ? String((await readJson(req)).cle || '').trim() : '';
    return serializeMutation(() => {
      const privateData = loadPrivate();
      privateData.cleApi = key;
      savePrivate(privateData);
      return sendJson(res, 200, { ok: true });
    });
  }
  if (p === '/api/ia/completer' && method === 'POST') {
    // Request key « texte » and response keys « modele »/« resultat » are an API contract.
    const { texte: text } = await readJson(req);
    if (!text || !text.trim()) return sendJson(res, 400, { error: 'Écrivez d’abord un titre ou une description.' });
    const journal = loadJournal();
    const ia = journal.reglages.ia;
    const content = text.slice(0, 20000);
    if (ia.mode === 'local') {
      const { system, user } = buildAiPrompt(journal, content);
      let model = ia.modeleLocal;
      if (!model) model = (await ollamaStatus()).models[0];
      if (!model) return sendJson(res, 400, { error: 'Ollama n’est pas lancé ou aucun modèle n’est installé (voir Réglages).' });
      return sendJson(res, 200, { source: 'local', modele: model, resultat: await aiLocal(model, system, user) });
    }
    if (ia.mode === 'cloud') {
      const { system, user } = buildAiPrompt(journal, content, { includeJournalContext: false });
      const key = loadPrivate().cleApi || process.env.ANTHROPIC_API_KEY;
      if (!key) return sendJson(res, 400, { error: 'Aucune clé API Claude configurée (voir Réglages).' });
      const model = ia.modeleCloud || 'claude-opus-5-5';
      return sendJson(res, 200, { source: 'cloud', modele: model, resultat: await aiCloud(key, model, system, user) });
    }
    return sendJson(res, 400, { error: 'IA désactivée (voir Réglages).' });
  }

  // ----- backups -----
  if (p === '/api/sauvegardes' && method === 'GET') return sendJson(res, 200, listBackups());
  if (p === '/api/sauvegardes' && method === 'POST') {
    if (!local) return sendJson(res, 403, { error: 'à faire depuis le PC' });
    return serializeMutation(() => sendJson(res, 201, { nom: dailyBackup(true) }));
  }
  m = p.match(/^\/api\/sauvegardes\/(journal-[\w-]+\.json)\/restaurer$/);
  if (m && method === 'POST') {
    if (!local) return sendJson(res, 403, { error: 'à faire depuis le PC' });
    return serializeMutation(() => {
      const src = path.join(BACKUP_DIR, m[1]);
      if (!fs.existsSync(src)) return sendJson(res, 404, { error: 'sauvegarde introuvable' });
      // Keep the source in memory and preserve it during the pre-restore rotation.
      const contents = fs.readFileSync(src);
      JSON.parse(contents.toString('utf8'));
      const previousBackup = dailyBackup(true, [m[1]]);
      atomicWriteFile(JOURNAL_FILE, contents);
      rotateBackups([previousBackup, m[1]].filter(Boolean));
      return sendJson(res, 200, { ok: true, avant: previousBackup });
    });
  }

  // ----- phone access (from the PC only) -----
  if (p.startsWith('/api/acces')) {
    if (!local) return sendJson(res, 403, { error: 'à faire depuis le PC' });
    if (p === '/api/acces' && method === 'GET') {
      const journal = loadJournal();
      const privateData = loadPrivate();
      // Response keys (reseau, actif, erreur, adresses, appareils, expire) are an API contract.
      return sendJson(res, 200, {
        reseau: journal.reglages.acces.reseau,
        actif: !!networkServer,
        erreur: networkError,
        port: NETWORK_PORT,
        adresses: networkAddresses(),
        appareils: privateData.appareils.map(({ id, nom, cree, vu, phrase }) => ({ id, nom, cree, vu, phrase: !!phrase })),
        code: pairingCode && Date.now() < pairingCode.expiresAt ? { code: pairingCode.code, expire: pairingCode.expiresAt } : null,
      });
    }
    if (p === '/api/acces/code' && method === 'POST') {
      return serializeMutation(() => {
        const c = generatePairingCode();
        return sendJson(res, 201, { code: c.code, expire: c.expiresAt });
      });
    }
    m = p.match(/^\/api\/acces\/appareils(?:\/([\w-]+))?$/);
    if (m && method === 'DELETE') {
      return serializeMutation(() => {
        const privateData = loadPrivate();
        privateData.appareils = m[1] ? privateData.appareils.filter((a) => a.id !== m[1]) : [];
        savePrivate(privateData);
        for (const [k, e] of sessions) if (!privateData.appareils.some((a) => a.id === e.deviceId)) sessions.delete(k);
        return sendJson(res, 200, { ok: true });
      });
    }
  }

  // POST /api/attachments?name=... — body = file bytes
  if (p === '/api/attachments' && method === 'POST') {
    const name = (url.searchParams.get('name') || 'fichier').replace(/[^\w.\-]+/g, '_');
    const id = uid('pj');
    const ext = path.extname(name);
    const stored = id + ext;
    const size = await streamUpload(req, path.join(ATT_DIR, stored));
    return sendJson(res, 201, { id: stored, nom: name, taille: size });
  }

  // GET /api/attachments/:file
  m = p.match(/^\/api\/attachments\/([\w.\-]+)$/);
  if (m && method === 'GET') {
    const filePath = path.normalize(path.join(ATT_DIR, m[1]));
    if (!isInsideDir(ATT_DIR, filePath)) { res.writeHead(403); return res.end(); }
    let stat;
    try { stat = await fs.promises.stat(filePath); } catch { res.writeHead(404); return res.end('introuvable'); }
    if (!stat.isFile()) { res.writeHead(404); return res.end('introuvable'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
    });
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    res.on('close', () => stream.destroy());
    return;
  }

  // GET /api/export.json — full export of the data file
  if (p === '/api/export.json' && method === 'GET') {
    let data;
    try { data = await fs.promises.readFile(JOURNAL_FILE); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      data = Buffer.from(JSON.stringify(loadJournal(), null, 2));
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="journal-complet.json"',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
    });
    return res.end(data);
  }

  sendJson(res, 404, { error: 'route inconnue' });
}

// ---------- servers ----------

// Protection: a malicious web page must not be able to write into the journal.
function validOrigin(req) {
  const o = req.headers.origin;
  if (!o || req.method === 'GET' || req.method === 'HEAD') return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

async function handleRequest(req, res, local) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch {
    return sendJson(res, 400, { error: 'URL invalide' });
  }
  if (local) {
    // anti « DNS rebinding »: on the local port, only the local host is accepted
    const h = (req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(h)) { res.writeHead(403); return res.end('hôte refusé'); }
  } else {
    // The pairing and access-closed pages below load /i18n.js for their
    // translations. It is a static catalog without any secret, so it stays
    // reachable even before pairing or while phone access is disabled.
    if (url.pathname === '/i18n.js') return serveStatic(req, res, url.pathname);
    if (!loadJournal().reglages.acces.reseau) { res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(CLOSED_PAGE); }
    if (url.pathname === '/appairer' && req.method === 'POST') {
      return handlePairing(req, res).catch(() => { res.writeHead(500); res.end(); });
    }
    const device = await authorizedDevice(req);
    if (device) {
      if (url.pathname.startsWith('/api/')) {
        if (url.pathname === '/api/acces/deverrouiller' || url.pathname === '/api/acces/verrouiller') {
          if (!validOrigin(req)) { res.writeHead(403); return res.end('origine refusée'); }
          return handlePassphrase(req, res, url, device).catch((e) => sendJson(res, 400, { error: String(e.message || e) }));
        }
        // without a verified passphrase, no data (even for a paired phone)
        if (!SESSIONLESS_ROUTES.has(url.pathname) && !validSession(req, device)) {
          return sendJson(res, 423, { error: 'journal verrouillé : phrase secrète requise', verrouille: true });
        }
      }
      // re-issued at each visit: converts old Strict cookies and extends the duration
      if (url.pathname === '/api/journal') res.setHeader('Set-Cookie', deviceCookie(readCookie(req, 'me_appareil')));
    } else {
      if (url.pathname.startsWith('/api/')) return sendJson(res, 401, { error: 'appareil non appairé' });
      if (/\.(webmanifest|png|svg)$/.test(url.pathname)) return serveStatic(req, res, url.pathname);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(PAIRING_PAGE(''));
    }
  }
  if (!validOrigin(req)) { res.writeHead(403); return res.end('origine refusée'); }
  if (url.pathname.startsWith('/api/')) {
    await handleApi(req, res, url, local).catch((e) => {
      sendJson(res, e.message === 'body too large' ? 413 : 500, { error: String(e.message || e) });
    });
  } else {
    serveStatic(req, res, url.pathname);
  }
}

function onRequest(req, res, local) {
  req.on('error', () => res.destroy());
  res.on('error', () => {}); // response errors are also handled by the stream callbacks
  handleRequest(req, res, local).catch((e) => {
    if (res.headersSent) { res.end(); return; }
    sendJson(res, 500, { error: String(e.message || e) });
  });
}
function onClientError(error, socket) {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
}

const server = http.createServer((req, res) => onRequest(req, res, true));
server.on('clientError', onClientError);

let networkServer = null;
let networkError = '';
function updateNetworkServer(journal) {
  const desired = !!journal.reglages.acces.reseau;
  if (desired && !networkServer) {
    networkError = '';
    const s = http.createServer((req, res) => onRequest(req, res, false));
    s.on('clientError', onClientError);
    s.on('error', (e) => { networkError = e.message; networkServer = null; console.error('  Accès réseau : ' + e.message); });
    s.listen(NETWORK_PORT, '0.0.0.0', () => {
      networkServer = s;
      console.log('  Accès téléphone ouvert sur le port ' + NETWORK_PORT + ' (appareils appairés uniquement)');
    });
  } else if (!desired && networkServer) {
    networkServer.close();
    networkServer.closeAllConnections?.();
    networkServer = null;
    console.log('  Accès téléphone fermé');
  }
}

server.listen(PORT, HOST, () => {
  dailyBackup(false);
  console.log('mes-evenements — serveur local démarré');
  console.log('  URL      : http://' + HOST + ':' + PORT);
  console.log('  Données  : ' + JOURNAL_FILE);
  console.log('  Copies   : ' + BACKUP_DIR);
  try { updateNetworkServer(loadJournal()); } catch (e) { console.error(e.message); }
});
