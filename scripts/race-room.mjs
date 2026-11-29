// Headless check of the race game in rooms (Sub PRD F-05, §8.2).
// Phones are pages of one browser context (BroadcastChannel does not cross contexts), phone
// viewport, portrait in menus, landscape in the race. The run is played by the game's own
// autopilot (?auto=1) on the short course (?fast=1). Beer pong rounds get their results
// injected through the test channel, like scripts/tour-walk.mjs does.
//
//   python3 -m http.server 8131 &
//   PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node scripts/race-room.mjs http://localhost:8131/ [--no-course]
//
// --no-course skips AC-23 (two full runs of the long course, about a minute each).
// Screenshots go to shots/race/ (ignored by git). Exits non-zero on a failed check or a console error.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join as pjoin } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const BASE = process.argv[2] || 'http://localhost:8131/';
const COURSE = !process.argv.includes('--no-course');
const OUT = 'shots/race';
mkdirSync(OUT, { recursive: true });
const PORTRAIT = { width: 390, height: 844 }, LANDSCAPE = { width: 844, height: 390 };

const errors = [];
let failed = 0;
function check(id, ok, info) {
  console.log((ok ? 'PASS ' : 'FAIL ') + id + (info ? '  ' + info : ''));
  if (!ok) failed++;
}
// Virtual clock, as in the prototype's helper scripts: __rate(k) runs performance.now k times faster.
const INIT = () => {
  const base = performance.now.bind(performance);
  let virt = base(), lastReal = base(), rate = 1;
  performance.now = () => { const r = base(); virt += (r - lastReal) * rate; lastReal = r; return virt; };
  window.__rate = (k) => { performance.now(); rate = k; };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf(() => cb(performance.now()));
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: PORTRAIT, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE' });
const raceLoads = {};
async function phone(dev, query = '') {
  const page = await ctx.newPage();
  raceLoads[dev] = 0;
  page.on('request', (r) => { if (/\/race\.js(\?|$)/.test(r.url())) raceLoads[dev]++; });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(dev + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push(dev + ': ' + e.message));
  await page.goto(BASE + '?net=bc&dev=' + dev + '&bgloop=1&fast=1' + query);
  return { dev, page };
}
const shot = (p, name) => p.page.screenshot({ path: `${OUT}/${name}.png` });
const text = (p) => p.page.locator('#app').innerText();
const waitText = (p, t, timeout = 10000) => p.page.waitForFunction((s) => document.querySelector('#app').innerText.toLowerCase().includes(s.toLowerCase()), t, { timeout });
const click = (p, act, extra = '') => p.page.click(`[data-act="${act}"]${extra}`);
const visible = (p, sel) => p.page.evaluate((s) => { const e = document.querySelector(s); return !!e && !e.hidden && getComputedStyle(e).display !== 'none'; }, sel);
const waitVisible = (p, sel, timeout = 10000) => p.page.waitForFunction((s) => { const e = document.querySelector(s); return !!e && !e.hidden; }, sel, { timeout });
const bt = (p, fn) => p.page.evaluate(fn);
async function setName(page, name) {
  await page.fill('#myname', name);
  await page.click('[data-act="savename"]');
  await page.waitForSelector('[data-act="editname"]');
}
async function join(p, code, name) {
  await setName(p.page, name);
  await p.page.fill('#jcode', code);
  await click(p, 'join');
}
async function inject(p, code, msg) {
  await p.page.evaluate(([code, dev, msg]) => {
    const bc = new BroadcastChannel('wurfbp-' + code);
    bc.postMessage({ to: 'host', from: dev, msg: Object.assign({ t: 'act' }, msg) });
    setTimeout(() => bc.close(), 200);
  }, [code, p.dev, msg]);
}
const ranks = (p) => p.page.locator('.card').filter({ hasText: 'Rangfolge' }).locator('.rank').allInnerTexts();

/* ---------- AC-18: game choice ---------- */
const A = await phone('a', '&auto=1'), B = await phone('b', '&auto=1'), C = await phone('c', '&auto=1');
await setName(A.page, 'Anna');
check('start card', (await text(A)).includes('Büdchenlauf') && (await A.page.locator('[data-act="racesolo"]').count()) === 1);
await shot(A, '01-start');
await click(A, 'racehost');
await waitText(A, 'Spieler (1/6)');
const code = (await A.page.locator('.bigcode').innerText()).trim();
check('AC-18 race preselected', (await A.page.locator('.gsel button.on').innerText()).includes('Büdchenlauf') && (await text(A)).includes('Lauf starten'));
await join(B, code, 'Ben');
await join(C, code, 'Cem');
await waitText(A, 'Spieler (3/6)');
await waitText(B, 'Büdchenlauf');
const tB = await text(B);
check('AC-18 guest sees game, no choice', tB.includes('Spiel: 🏃 Büdchenlauf') && tB.includes('Du läufst von selbst') && (await B.page.locator('[data-act="game"]').count()) === 0);
check('AC-22 not loaded at start', raceLoads.a === 0 && raceLoads.b === 0 && raceLoads.c === 0, JSON.stringify(raceLoads));
await shot(A, '02-lobby-host');
await shot(B, '03-lobby-guest');

/* ---------- AC-19, AC-21: race for three ---------- */
await B.page.setViewportSize(LANDSCAPE);
await C.page.setViewportSize(LANDSCAPE);
await click(A, 'start');
for (const p of [A, B, C]) await waitVisible(p, '#rstage');
for (const p of [A, B, C]) await p.page.waitForFunction(() => window.__bt.Game && document.querySelector('#rloading').hidden, null, { timeout: 10000 });
check('AC-22 loaded once on first run', raceLoads.a === 1 && raceLoads.b === 1 && raceLoads.c === 1, JSON.stringify(raceLoads));
check('AC-21 turn prompt in portrait', await visible(A, '#rotate'));
check('AC-21 abort reachable over the prompt', await A.page.evaluate(() => { const b = document.querySelector('#rabort').getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === document.querySelector('#rabort'); }));
await shot(A, '04-turn-prompt');
await A.page.setViewportSize(LANDSCAPE);
await A.page.waitForTimeout(300);
check('AC-21 prompt gone in landscape', !(await visible(A, '#rotate')));
const seeds = await Promise.all([A, B, C].map((p) => bt(p, () => window.__bt.G.seed)));
check('AC-19 same seed', seeds[0] === seeds[1] && seeds[1] === seeds[2], seeds.join(','));
// Shadows: every phone knows the positions of the two others.
for (const p of [A, B, C]) {
  await p.page.waitForFunction((me) => [...window.__bt.POS.keys()].filter((d) => d !== me).length >= 2, p.dev, { timeout: 15000 }).catch(() => {});
}
const others = await Promise.all([A, B, C].map((p) => bt(p, () => [...window.__bt.POS.keys()].length)));
check('AC-19 shadows', others[0] >= 3 && others[1] >= 2 && others[2] >= 2, others.join(','));
await A.page.waitForTimeout(4500); // past the countdown, everyone on the move
await shot(A, '05-race-landscape');
await shot(B, '06-race-guest');
for (const p of [A, B, C]) await p.page.waitForFunction(() => document.querySelector('#rstage').hidden, null, { timeout: 120000 });
for (const p of [A, B, C]) await p.page.setViewportSize(PORTRAIT);
for (const p of [A, B, C]) await waitText(p, 'Rangfolge', 20000);
const rk = await Promise.all([A, B, C].map(ranks));
const strip = (r) => r.map((x) => x.replace(' (du)', '')).join('|');
check('AC-19 ranking of three on every phone', rk[0].length === 3 && strip(rk[0]) === strip(rk[1]) && strip(rk[1]) === strip(rk[2]), rk[0].join(' / ').replace(/\n/g, ' '));
const tA = await text(A);
check('AC-19 winner and next round', /gewinnt|gewonnen/.test(tA) && /gibs?t die nächste Runde aus/.test(tA));
await shot(A, '07-ranking-host');
await shot(C, '08-ranking-guest');

/* ---------- AC-25: give up, evaluate early, late join ---------- */
for (const p of [A, B, C]) await p.page.setViewportSize(LANDSCAPE);
await click(A, 'again');
for (const p of [A, B, C]) await p.page.waitForFunction(() => window.__bt.G.round === 2 && window.__bt.Game && !document.querySelector('#rstage').hidden, null, { timeout: 10000 });
const seed2 = await bt(A, () => window.__bt.G.seed);
check('AC-19 again: new seed', seed2 !== seeds[0], seeds[0] + ' -> ' + seed2);
check('AC-22 not loaded twice', raceLoads.a === 1, JSON.stringify(raceLoads));
// B stays on the course for good (its loop stops, as if the phone hangs), C gives up by ✕ ✕.
await bt(B, () => window.__bt.Game.stop());
await C.page.click('#rabort');
check('abort arms', (await C.page.locator('#rabort').innerText()).includes('Aufgeben'));
await C.page.click('#rabort');
await C.page.setViewportSize(PORTRAIT);
await waitText(C, 'Aufgegeben');
// A latecomer joins during the race and waits.
const D = await phone('d');
await join(D, code, 'Dora');
await waitText(D, 'Hier läuft gerade ein Lauf');
check('D-25 late join waits', !(await visible(D, '#rstage')));
await shot(D, '09-late-join');
await A.page.waitForFunction(() => document.querySelector('#rstage').hidden, null, { timeout: 120000 });
await A.page.setViewportSize(PORTRAIT);
await waitText(A, 'Zwischenstand');
await shot(A, '10-finished-waiting');
await click(A, 'force');
await waitText(A, 'Rangfolge');
const rk2 = await ranks(A);
check('AC-25 ranking', rk2.length === 3 && /^1\./.test(rk2[0]) && rk2[0].includes('Anna') && rk2.some((r) => r.includes('Cem') && r.includes('aufgegeben')) && rk2.some((r) => r.includes('Ben') && !/\d:\d\d/.test(r)), rk2.join(' / ').replace(/\n/g, ' '));
await B.page.setViewportSize(PORTRAIT);
await waitText(B, 'Rangfolge');
check('stalled phone leaves the race on result', !(await visible(B, '#rstage')));
await shot(A, '11-ranking-early');

/* ---------- back to the lobby, switch to beer pong (AC-18, AC-20) ---------- */
await D.page.click('[data-act="leave"]'); await D.page.click('[data-act="leave"]');
await click(A, 'lobby');
for (const p of [A, B, C]) await waitText(p, 'Lobby');
await click(A, 'game', '[data-g="beerpong"]');
await waitText(B, 'Spiel: 🏓 Beerpong');
check('AC-18 switch to beer pong', (await text(A)).includes('Beerpong starten') && !(await text(B)).includes('Du läufst von selbst'));
await shot(A, '12-lobby-beerpong-three');
await click(A, 'start');
for (const p of [A, B, C]) await waitVisible(p, '#stage');
await inject(A, code, { a: 'done', round: 3, hits: 4 });
await inject(B, code, { a: 'done', round: 3, hits: 2 });
await inject(C, code, { a: 'done', round: 3, hits: 1 });
await waitText(A, 'Cem\ngibt einen aus');
const grp = await A.page.locator('.card').filter({ hasText: 'Ergebnis' }).locator('.rank').count();
check('AC-20 beer pong for three', grp === 3 && (await text(A)).includes('Nochmal'), 'rows ' + grp);
await shot(A, '13-beerpong-three-result');

/* ---------- two left: the duel as before ---------- */
await click(A, 'lobby');
await waitText(C, 'Lobby');
await C.page.click('[data-act="leave"]'); await C.page.click('[data-act="leave"]');
await waitText(A, 'Spieler (2/6)');
check('AC-20 two: duel lobby', (await text(A)).includes('Duell starten'));
await click(A, 'start');
for (const p of [A, B]) await waitVisible(p, '#stage');
await inject(A, code, { a: 'done', round: 4, hits: 4 });
await inject(B, code, { a: 'done', round: 4, hits: 2 });
await waitText(A, 'Ben\ngibt einen aus');
check('AC-20 two: duel result', (await text(A)).includes('Revanche'));
await shot(A, '14-duel-result');

/* ---------- AC-23: same course as the prototype ---------- */
async function solo(query, drink) {
  const c = await browser.newContext({ viewport: LANDSCAPE, deviceScaleFactor: 1 });
  await c.addInitScript(INIT);
  await c.addInitScript(() => { try { localStorage.setItem('wurfbp-s:name', JSON.stringify('Solo')); } catch (e) { /* storage unavailable */ } });
  const p = await c.newPage();
  p.on('pageerror', (e) => errors.push('solo: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error') errors.push('solo: ' + m.text()); });
  await p.goto(BASE + '?dev=s&race=1&' + query);
  await p.waitForFunction(() => window.__bt.Game, null, { timeout: 10000 });
  await p.evaluate(() => window.__rate(4));
  const t0 = Date.now(); let res = null, lastKiosk = -1;
  while (Date.now() - t0 < 300000) {
    res = await p.evaluate(() => window.__bt.L.soloResult); if (res) break;
    if (drink) {
      const q = await p.evaluate(() => window.__bt.Game.peek());
      if (q && q.state === 'kiosk' && q.kiosk !== lastKiosk) {
        lastKiosk = q.kiosk;
        for (let i = 0; i < 12; i++) { await p.keyboard.press(' '); await p.waitForTimeout(40); }
        await p.waitForTimeout(100); await p.keyboard.press('Enter');
      }
    }
    await p.waitForTimeout(drink ? 30 : 250);
  }
  await p.setViewportSize(PORTRAIT);
  await p.waitForTimeout(200);
  return { res, p, c };
}
const fmt = (t) => { const m = Math.floor(t / 60), x = t - m * 60; return m + ':' + (x < 10 ? '0' : '') + x.toFixed(1).replace('.', ','); };
if (COURSE) {
  const auto = await solo('seed=7&auto=1&autobeer=4', false);
  check('AC-23 autopilot seed 7, 4 beer', auto.res && fmt(auto.res.time) === '1:50,7' && auto.res.hits === 0, auto.res && fmt(auto.res.time) + ', ' + auto.res.hits + ' falls');
  check('solo result screen', (await auto.p.locator('#app').innerText()).includes('Lauf geschafft'));
  await auto.p.screenshot({ path: `${OUT}/15-solo-result.png` });
  await auto.c.close();
  const pas = await solo('seed=7', true);
  check('AC-23 passive seed 7', pas.res && pas.res.hits === 43, pas.res && pas.res.hits + ' falls');
  await pas.c.close();
}

/* ---------- AC-24: from disk ---------- */
{
  const here = dirname(fileURLToPath(import.meta.url));
  const fileUrl = 'file://' + pjoin(here, '..', 'index.html') + '?dev=f&race=1&fast=1&auto=1';
  const c = await browser.newContext({ viewport: LANDSCAPE });
  const p = await c.newPage();
  p.on('pageerror', (e) => errors.push('file: ' + e.message));
  await p.goto(fileUrl);
  const ok = await p.waitForFunction(() => window.__bt.Game && document.querySelector('#rloading').hidden, null, { timeout: 10000 }).then(() => true, () => false);
  await p.waitForTimeout(4500);
  const x = ok ? await p.evaluate(() => window.__bt.Game.peek().x) : 0;
  check('AC-24 runs from disk', ok && x > 0, 'x ' + Math.round(x));
  await p.screenshot({ path: `${OUT}/16-from-disk.png` });
  await c.close();
}

await browser.close();
check('console errors', errors.length === 0, errors.join(' | '));
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
