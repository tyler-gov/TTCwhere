// The relay, run in Node with a fake upstream and an in-memory Cache API.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../relay/worker.js";

let store, upstream, now;
beforeEach(() => {
  store = new Map();
  now = 1_800_000_000_000;
  globalThis.caches = {
    default: {
      async match(req) {
        const hit = store.get(req.url);
        if (!hit || hit.expires <= now) return undefined;
        return new Response(hit.body, { headers: hit.headers });
      },
      async put(req, res) {
        const ttl = Number(/max-age=(\d+)/.exec(res.headers.get("Cache-Control"))[1]);
        store.set(req.url, { body: await res.text(), headers: Object.fromEntries(res.headers), expires: now + ttl * 1000 });
      },
    },
  };
  globalThis.Date.now = () => now;
  upstream = { status: 200, body: JSON.stringify({ lastTime: { time: "1" }, vehicle: [{ id: "1" }] }), calls: 0 };
  globalThis.fetch = async () => {
    upstream.calls += 1;
    if (upstream.status === 0) throw new Error("down");
    return new Response(upstream.body, { status: upstream.status });
  };
});
const ctx = { waitUntil: (p) => p };
const get = async (qs) => {
  const res = await worker.fetch(new Request(`https://relay.test/publicJSONFeed?${qs}`), {}, ctx);
  await new Promise((r) => setImmediate(r));
  return res;
};

test("vehicles: shared for 10 s, and every answer says how long the relay has held it", async () => {
  let res = await get("command=vehicleLocations&a=ttc&t=0");
  assert.equal(res.headers.get("X-Relay-Age"), "0");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(res.headers.get("Access-Control-Expose-Headers"), /X-Relay-Age/);
  now += 6_000;
  res = await get("command=vehicleLocations&a=ttc&t=0");
  assert.equal(res.headers.get("X-Relay-Age"), "6");
  assert.equal(upstream.calls, 1);
});

test("vehicles: when TTC fails, the saved copy is served with its true age; after 30 min, 502", async () => {
  await get("command=vehicleLocations&a=ttc&t=0");
  upstream.status = 0;
  now += 20 * 60_000;
  let res = await get("command=vehicleLocations&a=ttc&t=0");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Relay-Age"), "1200");
  assert.equal(res.headers.get("X-Relay-Last-Good"), "1");
  now += 11 * 60_000;
  res = await get("command=vehicleLocations&a=ttc&t=0");
  assert.equal(res.status, 502);
});

test("vehicles: an HTTP-200 refusal from TTC is not cached as good data", async () => {
  upstream.body = JSON.stringify({ Error: { content: "x", shouldRetry: "true" } });
  const res = await get("command=vehicleLocations&a=ttc&t=0");
  assert.equal(res.status, 502);
  assert.equal(store.size, 0);
});

test("predictions: passed straight through, never cached; failure is a 502", async () => {
  upstream.body = JSON.stringify({ predictions: [] });
  await get("command=predictions&a=ttc&stopId=1");
  await get("command=predictions&a=ttc&stopId=1");
  assert.equal(upstream.calls, 2);
  assert.equal(store.size, 0);
  upstream.status = 500;
  assert.equal((await get("command=predictions&a=ttc&stopId=1")).status, 502);
});

test("only the two commands the app uses, for the TTC only", async () => {
  assert.equal((await get("command=routeConfig&a=ttc")).status, 400);
  assert.equal((await get("command=vehicleLocations&a=other")).status, 400);
});
