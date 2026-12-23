'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');

class FakeCache {
  constructor() { this.entries = new Map(); }
  async put(key, response) {
    if (response.bodyUsed) throw new TypeError('Response body is already used');
    response.bodyUsed = true;
    this.entries.set(key, response.fresh);
  }
  async match(key) {
    const fresh = this.entries.get(key);
    return fresh ? fresh() : undefined;
  }
  async delete(key) { return this.entries.delete(key); }
}

class FakeCaches {
  constructor() { this.stores = new Map(); this.deleted = []; }
  async open(name) {
    if (!this.stores.has(name)) this.stores.set(name, new FakeCache());
    return this.stores.get(name);
  }
  async keys() { return [...this.stores.keys()]; }
  async delete(name) { this.deleted.push(name); return this.stores.delete(name); }
}

function response(body, options = {}) {
  const result = {
    bodyUsed: false,
    ok: options.ok ?? true,
    status: options.status ?? 200,
    redirected: options.redirected ?? false,
    headers: { get: () => options.type || 'application/octet-stream' },
    text: async () => {
      if (result.bodyUsed) throw new TypeError('Response body is already used');
      result.bodyUsed = true;
      return body;
    },
    fresh: () => response(body, options),
  };
  result.clone = () => {
    if (result.bodyUsed) throw new TypeError('Response body is already used');
    return result.fresh();
  };
  return result;
}

function appResponse(url) {
  if (url === '/') return response('<main id="app"></main><script src="app.js"></script>', { type: 'text/html' });
  if (url.endsWith('.js')) return response('// synthetic', { type: 'application/javascript' });
  if (url.endsWith('.css')) return response('/* synthetic */', { type: 'text/css' });
  return response('synthetic');
}

function loadWorker(fetchImpl) {
  const listeners = {};
  const caches = new FakeCaches();
  const flags = { claimed: false, skipped: false };
  const context = vm.createContext({
    console,
    caches,
    fetch: fetchImpl,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    self: {
      location: { origin: 'https://phone.test' },
      addEventListener: (type, listener) => { listeners[type] = listener; },
      clients: { claim: async () => { flags.claimed = true; } },
      skipWaiting: async () => { flags.skipped = true; },
    },
  });
  vm.runInContext(SOURCE, context);
  const interfaces = vm.runInContext('INTERFACE', context);
  const cacheName = vm.runInContext('CACHE', context);
  const stagingName = vm.runInContext('STAGING', context);
  const cacheVersion = vm.runInContext('CACHE_VERSION', context);
  return { context, listeners, caches, flags, interfaces, cacheName, stagingName, cacheVersion };
}

async function dispatch(worker, type, event = {}) {
  let pending;
  event.waitUntil = (promise) => { pending = promise; };
  worker.listeners[type](event);
  await pending;
}

async function fetchFromWorker(worker, url) {
  let pending;
  worker.listeners.fetch({
    request: { method: 'GET', url: 'https://phone.test' + url, mode: 'same-origin' },
    respondWith: (promise) => { pending = promise; },
  });
  return pending;
}

async function seedCache(worker, name, marker = 'cached') {
  const cache = await worker.caches.open(name);
  for (const url of worker.interfaces) await cache.put(url, response(marker));
  return cache;
}

test('install stages a complete interface and activate promotes it before deleting old caches', async () => {
  const worker = loadWorker(async (url) => appResponse(url));
  await seedCache(worker, 'me-interface-v7', 'old');
  await seedCache(worker, 'foreign-cache', 'foreign');
  const futureName = 'me-interface-v' + (worker.cacheVersion + 1) + '-staging';
  await seedCache(worker, futureName, 'future');
  await dispatch(worker, 'install');
  assert.equal(worker.flags.skipped, true);
  const staging = await worker.caches.open(worker.stagingName);
  for (const url of worker.interfaces) assert.ok(await staging.match(url));

  await dispatch(worker, 'activate');
  const current = await worker.caches.open(worker.cacheName);
  for (const url of worker.interfaces) assert.ok(await current.match(url));
  assert.equal(worker.caches.stores.has('me-interface-v7'), false);
  assert.equal(worker.caches.stores.has('foreign-cache'), true);
  assert.equal(worker.caches.stores.has(futureName), true);
  assert.equal(worker.caches.stores.has(worker.stagingName), false);
  assert.equal(worker.flags.claimed, true);
});

