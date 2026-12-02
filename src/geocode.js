import { inSingapore } from './geo.js';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
// Nominatim's usage policy: identify the app and make at most one request per second.
const USER_AGENT = 'carpark-finder/0.1 (open-source hobby project)';
// Browsers set their own User-Agent and reject custom ones, so only Node sends it.
const REQUEST_HEADERS = typeof document === 'undefined'
  ? { 'User-Agent': USER_AGENT, Accept: 'application/json' }
  : { Accept: 'application/json' };
const MIN_GAP_MS = 1100;
const CACHE_TTL_MS = 3600000;
const CACHE_MAX = 200;
const MIN_QUERY_LENGTH = 3;
const MAX_QUERY_LENGTH = 100;

const cache = new Map();
const MAX_PENDING = 4; // Beyond this, searches fall back to HDB matches instead of queueing for minutes.
let lastCallAt = 0;
let pending = 0;
let queue = Promise.resolve();

/** Matches HDB carpark addresses first, so block-number searches need no network call. */
export function searchHdbAddresses(q, carparks, limit = 5) {
  const needle = q.trim().slice(0, MAX_QUERY_LENGTH).toUpperCase(); // Cap the work a caller can force.
  if (needle.length < MIN_QUERY_LENGTH) return [];
  // Every word must appear somewhere in the address, so "blk 270 albert centre" matches "BLK 270/271 ALBERT CENTRE ...".
  const words = needle.split(/\s+/).filter(Boolean);
  const hits = [];
  for (const c of carparks.values()) {
    if (c.address && words.every((w) => c.address.includes(w))) {
      // Rank before limiting, so the best matches are not cut off by dataset order.
      const rank = c.address.startsWith(needle) ? 0 : c.address.includes(needle) ? 1 : 2;
      hits.push({ rank, name: c.address, lat: c.lat, lon: c.lon, source: 'hdb' });
    }
  }
  hits.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  return hits.slice(0, limit).map(({ rank, ...hit }) => hit);
}

function throttled(fn) {
  if (pending >= MAX_PENDING) return Promise.reject(new Error('Geocoder queue is full'));
  pending += 1;
  const run = queue.then(async () => {
    const wait = lastCallAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
    return fn();
  });
  queue = run.catch(() => {}).finally(() => {
    pending -= 1;
  });
  return run;
}

async function nominatim(q) {
  const params = new URLSearchParams({ q, countrycodes: 'sg', format: 'jsonv2', limit: '5' });
  const res = await fetch(`${NOMINATIM_URL}?${params}`, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Geocoder failed with HTTP ${res.status}`);
  const rows = await res.json();
  return rows
    .map((r) => ({ name: r.display_name, lat: Number(r.lat), lon: Number(r.lon), source: 'osm' }))
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon) && inSingapore(r.lat, r.lon));
}

/** Returns { results, unavailable }. `unavailable` means the online geocoder could not be used. */
export async function searchPlaces(rawQuery, carparks) {
  const q = String(rawQuery ?? '').trim().slice(0, MAX_QUERY_LENGTH);
  if (q.length < MIN_QUERY_LENGTH) return { results: [], unavailable: false };
  const local = searchHdbAddresses(q, carparks);
  if (local.length >= 3) return { results: local, unavailable: false };

  const key = q.toLowerCase();
  const hit = cache.get(key);
  let remote;
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    remote = hit.rows;
  } else {
    try {
      remote = await throttled(() => nominatim(q));
    } catch (err) {
      console.warn(`[geocode] online search failed: ${err.message}`);
      return { results: local, unavailable: true }; // HDB matches still work without the geocoder.
    }
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), rows: remote });
  }
  return { results: [...local, ...remote].slice(0, 8), unavailable: false };
}
