// The street map's look: Google Maps data, drawn as a Toronto glovebox street atlas.
// Paper ground, white side streets, yellow main streets, orange highways, flat blue water,
// soft green parks, and only the places a rider steers by (parks, hospitals, schools,
// stadiums, landmarks, subway stations). No icons, no shops, no highway shields.
//
// These are Google's map style rules (featureType / elementType / stylers), sent once when a
// tile session starts. Google ignores a style list that is too long, so keep it short.
// Change STYLE_VERSION whenever a colour changes, so browsers drop their saved session.
export const STYLE_VERSION = "atlas-1";

const PALETTES = {
  day: {
    paper: "#f2ecdf", builtUp: "#e9e1d0", label: "#2a2620", halo: "#f2ecdf",
    local: "#ffffff", localEdge: "#cdbfa6",
    arterial: "#f4c842", arterialEdge: "#b08a2e",
    highway: "#e8823a", highwayEdge: "#9c531e",
    water: "#8dbfd8", waterLabel: "#2c5872",
    park: "#c9ddae", parkLabel: "#3f5b2c",
    rail: "#7a7468", district: "#7d6a4c", border: "#9a8f7c",
  },
  night: {
    paper: "#16181c", builtUp: "#1b1e23", label: "#d8d1c2", halo: "#16181c",
    local: "#2b2f36", localEdge: "#16181c",
    arterial: "#8e6f1e", arterialEdge: "#3d3010",
    highway: "#a2521e", highwayEdge: "#45230c",
    water: "#0e2433", waterLabel: "#7fa6bf",
    park: "#1f2b1d", parkLabel: "#93ad83",
    rail: "#6e6a62", district: "#a89878", border: "#4a4d54",
  },
};

const rule = (featureType, elementType, stylers) => {
  const r = {};
  if (featureType) r.featureType = featureType;
  if (elementType) r.elementType = elementType;
  r.stylers = stylers;
  return r;
};
const color = (c) => [{ color: c }];
const off = [{ visibility: "off" }];
const on = [{ visibility: "on" }];

/** The style rules for "day" or "night". */
export function atlasStyles(theme) {
  const p = PALETTES[theme === "night" ? "night" : "day"];
  return [
    rule(null, "geometry", color(p.builtUp)),
    rule(null, "labels.icon", off),
    rule(null, "labels.text.fill", color(p.label)),
    rule(null, "labels.text.stroke", [{ color: p.halo }, { weight: 3 }]),
    rule("landscape.natural", "geometry", color(p.paper)),
    rule("landscape.man_made", "geometry", color(p.builtUp)),
    rule("administrative", "geometry.stroke", color(p.border)),
    rule("administrative.neighborhood", "labels.text.fill", color(p.district)),
    rule("administrative.land_parcel", null, off),
    // Places: off, then back on for the ones a rider steers by.
    rule("poi", null, off),
    rule("poi.park", null, on),
    rule("poi.attraction", "labels.text", on),
    rule("poi.medical", "labels.text", on),
    rule("poi.school", "labels.text", on),
    rule("poi.sports_complex", "labels.text", on),
    rule("poi.government", "labels.text", on),
    rule("poi.park", "geometry", color(p.park)),
    rule("poi.park", "labels.text.fill", color(p.parkLabel)),
    // Streets, by class.
    rule("road.local", "geometry.fill", color(p.local)),
    rule("road.local", "geometry.stroke", color(p.localEdge)),
    rule("road.arterial", "geometry.fill", color(p.arterial)),
    rule("road.arterial", "geometry.stroke", color(p.arterialEdge)),
    rule("road.highway", "geometry.fill", color(p.highway)),
    rule("road.highway", "geometry.stroke", color(p.highwayEdge)),
    // Transit: rail lines and subway station names stay; bus stops are ours to draw.
    rule("transit.line", "geometry", color(p.rail)),
    rule("transit.station.bus", null, off),
    rule("transit.station.airport", "labels.text", on),
    rule("water", "geometry", color(p.water)),
    rule("water", "labels.text.fill", color(p.waterLabel)),
  ];
}