test('pairing HTML and failed downloads cannot replace the working cache', async () => {
  const pairing = loadWorker(async (url) => url === '/'
    ? response('<form>pairing</form>', { type: 'text/html' })
    : appResponse(url));
  await seedCache(pairing, 'me-interface-v7', 'old');
  await assert.rejects(dispatch(pairing, 'install'), /invalid interface response/);
  assert.equal(pairing.flags.skipped, false);
  assert.equal(pairing.caches.stores.has('me-interface-v7'), true);
  assert.equal(pairing.caches.deleted.includes('me-interface-v7'), false);

  const failed = loadWorker(async (url) => {
    if (url === '/app.js') throw new Error('offline');
    return appResponse(url);
  });
  await seedCache(failed, 'me-interface-v7', 'old');
  await assert.rejects(dispatch(failed, 'install'), /offline/);
  assert.equal(failed.caches.stores.has('me-interface-v7'), true);
  assert.equal(failed.caches.deleted.includes('me-interface-v7'), false);
});

test('activation with incomplete staging keeps the old cache and does not claim clients', async () => {
  const worker = loadWorker(async (url) => appResponse(url));
  await seedCache(worker, 'me-interface-v7', 'old');
  const staging = await worker.caches.open(worker.stagingName);
  await staging.put('/', appResponse('/'));
  await assert.rejects(dispatch(worker, 'activate'), /incomplete staged interface/);
  assert.equal(worker.caches.stores.has('me-interface-v7'), true);
  assert.equal(worker.caches.deleted.includes('me-interface-v7'), false);
  assert.equal(worker.flags.claimed, false);
});

test('a failed refresh leaves the current cache untouched', async () => {
  const worker = loadWorker(async (url) => appResponse(url));
  const current = await seedCache(worker, worker.cacheName, 'working');
  worker.context.fetch = async (url) => {
    if (url === '/app.js') throw new Error('offline');
    return appResponse(url);
  };
  await assert.rejects(dispatch(worker, 'message', { data: { type: 'mettre-en-cache' } }), /offline/);
  assert.equal(await (await current.match('/app.js')).text(), 'working');
  assert.equal(worker.caches.deleted.includes(worker.cacheName), false);
});

test('network timeout aborts the fetch and falls back to the cached interface', async () => {
  const worker = loadWorker(async () => response('network'));
  const current = await worker.caches.open(worker.cacheName);
  const cached = response('cached app');
  await current.put('/app.js', cached);
  let aborted = false;
  worker.context.setTimeout = (callback) => { callback(); return 1; };
  worker.context.clearTimeout = () => {};
  worker.context.fetch = async (request, options) => {
    aborted = options.signal.aborted;
    throw new Error('aborted');
  };
  let pending;
  worker.listeners.fetch({
    request: { method: 'GET', url: 'https://phone.test/app.js', mode: 'same-origin' },
    respondWith: (promise) => { pending = promise; },
  });
  const fallback = await pending;
  assert.equal(await fallback.text(), 'cached app');
  assert.equal(aborted, true);
});

test('a mid-promotion write failure restores the previous complete cache', async () => {
  const worker = loadWorker(async (url) => appResponse(url));
  const current = await seedCache(worker, worker.cacheName, 'old');
  await seedCache(worker, worker.stagingName, 'new');
  const originalPut = current.put.bind(current);
  let failOnce = true;
  current.put = async (key, value) => {
    if (key === '/app.js' && failOnce) { failOnce = false; throw new Error('put failed'); }
    return originalPut(key, value);
  };
  await assert.rejects(vm.runInContext('promoteCache(STAGING, CACHE)', worker.context), /put failed/);
  assert.equal(await (await current.match('/')).text(), 'old');
  assert.equal(await (await current.match('/app.js')).text(), 'old');
  assert.equal(worker.caches.stores.has(worker.cacheName + '-backup'), false);
});

test('the next fetch recovers an interrupted promotion from its backup', async () => {
  const worker = loadWorker(async () => { throw new Error('offline'); });
  const current = await worker.caches.open(worker.cacheName);
  await current.put('/app.js', response('partial new'));
  const backupName = worker.cacheName + '-backup';
  const backup = await seedCache(worker, backupName, 'old complete');
  await backup.put('__promotion__', response('ready'));
  const result = await fetchFromWorker(worker, '/app.js');
  assert.equal(await result.text(), 'old complete');
  assert.equal(worker.caches.stores.has(backupName), false);
});

test('a staging fetch timeout aborts without replacing the old cache', async () => {
  const worker = loadWorker(async () => response('network'));
  await seedCache(worker, 'me-interface-v7', 'old');
  worker.context.setTimeout = (callback) => { callback(); return 1; };
  worker.context.clearTimeout = () => {};
  let aborted = false;
  worker.context.fetch = async (url, options) => {
    aborted = options.signal.aborted;
    throw new Error('aborted');
  };
  await assert.rejects(dispatch(worker, 'install'), /aborted/);
  assert.equal(aborted, true);
  assert.equal(worker.flags.skipped, false);
  assert.equal(worker.caches.stores.has('me-interface-v7'), true);
});
