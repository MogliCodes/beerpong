# Race game as a second game in rooms: Sub PRD

**Feature ID:** F-05
**Main PRD:** [Main PRD §8, F-05](main-prd.md#8-feature-index)
**Last updated:** 2026-11-29
**Code read at:** `MogliCodes/beerpong` @ `main` `f6f86ff`, 2026-11-29; prototype `Sandbox/buedchentour-sidescroller/` (no git), state of 2026-11-29 00:38

**Related documents:**
- Prototype: `index.html`, `game.js` (the game, about 81 KB), `menu.js` (own rooms over PeerJS).
- Measuring helpers: `Sandbox/buedchentour-hilfen/` (`lauf.js`, `passiv.js`, `beitritt.js`).

---

## 1. Management Summary

The side-scrolling run of the prototype ("Büdchenlauf" in the app, see D-19)
becomes the second game of a room. The host picks the game in the lobby:
Beerpong or Büdchenlauf. In the run everyone plays the same course on their own
phone, held sideways, and sees the others as shadows. At the end a ranking says
who won and who buys the next round. The kiosk tour stays with Beerpong.

**This feature enables users to:**
- open a room and choose Beerpong or Büdchenlauf, and switch between them in the same room
- run against up to five friends on the same course, with a ranking at the end
- get a clear prompt to turn the phone sideways when the run starts
- run alone to practise

---

## 2. Context and Current State

**Parent feature:** [Main PRD §8, F-05](main-prd.md#8-feature-index)
**Contributes to goals:** G-4 (a second game without rebuilding the room flow)
**Depends on:** F-01 (room modes, n-player round, name, auto update)
**Required before:** F-02 (games per kiosk)

### Current state (as-is)

- App: a non-tour room is a beer pong duel, exactly two players (`menu.js:13`, `menu.js:107`), third phone sees "schon voll".
- App: the tour already plays beer pong with up to eight players, fewest hits buys, random draw among tied (`menu.js:189-213`, F-01 D-09).
- Prototype `menu.js` duplicates the app's room layer almost line by line (network, host state `G`, `hostAct`, join, leave, QR, copy, share). Its own parts: player colours, a `seed` per round, position messages `pos` every 200 ms for the shadows, the ranking by score, the solo result screen, the rules card.
- Prototype `game.js` exposes `window.Game` with `start({seed,color,name,onProgress,onDone})`, `stop`, `setGhosts`, `onAbort`, `peek`. It finds its canvas and abort button by the ids `c` and `abort`, which the app already uses for beer pong (`index.html` `#stage`).
- Manifest fixes `"orientation": "portrait"` (`manifest.webmanifest`). The app is laid out for portrait, the run needs landscape.
- Start bundle `app.bundle.js`: 652,703 bytes, 173,851 bytes gzip (built from `f6f86ff`).

---

## 3. Goals and Scope

### 3.1 Goals

| ID | Goal |
|----|------|
| G-1 | A room of one to six phones plays the run to a ranking, again, and back to the lobby, without leaving the room. |
| G-2 | The same seed gives the same course in the app as in the prototype. |
| G-3 | The start bundle stays about as heavy as today; the game code loads on first run only. |
| G-4 | A third game needs a new entry in one table plus its own file, no new room logic. |

### 3.2 In scope

- Game choice in the lobby of a room (host only), shown to everyone.
- Start screen: new card "Büdchenlauf" that opens a room with the run chosen, and "Alleine laufen".
- Player limit per game; behaviour of Beerpong with three or more (D-20).
- Race round: seed, colours, shadows, ranking, "Nochmal", "Zur Lobby", give up, "Jetzt auswerten".
- Turn prompt and landscape handling (D-21).
- Lazy loading of the game file, offline list, version stamp.
- Test parameters of the prototype in the app (D-24).
- Check script `scripts/race-room.mjs`.

### 3.3 Out of scope (non-goals)

- **No run in the kiosk tour.** Games per kiosk come with F-02 (T-08).
- **No changes to rules, numbers or course** of the run: speeds, obstacles, beer bonus, penalties, five kiosks inside the run stay as in the prototype.
- **No balancing**, no new graphics, no sound.
- **No other games** (Flunkyball and so on).
- **No leaderboard across rooms**, no saved best times.

---

## 4. Guardrails

- ✅ **Must:** beer pong duel with two players and the tour behave and look as before (AC-03, all existing check scripts pass).
- ✅ **Must:** the app still starts from disk (`file://`) and the run loads there, too.
- ⛔ **Must not:** change `buildCourse`, the constants or the update logic of `game.js`. Allowed in the copy: element ids, a header comment.
- ⛔ **Must not:** change the prototype folder. It is the source; the app gets a copy.
- ⛔ **Must not:** reload the page (D-16) while a race runs; `inMenu()` already says no inside a room.
- 🛑 **Stop and ask when:** the copy of `game.js` needs a change beyond ids to run inside the app.

---

## 5. Affected Files

| Path | Change |
|------|--------|
| `menu.js` | Room field `game`; game table with name, icon, player limit, loader; lobby game choice; race round (seed, colours, `pos` messages, ranking, solo result); start screen card. |
| `race-load.js` (new) | Loads `race.js` once (with `?v=<version>`), hands its `Game` over, puts `window.Game` back; landscape lock and release. In the bundle. |
| `race.js` (new) | Copy of the prototype's `game.js`, ids `c`/`abort` renamed to `rc`/`rabort`. Not in the bundle, loaded by a script tag on first run. |
| `index.html` | Second stage `#rstage` with canvas, abort button, turn prompt; styles for game choice, ranking, colour dots. |
| `sw.js` | `race.js` in the offline list. |
| `build.sh` | Copy `race.js` into the site. The loader appends `?v=<version>` itself. |
| `manifest.webmanifest` | `orientation` per D-21. |
| `scripts/race-room.mjs` (new) | Headless check of §8. Not deployed. |
| `scripts/tour-walk.mjs`, `scripts/name-prompt.mjs`, `scripts/auto-update.mjs`, F-01 AC-03 | Room limit 6 and the third player (D-20); no reload during a solo race. |
| `docs/prd/main-prd.md` | Row F-05, changelog. |

`.github/workflows/pages.yml` needs no change: it runs `build.sh`, which stamps the version and copies the files.

---

## 6. Personas in Scope

- **Host:** opens the room, picks the game, starts, can evaluate early or go back to the lobby.
- **Friends:** join by code or QR as today, run, see the ranking.

---

## 7. Functional Specification

### 7.1 Flows

#### Flow 1: race in a room

1. Host taps "Lauf starten" in the card "Büdchenlauf" on the start screen. A room opens with the run chosen. Lobby: code and QR, game choice "🏓 Beerpong | 🏃 Büdchenlauf", rules of the run, players "(1/6)" with their colour.
2. Friends join by code, link or scan. Each gets a free colour.
3. Host taps "Lauf starten 🍺" (works with one player and more, as in the prototype).
4. Every phone loads `race.js` if not loaded yet ("Lade Spiel …"), opens the run. In portrait a full screen prompt "Handy quer halten" covers it until the phone is sideways (D-21).
5. Everyone runs the same course (seed from the host) and sees the others as shadows.
6. Who is through sees "Im Ziel!" and the live standings. When all are through: ranking by score, "<Name> gewinnt!", "<Name> ist Letzter und gibt die nächste Runde aus."
7. Host: "Nochmal 🍺" (new seed, new course) or "Zur Lobby".

#### Flow 2: switch game in the same room

1. In the lobby the host taps the other game. Everyone's lobby follows: rules, limit, start button.
2. With exactly two players Beerpong is the duel as today. With three or more see D-20.

#### Flow 3: alone

"Alleine laufen" on the start screen runs the course with a random seed, no room, then shows the prototype's solo result (time, falls, beer, score) with "Nochmal laufen" and "Zum Start".

#### Flow 4: abort and lost connection during a race

1. ✕ then "Aufgeben?" within 3 s: the player is out, ranked below the finishers as "aufgegeben".
2. Guest loses the connection: the run goes on on that phone; the result is sent when the connection is back (same resend as in the prototype). Host waits for that player; "Jetzt auswerten" ranks who is through and lists the rest without a time.
3. Guest reloads or reopens the app during a race: the run starts again from the beginning on the same course; its clock starts from zero.
4. Host loses the connection: guests keep running, results arrive when the host is back. Host reloads: the room resumes in the lobby ("Raum fortsetzen"), the race is lost, as with beer pong today.
5. Someone joins during a race: they are in the room and wait ("Hier läuft gerade ein Lauf. Du läufst die nächste Runde mit."), as at a tour kiosk (F-01 D-12).

### 7.2 Business rules

| ID | Rule | Example | Source |
|----|------|---------|--------|
| BR-01 | A room holds up to 6 players. | 7th phone: "Raum ist voll (höchstens 6 Spieler)". | D-20, prototype `MAX_PLAYERS` |
| BR-02 | Only the host changes the game, only in the lobby. | | D-18 |
| BR-03 | All runners of one round get the same seed; a new round gets a new seed. | | prototype `startRound` |
| BR-04 | Ranking: lowest score first (time + 2 s per fall − 3 s per extra beer); given up and gone are listed after the finishers without a rank. | | prototype `ranked()` |
| BR-05 | With two or more finishers the last finisher buys the next round. | | prototype `vResult` |
| BR-06 | The tour (`mode: 'tour'`) keeps beer pong at every station. | | brief, F-02 |

---

## 8. Acceptance Criteria and Verification

### 8.1 Acceptance criteria

| ID | Criterion | Given / When / Then | Priority |
|----|-----------|---------------------|----------|
| AC-18 | Game choice | **Given** a room lobby **When** the host taps "Büdchenlauf" **Then** every phone in the room shows the run's rules, "Spieler (n/6)" and the host's start button "Lauf starten 🍺"; tapping "Beerpong" brings back the duel lobby. A guest has no game buttons. | Must |
| AC-19 | Race for three | **Given** three phones in a room with the run **When** the host starts **Then** all three run the same seed, each sees two shadows, and after the last one is through every phone shows the same ranking of three with winner and "gibt die nächste Runde aus". "Nochmal" starts a new seed, "Zur Lobby" returns to the lobby. | Must |
| AC-20 | Beerpong with three | **Given** three in the room and Beerpong chosen **When** the host taps "Beerpong starten" **Then** everyone throws, the result ranks all three and the one with fewest hits "gibt einen aus", with "Nochmal" and "Zur Lobby". **Given** two **Then** the duel lobby, "Duell starten" and the duel result with "Revanche" as today. | Must |
| AC-21 | Turn prompt | **Given** a phone in portrait **When** the run starts **Then** "Handy quer halten" covers the screen and ✕ stays tappable above it; turned sideways the run is visible. The menu before and after stays portrait layout. | Must |
| AC-22 | Lazy load | **Given** a fresh start **Then** `race.js` is not requested; **When** the first run starts **Then** it is requested once. Start bundle size before and after is stated in the report. | Must |
| AC-23 | Same course | **Given** `?race=1&seed=7&auto=1&autobeer=4` **Then** the autopilot finishes in 1:50,7 with 0 falls, as in the prototype; the passive run with seed 7 has 43 falls. | Must |
| AC-24 | From disk and offline | **Given** `index.html` opened from disk **Then** "Alleine laufen" runs. **Given** the site was loaded once over https **Then** `race.js` is in the offline cache. | Must |
| AC-25 | Give up and evaluate | **Given** a race of three **When** one gives up and the host taps "Jetzt auswerten" while one still runs **Then** the ranking lists the finisher with a time and the other two as "aufgegeben" / without time. | Must |

### 8.2 Verification

```bash
./build.sh
python3 -m http.server 8131 &   # not 8123 or 8130, those belong to the dispatcher
# four pages of one browser context, ?net=bc&dev=a|b|c|d&auto=1&bgloop=1&fast=1, phone viewport
# portrait and landscape; walks AC-18..AC-25, a late join, beer pong for three and a duel;
# AC-23 runs the long course twice on a sped-up clock; screenshots to shots/race/,
# exit code 1 on a failed check or a console error. --no-course skips AC-23.
PLAYWRIGHT=<path>/node_modules/playwright/index.mjs node scripts/race-room.mjs http://localhost:8131/
# existing scripts
node scripts/tour-walk.mjs … ; node scripts/qr-scan.mjs … ; node scripts/name-prompt.mjs … ; node scripts/auto-update.mjs
```

Real phones (rotation, smoothness, PeerJS between phones, iPhone home screen app) are checked by hand.

---

## 9. UX

- Game choice: two buttons side by side under the invite card, the chosen one filled amber.
- Start screen order: "Herausfordern" (unchanged), "Herausforderung annehmen" (unchanged), "Büdchenlauf 🏃" (new), "Büdchentour" (unchanged), "Alleine üben" plus "Alleine laufen".
- Ranking and colour dots as in the prototype. Texts of the prototype stay, "Tour" in them becomes "Lauf" (the app's "Tour" is the kiosk tour).

---

## 10. Technical Notes

- Game table in `menu.js`: `GAMES_IN_ROOM = { beerpong: { name, icon, max: 2 }, race: { name, icon, max: 6, load } }`. Room logic asks the table, not the game name. A third game adds a row and its own round handlers; "game per kiosk" (F-02) reads the same table by the station's `game` field.
- Race round state in `G`: `game: 'race'`, `seed`, `scores[dev] = { done, time, penalty, bonus, score, beers, hits, gaveUp, left }`, `players[].color`. Positions go as separate `pos` messages, never through `G` (prototype design, keeps state messages small).
- Loader: one `<script src="race.js?v=VERSION">` appended on first use, promise cached, error shows "Spiel konnte nicht geladen werden" and returns to the lobby.

---

## 11. Work Breakdown

| Unit | Delivers | Covers |
|------|----------|--------|
| W-01 | Game table, room field `game`, lobby choice, limit per game | AC-18, AC-20 |
| W-02 | `race.js` copy, loader, second stage, turn prompt, manifest | AC-21, AC-22, AC-24 |
| W-03 | Race round, shadows, ranking, give up, evaluate, solo | AC-19, AC-23, AC-25 |
| W-04 | Check script, offline list, build copy | all |

---

## 12. Open Questions and Decisions

### Decisions

| ID | Decision | Date | Rationale |
|----|----------|------|-----------|
| D-18 | A non-tour room carries `game` (`beerpong` default, `race`). The host picks it in the lobby, everyone sees it. Rooms saved by an older version have no `game`: Beerpong. | 2026-11-29 | Brief T-17: "Raum eröffnen, Spiel wählen". |
| D-19 | In the app the run is called "Büdchenlauf" with 🏃. | 2026-11-29 | "Büdchentour" is already the kiosk tour in the app; two things with one name confuse players. |
| D-20 | Beerpong with three or more players in the room is a round for all: everyone online throws 6, fewest hits buys, random draw among tied, like a tour kiosk (F-01 D-09). With two it stays the duel as today. Whether a round is a group round is fixed when it starts. Changes F-01 AC-03: a third phone is no longer refused. | 2026-11-29 | Dennis 2026-11-29: "a". |
| D-21 | Manifest `orientation` from `portrait` to `any`. The run asks for `screen.orientation.lock('landscape')` (the installed Android app allows it; browsers and iOS refuse, silently) and releases it at the end. While the phone is upright a turn prompt covers the run, with a hint on the iPhone rotation lock; ✕ stays above it. | 2026-11-29 | Dennis 2026-11-29: "ja". With `portrait` in the manifest the installed Android app cannot turn by itself. iOS ignores the manifest orientation and has no `lock()` (to be confirmed on a real iPhone): there the screen turns with the phone unless the rotation lock in the Control Centre is on, and the prompt says so. |
| D-22 | The app keeps its own room layer, name (F-01 D-17), QR, scanner, link, share, resume and version note. From the prototype's `menu.js` only the race parts move over: colours, seed, `pos` messages, ranking, solo result, rules. Its name field, start screen, network code and `busy` reject are dropped. | 2026-11-29 | No second copy of the network code. |
| D-23 | `race.js` is a separate file loaded on first run, not part of the bundle; it stays a classic script so it loads from disk too. | 2026-11-29 | Brief point 4, like MapLibre (F-01 D-14). |
| D-24 | Test parameters: `?race=1` starts "Alleine laufen" straight away (prototype `?solo=1`; the app's `?solo` is beer pong practice). `drunk`, `kiosk`, `auto`, `autobeer`, `fast`, `seed`, `god`, `bgloop`, `portrait`, `net=bc`, `dev` work as in the prototype, because `race.js` reads them from the address itself. | 2026-11-29 | Keeps the helper scripts usable. |
| D-25 | Joining during a race is allowed; the newcomer waits and runs the next round. | 2026-11-29 | Same as the tour (F-01 D-12); the prototype's retry on `busy` is not needed then. |
| D-26 | A guest leaving sends a duel back to the lobby as before; a race or a group round keeps its screen, so the others keep their ranking. | 2026-11-29 | Found by the check script: one person leaving took the ranking away from everyone. |
| D-27 | Merge and push after passing checks without asking again, for this feature. | 2026-11-29 | Dennis 2026-11-29: "ja" (Q-04). |

### Open questions

| ID | Question | Owner | Blocks |
|----|----------|-------|--------|
| Q-02 | Answered 2026-11-29, see D-20. | Dennis | |
| Q-03 | Answered 2026-11-29, see D-21. | Dennis | |
| Q-04 | Answered 2026-11-29, see D-27. | Dennis | |

---

## 13. Changelog

| Version | Date | Author | Change |
|---------|------|--------|--------|
| 0.2 | 2026-11-29 | MogliCodes | Q-02 to Q-04 answered by Dennis (D-20, D-21, D-27). D-26 from the check script. AC-20, AC-21 made concrete. |
| 0.1 | 2026-11-29 | MogliCodes | Initial version from brief T-17, app `menu.js`, prototype `index.html`, `game.js`, `menu.js`. |
