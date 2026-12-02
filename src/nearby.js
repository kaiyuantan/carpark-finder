import { haversineMeters, walkMinutes } from './geo.js';
import {
  expectedLots, hasEnoughHistory, rankCarparks, tierFor, trendLabel, trendPerMinute,
} from './predict.js';

export const HORIZONS = [0, 15, 30];
const TREND_LOOKBACK_MS = 45 * 60000;
const MAX_RESULTS = 30;
const STALE_AFTER_MIN = 30;

/** Minutes since a feed reading (Singapore local time, no zone in the feed). Null if unparseable. */
export function readingAgeMinutes(updated, nowMs) {
  const t = Date.parse(`${updated}+08:00`);
  return Number.isNaN(t) ? null : Math.max(0, Math.round((nowMs - t) / 60000));
}

/**
 * Builds the ranked list for a destination.
 * `carparks` is a Map of no -> {no,address,lat,lon,...}; `availability` is parseAvailability().rows;
 * `db` supplies recent snapshots and same-time history.
 */
export function buildNearby({ lat, lon, radiusM, horizonMin, carparks, availability, db, nowMs = Date.now() }) {
  const results = [];
  for (const a of availability) {
    const cp = carparks.get(a.carparkNo);
    if (!cp) continue;
    const distanceM = haversineMeters(lat, lon, cp.lat, cp.lon);
    if (distanceM > radiusM) continue;

    const recent = db.recent(a.carparkNo, nowMs - TREND_LOOKBACK_MS);
    const perMinute = trendPerMinute([...recent, { ts: nowMs, lots: a.lots }], nowMs);
    const hist = db.history(a.carparkNo, nowMs, nowMs + horizonMin * 60000); // Match the hour of arrival.
    const historyAvg = hasEnoughHistory(hist.days) ? hist.avg : null;
    const ageMin = readingAgeMinutes(a.updated, nowMs);
    const expected = expectedLots({ lots: a.lots, perMinute, horizonMin, historyAvg });

    results.push({
      carparkNo: a.carparkNo,
      address: cp.address,
      lat: cp.lat,
      lon: cp.lon,
      lots: a.lots,
      total: a.total,
      expectedLots: Math.round(expected),
      tier: tierFor(expected),
      trend: trendLabel(perMinute),
      usesHistory: historyAvg !== null,
      distanceM: Math.round(distanceM),
      walkMin: walkMinutes(distanceM),
      freeParking: cp.freeParking,
      nightParking: cp.nightParking,
      updated: a.updated,
      ageMin,
      stale: ageMin !== null && ageMin > STALE_AFTER_MIN,
    });
  }
  return rankCarparks(results).slice(0, MAX_RESULTS);
}
