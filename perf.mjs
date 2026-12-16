// Can a cheap device keep the map smooth at rush hour? Run: npm run perf
//
// Loads each view against the local fake feed with a rush-hour fleet (1,600 vehicles; the
// most seen live was about 680 at night) on a 4x slowed CPU, with slow 4G for the first load,
// and measures the main-thread work per frame:
//   - wall: while every square slides to its new position (the 800 ms slide after each batch)
//   - phone: the slide, and a finger drag across the map
// Budget: median at most 10 ms of app work per frame and no run over 16 ms, which leaves the
// rest of a 16.7 ms frame for painting and compositing.
//
// What is counted: script, style and layout time (Chrome's ScriptDuration + RecalcStyleDuration +
// LayoutDuration), i.e. the work the app causes. What is not: this headless browser has no GPU,
// so after every frame it copies each full-screen canvas into the compositor in software
// (Canvas2DResourceProvider::ProduceCanvasResource in a trace, about 15 times the app's own
// script time). A GPU-backed canvas skips that copy, so counting it would measure this machine,
// not the app. Frame gaps are printed for reference only. Check real frame rates on the actual
// wall screen and a mid-range phone before launch.
//
// The budget is checked with the street map off (the route-line map), so it measures the app's own
// work. --street-map runs the same with the real OpenStreetMap street map (needs the internet), for
// reference only: MapLibre draws with WebGL, which this GPU-less browser runs in software and
// counts as script time, so its numbers here are far above a phone's.
//
// Options: --vehicles 1600  --cpu 4  --runs 4  --only wall|phone  --street-map  --json
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { startTwin } from "../test/e2e/twin.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const opt = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : dflt;
};
const N = Number(opt("vehicles", 1600));
const CPU = Number(opt("cpu", 4));
const RUNS = Number(opt("runs", 4));
const ONLY = opt("only", null);
const STREET_MAP = process.argv.includes("--street-map");
const BUDGET = { median: 10, p95: 16 };

// A fleet spread over the real network: each vehicle on a real stop, ages mostly under 35 s with
// a tail to 120 s so dashed squares are drawn too.
const { stops } = JSON.parse(await readFile(new URL("../stops.json", import.meta.url)));
const points = Object.values(stops);
let seed = 7;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const fleet = Array.from({ length: N }, (_, i) => {
  const [, lat, lon, tags] = points[Math.floor(rand() * points.length)];
  const streetcar = rand() < 0.12;
  return {
    id: String(streetcar ? 4400 + (i % 300) : 1000 + i),
    routeTag: tags[0] ?? "504",
    dirTag: `${tags[0]}_0`,
    lat, lon,
    heading: String(Math.floor(rand() * 360)),
    speedKmHr: String(Math.floor(rand() * 40)),
    predictable: "true",
    age: rand() < 0.9 ? Math.floor(rand() * 35) : 35 + Math.floor(rand() * 85),
  };
});
const nudge = () => {
  for (const v of fleet) {
    v.lat += (rand() - 0.5) * 0.002;
    v.lon += (rand() - 0.5) * 0.002;
  }
};

const q = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
};

