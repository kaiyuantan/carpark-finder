import { test } from 'node:test';
import assert from 'node:assert/strict';
import { svy21ToLatLon } from '../src/svy21.js';
import { haversineMeters, inSingapore } from '../src/geo.js';
import {
  expectedLots, rankCarparks, tierFor, trendLabel, trendPerMinute,
} from '../src/predict.js';
import { parseAvailability, parseCarparkRecords } from '../src/hdb.js';
import { openDb } from '../src/db.js';
import { buildNearby, readingAgeMinutes } from '../src/nearby.js';
import { searchHdbAddresses } from '../src/geocode.js';

test('SVY21 conversion lands on the right spot in Singapore', () => {
  // Albert Centre basement carpark (HDB dataset row ACB).
  const { lat, lon } = svy21ToLatLon(30314.7936, 31490.4942);
  assert.ok(Math.abs(lat - 1.3010) < 0.003, `lat ${lat}`);
  assert.ok(Math.abs(lon - 103.8540) < 0.003, `lon ${lon}`);
  // The grid origin maps to roughly the datum origin.
  const origin = svy21ToLatLon(28001.642, 38744.572);
  assert.ok(Math.abs(origin.lat - 1.366666) < 1e-4);
  assert.ok(Math.abs(origin.lon - 103.833333) < 1e-4);
});

test('haversine and bounds', () => {
  const d = haversineMeters(1.3, 103.85, 1.3, 103.86);
  assert.ok(d > 1100 && d < 1120, `distance ${d}`);
  assert.equal(inSingapore(1.35, 103.8), true);
  assert.equal(inSingapore(3.1, 101.7), false);
});

test('trend uses only points inside the window and needs two points', () => {
  const now = 10_000_000_000;
  assert.equal(trendPerMinute([{ ts: now, lots: 50 }], now), null);
  const slope = trendPerMinute([{ ts: now - 30 * 60000, lots: 60 }, { ts: now, lots: 30 }], now);
  assert.equal(slope, -1);
  assert.equal(trendLabel(slope), 'filling');
  assert.equal(trendLabel(null), 'unknown');
  assert.equal(trendPerMinute([{ ts: now - 120 * 60000, lots: 60 }, { ts: now, lots: 30 }], now), null);
  // Readings seconds apart are noise, not a trend.
  assert.equal(trendPerMinute([{ ts: now - 5000, lots: 41 }, { ts: now, lots: 40 }], now), null);
});

test('ranking also sinks stale readings', () => {
  const ranked = rankCarparks([
    { carparkNo: 'S', tier: 'likely', distanceM: 10, stale: true },
    { carparkNo: 'F', tier: 'risky', distanceM: 400, stale: false },
  ]);
  assert.deepEqual(ranked.map((r) => r.carparkNo), ['F', 'S']);
});

test('reading age parses Singapore local time', () => {
  const now = Date.parse('2026-12-02T05:00:00Z'); // 13:00 SGT
  assert.equal(readingAgeMinutes('2026-12-02T12:30:00', now), 30);
  assert.equal(readingAgeMinutes('garbage', now), null);
});

test('stale readings are flagged by buildNearby', () => {
  const db = openDb(':memory:');
  const now = Date.parse('2026-12-02T05:00:00Z');
  const carparks = new Map([['OLD', { no: 'OLD', address: 'BLK OLD', lat: 1.3, lon: 103.85 }]]);
  const availability = [{ carparkNo: 'OLD', lots: 80, total: 100, updated: '2026-12-02T08:00:00' }];
  const [item] = buildNearby({ lat: 1.3, lon: 103.85, radiusM: 500, horizonMin: 0, carparks, availability, db, nowMs: now });
  assert.equal(item.stale, true);
  db.close();
});

test('expected lots extrapolate the trend and blend history', () => {
  assert.equal(expectedLots({ lots: 40, perMinute: -1, horizonMin: 0, historyAvg: null }), 40);
  assert.equal(expectedLots({ lots: 40, perMinute: -1, horizonMin: 15, historyAvg: null }), 25);
  assert.equal(expectedLots({ lots: 10, perMinute: -2, horizonMin: 30, historyAvg: null }), 0);
  // 30 min ahead: weight 0.5 on history.
  assert.equal(expectedLots({ lots: 40, perMinute: -1, horizonMin: 30, historyAvg: 50 }), 30);
});

test('tiers', () => {
  assert.equal(tierFor(2), 'unlikely');
  assert.equal(tierFor(9), 'risky');
  assert.equal(tierFor(10), 'likely');
  assert.equal(tierFor(40), 'likely');
  assert.equal(tierFor(0), 'unlikely');
});

test('ranking pushes probably-full carparks down and sorts the rest by distance', () => {
  const ranked = rankCarparks([
    { carparkNo: 'A', tier: 'unlikely', distanceM: 50 },
    { carparkNo: 'B', tier: 'likely', distanceM: 300 },
    { carparkNo: 'C', tier: 'risky', distanceM: 100 },
  ]);
  assert.deepEqual(ranked.map((r) => r.carparkNo), ['C', 'B', 'A']);
});

