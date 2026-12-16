#!/usr/bin/env node
// Builds stops.json and routes.json from TTC's public NextBus feed.
// Run by hand at each TTC service change (roughly every six weeks):
//   node tools/snapshot.mjs                 fetch everything live
//   node tools/snapshot.mjs --cache <dir>   reuse <dir>/<tag>.json routeConfig files if present
//
// Two files, so arrival times never wait on route lines (see src/network.js for the reader):
//   stops.json  { generatedAt, routes: [{ tag, title, color, dirs: { dirTag: title } }],
//                 stops: { stopId: [title, lat, lon, [routeTag, …]] } }
//   routes.json { generatedAt, paths: { routeTag: [[lat,lon,lat,lon,…], …] } }
import { writeFile, readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FEED = "https://retro.umoiq.com/service/publicJSONFeed?a=ttc&command=";
const EPSILON = 0.00004; // degrees, about 4 m: invisible at street zoom
const CONCURRENCY = 4;
const here = dirname(fileURLToPath(import.meta.url));
const DATA = join(here, ".."); // beside index.html

const args = process.argv.slice(2);
const cacheDir = args.includes("--cache") ? args[args.indexOf("--cache") + 1] : null;

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const round5 = (n) => Math.round(n * 1e5) / 1e5;

async function getJSON(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (body.Error) throw new Error(`feed refused: ${body.Error.content}`);
      return body;
    } catch (err) {
      if (attempt >= 3) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

async function routeConfig(tag) {
  const cached = cacheDir && join(cacheDir, `${tag}.json`);
  if (cached && existsSync(cached)) return JSON.parse(await readFile(cached, "utf8"));
  return getJSON(`${FEED}routeConfig&r=${encodeURIComponent(tag)}`);
}

// Douglas–Peucker on [lat, lon] pairs. Iterative, so long paths can't overflow the stack.
export function simplify(points, eps = EPSILON) {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ay, ax] = points[a];
    const [by, bx] = points[b];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let worst = -1, worstD = 0;
    for (let i = a + 1; i < b; i++) {
      const [py, px] = points[i];
      let d;
      if (len2 === 0) d = Math.hypot(px - ax, py - ay);
      else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
        d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      }
      if (d > worstD) { worstD = d; worst = i; }
    }
    if (worstD > eps) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

async function main() {
  const list = arr((await getJSON(`${FEED}routeList`)).route);
  console.log(`routeList: ${list.length} routes`);
  let done = 0;
  const configs = await pool(list, CONCURRENCY, async (r) => {
    const cfg = await routeConfig(r.tag);
    if (++done % 25 === 0) console.log(`  ${done}/${list.length}`);
    return cfg.route;
  });

  const routes = [];
  const paths = {};
  const stops = {};
  let pointsIn = 0, pointsOut = 0;
  for (const r of configs) {
    if (!r) continue;
    const lines = [];
    for (const p of arr(r.path)) {
      const pts = arr(p.point).map((q) => [Number(q.lat), Number(q.lon)]);
      pointsIn += pts.length;
      const s = simplify(pts);
      pointsOut += s.length;
      if (s.length >= 2) lines.push(s.flatMap(([la, lo]) => [round5(la), round5(lo)]));
    }
    const dirs = {};
    for (const d of arr(r.direction)) dirs[d.tag] = d.title;
    routes.push({ tag: r.tag, title: r.title, color: `#${(r.color || "1c1b19").toLowerCase()}`, dirs });
    paths[r.tag] = lines;
    for (const s of arr(r.stop)) {
      if (!s.stopId) continue; // stops without a public id cannot be looked up for predictions
      const entry = (stops[s.stopId] ??= [s.title, round5(Number(s.lat)), round5(Number(s.lon)), []]);
      if (!entry[3].includes(r.tag)) entry[3].push(r.tag);
    }
  }

  const generatedAt = new Date().toISOString();
  await mkdir(DATA, { recursive: true });
  const stopsJson = JSON.stringify({ generatedAt, routes, stops });
  const routesJson = JSON.stringify({ generatedAt, paths });
  await writeFile(join(DATA, "stops.json"), stopsJson);
  await writeFile(join(DATA, "routes.json"), routesJson);
  console.log(
    `wrote stops.json (${routes.length} routes, ${Object.keys(stops).length} stops, ` +
      `${(stopsJson.length / 1024).toFixed(0)} KB) and routes.json ` +
      `(${pointsIn} → ${pointsOut} points, ${(routesJson.length / 1024).toFixed(0)} KB)`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
