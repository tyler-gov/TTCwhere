// The phone view: where you are, the stops around you, and what's coming — with how
// recently each vehicle checked in.
import { HOME, STOPS_URL, ROUTES_URL, NEARBY_RADIUS_M, FEED_BASE, feedBase } from "./config.js";
import { Store } from "./store.js";
import { VehiclePoller, fetchPredictions } from "./feed.js";
import { Network } from "./network.js";
import { createMap } from "./map.js";
import { Arrivals, joinRows } from "./predictions.js";
import { copy, vehicleLine, routeName, destination } from "./copy.js";
import { fill, isStale } from "./age.js";
import { followSun, chosenTheme } from "./theme.js";
import { loadTileSource, streetMapFiles } from "./basemap.js";
import { gridRef } from "./atlas.js";
import { esc, vehicleIcon, estimateIcon, locateIcon, renderKey, renderBanner } from "./ui.js";

const $ = (sel) => document.querySelector(sel);
const els = {
  map: $("#map"),
  banner: $(".banner"),
  sheet: $(".sheet"),
  body: $(".sheet-body"),
  grip: $(".grip"),
  q: $("#q"),
  form: $(".search"),
  results: $(".results"),
  locate: $(".locate"),
};

/** @type {{mode:string, stop?:any, nearby:any[], route?:string, vehicleId?:string, back?:string, you?:any}} */
const state = { mode: "locating", nearby: [] };
const store = new Store();
let network;
let m;

const arrivals = new Arrivals({ fetchStop: (id) => fetchPredictions(id), onChange: () => renderLive() });

async function main() {
  renderKey($(".key"));
  els.locate.innerHTML = locateIcon();
  $(".attribution").textContent = copy.attribution;
  renderHeader();
  followSun({ fadeEl: els.map, onChange: () => m?.refreshTheme() });

  const [net, tiles] = await Promise.all([Network.load(STOPS_URL), streetTiles("stop")]);
  network = net;
  if (network.isOld()) $(".attribution").textContent = `${copy.attribution} ${copy.oldMap(network.generatedAt)}`;
  const params = new URLSearchParams(location.search);
  m = createMap(els.map, network, {
    view: "stop",
    store,
    center: HOME,
    zoom: HOME.zoom,
    onVehicleTap: openVehicle,
    onMapTap: () => hideResults(),
    tiles,
    onStreetMapLost: () => openStreets(),
  });
  showDesignCredit();
  watchSheet();
  openStreets();
  network.loadPaths(ROUTES_URL).then(() => m.drawRoutes(), (err) => console.error(err));
  new VehiclePoller(store).start();
  // Browser tests run against a local fake feed (localhost only) and need to find squares on screen.
  if (feedBase() !== FEED_BASE) globalThis.__ttc = { store, map: m.map, vehicles: m.vehicles }; // test seam, local feed only

  store.subscribe(() => renderLive());
  setInterval(() => {
    store.tick();
    renderLive();
  }, 1000);
  document.addEventListener("visibilitychange", () =>
    document.visibilityState === "hidden" ? arrivals.pause() : arrivals.resume(),
  );

  bindSearch();
  els.locate.addEventListener("click", () => locate({ force: true }));
  els.grip.addEventListener("click", () => {
    const collapsed = els.sheet.classList.toggle("collapsed");
    els.grip.setAttribute("aria-expanded", String(!collapsed));
  });

  const deepStop = params.get("stop") && network.stopById.get(params.get("stop"));
  const deepRoute = params.get("route") && network.routeByTag.get(params.get("route"));
  if (deepStop) openStop(deepStop, { pan: true });
  else if (deepRoute) openRoute(deepRoute.tag);
  else locate();
}

/** Google street tiles for this view and theme, or null (no key, or Google said no). */
async function streetTiles(view) {
  const source = await loadTileSource({ view });
  if (!source) return null;
  const theme = chosenTheme();
  try {
    return { source, theme, session: await source.session(theme) };
  } catch (err) {
    console.warn(err.message);
    return null;
  }
}

