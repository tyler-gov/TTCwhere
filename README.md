# TTC Where

Toronto's buses and streetcars, live, with how recently each one checked in.
Not an official TTC app.

Every vehicle is a small square. It is full when the vehicle has just reported its position and
empties as that position gets older. At 90 seconds it becomes a dashed outline. Streetcars are red
and buses are ink, and a small arrow points the way each one is going. Zoomed in on a phone, each
vehicle also shows its route number. In the arrival list, the same idea is drawn as a bus or
streetcar that empties with age, and a clock marks times that are estimates. Arrival times always say which vehicle is coming and when it was last seen, so
an estimate never passes for a sighting.

The map is drawn like a Toronto street atlas: cream paper, yellow main streets, white side
streets, green parks and blue water, with a grid of 2 km squares lettered A–P down the left and
numbered 1–22 along the top. Every stop has a square reference (King and Spadina is L10), shown
beside its name and in search results, like an atlas index. The street names, parks and
landmarks come from OpenStreetMap (through OpenFreeMap, free and with no key), redrawn in this
style; see [Street map](#street-map). If the street map can't load, the app draws the TTC's own
route lines instead, and everything else works the same.

There are two views, one core:

- **`index.html`, the phone view.** It opens on the stop nearest you, or King and Spadina if you
  don't share your location. It shows the next arrivals and the squares coming towards you. You
  can search by stop name, stop number or route number. Deep links: `?stop=<id>`, `?route=<tag>`.
- **`wall.html`, the wall view.** The whole city on a lobby or office screen, read from across the
  room, with a clock, how many vehicles are on the road and how fresh their positions are. The map
  is north-up, like an atlas page. Without a street map, `?tilt=true` turns the route lines 17° so
  the streets run square to the screen ("Toronto north"). The screen stays awake and the page
  reloads itself at 04:00.

Both views follow Toronto's sunrise and sunset: a light map by day, dark at night. Add
`?theme=day` or `?theme=night` to fix one (for example, on a screen in a room with no windows).

## Run it

The published site is six files at the top of the project: `index.html`, `wall.html`,
`stops.json`, `routes.json`, `street-map.js` and `street-map-worker.js`. Each page is
self-contained (map library, fonts, styles and app inside it); the two `street-map` files add the
street map once the page is showing. They run from any static file server. This one needs
Python 3:

```bash
npm start
```

Then open http://localhost:8080/ (phone) or http://localhost:8080/wall.html (wall).

After changing the source (`src/`, `styles.css`, the page templates in `src/pages/`), rebuild the
pages and the street-map files. The build needs Node 20 or newer:

```bash
npm install
npm run build
```

## Deploy

The app reads the TTC's public NextBus feed directly from the browser. That works because the
feed allows any website to read it, so the app needs no server of its own. The relay below is
optional.

To publish, put these six files at the top level of any static host: `index.html`, `wall.html`,
`stops.json`, `routes.json`, `street-map.js` and `street-map-worker.js`. No folders are needed.
Use a host that compresses files (most do): the six come to about 4.5 MB raw and 1.3 MB
compressed.

### GitHub Pages

Either way below works. The six site files must be at the top level of the repository, not
inside a folder.

- **Simplest:** Settings → Pages → Build and deployment → Source: **Deploy from a branch**,
  branch `main`, folder `/ (root)`, then Save.
- **With tests:** Source: **GitHub Actions**. The workflow in `.github/workflows/pages.yml`
  publishes on every push to `main`. If the source folders are in the repository, it runs the
  unit tests and rebuilds the pages first, and publishes nothing if a test fails.

The site appears at `https://<user>.github.io/<repo>/` (phone) and
`https://<user>.github.io/<repo>/wall.html` (wall), usually within a couple of minutes of a
change. If a page can't load something, it says which file on screen.

### Street map

The street map needs no key and no account. It is drawn in the browser from
[OpenFreeMap](https://openfreemap.org/)'s vector tiles of [OpenStreetMap](https://www.openstreetmap.org/)
data (OpenMapTiles schema), with the atlas colours and type from `src/osm-style.js`. OpenFreeMap
is free, has no usage limits and allows commercial use; it asks that the map shows its credit,
which the app does at the bottom right: "OpenFreeMap © OpenMapTiles Data from OpenStreetMap".

The map library that draws it (MapLibre GL JS, about 490 KB compressed with its helper) lives in
`street-map.js` and `street-map-worker.js`, and loads only after the arrival times and vehicles
are on screen, so nobody waits for street names to see when their bus is coming. It needs WebGL,
which every current phone and browser has. If WebGL is missing, the two files aren't on the
site, or OpenFreeMap can't be reached, the app quietly keeps the route-line map.

#### Optional: Google's map instead

The app can use Google's Map Tiles API in the same atlas style instead of OpenStreetMap. This
needs a Google key with billing, and is only worth it if you prefer Google's map data.

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (or pick
   one) and attach a billing account. Google requires billing even for free use.
2. Enable the **Map Tiles API** for the project.
3. Create an API key (APIs & Services → Credentials → Create credentials → API key).
4. Restrict the key, so nobody else can spend it:
   - Application restrictions → **Websites**: add `https://<user>.github.io/*` (and
     `http://localhost:8080/*` if you test locally).
   - API restrictions → **Restrict key** → Map Tiles API only.
   - Optionally, under Map Tiles API → Quotas, lower "Tile requests per day" to a cap you're
     comfortable with.
5. Make a file named `settings.json` beside `index.html` (copy `settings.example.json`) with:

   ```json
   { "googleMapsKey": "your key here" }
   ```

   and upload it with the other site files. The page reads it on load; no rebuild is needed.

The key is visible to anyone who opens the site; that is normal for a browser key, and the
website and API restrictions above are what protect it. GitHub may email you that it found a
Google API key in the repository. For this key, restricted as above, that is expected.

**Cost.** Google's 2D map tiles are free up to 100,000 tiles a month, then US$0.60 per 1,000
(prices as of December 2026; check Google's Maps Platform pricing page). Opening the phone view
loads about 25 tiles on a phone and 70 on a laptop, and moving around loads more. A wall screen
loads about 15 large tiles at sunrise and again at sunset (night is a second style), and again
at its nightly reload if the browser's copies have expired.
Browsers cache tiles as Google allows, so returning visitors load fewer.

**What the app does to follow Google's terms:** it shows the Google Maps logo, unaltered, at the
bottom right of the map, with Google's data credit for the area in view; the TTC data credit and
the design credit are kept separate from it; it starts one tile session per style and reuses it
until about a day before it ends (sessions last about two weeks); and it stores no tiles itself.

If Google refuses the key, or its tiles keep failing, the app switches to the OpenStreetMap
street map, and to the route-line map if that can't load either.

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
tab is hidden. About half the time the TTC publishes an update in pieces over a second or two; the
app then looks once more 2.5 seconds later so every vehicle moves in the same update. Arrival
estimates for the open stop add a few KB every 20 seconds.

| | Night (≈ 660 vehicles) | Weekday morning peak (≈ 1,500 vehicles) |
|---|---|---|
| Direct from the TTC | about 20 MB an hour | about 45 MB an hour |
| Through the relay | about 3 MB an hour | about 6 MB an hour |

The first visit also loads about 1.1 MB compressed: the page itself with the map library, fonts
and app (150 KB), the stop map (170 KB), the route lines (310 KB) and the street-map library
(490 KB). The route lines and street-map library load after the map is showing. Browsers keep
them, so later visits load only the street tiles for the area in view (typically 100–300 KB).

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
npm test          # unit tests: parsing, ages, the store, arrivals, search, geometry, the relay, street maps, grid
npm run test:e2e  # browser tests against a local fake feed, plus one smoke test on the live feed
npm run perf      # 1,600 vehicles on a 4× slowed CPU: is each frame's work within budget?
```

The browser tests and `perf` use Playwright with Chromium. The fake feed (`test/e2e/twin.mjs`)
behaves like the real one, so tests can make it fail, freeze or serve old data on demand.

`perf` budgets the work the app does in each frame (script, style and layout). It doesn't count
the canvas copy a GPU-less test browser does in software, which a real device's GPU skips. Its
frame-rate figures are for reference only, so check the wall screen itself before launch.
`perf` checks the budget with the street map off, so it measures the app's own work;
`node tools/perf.mjs --street-map` repeats it with the OpenStreetMap street map, for reference
(this test browser draws WebGL in software, so the street map's numbers there are far above a
real phone's). Check dragging the map on a real phone.

### Trying a fake feed in the browser

`?feed=<url>` points the app at another feed, for local testing. It works only when the app itself
is opened from `localhost` or `127.0.0.1`, so nobody can send a link that shows made-up vehicles.
`?osm=<url>` and `?tiles=<url>` do the same for the street map: the browser tests point them at
stand-ins for OpenFreeMap and for Google's tile server.

## How ages are worked out

The TTC feed publishes positions in batches about every 30 seconds. For each vehicle it gives
`secsSinceReport`, counted from the moment the response was made. The app therefore dates each
position from when the response arrived on the device:
`reported at = received − secsSinceReport − X-Relay-Age`. It never compares the TTC's clock with
the device's.

- Each bus and streetcar sends its position every 30 seconds, so that is the fastest a vehicle
  can move on the map with real data. Between two positions it slides for under a second.
- A response whose batch time hasn't moved on is the same batch again, and is not counted as
  news.
- If a response moved fewer than 85% of the vehicles on the map on to a newer position, it caught
  the first piece of an update: the app looks again 2.5 seconds later, at most twice per update.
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
| `src/map.js` | Leaflet map, route lines, the atlas grid and its rails, and the canvas that draws every square |
| `src/street-map.js` | The OpenStreetMap street map (built into `street-map.js`): MapLibre under the Leaflet map, loaded after the page shows |
| `src/osm-style.js` | The street atlas style for OpenStreetMap, day and night, and its credit |
| `src/basemap.js` | Where the street map comes from: OpenFreeMap by default; Google's tiles if `settings.json` holds a key (sessions, logo and credit, fallback) |
| `src/atlas-style.js` | The street atlas colours for Google's map, day and night |
| `src/atlas.js` | The grid: square references ("L10") and where the rail labels go |
| `src/google-logo.js` | Google's official Maps logo (outlined), required beside its tiles |
| `src/geo.js` | Distances, sunrise and sunset |
| `src/theme.js` | Day and night |
| `src/copy.js` | Every sentence the app shows |
| `src/ui.js` | Small shared pieces: the icons, the key, the banner |
| `src/view-stop.js`, `src/view-wall.js` | The two views |
| `src/pages/template-index.html`, `src/pages/template-wall.html` | Page templates; `npm run build` turns them into the published `index.html` and `wall.html` |
| `styles.css`, `vendor/` | Styles, Leaflet 1.9.4 and the fonts, all built into the pages; MapLibre's licences |
| `src/leaflet-global.js` | Lets the street-map file use the Leaflet already in the page |
| `relay/worker.js` | The optional relay |
| `tools/build.mjs` | Builds the self-contained `index.html` and `wall.html`, and the two street-map files |
| `tools/snapshot.mjs`, `tools/perf.mjs` | Map snapshot; performance check |
| `.github/workflows/pages.yml` | Test, rebuild and publish the six site files to GitHub Pages (with `settings.json` if present) |

## Licences and credits

- Vehicle positions, arrival estimates and the stop and route map come from the TTC's public
  NextBus feed. This is not an official TTC app and is not endorsed by the TTC.
- Leaflet 1.9.4, BSD 2-Clause (`vendor/leaflet/LICENSE`). Built into the pages.
- Street map: map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
  (Open Database License), vector tiles by [OpenFreeMap](https://openfreemap.org/) in the
  [OpenMapTiles](https://openmaptiles.org/) schema, restyled as a street atlas.
- MapLibre GL JS 6.22, BSD 3-Clause (`vendor/maplibre/LICENSE-maplibre-gl.txt`), and
  maplibre-gl-leaflet 0.1.4, ISC (`vendor/maplibre/LICENSE-maplibre-gl-leaflet.txt`). Built
  into `street-map.js` and `street-map-worker.js`.
- Optional Google street map: Google Maps, through the Map Tiles API. Map data and the Google Maps
  logo belong to Google and are shown under its terms.
- Overpass and Overpass Mono, by the Overpass Project Authors, SIL Open Font License 1.1
  (`vendor/fonts/OFL-overpass.txt`). Built into the pages.
