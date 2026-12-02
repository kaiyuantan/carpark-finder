// Turns a carpark's current lots, recent snapshots and history into a tier.
// Tiers are labels, not percentages: the data cannot support a precise probability.

export const TIERS = { LIKELY: 'likely', RISKY: 'risky', UNLIKELY: 'unlikely' };

const TREND_WINDOW_MIN = 45;
const MIN_TREND_SPAN_MIN = 10; // Readings seconds apart give wildly noisy slopes.
const MAX_HISTORY_WEIGHT = 0.5;
const MIN_HISTORY_DAYS = 3; // Distinct days, so one unusual day is not treated as a pattern.

/**
 * Lots gained per minute from snapshots within the trend window.
 * `recent` is [{ ts: epoch ms, lots }] in any order. Returns null with fewer than two points.
 */
export function trendPerMinute(recent, nowMs) {
  const pts = recent
    .filter((p) => nowMs - p.ts <= TREND_WINDOW_MIN * 60000)
    .sort((a, b) => a.ts - b.ts);
  if (pts.length < 2) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const minutes = (last.ts - first.ts) / 60000;
  if (minutes < MIN_TREND_SPAN_MIN) return null;
  return (last.lots - first.lots) / minutes;
}

export function trendLabel(perMinute) {
  if (perMinute === null) return 'unknown';
  if (perMinute <= -0.3) return 'filling';
  if (perMinute >= 0.3) return 'emptying';
  return 'steady';
}

/**
 * Expected lots `horizonMin` minutes ahead.
 * `historyAvg` is the mean lots at this weekday and time of day, or null if too few samples.
 */
export function expectedLots({ lots, perMinute, horizonMin, historyAvg }) {
  if (horizonMin <= 0) return lots;
  const extrapolated = lots + (perMinute ?? 0) * horizonMin;
  if (historyAvg === null || historyAvg === undefined) return Math.max(0, extrapolated);
  const w = Math.min(horizonMin / 60, MAX_HISTORY_WEIGHT);
  return Math.max(0, (1 - w) * extrapolated + w * historyAvg);
}

// Absolute lot counts only: a driver needs one space, so 9 free lots in a 500-lot carpark is not "full".
export function tierFor(expected) {
  if (expected < 3) return TIERS.UNLIKELY;
  if (expected < 10) return TIERS.RISKY;
  return TIERS.LIKELY;
}

export function hasEnoughHistory(distinctDays) {
  return distinctDays >= MIN_HISTORY_DAYS;
}

const TIER_ORDER = { likely: 0, risky: 1, unlikely: 2 };

// Probably-full and stale-reading carparks drop to the bottom; the rest sort by distance.
export function rankCarparks(items) {
  const sinks = (i) => (i.tier === TIERS.UNLIKELY || i.stale ? 1 : 0);
  return [...items].sort((a, b) => {
    const aFull = sinks(a);
    const bFull = sinks(b);
    if (aFull !== bFull) return aFull - bFull;
    if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
    return TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
  });
}