test('availability parsing keeps car lots and skips malformed rows', () => {
  const { rows } = parseAvailability({
    items: [{
      timestamp: '2026-12-02T13:00:36+08:00',
      carpark_data: [
        { carpark_number: 'HE12', update_datetime: 'x', carpark_info: [{ lot_type: 'C', lots_available: '103', total_lots: '105' }] },
        { carpark_number: 'M1', update_datetime: 'x', carpark_info: [{ lot_type: 'Y', lots_available: '5', total_lots: '9' }] },
        { carpark_number: 'BAD', update_datetime: 'x', carpark_info: [{ lot_type: 'C', lots_available: 'n/a', total_lots: '9' }] },
        { carpark_number: 'ZERO', update_datetime: 'x', carpark_info: [{ lot_type: 'C', lots_available: '0', total_lots: '0' }] },
      ],
    }],
  });
  assert.deepEqual(rows.map((r) => [r.carparkNo, r.lots, r.total]), [['HE12', 103, 105]]);
  assert.throws(() => parseAvailability({}), /Unexpected/);
});

test('carpark records convert coordinates and drop invalid rows', () => {
  const out = parseCarparkRecords([
    { car_park_no: 'ACB', address: 'BLK 270/271 ALBERT CENTRE BASEMENT CAR PARK', x_coord: '30314.7936', y_coord: '31490.4942', free_parking: 'NO', night_parking: 'YES' },
    { car_park_no: 'NOX', address: 'no coords', x_coord: '', y_coord: '' },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].no, 'ACB');
});

test('database records snapshots and answers recent and history queries', () => {
  const db = openDb(':memory:');
  const now = Date.parse('2026-12-02T05:00:00Z');
  db.insertMany([{ carparkNo: 'X1', lots: 20, total: 100 }], now - 15 * 60000);
  db.insertMany([{ carparkNo: 'X1', lots: 10, total: 100 }], now);
  db.insertMany([{ carparkNo: 'X1', lots: 10, total: 100 }], now); // duplicate ignored
  assert.equal(db.stats().snapshots, 2);
  assert.deepEqual(db.recent('X1', now - 20 * 60000).map((r) => r.lots), [20, 10]);
  // Same weekday and hour one week earlier counts as history.
  const week = 7 * 86400000;
  db.insertMany([{ carparkNo: 'X1', lots: 60, total: 100 }], now - week);
  db.insertMany([{ carparkNo: 'X1', lots: 80, total: 100 }], now - 3 * week);
  const h = db.history('X1', now);
  assert.equal(h.samples, 1); // three weeks back falls outside the 14-day window
  assert.equal(h.days, 1);
  assert.equal(h.avg, 60);
  // The target time picks the weekday and hour to match: an hour later has no history.
  assert.equal(db.history('X1', now, now + 3600000).samples, 0);
  // Pruning drops rows older than the retention window and keeps recent ones.
  assert.equal(db.prune(now), 1);
  assert.equal(db.stats().snapshots, 3);
  db.close();
});

test('buildNearby filters by radius, joins locations and ranks', () => {
  const db = openDb(':memory:');
  const carparks = new Map([
    ['NEAR', { no: 'NEAR', address: 'BLK 1 NEAR', lat: 1.3001, lon: 103.8500 }],
    ['FULL', { no: 'FULL', address: 'BLK 2 FULL', lat: 1.3000, lon: 103.8501 }],
    ['FAR', { no: 'FAR', address: 'BLK 3 FAR', lat: 1.3500, lon: 103.9000 }],
  ]);
  const availability = [
    { carparkNo: 'NEAR', lots: 50, total: 100 },
    { carparkNo: 'FULL', lots: 0, total: 100 },
    { carparkNo: 'FAR', lots: 90, total: 100 },
    { carparkNo: 'UNKNOWN', lots: 90, total: 100 },
  ];
  const items = buildNearby({ lat: 1.3, lon: 103.85, radiusM: 500, horizonMin: 0, carparks, availability, db });
  assert.deepEqual(items.map((i) => i.carparkNo), ['NEAR', 'FULL']);
  assert.equal(items[0].tier, 'likely');
  assert.equal(items[1].tier, 'unlikely');
  db.close();
});

test('HDB address search ranks prefix matches first and bounds the query', () => {
  const carparks = new Map([
    ['A', { address: 'BLK 9 ZZ ALBERT HOUSE', lat: 1.3, lon: 103.85 }],
    ['B', { address: 'ALBERT CENTRE', lat: 1.3, lon: 103.85 }],
    ['C', { address: 'BLK 1 ALBERT MALL', lat: 1.3, lon: 103.85 }],
  ]);
  // Dataset order is A, B, C; the one starting with the query must come first even with limit 1.
  assert.deepEqual(searchHdbAddresses('albert', carparks, 1).map((r) => r.name), ['ALBERT CENTRE']);
  assert.equal('rank' in searchHdbAddresses('albert', carparks)[0], false);
  // A huge query is truncated rather than scanned word by word.
  const started = Date.now();
  assert.deepEqual(searchHdbAddresses(`albert ${'x '.repeat(50000)}`, carparks), []);
  assert.ok(Date.now() - started < 500);
});

test('HDB address search matches case-insensitively and ignores short queries', () => {
  const carparks = new Map([['ACB', { address: 'BLK 270/271 ALBERT CENTRE BASEMENT CAR PARK', lat: 1.3, lon: 103.85 }]]);
  assert.equal(searchHdbAddresses('albert centre', carparks).length, 1);
  assert.equal(searchHdbAddresses('al', carparks).length, 0);
  assert.equal(searchHdbAddresses('Blk 270 Albert Centre', carparks).length, 1);
  assert.equal(searchHdbAddresses('blk 999 albert', carparks).length, 0);
});
