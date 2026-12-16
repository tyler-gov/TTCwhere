// The street map under the vehicles, in the atlas style. Two sources:
//   - OpenStreetMap (OpenFreeMap's free tiles, no key): the default, drawn by street-map.js.
//   - Google Maps tiles (Map Tiles API), only if settings.json beside the page holds a key:
//       { "googleMapsKey": "AIza…" }
// If neither works, the app draws TTC's own route lines instead (map.js), so the map always works.
// The README explains how to get and restrict a Google key.
//
// Google's rules for its tiles, which this file follows: show the Google Maps logo and the
// data credit from the viewport call on the map, never cache tiles beyond what the browser's
// normal cache allows, and start a session once rather than per tile.
import { STYLE_VERSION, atlasStyles } from "./atlas-style.js";
import { GOOGLE_MAPS_LOGO } from "./google-logo.js";
import { OPENFREEMAP } from "./osm-style.js";

export const TILE_API = "https://tile.googleapis.com";
const SETTINGS_TIMEOUT_MS = 4_000;
const SESSION_TIMEOUT_MS = 6_000;
const DAY_MS = 86_400_000;

const isLocal = (loc) => loc && (loc.hostname === "localhost" || loc.hostname === "127.0.0.1");

/** Local testing only: ?tiles=<url> points at a stand-in tile server (never on a real host). */
export function tileBase(loc = globalThis.location) {
  const override = isLocal(loc) ? new URLSearchParams(loc.search).get("tiles") : null;
  return override || TILE_API;
}

/** Where the OpenStreetMap tiles come from. Local testing only: ?osm=<url> points at a stand-in. */
export function osmBase(loc = globalThis.location) {
  const override = isLocal(loc) ? new URLSearchParams(loc.search).get("osm") : null;
  return override || OPENFREEMAP;
}

/** The OpenStreetMap street map's two files, beside the page, and its tile server. */
export function streetMapFiles(loc = globalThis.location, baseURI = globalThis.document?.baseURI) {
  return {
    scriptUrl: new URL("street-map.js", baseURI).href,
    workerUrl: new URL("street-map-worker.js", baseURI).href,
    base: osmBase(loc),
  };
}

/** The key from settings.json's text, or "" if there is none or it doesn't look like a key. */
export function parseSettings(text) {
  try {
    const key = JSON.parse(text)?.googleMapsKey;
    return typeof key === "string" && /^[\w-]{20,60}$/.test(key.trim()) ? key.trim() : "";
  } catch {
    return "";
  }
}

/** How each view asks for tiles. The wall uses big tiles one zoom out: half as many, labels twice the size. */
export function tilePlan(view, dpr = 1) {
  if (view === "wall") return { scale: "scaleFactor2x", highDpi: true, tileSize: 512, zoomOffset: -1 };
  const sharp = dpr >= 1.5;
  return { scale: sharp ? "scaleFactor2x" : "scaleFactor1x", highDpi: sharp, tileSize: 256, zoomOffset: 0 };
}

/** The createSession body for a theme and plan. */
export function sessionRequest(theme, plan) {
  return {
    mapType: "roadmap",
    language: "en-CA",
    region: "CA",
    imageFormat: "png",
    scale: plan.scale,
    highDpi: plan.highDpi,
    styles: atlasStyles(theme),
  };
}

const hash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};
export const sessionCacheKey = (key, theme, plan) =>
  `ttc-where:tiles:${STYLE_VERSION}:${hash(key)}:${theme}:${plan.scale}:${plan.highDpi ? "hd" : "sd"}`;

