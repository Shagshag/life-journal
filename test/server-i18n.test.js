'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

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
    const headers = { ...(options.headers || {}) };
    if (options.body) headers['Content-Length'] = Buffer.byteLength(options.body);
    const req = http.request({
      host: '127.0.0.1', port, path: route,
      method: options.method || 'GET', headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.once('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function waitReady(port, child) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}`);
    try {
      if ((await request(port, '/api/contexte')).status === 200) return;
    } catch {
      // The listener may not be ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('server readiness timeout');
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  await exited;
}

test('server serves the i18n catalog and preserves the synthetic journal workflow', { timeout: 20000 }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-journal-i18n-'));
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
    await waitReady(port, child);

    const index = await request(port, '/');
    assert.equal(index.status, 200);
    const i18nScript = index.body.indexOf('<script src="i18n.js"></script>');
    const appScript = index.body.indexOf('<script src="app.js"></script>');
    assert.ok(i18nScript >= 0 && appScript > i18nScript);
    assert.ok(index.body.includes('<script>start();</script>'));

    const catalog = await request(port, '/i18n.js');
    assert.equal(catalog.status, 200);
    assert.equal(catalog.body, fs.readFileSync(path.join(ROOT, 'public', 'i18n.js'), 'utf8'));

    const empty = await request(port, '/api/journal');
    assert.equal(empty.status, 200);
    const emptyJournal = JSON.parse(empty.body);
    assert.equal(emptyJournal.version, 2);
    assert.deepEqual(emptyJournal.events, []);

    const created = await request(port, '/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        titre: 'Synthetic smoke event',
        debut: { precision: 'inconnue', valeur: '', label: '', borneInf: null, borneSup: null },
      }),
    });
    assert.equal(created.status, 201);
    assert.ok(JSON.parse(created.body).id);

    const after = await request(port, '/api/journal');
    assert.equal(after.status, 200);
    const journal = JSON.parse(after.body);
    assert.equal(journal.events.length, 1);
    assert.equal(journal.events[0].titre, 'Synthetic smoke event');
  } catch (error) {
    t.diagnostic(logs);
    throw error;
  } finally {
    await stopChild(child);
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
