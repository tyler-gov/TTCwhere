// The map: a street atlas underneath (Google Maps tiles in our style, or TTC's own route lines
// when there is no Google key), the atlas grid, and a canvas of vehicle squares on top.
// Leaflet is loaded as a classic script (vendor/leaflet/leaflet.js) before this module.
import { fill, isStale } from "./age.js";
import { nearestWithin } from "./geo.js";
import { TWEEN_MS } from "./store.js";
import { attachTiles } from "./basemap.js";
import { OSM_CREDIT_HTML } from "./osm-style.js";
import { GRID, rowLines, colLines, rowName, colName, railLabels } from "./atlas.js";

const L = globalThis.L;

/** Square size in CSS pixels for a view and zoom. The wall never goes below 10 px (read from ~3 m). */
export function squareSize(view, zoom) {
  const [small, mid, large] = view === "wall" ? [10, 12, 14] : [8, 10, 12];
  return zoom < 13 ? small : zoom < 15 ? mid : large;
}

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Relative luminance of "#rrggbb". */
function luminance(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
/** A route colour that can't be seen on the ground falls back to ink. */
export function legibleRouteColour(hex, groundHex, inkHex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return inkHex;
  const [a, b] = [luminance(hex), luminance(groundHex)];
  const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return contrast < 1.6 ? inkHex : hex;
}

export function createMap(el, network, { view, store, center, zoom, onVehicleTap, onMapTap, tiles = null, onStreetMapLost }) {
  const map = L.map(el, {
    center: [center.lat, center.lon],
    zoom,
    minZoom: 10,
    maxZoom: 18,
    zoomControl: false,
    attributionControl: false,
    preferCanvas: true,
    zoomSnap: view === "wall" ? 0.25 : 1,
    keyboard: view !== "wall",
    dragging: view !== "wall",
    scrollWheelZoom: view !== "wall",
    doubleClickZoom: view !== "wall",
    touchZoom: view !== "wall",
    boxZoom: false,
  });
  map.createPane("grid").style.zIndex = 340;
  map.createPane("routes").style.zIndex = 350;
  map.createPane("selected").style.zIndex = 380;
  map.createPane("marks").style.zIndex = 600;
  const routeRenderer = L.canvas({ pane: "routes", padding: 0.3 });
  const selectedRenderer = L.canvas({ pane: "selected", padding: 0.3 });
  const markRenderer = L.canvas({ pane: "marks" });

  let routeLayer = null;
  let selected = null;
  let selectedTag = null;
  let stopMark = null;
  let youMark = null;
  let street = null; // the street map under everything: Google tiles or OpenStreetMap, when one works

  function setStreet(handle) {
    street = handle;
    document.documentElement.classList.toggle("has-street-map", Boolean(handle));
    drawRoutes();
    if (selectedTag) selectRoute(selectedTag, { fit: false });
  }
  function loseStreet() {
    if (!street) return;
    setStreet(null);
    onStreetMapLost?.();
  }

  if (tiles) {
    const google = attachTiles(map, tiles.source, { theme: tiles.theme, session: tiles.session, onFail: loseStreet });
    setStreet({ kind: "google", ...google });
  }

  /**
   * The OpenStreetMap street map, loaded from street-map.js once the page is showing. The route
   * lines stay until the streets have drawn. Resolves true if it's on, false if not.
   */
  async function showOpenStreetMap({ scriptUrl, workerUrl, base }) {
    if (street) return true;
    let mod;
    try {
      mod = await import(scriptUrl);
    } catch (err) {
      console.warn(`Street map off: couldn't load ${scriptUrl.split("/").pop()}`, err);
      return false;
    }
    return new Promise((resolve) => {
      const credit = document.createElement("div");
      credit.className = "map-credit osm";
      credit.innerHTML = `<span class="osm-data">${OSM_CREDIT_HTML}</span>`;
      const handle = mod.addStreetMap(map, {
        theme: document.documentElement.dataset.theme,
        base,
        workerUrl,
        onReady: () => {
          map.getContainer().appendChild(credit);
          setStreet({ kind: "osm", setTheme: handle.setTheme, remove: () => (handle.remove(), credit.remove()) });
          resolve(true);
        },
        onFail: () => resolve(false),
      });
    });
  }

  /** TTC's route lines as the map, when there are no street tiles. */
  function drawRoutes() {
    routeLayer?.remove();
    routeLayer = null;
    if (street) return;
    const colour = css("--hairline");
    routeLayer = L.layerGroup(
      network.routes.map((r) =>
        L.polyline(r.paths.map(pairs), {
          renderer: routeRenderer,
          color: colour,
          weight: view === "wall" ? 1.25 : 1,
          interactive: false,
          smoothFactor: 1.2,
          lineCap: "round",
          lineJoin: "round",
        }),
      ),
    ).addTo(map);
  }

  function selectRoute(tag, { fit = true } = {}) {
    selected?.remove();
    selected = null;
    selectedTag = tag;
    const r = tag && network.routeByTag.get(tag);
    if (!r) return;
    const lines = r.paths.map(pairs);
    const line = (color, weight) =>
      L.polyline(lines, { renderer: selectedRenderer, color, weight, interactive: false, lineCap: "round", lineJoin: "round" });
    const colour = legibleRouteColour(r.color, css("--ground"), css("--ink"));
    // On the street map the route gets a paper casing, like a route printed over an atlas page.
    selected = (street ? L.layerGroup([line(css("--ground"), 8), line(colour, 4)]) : line(colour, 3)).addTo(map);
    if (fit) map.fitBounds(network.bounds(tag), { padding: [24, 24], paddingBottomRight: [0, sheetHeight()] });
  }

  function sheetHeight() {
    return document.querySelector(".sheet")?.offsetHeight ?? 0;
  }

  function showStop(stop) {
    stopMark?.remove();
    stopMark = null;
    if (!stop) return;
    stopMark = L.circleMarker([stop.lat, stop.lon], {
      renderer: markRenderer,
      radius: 9,
      weight: 2.5,
      color: css("--ink"),
      fillColor: css("--ground"),
      fillOpacity: 1,
      interactive: false,
    }).addTo(map);
    youMark?.bringToFront(); // you are often standing at the stop: keep your dot visible on top
  }

  function showYou(pos) {
    youMark?.remove();
    youMark = null;
    if (!pos) return;
    // The familiar "you are here": a solid dot inside a ring, so it can't be taken for a stop
    // (hollow circle) or a vehicle (square).
    const at = [pos.lat, pos.lon];
    youMark = L.featureGroup([
      L.circleMarker(at, { renderer: markRenderer, radius: 11, weight: 2, color: css("--ink"), opacity: 0.55, fill: false, interactive: false }),
      L.circleMarker(at, { renderer: markRenderer, radius: 5.5, weight: 2, color: css("--ground"), fillColor: css("--ink"), fillOpacity: 1, interactive: false }),
    ]).addTo(map);
    youMark.getLatLng = () => L.latLng(at);
    youMark.bringToFront();
  }

  const vehicles = new VehicleLayer({ store, view });
  vehicles.addTo(map);

  map.on("click", (e) => {
    const hit = vehicles.hitTest(e.containerPoint.x, e.containerPoint.y);
    if (hit) onVehicleTap?.(hit.id);
    else onMapTap?.(e);
  });

  const grid = new AtlasGrid(map, { renderer: L.canvas({ pane: "grid", padding: 0.3 }), view });

  function refreshTheme(theme = document.documentElement.dataset.theme) {
    street?.setTheme(theme);
    grid.draw();
    drawRoutes();
    if (selectedTag) selectRoute(selectedTag, { fit: false });
    showStop(stopMark ? { lat: stopMark.getLatLng().lat, lon: stopMark.getLatLng().lng } : null);
    showYou(youMark ? { lat: youMark.getLatLng().lat, lon: youMark.getLatLng().lng } : null);
    vehicles.readColours();
    vehicles.draw();
  }

  drawRoutes();
  return { map, vehicles, selectRoute, showStop, showYou, refreshTheme, drawRoutes, sheetHeight, hasStreetMap: () => Boolean(street), streetMapKind: () => street?.kind ?? null, showOpenStreetMap };
}

/**
 * The atlas grid: thin lines every 2 km, with the row letters and column numbers in rails along
 * the top and left of the map (always showing the squares in view, wherever the lines fall).
 */
class AtlasGrid {
  constructor(map, { renderer, view }) {
    this.map = map;
    this.renderer = renderer;
    this.view = view;
    this.rails = document.createElement("div");
    this.rails.className = "rails";
    this.rails.setAttribute("aria-hidden", "true");
    this.rails.innerHTML = `<div class="rail rail-top"></div><div class="rail rail-left"></div><div class="rail-corner"></div>`;
    map.getContainer().appendChild(this.rails);
    this.top = this.rails.querySelector(".rail-top");
    this.left = this.rails.querySelector(".rail-left");
    this.layer = null;
    this.onMove = () => this.label();
    map.on("move zoom resize", this.onMove);
    this.draw();
  }
  draw() {
    this.layer?.remove();
    const colour = css("--grid");
    const weight = this.view === "wall" ? 1 : 0.75;
    const south = GRID.north - GRID.rows * GRID.dLat;
    const east = GRID.west + GRID.cols * GRID.dLon;
    const lines = [
      ...rowLines().map((lat) => [[lat, GRID.west], [lat, east]]),
      ...colLines().map((lon) => [[GRID.north, lon], [south, lon]]),
    ];
    this.layer = L.polyline(lines, { renderer: this.renderer, color: colour, weight, interactive: false }).addTo(this.map);
    this.label();
  }
  label() {
    const map = this.map;
    const size = map.getSize();
    const xs = colLines().map((lon) => map.latLngToContainerPoint([GRID.north, lon]).x);
    const ys = rowLines().map((lat) => map.latLngToContainerPoint([lat, GRID.west]).y);
    const min = this.view === "wall" ? 18 : 22;
    const html = (labels, axis) =>
      labels.map((l) => `<span style="${axis}:${l.at.toFixed(1)}px">${l.text}</span>`).join("");
    const top = html(railLabels(xs, size.x, colName, min), "left");
    const left = html(railLabels(ys, size.y, rowName, min), "top");
    if (this.top.innerHTML !== top) this.top.innerHTML = top;
    if (this.left.innerHTML !== left) this.left.innerHTML = left;
  }
}

function pairs(flat) {
  const out = new Array(flat.length / 2);
  for (let i = 0, j = 0; i < flat.length; i += 2, j++) out[j] = [flat[i], flat[i + 1]];
  return out;
}

/**
 * Draws every vehicle as a square in one pass on its own canvas, stalest first so the freshest
 * sit on top. Runs a frame loop only while something is moving, plus once a second for ageing.
 */
const VehicleLayer = L
  ? L.Layer.extend({
      initialize({ store, view }) {
        this.store = store;
        this.view = view;
        this.points = [];
        this.selectedId = null;
        this.frame = null;
        this.reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
        this.projected = new WeakMap(); // vehicle → its start and end, projected at zoom 0
      },
      onAdd(map) {
        this.map = map;
        this.canvas = L.DomUtil.create("canvas", "vehicles");
        map.getContainer().appendChild(this.canvas);
        this.readColours();
        this.resize();
        this.onMove = () => this.draw();
        this.onZoomStart = () => this.canvas.classList.add("zooming");
        this.onZoomEnd = () => {
          this.canvas.classList.remove("zooming");
          this.draw();
        };
        this.onResize = () => {
          this.resize();
          this.draw();
        };
        map.on("move", this.onMove);
        map.on("zoomstart", this.onZoomStart);
        map.on("zoomend", this.onZoomEnd);
        map.on("resize", this.onResize);
        this.unsubscribe = this.store.subscribe(() => this.kick());
        this.second = setInterval(() => this.draw(), 1000);
        this.draw();
      },
      onRemove(map) {
        map.off("move", this.onMove);
        map.off("zoomstart", this.onZoomStart);
        map.off("zoomend", this.onZoomEnd);
        map.off("resize", this.onResize);
        this.unsubscribe?.();
        clearInterval(this.second);
        cancelAnimationFrame(this.frame);
        this.canvas.remove();
      },
      readColours() {
        this.colours = { ink: css("--ink"), red: css("--red"), ground: css("--ground") };
      },
      resize() {
        const { x, y } = this.map.getSize();
        const dpr = Math.min(3, window.devicePixelRatio || 1);
        this.dpr = dpr;
        this.canvas.width = Math.round(x * dpr);
        this.canvas.height = Math.round(y * dpr);
        this.canvas.style.width = `${x}px`;
        this.canvas.style.height = `${y}px`;
      },
      select(id) {
        this.selectedId = id;
        this.draw();
      },
      /** Start the frame loop if a tween is running; it stops by itself when movement ends. */
      kick() {
        if (this.frame) return;
        const loop = () => {
          this.frame = null;
          this.draw();
          if (!this.reduceMotion && this.store.isTweening()) this.frame = requestAnimationFrame(loop);
        };
        this.frame = requestAnimationFrame(loop);
      },
      draw() {
        if (!this.map) return;
        const now = Date.now();
        const ctx = this.canvas.getContext("2d");
        const { dpr } = this;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const size = this.map.getSize();
        ctx.clearRect(0, 0, size.x, size.y);
        const s = squareSize(this.view, this.map.getZoom());
        const list = [];
        // Project each vehicle's start and end once per move (at zoom 0), then slide in pixels:
        // re-projecting 1,600 positions every frame was most of the wall's frame time.
        const map = this.map;
        const k = map.options.crs.scale(map.getZoom()) / map.options.crs.scale(0);
        const origin = map.getPixelOrigin().add(map.containerPointToLayerPoint([0, 0]));
        for (const v of this.store.vehicles.values()) {
          let pr = this.projected.get(v);
          if (!pr || pr.lat !== v.lat || pr.lon !== v.lon || pr.at !== v.movedAt) {
            const to = map.project([v.lat, v.lon], 0);
            const from = v.fromLat === v.lat && v.fromLon === v.lon ? to : map.project([v.fromLat, v.fromLon], 0);
            pr = { lat: v.lat, lon: v.lon, at: v.movedAt, x0: from.x, y0: from.y, x1: to.x, y1: to.y };
            this.projected.set(v, pr);
          }
          const e = this.store.progressOf(v, now, !this.reduceMotion);
          const x = (pr.x0 + (pr.x1 - pr.x0) * e) * k - origin.x;
          const y = (pr.y0 + (pr.y1 - pr.y0) * e) * k - origin.y;
          if (x < -s || y < -s || x > size.x + s || y > size.y + s) continue;
          list.push({ v, x, y, age: this.store.ageOf(v, now) });
        }
        list.sort((a, b) => b.age - a.age);
        this.points = list.map(({ v, x, y }) => ({ id: v.id, x, y }));
        const { ink, red, ground } = this.colours;
        let selected = null;
        for (const item of list) {
          drawSquare(ctx, item.x, item.y, s, item.age, item.v.mode === "streetcar" ? red : ink, ground, item.v.heading);
          if (item.v.id === this.selectedId) selected = item;
        }
        // Close in on the phone, name each vehicle's route beside it, so a rider can tell their
        // 504 from the 510 next to it without tapping.
        if (this.view !== "wall" && this.map.getZoom() >= 15 && list.length <= 150) {
          ctx.font = `700 11px "Overpass Mono", ui-monospace, monospace`;
          ctx.textBaseline = "middle";
          ctx.lineJoin = "round";
          ctx.lineWidth = 3;
          ctx.strokeStyle = ground;
          for (const item of list) {
            if (!item.v.route) continue;
            const tx = Math.round(item.x + s / 2 + 5);
            const ty = Math.round(item.y);
            ctx.strokeText(item.v.route, tx, ty);
            ctx.fillStyle = item.v.mode === "streetcar" ? red : ink;
            ctx.fillText(item.v.route, tx, ty);
          }
        }
        if (selected) {
          ctx.strokeStyle = ink;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([]);
          const r = s / 2 + 5;
          ctx.strokeRect(Math.round(selected.x - r) + 0.5, Math.round(selected.y - r) + 0.5, r * 2, r * 2);
        }
      },
      hitTest(x, y) {
        return nearestWithin(this.points, x, y, 24);
      },
    })
  : null; // no Leaflet (unit tests import only the pure helpers)

/**
 * One vehicle: a square that is full when just reported and empties from the top as its
 * position ages. From 90 s it is a dashed outline. An arrow points the way it's going.
 */
export function drawSquare(ctx, x, y, s, ageMs, colour, ground, heading) {
  // Arrow halo under the square, square, then the arrow itself on top, so neither cuts the other.
  const arrow = heading >= 0 ? arrowPath(x, y, s, heading) : null;
  if (arrow) {
    ctx.lineJoin = "miter";
    ctx.lineWidth = 3;
    ctx.strokeStyle = ground;
    ctx.stroke(arrow);
  }
  drawBody(ctx, x, y, s, isStale(ageMs) ? -1 : fill(ageMs), colour, ground);
  if (arrow) {
    ctx.fillStyle = colour;
    ctx.fill(arrow);
  }
}

/** The square itself. f is how full it is (0–1), or -1 for the dashed "not seen lately" outline. */
function drawBody(ctx, x, y, s, f, colour, ground) {
  const h = s / 2;
  const x0 = Math.round(x - h) + 0.5;
  const y0 = Math.round(y - h) + 0.5;
  // Knock the route lines out behind the square so it reads cleanly.
  ctx.fillStyle = ground;
  ctx.fillRect(x0 - 2, y0 - 2, s + 4, s + 4);
  ctx.strokeStyle = colour;
  ctx.fillStyle = colour;
  ctx.lineWidth = s >= 10 ? 1.5 : 1.25;
  if (f < 0) {
    ctx.setLineDash([2, 2]);
    ctx.strokeRect(x0, y0, s, s);
    ctx.setLineDash([]);
  } else {
    const fh = s * f;
    if (fh > 0) ctx.fillRect(x0, y0 + s - fh, s, fh);
    ctx.strokeRect(x0, y0, s, s);
  }
}

/** A triangle that starts at the square's edge and points along the heading (degrees, 0 = north). */
function arrowPath(x, y, s, heading) {
  const h = s / 2;
  const a = (heading * Math.PI) / 180;
  const dx = Math.sin(a), dy = -Math.cos(a);
  const k = h / Math.max(Math.abs(dx), Math.abs(dy));
  const ex = x + dx * k, ey = y + dy * k; // where the heading leaves the square
  const tip = Math.max(4, s * 0.6);
  const w = Math.max(3, s * 0.38);
  const p = new Path2D();
  p.moveTo(ex + dx * tip, ey + dy * tip);
  p.lineTo(ex - dy * w, ey + dx * w);
  p.lineTo(ex + dy * w, ey - dx * w);
  p.closePath();
  return p;
}

export { TWEEN_MS };
