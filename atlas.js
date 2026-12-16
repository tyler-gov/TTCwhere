// The atlas grid: the city cut into 2 km squares, rows A–P from north to south and columns
// 1–22 from west to east, like the page grid of a street atlas. Every stop gets a square
// reference ("F11") and the map carries the letters and numbers in rails along its edges.
// The grid is fixed to the ground, so a reference means the same place on every screen.

export const GRID = {
  north: 43.86, // top edge of row A
  west: -79.64, // left edge of column 1
  rows: 16, // A–P
  cols: 22,
  dLat: 0.017966, // 2 km of latitude
  dLon: 0.024854, // 2 km of longitude at Toronto's latitude
};

const LETTERS = "ABCDEFGHIJKLMNOP";
export const rowName = (i) => LETTERS[i];
export const colName = (j) => String(j + 1);

/** The square a point falls in, e.g. "F11", or "" outside the grid. */
export function gridRef(lat, lon) {
  const i = Math.floor((GRID.north - lat) / GRID.dLat);
  const j = Math.floor((lon - GRID.west) / GRID.dLon);
  if (!(i >= 0 && i < GRID.rows && j >= 0 && j < GRID.cols)) return "";
  return rowName(i) + colName(j);
}

/** The latitude of each row line (rows + 1 of them) and longitude of each column line. */
export const rowLines = () => Array.from({ length: GRID.rows + 1 }, (_, i) => GRID.north - i * GRID.dLat);
export const colLines = () => Array.from({ length: GRID.cols + 1 }, (_, j) => GRID.west + j * GRID.dLon);

/**
 * Where each rail label goes along one edge: the middle of the visible part of each square.
 * edges: the screen positions of the grid lines along that axis, in order. size: the screen's
 * extent on that axis. Labels whose visible part is narrower than min are left out.
 */
export function railLabels(edges, size, name, min = 22) {
  const out = [];
  for (let k = 0; k < edges.length - 1; k++) {
    const a = Math.max(0, Math.min(edges[k], edges[k + 1]));
    const b = Math.min(size, Math.max(edges[k], edges[k + 1]));
    if (b - a >= min) out.push({ text: name(k), at: (a + b) / 2 });
  }
  return out;
}
