// The street map's look on OpenStreetMap data (OpenFreeMap's vector tiles, OpenMapTiles schema):
// a Toronto glovebox street atlas. Paper ground, yellow main streets cased in dark ink, white side
// streets, orange expressways, flat blue water, soft green parks, the subway as a dashed ink line,
// neighbourhood names in spaced capitals, and only the places a rider steers by.
//
// This builds a MapLibre style. Labels are drawn in Overpass, the app's own type: the style names
// the fonts "Noto Sans …" and points those names at the Overpass files for Latin letters, so any
// other script (a street sign in Chinatown, say) still comes from OpenFreeMap's Noto Sans.
export const OSM_STYLE_VERSION = "atlas-osm-1";
export const OPENFREEMAP = "https://tiles.openfreemap.org";
export const OSM_CREDIT_HTML =
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> ' +
  'Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

const PALETTES = {
  day: {
    paper: "#f2ecdf", built: "#ece4d3", building: "#e3d9c4", label: "#2a2620", halo: "#f2ecdf",
    minor: "#ffffff", minorEdge: "#cdbfa6", tertiary: "#fffaf0", tertiaryEdge: "#b9a98a",
    main: "#f4c842", mainEdge: "#9a7a2a", second: "#f8db80", secondEdge: "#a88a3e",
    expressway: "#e8823a", expresswayEdge: "#8f4b1a",
    water: "#8dbfd8", waterLabel: "#2c5872", park: "#c9ddae", parkLabel: "#3f5b2c",
    wood: "#bcd39d", cemetery: "#d6dcc4", institution: "#eadfca", airport: "#e6dfd2",
    rail: "#7a7468", subway: "#1e1b16", district: "#7d6a4c", place: "#5e574b",
  },
  night: {
    paper: "#16181c", built: "#191c21", building: "#20242a", label: "#d8d1c2", halo: "#16181c",
    minor: "#2c3037", minorEdge: "#16181c", tertiary: "#363a42", tertiaryEdge: "#16181c",
    main: "#8e6f1e", mainEdge: "#2e240a", second: "#6e5822", secondEdge: "#2a210c",
    expressway: "#a2521e", expresswayEdge: "#3a1c08",
    water: "#0e2433", waterLabel: "#7fa6bf", park: "#1f2b1d", parkLabel: "#93ad83",
    wood: "#1c2a1a", cemetery: "#1f251d", institution: "#1d2025", airport: "#1c1f24",
    rail: "#5f5b54", subway: "#efe8da", district: "#a89878", place: "#a69f92",
  },
};

const get = (k) => ["get", k];
const is = (k, v) => ["==", get(k), v];
const among = (k, values) => ["match", get(k), values, true, false];
const notTunnel = ["!=", get("brunnel"), "tunnel"];
const lines = ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false];
/** Width that grows with zoom, in pixels at z10, z14 and z18. */
const width = (a, b, c) => ["interpolate", ["exponential", 1.6], ["zoom"], 10, a, 14, b, 18, c];
const name = ["coalesce", get("name:en"), get("name")];

// Street classes, drawn bottom to top: [OpenMapTiles classes, fill, edge, widths at z10/14/18, from zoom].
const ROADS = (p) => [
  { id: "service", classes: ["service"], fill: p.minor, edge: p.minorEdge, w: [0, 2, 8], minzoom: 14 },
  { id: "minor", classes: ["minor"], fill: p.minor, edge: p.minorEdge, w: [0.3, 3.5, 16], minzoom: 12 },
  { id: "tertiary", classes: ["tertiary"], fill: p.tertiary, edge: p.tertiaryEdge, w: [0.6, 5, 20], minzoom: 10 },
  { id: "secondary", classes: ["secondary"], fill: p.second, edge: p.secondEdge, w: [0.9, 6, 24], minzoom: 9 },
  { id: "primary", classes: ["primary", "trunk"], fill: p.main, edge: p.mainEdge, w: [1.3, 7, 28], minzoom: 8 },
  { id: "expressway", classes: ["motorway"], fill: p.expressway, edge: p.expresswayEdge, w: [1.6, 7.5, 28], minzoom: 6 },
];

