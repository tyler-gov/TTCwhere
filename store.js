// Sole owner of vehicle state and feed health. Driven by explicit `now` values so it can be
// tested with a fake clock.
//
// Timing model (measured against the live feed, 2026-12-16):
// - The feed publishes positions in batches about every 30 s; `lastTime` is the batch time.
// - `secsSinceReport` is counted from when the response was generated, and keeps rising
//   between batches. So a vehicle's report time is (receive time − secs), on our own clock.
//   No server clock or offset is needed, and a wrong device clock cannot make ages wrong.
// - A response whose lastTime has not moved forward is a repeat: nothing in it is new.
import { RETIRE_MS, median } from "./age.js";

const REBASE_MS = 5 * 60_000; // lastTime this far behind the high-water mark: the feed was reset
export const STALL_LAG_MS = 90_000; // the freshest position is older than three batches
const CLEAR_LAG_MS = 45_000;
const STALL_FAILURES = 3;
const RESUME_GRACE_MS = 8_000;
export const TWEEN_MS = 800;

export class Store {
  constructor() {
    /** @type {Map<string, any>} */
    this.vehicles = new Map();
    this.lastTime = null; // batch time of the newest accepted response
    this.freshestAt = null; // local time of the newest position in it
    this.batchAt = null; // local time that batch was published (receive − smallest secs)
    this.lastShare = 1; // share of on-map vehicles the last batch moved on to a newer report
    this.lastAcceptedAt = null; // local time the newest accepted response arrived
    this.failures = 0;
    this.stalled = false;
    this.suspendedAt = null; // set while returning from the background
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit() {
    for (const fn of this.listeners) fn(this);
  }

  ageOf(v, now = Date.now()) {
    return Math.max(0, now - v.reportedAt);
  }
  /** How old the freshest position on the map is. Null before any data. */
  feedLag(now = Date.now()) {
    return this.freshestAt == null ? null : Math.max(0, now - this.freshestAt);
  }
  get everAccepted() {
    return this.lastTime != null;
  }

  /**
   * Feed a parsed vehicleLocations response in.
   * @param {{lastTime:number, vehicles:any[]}} data
   * @param {{now?:number, extraAgeMs?:number}} opts extraAgeMs: how long a relay held this copy
   * @returns {boolean} whether it was accepted as new data
   */
  ingest(data, { now = Date.now(), extraAgeMs = 0 } = {}) {
    const { lastTime } = data;
    if (this.lastTime != null && lastTime < this.lastTime - REBASE_MS) this.lastTime = null; // feed reset
    if (this.lastTime != null && lastTime <= this.lastTime) return false; // a repeat: lag keeps rising

    const generatedAt = now - Math.max(0, extraAgeMs);
    let freshest = -Infinity;
    for (const v of data.vehicles) freshest = Math.max(freshest, generatedAt - v.secs * 1000);

    this.lastTime = lastTime;
    this.freshestAt = freshest;
    this.batchAt = freshest;
    this.lastAcceptedAt = now;
    this.failures = 0;

    let known = 0, newer = 0; // vehicles already on the map, and those with a newer report now
    for (const raw of data.vehicles) {
      const reportedAt = generatedAt - raw.secs * 1000;
      const quietFor = freshest - reportedAt; // how far it trails the rest of the fleet
      const { secs, ...v } = raw;
      v.reportedAt = reportedAt;
      const prev = this.vehicles.get(v.id);
      if (!prev) {
        if (quietFor >= RETIRE_MS) continue; // arrived already gone quiet: never drawn
        this.vehicles.set(v.id, { ...v, fromLat: v.lat, fromLon: v.lon, movedAt: -Infinity });
        continue;
      }
      known += 1;
      if (reportedAt > prev.reportedAt + 2000) newer += 1;
      // Never step back to an older report (allow 1 s of receive-time jitter).
      if (reportedAt < prev.reportedAt - 1000) continue;
      const moved = v.lat !== prev.lat || v.lon !== prev.lon;
      if (!moved) {
        // A stopped vehicle reporting again gets its new time. Within 2 s it is the same report
        // seen again: keep the older time so receive jitter can't make it look fresher.
        const sameReport = Math.abs(reportedAt - prev.reportedAt) <= 2000;
        Object.assign(prev, v, { reportedAt: sameReport ? Math.min(prev.reportedAt, reportedAt) : reportedAt });
        continue;
      }
      const [curLat, curLon] = this.positionOf(prev, now); // start from where it is drawn now
      Object.assign(prev, v, { fromLat: curLat, fromLon: curLon, movedAt: now });
    }

    // Share of on-map vehicles this batch moved on to a newer report: low means the feed is
    // still publishing the rest of this round (see SPLIT_SHARE in config.js).
    this.lastShare = known ? newer / known : 1;
    if (this.stalled && this.feedLag(now) < CLEAR_LAG_MS) this.stalled = false;
    this.tick(now, { quiet: true });
    this.emit();
    return true;
  }

  /** A request failed (network, timeout, HTTP, bad JSON, refusal or empty). Vehicles are untouched. */
  fail({ now = Date.now() } = {}) {
    this.failures += 1;
    this.tick(now, { quiet: true });
    this.emit();
  }

  /** Called when the page comes back from the background, before the resume fetch. */
  suspendChecks(now = Date.now()) {
    this.suspendedAt = now;
  }
  /** Called when the first fetch after resume settles. */
  releaseChecks() {
    this.suspendedAt = null;
  }

  /**
   * Once a second: retire vehicles that fell silent while the rest of the fleet kept reporting,
   * and update stall state. Retirement is measured against the freshest position, so when the
   * whole feed stalls the last known vehicles stay on the map (dashed) under the banner.
   */
  tick(now = Date.now(), { quiet = false } = {}) {
    if (this.suspendedAt != null && now - this.suspendedAt < RESUME_GRACE_MS) {
      if (!quiet) this.emit();
      return;
    }
    this.suspendedAt = null;
    if (this.freshestAt != null) {
      for (const [id, v] of this.vehicles) {
        if (this.freshestAt - v.reportedAt >= RETIRE_MS) this.vehicles.delete(id);
      }
      if (this.feedLag(now) > STALL_LAG_MS || this.failures >= STALL_FAILURES) this.stalled = true;
    }
    if (!quiet) this.emit();
  }

  /**
   * What the banner should say.
   * connecting: nothing yet · unreachable: nothing yet and 3+ failures ·
   * stalled: freshest position over 90 s old, or 3+ failures · live
   */
  health(now = Date.now()) {
    if (!this.everAccepted) return { state: this.failures >= STALL_FAILURES ? "unreachable" : "connecting" };
    const lag = this.feedLag(now);
    if (this.stalled) return { state: "stalled", lagMs: lag, lateMinutes: Math.max(1, Math.floor(lag / 60_000)) };
    return { state: "live", lagMs: lag };
  }

  /** Interpolated position for drawing. Never extrapolates past the latest report. */
  positionOf(v, now = Date.now(), animate = true) {
    const e = this.progressOf(v, now, animate);
    if (e === 1) return [v.lat, v.lon];
    return [v.fromLat + (v.lat - v.fromLat) * e, v.fromLon + (v.lon - v.fromLon) * e];
  }

  /** How far along its slide a vehicle is: 0 at the old position, 1 at the new one (ease-out). */
  progressOf(v, now = Date.now(), animate = true) {
    if (!animate) return 1;
    const t = (now - v.movedAt) / TWEEN_MS;
    if (!(t < 1)) return 1;
    return t < 0 ? 0 : 1 - (1 - t) ** 3;
  }

  isTweening(now = Date.now()) {
    for (const v of this.vehicles.values()) if (now - v.movedAt < TWEEN_MS) return true;
    return false;
  }

  /** Median age of drawn vehicles ("Most checked in within N s"), or null. */
  typicalAge(now = Date.now()) {
    const ages = [];
    for (const v of this.vehicles.values()) ages.push(this.ageOf(v, now));
    return median(ages);
  }
}
