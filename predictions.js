// Arrival times for one open stop: when to fetch, when to give up, and how each row is
// labelled. The join and the view rules are pure functions; Arrivals wires them to the feed.
import { STALE_MS, fill } from "./age.js";
import { copy, vehicleLine, routeName, destination } from "./copy.js";
import { PREDICTIONS_POLL_MS, BACKOFF_CAP_MS } from "./config.js";

const CUTOVER_MS = 60_000;
const CUTOVER_FAILURES = 2;

/** Wait before the next predictions request, measured from when the last one settled. */
export function predictionsDelay(failures) {
  // 20 → 20 → 40 → 60 (cap): one failed poll and its retry fit inside the 60 s cut-over.
  if (failures <= 1) return PREDICTIONS_POLL_MS;
  return Math.min(BACKOFF_CAP_MS, PREDICTIONS_POLL_MS * 2 ** (failures - 1));
}

/**
 * What the sheet shows: "loading" | "rows" | "down".
 * Rows are replaced only when the last success is over 60 s old (or never happened)
 * AND at least 2 requests in a row have failed.
 */
export function arrivalsState({ lastSuccessAt, failures }, now) {
  const old = lastSuccessAt == null || now - lastSuccessAt > CUTOVER_MS;
  if (failures >= CUTOVER_FAILURES && old) return "down";
  return lastSuccessAt == null ? "loading" : "rows";
}

/** Seconds left, counting down from when the prediction was fetched. */
export const secondsLeft = (seconds, fetchedAt, now) => Math.max(0, seconds - (now - fetchedAt) / 1000);

/**
 * Join predictions with the vehicle store. One row per prediction, sorted by time; routes with
 * nothing running get one "No service right now" row at the end. First matching rule wins:
 *   1 no service · 2 layover · 3 departure · 4 vehicle not in store · 5 stale · 6 fresh
 * @param {ReturnType<import("./parse.js").parsePredictions>} groups
 * @param {{ vehicles: Map<string, any>, ageOf: (v:any, now:number)=>number }} store
 */
export function joinRows(groups, store, fetchedAt, now) {
  const rows = [];
  const idle = [];
  for (const g of groups) {
    const route = routeName(g.routeTitle);
    if (g.noService) {
      idle.push({ kind: "none", route, toward: "", minutes: null, approx: false, square: null, line: copy.noService });
      continue;
    }
    for (const p of g.predictions) {
      const secs = secondsLeft(p.seconds, fetchedAt, now);
      const minutes = Math.floor(secs / 60);
      const base = { route, routeTag: g.route, toward: destination(p.dirTitle), minutes, seconds: secs, vehicle: p.vehicle };
      const est = (line) => ({ ...base, kind: "estimate", approx: true, square: { fill: 0, dashed: true }, line });
      if (p.layover) { rows.push(est(copy.estimate.layover)); continue; }
      if (p.departure) { rows.push(est(copy.estimate.departure)); continue; }
      const v = p.vehicle ? store.vehicles.get(p.vehicle) : undefined;
      if (!v) { rows.push(est(copy.estimate.missing)); continue; }
      const age = store.ageOf(v, now);
      const line = vehicleLine(v.id, v.mode, age);
      if (age >= STALE_MS) rows.push({ ...base, kind: "stale", approx: true, mode: v.mode, square: { fill: 0, dashed: true }, line });
      else rows.push({ ...base, kind: "live", approx: false, mode: v.mode, square: { fill: fill(age), dashed: false }, line });
    }
  }
  rows.sort((a, b) => a.seconds - b.seconds);
  return rows.concat(idle);
}

/**
 * Polls predictions for whichever stop is open. Stale answers for a previous stop are dropped.
 * Pass `fetchStop(stopId) → Promise<groups>` (throws on failure) and `onChange()`.
 */
export class Arrivals {
  constructor({
    fetchStop,
    onChange,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (t) => clearTimeout(t),
    clock = () => Date.now(),
  }) {
    Object.assign(this, { fetchStop, onChange, setTimer, clearTimer, clock });
    this.stopId = null;
    this.gen = 0;
    this.timer = null;
    this.paused = false;
    this.reset();
  }
  reset() {
    this.groups = [];
    this.fetchedAt = null;
    this.lastSuccessAt = null;
    this.failures = 0;
    this.inFlight = false;
  }
  open(stopId) {
    this.close();
    this.stopId = stopId;
    this.onChange();
    this.poll();
  }
  close() {
    this.gen += 1;
    this.clearTimer(this.timer);
    this.timer = null;
    this.stopId = null;
    this.reset();
  }
  pause() {
    this.paused = true;
    this.clearTimer(this.timer);
    this.timer = null;
  }
  resume() {
    this.paused = false;
    if (this.stopId != null && !this.inFlight) this.poll();
  }
  state(now = this.clock()) {
    return arrivalsState(this, now);
  }
  async poll() {
    if (this.stopId == null || this.paused) return;
    const gen = this.gen;
    this.clearTimer(this.timer);
    this.inFlight = true;
    try {
      const groups = await this.fetchStop(this.stopId);
      if (gen !== this.gen) return;
      this.groups = groups;
      this.fetchedAt = this.lastSuccessAt = this.clock();
      this.failures = 0;
    } catch {
      if (gen !== this.gen) return;
      this.failures += 1;
    } finally {
      if (gen === this.gen) this.inFlight = false;
    }
    if (gen !== this.gen) return;
    this.onChange();
    if (!this.paused) this.timer = this.setTimer(() => this.poll(), predictionsDelay(this.failures));
  }
}