/** The OpenStreetMap street map, unless Google's is already on. Loads after the page is showing. */
async function openStreets() {
  if (!m.hasStreetMap()) await m.showOpenStreetMap(streetMapFiles());
  showDesignCredit();
}
const showDesignCredit = () => ($(".design-credit").textContent = copy.designCredit[m?.streetMapKind() ?? "lines"]);

/** Keeps the map credit above the sheet when the sheet runs the full width of the screen. */
function watchSheet() {
  const set = () => {
    const r = els.sheet.getBoundingClientRect();
    const fullWidth = r.left <= 1 && r.right >= innerWidth - 1;
    document.documentElement.style.setProperty("--sheet-cover", `${fullWidth ? Math.round(innerHeight - r.top) : 0}px`);
  };
  new ResizeObserver(set).observe(els.sheet);
  addEventListener("resize", set);
  set();
}

// ---------- Location ----------
function locate({ force = false } = {}) {
  if (!("geolocation" in navigator)) return findMode();
  if (force || state.mode === "locating") setMode({ mode: "locating" });
  // Browsers don't start the timeout below until the person answers the "share your location?"
  // prompt. If they ignore it, offer search after 8 s; a later answer still opens their stop.
  const unanswered = setTimeout(() => state.mode === "locating" && findMode(), 8_000);
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      clearTimeout(unanswered);
      if (state.mode !== "locating" && state.mode !== "find") return; // they've moved on
      const { latitude: lat, longitude: lon, accuracy } = pos.coords;
      if (accuracy > NEARBY_RADIUS_M) return findMode();
      state.you = { lat, lon };
      m.showYou(state.you);
      const nearby = network.nearest(lat, lon, { max: 3, radiusM: NEARBY_RADIUS_M });
      if (!nearby.length) {
        m.map.setView([lat, lon], 16);
        return setMode({ mode: "nostops" });
      }
      state.nearby = nearby;
      openStop(nearby[0], { pan: true });
    },
    () => {
      clearTimeout(unanswered);
      if (state.mode === "locating") findMode();
    },
    { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
  );
}

function findMode() {
  m?.map.setView([HOME.lat, HOME.lon], HOME.zoom);
  setMode({ mode: "find" });
}

// ---------- Modes ----------
function setMode(patch) {
  Object.assign(state, patch);
  if (state.mode !== "vehicle") m?.vehicles.select(null);
  renderHeader();
  renderLive();
}

function openStop(stop, { pan = false } = {}) {
  if (!state.nearby.some((s) => s.id === stop.id)) state.nearby = [];
  m.selectRoute(null);
  m.showStop(stop);
  if (pan) panTo(stop.lat, stop.lon, Math.max(m.map.getZoom(), 16));
  setUrl({ stop: stop.id });
  setMode({ mode: "stop", stop, route: undefined, vehicleId: undefined });
  arrivals.open(stop.id); // clears the previous stop's rows
}

function openRoute(tag) {
  arrivals.close();
  m.showStop(null);
  m.selectRoute(tag);
  setUrl({ route: tag });
  setMode({ mode: "route", route: tag, stop: undefined });
}

function openVehicle(id) {
  const back = state.mode === "vehicle" ? state.back : state.mode;
  m.vehicles.select(id);
  setMode({ mode: "vehicle", vehicleId: id, back });
}

function closeVehicle() {
  if (state.back === "stop" && state.stop) return setMode({ mode: "stop" });
  if (state.back === "route" && state.route) return setMode({ mode: "route" });
  setMode({ mode: state.back || "find" });
}

function panTo(lat, lon, zoom) {
  // Keep the point above the sheet.
  const h = m.sheetHeight();
  const target = m.map.project([lat, lon], zoom).add([0, h / 2]);
  m.map.setView(m.map.unproject(target, zoom), zoom);
}

function setUrl(params) {
  const u = new URL(location.href);
  u.searchParams.delete("stop");
  u.searchParams.delete("route");
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  history.replaceState(null, "", u);
}

