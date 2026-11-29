# Beerpong Duell: Main PRD

**Last updated:** 2026-11-29
**Author:** MogliCodes
**Code read at:** `MogliCodes/beerpong` @ `main` `de705d8`, 2026-11-28

No project template for a Main PRD exists, so this one is kept short: problem,
audience, core mechanic, features, decisions, open questions.

---

## 1. Problem

Friends who go out together want a reason to move from one kiosk ("Büdchen")
to the next and a fair, fun way to decide who buys the next round. Today the
app only offers a single beer pong duel between two phones, with no link to
the real places the group is visiting.

## 2. Audience

- **Group of friends on a kiosk tour:** two to a handful of people, each with
  their own phone, walking between kiosks in one evening.
- **Tour host:** the person who opens the tour on their phone. Their phone
  holds the shared state and starts each game.

## 3. Core mechanic

1. A group meets in real life and starts a kiosk tour along a route.
2. The app shows the route and how far the next kiosk is.
3. When the group arrives, the phones notice it, tell everyone, and a minigame
   starts at that kiosk. Each kiosk can host a different game.
4. The loser of the game buys the round. A tally keeps track over the evening.
5. After the last kiosk the tour ends with the tally and a history.

The beer pong throw (`throw.js`) and the room model (one phone hosts, the
others join by four-letter code or QR, `menu.js:1-4`) are the existing
building blocks.

## 4. Goals

| ID | Goal |
|----|------|
| G-1 | A group can play a full kiosk tour, from start to final tally, on their own phones. |
| G-2 | Arriving at a kiosk is detected from the phone's location, without anyone typing anything. |
| G-3 | The whole tour can be tested at a desk without walking the route. |
| G-4 | New minigames and new routes can be added later without rebuilding the tour flow. |

## 5. Non-functional requirements (project-wide)

- Static site on GitHub Pages, no own server (`.github/workflows/pages.yml`).
- Libraries are vendored in `vendor/`, no CDN at runtime. Exception: map tiles
  are loaded from the tile server at runtime.
- UI text in German, code and docs in English.
- The repository is public: no personal data in code or docs.
- Throw feel, input and physics of `throw.js` stay unchanged.

## 6. Existing (not a feature row)

- Beer pong duel for exactly two players, six throws, fewer hits buys
  (`menu.js:7`, `menu.js:395-408`). Practice mode alone. PWA shell (`sw.js`,
  `manifest.webmanifest`).

## 7. Out of scope for now

- Hosting on the own server (VPS).
- AR mode.

## 8. Feature index

| ID | Feature | Description | Priority | Sub PRD |
|----|---------|-------------|----------|---------|
| F-01 | Kiosk tour with a fixed route | Tour mode with one built-in route of three kiosks in Cologne, OpenStreetMap map, arrival by location, local notification, beer pong at every kiosk, debug button to fake arrival. | Must | [f-01-kiosk-tour-fixed-route.md](f-01-kiosk-tour-fixed-route.md) |
| F-02 | More minigames | Flunkyball and others; each station picks its game. | Later | none yet |
| F-03 | Freely planned routes | The group picks or plans its own kiosks. | Later | none yet |
| F-04 | AR mode | Throw in augmented reality as an extra mode. | Later | none yet |
| F-05 | Race game in rooms | Second game next to beer pong: the host picks it in the room lobby, up to six phones run the same side-scrolling course ("Büdchenlauf"), ranking at the end. Not in the tour. | Must | [f-05-race-game-in-rooms.md](f-05-race-game-in-rooms.md) |

## 9. Decisions

| ID | Decision | Date | Rationale |
|----|----------|------|-----------|
| D-01 | Tour mode builds on the existing room model (host holds state, PeerJS, `?net=bc` test mode). | 2026-11-28 | Reuses what already runs; no server available. |
| D-02 | Routes and the game per station are data, not code paths. | 2026-11-28 | G-4: F-02 and F-03 only add data and game modules. |
| D-03 | Map data from OpenStreetMap, map library vendored, tiles loaded at runtime with attribution. | 2026-11-28 | Requested by Dennis; OSM tile usage policy. |

## 10. Open questions

| ID | Question | Owner | Due | Blocks |
|----|----------|-------|-----|--------|
| Q-01 | How do real push messages (phone locked, app closed) work? Needs a server, e.g. after the move to the own server. | Dennis | open, after F-01 | nothing in F-01; F-01 uses local notifications only (F-01 D-05) |

## 11. Changelog

| Version | Date | Author | Change |
|---------|------|--------|--------|
| 0.2 | 2026-11-29 | MogliCodes | F-05 race game in rooms (T-17). Numbered F-05 because F-02 is already "More minigames". |
| 0.1 | 2026-11-28 | MogliCodes | Initial version, derived from Dennis' brief T-07, `menu.js`, `throw.js`, the single-file tour draft. |
