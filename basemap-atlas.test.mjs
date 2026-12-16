// The street map (Google Map Tiles, when a key is set up) and the atlas grid.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSettings, tileBase, tilePlan, sessionRequest, sessionCacheKey, TileSource, loadTileSource, TILE_API } from "../src/basemap.js";
import { atlasStyles, STYLE_VERSION } from "../src/atlas-style.js";
import { gridRef, railLabels, rowLines, colLines, GRID } from "../src/atlas.js";

const KEY = "AIzaTEST-0123456789abcdefghijklmnop";

test("settings: a key is read from settings.json; anything else means no street map", () => {
  assert.equal(parseSettings(JSON.stringify({ googleMapsKey: KEY })), KEY);
  assert.equal(parseSettings(JSON.stringify({ googleMapsKey: ` ${KEY}\n` })), KEY);
  assert.equal(parseSettings("{}"), "");
  assert.equal(parseSettings(JSON.stringify({ googleMapsKey: "PASTE-YOUR-KEY-HERE" })), "");
  assert.equal(parseSettings(JSON.stringify({ googleMapsKey: "<script>alert(1)</script>xxxxxxxxxx" })), "");
  assert.equal(parseSettings("not json"), "");
});

test("tiles: the stand-in tile server is only reachable from localhost", () => {
  const at = (hostname, search) => ({ hostname, search });
  assert.equal(tileBase(at("localhost", "?tiles=http://localhost:9/")), "http://localhost:9/");
  assert.equal(tileBase(at("tyler-gov.github.io", "?tiles=https://evil.example")), TILE_API);
  assert.equal(tileBase(at("127.0.0.1", "")), TILE_API);
});

test("tiles: sharp tiles on high-density phones; the wall uses big tiles one zoom out", () => {
  assert.deepEqual(tilePlan("stop", 1), { scale: "scaleFactor1x", highDpi: false, tileSize: 256, zoomOffset: 0 });
  assert.deepEqual(tilePlan("stop", 3), { scale: "scaleFactor2x", highDpi: true, tileSize: 256, zoomOffset: 0 });
  assert.deepEqual(tilePlan("wall", 1), { scale: "scaleFactor2x", highDpi: true, tileSize: 512, zoomOffset: -1 });
});

test("session request: roadmap in Canadian English with the atlas styles for the theme", () => {
  const body = sessionRequest("night", tilePlan("stop", 2));
  assert.equal(body.mapType, "roadmap");
  assert.equal(body.language, "en-CA");
  assert.equal(body.region, "CA");
  assert.deepEqual(body.styles, atlasStyles("night"));
  assert.notDeepEqual(atlasStyles("day"), atlasStyles("night"));
});

test("atlas styles: well-formed Google style rules, short enough that Google won't ignore them", () => {
  for (const theme of ["day", "night"]) {
    const styles = atlasStyles(theme);
    for (const r of styles) {
      assert.ok(Array.isArray(r.stylers) && r.stylers.length, JSON.stringify(r));
      for (const s of r.stylers) for (const [k, v] of Object.entries(s)) {
        if (k === "color") assert.match(v, /^#[0-9a-f]{6}$/);
        if (k === "visibility") assert.match(v, /^(on|off|simplified)$/);
      }
    }
    assert.ok(JSON.stringify(styles).length < 4000, `${theme}: ${JSON.stringify(styles).length} characters`);
  }
  // The things a rider steers by stay on; shops and icons go.
  const day = JSON.stringify(atlasStyles("day"));
  assert.match(day, /"featureType":"poi","stylers":\[\{"visibility":"off"\}\]/);
  assert.match(day, /"featureType":"poi.park","stylers":\[\{"visibility":"on"\}\]/);
  assert.match(day, /"elementType":"labels.icon","stylers":\[\{"visibility":"off"\}\]/);
});

function fakeGoogle({ status = 200, expiry = Math.floor(Date.now() / 1000) + 14 * 86400 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("settings.json")) return { ok: true, text: async () => JSON.stringify({ googleMapsKey: KEY }) };
    return { ok: status === 200, status, json: async () => ({ session: `s${calls.length}`, expiry: String(expiry) }) };
  };
  return { calls, fetchImpl };
}
const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), map: m };
};