/**
 * The MapLibre style for "day" or "night". fonts: { regular, bold } font file URLs (Overpass);
 * base: the tile server (OpenFreeMap, or a stand-in when testing).
 */
export function osmAtlasStyle(theme, { fonts, base = OPENFREEMAP } = {}) {
  const p = PALETTES[theme === "night" ? "night" : "day"];
  const latin = ["U+0000-00FF", "U+0131", "U+0152-0153", "U+02BB-02BC", "U+02C6", "U+02DA", "U+02DC", "U+2000-206F", "U+20AC", "U+2122", "U+2212"];
  const layers = [
    { id: "paper", type: "background", paint: { "background-color": p.paper } },
    { id: "built", type: "fill", source: "osm", "source-layer": "landuse", filter: among("class", ["residential", "commercial", "industrial", "retail"]), paint: { "fill-color": p.built } },
    { id: "institution", type: "fill", source: "osm", "source-layer": "landuse", filter: among("class", ["hospital", "school", "college", "university"]), paint: { "fill-color": p.institution } },
    { id: "cemetery", type: "fill", source: "osm", "source-layer": "landuse", filter: is("class", "cemetery"), paint: { "fill-color": p.cemetery } },
    { id: "wood", type: "fill", source: "osm", "source-layer": "landcover", filter: among("class", ["wood", "grass", "wetland"]), paint: { "fill-color": p.wood } },
    { id: "park", type: "fill", source: "osm", "source-layer": "park", paint: { "fill-color": p.park } },
    { id: "airport", type: "fill", source: "osm", "source-layer": "aeroway", minzoom: 10, filter: ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], true, false], paint: { "fill-color": p.airport } },
    { id: "water", type: "fill", source: "osm", "source-layer": "water", filter: notTunnel, paint: { "fill-color": p.water } },
    { id: "river", type: "line", source: "osm", "source-layer": "waterway", filter: notTunnel, paint: { "line-color": p.water, "line-width": width(0.5, 1.5, 4) } },
    { id: "building", type: "fill", source: "osm", "source-layer": "building", minzoom: 14, paint: { "fill-color": p.building } },
  ];
  // Tunnels: a faint dashed casing, so the Gardiner's underpasses and the like don't read as streets.
  layers.push({
    id: "tunnel", type: "line", source: "osm", "source-layer": "transportation", minzoom: 12,
    filter: ["all", is("brunnel", "tunnel"), among("class", ["motorway", "trunk", "primary", "secondary", "tertiary", "minor"])],
    paint: { "line-color": p.minorEdge, "line-width": width(0.5, 2, 8), "line-dasharray": [2, 2] },
  });
  // Streets: every casing first, then every fill, so crossings join cleanly as on a printed map.
  const roads = ROADS(p);
  for (const r of roads) {
    layers.push({
      id: `${r.id}-edge`, type: "line", source: "osm", "source-layer": "transportation", minzoom: r.minzoom,
      filter: ["all", lines, notTunnel, among("class", r.classes)],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": r.edge, "line-width": width(r.w[0] + 0.6, r.w[1] + 2, r.w[2] + 3) },
    });
  }
  for (const r of roads) {
    layers.push({
      id: r.id, type: "line", source: "osm", "source-layer": "transportation", minzoom: r.minzoom,
      filter: ["all", lines, notTunnel, among("class", r.classes)],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": r.fill, "line-width": width(...r.w) },
    });
  }
  layers.push(
    { id: "rail", type: "line", source: "osm", "source-layer": "transportation", minzoom: 11, filter: ["all", notTunnel, is("class", "rail")], paint: { "line-color": p.rail, "line-width": width(0.6, 1.2, 2.5) } },
    // The subway, mostly underground: a dashed ink line, as subway lines are drawn on a street atlas.
    { id: "subway", type: "line", source: "osm", "source-layer": "transportation", minzoom: 11, filter: is("class", "transit"), paint: { "line-color": p.subway, "line-opacity": 0.55, "line-width": width(1, 2, 3), "line-dasharray": [3, 2] } },
  );
  const font = (bold) => [bold ? "Noto Sans Bold" : "Noto Sans Regular"];
  const halo = (w = 2) => ({ "text-halo-color": p.halo, "text-halo-width": w, "text-color": p.label });
  layers.push(
    { id: "water-name", type: "symbol", source: "osm", "source-layer": "water_name", filter: ["!", lines], layout: { "text-field": name, "text-font": font(false), "text-size": 13, "text-letter-spacing": 0.15 }, paint: { ...halo(1.5), "text-color": p.waterLabel } },
    { id: "water-name-line", type: "symbol", source: "osm", "source-layer": "water_name", filter: lines, layout: { "symbol-placement": "line", "text-field": name, "text-font": font(false), "text-size": 13, "text-letter-spacing": 0.15 }, paint: { ...halo(1.5), "text-color": p.waterLabel } },
    { id: "park-name", type: "symbol", source: "osm", "source-layer": "park", minzoom: 13, filter: ["has", "name"], layout: { "text-field": name, "text-font": font(false), "text-size": 12, "text-max-width": 7 }, paint: { ...halo(1.5), "text-color": p.parkLabel } },
    {
      id: "street-name-minor", type: "symbol", source: "osm", "source-layer": "transportation_name", minzoom: 15,
      filter: among("class", ["minor", "service"]),
      layout: { "symbol-placement": "line", "text-field": name, "text-font": font(false), "text-size": ["interpolate", ["linear"], ["zoom"], 15, 11, 18, 14], "text-padding": 2 },
      paint: halo(2),
    },
    {
      id: "street-name", type: "symbol", source: "osm", "source-layer": "transportation_name", minzoom: 12.5,
      filter: among("class", ["motorway", "trunk", "primary", "secondary", "tertiary"]),
      layout: { "symbol-placement": "line", "text-field": name, "text-font": font(true), "text-size": ["interpolate", ["linear"], ["zoom"], 12.5, 11, 18, 16], "text-padding": 4, "symbol-spacing": 320 },
      paint: halo(2.2),
    },
    {
      id: "landmark", type: "symbol", source: "osm", "source-layer": "poi", minzoom: 15,
      filter: ["all", ["<=", get("rank"), 12], among("class", ["hospital", "college", "school", "stadium", "attraction", "museum", "library", "town_hall", "theatre", "castle", "monument"])],
      layout: { "text-field": name, "text-font": font(false), "text-size": 12, "text-max-width": 8 },
      paint: { ...halo(1.5), "text-color": p.place },
    },
    // Subway and train stations: bold ink names, the way a rider reads the map.
    {
      id: "station", type: "symbol", source: "osm", "source-layer": "poi", minzoom: 12,
      filter: ["all", is("class", "railway"), among("subclass", ["station", "subway", "halt"])],
      layout: { "text-field": name, "text-font": font(true), "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 16, 14], "text-max-width": 8 },
      paint: { ...halo(2), "text-color": p.subway },
    },
    // Neighbourhoods in spaced capitals, as a street atlas letters them.
    {
      id: "district", type: "symbol", source: "osm", "source-layer": "place", minzoom: 11, maxzoom: 16,
      filter: among("class", ["suburb", "quarter", "neighbourhood"]),
      layout: { "text-field": ["upcase", name], "text-font": font(true), "text-size": ["interpolate", ["linear"], ["zoom"], 11, 10, 15, 13], "text-letter-spacing": 0.18, "text-max-width": 8 },
      paint: { ...halo(2), "text-color": p.district },
    },
    {
      id: "town", type: "symbol", source: "osm", "source-layer": "place", maxzoom: 13,
      filter: among("class", ["city", "town"]),
      layout: { "text-field": ["upcase", name], "text-font": font(true), "text-size": ["interpolate", ["linear"], ["zoom"], 8, 12, 12, 16], "text-letter-spacing": 0.2 },
      paint: { ...halo(2.5), "text-color": p.place },
    },
  );
  const style = {
    version: 8,
    name: `TTC Where street atlas (${theme})`,
    sources: { osm: { type: "vector", url: `${base}/planet`, attribution: OSM_CREDIT_HTML } },
    glyphs: `${base}/fonts/{fontstack}/{range}.pbf`,
    layers,
  };
  if (fonts) {
    style["font-faces"] = {
      "Noto Sans Regular": [{ url: fonts.regular, "unicode-range": latin }],
      "Noto Sans Bold": [{ url: fonts.bold, "unicode-range": latin }],
    };
  }
  return style;
}
