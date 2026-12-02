import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  AVAILABILITY_URL, DataSourceError, downloadCarparks, getJson, parseAvailability, parseCarparkRecords,
} from './feed.js';
import { DEFAULT_CARPARKS_CACHE } from './paths.js';

// Re-exported so existing imports keep working; the parsing itself lives in feed.js.
export { DataSourceError, parseAvailability, parseCarparkRecords };

const AVAILABILITY_TTL_MS = 60000;
const CARPARKS_TTL_MS = 7 * 86400000;

let availabilityCache = null;
let availabilityInflight = null;

export function fetchAvailability({ force = false } = {}) {
  const now = Date.now();
  if (!force && availabilityCache && now - availabilityCache.fetchedAt < AVAILABILITY_TTL_MS) {
    return Promise.resolve(availabilityCache);
  }
  if (availabilityInflight) return availabilityInflight;
  availabilityInflight = getJson(AVAILABILITY_URL)
    .then((payload) => {
      const parsed = parseAvailability(payload);
      availabilityCache = { ...parsed, fetchedAt: Date.now() };
      return availabilityCache;
    })
    .finally(() => {
      availabilityInflight = null;
    });
  return availabilityInflight;
}

let carparksCache = null;
let carparksLoadedAt = 0;
let carparksInflight = null;
// Re-check the disk cache hourly so a long-running server notices when the 7-day file expires
// and retries a failed refresh.
const MEMORY_TTL_MS = 3600000;

export function loadCarparks(cachePath = DEFAULT_CARPARKS_CACHE) {
  if (carparksCache && Date.now() - carparksLoadedAt < MEMORY_TTL_MS) return Promise.resolve(carparksCache);
  if (carparksInflight) return carparksInflight;
  carparksInflight = (async () => {
    let stale = null;
    try {
      const cached = JSON.parse(await readFile(cachePath, 'utf8'));
      if (Array.isArray(cached.carparks)) {
        if (Date.now() - cached.savedAt < CARPARKS_TTL_MS) return cached.carparks;
        stale = cached.carparks;
      }
    } catch {
      // No usable cache; download below.
    }
    try {
      const carparks = await downloadCarparks();
      await mkdir(dirname(cachePath), { recursive: true });
      await writeFile(cachePath, JSON.stringify({ savedAt: Date.now(), carparks }));
      return carparks;
    } catch (err) {
      // An outdated carpark list beats a dead app: locations change rarely.
      if (stale) {
        console.warn(`[hdb] carpark refresh failed, using expired cache: ${err.message}`);
        return stale;
      }
      throw err;
    }
  })()
    .then((carparks) => {
      carparksCache = new Map(carparks.map((c) => [c.no, c]));
      carparksLoadedAt = Date.now();
      return carparksCache;
    })
    .finally(() => {
      carparksInflight = null;
    });
  return carparksInflight;
}