// ---------- Search ----------
function bindSearch() {
  els.q.addEventListener("input", () => showResults(els.q.value));
  els.q.addEventListener("focus", () => els.q.value && showResults(els.q.value));
  els.form.addEventListener("submit", (e) => {
    e.preventDefault();
    els.results.querySelector("button")?.click();
  });
  els.q.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideResults();
    if (e.key === "ArrowDown") els.results.querySelector("button")?.focus();
  });
  els.results.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-kind]");
    if (!b) return;
    hideResults();
    els.q.value = "";
    els.q.blur();
    if (b.dataset.kind === "stop") openStop(network.stopById.get(b.dataset.id), { pan: true });
    else openRoute(b.dataset.id);
  });
}

function showResults(q) {
  const found = network?.search(q) ?? [];
  if (!q.trim()) return hideResults();
  els.results.innerHTML = found.length
    ? found
        .map((r) =>
          r.type === "stop"
            ? `<li><button type="button" data-kind="stop" data-id="${esc(r.stop.id)}"><span class="kind">${copy.stopLabel}</span><span class="name">${esc(r.stop.title)}</span><span class="ref">${esc(gridRef(r.stop.lat, r.stop.lon))}</span><span class="meta">${esc(r.stop.routes.join(", "))}</span></button></li>`
            : `<li><button type="button" data-kind="route" data-id="${esc(r.route.tag)}"><span class="kind">${copy.routeLabel}</span><span>${esc(r.route.name)}</span></button></li>`,
        )
        .join("")
    : `<li class="empty">${esc(copy.noResults)}</li>`;
  els.results.hidden = false;
}

function hideResults() {
  els.results.hidden = true;
}

// ---------- Rendering ----------
/** The parts that change only when the mode changes (keeps keyboard focus stable). */
function renderHeader() {
  const b = els.body;
  const s = state;
  if (s.mode === "locating") {
    b.innerHTML = `<h1 class="stop-name">${esc(copy.findStop)}</h1><p class="stop-meta">Looking for stops near you…</p><div class="live"></div>`;
  } else if (s.mode === "find") {
    b.innerHTML = `<h1 class="stop-name">${esc(copy.findStop)}</h1><p class="stop-meta">Search by stop name, stop number or route.</p><div class="live"></div>`;
  } else if (s.mode === "nostops") {
    b.innerHTML = `<h1 class="stop-name">${esc(copy.noStopsNear)}</h1><div class="live"></div>`;
  } else if (s.mode === "stop") {
    const dist = s.nearby.find((n) => n.id === s.stop.id)?.distance;
    const routes = s.stop.routes.map((t) => network.routeByTag.get(t)?.name ?? t).join(", ");
    const meta = [routes, dist != null ? copy.awayM(dist) : ""].filter(Boolean).join(" · ");
    const others =
      s.nearby.length > 1
        ? `<ul class="nearby" aria-label="Other stops near you">${s.nearby
            .map(
              (n) =>
                `<li><button type="button" data-stop="${esc(n.id)}" aria-current="${n.id === s.stop.id}">${esc(n.title)} · ${esc(copy.awayM(n.distance))}</button></li>`,
            )
            .join("")}</ul>`
        : "";
    const ref = gridRef(s.stop.lat, s.stop.lon);
    const refHtml = ref ? `<span class="ref" title="${esc(copy.gridRefTitle(ref))}"><span class="visually-hidden">${esc(copy.gridRefLabel)} </span>${esc(ref)}</span>` : "";
    b.innerHTML = `<div class="stop-head"><h1 class="stop-name">${esc(s.stop.title)}</h1>${refHtml}</div><p class="stop-meta">${esc(meta)}</p>${others}<div class="live"></div>`;
    b.querySelectorAll("[data-stop]").forEach((btn) =>
      btn.addEventListener("click", () => openStop(network.stopById.get(btn.dataset.stop), { pan: true })),
    );
  } else if (s.mode === "route") {
    const r = network.routeByTag.get(s.route);
    b.innerHTML = `<h1 class="stop-name">${esc(r?.name ?? s.route)}</h1><p class="stop-meta live-count"></p><p class="stop-meta">Tap a square to see that vehicle, or find a stop for arrival times.</p><div class="live"></div>`;
  } else if (s.mode === "vehicle") {
    b.innerHTML = `<div class="vehicle-detail live"></div><button type="button" class="link-button back">${esc(s.back === "stop" ? copy.backToStop : copy.close)}</button>`;
    b.querySelector(".back").addEventListener("click", closeVehicle);
  }
}

