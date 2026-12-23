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
      : typeof options.body === 'string' ? Buffer.from(options.body) : Buffer.from(JSON.stringify(options.body));
    const headers = { ...(options.headers || {}) };
    if (body) {
      headers['Content-Length'] = body.length;
      if (!headers['Content-Type'] && typeof options.body !== 'string') headers['Content-Type'] = 'application/json';
    }
    const req = http.request({ host: '127.0.0.1', port, path: route, method: options.method || 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* HTML or empty response */ }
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

function cookiePair(response, name) {
  const cookies = response.headers['set-cookie'] || [];
  const cookie = cookies.find((value) => value.startsWith(name + '='));
  assert.ok(cookie, `${name} cookie missing`);
  return cookie.split(';')[0];
}

test('network pairing, passphrase, catalog, and closed page keep their contracts', { timeout: 30000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-journal-network-'));
  const journal = {
    version: 2, persons: [], events: [], seances: [], chapitres: [], humeurs: [],
    reglages: { acces: { reseau: true }, ia: { mode: 'off' }, questions: ['Synthetic question'] },
  };
  fs.writeFileSync(path.join(dataDir, 'journal.json'), JSON.stringify(journal));
  const port = await freePort();
  const networkPort = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, JOURNAL_DATA_DIR: dataDir, PORT: String(port), PORT_RESEAU: String(networkPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
      try { ready = (await request(networkPort, '/i18n.js')).status === 200; } catch { /* not ready */ }
      if (!ready) await delay(100);
    }
    assert.ok(ready, logs);

    const catalog = await request(networkPort, '/i18n.js');
    assert.equal(catalog.status, 200);
    assert.equal(catalog.text, fs.readFileSync(path.join(ROOT, 'public', 'i18n.js'), 'utf8'));
    const pairing = await request(networkPort, '/');
    assert.equal(pairing.status, 200);
    assert.ok(pairing.text.includes('action="/appairer"'));
    assert.ok(pairing.text.includes('data-i18n="Relier ce téléphone"'));
    const unauthorized = await request(networkPort, '/api/journal');
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.json.error, 'appareil non appairé');

    const generated = await request(port, '/api/acces/code', { method: 'POST' });
    assert.equal(generated.status, 201);
    const paired = await request(networkPort, '/appairer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `code=${generated.json.code}&nom=Synthetic+Phone`,
    });
    assert.equal(paired.status, 303, paired.text);
    const deviceCookie = cookiePair(paired, 'me_appareil');

    const index = await request(networkPort, '/', { headers: { Cookie: deviceCookie } });
    assert.equal(index.status, 200);
    assert.ok(index.text.includes('<script>start();</script>'));
    const locked = await request(networkPort, '/api/journal', { headers: { Cookie: deviceCookie } });
    assert.equal(locked.status, 423);
    assert.equal(locked.json.verrouille, true);

    const unlocked = await request(networkPort, '/api/acces/deverrouiller', {
      method: 'POST',
      headers: { Cookie: deviceCookie, Origin: `http://127.0.0.1:${networkPort}` },
      body: { jeton: 'x'.repeat(32) },
    });
    assert.equal(unlocked.status, 200, unlocked.text);
    const sessionCookie = cookiePair(unlocked, 'me_session');
    const readable = await request(networkPort, '/api/journal', {
      headers: { Cookie: `${deviceCookie}; ${sessionCookie}` },
    });
    assert.equal(readable.status, 200);
    assert.deepEqual(readable.json.events, []);

    // Simulate stale network state: the file changes without closing the listener.
    const current = JSON.parse(fs.readFileSync(path.join(dataDir, 'journal.json'), 'utf8'));
    current.reglages.acces.reseau = false;
    fs.writeFileSync(path.join(dataDir, 'journal.json'), JSON.stringify(current));
    const closed = await request(networkPort, '/');
    assert.equal(closed.status, 403);
    assert.ok(closed.text.includes('data-i18n="Accès depuis le téléphone désactivé"'));
    assert.equal((await request(networkPort, '/i18n.js')).status, 200);
  } catch (error) {
    assert.fail(`${error.message}\n${logs}`);
  } finally {
    await stopChild(child);
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
