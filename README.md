# TTC Where

Toronto's buses and streetcars, live, with how recently each one checked in.
Not an official TTC app.

Every vehicle is a small square. It is full when the vehicle has just reported its position and
empties as that position gets older. At 90 seconds it becomes a dashed outline. Streetcars are red
and buses are ink, and a small arrow points the way each one is going. Zoomed in on a phone, each
vehicle also shows its route number. In the arrival list, the same idea is drawn as a bus or
streetcar that empties with age, and a clock marks times that are estimates. Arrival times always say which vehicle is coming and when it was last seen, so
an estimate never passes for a sighting.

There are two views, one core:

- **`index.html`, the phone view.** It opens on the stop nearest you, or King and Spadina if you
  don't share your location. It shows the next arrivals and the squares coming towards you. You
  can search by stop name, stop number or route number. Deep links: `?stop=<id>`, `?route=<tag>`.
- **`wall.html`, the wall view.** The whole city on a lobby or office screen, read from across the
  room, with a clock, how many vehicles are on the road and how fresh their positions are. The map
  is turned 17° so the streets run square to the screen ("Toronto north"); add `?north=true` for
  true north. The screen stays awake and the page reloads itself at 04:00.

Both views follow Toronto's sunrise and sunset: a light map by day, dark at night. Add
`?theme=day` or `?theme=night` to fix one (for example, on a screen in a room with no windows).

## Run it

The published site is four files at the top of the project: `index.html`, `wall.html`,
`stops.json` and `routes.json`. Each page is self-contained (map library, fonts, styles and app
inside it), so they run from any static file server. This one needs Python 3:

```bash
npm start
```

Then open http://localhost:8080/ (phone) or http://localhost:8080/wall.html (wall).

After changing the source (`src/`, `styles.css`, the page templates in `src/pages/`), rebuild the
two pages. The build needs Node 20 or newer:

```bash
npm install
npm run build
```

## Deploy

The app reads the TTC's public NextBus feed directly from the browser. That works because the
feed allows any website to read it, so the app needs no server of its own. The relay below is
optional.

To publish, put these four files at the top level of any static host: `index.html`, `wall.html`,
`stops.json` and `routes.json`. No folders are needed. Use a host that compresses files (most
do): the four come to about 2.7 MB raw and 720 KB compressed.

### GitHub Pages

Either way below works. The four site files must be at the top level of the repository, not
inside a folder.

- **Simplest:** Settings → Pages → Build and deployment → Source: **Deploy from a branch**,
  branch `main`, folder `/ (root)`, then Save.
- **With tests:** Source: **GitHub Actions**. The workflow in `.github/workflows/pages.yml`
  publishes on every push to `main`. If the source folders are in the repository, it runs the
  unit tests and rebuilds the pages first, and publishes nothing if a test fails.

The site appears at `https://<user>.github.io/<repo>/` (phone) and
`https://<user>.github.io/<repo>/wall.html` (wall), usually within a couple of minutes of a
change. If a page can't load something, it says which file on screen.

### Showing it on CodePen

CodePen can't hold the app itself (the route map alone is 2 MB), but a Pen can show the
published site. See `docs/codepen.md`. CodePen isn't suitable for the wall screen.

### Optional relay (recommended for a wall screen or heavy use)

`relay/` is a Cloudflare Worker that mirrors only the two feed requests the app makes. It does
three things the direct feed can't:

1. **It shrinks every update about 7×.** The TTC sends vehicle positions uncompressed (109 KB for
   657 vehicles, measured at night); through the relay that is 16 KB.
2. **It shares one upstream request** per Cloudflare location every 10 seconds, however many
   screens are open.
3. **It keeps a last good copy** for up to 30 minutes. If the TTC feed goes down, screens keep
   showing the last positions, marked with their real age (the relay sends `X-Relay-Age` and the
   app adds it). The app never shows a saved copy as fresh, and arrival estimates are never
   cached: if the TTC can't answer, the app says so.

```bash
cd relay && npx wrangler deploy
```

Caching needs a custom domain. On `*.workers.dev` the relay still works, but every request goes
upstream. Set the route in `relay/wrangler.toml`, then point `FEED_BASE` in `src/config.js` at
`https://<your relay>/publicJSONFeed`.

## Data use

The app asks for new positions once per TTC update, about every 30 seconds, and stops while the
tab is hidden. Arrival estimates for the open stop add a few KB every 20 seconds.

