const EARTH_RADIUS_M = 6371000;
const WALK_M_PER_MIN = 80;

const toRad = (deg) => (deg * Math.PI) / 180;

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function walkMinutes(meters) {
  return Math.max(1, Math.round(meters / WALK_M_PER_MIN));
}

// Rough bounds of Singapore, used to reject coordinates that cannot be valid here.
export function inSingapore(lat, lon) {
  return lat >= 1.15 && lat <= 1.48 && lon >= 103.6 && lon <= 104.1;
}
