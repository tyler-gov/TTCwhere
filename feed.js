// Talks to the feed: builds URLs, fetches with a timeout, parses, and schedules polls.
import {
  AGENCY, REQUEST_TIMEOUT_MS, BACKOFF_CAP_MS, BATCH_MS, BATCH_SLACK_MS, REPEAT_RETRY_MS, FAILURE_BASE_MS, feedBase,
  SPLIT_SHARE, SETTLE_MS, MAX_FOLLOW_UPS,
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

/** True when a new batch looks like the early piece of a split round and another look is allowed. */
export function needsFollowUp({ outcome, share = 1, followUps = 0 }) {
  return outcome === "new" && share < SPLIT_SHARE && followUps < MAX_FOLLOW_UPS;
}

/**
 * When to poll next.
 * - New batch that is only part of a round: look again in 2.5 s (at most twice a round).
 * - New batch: just after the next one is due (batch time + 30 s + 1.5 s slack).
 * - Repeat (the batch is late): look again in 3 s, slowing to 10 s after a few tries. A follow-up
 *   that finds nothing more means the round is complete, so it waits for the next one instead.
 * - Failure: back off 10 → 20 → 40 → 60 s.
 */
export function nextPollDelay({ outcome, now, batchAt, failures, repeats, share = 1, followUps = 0, wasFollowUp = false }) {
  if (outcome === "failed") return backoff(failures);
  if (needsFollowUp({ outcome, share, followUps })) return SETTLE_MS;
  if (outcome === "repeat" && !wasFollowUp) return repeats > 4 ? FAILURE_BASE_MS : REPEAT_RETRY_MS;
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
    this.followUps = 0; // extra looks taken in the current round
    this.roundShare = 1; // share of on-map vehicles moved on to this round's reports so far
    this.nextIsFollowUp = false;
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
    const wasFollowUp = this.nextIsFollowUp;
    if (!wasFollowUp) {
      this.followUps = 0; // a scheduled poll starts a new round
      this.roundShare = 0;
    }
    if (!(wasFollowUp && outcome === "repeat")) this.repeats = outcome === "repeat" ? this.repeats + 1 : 0;
    // Pieces of one round add up: 40% then 58% is a complete round, not two partial ones.
    if (outcome === "new") this.roundShare += this.store.lastShare ?? 1;
    const share = outcome === "new" ? this.roundShare : 1;
    const delay = nextPollDelay({
      outcome,
      now: Date.now(),
      batchAt: this.store.batchAt,
      failures: this.store.failures,
      repeats: this.repeats,
      share,
      followUps: this.followUps,
      wasFollowUp,
    });
    this.nextIsFollowUp = needsFollowUp({ outcome, share, followUps: this.followUps });
    if (this.nextIsFollowUp) this.followUps += 1;
    if (this.running && this.doc?.visibilityState !== "hidden") this.timer = setTimeout(() => this.poll(), delay);
  }
}