/** The parts that change every second. */
function renderLive() {
  if (!network) return;
  const now = Date.now();
  const health = store.health(now);
  renderBanner(els.banner, health);
  const live = els.body.querySelector(".live");
  if (!live) return;
  let html = "";
  if (state.mode === "stop") html = arrivalsHtml(now, health);
  else if (state.mode === "vehicle") html = vehicleHtml(now);
  else if (state.mode === "route") {
    let n = 0;
    for (const v of store.vehicles.values()) if (v.route === state.route) n++;
    const el = els.body.querySelector(".live-count");
    if (el) el.textContent = store.everAccepted ? copy.onTheRoad(n) : copy.connecting;
  }
  if (live.innerHTML !== html) live.innerHTML = html;
}

function arrivalsHtml(now, health) {
  const st = arrivals.state(now);
  if (st === "down") return `<p class="message">${esc(copy.arrivalsDown)}</p>`;
  if (st === "loading") {
    const msg = health.state === "connecting" ? copy.connecting : copy.loadingArrivals;
    return `<p class="message">${esc(msg)}</p>`;
  }
  const rows = joinRows(arrivals.groups, store, arrivals.fetchedAt, now);
  if (!rows.length) return `<p class="message">${esc(copy.noService)}</p>`;
  return `<ol class="rows">${rows.map(rowHtml).join("")}</ol>`;
}

function rowHtml(r) {
  if (r.kind === "none") {
    return `<li class="row none"><span class="min">–</span><span></span><span><span class="what">${esc(r.route)}</span><br><span class="line">${esc(r.line)}</span></span></li>`;
  }
  const time =
    r.minutes < 1 ? `${r.approx ? "~" : ""}${copy.due}` : `${r.approx ? "~" : ""}${r.minutes}<small>${copy.min}</small>`;
  const what = r.toward ? `${esc(r.route)} → ${esc(r.toward)}` : esc(r.route);
  const sq = r.kind === "estimate" ? estimateIcon() : vehicleIcon({ mode: r.mode, fill: r.square.fill, stale: r.square.dashed });
  return `<li class="row ${r.kind}"><span class="min${r.approx ? " approx" : ""}">${time}</span>${sq}<span><span class="what">${what}</span><br><span class="line">${esc(r.line)}</span></span></li>`;
}

function vehicleHtml(now) {
  const v = store.vehicles.get(state.vehicleId);
  if (!v) return `<p class="what">${esc(copy.estimate.missing.replace("Estimate · ", ""))}</p>`;
  const r = network.routeByTag.get(v.route);
  const toward = destination(network.dirTitle(v.route, v.dir));
  const age = store.ageOf(v, now);
  const title = `${r ? r.name : routeName(v.route)}${toward ? ` → ${toward}` : ""}`;
  const speed = Number.isFinite(v.kmh) && !isStale(age) ? ` · ${Math.round(v.kmh)} km/h` : "";
  const sq = vehicleIcon({ mode: v.mode, fill: fill(age), stale: isStale(age) });
  return `<h1 class="what">${esc(title)}</h1><p class="line">${sq}<span>${esc(vehicleLine(v.id, v.mode, age) + speed)}</span></p>`;
}

main().catch((err) => {
  console.error(err);
  els.body.innerHTML = `<h1 class="stop-name">Something went wrong loading the map.</h1><p class="stop-meta">${esc(err.message)}</p>`;
});
