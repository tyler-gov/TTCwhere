// Light from Toronto sunrise to sunset, dark after. ?theme=day|night overrides it.
// The OS light/dark setting is deliberately ignored: the sun is part of this identity.
import { themeAt } from "./geo.js";

export function chosenTheme(now = Date.now(), search = globalThis.location?.search ?? "") {
  const forced = new URLSearchParams(search).get("theme");
  return forced === "day" || forced === "night" ? forced : themeAt(now);
}

/** Apply now, then re-check every minute. onChange runs after a switch (redraw canvases). */
export function followSun({ onChange, fadeEl } = {}) {
  const root = document.documentElement;
  root.dataset.theme = chosenTheme();
  setInterval(() => {
    const next = chosenTheme();
    if (next === root.dataset.theme) return;
    if (!fadeEl || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      root.dataset.theme = next;
      onChange?.(next);
      return;
    }
    fadeEl.classList.add("fading"); // 300 ms out, switch, 300 ms in
    setTimeout(() => {
      root.dataset.theme = next;
      onChange?.(next);
      fadeEl.classList.remove("fading");
    }, 300);
  }, 60_000);
}
