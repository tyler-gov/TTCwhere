// The OpenStreetMap street map: its atlas style, and where the page finds its files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { osmAtlasStyle, OPENFREEMAP, OSM_CREDIT_HTML } from "../src/osm-style.js";
import { osmBase, streetMapFiles } from "../src/basemap.js";

const fonts = { regular: "data:font/woff2;base64,AAAA", bold: "data:font/woff2;base64,BBBB" };

test("osm style: valid MapLibre styles for day and night, and the two differ", () => {
  for (const theme of ["day", "night"]) {
    const errors = validateStyleMin(osmAtlasStyle(theme, { fonts, base: OPENFREEMAP }));
    assert.deepEqual(errors.map((e) => e.message), [], theme);
  }
  const paper = (theme) => osmAtlasStyle(theme, { fonts, base: OPENFREEMAP }).layers.find((l) => l.type === "background").paint["background-color"];
  assert.notEqual(paper("day"), paper("night"));
});

test("osm style: tiles and glyphs come from the chosen server; Overpass is used for Latin labels", () => {
  const style = osmAtlasStyle("day", { fonts, base: "http://127.0.0.1:9/osm" });
  assert.equal(style.sources.osm.url, "http://127.0.0.1:9/osm/planet");
  assert.equal(style.glyphs, "http://127.0.0.1:9/osm/fonts/{fontstack}/{range}.pbf");
  const faces = style["font-faces"];
  assert.equal(faces["Noto Sans Regular"][0].url, fonts.regular);
  assert.equal(faces["Noto Sans Bold"][0].url, fonts.bold);
  // Every label uses a font the glyph server also has, for characters Overpass lacks.
  const used = new Set(style.layers.filter((l) => l.type === "symbol").flatMap((l) => l.layout["text-font"]));
  assert.ok([...used].every((f) => /^Noto Sans (Regular|Bold|Italic)$/.test(f)), [...used].join());
  // Without fonts it still works, on the glyph server alone.
  assert.equal(osmAtlasStyle("day", { base: OPENFREEMAP })["font-faces"], undefined);
});

test("osm style: the required credit names OpenFreeMap, OpenMapTiles and OpenStreetMap", () => {
  assert.match(OSM_CREDIT_HTML.replace(/<[^>]+>/g, ""), /^OpenFreeMap © OpenMapTiles Data from OpenStreetMap$/);
  assert.equal((OSM_CREDIT_HTML.match(/target="_blank" rel="noopener"/g) || []).length, 3);
});

test("osm files: OpenFreeMap by default; the stand-in server only from localhost; files beside the page", () => {
  const at = (hostname, search = "") => ({ hostname, search });
  assert.equal(osmBase(at("tyler-gov.github.io", "?osm=https://evil.example")), OPENFREEMAP);
  assert.equal(osmBase(at("127.0.0.1", "?osm=http://127.0.0.1:9/osm")), "http://127.0.0.1:9/osm");
  assert.equal(osmBase(at("localhost")), OPENFREEMAP);
  const files = streetMapFiles(at("example.github.io"), "https://example.github.io/TTCwhere/index.html?stop=1");
  assert.equal(files.scriptUrl, "https://example.github.io/TTCwhere/street-map.js");
  assert.equal(files.workerUrl, "https://example.github.io/TTCwhere/street-map-worker.js");
});