| | Night (≈ 660 vehicles) | Weekday morning peak (≈ 1,500 vehicles) |
|---|---|---|
| Direct from the TTC | about 13 MB an hour | about 30 MB an hour |
| Through the relay | about 2 MB an hour | about 4 MB an hour |

The first visit also loads about 600 KB compressed: the page itself with the map library, fonts
and app (128 KB), the stop map (167 KB) and the route lines (300 KB, loaded after the map is
showing).

## Refresh the stop and route map

`stops.json` and `routes.json` are a snapshot of every route, stop and route line. Refresh it when the TTC changes service
(usually at each board period, about every six weeks):

```bash
npm run snapshot
```

It fetches each of the ~220 routes separately (four at a time) and simplifies the route lines to
within about 4 metres. No rebuild is needed afterwards: the pages load these files as they are.
If the snapshot is over 8 weeks old, both views say when it is from.

## Tests

```bash
npm test          # unit tests: parsing, ages, the store, arrivals, search, geometry, the relay
npm run test:e2e  # browser tests against a local fake feed, plus one smoke test on the live feed
npm run perf      # 1,600 vehicles on a 4× slowed CPU: is each frame's work within budget?
```

The browser tests and `perf` use Playwright with Chromium. The fake feed (`test/e2e/twin.mjs`)
behaves like the real one, so tests can make it fail, freeze or serve old data on demand.

`perf` budgets the work the app does in each frame (script, style and layout). It doesn't count
the canvas copy a GPU-less test browser does in software, which a real device's GPU skips. Its
frame-rate figures are for reference only, so check the wall screen itself before launch.

### Trying a fake feed in the browser

`?feed=<url>` points the app at another feed, for local testing. It works only when the app itself
is opened from `localhost` or `127.0.0.1`, so nobody can send a link that shows made-up vehicles.

## How ages are worked out

The TTC feed publishes positions in batches about every 30 seconds. For each vehicle it gives
`secsSinceReport`, counted from the moment the response was made. The app therefore dates each
position from when the response arrived on the device:
`reported at = received − secsSinceReport − X-Relay-Age`. It never compares the TTC's clock with
the device's.

- A response whose batch time hasn't moved on is the same batch again, and is not counted as
  news.
- If the freshest position on the map is over 90 seconds old, or three requests in a row fail, a
  banner says updates are late. It clears once positions are under 45 seconds old again.
- A vehicle that trails the rest of the fleet by 3 minutes or more is taken off the map. If the
  whole feed is late, nothing is removed; everything shows dashed under the banner.

## Code map

| File | What it does |
|---|---|
| `src/config.js` | Feed address, timings, home location, the localhost-only feed override |
| `src/parse.js` | Turns feed JSON into plain records; recognises the feed's error answers |
| `src/age.js` | How full a square is, when it goes dashed, when it's removed |
| `src/store.js` | Every vehicle and its age; whether updates are late; the slide between positions |
| `src/feed.js` | Requests, timeouts, retry timing, pausing when hidden |
| `src/predictions.js` | Arrival rows: joins each estimate to the vehicle it names |
| `src/network.js` | Stops and routes: nearest stop, search, route lines |
| `src/map.js` | Leaflet map, route lines, and the canvas that draws every square |
| `src/geo.js` | Distances, sunrise and sunset |
| `src/theme.js` | Day and night |
| `src/copy.js` | Every sentence the app shows |
| `src/ui.js` | Small shared pieces: the icons, the key, the banner |
| `src/view-stop.js`, `src/view-wall.js` | The two views |
| `src/pages/index.html`, `src/pages/wall.html` | Page templates; `npm run build` turns them into the published pages |
| `styles.css`, `vendor/` | Styles, Leaflet 1.9.4 and the fonts, all built into the pages |
| `relay/worker.js` | The optional relay |
| `tools/build.mjs` | Builds the self-contained `index.html` and `wall.html` |
| `tools/snapshot.mjs`, `tools/perf.mjs` | Map snapshot; performance check |
| `.github/workflows/pages.yml` | Test, rebuild and publish to GitHub Pages |

## Licences and credits

- Vehicle positions, arrival estimates and the stop and route map come from the TTC's public
  NextBus feed. This is not an official TTC app and is not endorsed by the TTC.
- Leaflet 1.9.4, BSD 2-Clause (`vendor/leaflet/LICENSE`). Built into the pages.
- Atkinson Hyperlegible Next and Mono, by the Braille Institute, SIL Open Font License 1.1
  (`vendor/fonts/OFL.txt`). Built into the pages.
