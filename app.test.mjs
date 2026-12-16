// Browser tests. Most run against the local fake feed (twin.mjs) so failures can be produced
// on demand; one smoke test reads the live TTC feed. Run: npm run test:e2e
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startTwin, STOP } from "./twin.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

let twin, browser, page;
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } : undefined;

before(async () => {
  twin = await startTwin();
  browser = await chromium.launch({ proxy });
});
after(async () => {
  await browser?.close();
  await twin?.close();
});
beforeEach(async () => {
  twin.set({ mode: "ok", relayAgeS: 0, tiles: "off", google: { sessions: [], tiles: 0, viewports: 0 }, osm: "ok", osmHits: { tilejson: 0, tiles: 0 } });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  page = await ctx.newPage();
});
afterEach(async () => {
  await page?.context().close();
});

const open = (path = "index.html", extra = "") =>
  page.goto(`${twin.base}/${path}?feed=${encodeURIComponent(twin.feed)}&tiles=${encodeURIComponent(twin.base)}&osm=${encodeURIComponent(`${twin.base}/osm`)}&theme=day${extra}`);
const sheetText = () => page.locator(".sheet-body").innerText();
const bannerText = async () => ((await page.locator(".banner").isHidden()) ? "" : page.locator(".banner").innerText());

test("arrivals: which car is coming and when it was seen; estimates and no-service are labelled", async () => {
  await open("index.html", `&stop=${STOP.id}`);
  await page.locator(".row.live").first().waitFor({ timeout: 10_000 });
  const text = await sheetText();
  assert.match(text, /King St West at Spadina Ave/);
  assert.match(text, /504 King → Broadview Station/);
  assert.match(text, /Car 4491 · seen \d+ s ago/);
  assert.match(text, /Estimate · waiting at the end of the line/);
  assert.match(text, /304 King\s+No service right now/);
});

test("tapping a square shows that vehicle in the sheet, and Back returns to the stop", async () => {
  await open("index.html", `&stop=${STOP.id}`);
  await page.locator(".row.live").first().waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1200); // let the first tween settle
  const pt = await page.evaluate(([lat, lon]) => {
    const p = globalThis.__ttc.map.latLngToContainerPoint([lat, lon]);
    return { x: p.x, y: p.y };
  }, [STOP.lat, STOP.lon]);
  await page.mouse.click(pt.x + 6, pt.y + 4); // near, not dead centre: the 24 px target
  await page.locator(".vehicle-detail").waitFor();
  // (No "→ destination" here: the fake feed's direction code isn't in the real route data.)
  assert.match(await sheetText(), /^504 King\s+Car 4491 · seen \d+ s ago · 12 km\/h/);
  await page.getByRole("button", { name: "Back to stop" }).click();
  await page.locator(".row").first().waitFor();
});

test("search: a route number finds the route and draws it", async () => {
  await open();
  await page.locator("#q").fill("504");
  await page.locator(".results button").first().click();
  await page.locator(".stop-name", { hasText: "504 King" }).waitFor();
  assert.match(await page.url(), /route=504/);
  await page.locator(".live-count", { hasText: "on the road" }).waitFor();
});

test("stall: the banner appears once the newest position is over 90 s old, and clears on recovery", async () => {
  await page.clock.install();
  await open("index.html", `&stop=${STOP.id}`);
  await page.locator(".row.live").first().waitFor({ timeout: 10_000 });
  assert.equal(await bannerText(), "");
  twin.set({ mode: "fail" });
  await page.clock.runFor(100_000);
  await page.waitForTimeout(300);
  assert.match(await bannerText(), /^Live updates are 1 minute late\. You're seeing where vehicles were last seen\.$/);
  // Vehicles stay on the map, drawn as last seen.
  assert.ok((await page.evaluate(() => globalThis.__ttc.store.vehicles.size)) >= 3);
  twin.set({ mode: "ok" });
  twin.advance();
  await page.clock.runFor(61_000);
  await page.waitForTimeout(500);
  await page.clock.runFor(2_000);
  assert.equal(await bannerText(), "");
});

test("cold start with the feed down: 'Can't reach' after 3 failures, never 'minutes late'", async () => {
  twin.set({ mode: "fail" });
  await page.clock.install();
  await open();
  await page.clock.runFor(35_000);
  await page.waitForTimeout(300);
  await page.clock.runFor(1_000);
  assert.equal(await bannerText(), "Can't reach live TTC data right now. Trying again…");
});

test("cold start on a 20-minute-old relay copy: late banner at once, no fresh-looking rows", async () => {
  twin.set({ relayAgeS: 1200 });
  await open("index.html", `&stop=${STOP.id}`);
  await page.locator(".row").first().waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1200);
  assert.match(await bannerText(), /^Live updates are 20 minutes late/);
  const text = await sheetText();
  assert.match(text, /Car 4491 · not seen for 20 min/);
  assert.doesNotMatch(text, /seen \d+ s ago/);
});

test("wall: counts what is on the road, with the clock and attribution", async () => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open("wall.html");
  await page.locator(".count", { hasText: "3 on the road" }).waitFor({ timeout: 10_000 });
  const ribbon = await page.locator(".ribbon").innerText();
  assert.match(ribbon, /\d\d:\d\d/);
  assert.match(ribbon, /Most checked in within \d+ s/);
  assert.match(ribbon, /Data from the TTC\. Not an official TTC app\./);
});

