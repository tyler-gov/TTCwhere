// The OpenStreetMap street map, as a separate file (street-map.js) that the pages load after the
// map and arrival times are already showing: the map library behind it (MapLibre) is large, and
// nobody should wait for street names to see when their bus is coming.
//
// It draws OpenFreeMap's vector tiles in the atlas style (src/osm-style.js) underneath the
// Leaflet map, with Overpass for the labels. Needs WebGL; without it, or if the tiles can't be
// reached, it reports failure and the app keeps its route-line map.
import * as maplibregl from "maplibre-gl";
import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";
import overpassRegular from "../vendor/fonts/overpass-latin-400-normal.woff2";
import overpassBold from "../vendor/fonts/overpass-latin-700-normal.woff2";
import { osmAtlasStyle } from "./osm-style.js";

const LOAD_TIMEOUT_MS = 20_000;

/**
 * Adds the street map under a Leaflet map. Calls onReady once it has drawn, or onFail (once) if
 * it can't. Returns { setTheme, remove }.
 */
export function addStreetMap(map, { theme, base, workerUrl, onReady, onFail }) {
  let done = false;
  let layer = null;
  const fail = (why) => {
    if (done) return;
    done = true;
    console.warn(`Street map off: ${why}`);
    try {
      layer?.remove();
    } catch {
      /* already gone */
    }
    onFail?.();
  };
  const style = (t) => osmAtlasStyle(t, { base, fonts: { regular: overpassRegular, bold: overpassBold } });

  try {
    maplibregl.setWorkerUrl(workerUrl);
    // maxCanvasSize: a 4K wall screen needs a canvas over MapLibre's default 4096 px to keep the
    // labels sharp. MapLibre scales down by itself if the device can't make one that big.
    layer = maplibreGL({ style: style(theme), interactive: false, className: "street-map", fadeDuration: 0, maxCanvasSize: [8192, 8192] });
    layer.addTo(map);
  } catch (err) {
    fail(err?.message || "could not start (no WebGL?)");
    return { setTheme() {}, remove() {} };
  }
  const gl = layer.getMaplibreMap();
  const timer = setTimeout(() => fail("timed out loading"), LOAD_TIMEOUT_MS);
  gl.once("load", () => {
    clearTimeout(timer);
    if (done) return;
    done = true;
    onReady?.();
  });
  // Before it has drawn, a style or tile-list error means it can't work; after, a missing tile is
  // just a gap MapLibre retries.
  gl.on("error", (e) => {
    if (!done && !e?.tile) fail(e?.error?.message || "style error");
  });

  return {
    setTheme(next) {
      gl.setStyle(style(next));
    },
    remove() {
      clearTimeout(timer);
      done = true;
      layer.remove();
    },
  };
}
