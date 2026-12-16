import { test } from "node:test";
import assert from "node:assert/strict";
import { Store, STALL_LAG_MS } from "../src/store.js";

const T0 = 1_800_000_000_000;
const veh = (id, secs, lat = 43.65, lon = -79.4, extra = {}) => ({
  id, route: "504", dir: "504_0", lat, lon, heading: 90, kmh: 10, mode: "bus", secs, ...extra,
});
const batch = (lastTime, vehicles) => ({ lastTime, vehicles });

test("age is measured from when the response arrived, not from the batch time", () => {
  // Measured live: secsSinceReport keeps rising between batches, so it is counted from
  // response time. A response 20 s after its batch with secs=20 means a 20 s old report.
  const s = new Store();
  s.ingest(batch(T0 - 20_000, [veh("a", 20)]), { now: T0 });
  assert.equal(s.ageOf(s.vehicles.get("a"), T0), 20_000);
  assert.equal(s.ageOf(s.vehicles.get("a"), T0 + 5_000), 25_000);
});

test("a wrong device clock cannot change ages (no server clock is used)", () => {
  const s = new Store();
  // lastTime 10 minutes "ahead" of our clock: ignored for ageing.
  s.ingest(batch(T0 + 600_000, [veh("a", 12)]), { now: T0 });
  assert.equal(s.ageOf(s.vehicles.get("a"), T0), 12_000);
  assert.equal(s.health(T0).state, "live");
});

test("a repeat (lastTime not advanced) is not accepted and changes nothing", () => {
  const s = new Store();
  assert.equal(s.ingest(batch(1000, [veh("a", 5)]), { now: T0 }), true);
  const before = s.vehicles.get("a").reportedAt;
  assert.equal(s.ingest(batch(1000, [veh("a", 15, 43.7)]), { now: T0 + 10_000 }), false);
  assert.equal(s.vehicles.get("a").reportedAt, before);
  assert.equal(s.vehicles.get("a").lat, 43.65);
});

test("a stopped vehicle that reports again gets its new time; the same report seen again does not", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 30)]), { now: T0 }); // reported at T0-30s
  s.ingest(batch(2000, [veh("a", 1)]), { now: T0 + 30_000 }); // same place, new report at T0+29s
  assert.equal(s.vehicles.get("a").reportedAt, T0 + 29_000);
  s.ingest(batch(3000, [veh("a", 31.5)]), { now: T0 + 60_500 }); // same report, receive jitter
  assert.equal(s.vehicles.get("a").reportedAt, T0 + 29_000);
});

test("vehicles missing from a response keep their position and keep ageing", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 0), veh("b", 0)]), { now: T0 });
  s.ingest(batch(2000, [veh("a", 0)]), { now: T0 + 30_000 });
  assert.ok(s.vehicles.has("b"));
  assert.equal(s.ageOf(s.vehicles.get("b"), T0 + 30_000), 30_000);
});

test("retirement: removed once 180 s behind the freshest report while the feed is live", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 0), veh("quiet", 0)]), { now: T0 });
  for (let i = 1; i <= 6; i++) s.ingest(batch(1000 + i, [veh("a", 0)]), { now: T0 + i * 30_000 });
  assert.equal(s.vehicles.has("quiet"), false); // 180 s behind
  assert.equal(s.vehicles.has("a"), true);
});

test("retirement: a vehicle that arrives already 180 s quiet is never drawn", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 2), veh("ghost", 182)]), { now: T0 });
  assert.equal(s.vehicles.has("ghost"), false);
  assert.equal(s.vehicles.has("a"), true);
});

test("whole-feed stall: last known vehicles stay (stale) under the banner instead of vanishing", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 5)]), { now: T0 });
  const later = T0 + 10 * 60_000;
  s.tick(later);
  assert.equal(s.vehicles.has("a"), true);
  const h = s.health(later);
  assert.equal(h.state, "stalled");
  assert.equal(h.lateMinutes, 10);
});

test("stall: freshest position over 90 s old, checked on tick; one failed poll never trips it", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 3)]), { now: T0 }); // freshest at T0-3s
  s.fail({ now: T0 + 31_500 }); // one failed poll after the next batch
  s.tick(T0 + 31_500 + 10_000); // retry 10 s later: lag ~45 s
  assert.equal(s.health(T0 + 41_500).state, "live");
  s.tick(T0 - 3_000 + STALL_LAG_MS + 1);
  assert.equal(s.health(T0 - 3_000 + STALL_LAG_MS + 1).state, "stalled");
});

