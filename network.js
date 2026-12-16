// The static route network: stops and route names (stops.json, loaded first) and the
// simplified route lines (routes.json, attached when it arrives). Read-only after load.
// Built by tools/snapshot.mjs.
import { distanceM } from "./geo.js";
import { routeName, stopName } from "./copy.js";

const CELL = 0.005; // degrees; about 550 m north–south, 400 m east–west in Toronto
const OLD_AFTER_MS = 8 * 7 * 86_400_000;

export class Network {
  constructor(json) {
    this.generatedAt = json.generatedAt ? new Date(json.generatedAt) : null;
    this.routes = json.routes.map((r) => ({ ...r, name: routeName(r.title), paths: r.paths ?? [] }));
    this.routeByTag = new Map(this.routes.map((r) => [r.tag, r]));
    this.stops = Object.entries(json.stops).map(([id, [title, lat, lon, routes]]) => ({
      id,
      title: stopName(title),
      lat,
      lon,
      routes: [...routes].sort(byRouteNumber),
    }));
    this.stopById = new Map(this.stops.map((s) => [s.id, s]));
    this.grid = new Map();
    for (const s of this.stops) {
      const k = cellKey(s.lat, s.lon);
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(s);
    }
  }

  static async load(url, fetchImpl = fetch) {
    return new Network(await getStatic(url, fetchImpl));
  }

  /** Attach route lines from routes.json. Until then routes have no paths. */
  addPaths(json) {
    for (const r of this.routes) r.paths = json.paths?.[r.tag] ?? [];
    this.hasPaths = true;
  }
  async loadPaths(url, fetchImpl = fetch) {
    this.addPaths(await getStatic(url, fetchImpl));
  }

  isOld(now = Date.now()) {
    return this.generatedAt != null && now - this.generatedAt.getTime() > OLD_AFTER_MS;
  }

  /** Up to `max` stops within `radiusM` of a point, nearest first, each with `distance`. */
  nearest(lat, lon, { max = 3, radiusM = 600 } = {}) {
    const span = Math.ceil(radiusM / 400) ; // cells to search each way
    const [cy, cx] = [Math.floor(lat / CELL), Math.floor(lon / CELL)];
    const found = [];
    for (let y = cy - span; y <= cy + span; y++) {
      for (let x = cx - span; x <= cx + span; x++) {
        for (const s of this.grid.get(`${y}:${x}`) ?? []) {
          if (!s.routes.length) continue;
          const d = distanceM(lat, lon, s.lat, s.lon);
          if (d <= radiusM) found.push({ ...s, distance: d });
        }
      }
    }
    return found.sort((a, b) => a.distance - b.distance).slice(0, max);
  }

  /** Case-insensitive search: stop title, exact stopId, route tag or route title. Stops first. */
  search(query, limit = 8) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const routes = this.routes
      .filter((r) => r.tag.toLowerCase() === q || r.title.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
      .sort((a, b) => (a.tag.toLowerCase() === q ? -1 : b.tag.toLowerCase() === q ? 1 : byRouteNumber(a.tag, b.tag)))
      .map((r) => ({ type: "route", route: r }));
    const words = q.split(/\s+/);
    const stops = this.stops
      .filter((s) => s.id === q || words.every((w) => s.title.toLowerCase().includes(w)))
      .sort((a, b) => (a.id === q ? -1 : b.id === q ? 1 : a.title.localeCompare(b.title)))
      .map((s) => ({ type: "stop", stop: s }));
    // Stops first, but a route whose number was typed exactly is what the rider meant.
    const exactRoute = routes.length && routes[0].route.tag.toLowerCase() === q;
    const ordered = exactRoute ? [routes[0], ...stops, ...routes.slice(1)] : [...stops, ...routes];
    return ordered.slice(0, limit);
  }

  /** "East - 504 King towards Broadview Station" for a vehicle's dirTag, or "". */
  dirTitle(routeTag, dirTag) {
    return this.routeByTag.get(routeTag)?.dirs?.[dirTag] ?? "";
  }

  /** Bounding box [[s, w], [n, e]] of a route's paths. */
  bounds(routeTag) {
    const r = this.routeByTag.get(routeTag);
    if (!r) return null;
    let s = 90, w = 180, n = -90, e = -180;
    for (const p of r.paths) {
      for (let i = 0; i < p.length; i += 2) {
        s = Math.min(s, p[i]); n = Math.max(n, p[i]);
        w = Math.min(w, p[i + 1]); e = Math.max(e, p[i + 1]);
      }
    }
    return [[s, w], [n, e]];
  }
}

// "no-cache" revalidates with the server each visit (a cheap 304 when unchanged),
// so a regenerated snapshot reaches repeat visitors.
async function getStatic(url, fetchImpl) {
  const res = await fetchImpl(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Couldn't load ${url.split("/").pop()} (HTTP ${res.status}). It should sit beside index.html.`);
  return res.json();
}

function cellKey(lat, lon) {
  return `${Math.floor(lat / CELL)}:${Math.floor(lon / CELL)}`;
}

function byRouteNumber(a, b) {
  return (Number.parseInt(a, 10) || 0) - (Number.parseInt(b, 10) || 0) || String(a).localeCompare(String(b));
}
