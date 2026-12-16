// How old a position is, and what that looks like. Pure; shared by the map and the rows.

export const STALE_MS = 90_000; // drawn as a dashed outline from here
export const RETIRE_MS = 180_000; // removed once silent this long while the feed is live

/** Fill of the square, 1 = just reported, 0 = 90 s or older. Continuous. */
export function fill(ageMs) {
  return Math.max(0, Math.min(1, 1 - ageMs / STALE_MS));
}

export const isStale = (ageMs) => ageMs >= STALE_MS;

/** Whole seconds, never negative. */
export const ageSeconds = (ageMs) => Math.max(0, Math.floor(ageMs / 1000));

/** Median of a list of ages (ms), or null when empty. */
export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