test("stall: three consecutive failures; clears only on accepted data under 45 s old", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 0)]), { now: T0 });
  s.fail({ now: T0 + 1 });
  s.fail({ now: T0 + 2 });
  assert.equal(s.health(T0 + 2).state, "live");
  s.fail({ now: T0 + 3 });
  assert.equal(s.health(T0 + 3).state, "stalled");
  s.ingest(batch(2000, [veh("a", 50)]), { now: T0 + 60_000 }); // accepted but 50 s old
  assert.equal(s.health(T0 + 60_000).state, "stalled");
  s.ingest(batch(3000, [veh("a", 2)]), { now: T0 + 90_000 });
  assert.equal(s.health(T0 + 90_000).state, "live");
});

test("cold start: connecting, then unreachable after 3 failures; never 'minutes late' without data", () => {
  const s = new Store();
  assert.equal(s.health(T0).state, "connecting");
  s.fail(); s.fail();
  assert.equal(s.health().state, "connecting");
  s.fail();
  assert.equal(s.health().state, "unreachable");
  assert.equal(s.health().lateMinutes, undefined);
});

test("cold start on a saved relay copy 20 minutes old: stalled at once, every square stale", () => {
  const s = new Store();
  // The relay held the copy for 1,200 s; it was 3–60 s old when saved.
  s.ingest(batch(1000, [veh("a", 3), veh("b", 60)]), { now: T0, extraAgeMs: 1_200_000 });
  const h = s.health(T0);
  assert.equal(h.state, "stalled");
  assert.equal(h.lateMinutes, 20);
  for (const v of s.vehicles.values()) assert.ok(s.ageOf(v, T0) >= 1_200_000);
});

test("a frozen upstream: repeats are refused and the lag rises in real time", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 2)]), { now: T0 });
  for (let i = 1; i <= 60; i++) {
    s.ingest(batch(1000, [veh("a", 2 + i * 30)]), { now: T0 + i * 30_000 });
  }
  assert.equal(Math.round(s.feedLag(T0 + 1_800_000) / 1000), 1802);
});

test("feed reset: lastTime jumping back over 5 minutes starts counting again", () => {
  const s = new Store();
  s.ingest(batch(10_000_000, [veh("a", 2)]), { now: T0 });
  assert.equal(s.ingest(batch(10_000_000 - 400_000, [veh("a", 1, 43.7)]), { now: T0 + 30_000 }), true);
  assert.equal(s.vehicles.get("a").lat, 43.7);
  // A small step back is just a repeat.
  assert.equal(s.ingest(batch(10_000_000 - 450_000, [veh("a", 1, 43.8)]), { now: T0 + 60_000 }), false);
});

test("back from the background: no banner flash or emptied map before the resume fetch settles", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 0)]), { now: T0 });
  const back = T0 + 10 * 60_000;
  s.suspendChecks(back);
  s.tick(back + 1000);
  assert.equal(s.stalled, false);
  assert.equal(s.vehicles.has("a"), true);
  s.ingest(batch(2000, [veh("a", 1)]), { now: back + 1500 });
  s.releaseChecks();
  s.tick(back + 2000);
  assert.equal(s.health(back + 2000).state, "live");
});

test("back from the background: checks resume after 8 s even if the fetch hangs", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 0)]), { now: T0 });
  const back = T0 + 10 * 60_000;
  s.suspendChecks(back);
  s.tick(back + 8_000);
  assert.equal(s.stalled, true);
});

test("tween: never past the latest report, from where the square was drawn", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 0, 43.0, -79.0)]), { now: T0 });
  s.ingest(batch(2000, [veh("a", 0, 44.0, -79.0)]), { now: T0 + 30_000 });
  const v = s.vehicles.get("a");
  assert.deepEqual(s.positionOf(v, T0 + 30_000), [43.0, -79.0]);
  const mid = s.positionOf(v, T0 + 30_400)[0];
  assert.ok(mid > 43.0 && mid < 44.0);
  assert.deepEqual(s.positionOf(v, T0 + 31_000), [44.0, -79.0]);
  assert.deepEqual(s.positionOf(v, T0 + 30_400, false), [44.0, -79.0]); // reduced motion
});

test("typical age is the median of drawn vehicles", () => {
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 1), veh("b", 5), veh("c", 60)]), { now: T0 });
  assert.equal(s.typicalAge(T0), 5_000);
});

test("lastShare: the share of on-map vehicles a batch moved on to a newer report", () => {
  // The feed publishes a round in pieces; an early piece updates only some vehicles.
  const s = new Store();
  s.ingest(batch(1000, [veh("a", 5), veh("b", 5), veh("c", 5), veh("d", 5)]), { now: T0 });
  assert.equal(s.lastShare, 1); // nothing on the map yet to compare
  s.ingest(batch(31_000, [veh("a", 1, 43.66), veh("b", 35), veh("c", 35), veh("d", 35)]), { now: T0 + 30_000 });
  assert.equal(s.lastShare, 0.25);
  s.ingest(batch(31_800, [veh("a", 2, 43.66), veh("b", 1, 43.66), veh("c", 1, 43.66), veh("d", 36)]), { now: T0 + 31_000 });
  assert.equal(s.lastShare, 0.5);
});
