// Headless walk through the kiosk tour (Sub PRD F-01, §8.2) and a duel regression check.
// Three phones as three pages of one browser context (BroadcastChannel does not cross
// contexts), phone viewport. Each page gets its own stand-in for navigator.geolocation,
// so one phone can have no location while another walks; the app code is unchanged.
// Round results are injected through the test channel instead of throwing, so the run is
// deterministic; one player gives up through the real HUD button.
//
//   python3 -m http.server 8124 &
//   PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node scripts/tour-walk.mjs http://localhost:8124/
//
// Screenshots go to shots/ (ignored by git). Exits non-zero on a failed check or a console error.
import { mkdirSync } from 'node:fs';

const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const BASE = process.argv[2] || 'http://localhost:8124/';
const OUT = 'shots';
mkdirSync(OUT, { recursive: true });

const ST = [
  { lat: 50.95261990844424, lng: 6.955254285706799 },
  { lat: 50.94900732807122, lng: 6.950070517339871 },
  { lat: 50.942075816633064, lng: 6.9357057385755505 },
];
const FAR = { lat: 50.9413, lng: 6.9583 }; // somewhere else in the city

const errors = [];
let failed = 0;
function check(id, ok, info) {
  console.log((ok ? 'PASS ' : 'FAIL ') + id + (info ? '  ' + info : ''));
  if (!ok) failed++;
}

