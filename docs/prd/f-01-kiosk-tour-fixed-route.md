# Kiosk tour with a fixed route: Sub PRD

**Feature ID:** F-01
**Main PRD:** [Main PRD §8, F-01](main-prd.md#8-feature-index)
**Last updated:** 2026-11-28
**Code read at:** `MogliCodes/beerpong` @ `main` `de705d8`, 2026-11-28

**Related documents:**
- Dennis' single-file tour draft (not in the repo): reference for flow and texts (stations, distance, "Wir sind da", result, tally, "Runde ist bestellt").
- [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/)

---

## 1. Management Summary

A group of friends starts a kiosk tour in the app. The app shows three kiosks
in Cologne on a map, tells everyone how far the next one is, and notices when
the group gets there. Then everyone plays a round of beer pong on their own
phone, and whoever hits least buys the round.

**This feature enables users to:**
- start a tour together with their friends' phones
- see the route and the distance to the next kiosk on a map
- get a notification on arrival and play the game of that kiosk
- see at the end who bought how many rounds
- play the whole tour at a desk with a test button that pretends they arrived

---

## 2. Context and Current State

**Parent feature:** [Main PRD §8, F-01](main-prd.md#8-feature-index), kiosk tour with one built-in route.
**Contributes to goals:** G-1, G-2, G-3, G-4
**Depends on:** none
**Required before:** F-02, F-03

### Current state (as-is)

- A room is a duel with exactly two players: the host rejects a third
  (`menu.js:94`) and only starts with two (`menu.js:193`).
- The round model is generic: every player gets `throws/hits/done`
  (`menu.js:169-176`), phones report `progress` and `done` (`menu.js:195-202`).
- The result picks the loser between two players only (`menu.js:396-399`).
- No location, map or notification code exists. The service worker only
  serves same-origin files (`sw.js:22`).
- `throw.js` exposes `Game.start({limit,onUpdate,onDone})`, `Game.stop`,
  `Game.setInfo`, `Game.onAbort` (`throw.js:130`, `throw.js:175-180`).

---

## 3. Goals and Scope

### 3.1 Goals

| ID | Goal | Main PRD goal |
|----|------|---------------|
| G-1 | Two to eight players finish a three-kiosk tour with one result per kiosk and a final tally. | G-1 |
| G-2 | Being within the arrival radius of the next kiosk starts the game there without a manual step. | G-2 |
| G-3 | With debug mode on (default for now, D-13) the full tour runs in two browser tabs at a desk. | G-3 |
| G-4 | The route is one data file; each station names its game. | G-4 |

### 3.2 In scope

- Start screen: new card "Büdchentour" next to the duel.
- Tour room: same code/QR join as the duel, two to eight players.
- Route data file with three stations (name, lat, lng, game = `beerpong`).
- Tour screen: station x of 3, name, OSM map with all stations, own position, distance.
- Arrival detection by location (radius 40 m), reported to the host.
- Host fallback button "Wir sind da, Spiel starten".
- Local notification plus vibration on arrival.
- Beer pong round for all players at the station, result with loser, "Runde ist bestellt".
- Tally (rounds bought per player) and end screen with history.
- Debug mode, on by default for now (D-13), off with `?debug=0`: button "Ankunft vortäuschen".
- Vendored map library (Leaflet) with its license.

### 3.3 Out of scope (non-goals)

- **No other minigames.** Only the `game` field exists; F-02 adds games.
- **No route editor or route choice.** F-03.
- **No push from a server.** No server exists (Main PRD §5); see D-05.
- **No walking directions.** The map draws straight lines between kiosks.
- **No joker** (the draft's "pass the bill once"). Can come later.
- **No location tracking in the background** with the app closed. Browsers do not allow it.

---

## 4. Guardrails

- ✅ **Must:** the duel keeps working unchanged: two players, same texts, same result screen.
- ✅ **Must:** route data lives in its own file, the tour flow reads it and never names a kiosk.
- ✅ **Must:** OSM attribution "© OpenStreetMap-Mitwirkende" visible on every map.
- ⛔ **Must not:** change throw feel, input or physics in `throw.js`.
- ⛔ **Must not:** cache or prefetch map tiles in the service worker.
- ⛔ **Must not:** send the player's position to any server. Positions stay on the phone; only "arrived at station n" goes to the host.
- 🛑 **Stop and ask when:** D-08 (group size) or D-05 (notification meaning) are rejected in review, or when making the room hold more than two players needs a change in the network layer (`menu.js:27-156`) beyond the player limit.

---

## 5. Affected Files

| Path | Change |
|------|--------|
| `menu.js` | Room gets `mode` (`duel`/`tour`); player limit by mode; tour actions in `hostAct`; tour screens in `render`. |
| `route.js` (new) | The fixed route as data. |
| `tour.js` (new) | Location watch, distance, arrival check, map, notification, debug fake position. |
| `vendor/leaflet.js`, `vendor/leaflet.css`, `vendor/leaflet.LICENSE` (new) | Map library 1.9.4. |
| `index.html` | Styles for map and tour screens, Leaflet CSS and script. |
| `sw.js` | Add Leaflet files to the cached shell, bump cache name. |
| `.github/workflows/pages.yml` | Nothing expected (copies `vendor/` already). |
| `scripts/tour-walk.mjs` (new) | Headless walkthrough of §8.2. Not deployed. |
| `scan.js` (new) | In-app QR scanner (D-15): camera overlay, decoding, accepts only this app's codes. |
| `vendor/jsqr.min.js`, `vendor/jsqr.LICENSE` (new) | QR decoder jsQR 1.4.0 (Apache-2.0), loaded on first scan. |
| `scripts/qr-scan.mjs` (new) | Headless check of AC-15 with a fake camera. Not deployed. |
| `scripts/name-prompt.mjs` (new) | Headless check of AC-16: name screen, reload, change, join link without a name. Not deployed. |
| `build.sh`, `sw.js`, `menu.js`, `.github/workflows/pages.yml` | Self update (D-16): version id per build, `version.json`, cache name per version, reload on the start screen. |
| `scripts/auto-update.mjs` (new) | Headless check of AC-17 against a server that caches like GitHub Pages. Not deployed. |

---

## 6. Personas in Scope

- **Group of friends:** see where to go next, play at each kiosk, see who pays.
- **Tour host:** starts the tour, has the fallback button, confirms the round is ordered.

---

## 7. Functional Specification

### 7.1 Feature overview

The host starts a tour room and friends join by code or QR. The host starts
the tour; every phone shows the map and the distance to the next kiosk.
When any phone is within 40 m, it tells the host, the host starts the game at
that station for everyone, and each phone shows a notification. After all
have thrown, the loser buys, the host or loser confirms the order, and the
tour moves on until the last kiosk.

### 7.2 Flows

#### Flow 1: tour from start to end

**Trigger:** host taps "Büdchentour starten" on the start screen.
**Actor:** tour host, group of friends

1. Host gets a room code and QR (same as the duel lobby). Lobby shows the route (three stations) and the players (x/8).
2. Friends join. Host taps "Tour starten" (enabled with 2 or more players online).
3. Each phone asks for location and, by the same tap, for notification permission.
4. Tour screen: "Station 1 von 3", kiosk name, game badge "🏓 Beerpong", map, distance ("Noch 850 m").
5. A phone gets within 40 m. It reports arrival to the host. The host starts the round.
6. Every phone shows a notification "Ihr seid am Jazz Kiosk. Beerpong startet!", vibrates, and opens the game.
7. Everyone throws six times. Result screen: ranking by hits, "<Name> gibt einen aus!".
8. Host or loser taps "Runde ist bestellt ✔". Tally +1 for the loser. Next station.
9. After station 3: end screen "Tour vorbei!" with tally, most generous player, history per kiosk.

**End state:** every phone shows the same end screen; host can restart the same route or go back to the lobby.

#### Flow 2: no location (denied, indoors, no fix)

**Trigger / condition:** location denied or not available.

1. Distance box says "Standort nicht verfügbar. Startet, wenn ihr da seid."
2. Host uses "Wir sind da, Spiel starten".

**End state / user feedback:** tour continues as in Flow 1 step 6.

#### Flow 3: desk test with debug mode

**Trigger / condition:** debug mode is on: by default for now (D-13), unless the URL contains `debug=0`.

1. Tour screen shows an extra button "🐞 Ankunft vortäuschen".
2. Tapping it sets this phone's position to the next station's coordinates.
3. The normal arrival check fires (same path as real location), Flow 1 continues at step 5.

**End state / user feedback:** the tour can be played to the end in two tabs (`?net=bc&dev=a`, `?net=bc&dev=b`).

#### Flow 4: player drops out during a round

**Trigger / condition:** a player is offline or gives up during the round.

1. Giving up counts hits so far (as in the duel, `menu.js:302-307`).
2. Host has "Jetzt auswerten" (as in the duel, `menu.js:203`); missing players count with their current hits.

### 7.3 Business rules

| ID | Rule | Example | Source |
|----|------|---------|--------|
| BR-01 | A tour room holds 2 to 8 players; the duel stays at exactly 2. | 9th phone sees "Raum ist voll". | D-08, `menu.js:94` |
| BR-02 | Arrival when the distance to the next station is at most 40 m. | 38 m → arrival, 45 m → "Noch 45 m". | D-03, draft |
| BR-03 | Arrival counts once per station; later reports for the same station are ignored. | Two phones arrive at once → one round. | D-04 |
| BR-04 | Every player throws 6 times; fewest hits buys the round. | 4, 2, 2 hits → one of the two with 2. | D-09, `menu.js:7` |
| BR-05 | Tie at the bottom: the loser is drawn at random among the tied, the result says so. | "Gleichstand ganz unten, der Kronkorken hat entschieden." | D-09, draft |
| BR-06 | Only host or loser confirms "Runde ist bestellt"; that adds 1 to the loser's tally and advances. | | D-10, draft |
| BR-07 | Stations are played in route order; there is no skipping except "Tour beenden" by the host. | | D-11 |
| BR-08 | Players can join at any time and start with tally 0. Who joins during a round waits and plays from the next station. | | D-12 |
| BR-09 | The game at a station comes from the station's `game` field; today only `beerpong` exists. | | D-02 |

---

## 8. Acceptance Criteria and Verification

### 8.1 Acceptance criteria

| ID | Criterion | Given / When / Then | Priority |
|----|-----------|---------------------|----------|
| AC-01 | Tour entry | **Given** the start screen **When** I tap "Büdchentour starten" **Then** a tour lobby with code, QR, the three stations and "Spieler (1/8)" appears. | Must |
| AC-02 | More than two join | **Given** a tour lobby **When** a 2nd and 3rd phone join **Then** all three appear, and "Tour starten" is enabled. | Must |
| AC-03 | Duel unchanged | **Given** a duel room with two players **Then** a duel plays to the result as before. **When** a third joins **Then** the room offers a beer pong round for all (changed by F-05 D-20; before F-05 the third saw "schon voll"). | Must |
| AC-04 | Map | **Given** the tour screen **Then** a map shows three numbered stations, the next one highlighted, and the text "© OpenStreetMap-Mitwirkende". | Must |
| AC-05 | Distance | **Given** a position 500 m from the next station **Then** the screen says "Noch 500 m" (±5 m). | Must |
| AC-06 | Arrival starts the round | **Given** the tour screen **When** one phone's position is within 40 m **Then** every phone enters the beer pong game of that station. | Must |
| AC-07 | Notification | **Given** notification permission granted **When** arrival is detected **Then** each phone shows a system notification with the kiosk name. **Given** permission denied **Then** an in-app banner shows instead and nothing errors. | Must |
| AC-08 | Debug button | **Given** no `debug` parameter **Then** "Ankunft vortäuschen" is visible (D-13); **Given** `?debug=0` **Then** it is not in the page. | Must |
| AC-09 | Result for n players | **Given** three players with 4, 2, 1 hits **Then** the player with 1 hit "gibt einen aus" and the ranking shows all three. | Must |
| AC-10 | Tally and next station | **When** host taps "Runde ist bestellt ✔" **Then** the loser's tally is 1 and the screen shows "Station 2 von 3". | Must |
| AC-11 | End screen | **Given** station 3 is confirmed **Then** every phone shows "Tour vorbei!" with tally and a history of three entries. | Must |
| AC-12 | Fallback button | **Given** location unavailable **When** host taps "Wir sind da, Spiel starten" **Then** the round starts as in AC-06. | Must |
| AC-13 | Route as data | **Given** `route.js` **When** a 4th station is added there **Then** the tour shows "von 4" with no other code change. | Must |
| AC-14 | Desk walkthrough | Two tabs with `?net=bc` play all three stations to the end screen with no console errors. | Must |
| AC-15 | Join by in-app scan | **Given** the start screen over HTTPS **When** the guest taps "QR-Code scannen" and films the QR code of a host's lobby (duel or tour) **Then** the guest is in that room without the page navigating, and the camera is off. **Given** a QR code of another site **Then** "Das ist kein Code dieser App" shows and nothing is joined. **Given** the camera is denied **Then** a message under the button says so and the code field still works. **Given** plain http **Then** no scan button, a note says why. | Must |
| AC-16 | Name asked once | **Given** no saved name **When** the app opens **Then** only the name screen shows (field, "Speichern"), no menu. **Given** a blank name **Then** "Bitte gib einen Namen ein" and nothing is saved. **When** a name is saved **Then** it is trimmed (inner runs of spaces become one, at most 16 characters), the menu shows "Du spielst als <name>" with "Ändern", and after a reload, a room, a tour or "Verlassen" it is still there without typing. **Given** "Ändern" **Then** the field is prefilled, "Abbrechen" keeps the old name. **Given** a join link `?r=CODE` and no saved name **Then** the name screen names the room, and "Speichern und beitreten" lands in the room with no further tap. Each `?dev=` profile keeps its own name. | Must |
| AC-17 | App loads new versions by itself | **Given** the app is open on the start screen **When** a newer version is published and the app is opened or comes back to the front **Then** it reloads once and the start screen shows the new version id at the bottom. **Given** a room, lobby, tour, running game, the scanner, the name screen, a focused text field or a typed room code **Then** nothing reloads; in a room a note says a new version is ready; back on the start screen (or out of the field) it loads. **Given** the server announces a version the reload does not bring **Then** no second reload for 15 minutes. **Given** no network **Then** no error, no reload, the stored version runs. **Given** file:// or plain http **Then** nothing breaks. | Must |

### 8.2 Verification

The project has no test suite and no lint. Verification is the build plus a
scripted headless browser walk.

```bash
./build.sh
python3 -m http.server 8124 &   # not 8123, that one belongs to the dispatcher
# (new) three phones as three pages of one browser context, phone viewport, a stand-in
# for navigator.geolocation per page; walks AC-01..AC-12, AC-14 and the duel (AC-03),
# screenshots to shots/, exit code 1 on a failed check or a console error.
# Needs playwright 1.56.1 installed somewhere and its full Chromium.
PLAYWRIGHT=<path>/node_modules/playwright/index.mjs node scripts/tour-walk.mjs http://localhost:8124/
```

```bash
# AC-15: fake camera in Chromium plays a JPEG of a QR code. Second argument: the same
# server over the LAN address, for the plain-http case.
PLAYWRIGHT=<path>/node_modules/playwright/index.mjs node scripts/qr-scan.mjs http://localhost:8124/ http://<lan-ip>:8124/
```

A fake camera is not an iPhone: AC-15 on a real iPhone home screen app is checked by hand.

```bash
# AC-16: name screen, blank refused, trim, reload, change and cancel, join link without a name.
PLAYWRIGHT=<path>/node_modules/playwright/index.mjs node scripts/name-prompt.mjs http://localhost:8124/
```

That the name survives closing the iPhone home screen app is checked by hand.
# AC-17: builds the site six times with different version ids, serves them on its own port
# with max-age=600 and ETag like GitHub Pages, swaps the version while a phone page is open.
# Needs esbuild like build.sh; leaves app.bundle.js and version.json rebuilt for HEAD.
PLAYWRIGHT=<path>/node_modules/playwright/index.mjs node scripts/auto-update.mjs [port, default 8127]
```

A headless Chromium is not an iPhone: AC-17 in the home screen app on a real iPhone is checked by hand.

AC-13 is checked by hand: add a fourth station to `route.js` in a copy, build, and see
"4 Kioske" on the start screen and "Station 1 von 4" on the tour screen.

- [ ] Every command above ran and passed
- [ ] Every AC-XX in §8.1 is demonstrably met (screenshots looked at)
- [ ] No changes outside §5 without a stated reason

---

## 9. UX / Design Requirements

**Wireframes / mockups:** not yet available. Follow the existing look (`index.html`: dark brown, amber, Bungee, round cards) and the texts of the draft.

**Key UX principles:**
- One screen per tour state: lobby, on the way, playing, result, end.
- The distance is the biggest element on the "on the way" screen.
- The map is a card, about 260 px high, no full-screen map.

**Responsive behaviour:** phone portrait first; max width 520 px as today.

**Error states to design:**
- location denied / no fix
- notifications denied or not supported
- map tiles do not load (offline): card shows "Karte offline", distance still works

---

## 10. Technical Requirements

### 10.1 Data

| Entity | Key attributes | Notes |
|--------|----------------|-------|
| Route | `id`, `name`, `stations[]` | `route.js`, built in |
| Station | `id`, `name`, `lat`, `lng`, `game` | `game: 'beerpong'` |
| Room state `G` | adds `mode`, `route`, `cur`, `tally{dev:n}`, `log[]`, `pending` | stored by host in `localStorage` like today (`menu.js:168`) |

### 10.2 Integration points

| System | Direction | Purpose | Notes |
|--------|-----------|---------|-------|
| OpenFreeMap `tiles.openfreemap.org` | inbound | vector tiles, fonts for street names (D-14) | attribution, browser cache only |
| OSM tile server `tile.openstreetmap.org` | inbound | map tiles, only without WebGL | attribution, no bulk loading, browser cache only |
| Browser Geolocation API | inbound | own position | only while the app is open and visible |
| Notifications API via service worker | outbound | arrival notice | `registration.showNotification`; needs permission |
| Camera via `getUserMedia` | inbound | in-app QR scan (D-15) | HTTPS only; iPhone home screen app asks again per app start; released on hit, cancel, or app to background |

### 10.3 Security and permissions

| Action | Permitted for | Notes |
|--------|---------------|-------|
| start tour, fallback arrival, end tour | host | |
| report arrival | any player | host checks station index (BR-03) |
| confirm "Runde ist bestellt" | host, loser | BR-06 |

### 10.4 Performance and other non-functional requirements

Map tiles are the one runtime load from a third party (Main PRD §5 exception).

### 10.5 Risks and rollback

| Risk | Mitigation / rollback |
|------|-----------------------|
| iPhone shows no notification outside the home screen app | in-app banner and vibration always; documented in D-05 |
| GPS jumps near tall buildings | 40 m radius plus host fallback button |
| Bigger rooms break the duel | duel limit unchanged by mode, AC-03 |
| Rollback | revert the merge commit; duel code paths unchanged |

---

## 11. Work Breakdown

| Unit | Delivers | Covers | Depends on |
|------|----------|--------|------------|
| W-01 | Room `mode`, tour lobby, player limit by mode, route data file | AC-01, AC-02, AC-03, AC-13 | none |
| W-02 | Location watch, distance, arrival report, fallback button, debug button | AC-05, AC-06, AC-08, AC-12 | W-01 |
| W-03 | Leaflet vendored, map card with stations and own position | AC-04 | W-02 |
| W-04 | Round for n players, result, tally, next station, end screen | AC-09, AC-10, AC-11 | W-02 |
| W-05 | Notification permission and arrival notice, in-app banner fallback | AC-07 | W-02 |
| W-06 | Headless two-tab walkthrough with screenshots | AC-14 | W-01..W-05 |

---

## 12. Open Questions and Decisions

### Decisions

| ID | Decision | Date | Rationale |
|----|----------|------|-----------|
| D-01 | Station 1 is named "Jazz Kiosk". | 2026-11-28 | Assumption: "Jazz Kiok" in the brief read as a typo. |
| D-02 | Route is a data file `route.js`; each station has `game`, today always `beerpong`. | 2026-11-28 | Main PRD D-02, brief. |
| D-03 | Arrival radius 40 m. | 2026-11-28 | Value of the draft; phone GPS in a city is often 10 to 30 m off. |
| D-04 | Every phone measures its own distance; the first one inside the radius reports to the host, the host starts the round for all. | 2026-11-28 | The group walks together; one good GPS fix is enough. Assumption. |
| D-05 | "Push notification" means a local notification shown by the app on arrival, plus vibration, plus an in-app banner. No push from a server. Works only while the app is open. iPhone: only from the home screen app (iOS 16.4 or later), permission asked by a tap. Android: also in the browser. | 2026-11-28 | No own server (Main PRD §5); web pages cannot read the location in the background. Confirmed by Dennis 2026-11-28. |
| D-06 | Debug mode switched by URL (see D-13 for the default); fake arrival goes through the same arrival check as real GPS. | 2026-11-28 | Tests the real path, not a shortcut. |
| D-07 | Map: Leaflet 1.9.4 vendored, OSM standard tiles, straight lines between stations. | 2026-11-28 | Small, BSD license, no build step; routing would need a third-party service. |
| D-08 | A tour has 2 to 8 players, each on their own phone. | 2026-11-28 | Confirmed by Dennis 2026-11-28. |
| D-09 | Beer pong with more than two: everyone 6 throws, fewest hits buys, random draw among tied losers. | 2026-11-28 | Extends `menu.js:396-399`; tie rule from the draft. |
| D-10 | Host or loser confirms "Runde ist bestellt"; tally counts rounds bought. | 2026-11-28 | Draft. |
| D-11 | Stations in fixed order, host can end the tour early. | 2026-11-28 | Draft. |
| D-12 | Join at any time; a round in progress keeps the players it started with. | 2026-11-28 | Friends arrive late on a tour. Changed during implementation: refusing a join mid-round would need a retry the PeerJS guest does not do. |
| D-13 | Debug mode is on by default for now, `?debug=0` turns it off. To be removed later. | 2026-11-29 | Dennis: "baue bitte immer den debug zustand ein. den bauen wir später wieder aus". |
| D-14 | Map style: OpenStreetMap data as vector tiles from OpenFreeMap (`tiles.openfreemap.org`, no key, no registration), drawn with MapLibre GL 5.24.1 inside Leaflet (plugin `@maplibre/maplibre-gl-leaflet` 0.1.4), both vendored. Own style in `map-style.js` in the app's brown and amber: water, parks, buildings, streets, street names; no POI symbols, no place names, no railways. Attribution "OpenFreeMap © OpenMapTiles © OpenStreetMap-Mitwirkende". Own position is a pulsing blue dot. Without WebGL the OSM standard tiles stay as fallback. Supersedes the tile part of D-07. | 2026-11-28 | Dennis asked for a reduced map in matching colours (T-09). A colour filter over OSM standard tiles keeps every symbol and label. CARTO basemaps now return an "API KEY REQUIRED" tile without a key (checked 2026-11-28); Stadia and MapTiler need an account. OpenFreeMap is free without key or limits, serves OSM data and lets the app choose every layer. |
| D-15 | Join by scanning the host's QR code inside the app. A QR code scanned with the iPhone camera app always opens in Safari, never in the home screen app, and a web page cannot force that. The scanner accepts only this app's address with `?r=CODE` or a bare four-character code, extracts the code and joins; the address is never opened. Decoder: jsQR 1.4.0 vendored (Apache-2.0, 131 KB minified, 47 KB gzip), because Safari has no `BarcodeDetector`. Over plain http the button is hidden and a note says why. Scanning with the camera app keeps working as before. | 2026-11-28 | Dennis 2026-11-28 (T-11): "Ja, scanner in app". |
| D-16 | The app updates itself. `build.sh` stamps a version id (short commit hash plus commit time in UTC, `VERSION` from the environment overrides, `local-<time>` without git) into the bundle, a `version.json`, the service worker's cache name and the bundle URL (`app.bundle.js?v=`). The app fetches `version.json` with `no-store` and a unique query at start, on `visibilitychange` to visible and on `pageshow` from the page cache. A different id reloads the page only on the start screen with no text field focused, no typed room code waiting, the scanner closed and the name screen (D-17) not showing; elsewhere a note in the room's top bar waits until the player is back on the start screen. Before the reload the app lets the new service worker install and take over (at most 8 s). The service worker fetches every request with `cache: 'no-cache'` (also the preloaded files), so the 10-minute HTTP cache of GitHub Pages cannot hide a new version; `version.json` is never cached. One reload attempt per announced id, another after 15 minutes. Cache names are no longer bumped by hand. | 2026-11-29 | Dennis (T-13): "kann man in der pwa einabeun, dass er automatisch neue feautre nachlädt?", chose "automatisch im Menü" over "nur Hinweis". Phones installed before this change run a worker without the check: they get it on their next start, the automatic reload works from the start after that. |
| D-17 | The player's name is asked once and kept. Without a saved name the app shows only a name screen with a "Speichern" button; the menu follows after saving. The name is written to `localStorage` (key `name`, per `?dev=` profile as before) only on "Speichern", no longer on every keystroke. The menu shows the name in one line with "Ändern" instead of a full field. A join link `?r=CODE` opened without a name asks the name first and then joins straight away. Storage stays per browser: Safari and the home screen app on the iPhone, and every address (public site, LAN test server, file), each keep their own name, and deleting the home screen icon deletes its storage; the app cannot share a name across them. | 2026-11-29 | Dennis (T-16): "baue ein, dass der name abgefragt wird, man ihn speichern kann und er im locale storage bleibt". Reproduced against the public site on 2026-11-29: the old code kept the name over reload, room, tour, leave and join link; no code path cleared it. The loss Dennis saw in the home screen app is most likely a new storage (icon removed and added again, or installed from another address), which a web page cannot prevent; asking once with an explicit save makes it a single tap. |

### Open questions

None blocking. Checks only possible on a real phone at a real kiosk are listed in the implementation report, not here.

---

## 13. Changelog

| Version | Date | Author | Change |
|---------|------|--------|--------|
| 0.8 | 2026-11-29 | MogliCodes | AC-03 follows F-05 D-20: a third phone joins a room, beer pong with three is a round for all. |
| 0.7 | 2026-11-29 | MogliCodes | D-16 and AC-17: the app loads new versions by itself (T-13). §5, §8.2 extended. |
| 0.6 | 2026-11-29 | MogliCodes | D-17 and AC-16: name asked once and kept (T-16). §5, §8.2 extended. |
| 0.5 | 2026-11-29 | MogliCodes | D-15 and AC-15: in-app QR scanner (T-11). §5, §8.2, §10.2 extended. |
| 0.4 | 2026-11-29 | MogliCodes | D-14: reduced map style from OpenFreeMap, pulsing own position (T-09). |
| 0.3 | 2026-11-29 | MogliCodes | D-13: debug mode on by default. AC-08 and Flow 3 follow. |
| 0.2 | 2026-11-28 | MogliCodes | D-05, D-08 confirmed by Dennis. BR-08 and D-12 changed during implementation. §8.2 names the real test script. |
| 0.1 | 2026-11-28 | MogliCodes | Initial version, derived from Dennis' brief T-07, `menu.js`, `throw.js`, `sw.js`, `index.html`, the single-file tour draft. |
