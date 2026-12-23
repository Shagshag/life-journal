'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadApi(fetch) {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const start = source.indexOf('function revisionForRequest');
  const end = source.indexOf('async function apiUpload');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    state: {
      journal: {
        events: [{ id: 'ev-1', modifieLe: '2026-01-01T00:00:00.000Z' }],
        humeurs: [{ id: 'hum-1', date: '2026-01-01', modifieLe: '2026-01-02T00:00:00.000Z' }],
      },
    },
    fetch,
    location: { reload() {} },
    translate: (source) => source,
    flashSaved() {},
  });
  // Evaluate only the pure API helpers, without starting the SPA or a server.
  vm.runInContext(source.slice(start, end), context);
  return context;
}

function response(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    json: async () => payload,
  };
}

test('online API sends known event and mood revisions', async () => {
  const calls = [];
  const context = loadApi(async (route, options) => {
    calls.push({ route, options });
    return response(200, { ok: true });
  });

  await context.api('PUT', '/api/events/ev-1', { titre: 'Synthetic update' });
  assert.equal(calls[0].route, '/api/events/ev-1');
  assert.equal(calls[0].options.headers['X-Base-Modif'], '2026-01-01T00:00:00.000Z');

  await context.api('POST', '/api/humeurs', { date: '2026-01-01', note: 8 });
  assert.equal(calls[1].route, '/api/humeurs');
  assert.equal(calls[1].options.headers['X-Base-Modif'], '2026-01-02T00:00:00.000Z');

  await context.api('POST', '/api/events', { titre: 'New event' });
  assert.equal(calls[2].options.headers['X-Base-Modif'], undefined);
});

test('online API errors expose status and current conflicting entity', async () => {
  const context = loadApi(async () => response(409, {
    error: 'modifié ailleurs entre-temps',
    actuel: { id: 'ev-1', titre: 'Current server version' },
  }));
  const error = await context.api('PUT', '/api/events/ev-1', { titre: 'Stale update' })
    .then(() => null, (caught) => caught);
  assert.ok(error);
  assert.equal(error.status, 409);
  assert.equal(error.current.id, 'ev-1');
  assert.equal(error.current.titre, 'Current server version');
});