async function measure(browser, twin, view) {
  const phone = view === "phone";
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true } : { viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 562.5, downloadThroughput: 180 * 1024, uploadThroughput: 84 * 1024 });
  await cdp.send("Performance.enable");

  const t0 = Date.now();
  // Phone: a busy downtown view (zoom 14) so a lot of the fleet is on screen.
  const path = phone ? "index.html" : "wall.html";
  const streets = STREET_MAP ? "" : `&osm=${encodeURIComponent(`${twin.base}/osm`)}`;
  await page.goto(`${twin.base}/${path}?feed=${encodeURIComponent(twin.feed)}&theme=night${streets}`);
  await page.waitForFunction((n) => globalThis.__ttc?.store.vehicles.size >= n * 0.95, N, { timeout: 120_000 });
  const firstLoad = Date.now() - t0;
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  if (phone) await page.evaluate(() => void globalThis.__ttc.map.setView([43.652, -79.39], 14, { animate: false }));
  await page.waitForTimeout(1500);

  const busy = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    const get = (n) => metrics.find((m) => m.name === n).value;
    return (get("ScriptDuration") + get("RecalcStyleDuration") + get("LayoutDuration")) * 1000; // ms so far, throttled
  };
  // Main-thread work per frame over a window, sampled frame by frame from page-side timestamps.
  const window = async (ms, during) => {
    const frames = page.evaluate(
      (ms) =>
        new Promise((done) => {
          const gaps = [];
          let last = performance.now();
          const end = last + ms;
          const step = (t) => {
            gaps.push(t - last);
            last = t;
            if (t < end) requestAnimationFrame(step);
            else done(gaps);
          };
          requestAnimationFrame(step);
        }),
      ms,
    );
    const b0 = await busy();
    await during?.();
    const gaps = await frames;
    return { gaps, perFrame: ((await busy()) - b0) / gaps.length }; // throttled ms per frame, which is what we budget
  };

  const slide = { perFrame: [], gaps: [] }, drag = { perFrame: [], gaps: [] };
  for (let run = 0; run < RUNS; run++) {
    nudge();
    const before = await page.evaluate(() => globalThis.__ttc.store.lastTime);
    twin.advance();
    await page.waitForFunction((b) => globalThis.__ttc.store.lastTime !== b, before, { timeout: 60_000 });
    const s = await window(800);
    slide.perFrame.push(s.perFrame);
    slide.gaps.push(...s.gaps);
    if (phone) {
      await page.waitForTimeout(900);
      const d = await window(1000, async () => {
        await page.mouse.move(200, 300);
        await page.mouse.down();
        for (let i = 1; i <= 30; i++) await page.mouse.move(200 + (run % 2 ? -1 : 1) * i * 4, 300 + i * 3);
        await page.mouse.up();
      });
      drag.perFrame.push(d.perFrame);
      drag.gaps.push(...d.gaps);
    }
  }
  const redraw = await page.evaluate(() => {
    const t = performance.now();
    globalThis.__ttc.vehicles.draw();
    return performance.now() - t;
  });
  await ctx.close();

  const sum = (x) => (x.perFrame.length ? { workMs: { median: q(x.perFrame, 0.5), max: q(x.perFrame, 1) }, frameGapMedianMs: q(x.gaps, 0.5) } : null);
  return { view, firstLoadMs: firstLoad, redrawMs: +redraw.toFixed(1), slide: sum(slide), drag: sum(drag) };
}

const twin = await startTwin();
twin.set({ vehicles: fleet, osm: "off" });
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } : undefined;
const browser = await chromium.launch({ proxy });
const results = [];
try {
  for (const view of ["wall", "phone"]) if (!ONLY || ONLY === view) results.push(await measure(browser, twin, view));
} finally {
  await browser.close();
  await twin.close();
}

const ok = (x) => !x || (x.workMs.median <= BUDGET.median && x.workMs.max <= BUDGET.p95);
const pass = STREET_MAP || results.every((r) => ok(r.slide) && ok(r.drag));
if (process.argv.includes("--json")) console.log(JSON.stringify({ vehicles: N, cpu: CPU, budget: BUDGET, results, pass }));
else {
  console.log(`${N} vehicles, CPU slowed ${CPU}x, budget: app work per frame (script + style + layout) median ≤ ${BUDGET.median} ms, worst run ≤ ${BUDGET.p95} ms`);
  if (STREET_MAP) console.log("With the OpenStreetMap street map: for reference only, no budget (WebGL is software-rendered here).");
  for (const r of results) {
    console.log(`\n${r.view}: first vehicles on screen over slow 4G in ${(r.firstLoadMs / 1000).toFixed(1)} s; one full redraw ${r.redrawMs} ms`);
    for (const [name, x] of [["slide", r.slide], ["drag", r.drag]]) {
      if (!x) continue;
      console.log(`  ${name}: work per frame median ${x.workMs.median} ms, worst run ${x.workMs.max} ms ${STREET_MAP ? "" : ok(x) ? "ok" : "OVER BUDGET"}  (frame gap here ${x.frameGapMedianMs} ms, software-rendered)`);
    }
  }
  console.log(STREET_MAP ? "" : pass ? "\nPASS" : "\nFAIL");
}
process.exitCode = pass ? 0 : 1;
