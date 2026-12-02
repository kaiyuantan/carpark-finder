import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDb } from './db.js';
import {
  DataSourceError, fetchAvailability as defaultFetchAvailability, loadCarparks as defaultLoadCarparks,
} from './hdb.js';
import { searchHdbAddresses, searchPlaces } from './geocode.js';
import { buildNearby, HORIZONS } from './nearby.js';
import { inSingapore } from './geo.js';
import { startRecorder, DEFAULT_INTERVAL_MIN } from './recorder.js';

const PUBLIC_DIR = resolve(fileURLToPath(new URL('../public/', import.meta.url)));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(JSON.stringify(body));
}

function parseCoord(value, min, max) {
  if (value === null || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

async function serveStatic(pathname, res) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const full = resolve(join(PUBLIC_DIR, normalize(rel)));
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + sep)) {
    res.writeHead(403, SECURITY_HEADERS);
    return res.end('Forbidden');
  }
  try {
    const body = await readFile(full);
    res.writeHead(200, { 'Content-Type': MIME[extname(full)] ?? 'application/octet-stream', ...SECURITY_HEADERS });
    res.end(body);
  } catch {
    res.writeHead(404, SECURITY_HEADERS);
    res.end('Not found');
  }
}

const SUGGESTION_LIMIT = 6;
const SUGGEST_LIMIT = 300; // Typing suggestions per client per minute.
const SEARCH_LIMIT = 20; // Online searches per client per minute.
const SEARCH_WINDOW_MS = 60000;

/** Sliding-window limiter keyed by client address. */
export function createLimiter(limit, windowMs) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
    return true;
  };
}

export function createApp({
  db,
  loadCarparks = defaultLoadCarparks,
  fetchAvailability = defaultFetchAvailability,
  search = searchPlaces,
}) {
  const allowSearch = createLimiter(SEARCH_LIMIT, SEARCH_WINDOW_MS);
  const allowSuggest = createLimiter(SUGGEST_LIMIT, SEARCH_WINDOW_MS);
  return createServer(async (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET', ...SECURITY_HEADERS });
      return res.end('Method not allowed');
    }
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/search') {
        if (url.searchParams.get('local') === '1') {
          // Suggestions while typing use the HDB address list only (no online geocoder), so the limit is generous.
          if (!allowSuggest(req.socket.remoteAddress ?? 'unknown')) {
            return sendJson(res, 429, { error: 'Too many requests. Wait a minute and try again.' });
          }
          const carparks = await loadCarparks();
          const results = searchHdbAddresses(url.searchParams.get('q') ?? '', carparks, SUGGESTION_LIMIT);
          return sendJson(res, 200, { results, unavailable: false });
        }
        if (!allowSearch(req.socket.remoteAddress ?? 'unknown')) {
          return sendJson(res, 429, { error: 'Too many searches. Wait a minute and try again.' });
        }
        const carparks = await loadCarparks();
        const { results, unavailable } = await search(url.searchParams.get('q'), carparks);
        return sendJson(res, 200, { results, unavailable });
      }
      if (url.pathname === '/api/nearby') {
        const lat = parseCoord(url.searchParams.get('lat'), -90, 90);
        const lon = parseCoord(url.searchParams.get('lon'), -180, 180);
        if (lat === null || lon === null || !inSingapore(lat, lon)) {
          return sendJson(res, 400, { error: 'lat and lon must be a location in Singapore' });
        }
        const radiusM = parseCoord(url.searchParams.get('radius') ?? '500', 100, 2000);
        const horizonMin = Number(url.searchParams.get('horizon') ?? '0');
        if (radiusM === null || !HORIZONS.includes(horizonMin)) {
          return sendJson(res, 400, { error: 'radius must be 100-2000 and horizon one of 0, 15, 30' });
        }
        const [carparks, snapshot] = await Promise.all([loadCarparks(), fetchAvailability()]);
        const items = buildNearby({ lat, lon, radiusM, horizonMin, carparks, availability: snapshot.rows, db });
        return sendJson(res, 200, { items, feedTimestamp: snapshot.timestamp, historyStats: db.stats() });
      }
      if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Unknown endpoint' });
      return await serveStatic(url.pathname, res);
    } catch (err) {
      if (err instanceof DataSourceError) {
        console.error(`[server] ${url.pathname} data source error: ${err.message}`);
        return sendJson(res, 502, { error: 'Could not reach the carpark data source. Try again shortly.' });
      }
      console.error(`[server] ${url.pathname} failed:`, err);
      return sendJson(res, 500, { error: 'Something went wrong on the server.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  const db = openDb(process.env.DB_PATH || undefined);
  if (process.env.RECORD !== '0') {
    startRecorder(db, Number(process.env.RECORD_INTERVAL_MIN) || DEFAULT_INTERVAL_MIN);
  }
  createApp({ db }).listen(port, host, () => console.log(`Carpark Finder on http://${host}:${port}`));
}
