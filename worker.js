// Optional relay for TTC Where (Cloudflare Worker). The app works without it.
//
// Why run it: one upstream fetch per Cloudflare location every 10 s however many screens
// are open; compressed responses (Cloudflare gzips/brotlis JSON: ~116 KB → ~20 KB); and a
// saved copy of the last good vehicle positions when the TTC feed is down.
//
// Same query interface as the TTC feed, so the app only changes FEED_BASE (src/config.js):
//   GET /publicJSONFeed?command=vehicleLocations&a=ttc&t=0
//   GET /publicJSONFeed?command=predictions&a=ttc&stopId=1234
//
// Honesty rules:
// - Every vehicle response says how long the relay has held it (X-Relay-Age, seconds), and the
//   app adds that to every vehicle's age. A saved copy is never shown as fresh.
// - Arrival predictions are never cached or saved: they carry no timestamp, so an old copy
//   would look live. If TTC fails, the relay fails (502) and the app says so.
// Caching uses the Workers Cache API, which works on a custom domain (see wrangler.toml), not
// on *.workers.dev; there the relay still works but every request goes upstream. The saved
// copy lasts up to 30 minutes, best effort: Cloudflare may evict it sooner.

const UPSTREAM = "https://retro.umoiq.com/service/publicJSONFeed";
const ALLOWED = new Set(["vehicleLocations", "predictions"]);
const FRESH_S = 10;
const SAVED_S = 30 * 60;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Expose-Headers": "X-Relay-Age, X-Relay-Last-Good",
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    if (request.method !== "GET" || url.pathname !== "/publicJSONFeed") return reply(404, { error: "not found" });
    const command = url.searchParams.get("command");
    if (!ALLOWED.has(command) || url.searchParams.get("a") !== "ttc") return reply(400, { error: "unsupported" });

    const upstreamUrl = `${UPSTREAM}?${url.searchParams}`;
    if (command === "predictions") return passThrough(upstreamUrl);
    return vehicles(upstreamUrl, ctx);
  },
};

async function passThrough(upstreamUrl) {
  try {
    const res = await fetch(upstreamUrl, { cf: { cacheTtl: 0 } });
    const body = await res.text();
    if (!res.ok || isRefusal(body)) return reply(502, { error: "upstream failed" });
    return new Response(body, { headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch {
    return reply(502, { error: "upstream unreachable" });
  }
}

async function vehicles(upstreamUrl, ctx) {
  const cache = caches.default;
  const freshKey = new Request("https://relay.cache/vehicles/fresh");
  const savedKey = new Request("https://relay.cache/vehicles/saved");
  const now = Date.now();

  const fresh = await cache.match(freshKey);
  if (fresh) return serve(fresh, now, false);

  try {
    const res = await fetch(upstreamUrl, { cf: { cacheTtl: 0 } });
    const body = await res.text();
    if (!res.ok || isRefusal(body) || !hasVehicles(body)) throw new Error("bad upstream");
    const stored = (ttl) =>
      new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${ttl}`, "X-Fetched-At": String(now) } });
    ctx.waitUntil(Promise.all([cache.put(freshKey, stored(FRESH_S)), cache.put(savedKey, stored(SAVED_S))]));
    return serve(stored(FRESH_S), now, false);
  } catch {
    const saved = await cache.match(savedKey);
    if (saved) return serve(saved, now, true);
    return reply(502, { error: "upstream failed and no saved copy" });
  }
}

function serve(stored, now, lastGood) {
  const fetchedAt = Number(stored.headers.get("X-Fetched-At")) || now;
  const age = Math.max(0, Math.round((now - fetchedAt) / 1000));
  return new Response(stored.body, {
    headers: {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Relay-Age": String(age),
      ...(lastGood ? { "X-Relay-Last-Good": "1" } : {}),
    },
  });
}

const isRefusal = (body) => body.startsWith('{"Error"') || /^\s*\{\s*"Error"\s*:/.test(body);
const hasVehicles = (body) => /"vehicle"\s*:/.test(body);

function reply(status, json) {
  return new Response(JSON.stringify(json), { status, headers: { ...cors, "Content-Type": "application/json" } });
}
