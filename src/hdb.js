import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { svy21ToLatLon } from './svy21.js';
import { inSingapore } from './geo.js';
import { DEFAULT_CARPARKS_CACHE } from './paths.js';

const AVAILABILITY_URL = 'https://api.data.gov.sg/v1/transport/carpark-availability';
const DATASET_URL = 'https://data.gov.sg/api/action/datastore_search';
const DATASET_ID = 'd_23f946fa557947f93a8043bbef41dd09';
const AVAILABILITY_TTL_MS = 60000;
const CARPARKS_TTL_MS = 7 * 86400000;
const PAGE_SIZE = 5000;
const FETCH_TIMEOUT_MS = 20000;

/** The upstream data source failed or returned something unexpected (as opposed to a bug in this app). */
export class DataSourceError extends Error {}

async function getJson(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    throw new DataSourceError(`Request to ${new URL(url).host} failed: ${err.message}`, { cause: err });
  }
}

/** Parses the availability payload into car (lot type C) rows. Exported for tests. */
export function parseAvailability(payload) {
  const item = payload?.items?.[0];
  if (!item || !Array.isArray(item.carpark_data)) throw new DataSourceError('Unexpected availability response shape');
  const rows = [];
  for (const cp of item.carpark_data) {
    const info = (cp.carpark_info ?? []).find((i) => i.lot_type === 'C');
    if (!info) continue;
    const lots = Number.parseInt(info.lots_available, 10);
    const total = Number.parseInt(info.total_lots, 10);
    if (!cp.carpark_number || Number.isNaN(lots) || Number.isNaN(total) || total <= 0) continue;
    rows.push({ carparkNo: cp.carpark_number, lots, total, updated: cp.update_datetime });
  }
  return { timestamp: item.timestamp, rows };
}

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

/** Converts dataset records to carparks with lat/lon, dropping rows without valid coordinates. Exported for tests. */
export function parseCarparkRecords(records) {
  const out = [];
  for (const r of records) {
    const x = Number(r.x_coord);
    const y = Number(r.y_coord);
    if (!r.car_park_no || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const { lat, lon } = svy21ToLatLon(x, y);
    if (!inSingapore(lat, lon)) continue;
    out.push({
      no: r.car_park_no,
      address: r.address,
      lat,
      lon,
      freeParking: r.free_parking,
      nightParking: r.night_parking,
    });
  }
  return out;
}

async function downloadCarparks() {
  const records = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const url = `${DATASET_URL}?resource_id=${DATASET_ID}&limit=${PAGE_SIZE}&offset=${offset}`;
    const payload = await getJson(url);
    const batch = payload?.result?.records;
    if (!Array.isArray(batch)) throw new DataSourceError('Unexpected carpark dataset response shape');
    records.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return parseCarparkRecords(records);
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
