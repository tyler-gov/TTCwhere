// Every word a rider sees, in one place. Plain language, Canadian spelling, sentence case.
import { ageSeconds } from "./age.js";

export const copy = {
  appName: "TTC Where",
  attribution: "Data from the TTC. Not an official TTC app.",
  /** Under the map credit, kept apart from Google's logo. */
  designCredit: {
    google: "Street map based on Google Maps, redrawn as a street atlas by our design lead.",
    osm: "Street map from OpenStreetMap, redrawn as a street atlas by our design lead.",
    lines: "Map drawn from the TTC's own route lines.",
  },
  gridRefLabel: "Map square",
  gridRefTitle: (ref) => `Map square ${ref}: row ${ref[0]}, column ${ref.slice(1)}. The letters and numbers run along the map's edges.`,
  /** Shown when the bundled stop and route map is over 8 weeks old (src/network.js). */
  oldMap: (date) => `Stop and route map from ${new Intl.DateTimeFormat("en-CA", { month: "long", day: "numeric", year: "numeric" }).format(date)}. Some routes may have changed.`,
  searchPlaceholder: "Find a stop or route",
  locate: "Show stops near me",
  keyMapTitle: "On the map",
  keyModes: ["Streetcar", "Bus", "Points the way it's going"],
  legendTitle: "How recently each vehicle checked in",
  legend: ["Seen just now", "Seen 35 s ago", "Seen 70 s ago", "Not seen for 90 s or more"],
  legendNote: "The fuller the square, the more recent the location.",
  connecting: "Connecting to live data…",
  unreachable: "Can't reach live TTC data right now. Trying again…",
  stalled: (min) =>
    `Live updates are ${min} ${min === 1 ? "minute" : "minutes"} late. You're seeing where vehicles were last seen.`,
  loadingArrivals: "Loading arrival times…",
  arrivalsDown: "Can't get arrival times right now. Trying again…",
  noService: "No service right now",
  noStopsNear: "No stops within 600 m. Find a stop or route",
  findStop: "Find a stop or route",
  noResults: "No stops or routes match",
  networkOld: (date) => `Route map from ${date}; may be out of date`,
  networkFrom: (date) => `Route map from ${date}`,
  estimate: {
    layover: "Estimate · waiting at the end of the line",
    departure: "Estimate · scheduled to leave from here",
    missing: "Estimate · vehicle not on the map",
  },
  onTheRoad: (n) => `${n.toLocaleString("en-CA")} on the road`,
  mostWithin: (s) => `Most checked in within ${s} s`,
  updatedAgo: (s) => (s < 2 ? "Updated just now" : `Updated ${s} s ago`),
  awayM: (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m away` : `${(m / 1000).toFixed(1)} km away`),
  due: "Due",
  min: "min",
  close: "Close",
  backToStop: "Back to stop",
  routeLabel: "Route",
  stopLabel: "Stop",
};

const noun = (mode) => (mode === "streetcar" ? "Car" : "Bus");

/** "seen 12 s ago" / "seen just now" / "not seen for 95 s" / "not seen for 4 min" */
export function seenPhrase(ageMs) {
  const s = ageSeconds(ageMs);
  if (s < 90) return s < 3 ? "seen just now" : `seen ${s} s ago`;
  if (s < 120) return `not seen for ${s} s`;
  return `not seen for ${Math.floor(s / 60)} min`;
}

/** "Car 4491 · seen 12 s ago" */
export function vehicleLine(id, mode, ageMs) {
  return `${noun(mode)} ${id} · ${seenPhrase(ageMs)}`;
}

/** "504-King" → "504 King"; "East - 504A King towards Distillery" → "Distillery" */
export const routeName = (title) => String(title).replace(/^(\d+[A-Z]?)-/, "$1 ");
export function destination(dirTitle) {
  const m = /towards\s+(.+)$/i.exec(dirTitle || "");
  return m ? m[1].trim() : "";
}

/** Stop titles arrive as "King St West At Spadina Ave"; keep them, but tidy "At" → "at". */
export const stopName = (title) => String(title).replace(/\bAt\b/g, "at");
