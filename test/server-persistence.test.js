'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function request(port, route, options = {}) {
  return new Promise((resolve, reject) => {
    const body = options.body === undefined ? null
      : Buffer.isBuffer(options.body) ? options.body
        : typeof options.body === 'string' ? Buffer.from(options.body)
          : Buffer.from(JSON.stringify(options.body));
    const headers = { ...(options.headers || {}) };
    if (body) {
      headers['Content-Length'] = body.length;
      if (!headers['Content-Type'] && !Buffer.isBuffer(options.body) && typeof options.body !== 'string') {
        headers['Content-Type'] = 'application/json';
      }
    }
    const req = http.request({
      host: '127.0.0.1', port, path: route,
      method: options.method || 'GET', headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.once('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  await exited;
}

async function withServer(run, setup = null) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-journal-persistence-'));
  if (setup) await setup(dataDir);
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, JOURNAL_DATA_DIR: dataDir, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}: ${logs}`);
      try { ready = (await request(port, '/api/contexte')).status === 200; } catch { /* not ready */ }
      if (!ready) await delay(100);
    }
    if (!ready) throw new Error(`server readiness timeout: ${logs}`);
    await run({ port, dataDir, logs: () => logs });
  } finally {
    await stopChild(child);
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

function syntheticJournal(title) {
  return {
    version: 2,
    persons: [],
    events: [{
      id: 'ev-synthetic', titre: title, description: '', type: 'evenement',
      debut: { precision: 'inconnue', valeur: '', label: 'date inconnue', borneInf: null, borneSup: null },
      fin: null, personnes: [], emotions: [], tags: [], liens: [], piecesJointes: [],
    }],
    seances: [], chapitres: [], humeurs: [], reglages: {},
  };
}

function workflowJournal() {
  const event = (id, rank) => ({
    id, titre: 'Synthetic ' + id, aAborder: true, aAborderOrdre: rank,
    aAborderDepuis: '2026-01-01T00:00:00.000Z', modifieLe: '2026-01-01T00:00:00.00' + rank + 'Z',
  });
  return {
    version: 2, persons: [], events: [event('ev-a', 0), event('ev-b', 1), event('ev-c', 2)],
    seances: [], chapitres: [], humeurs: [], reglages: { prochaineSeance: '' },
  };
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function assertNoTempFiles(dataDir) {
  const temporary = [];
  for (const entry of fs.readdirSync(dataDir, { recursive: true })) {
    if (String(entry).endsWith('.tmp')) temporary.push(String(entry));
  }
  assert.deepEqual(temporary, []);
}

async function createEvent(port, title) {
  const response = await request(port, '/api/events', {
    method: 'POST',
    body: {
      titre: title,
      debut: { precision: 'inconnue', valeur: '', label: 'date inconnue', borneInf: null, borneSup: null },
    },
  });
  assert.equal(response.status, 201);
  return response.json;
}

function slowJsonPut(port, route, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  const split = Math.floor(payload.length / 2);
  let req;
  const response = new Promise((resolve, reject) => {
    req = http.request({
      host: '127.0.0.1', port, path: route, method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, json: JSON.parse(text) });
      });
    });
    req.once('error', reject);
  });
  req.flushHeaders();
  req.write(payload.subarray(0, split));
  return {
    response,
    finish() { req.end(payload.subarray(split)); },
  };
}

test('serialized mutations preserve concurrent updates, IDs, and revision conflicts', { timeout: 30000 }, async () => {
  await withServer(async ({ port, dataDir }) => {
    const eventA = await createEvent(port, 'A original');
    const eventB = await createEvent(port, 'B original');
    const invalidId = await request(port, '/api/events', {
      method: 'POST', body: { id: 'bad/id', titre: 'Invalid ID' },
    });
    assert.equal(invalidId.status, 400);

    const slowA = slowJsonPut(port, `/api/events/${eventA.id}`, {
      ...eventA, id: 'ev-override', titre: 'A updated',
    }, { 'X-Base-Modif': eventA.modifieLe });
    await delay(150); // A is paused in the body; B must not be lost when A finishes.
    const responseB = await request(port, `/api/events/${eventB.id}`, {
      method: 'PUT',
      headers: { 'X-Base-Modif': eventB.modifieLe },
      body: { ...eventB, id: 'ev-override-b', titre: 'B updated' },
    });
    assert.equal(responseB.status, 200);
    slowA.finish();
    const responseA = await slowA.response;
    assert.equal(responseA.status, 200);
    assert.equal(responseA.json.id, eventA.id);

    let journal = (await request(port, '/api/journal')).json;
    assert.equal(journal.events.find((e) => e.id === eventA.id).titre, 'A updated');
    assert.equal(journal.events.find((e) => e.id === eventB.id).titre, 'B updated');
    assertNoTempFiles(dataDir);

    const current = journal.events.find((e) => e.id === eventA.id);
    const staleBase = current.modifieLe;
    await delay(5);
    const [first, second] = await Promise.all([
      request(port, `/api/events/${eventA.id}`, {
        method: 'PUT', headers: { 'X-Base-Modif': staleBase }, body: { ...current, titre: 'first writer' },
      }),
      request(port, `/api/events/${eventA.id}`, {
        method: 'PUT', headers: { 'X-Base-Modif': staleBase }, body: { ...current, titre: 'second writer' },
      }),
    ]);
    assert.deepEqual([first.status, second.status].sort((a, b) => a - b), [200, 409]);
    const winner = first.status === 200 ? first : second;
    assert.notEqual(winner.json.modifieLe, staleBase);

    const mood = (await request(port, '/api/humeurs', {
      method: 'POST', body: { date: '2026-01-01', note: 5, mot: '' },
    })).json;
    const updatedMoodResponse = await request(port, '/api/humeurs', {
      method: 'POST',
      headers: { 'X-Base-Modif': mood.modifieLe },
      body: { id: 'hum-override', date: '2026-01-01', note: 7, mot: 'updated' },
    });
    assert.equal(updatedMoodResponse.status, 200);
    assert.equal(updatedMoodResponse.json.id, mood.id);
    const staleMood = await request(port, '/api/humeurs', {
      method: 'POST',
      headers: { 'X-Base-Modif': 'stale-revision' },
      body: { date: '2026-01-01', note: 1, mot: '' },
    });
    assert.equal(staleMood.status, 409);

    journal = (await request(port, '/api/journal')).json;
    assert.equal(journal.humeurs.find((h) => h.date === '2026-01-01').note, 7);
    assertNoTempFiles(dataDir);
  });
});

test('restore preserves the oldest backup until the atomic restore succeeds', { timeout: 30000 }, async () => {
  await withServer(async ({ port, dataDir }) => {
    const backupDir = path.join(dataDir, 'sauvegardes');
    const sourceName = 'journal-2020-01-00.json';
    const restore = await request(port, `/api/sauvegardes/${sourceName}/restaurer`, { method: 'POST' });
    assert.equal(restore.status, 200, restore.text);
    assert.equal(restore.json.ok, true);
    assert.ok(restore.json.avant);

    const journal = (await request(port, '/api/journal')).json;
    assert.equal(journal.events[0].titre, 'restore-marker');
    const backups = (await request(port, '/api/sauvegardes')).json;
    assert.equal(backups.length, 30);
    assert.ok(fs.existsSync(path.join(backupDir, sourceName)));
    assertNoTempFiles(dataDir);

    // A malformed source is rejected before any rotation and remains available.
    const invalidName = 'journal-2020-01-00.json';
    const invalidPath = path.join(backupDir, invalidName);
    fs.writeFileSync(invalidPath, '{not valid json');
    const old = new Date(Date.now() - 100000);
    fs.utimesSync(invalidPath, old, old);
    const before = fs.readFileSync(path.join(dataDir, 'journal.json'), 'utf8');
    const failed = await request(port, `/api/sauvegardes/${invalidName}/restaurer`, { method: 'POST' });
    assert.equal(failed.status, 500);
    assert.ok(fs.existsSync(invalidPath));
    assert.equal(fs.readFileSync(path.join(dataDir, 'journal.json'), 'utf8'), before);
    assertNoTempFiles(dataDir);
  }, (dataDir) => {
    const backupDir = path.join(dataDir, 'sauvegardes');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'journal.json'), JSON.stringify(syntheticJournal('current-state')));
    const now = Date.now();
    for (let i = 0; i < 29; i += 1) {
      const name = i === 0 ? 'journal-2020-01-00.json' : `journal-2020-01-${String(i).padStart(2, '0')}.json`;
      const file = path.join(backupDir, name);
      fs.writeFileSync(file, JSON.stringify(syntheticJournal(i === 0 ? 'restore-marker' : `backup-${i}`)));
      const timestamp = new Date(now - 100000 + i * 1000);
      fs.utimesSync(file, timestamp, timestamp);
    }
    // Avoid the startup daily copy and its rotation: this newest file is today's copy.
    const daily = path.join(backupDir, `journal-${todayStr()}.json`);
    fs.writeFileSync(daily, JSON.stringify(syntheticJournal('current-state')));
    const timestamp = new Date(now);
    fs.utimesSync(daily, timestamp, timestamp);
  });
});

test('cloud prompt excludes every synthetic journal-context marker', () => {
  const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const start = source.indexOf('function ageRules');
  const end = source.indexOf('async function aiLocal');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ todayStr: () => '2026-12-23' });
  vm.runInContext(source.slice(start, end), context);
  const journal = {
    persons: [{ nom: 'PRIVATE_NAME', alias: 'PRIVATE_ALIAS' }],
    events: [{ tags: ['PRIVATE_TAG'], emotions: [{ nom: 'PRIVATE_EMOTION', intensite: 5 }] }],
    reglages: { anneeNaissance: 1977 },
  };
  const local = context.buildAiPrompt(journal, 'CURRENT_TEXT');
  for (const marker of ['PRIVATE_NAME', 'PRIVATE_ALIAS', 'PRIVATE_TAG', 'PRIVATE_EMOTION', '1977']) {
    assert.ok(local.system.includes(marker), marker);
  }
  const cloud = context.buildAiPrompt(journal, 'CURRENT_TEXT', { includeJournalContext: false });
  assert.equal(cloud.user, 'CURRENT_TEXT');
  for (const marker of ['PRIVATE_NAME', 'PRIVATE_ALIAS', 'PRIVATE_TAG', 'PRIVATE_EMOTION', '1977']) {
    assert.ok(!cloud.system.includes(marker), marker);
    assert.ok(!cloud.user.includes(marker), marker);
  }
  assert.ok(source.includes('buildAiPrompt(journal, content, { includeJournalContext: false })'));
});

test('malformed paths and attachment failures do not crash the server', { timeout: 30000 }, async () => {
  await withServer(async ({ port, dataDir }) => {
    assert.equal((await request(port, '//')).status, 400);
    assert.equal((await request(port, '/%E0%A4%A')).status, 400);
    assert.equal((await request(port, '/..%2fpublicity%2fx')).status, 403);
    assert.equal((await request(port, '/api/contexte')).status, 200);

    const emptyExport = await request(port, '/api/export.json');
    assert.equal(emptyExport.status, 200);
    assert.equal(emptyExport.json.version, 2);
    assert.deepEqual(emptyExport.json.events, []);

    const upload = await request(port, '/api/attachments?name=synthetic.txt', {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'synthetic content',
    });
    assert.equal(upload.status, 201, upload.text);
    assert.equal(upload.json.taille, Buffer.byteLength('synthetic content'));
    const download = await request(port, `/api/attachments/${upload.json.id}`);
    assert.equal(download.status, 200);
    assert.equal(download.text, 'synthetic content');
    assert.equal((await request(port, '/api/attachments/pj-missing.txt')).status, 404);

    const aborted = http.request({
      host: '127.0.0.1', port, path: '/api/attachments?name=aborted.txt', method: 'POST',
      headers: { 'Content-Length': 1000 },
    });
    aborted.on('error', () => {});
    aborted.write('short');
    aborted.destroy();
    await delay(150);
    assert.equal((await request(port, '/api/contexte')).status, 200);
    assertNoTempFiles(dataDir);
  });
});

test('agenda reorder is atomic and rejects stale revisions or membership changes', { timeout: 30000 }, async () => {
  await withServer(async ({ port, dataDir }) => {
    const initial = (await request(port, '/api/journal')).json;
    const initialBackupCount = (await request(port, '/api/sauvegardes')).json.length;
    const bases = Object.fromEntries(initial.events.map((event) => [event.id, event.modifieLe]));
    const ids = ['ev-c', 'ev-a', 'ev-b'];

    const stale = await request(port, '/api/agenda/reorder', {
      method: 'POST', body: { ids, bases: { ...bases, 'ev-a': 'stale-revision' } },
    });
    assert.equal(stale.status, 409);
    assert.deepEqual((await request(port, '/api/journal')).json, initial);
    assert.equal((await request(port, '/api/sauvegardes')).json.length, initialBackupCount);

    const malformed = await request(port, '/api/agenda/reorder', {
      method: 'POST', body: { ids },
    });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.json.error, 'requête invalide');
    assert.deepEqual((await request(port, '/api/journal')).json, initial);

    const reordered = await request(port, '/api/agenda/reorder', {
      method: 'POST', body: { ids, bases },
    });
    assert.equal(reordered.status, 200, reordered.text);
    const after = (await request(port, '/api/journal')).json;
    assert.deepEqual(after.events.slice().sort((a, b) => a.aAborderOrdre - b.aAborderOrdre).map((event) => event.id), ids);
    assert.equal(after.events.find((event) => event.id === 'ev-a').titre, 'Synthetic ev-a');
    assert.equal((await request(port, '/api/sauvegardes')).json.length, initialBackupCount);
    assertNoTempFiles(dataDir);

    const replay = await request(port, '/api/agenda/reorder', {
      method: 'POST', body: { ids, bases },
    });
    assert.equal(replay.status, 200);
    assert.deepEqual((await request(port, '/api/journal')).json, after);
    assert.equal((await request(port, '/api/sauvegardes')).json.length, initialBackupCount);

    const added = await request(port, '/api/events', {
      method: 'POST', body: { id: 'ev-d', titre: 'Synthetic ev-d', aAborder: true, aAborderOrdre: 3 },
    });
    assert.equal(added.status, 201);
    const beforeConflict = (await request(port, '/api/journal')).json;
    const currentBases = Object.fromEntries(beforeConflict.events.filter((event) => event.id !== 'ev-d').map((event) => [event.id, event.modifieLe]));
    const membershipConflict = await request(port, '/api/agenda/reorder', {
      method: 'POST', body: { ids, bases: currentBases },
    });
    assert.equal(membershipConflict.status, 409);
    assert.deepEqual(membershipConflict.json.agenda.sort(), ['ev-a', 'ev-b', 'ev-c', 'ev-d']);
    assert.deepEqual((await request(port, '/api/journal')).json, beforeConflict);
  }, async (dataDir) => {
    fs.writeFileSync(path.join(dataDir, 'journal.json'), JSON.stringify(workflowJournal()));
  });
});

test('session report creation is atomic, revision-checked, and idempotent', { timeout: 30000 }, async () => {
  await withServer(async ({ port, dataDir }) => {
    const initial = (await request(port, '/api/journal')).json;
    const initialBackupCount = (await request(port, '/api/sauvegardes')).json.length;
    const bases = Object.fromEntries(initial.events.map((event) => [event.id, event.modifieLe]));
    const report = {
      id: 'sea-synthetic-report', date: '2026-01-15', notes: 'Synthetic notes',
      compris: 'Synthetic understanding', pistes: 'Synthetic next steps', humeurApres: 7,
      evenements: ['ev-a'], prochaineSeance: '2026-02-01', baseProchaineSeance: '',
      bases: { 'ev-a': bases['ev-a'] },
    };

    const stale = await request(port, '/api/session-reports', {
      method: 'POST', body: { ...report, id: 'sea-stale', bases: { 'ev-a': 'stale-revision' } },
    });
    assert.equal(stale.status, 409);
    assert.deepEqual((await request(port, '/api/journal')).json, initial);
    assert.equal((await request(port, '/api/sauvegardes')).json.length, initialBackupCount);

    const invalidNext = await request(port, '/api/session-reports', {
      method: 'POST', body: { ...report, id: 'sea-invalid-next', prochaineSeance: 'not-a-date' },
    });
    assert.equal(invalidNext.status, 400);
    assert.equal(invalidNext.json.error, 'requête invalide');
    assert.deepEqual((await request(port, '/api/journal')).json, initial);

    const created = await request(port, '/api/session-reports', { method: 'POST', body: report });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.json.session.id, report.id);
    const after = (await request(port, '/api/journal')).json;
    assert.equal(after.seances.length, 1);
    assert.deepEqual(after.seances[0].evenements, ['ev-a']);
    assert.equal(after.events.find((event) => event.id === 'ev-a').aAborder, false);
    assert.equal(after.events.find((event) => event.id === 'ev-a').aAborderOrdre, null);
    assert.equal(after.events.find((event) => event.id === 'ev-b').aAborder, true);
    assert.equal(after.reglages.prochaineSeance, '2026-02-01');
    const backupCount = (await request(port, '/api/sauvegardes')).json.length;
    assert.equal(backupCount, initialBackupCount);

    const replay = await request(port, '/api/session-reports', { method: 'POST', body: report });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.session.id, report.id);
    assert.deepEqual((await request(port, '/api/journal')).json, after);
    assert.equal((await request(port, '/api/sauvegardes')).json.length, backupCount);

    const nextConflict = await request(port, '/api/session-reports', {
      method: 'POST', body: { ...report, id: 'sea-next-conflict' },
    });
    assert.equal(nextConflict.status, 409);
    assert.equal(nextConflict.json.prochaineSeance, '2026-02-01');
    assert.deepEqual((await request(port, '/api/journal')).json, after);

    const missing = await request(port, '/api/session-reports', {
      method: 'POST', body: {
        ...report, id: 'sea-missing', evenements: ['ev-missing'],
        baseProchaineSeance: '2026-02-01', bases: { 'ev-missing': '-' },
      },
    });
    assert.equal(missing.status, 404);
    assert.deepEqual((await request(port, '/api/journal')).json, after);
    assertNoTempFiles(dataDir);
  }, async (dataDir) => {
    fs.writeFileSync(path.join(dataDir, 'journal.json'), JSON.stringify(workflowJournal()));
  });
});
