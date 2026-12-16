import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Network } from "../src/network.js";
import { distanceM, nearestWithin, sunTimes, themeAt } from "../src/geo.js";
import { nextPollDelay, backoff, feedUrl, VehiclePoller } from "../src/feed.js";
import { Store } from "../src/store.js";
import { feedBase, FEED_BASE } from "../src/config.js";
import { seenPhrase, routeName, destination, copy } from "../src/copy.js";
import { fill, isStale } from "../src/age.js";
import { simplify } from "../tools/snapshot.mjs";
import { squareSize, legibleRouteColour } from "../src/map.js";

const stopsJson = JSON.parse(readFileSync(new URL("../stops.json", import.meta.url)));
const net = new Network(stopsJson);

test("snapshot: every stop has a route and the 504 King is present", () => {
  assert.ok(net.stops.length > 8000);
  assert.ok(net.routeByTag.get("504"));
  assert.equal(net.routeByTag.get("504").name, "504 King");
});

test("nearest: King & Spadina finds stops within 600 m, nearest first", () => {
  const near = net.nearest(43.6453, -79.3958);
  assert.equal(near.length, 3);
  assert.ok(near[0].distance <= near[1].distance && near[1].distance <= near[2].distance);
  assert.ok(near.every((s) => s.distance <= 600 && s.routes.length));
});

test("nearest: the grid search reaches 600 m east–west (cells are only ~400 m wide there)", () => {
  const s = new Network({
    generatedAt: "2026-12-16T00:00:00Z",
    routes: [{ tag: "1", title: "1-Test", color: "#000000", dirs: {} }],
    stops: { far: ["East stop", 43.65, -79.38 + 580 / (111_320 * Math.cos((43.65 * Math.PI) / 180)), ["1"]] },
  });
  const [hit] = s.nearest(43.65, -79.38);
  assert.ok(hit, "stop 580 m east must be found");
  assert.ok(Math.abs(hit.distance - 580) < 5);
  assert.equal(s.nearest(43.65, -79.38, { radiusM: 500 }).length, 0);
});

test("nearest: a fix with no stop within 600 m returns none", () => {
  assert.deepEqual(net.nearest(43.3, -79.9), []);
});

test("search: route number, route name, stop words and stop id; at most 8", () => {
  assert.equal(net.search("504")[0].route.tag, "504");
  assert.ok(net.search("king").length <= 8);
  const spadina = net.search("spadina king");
  assert.equal(spadina[0].type, "stop");
  assert.ok(spadina.every((r) => r.type !== "stop" || /spadina/i.test(r.stop.title)));
  const id = net.stops.find((st) => st.id.length >= 4).id; // stop numbers are 4–5 digits
  assert.equal(net.search(id)[0].stop.id, id);
  // "100" is both a route and a stop number: the route comes first, the stop is still listed.
  const both = net.search("100").map((r) => r.route?.tag ?? `stop ${r.stop.id}`);
  assert.equal(both[0], "100");
  assert.ok(both.includes("stop 100"));
  assert.deepEqual(net.search("   "), []);
});

test("network age: flagged after 8 weeks", () => {
  const gen = net.generatedAt.getTime();
  assert.equal(net.isOld(gen + 55 * 86_400_000), false);
  assert.equal(net.isOld(gen + 57 * 86_400_000), true);
});

test("geo: distance and the 24 px tap target picks the nearest square", () => {
  assert.ok(Math.abs(distanceM(43.65, -79.38, 43.66, -79.38) - 1112) < 3);
  const pts = [{ id: "a", x: 100, y: 100 }, { id: "b", x: 112, y: 100 }];
  assert.equal(nearestWithin(pts, 107, 100).id, "b");
  assert.equal(nearestWithin(pts, 105, 100).id, "a");
  assert.equal(nearestWithin(pts, 100, 125), null);
});

test("theme: Toronto sunrise and sunset on known dates (±5 min)", () => {
  const { sunrise, sunset } = sunTimes(new Date("2026-06-21T12:00:00Z"));
  // 2026-06-21 Toronto: sunrise ~05:36, sunset ~21:03 EDT (UTC−4)
  assert.ok(Math.abs(sunrise - Date.parse("2026-06-21T09:36:00Z")) < 5 * 60_000);
  assert.ok(Math.abs(sunset - Date.parse("2026-06-22T01:03:00Z")) < 5 * 60_000);
  assert.equal(themeAt(Date.parse("2026-12-16T17:00:00Z")), "day"); // noon EST
  assert.equal(themeAt(Date.parse("2026-12-16T04:00:00Z")), "night"); // 23:00 EST
});

test("polling: lock to the 30 s batch; repeats retry soon; failures back off 10/20/40/60", () => {
  const now = 1_000_000;
  assert.equal(nextPollDelay({ outcome: "new", now, batchAt: now - 4_000 }), 27_500);
  assert.equal(nextPollDelay({ outcome: "new", now, batchAt: now - 40_000 }), 3_000);
  assert.equal(nextPollDelay({ outcome: "repeat", now, repeats: 1 }), 3_000);
  assert.equal(nextPollDelay({ outcome: "repeat", now, repeats: 6 }), 10_000);
  assert.deepEqual([1, 2, 3, 4, 5].map(backoff), [10_000, 20_000, 40_000, 60_000, 60_000]);
});

