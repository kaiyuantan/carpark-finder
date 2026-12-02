import { inSingapore } from './geo.js';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
// Nominatim's usage policy: identify the app and make at most one request per second.
const USER_AGENT = 'carpark-finder/0.1 (open-source hobby project)';
const MIN_GAP_MS = 1100;
const CACHE_TTL_MS = 3600000;
const CACHE_MAX = 200;
const MIN_QUERY_LENGTH = 3;
const MAX_QUERY_LENGTH = 100;

const cache = new Map();
let lastCallAt = 0;
let queue = Promise.resolve();

/** Matches HDB carpark addresses first, so block-number searches need no network call. */
export function searchHdbAddresses(q, carparks, limit = 5) {
  const needle = q.trim().toUpperCase();
  if (needle.length < MIN_QUERY_LENGTH) return [];
  const hits = [];
  for (const c of carparks.values()) {
    if (c.address && c.address.includes(needle)) {
      hits.push({ name: c.address, lat: c.lat, lon: c.lon, source: 'hdb' });
      if (hits.length >= limit) break;
    }
  }
  return hits;
}

function throttled(fn) {
  const run = queue.then(async () => {
    const wait = lastCallAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
    return fn();
  });
  queue = run.catch(() => {});
  return run;
}

async function nominatim(q) {
  const params = new URLSearchParams({ q, countrycodes: 'sg', format: 'jsonv2', limit: '5' });
  const res = await fetch(`${NOMINATIM_URL}?${params}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Geocoder failed with HTTP ${res.status}`);
  const rows = await res.json();
  return rows
    .map((r) => ({ name: r.display_name, lat: Number(r.lat), lon: Number(r.lon), source: 'osm' }))
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon) && inSingapore(r.lat, r.lon));
}

export async function searchPlaces(rawQuery, carparks) {
  const q = String(rawQuery ?? '').trim().slice(0, MAX_QUERY_LENGTH);
  if (q.length < MIN_QUERY_LENGTH) return [];
  const local = searchHdbAddresses(q, carparks);
  if (local.length >= 3) return local;

  const key = q.toLowerCase();
  const hit = cache.get(key);
  let remote;
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    remote = hit.rows;
  } else {
    try {
      remote = await throttled(() => nominatim(q));
    } catch {
      return local; // Still useful: HDB matches work offline from the geocoder.
    }
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), rows: remote });
  }
  return [...local, ...remote].slice(0, 8);
}