test("street map: with a key, Google tiles in the atlas style, credited with Google's logo and data line", async () => {
  twin.set({ tiles: "ok" });
  await open("index.html", `&stop=${STOP.id}`);
  await page.locator(".map-credit .gm-data", { hasText: "Map data ©2026 Google" }).waitFor({ timeout: 10_000 });
  await page.getByRole("img", { name: "Google Maps", exact: true }).waitFor();
  const g = twin.state.google;
  assert.equal(g.sessions.length, 1);
  assert.equal(g.sessions[0].language, "en-CA");
  assert.ok(g.sessions[0].styles.some((r) => r.featureType === "road.arterial"));
  await page.locator(".street-tiles img").first().waitFor();
  assert.match(await page.locator(".street-tiles img").first().getAttribute("src"), /\/v1\/2dtiles\/\d+\/\d+\/\d+\?session=test-session-1&key=/);
  assert.ok(g.tiles > 0 && g.viewports > 0);
  assert.match(await page.locator(".design-credit").innerText(), /based on Google Maps/);
  // Google takes the place of OpenStreetMap: the OSM map is never loaded.
  assert.equal(twin.state.osmHits.tilejson, 0);
  assert.equal(await page.locator(".street-map").count(), 0);
  // The credit sits above the sheet, clear of it.
  const credit = await page.locator(".map-credit").boundingBox();
  const sheet = await page.locator(".sheet").boundingBox();
  assert.ok(credit.y + credit.height <= sheet.y + 1, `credit bottom ${credit.y + credit.height} vs sheet top ${sheet.y}`);
});

test("street map: with no key, the OpenStreetMap atlas, credited to OpenFreeMap, OpenMapTiles and OpenStreetMap", async () => {
  await open("index.html", `&stop=${STOP.id}`);
  await page.locator(".map-credit.osm").waitFor({ timeout: 15_000 });
  const links = await page.locator(".map-credit.osm a").evaluateAll((as) => as.map((a) => [a.textContent, a.href]));
  assert.deepEqual(links.map(([t]) => t), ["OpenFreeMap", "© OpenMapTiles", "OpenStreetMap"]);
  assert.ok(links.every(([, href]) => href.startsWith("https://")));
  assert.match(await page.locator(".map-credit.osm").innerText(), /OpenFreeMap © OpenMapTiles Data from OpenStreetMap/);
  assert.match(await page.locator(".design-credit").innerText(), /Street map from OpenStreetMap/);
  await page.locator("canvas.street-map").waitFor();
  assert.ok(twin.state.osmHits.tilejson >= 1 && twin.state.osmHits.tiles > 0, JSON.stringify(twin.state.osmHits));
  // The street map stands in for the route lines; no Google request is made.
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains("has-street-map")));
  assert.equal(twin.state.google.sessions.length, 0);
  assert.equal(await page.locator(".load-error").count(), 0);
  const credit = await page.locator(".map-credit.osm").boundingBox();
  const sheet = await page.locator(".sheet").boundingBox();
  assert.ok(credit.y + credit.height <= sheet.y + 1, `credit bottom ${credit.y + credit.height} vs sheet top ${sheet.y}`);
});

test("street map: a key Google refuses, or Google tiles that all fail, fall back to OpenStreetMap", async () => {
  for (const tiles of ["refuse", "broken"]) {
    twin.set({ tiles, google: { sessions: [], tiles: 0, viewports: 0 } });
    await open("index.html", `&stop=${STOP.id}`);
    await page.locator(".design-credit", { hasText: "OpenStreetMap" }).waitFor({ timeout: 15_000 });
    await page.locator(".map-credit.osm").waitFor();
    assert.equal(await page.locator(".gm-logo").count(), 0, tiles);
    assert.equal(await page.locator(".street-tiles").count(), 0, tiles);
    assert.equal(await page.locator(".load-error").count(), 0, tiles);
  }
  // A broken tile set gets one fresh session before it is given up.
  assert.equal(twin.state.google.sessions.length, 2);
});

test("street map: with OpenStreetMap unreachable or its script missing, the route-line map, with no error box", async () => {
  for (const osm of ["off", "noscript"]) {
    twin.set({ osm });
    const gaveUp = page.waitForEvent("console", { predicate: (msg) => /^Street map off/.test(msg.text()), timeout: 15_000 });
    await open("index.html", `&stop=${STOP.id}`);
    await gaveUp;
    await page.locator(".row.live").first().waitFor({ timeout: 10_000 });
    assert.match(await page.locator(".design-credit").innerText(), /TTC's own route lines/, osm);
    assert.equal(await page.locator(".map-credit").count(), 0, osm);
    assert.equal(await page.locator(".street-map").count(), 0, osm);
    assert.equal(await page.locator(".load-error").count(), 0, osm);
  }
});

test("atlas: the stop's map square is shown, matching the rails, and search reads like an atlas index", async () => {
  await open("index.html", `&stop=${STOP.id}`);
  await page.locator(".stop-head .ref", { hasText: "L10" }).waitFor({ timeout: 10_000 });
  assert.match(await page.locator(".rail-top").innerText(), /\b10\b/);
  assert.match(await page.locator(".rail-left").innerText(), /\bL\b/);
  await page.locator("#q").fill("King St West at Spadina");
  const first = page.locator(".results button[data-kind=stop]").first();
  await first.waitFor();
  assert.match(await first.innerText(), /King St West at Spadina Ave\s+L10/);
});

test("live smoke: the real TTC feed draws vehicles within 5 s", { skip: process.env.SKIP_LIVE === "1" }, async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${twin.base}/wall.html`);
  await page.locator(".count", { hasText: "on the road" }).waitFor({ timeout: 5_000 });
  const n = Number((await page.locator(".count").innerText()).replace(/\D/g, ""));
  assert.ok(n > 50, `only ${n} vehicles`);
});
