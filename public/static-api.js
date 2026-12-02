// Browser-side replacement for the server's /api endpoints, used on GitHub Pages.
// The ./src modules are copied next to this file by scripts/build-pages.js.
import { RECENT_URL } from './config.js';
import {
  AVAILABILITY_URL, DataSourceError, downloadCarparks, getJson, parseAvailability,
} from './src/feed.js';
import { buildNearby, HORIZONS } from './src/nearby.js';
import { searchHdbAddresses, searchPlaces } from './src/geocode.js';
import { inSingapore } from './src/geo.js';

const CARPARKS_KEY = 'carparks-v1';
const CARPARKS_TTL_MS = 7 * 86400000;
const AVAILABILITY_TTL_MS = 60000;
const SUGGESTION_LIMIT = 6;
const RETRY_AFTER_MS = 10000;
const SOURCE_DOWN = 'Could not reach the carpark data source. Try again shortly.';

function readStore() {
  try {
    return JSON.parse(localStorage.getItem(CARPARKS_KEY));
  } catch {
    return null; // Storage blocked or corrupt: just download again.
  }
}

function writeStore(value) {
  try {
    localStorage.setItem(CARPARKS_KEY, JSON.stringify(value));
  } catch {
    // Quota or private mode: the list is simply re-downloaded next visit.
  }
}

const toMap = (carparks) => new Map(carparks.map((c) => [c.no, c]));

let carparksPromise = null;
let carparksFailure = null; // { at, err }: stops a failing download being retried on every keystroke.
function loadCarparks() {
  if (carparksFailure && Date.now() - carparksFailure.at < RETRY_AFTER_MS) return Promise.reject(carparksFailure.err);
  carparksPromise ??= (async () => {
    const cached = readStore();
    const usable = Array.isArray(cached?.carparks);
    if (usable && Date.now() - cached.savedAt < CARPARKS_TTL_MS) return toMap(cached.carparks);
    try {
      const carparks = await downloadCarparks();
      writeStore({ savedAt: Date.now(), carparks });
      return toMap(carparks);
    } catch (err) {
      if (usable) return toMap(cached.carparks); // An old list beats no list.
      throw err;
    }
  })().then((map) => {
    carparksFailure = null;
    return map;
  }, (err) => {
    carparksPromise = null; // Allow a retry, but not immediately.
    carparksFailure = { at: Date.now(), err };
    throw err;
  });
  return carparksPromise;
}

let availability = null;
async function loadAvailability() {
  if (availability && Date.now() - availability.fetchedAt < AVAILABILITY_TTL_MS) return availability;
  const parsed = parseAvailability(await getJson(AVAILABILITY_URL));
  availability = { ...parsed, fetchedAt: Date.now() };
  return availability;
}

// Recent snapshots come from the GitHub Action recorder; without them there is simply no trend.
let recent = null;
async function loadRecent() {
  if (recent && Date.now() - recent.fetchedAt < AVAILABILITY_TTL_MS) return recent.snapshots;
  let snapshots = [];
  if (RECENT_URL) {
    try {
      const res = await fetch(RECENT_URL, { cache: 'no-cache' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.snapshots)) {
          // A malformed entry should cost the trend, not the whole lookup.
          snapshots = data.snapshots.filter((s) => Number.isFinite(s?.ts) && s.lots && typeof s.lots === 'object');
        }
      }
    } catch {
      // Recorder data is optional.
    }
  }
  recent = { snapshots, fetchedAt: Date.now() };
  return snapshots;
}

/** Same shape as the server's db for buildNearby, backed by the recorder's recent snapshots. */
function recentDb(snapshots) {
  return {
    recent: (no, sinceMs) => snapshots
      .filter((s) => s.ts >= sinceMs && Object.hasOwn(s.lots, no))
      .map((s) => ({ ts: s.ts, lots: s.lots[no] }))
      .sort((a, b) => a.ts - b.ts),
    history: () => ({ samples: 0, days: 0, avg: null }), // No long-term history without a database.
  };
}

function numberIn(value, min, max) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

async function nearby(params) {
  const lat = numberIn(params.lat, -90, 90);
  const lon = numberIn(params.lon, -180, 180);
  if (lat === null || lon === null || !inSingapore(lat, lon)) {
    throw new Error('lat and lon must be a location in Singapore');
  }
  const radiusM = numberIn(params.radius ?? 500, 100, 2000);
  const horizonMin = Number(params.horizon ?? 0);
  if (radiusM === null || !HORIZONS.includes(horizonMin)) {
    throw new Error('radius must be 100-2000 and horizon one of 0, 15, 30');
  }
  const [carparks, snapshot, snapshots] = await Promise.all([loadCarparks(), loadAvailability(), loadRecent()]);
  const items = buildNearby({
    lat, lon, radiusM, horizonMin, carparks, availability: snapshot.rows, db: recentDb(snapshots),
  });
  return { items, feedTimestamp: snapshot.timestamp, historyStats: { snapshots: 0 } };
}

/** Mirrors the server: path and query params in, the JSON body out, or an Error with a user-facing message. */
export async function handle(path, params) {
  try {
    if (path === '/api/search') {
      const carparks = await loadCarparks();
      if (params.local === '1') {
        // Typing suggestions stay local: Nominatim's policy forbids autocomplete-style requests.
        return { results: searchHdbAddresses(String(params.q ?? ''), carparks, SUGGESTION_LIMIT), unavailable: false };
      }
      return await searchPlaces(params.q, carparks);
    }
    if (path === '/api/nearby') return await nearby(params);
  } catch (err) {
    if (err instanceof DataSourceError) throw new Error(SOURCE_DOWN, { cause: err });
    throw err;
  }
  throw new Error('Unknown endpoint');
}
