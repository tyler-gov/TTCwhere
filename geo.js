// Small pure geometry helpers: distances, tap hit-testing and Toronto's sunrise and sunset.

const R = 6_371_008.8; // mean Earth radius, metres
const rad = (d) => (d * Math.PI) / 180;

export function distanceM(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Nearest point to (x, y) within `radius` screen pixels, or null.
 * @param {{id:string,x:number,y:number}[]} points
 */
export function nearestWithin(points, x, y, radius = 24) {
  let best = null, bestD = radius * radius;
  for (const p of points) {
    const d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d <= bestD) { best = p; bestD = d; }
  }
  return best;
}

/**
 * Sunrise and sunset (epoch ms) for the calendar day of `date` at the given place,
 * using the NOAA approximation (good to about a minute). Toronto by default.
 */
export function sunTimes(date = new Date(), lat = 43.65, lon = -79.38) {
  // Day of year in UTC, anchored at local noon of the place to pick the right day.
  const noonGuess = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 12) - (lon / 15) * 3_600_000;
  const n = Math.floor((noonGuess - Date.UTC(2000, 0, 1, 12)) / 86_400_000) + 0.0008;
  const Jstar = n - lon / 360;
  const M = (357.5291 + 0.98560028 * Jstar) % 360;
  const C = 1.9148 * Math.sin(rad(M)) + 0.02 * Math.sin(rad(2 * M)) + 0.0003 * Math.sin(rad(3 * M));
  const lambda = (M + C + 180 + 102.9372) % 360;
  const Jtransit = 2451545 + Jstar + 0.0053 * Math.sin(rad(M)) - 0.0069 * Math.sin(rad(2 * lambda));
  const sinDec = Math.sin(rad(lambda)) * Math.sin(rad(23.4397));
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * sinDec) / (Math.cos(rad(lat)) * cosDec);
  const H = (Math.acos(Math.max(-1, Math.min(1, cosH))) * 180) / Math.PI;
  const toMs = (J) => (J - 2440587.5) * 86_400_000;
  return { sunrise: toMs(Jtransit - H / 360), sunset: toMs(Jtransit + H / 360) };
}

/** "day" between Toronto sunrise and sunset, otherwise "night". */
export function themeAt(now = Date.now()) {
  const { sunrise, sunset } = sunTimes(new Date(now));
  return now >= sunrise && now < sunset ? "day" : "night";
}