// Full Chromium, not the headless shell: the shell always reports notifications as denied.
const browser = await chromium.launch({ channel: 'chromium' });
const origin = new URL(BASE).origin;
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE',
});
await ctx.grantPermissions(['notifications'], { origin });
function fakeGeo([denied, start]) {
  const watchers = new Map(); let id = 0, pos = start;
  const fire = () => watchers.forEach(([ok, err]) => {
    if (denied) { if (err) err({ code: 1, message: 'denied' }); }
    else if (pos) ok({ coords: { latitude: pos.lat, longitude: pos.lng, accuracy: 10 }, timestamp: Date.now() });
  });
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    watchPosition(ok, err) { const i = ++id; watchers.set(i, [ok, err]); setTimeout(fire, 50); return i; },
    clearWatch(i) { watchers.delete(i); },
    getCurrentPosition(ok, err) { setTimeout(() => (denied ? err && err({ code: 1 }) : ok({ coords: { latitude: pos.lat, longitude: pos.lng, accuracy: 10 } })), 50); },
  } });
  window.__setPos = (lat, lng) => { pos = { lat, lng }; fire(); };
  // Record notifications: without a window Chromium accepts them but does not list them.
  window.__notes = [];
  const show = ServiceWorkerRegistration.prototype.showNotification;
  ServiceWorkerRegistration.prototype.showNotification = function (title, o) {
    return show.call(this, title, o).then((r) => { window.__notes.push(title + ' | ' + (o && o.body)); return r; });
  };
}
const setPos = (p, lat, lng) => p.page.evaluate(([a, b]) => window.__setPos(a, b), [lat, lng]);
async function phone(dev, { geo = true, debug = true, query = '' } = {}) {
  const page = await ctx.newPage();
  await page.addInitScript(fakeGeo, [!geo, FAR]);
  page.on('console', (m) => { if (m.type() === 'error') errors.push(dev + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push(dev + ': ' + e.message));
  await page.goto(BASE + '?net=bc&dev=' + dev + (debug ? '' : '&debug=0') + query);
  return { dev, page };
}
const shot = (p, name) => p.page.screenshot({ path: `${OUT}/${name}.png` });
const text = (p) => p.page.locator('#app').innerText();
// Case-insensitive: some labels are uppercased by CSS, and innerText follows the CSS.
const waitText = (p, t, timeout = 8000) => p.page.waitForFunction((s) => document.querySelector('#app').innerText.toLowerCase().includes(s.toLowerCase()), t, { timeout });
const click = (p, act) => p.page.click(`[data-act="${act}"]`);
async function inject(p, code, msg) {
  // A message as if it came from p's own phone, over the test channel.
  await p.page.evaluate(([code, dev, msg]) => {
    const bc = new BroadcastChannel('wurfbp-' + code);
    bc.postMessage({ to: 'host', from: dev, msg: Object.assign({ t: 'act' }, msg) });
    setTimeout(() => bc.close(), 200);
  }, [code, p.dev, msg]);
}
const notifications = (p) => p.page.evaluate(() => window.__notes);
const stageVisible = (p) => p.page.evaluate(() => !document.querySelector('#stage').hidden);
// First start of a fresh ?dev= profile shows the name screen (D-17): type, save, menu.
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

/* ---------- tour ---------- */
// A: host, no location permission (fallback path). B: real location, debug off (?debug=0). C: debug (default).
const A = await phone('a', { geo: false, debug: true });
const B = await phone('b', { geo: true, debug: false });
const C = await phone('c', { geo: true, debug: true });
await setName(A.page, 'Anna');
await shot(A, '01-start');
await click(A, 'tourhost');
await waitText(A, 'Spieler (1/8)');
const code = (await A.page.locator('.bigcode').innerText()).trim();
const lobbyA = await text(A);
check('AC-01', lobbyA.includes('Jazz Kiosk') && lobbyA.includes('Kiosk Kim') && lobbyA.includes('Ayson Eryigit Kiosk') && (await A.page.locator('.qr .box svg').count()) === 1, 'code ' + code);

await join(B, code, 'Ben');
await join(C, code, 'Cem');
await waitText(A, 'Spieler (3/8)');
check('AC-02', await A.page.isEnabled('[data-act="tstart"]'));
await shot(A, '02-tour-lobby');

await click(A, 'tstart');
for (const p of [A, B, C]) await waitText(p, 'Station 1 von 3');
await B.page.waitForTimeout(2500); // tiles
await shot(B, '03-tour-station1');
const mapOk = await B.page.evaluate(() => ({
  markers: document.querySelectorAll('.stm').length,
  next: document.querySelectorAll('.stm.next').length,
  attrib: (document.querySelector('.leaflet-control-attribution') || {}).innerText || '',
}));
check('AC-04', mapOk.markers === 3 && mapOk.next === 1 && mapOk.attrib.includes('OpenStreetMap-Mitwirkende'), JSON.stringify(mapOk));

// AC-05: B stands 500 m north of station 1.
await setPos(B, ST[0].lat + 500 / 111195, ST[0].lng);
await B.page.waitForFunction(() => /Noch\s+\d+ m/.test(document.querySelector('#dist').innerText), null, { timeout: 8000 });
const d = +(await B.page.locator('#dist').innerText()).match(/Noch\s+(\d+) m/)[1];
check('AC-05', Math.abs(d - 500) <= 5, d + ' m');
check('AC-08', (await C.page.locator('[data-act="fake"]').count()) === 1 && (await B.page.locator('[data-act="fake"]').count()) === 0);
check('AC-12 precondition', (await A.page.locator('#dist').innerText()).includes('Standort nicht verfügbar'));
await shot(A, '04-host-no-location');

// AC-06, AC-07: C fakes arrival at station 1.
await click(C, 'fake');
for (const p of [A, B, C]) await p.page.waitForFunction(() => !document.querySelector('#stage').hidden, null, { timeout: 8000 });
check('AC-06', (await stageVisible(A)) && (await stageVisible(B)) && (await stageVisible(C)));
await A.page.waitForTimeout(400);
await shot(B, '05-arrival-toast-game');
const nB = await notifications(B), nA = await notifications(A);
check('AC-07 notification', [nA, nB].every((n) => n && n.length === 1 && n[0].includes('Jazz Kiosk')), JSON.stringify({ nA, nB }));
check('AC-07 banner', (await B.page.locator('#toast').innerText()).includes('Jazz Kiosk'));

// AC-09: 3, 1, 2 hits; B loses.
await inject(A, code, { a: 'done', round: 1, hits: 3 });
await inject(B, code, { a: 'done', round: 1, hits: 1 });
await inject(C, code, { a: 'done', round: 1, hits: 2 });
for (const p of [A, B, C]) await waitText(p, 'einen aus');
const resA = await text(A);
check('AC-09', resA.includes('Ben\ngibt einen aus') && /1\. Anna.*3 Treffer/s.test(resA) && /3\. Ben.*1 Treffer/s.test(resA));
await shot(B, '06-result-station1');
check('BR-06 guest cannot confirm', (await C.page.locator('[data-act="paid"]').count()) === 0 && (await B.page.locator('[data-act="paid"]').count()) === 1);

// AC-10: the loser confirms.
await click(B, 'paid');
for (const p of [A, B, C]) await waitText(p, 'Station 2 von 3');
check('AC-10', (await A.page.locator('.tally').nth(1).innerText()).includes('🍺'));
await C.page.waitForTimeout(2500); // tiles
await shot(C, '07-station2');

// AC-12: station 2 by the host's fallback button. A gives up through the HUD.
await click(A, 'arrive');
for (const p of [A, B, C]) await p.page.waitForFunction(() => !document.querySelector('#stage').hidden, null, { timeout: 8000 });
check('AC-12', true);
// Two clicks on the HUD button: '✕' arms 'Aufgeben?', the second gives up.
// Dispatched directly: under touch emulation the second tap does not reach the button (see report).
await A.page.locator('#abort').dispatchEvent('click'); await A.page.waitForTimeout(300); await A.page.locator('#abort').dispatchEvent('click');
await inject(B, code, { a: 'done', round: 2, hits: 2 });
await inject(C, code, { a: 'done', round: 2, hits: 2 });
await waitText(A, 'Du gibst');
check('give up counts', (await text(A)).includes('aufgegeben'));
await click(A, 'paid');
for (const p of [A, B, C]) await waitText(p, 'Station 3 von 3');

// Station 3 by real location of B, tie at the bottom.
await setPos(B, ST[2].lat + 0.0001, ST[2].lng);
for (const p of [A, B, C]) await p.page.waitForFunction(() => !document.querySelector('#stage').hidden, null, { timeout: 10000 });
check('arrival by real location', true);
await inject(A, code, { a: 'done', round: 3, hits: 4 });
await inject(B, code, { a: 'done', round: 3, hits: 0 });
await inject(C, code, { a: 'done', round: 3, hits: 0 });
await waitText(A, 'Kronkorken');
check('BR-05 tie', true);
await click(A, 'paid');
for (const p of [A, B, C]) await waitText(p, 'Tour vorbei!');
const endA = await text(A);
const hist = await A.page.locator('.card').filter({ hasText: 'Verlauf' }).locator('.rank').count();
check('AC-11', hist === 3 && endA.includes('Strichliste'), 'history ' + hist);
await shot(A, '08-end');
await A.page.screenshot({ path: `${OUT}/08-end-full.png`, fullPage: false });
await C.page.evaluate(() => document.querySelector('#app').scrollTo(0, 9999));
await shot(C, '09-end-scrolled');

/* ---------- duel regression ---------- */
const D = await phone('d'), E = await phone('e'), F = await phone('f');
await setName(D.page, 'Dora');
await click(D, 'host');
await waitText(D, 'Spieler (1/6)');
const dcode = (await D.page.locator('.bigcode').innerText()).trim();
await join(E, dcode, 'Emil');
await waitText(D, 'Spieler (2/6)');
// Since F-05 (D-20) a third may join a room; with three, beer pong is a round for all.
// Leaving brings back the duel of two, which must play as before.
await join(F, dcode, 'Fritz');
await waitText(D, 'Spieler (3/6)');
check('AC-03 third joins, round for all', (await text(D)).includes('Beerpong starten'));
await F.page.click('[data-act="leave"]'); await F.page.click('[data-act="leave"]');
await waitText(D, 'Spieler (2/6)');
check('AC-03 two again: duel', (await text(D)).includes('Duell starten'));
await click(D, 'start');
for (const p of [D, E]) await p.page.waitForFunction(() => !document.querySelector('#stage').hidden, null, { timeout: 8000 });
await inject(D, dcode, { a: 'done', round: 1, hits: 4 });
await inject(E, dcode, { a: 'done', round: 1, hits: 2 });
await waitText(D, 'Emil\ngibt einen aus');
check('AC-03 duel result', (await text(D)).includes('Revanche'));
await shot(D, '10-duel-result');

await browser.close();
const real = errors.filter((e) => !/tile\.openstreetmap\.org|tiles\.openfreemap\.org/.test(e));
check('console errors', real.length === 0, real.join(' | '));
if (errors.length !== real.length) console.log('ignored tile errors: ' + (errors.length - real.length));
process.exit(failed ? 1 : 0);
