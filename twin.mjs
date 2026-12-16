// A local stand-in for the NextBus feed, plus a static file server for the app.
// The feed behaves like the real one (measured 2026-12-16): positions come in batches,
// lastTime is the batch time, and secsSinceReport is counted from when the response is made.
// Tests steer it with twin.set({...}).
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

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
