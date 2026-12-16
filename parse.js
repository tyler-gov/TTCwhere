// The only module that knows the feed's raw field names. Everything it returns is
// a domain object; everything it rejects is a FeedError.

export class FeedError extends Error {
  /** @param {"network"|"timeout"|"http"|"json"|"refused"|"empty"|"malformed"} kind */
  constructor(kind, detail = "") {
    super(`${kind}${detail ? `: ${detail}` : ""}`);
    this.kind = kind;
  }
}

/** Some fields arrive as a single object when there is only one item. */
export const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);

/** TTC's Flexity streetcars are numbered 4400–4699. The fleet decides mode, not the route. */
export function modeOf(id) {
  const n = Number(id);
  return n >= 4400 && n <= 4699 ? "streetcar" : "bus";
}

function refusal(body) {
  if (body && typeof body === "object" && body.Error) {
    const e = body.Error;
    throw new FeedError("refused", typeof e === "object" ? e.content ?? "" : String(e));
  }
}

const num = (s) => {
  const n = typeof s === "number" ? s : Number.parseFloat(s);
  return Number.isFinite(n) ? n : null;
};

/**
 * vehicleLocations → { lastTime, vehicles[] }.
 * lastTime is the feed's batch time: it moves forward about every 30 s and is used only to tell
 * a new batch from a repeat. secsSinceReport is counted from when the response was generated
 * (it keeps rising between batches), so a report time is receive time − secs (see store.js).
 */
export function parseVehicles(body) {
  refusal(body);
  const lastTime = num(body?.lastTime?.time);
  if (lastTime == null) throw new FeedError("malformed", "no lastTime");
  const vehicles = [];
  for (const v of arr(body.vehicle)) {
    if (!v || v.predictable === "false" || !v.routeTag) continue; // not in passenger service
    const lat = num(v.lat), lon = num(v.lon), secs = num(v.secsSinceReport);
    if (lat == null || lon == null || secs == null || !v.id) continue;
    vehicles.push({
      id: String(v.id),
      route: String(v.routeTag),
      dir: v.dirTag ? String(v.dirTag) : "",
      lat,
      lon,
      heading: num(v.heading) ?? -1,
      kmh: num(v.speedKmHr) ?? 0,
      secs: Math.max(0, secs),
      mode: modeOf(v.id),
    });
  }
  if (vehicles.length === 0) throw new FeedError("empty", "no vehicles in service");
  return { lastTime, vehicles };
}

/**
 * predictions → one group per route serving the stop:
 * { route, routeTitle, stopTitle, noService, predictions: [{ seconds, vehicle, dirTag, dirTitle, layover, departure }] }
 */
export function parsePredictions(body) {
  refusal(body);
  if (!body || typeof body !== "object" || !("predictions" in body)) {
    throw new FeedError("malformed", "no predictions");
  }
  return arr(body.predictions).map((g) => {
    const predictions = [];
    for (const d of arr(g.direction)) {
      for (const p of arr(d.prediction)) {
        const seconds = num(p.seconds);
        if (seconds == null) continue;
        predictions.push({
          seconds,
          vehicle: p.vehicle ? String(p.vehicle) : "",
          dirTag: p.dirTag ? String(p.dirTag) : "",
          dirTitle: d.title ? String(d.title) : "",
          layover: p.affectedByLayover === "true",
          departure: p.isDeparture === "true",
        });
      }
    }
    return {
      route: String(g.routeTag ?? ""),
      routeTitle: String(g.routeTitle ?? g.routeTag ?? ""),
      stopTitle: String(g.stopTitle ?? ""),
      noService: predictions.length === 0,
      predictions,
    };
  });
}
