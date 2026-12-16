// DOM pieces both views share: the icons, the key, the banner, and HTML escaping.
import { copy } from "./copy.js";

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** The square as HTML. fill 0..1, dashed for stale or estimated. */
export function square({ fill = 1, dashed = false, mode = "bus", label = "" } = {}) {
  const cls = ["sq", dashed ? "dashed" : "", mode === "streetcar" ? "streetcar" : ""].filter(Boolean).join(" ");
  const style = dashed ? "" : ` style="--f:${Math.round(fill * 100)}%"`;
  const aria = label ? ` role="img" aria-label="${esc(label)}"` : ` aria-hidden="true"`;
  return `<span class="${cls}"${style}${aria}></span>`;
}

// ---------- Icons ----------
// Drawn on a 24-unit grid with a 2-unit stroke, square corners and square line ends, to match the
// identity's square geometry. Colour comes from the surrounding text (currentColor).

let clipId = 0;

// Front views, as on transit signs. Each has an outline and a solid silhouette; the windscreen is
// a hole in the silhouette so it still reads as a vehicle when full.
const VEHICLES = {
  bus: {
    outline: '<path d="M5 3h14v15H5z"/><path d="M7.5 5.5h9v5.5h-9z"/><path d="M6.5 18v3h3v-3M14.5 18v3h3v-3"/>',
    solid: '<path fill-rule="evenodd" d="M5 3h14v15H5zM7.5 5.5v5.5h9V5.5z"/><path d="M6.5 18h3v3h-3zM14.5 18h3v3h-3z"/>',
  },
  streetcar: {
    outline: '<path d="M9 1.5h6M10 1.5l2 2.5 2-2.5"/><path d="M6 4h12v15H6z"/><path d="M8.5 6.5h7v5.5h-7z"/><path d="M4 22h16"/>',
    solid: '<path fill-rule="evenodd" d="M6 4h12v15H6zM8.5 6.5v5.5h7V6.5z"/><path d="M4 21h16v2H4z"/>',
  },
};

const svg = (cls, label, body) =>
  `<svg class="glyph ${cls}" viewBox="0 0 24 24" ${label ? `role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>` : 'aria-hidden="true">'}${body}</svg>`;
const strokes = (paths, extra = "") =>
  `<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"${extra}>${paths}</g>`;

/**
 * A bus or streetcar that is full when just seen and empties from the top as its position ages.
 * fill 0..1; stale draws a dashed outline ("not seen for 90 s or more").
 */
export function vehicleIcon({ mode = "bus", fill = 1, stale = false, label = "" } = {}) {
  const g = VEHICLES[mode === "streetcar" ? "streetcar" : "bus"];
  const cls = mode === "streetcar" ? "streetcar" : "bus";
  if (stale) return svg(`${cls} stale`, label, strokes(g.outline, ' stroke-dasharray="2 2" stroke-linecap="butt"'));
  const id = `vf${++clipId}`;
  const h = Math.max(0, Math.min(1, fill)) * 24;
  return svg(
    cls,
    label,
    `<clipPath id="${id}"><rect x="0" y="${(24 - h).toFixed(2)}" width="24" height="${h.toFixed(2)}"/></clipPath>` +
      `<g clip-path="url(#${id})" fill="currentColor">${g.solid}</g>` +
      strokes(g.outline),
  );
}

/** An arrival time that comes from the timetable or a pattern, not from a vehicle seen on the map. */
export const estimateIcon = (label = "") =>
  svg("estimate", label, strokes('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'));

/** "Show stops near me": the usual my-location crosshair. */
export const locateIcon = () =>
  svg(
    "locate",
    "",
    strokes('<circle cx="12" cy="12" r="6.5"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/>') +
      '<circle cx="12" cy="12" r="2.5" fill="currentColor"/>',
  );

/** A marker as drawn on the map (square, fill by age, arrow for direction), for the key. */
export function mapMarkIcon({ mode = "bus", fill = 1, stale = false, arrow = false } = {}) {
  const cls = `mark ${mode === "streetcar" ? "streetcar" : "bus"}`;
  const box = "M5 6h12v12H5z";
  const arrowPath = arrow ? '<path d="M17.5 8L23 12l-5.5 4z" fill="currentColor"/>' : "";
  if (stale) return svg(cls, "", strokes(`<path d="${box}"/>`, ' stroke-dasharray="2 2" stroke-linecap="butt"') + arrowPath);
  const h = Math.max(0, Math.min(1, fill)) * 12;
  return svg(cls, "", `<path d="M5 ${(18 - h).toFixed(2)}h12v${h.toFixed(2)}H5z" fill="currentColor"/>` + strokes(`<path d="${box}"/>`) + arrowPath);
}

/** The key: what the colours, the arrow and the fill mean, with the same markers as the map. */
export function renderKey(el) {
  const fills = [1, 0.61, 0.22, null];
  el.innerHTML =
    `<span class="title">${esc(copy.keyMapTitle)}</span>` +
    `<ul>` +
    `<li>${mapMarkIcon({ mode: "streetcar" })}${esc(copy.keyModes[0])}</li>` +
    `<li>${mapMarkIcon({ mode: "bus" })}${esc(copy.keyModes[1])}</li>` +
    `<li>${mapMarkIcon({ mode: "bus", arrow: true })}${esc(copy.keyModes[2])}</li>` +
    `</ul>` +
    `<span class="title">${esc(copy.legendTitle)}</span>` +
    `<ul>${copy.legend
      .map((t, i) => `<li>${mapMarkIcon(fills[i] == null ? { stale: true } : { fill: fills[i] })}${esc(t)}</li>`)
      .join("")}</ul>`;
}

/** Banner for the whole feed's state; hidden when live or still connecting. */
export function renderBanner(el, health) {
  let text = "";
  if (health.state === "unreachable") text = copy.unreachable;
  else if (health.state === "stalled") text = copy.stalled(health.lateMinutes);
  if (el.textContent !== text) el.textContent = text;
  el.hidden = !text;
  document.body.classList.toggle("has-banner", Boolean(text));
}
