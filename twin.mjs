// A local stand-in for the NextBus feed, plus a static file server for the app.
// The feed behaves like the real one (measured 2026-12-16): positions come in batches,
// lastTime is the batch time, and secsSinceReport is counted from when the response is made.
// Tests steer it with twin.set({...}).
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" };

export const STOP = { id: "TEST1", title: "King St West At Spadina Ave", lat: 43.6453, lon: -79.3958 };

export async function startTwin() {
  const state = {
    mode: "ok", // ok | fail | frozen
    relayAgeS: 0,
    batch: 0,
    batchAt: Date.now(),
    clock: () => Date.now(), // the browser's clock may be faked; the twin follows the test's notion of time
    vehicles: [
      { id: "4491", routeTag: "504", dirTag: "504_0_504A", lat: STOP.lat, lon: STOP.lon, heading: "90", speedKmHr: "12", predictable: "true", age: 4 },
      { id: "8589", routeTag: "504", dirTag: "504_1_504B", lat: 43.6468, lon: -79.4005, heading: "270", speedKmHr: "20", predictable: "true", age: 20 },
      { id: "3650", routeTag: "38", dirTag: "38_0", lat: 43.66, lon: -79.38, heading: "0", speedKmHr: "0", predictable: "true", age: 60 },
    ],
    predictions: [{ vehicle: "4491", seconds: 150 }, { vehicle: "", seconds: 700, layover: true }],
    requests: 0,
    // Stand-in for Google's Map Tiles API: "off" (no settings.json), "ok", "refuse" (bad key)
    // or "broken" (sessions start, but every tile fails).
    tiles: "off",
    google: { sessions: [], tiles: 0, viewports: 0 },
    // Stand-in for OpenFreeMap: "ok" (empty vector tiles), "off" (unreachable) or "noscript"
    // (the street-map script is missing from the site).
    osm: "ok",
    osmHits: { tilejson: 0, tiles: 0 },
  };

  function vehicleBody() {
    const now = state.clock();
    if (state.mode !== "frozen" && now - state.batchAt >= 30_000) {
      state.batch += 1;
      state.batchAt = now;
    }
    const sinceBatch = (now - state.batchAt) / 1000;
    return {
      lastTime: { time: String(1_797_000_000_000 + state.batch * 30_000) },
      copyright: "test",
      vehicle: state.vehicles.map(({ age, ...v }) => ({ ...v, lat: String(v.lat), lon: String(v.lon), secsSinceReport: String(Math.round(age + sinceBatch)) })),
    };
  }

  function predictionBody(stopId) {
    return {
      copyright: "test",
      predictions: [
        { routeTag: "304", routeTitle: "304-King", stopTitle: STOP.title, dirTitleBecauseNoPredictions: "East - 304 King towards Broadview Station" },
        {
          routeTag: "504",
          routeTitle: "504-King",
          stopTitle: STOP.title,
          direction: {
            title: "East - 504 King towards Broadview Station",
            prediction: state.predictions.map((p) => ({
              seconds: String(p.seconds), minutes: String(Math.floor(p.seconds / 60)), isDeparture: "false",
              dirTag: "504_0_504A", vehicle: p.vehicle, ...(p.layover ? { affectedByLayover: "true" } : {}),
            })),
          },
        },
      ],
      stopId,
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/publicJSONFeed") {
      state.requests += 1;
      const headers = {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "X-Relay-Age",
        ...(state.relayAgeS ? { "X-Relay-Age": String(state.relayAgeS) } : {}),
      };
      if (state.mode === "fail") {
        res.writeHead(503, headers).end("{}");
        return;
      }
      const cmd = url.searchParams.get("command");
      const body = cmd === "vehicleLocations" ? vehicleBody() : cmd === "predictions" ? predictionBody(url.searchParams.get("stopId")) : { Error: { content: "unknown", shouldRetry: "false" } };
      res.writeHead(200, headers).end(JSON.stringify(body));
      return;
    }
    // Google Map Tiles stand-in, and the settings.json that turns it on.
    if (url.pathname === "/settings.json") {
      if (state.tiles === "off") return res.writeHead(404).end();
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ googleMapsKey: "TEST-key-0123456789abcdefghijk" }));
    }
    if (url.pathname === "/v1/createSession") {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (state.tiles === "refuse" || url.searchParams.get("key") !== "TEST-key-0123456789abcdefghijk") {
        return res.writeHead(403, { "Content-Type": "application/json" }).end('{"error":{"code":403}}');
      }
      state.google.sessions.push(JSON.parse(body));
      const n = state.google.sessions.length;
      return res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ session: `test-session-${n}`, expiry: String(Math.floor(Date.now() / 1000) + 14 * 86400), tileWidth: 256, tileHeight: 256, imageFormat: "png" }));
    }
    if (url.pathname.startsWith("/v1/2dtiles/")) {
      state.google.tiles += 1;
      if (!url.searchParams.get("session")?.startsWith("test-session-")) return res.writeHead(400).end();
      if (state.tiles === "broken") return res.writeHead(500).end();
      return res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=3600" }).end(TILE_PNG);
    }
    if (url.pathname === "/tile/v1/viewport") {
      state.google.viewports += 1;
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ copyright: "Map data ©2026 Google", maxZoomRects: [] }));
    }
    // OpenFreeMap stand-in: a TileJSON whose tiles are all empty, so the street map loads (with
    // nothing on it) and nothing leaves the test machine.
    if (url.pathname === "/osm/planet") {
      state.osmHits.tilejson += 1;
      if (state.osm === "off") return res.writeHead(503, { "Access-Control-Allow-Origin": "*" }).end();
      const tiles = [`http://${req.headers.host}/osm/tiles/{z}/{x}/{y}.pbf`];
      return res
        .writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" })
        .end(JSON.stringify({ tilejson: "3.0.0", tiles, minzoom: 0, maxzoom: 14, bounds: [-180, -85, 180, 85] }));
    }
    if (url.pathname.startsWith("/osm/tiles/")) {
      state.osmHits.tiles += 1;
      return res.writeHead(204, { "Access-Control-Allow-Origin": "*" }).end();
    }
    if (url.pathname === "/street-map.js" && state.osm === "noscript") return res.writeHead(404).end();
    // Static files, plus a stops.json that includes the test stop.
    let path = decodeURIComponent(url.pathname);
    if (path === "/") path = "/index.html";
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT)) return res.writeHead(403).end();
    try {
      let data = await readFile(file);
      if (path === "/stops.json") {
        const json = JSON.parse(data);
        json.stops[STOP.id] = [STOP.title, STOP.lat, STOP.lon, ["304", "504"]];
        data = JSON.stringify(json);
      }
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    feed: `${base}/publicJSONFeed`,
    state,
    set: (patch) => Object.assign(state, patch),
    /** Publish a new batch now (tests that fake the browser clock can't wait 30 real seconds). */
    advance: () => {
      state.batch += 1;
      state.batchAt = Date.now();
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

// A 256 px stand-in tile: plain built-up paper with a darker edge, so tests and screenshots can
// see where tiles land. (Real tiles come from Google with street names.)
const TILE_PNG = (() => {
  const size = 256;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const edge = x === 0 || y === 0;
      const [r, g, b] = edge ? [205, 191, 166] : [233, 225, 208];
      const i = y * (size * 3 + 1) + 1 + x * 3;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
})();
