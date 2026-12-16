// The one file a deployer edits.
//
// FEED_BASE points at TTC's public NextBus JSON feed, which allows cross-origin
// reads, so the app needs no server. To use the optional relay (relay/worker.js),
// change FEED_BASE to "https://<your-relay-host>/publicJSONFeed". Nothing else changes.
export const FEED_BASE = "https://retro.umoiq.com/service/publicJSONFeed";
export const AGENCY = "ttc";
// The route network ships as two static files beside the pages, so arrival times never wait on
// route lines: stops.json (small, loaded first) and routes.json (the drawn lines).
// See tools/snapshot.mjs. In Node (tests, tools) they resolve from the project root.
const pageBase = globalThis.document?.baseURI;
export const STOPS_URL = pageBase ? new URL("stops.json", pageBase).href : new URL("../stops.json", import.meta.url).href;
export const ROUTES_URL = pageBase ? new URL("routes.json", pageBase).href : new URL("../routes.json", import.meta.url).href;

// Polling (milliseconds). The feed publishes a new batch of positions about every 30 s, so
// both views poll just after each batch: every poll brings new data, and nothing is fetched
// twice. The feed is not compressed (about 116 KB a poll at night), so this is also the
// cheapest schedule: about 14 MB an hour, more at rush hour when more vehicles run.
export const BATCH_MS = 30_000;
export const BATCH_SLACK_MS = 1_500; // poll this long after the batch is due
export const REPEAT_RETRY_MS = 3_000; // batch is late: look again soon
// The feed publishes each 30 s round in 1 to 4 pieces over about 1.5 s. If a fetch brought new
// reports for under 85% of the vehicles already on the map, it caught an early piece: fetch again
// shortly so the rest move now instead of 30 s later. Full rounds measure about 98%, split ones 40–57%.
export const SPLIT_SHARE = 0.85;
export const SETTLE_MS = 2_500;
export const MAX_FOLLOW_UPS = 2; // per round
export const FAILURE_BASE_MS = 10_000; // then 20, 40, 60 s
export const BACKOFF_CAP_MS = 60_000;
export const PREDICTIONS_POLL_MS = 20_000;
export const REQUEST_TIMEOUT_MS = 8_000;

// Where the map opens when location is unavailable: King St W & Spadina Ave.
export const HOME = { lat: 43.64545, lon: -79.39535, zoom: 15 };
export const CITY = { lat: 43.7001, lon: -79.4163, zoom: 12 };
export const NEARBY_RADIUS_M = 600;

// Local testing only: ?feed=<url> swaps the feed on localhost, never on a real host,
// so nobody can share a link that shows made-up vehicles under this app's name.
export function feedBase(loc = globalThis.location) {
  if (!loc) return FEED_BASE;
  const local = loc.hostname === "localhost" || loc.hostname === "127.0.0.1";
  const override = new URLSearchParams(loc.search).get("feed");
  return local && override ? override : FEED_BASE;
}
