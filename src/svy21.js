// Converts SVY21 (Singapore's projected grid) easting/northing to WGS84 lat/lon.
// Constants and series follow the published SVY21 specification.

const A = 6378137;
const F = 1 / 298.257223563;
const B = A * (1 - F);
const E2 = (2 * F) - (F * F);
const K = 1;
const LAT0 = (1.366666 * Math.PI) / 180;
const LON0 = (103.833333 * Math.PI) / 180;
const N0 = 38744.572;
const E0 = 28001.642;

function meridianArc(lat) {
  const e4 = E2 * E2;
  const e6 = e4 * E2;
  return A * (
    (1 - E2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * lat
    - ((3 * E2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * lat)
    + ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * lat)
    - ((35 * e6) / 3072) * Math.sin(6 * lat)
  );
}

export function svy21ToLatLon(easting, northing) {
  const mPrime = meridianArc(LAT0) + (northing - N0) / K;
  const n = (A - B) / (A + B);
  const n2 = n * n;
  const n3 = n2 * n;
  const n4 = n3 * n;
  const g = A * (1 - n) * (1 - n2) * (1 + (9 * n2) / 4 + (225 * n4) / 64);
  const sigma = mPrime / g;
  const latPrime = sigma
    + ((3 * n) / 2 - (27 * n3) / 32) * Math.sin(2 * sigma)
    + ((21 * n2) / 16 - (55 * n4) / 32) * Math.sin(4 * sigma)
    + ((151 * n3) / 96) * Math.sin(6 * sigma)
    + ((1097 * n4) / 512) * Math.sin(8 * sigma);

  const sin2 = Math.sin(latPrime) ** 2;
  const rho = (A * (1 - E2)) / (1 - E2 * sin2) ** 1.5;
  const v = A / Math.sqrt(1 - E2 * sin2);
  const psi = v / rho;
  const psi2 = psi * psi;
  const psi3 = psi2 * psi;
  const psi4 = psi3 * psi;
  const t = Math.tan(latPrime);
  const t2 = t * t;
  const t4 = t2 * t2;
  const t6 = t4 * t2;

  const ePrime = easting - E0;
  const x = ePrime / (K * v);
  const x3 = x ** 3;
  const x5 = x ** 5;
  const x7 = x ** 7;

  const latFactor = t / (K * rho);
  const lat1 = latFactor * ((ePrime * x) / 2);
  const lat2 = latFactor * ((ePrime * x3) / 24) * (-4 * psi2 + 9 * psi * (1 - t2) + 12 * t2);
  const lat3 = latFactor * ((ePrime * x5) / 720)
    * (8 * psi4 * (11 - 24 * t2) - 12 * psi3 * (21 - 71 * t2) + 15 * psi2 * (15 - 98 * t2 + 15 * t4) + 180 * psi * (5 * t2 - 3 * t4) + 360 * t4);
  const lat4 = latFactor * ((ePrime * x7) / 40320) * (1385 - 3633 * t2 + 4095 * t4 + 1575 * t6);
  const lat = latPrime - lat1 + lat2 - lat3 + lat4;

  const sec = 1 / Math.cos(latPrime);
  const lon1 = x * sec;
  const lon2 = ((x3 * sec) / 6) * (psi + 2 * t2);
  const lon3 = ((x5 * sec) / 120) * (-4 * psi3 * (1 - 6 * t2) + psi2 * (9 - 68 * t2) + 72 * psi * t2 + 24 * t4);
  const lon4 = ((x7 * sec) / 5040) * (61 + 662 * t2 + 1320 * t4 + 720 * t6);
  const lon = LON0 + lon1 - lon2 + lon3 - lon4;

  return { lat: (lat * 180) / Math.PI, lon: (lon * 180) / Math.PI };
}
