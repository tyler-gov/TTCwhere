// The wall view: the whole city's surface transit, live, read from across a room.
// Nobody touches it. It keeps the screen awake and reloads itself overnight.
import { CITY, STOPS_URL, ROUTES_URL, FEED_BASE, feedBase } from "./config.js";
import { Store } from "./store.js";
import { VehiclePoller } from "./feed.js";
import { Network } from "./network.js";
import { createMap } from "./map.js";
import { copy } from "./copy.js";
import { ageSeconds } from "./age.js";
import { followSun } from "./theme.js";
import { renderKey, renderBanner } from "./ui.js";

const $ = (sel) => document.querySelector(sel);
const els = {
  map: $("#map"),
  banner: $(".banner"),
  clock: $(".clock"),
  count: $(".count"),
  fresh: $(".fresh"),
  updated: $(".updated"),
};
const store = new Store();
const clockFmt = new Intl.DateTimeFormat("en-CA", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "America/Toronto" });
const started = Date.now();

async function main() {
  renderKey($(".key"));
  $(".attribution").textContent = copy.attribution;
  $(".concept").textContent = copy.legendNote;
  let m;
  followSun({ fadeEl: els.map, onChange: () => m?.refreshTheme() });
  tick();

  const network = await Network.load(STOPS_URL);
  if (network.isOld()) $(".attribution").textContent = `${copy.attribution} ${copy.oldMap(network.generatedAt)}`;
  m = createMap(els.map, network, { view: "wall", store, center: CITY, zoom: CITY.zoom });
  fitCity(m.map, network);
  if (feedBase() !== FEED_BASE) globalThis.__ttc = { store, map: m.map, vehicles: m.vehicles }; // test seam, local feed only
  addEventListener("resize", () => fitCity(m.map, network));
  network.loadPaths(ROUTES_URL).then(() => m.drawRoutes(), (err) => console.error(err));
  new VehiclePoller(store).start();
  store.subscribe(tick);
  setInterval(() => {
    store.tick();
    tick();
    nightlyReload();
  }, 1000);
  keepAwake();
}

// "Toronto north": the street grid runs about 17° west of true north. Turning the wall map
// to match lays the city along the screen's long side and squares up with the streets.
// ?north=true shows true north instead.
const TILT_DEG = new URLSearchParams(location.search).get("north") === "true" ? 0 : 17;

function fitCity(map, network) {
  const el = els.map;
  const W = innerWidth, H = el.parentElement.clientHeight - ribbonHeight();
  const t = (TILT_DEG * Math.PI) / 180;
  // The rotated map must cover the whole visible area.
  const w = Math.ceil(W * Math.cos(t) + H * Math.sin(t));
  const h = Math.ceil(W * Math.sin(t) + H * Math.cos(t));
  Object.assign(el.style, {
    width: `${w}px`, height: `${h}px`, left: `${(W - w) / 2}px`, top: `${(H - h) / 2}px`,
    right: "auto", bottom: "auto", transform: `rotate(${TILT_DEG}deg)`,
  });
  map.invalidateSize({ pan: false });
  // Fit the middle 98% of stops (outliers may fall off the edge), measured in the rotated frame.
  const z0 = 12;
  const pts = network.stops.map((s) => {
    const p = map.project([s.lat, s.lon], z0);
    return [p.x * Math.cos(t) - p.y * Math.sin(t), p.x * Math.sin(t) + p.y * Math.cos(t)];
  });
  const q = (arr, f) => arr.sort((a, b) => a - b)[Math.floor(f * (arr.length - 1))];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [q(xs, 0.01), q(xs, 0.99), q(ys, 0.01), q(ys, 0.99)];
  const pad = 0.92; // with rounding to the nearest quarter zoom below, the city never spills past the frame
  const zoom = z0 + Math.log2(Math.min((W * pad) / (x1 - x0), (H * pad) / (y1 - y0)));
  // Centre: rotate the box centre back into map pixels.
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const centre = map.unproject([cx * Math.cos(t) + cy * Math.sin(t), -cx * Math.sin(t) + cy * Math.cos(t)], z0);
  map.setView(centre, Math.round(zoom * 4) / 4, { animate: false });
}

function ribbonHeight() {
  return document.querySelector(".ribbon")?.offsetHeight ?? 0;
}

function tick() {
  const now = Date.now();
  els.clock.textContent = clockFmt.format(now);
  const health = store.health(now);
  renderBanner(els.banner, health);
  if (health.state === "connecting" || health.state === "unreachable") {
    els.count.textContent = copy.connecting;
    els.fresh.textContent = "";
    els.updated.textContent = "";
    return;
  }
  const typical = store.typicalAge(now);
  set(els.count, copy.onTheRoad(store.vehicles.size), /^[\d,]+/);
  set(els.fresh, typical == null ? "" : copy.mostWithin(ageSeconds(typical)), /\d+(?= s)/);
  set(els.updated, copy.updatedAgo(ageSeconds(now - store.lastAcceptedAt)), /\d+(?= s)/);
}

/** Set text, bolding the number so it reads first from across a room. */
function set(el, text, numberPattern) {
  const html = text.replace(numberPattern, (n) => `<b>${n}</b>`);
  if (el.innerHTML !== html) el.innerHTML = html;
}

// Reload once a night (04:00–04:01 Toronto time) to pick up new code and a fresh route map.
function nightlyReload() {
  if (Date.now() - started < 3_600_000) return;
  const hm = clockFmt.format(Date.now());
  if (hm === "04:00") location.reload();
}

async function keepAwake() {
  if (!("wakeLock" in navigator)) return; // venues set the display to never sleep
  const request = async () => {
    try {
      await navigator.wakeLock.request("screen");
    } catch {
      /* not allowed right now; try again when visible */
    }
  };
  await request();
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && request());
}

main().catch((err) => {
  console.error(err);
  els.count.textContent = "Something went wrong loading the map.";
});
