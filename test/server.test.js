import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, createLimiter } from '../src/server.js';
import { openDb } from '../src/db.js';
import { DataSourceError } from '../src/hdb.js';

let server;
let base;
const db = openDb(':memory:');
const fakeCarparks = new Map([
  ['NEAR', { no: 'NEAR', address: 'BLK 1 NEAR', lat: 1.3001, lon: 103.85 }],
  ['FULL', { no: 'FULL', address: 'BLK 2 FULL', lat: 1.3002, lon: 103.85 }],
]);
const nowSgt = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19);
const fakeSnapshot = () => ({
  timestamp: new Date().toISOString(),
  rows: [
    { carparkNo: 'NEAR', lots: 50, total: 100, updated: nowSgt() },
    { carparkNo: 'FULL', lots: 0, total: 100, updated: nowSgt() },
  ],
});
let searchCalls = 0;

before(async () => {
  server = createApp({
    db,
    loadCarparks: async () => fakeCarparks,
    fetchAvailability: async () => fakeSnapshot(),
    search: async (q) => {
      searchCalls += 1;
      return { results: [{ name: q, lat: 1.3, lon: 103.85, source: 'test' }], unavailable: false };
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  db.close();
});

test('serves the app page with security headers', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Carpark Finder/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('blocks path traversal', async () => {
  const res = await fetch(`${base}/..%2fpackage.json`);
  assert.ok([403, 404].includes(res.status));
  assert.doesNotMatch(await res.text(), /carpark-finder/);
});

test('rejects invalid nearby parameters before touching the network', async () => {
  for (const qs of ['', 'lat=abc&lon=103.8', 'lat=51.5&lon=-0.12', 'lat=1.3&lon=103.85&horizon=7', 'lat=1.3&lon=103.85&radius=99999']) {
    const res = await fetch(`${base}/api/nearby?${qs}`);
    assert.equal(res.status, 400, qs);
  }
});

test('nearby returns ranked carparks with tiers', async () => {
  const res = await fetch(`${base}/api/nearby?lat=1.3&lon=103.85&radius=500&horizon=15`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.items.map((i) => [i.carparkNo, i.tier]), [['NEAR', 'likely'], ['FULL', 'unlikely']]);
  assert.equal(body.items[0].stale, false);
});

test('search passes results through and rate limits per client', async () => {
  const ok = await fetch(`${base}/api/search?q=albert`);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).results[0].name, 'albert');
  let limited = false;
  for (let i = 0; i < 30; i += 1) {
    if ((await fetch(`${base}/api/search?q=albert`)).status === 429) limited = true;
  }
  assert.equal(limited, true);
  assert.ok(searchCalls <= 21);
});

test('local suggestions use HDB addresses only and skip the geocoder and its rate limit', async () => {
  const before = searchCalls;
  for (let i = 0; i < 30; i += 1) {
    const res = await fetch(`${base}/api/search?q=near&local=1`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.results.map((r) => r.name), ['BLK 1 NEAR']);
  }
  assert.equal(searchCalls, before);
  const short = await (await fetch(`${base}/api/search?q=ne&local=1`)).json();
  assert.deepEqual(short.results, []);
});

test('limiter allows up to the limit inside the window then recovers', () => {
  const allow = createLimiter(2, 1000);
  assert.equal(allow('a', 0), true);
  assert.equal(allow('a', 10), true);
  assert.equal(allow('a', 20), false);
  assert.equal(allow('b', 20), true);
  assert.equal(allow('a', 1500), true);
});

test('static handler never serves files outside public', async () => {
  for (const p of ['/%2e%2e/package.json', '/..%2fpackage.json', '/../package.json', '/%2e%2e%2f%2e%2e%2fpackage.json']) {
    const res = await fetch(`${base}${p}`);
    assert.doesNotMatch(await res.text(), /"name": "carpark-finder"/, p);
  }
});

test('data source failures give 502 and app bugs give 500', async () => {
  const origError = console.error;
  console.error = () => {}; // Expected failures; keep test output clean.
  try {
    for (const [fail, status] of [[new DataSourceError('down'), 502], [new TypeError('bug'), 500]]) {
      const app = createApp({
        db,
        loadCarparks: async () => fakeCarparks,
        fetchAvailability: async () => { throw fail; },
      });
      await new Promise((r) => app.listen(0, '127.0.0.1', r));
      const res = await fetch(`http://127.0.0.1:${app.address().port}/api/nearby?lat=1.3&lon=103.85`);
      assert.equal(res.status, status);
      app.close();
    }
  } finally {
    console.error = origError;
  }
});

test('rejects non-GET methods and unknown API routes', async () => {
  assert.equal((await fetch(`${base}/api/nearby`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});
