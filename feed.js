// Talks to the feed: builds URLs, fetches with a timeout, parses, and schedules polls.
import {
  AGENCY, REQUEST_TIMEOUT_MS, BACKOFF_CAP_MS, BATCH_MS, BATCH_SLACK_MS, REPEAT_RETRY_MS, FAILURE_BASE_MS, feedBase,
} from "./config.js";
import { FeedError, parseVehicles, parsePredictions } from "./parse.js";

export function feedUrl(command, params = {}, base = feedBase()) {
  const q = new URLSearchParams({ command, a: AGENCY, ...params });
  return `${base}?${q}`;
}

async function getJSON(url, { timeoutMs = REQUEST_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch (err) {
    throw new FeedError(err?.name === "TimeoutError" ? "timeout" : "network", err?.message);
  }
  if (!res.ok) throw new FeedError("http", String(res.status));
  let body;
  try {
    body = await res.json();
  } catch (err) {
    throw new FeedError("json", err?.message);
  }
  return { body, headers: res.headers };
}

export async function fetchVehicles(opts) {
  const { body, headers } = await getJSON(feedUrl("vehicleLocations", { t: "0" }), opts);
  // A relay says how long it has held this copy, so ages stay true when it serves a saved one.
  const relayAge = Number(headers.get("X-Relay-Age"));
  return { ...parseVehicles(body), extraAgeMs: Number.isFinite(relayAge) && relayAge > 0 ? relayAge * 1000 : 0 };
}

export async function fetchPredictions(stopId, opts) {
  const { body } = await getJSON(feedUrl("predictions", { stopId }), opts);
  return parsePredictions(body);
}

/** Interval after `failures` consecutive failures: 10, 20, 40, then 60 s. */
export function backoff(failures) {
  return Math.min(BACKOFF_CAP_MS, FAILURE_BASE_MS * 2 ** Math.max(0, failures - 1));
}

/**
 * When to poll next.
 * - New batch: just after the next one is due (batch time + 30 s + 1.5 s slack).
 * - Repeat (the batch is late): look again in 3 s, slowing to 10 s after a few tries.
 * - Failure: back off 10 → 20 → 40 → 60 s.
 */
export function nextPollDelay({ outcome, now, batchAt, failures, repeats }) {
  if (outcome === "failed") return backoff(failures);
  if (outcome === "repeat") return repeats > 4 ? FAILURE_BASE_MS : REPEAT_RETRY_MS;
  const due = batchAt + BATCH_MS + BATCH_SLACK_MS - now;
  return Math.max(REPEAT_RETRY_MS, Math.min(BATCH_MS + BATCH_SLACK_MS, due));
}

/**
 * Polls vehicles into the store. Pauses while the page is hidden; on return it fetches at once
 * and holds stall/retirement checks until that fetch settles, so nothing flashes.
 */
export class VehiclePoller {
  constructor(store, { fetchImpl = fetchVehicles, doc = globalThis.document } = {}) {
    Object.assign(this, { store, fetchImpl, doc });
    this.timer = null;
    this.running = false;
    this.inFlight = false;
    this.repeats = 0;
    this.onVisibility = () => {
      if (this.doc.visibilityState === "hidden") {
        clearTimeout(this.timer);
        this.timer = null;
      } else if (this.running) {
        this.store.suspendChecks();
        this.poll({ resume: true });
      }
    };
  }
  start() {
    this.running = true;
    this.doc?.addEventListener("visibilitychange", this.onVisibility);
    this.poll();
  }
  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.doc?.removeEventListener("visibilitychange", this.onVisibility);
  }
  async poll({ resume = false } = {}) {
    if (this.inFlight) return;
    clearTimeout(this.timer);
    this.inFlight = true;
    let outcome = "failed";
    try {
      const data = await this.fetchImpl();
      outcome = this.store.ingest(data, { extraAgeMs: data.extraAgeMs }) ? "new" : "repeat";
    } catch (err) {
      if (!(err instanceof FeedError)) console.error(err);
      this.store.fail();
    } finally {
      this.inFlight = false;
      if (resume) this.store.releaseChecks();
    }
    this.repeats = outcome === "repeat" ? this.repeats + 1 : 0;
    if (this.running && this.doc?.visibilityState !== "hidden") {
      const delay = nextPollDelay({
        outcome,
        now: Date.now(),
        batchAt: this.store.batchAt,
        failures: this.store.failures,
        repeats: this.repeats,
      });
      this.timer = setTimeout(() => this.poll(), delay);
    }
  }
}