test("polling: an early piece of a split round gets a follow-up look in 2.5 s, at most twice", () => {
  const now = 1_000_000;
  const base = { outcome: "new", now, batchAt: now - 2_000 };
  assert.equal(nextPollDelay({ ...base, share: 0.4 }), 2_500);
  assert.equal(nextPollDelay({ ...base, share: 0.4, followUps: 1 }), 2_500);
  assert.equal(nextPollDelay({ ...base, share: 0.4, followUps: 2 }), 29_500); // cap reached
  assert.equal(nextPollDelay({ ...base, share: 0.98 }), 29_500); // a full round
  // A follow-up that finds nothing more: the round is complete, wait for the next one.
  assert.equal(nextPollDelay({ outcome: "repeat", now, batchAt: now - 4_500, repeats: 1, wasFollowUp: true }), 27_000);
});

test("poller: a split round is completed by one follow-up, then it waits for the next round", async () => {
  // Ten vehicles. Fetch times and secsSinceReport as the live feed gives them.
  const fleet = (secsOf, lat) => Array.from({ length: 10 }, (_, i) => ({
    id: String(i), route: "504", dir: "504_0", lat: lat(i), lon: -79.4, heading: 0, kmh: 0, mode: "bus", secs: secsOf(i),
  }));
  const T = 1_800_000_000_000;
  const responses = [
    { at: T, lastTime: 1, vehicles: fleet(() => 1, () => 43.65) }, // first load
    // Next round, early piece: vehicles 0–3 report anew; 4–9 still show last round's report.
    { at: T + 30_000, lastTime: 2, vehicles: fleet((i) => (i < 4 ? 1 : 31), (i) => (i < 4 ? 43.66 : 43.65)) },
    // 2.5 s later: the rest of that round.
    { at: T + 32_500, lastTime: 3, vehicles: fleet((i) => (i < 4 ? 3.5 : 1), () => 43.66) },
  ];
  const delays = [];
  const realSetTimeout = globalThis.setTimeout, realNow = Date.now;
  let clock = T;
  globalThis.setTimeout = (fn, ms) => { delays.push(ms); return 0; };
  Date.now = () => clock;
  try {
    const p = new VehiclePoller(new Store(), {
      fetchImpl: async () => { const r = responses.shift(); clock = r.at; return { lastTime: r.lastTime, vehicles: r.vehicles, extraAgeMs: 0 }; },
      doc: undefined,
    });
    p.running = true;
    await p.poll(); // first load: full round
    await p.poll(); // early piece: 4 of 10 moved on
    await p.poll(); // follow-up: the other 6, so the round is complete
  } finally {
    globalThis.setTimeout = realSetTimeout;
    Date.now = realNow;
  }
  assert.ok(delays[0] > 20_000, `first load waits for the next round, got ${delays[0]}`);
  assert.equal(delays[1], 2_500);
  assert.ok(delays[2] > 20_000, `a completed round waits for the next one, got ${delays[2]}`);
});

test("feed URL and the localhost-only feed override", () => {
  assert.equal(feedUrl("predictions", { stopId: "1" }, "https://x/f"), "https://x/f?command=predictions&a=ttc&stopId=1");
  assert.equal(feedBase({ hostname: "localhost", search: "?feed=http://127.0.0.1:9/f" }), "http://127.0.0.1:9/f");
  assert.equal(feedBase({ hostname: "where.example.ca", search: "?feed=https://evil.example/f" }), FEED_BASE);
});

test("copy: plain phrases, sentence case", () => {
  assert.equal(seenPhrase(1500), "seen just now");
  assert.equal(seenPhrase(12_400), "seen 12 s ago");
  assert.equal(seenPhrase(95_000), "not seen for 95 s");
  assert.equal(seenPhrase(250_000), "not seen for 4 min");
  assert.equal(routeName("504-King"), "504 King");
  assert.equal(destination("East - 504 King towards Broadview Station"), "Broadview Station");
  assert.equal(copy.stalled(1), "Live updates are 1 minute late. You're seeing where vehicles were last seen.");
  assert.equal(copy.stalled(4), "Live updates are 4 minutes late. You're seeing where vehicles were last seen.");
});

test("age → fill is continuous and stale at 90 s", () => {
  assert.equal(fill(0), 1);
  assert.equal(fill(45_000), 0.5);
  assert.equal(fill(200_000), 0);
  assert.equal(isStale(89_999), false);
  assert.equal(isStale(90_000), true);
});

test("squares: phone 8/10/12, wall 10/12/14 and never under 10 px", () => {
  assert.deepEqual([11, 13, 16].map((z) => squareSize("stop", z)), [8, 10, 12]);
  assert.deepEqual([11, 13, 16].map((z) => squareSize("wall", z)), [10, 12, 14]);
});

test("route colour falls back to ink when it would vanish on the ground", () => {
  assert.equal(legibleRouteColour("#ff0000", "#d9d6cf", "#1c1b19"), "#ff0000");
  assert.equal(legibleRouteColour("#d0cec8", "#d9d6cf", "#1c1b19"), "#1c1b19");
  assert.equal(legibleRouteColour("bad", "#d9d6cf", "#1c1b19"), "#1c1b19");
});

test("snapshot simplification keeps ends and corners, drops straight-line points", () => {
  const line = [[0, 0], [0, 0.001], [0, 0.002], [0.001, 0.002]];
  assert.deepEqual(simplify(line), [[0, 0], [0, 0.002], [0.001, 0.002]]);
});


test("an old stop and route map says when it is from", async () => {
  const { copy } = await import("../src/copy.js");
  assert.equal(copy.oldMap(new Date("2026-10-14T12:00:00Z")), "Stop and route map from October 14, 2026. Some routes may have changed.");
});