test("session: started once, then reused from the browser's saved copy until a day before it ends", async () => {
  const g = fakeGoogle();
  const storage = memoryStorage();
  const plan = tilePlan("stop", 2);
  const src = new TileSource({ key: KEY, base: TILE_API, plan, fetchImpl: g.fetchImpl, storage });
  const a = await src.session("day");
  assert.equal(g.calls.length, 1);
  assert.equal(g.calls[0].url, `${TILE_API}/v1/createSession?key=${KEY}`);
  assert.equal(g.calls[0].init.method, "POST");
  assert.equal(JSON.parse(g.calls[0].init.body).styles.length, atlasStyles("day").length);
  assert.equal(await src.session("day"), a); // saved copy
  assert.equal(g.calls.length, 1);
  await src.session("night"); // each theme is its own style, so its own session
  assert.equal(g.calls.length, 2);
  await src.session("day", { fresh: true });
  assert.equal(g.calls.length, 3);
  // Saved under the style version, so a restyle never reuses an old session.
  assert.ok([...storage.map.keys()].every((k) => k.includes(STYLE_VERSION)));
  assert.notEqual(sessionCacheKey(KEY, "day", plan), sessionCacheKey(`${KEY}x`, "day", plan));
});

test("session: one that ends within a day is replaced; a refusal is an error", async () => {
  const g = fakeGoogle({ expiry: Math.floor(Date.now() / 1000) + 3600 });
  const src = new TileSource({ key: KEY, base: TILE_API, plan: tilePlan("stop"), fetchImpl: g.fetchImpl, storage: memoryStorage() });
  await src.session("day");
  await src.session("day");
  assert.equal(g.calls.length, 2);
  const refused = new TileSource({ key: KEY, base: TILE_API, plan: tilePlan("stop"), fetchImpl: fakeGoogle({ status: 403 }).fetchImpl, storage: null });
  await assert.rejects(refused.session("day"), /refused \(403\)/);
});

test("loadTileSource: no settings.json (or no key in it) means the route-line map", async () => {
  const missing = async () => ({ ok: false, status: 404, text: async () => "" });
  assert.equal(await loadTileSource({ view: "stop", fetchImpl: missing, loc: null, storage: null }), null);
  const offline = async () => { throw new TypeError("Failed to fetch"); };
  assert.equal(await loadTileSource({ view: "stop", fetchImpl: offline, loc: null, storage: null }), null);
  const src = await loadTileSource({ view: "wall", fetchImpl: fakeGoogle().fetchImpl, loc: null, storage: null });
  assert.equal(src.key, KEY);
  assert.equal(src.plan.tileSize, 512);
  assert.equal(src.tileUrl("abc"), `${TILE_API}/v1/2dtiles/{z}/{x}/{y}?session=abc&key=${KEY}`);
  assert.match(src.viewportUrl("abc", { zoom: 15, north: 43.7, south: 43.6, east: -79.3, west: -79.5 }), /^https:\/\/tile\.googleapis\.com\/tile\/v1\/viewport\?session=abc&key=.+&zoom=15&north=43\.70000&south=43\.60000&east=-79\.30000&west=-79\.50000$/);
});

test("atlas grid: 2 km squares, A–P north to south, 1–22 west to east", () => {
  assert.equal(gridRef(43.6453, -79.3958), "L10"); // King and Spadina
  assert.equal(gridRef(43.6677, -79.3948), "K10"); // Spadina and Bloor
  assert.equal(gridRef(GRID.north - 0.0001, GRID.west + 0.0001), "A1");
  assert.equal(gridRef(GRID.north - GRID.rows * GRID.dLat + 0.0001, GRID.west + GRID.cols * GRID.dLon - 0.0001), "P22");
  assert.equal(gridRef(GRID.north + 0.001, -79.4), "");
  assert.equal(gridRef(43.7, GRID.west - 0.001), "");
  assert.equal(rowLines().length, 17);
  assert.equal(colLines().length, 23);
  // Every TTC stop near the city falls inside the grid.
  assert.ok(GRID.north - GRID.rows * GRID.dLat < 43.58 && GRID.west + GRID.cols * GRID.dLon > -79.12);
});

test("rail labels: centred on the visible part of each square, too-narrow slivers left out", () => {
  const name = (k) => "ABC"[k];
  assert.deepEqual(railLabels([-50, 100, 400, 800], 600, name), [
    { text: "A", at: 50 },
    { text: "B", at: 250 },
    { text: "C", at: 500 },
  ]);
  assert.deepEqual(railLabels([-50, 10, 400], 600, name), [{ text: "B", at: 205 }]);
  assert.deepEqual(railLabels([700, 900], 600, name), []);
});
