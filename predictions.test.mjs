import { test } from "node:test";
import assert from "node:assert/strict";
import { joinRows, arrivalsState, predictionsDelay, secondsLeft, Arrivals } from "../src/predictions.js";

const T0 = 1_800_000_000_000;
const store = (vehicles = {}) => ({
  vehicles: new Map(Object.entries(vehicles).map(([id, v]) => [id, { id, mode: "streetcar", ...v }])),
  ageOf: (v, now) => now - v.reportedAt,
});
const pred = (over) => ({ seconds: 300, vehicle: "4491", dirTag: "504_0", dirTitle: "East - 504 King towards Broadview Station", layover: false, departure: false, ...over });
const group = (predictions, over = {}) => ({ route: "504", routeTitle: "504-King", stopTitle: "x", noService: predictions.length === 0, predictions, ...over });

test("row 1: a route with nothing running reads 'No service right now' and sorts last", () => {
  const rows = joinRows([group([], { route: "304", routeTitle: "304-King" }), group([pred({ vehicle: "" })])], store(), T0, T0);
  assert.equal(rows.at(-1).kind, "none");
  assert.equal(rows.at(-1).line, "No service right now");
  assert.equal(rows.at(-1).route, "304 King");
});

test("row 2: layover wins, even when the vehicle is on the map and stale", () => {
  const s = store({ 4491: { reportedAt: T0 - 120_000 } });
  const [r] = joinRows([group([pred({ layover: true })])], s, T0, T0);
  assert.equal(r.kind, "estimate");
  assert.equal(r.line, "Estimate · waiting at the end of the line");
  assert.equal(r.approx, true);
  assert.deepEqual(r.square, { fill: 0, dashed: true });
});

test("row 3: scheduled departure wins over a fresh vehicle", () => {
  const s = store({ 4491: { reportedAt: T0 - 5_000 } });
  const [r] = joinRows([group([pred({ departure: true })])], s, T0, T0);
  assert.equal(r.line, "Estimate · scheduled to leave from here");
});

test("row 4: no vehicle id, or a vehicle not on the map (never seen, retired or filtered)", () => {
  const [a] = joinRows([group([pred({ vehicle: "" })])], store(), T0, T0);
  const [b] = joinRows([group([pred({ vehicle: "9999" })])], store({ 4491: { reportedAt: T0 } }), T0, T0);
  assert.equal(a.line, "Estimate · vehicle not on the map");
  assert.equal(b.line, "Estimate · vehicle not on the map");
});

test("row 5: vehicle on the map but not seen for 90 s or more", () => {
  const [r] = joinRows([group([pred()])], store({ 4491: { reportedAt: T0 - 95_000 } }), T0, T0);
  assert.equal(r.kind, "stale");
  assert.equal(r.line, "Car 4491 · not seen for 95 s");
  assert.equal(r.approx, true);
});

test("row 6: fresh vehicle shows which car and how long ago it was seen", () => {
  const [r] = joinRows([group([pred()])], store({ 4491: { reportedAt: T0 - 12_000 } }), T0, T0);
  assert.equal(r.kind, "live");
  assert.equal(r.line, "Car 4491 · seen 12 s ago");
  assert.equal(r.approx, false);
  assert.ok(Math.abs(r.square.fill - (1 - 12 / 90)) < 1e-9);
  assert.equal(r.toward, "Broadview Station");
});

test("rows sort by time and count down from fetch time", () => {
  const rows = joinRows([group([pred({ seconds: 600, vehicle: "" }), pred({ seconds: 90, vehicle: "" })])], store(), T0, T0 + 40_000);
  assert.deepEqual(rows.map((r) => r.minutes), [0, 9]);
  assert.equal(secondsLeft(30, T0, T0 + 45_000), 0);
});

test("predictions backoff: 20 → 20 → 40 → 60 s", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(predictionsDelay), [20_000, 20_000, 40_000, 60_000, 60_000]);
});

test("cut-over: one failure then success never shows the message; two failures past 60 s do", () => {
  assert.equal(arrivalsState({ lastSuccessAt: T0, failures: 1 }, T0 + 59_000), "rows");
  assert.equal(arrivalsState({ lastSuccessAt: T0, failures: 1 }, T0 + 90_000), "rows");
  assert.equal(arrivalsState({ lastSuccessAt: T0, failures: 2 }, T0 + 56_000), "rows");
  assert.equal(arrivalsState({ lastSuccessAt: T0, failures: 2 }, T0 + 61_000), "down");
  assert.equal(arrivalsState({ lastSuccessAt: null, failures: 0 }, T0), "loading");
  assert.equal(arrivalsState({ lastSuccessAt: null, failures: 2 }, T0), "down");
});

test("Arrivals: worst-case timing of one failed poll still keeps rows", async () => {
  let now = T0;
  const timers = [];
  let fail = false;
  const a = new Arrivals({
    fetchStop: async () => {
      if (fail) throw new Error("offline");
      return [group([pred()])];
    },
    onChange() {},
    setTimer: (fn, ms) => timers.push({ fn, at: now + ms }),
    clearTimer() {},
    clock: () => now,
  });
  a.open("1115");
  await new Promise((r) => setImmediate(r));
  assert.equal(a.state(now), "rows");
  // Poll at 20 s times out after 8 s (settles at 28 s) …
  now = T0 + 28_000; fail = true;
  await a.poll();
  assert.equal(a.failures, 1);
  // … retry 20 s later at 48 s, settling by 56 s: inside the 60 s window.
  now = T0 + 56_000; fail = false;
  await a.poll();
  assert.equal(a.state(T0 + 61_000), "rows");
});

test("Arrivals: rows are cleared when another stop opens, and late answers for the old stop are dropped", async () => {
  let resolveOld;
  const a = new Arrivals({
    fetchStop: (id) => (id === "old" ? new Promise((r) => (resolveOld = r)) : Promise.resolve([group([pred()])])),
    onChange() {},
    setTimer: () => 0,
    clearTimer() {},
  });
  a.open("old");
  a.open("new");
  await new Promise((r) => setImmediate(r));
  resolveOld([group([pred({ vehicle: "OLD" })])]);
  await new Promise((r) => setImmediate(r));
  assert.equal(a.stopId, "new");
  assert.equal(a.groups[0].predictions[0].vehicle, "4491");
});