async function fetchWithTimeout(fetchImpl, url, init, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetchImpl(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

/**
 * Reads settings.json and returns a tile source, or null when there's no key (then the app
 * shows its own route-line map). Never throws.
 */
export async function loadTileSource({
  view,
  dpr = globalThis.devicePixelRatio || 1,
  loc = globalThis.location,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  storage = safeStorage(),
  settingsUrl = globalThis.document ? new URL("settings.json", document.baseURI).href : "settings.json",
} = {}) {
  let key = "";
  try {
    const res = await fetchWithTimeout(fetchImpl, settingsUrl, { cache: "no-cache" }, SETTINGS_TIMEOUT_MS);
    if (res.ok) key = parseSettings(await res.text());
  } catch {
    /* no settings: route-line map */
  }
  if (!key) return null;
  return new TileSource({ key, base: tileBase(loc), plan: tilePlan(view, dpr), fetchImpl, storage });
}

export class TileSource {
  constructor({ key, base, plan, fetchImpl, storage, now = () => Date.now() }) {
    Object.assign(this, { key, base, plan, fetchImpl, storage, now });
  }

  /** A session token for the theme: from the browser's saved copy if it has a day left, else new. */
  async session(theme, { fresh = false } = {}) {
    const cacheKey = sessionCacheKey(this.key, theme, this.plan);
    if (!fresh) {
      try {
        const saved = JSON.parse(this.storage?.getItem(cacheKey) || "null");
        if (saved?.session && saved.expiresAt - this.now() > DAY_MS) return saved.session;
      } catch {
        /* unreadable: start a new one */
      }
    }
    const res = await fetchWithTimeout(
      this.fetchImpl,
      `${this.base}/v1/createSession?key=${encodeURIComponent(this.key)}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sessionRequest(theme, this.plan)) },
      SESSION_TIMEOUT_MS,
    );
    if (!res.ok) throw new Error(`Google tiles: session refused (${res.status})`);
    const body = await res.json();
    if (!body?.session) throw new Error("Google tiles: no session in the reply");
    const expiresAt = Number(body.expiry) * 1000 || this.now() + 13 * DAY_MS;
    try {
      this.storage?.setItem(cacheKey, JSON.stringify({ session: body.session, expiresAt }));
    } catch {
      /* private mode: fine, just not saved */
    }
    return body.session;
  }

  tileUrl(session) {
    return `${this.base}/v1/2dtiles/{z}/{x}/{y}?session=${encodeURIComponent(session)}&key=${encodeURIComponent(this.key)}`;
  }

  viewportUrl(session, { zoom, north, south, east, west }) {
    const q = new URLSearchParams({
      session, key: this.key, zoom: String(zoom),
      north: north.toFixed(5), south: south.toFixed(5), east: east.toFixed(5), west: west.toFixed(5),
    });
    return `${this.base}/tile/v1/viewport?${q}`;
  }
}

function safeStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Puts the tiles on a Leaflet map, with Google's logo and data credit in the corner.
 * onFail runs if tiles stop working and a new session doesn't fix it (map.js then draws the
 * route-line map). Returns { setTheme, remove }.
 */
export function attachTiles(map, source, { theme, session, onFail, creditParent = map.getContainer() }) {
  const L = globalThis.L;
  const plan = source.plan;
  let current = { theme, session };
  let failed = false;

  const layer = L.tileLayer(source.tileUrl(session), {
    tileSize: plan.tileSize,
    zoomOffset: plan.zoomOffset,
    maxZoom: 20,
    maxNativeZoom: 20,
    updateWhenIdle: true,
    keepBuffer: 1,
    className: "street-tiles",
    attribution: "",
  }).addTo(map);

  // The credit: Google's logo (unaltered, outlined) and the data text Google sends for this view.
  const credit = document.createElement("div");
  credit.className = "map-credit";
  credit.innerHTML = `<span class="gm-logo" role="img" aria-label="Google Maps"></span><span class="gm-data"></span>`;
  creditParent.appendChild(credit);
  const logo = credit.querySelector(".gm-logo");
  const data = credit.querySelector(".gm-data");
  const paintLogo = () => {
    logo.innerHTML = GOOGLE_MAPS_LOGO[current.theme === "night" ? "night" : "day"];
    logo.firstElementChild?.setAttribute("aria-hidden", "true");
  };
  paintLogo();

  let creditTimer = null;
  let creditSeq = 0;
  async function updateCredit() {
    const seq = ++creditSeq;
    const b = map.getBounds();
    const clampLat = (v) => Math.max(-85, Math.min(85, v));
    const zoom = Math.max(0, Math.min(22, Math.round(map.getZoom()) + plan.zoomOffset));
    try {
      const res = await fetchWithTimeout(
        source.fetchImpl,
        source.viewportUrl(current.session, {
          zoom, north: clampLat(b.getNorth()), south: clampLat(b.getSouth()), east: b.getEast(), west: b.getWest(),
        }),
        {},
        SESSION_TIMEOUT_MS,
      );
      if (!res.ok) return;
      const body = await res.json();
      if (seq === creditSeq && typeof body?.copyright === "string") data.textContent = body.copyright;
    } catch {
      /* keep the last credit */
    }
  }
  const scheduleCredit = () => {
    clearTimeout(creditTimer);
    creditTimer = setTimeout(updateCredit, 400);
  };
  map.on("moveend", scheduleCredit);
  updateCredit();

  // Tiles that keep failing usually mean the session ran out: try one new session, then give up.
  let errors = [];
  let renewedAt = 0;
  layer.on("tileerror", async () => {
    if (failed) return;
    const now = Date.now();
    errors = errors.filter((t) => now - t < 15_000);
    errors.push(now);
    if (errors.length < 4) return;
    errors = [];
    if (now - renewedAt < 5 * 60_000) return giveUp();
    renewedAt = now;
    try {
      current.session = await source.session(current.theme, { fresh: true });
      layer.setUrl(source.tileUrl(current.session));
    } catch {
      giveUp();
    }
  });

  function giveUp() {
    if (failed) return;
    failed = true;
    remove();
    onFail?.();
  }

  async function setTheme(next) {
    if (failed || next === current.theme) return;
    try {
      const session = await source.session(next);
      current = { theme: next, session };
      layer.setUrl(source.tileUrl(session));
      paintLogo();
      updateCredit();
    } catch {
      giveUp();
    }
  }

  function remove() {
    clearTimeout(creditTimer);
    map.off("moveend", scheduleCredit);
    layer.remove();
    credit.remove();
  }

  return { setTheme, remove, layer, credit };
}
