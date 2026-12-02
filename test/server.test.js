import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { openDb } from '../src/db.js';

let server;
let base;
const db = openDb(':memory:');

before(async () => {
  server = createApp({ db });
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

test('rejects non-GET methods and unknown API routes', async () => {
  assert.equal((await fetch(`${base}/api/nearby`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});
