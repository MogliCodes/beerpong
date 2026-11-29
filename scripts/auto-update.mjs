// Headless check of the self update (D-16, AC-16).
// Builds the site several times with different version ids, serves them from a local server that
// lets the browser cache like GitHub Pages does (max-age=600, ETag), and swaps the served version
// while a phone page is open. "Coming back to the front" is a visibilitychange event.
// Checks: reload on the start screen, no reload during a solo game or a solo race (F-05), a room, the name screen or
// typing (but right after), the service worker cache follows the version, no reload loop when the server announces
// a version it does not deliver, offline keeps the loaded version, file:// and plain http still work.
// A headless Chromium is not an iPhone: the home screen app on a real iPhone is checked by hand.
//
//   PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node scripts/auto-update.mjs [port]
//
// Needs esbuild like build.sh (ESBUILD=..., default npx). Leaves app.bundle.js and version.json
// rebuilt for the current commit. Screenshots go to shots/. Exits non-zero on a failed check.
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { extname, join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || 8127);
const BASE = `http://localhost:${PORT}/`;
const OUT = join(ROOT, 'shots');
mkdirSync(OUT, { recursive: true });

let failed = 0;
function check(id, ok, info) {
  console.log((ok ? 'PASS ' : 'FAIL ') + id + (info ? '  ' + info : ''));
  if (!ok) failed++;
}

// ---- build one site per version ----
const TMP = mkdtempSync(join(tmpdir(), 'bp-update-'));
const VERS = ['t13-a', 't13-b', 't13-r', 't13-c', 't13-d', 't13-e', 't13-f'];
const SITE = {};
for (const v of VERS) {
  SITE[v] = join(TMP, v);
  execFileSync('./build.sh', [SITE[v]], { cwd: ROOT, env: { ...process.env, VERSION: v }, stdio: 'pipe' });
}

// ---- a server that caches like GitHub Pages ----
const S = { root: SITE['t13-a'], versionRoot: null, hits: [], down: false };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
function serve(v, versionFileFrom) { S.root = SITE[v]; S.versionRoot = versionFileFrom ? SITE[versionFileFrom] : null; }
const server = createServer((req, res) => {
  if (S.down) { req.socket.destroy(); return; }
  let p = decodeURIComponent(new URL(req.url, BASE).pathname);
  if (p.endsWith('/')) p += 'index.html';
  const base = p === '/version.json' && S.versionRoot ? S.versionRoot : S.root;
  const file = join(base, p);
  S.hits.push(p);
  let body;
  try { if (!statSync(file).isFile()) throw new Error(); body = readFileSync(file); } catch (e) { res.writeHead(404); res.end(); return; }
  const etag = '"' + createHash('sha1').update(body).digest('hex').slice(0, 16) + '"';
  const head = { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=600', etag };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); res.end(); return; }
  res.writeHead(200, head); res.end(body);
});
await new Promise((ok) => server.listen(PORT, '0.0.0.0', ok));

// ---- browser ----
const browser = await chromium.launch({ channel: 'chromium' });
const phoneOpts = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE' };
const errors = [];
let allowNetErrors = false;
function watch(page, name) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (allowNetErrors && /Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text())) return;
    errors.push(name + ': ' + m.text());
  });
  page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
}
const ver = (page) => page.locator('#ver').textContent({ timeout: 8000 }).catch(() => '');
const mark = (page) => page.evaluate(() => { window.__mark = 1; });
const marked = (page) => page.evaluate(() => window.__mark === 1).catch(() => false);
const toFront = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const cacheNames = (page) => page.evaluate(() => caches.keys());
async function reloadedTo(page, v, ms = 8000) {
  try {
    await page.waitForFunction((t) => !window.__mark && document.querySelector('#ver') && document.querySelector('#ver').textContent === t, 'Version ' + v, { timeout: ms });
    return true;
  } catch (e) { return false; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ctx = await browser.newContext(phoneOpts);
const page = await ctx.newPage();
watch(page, 'phone');
let navs = 0;
page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });

// 1. Version A, the service worker takes over. A leftover cache of the hand-numbered era is planted.
await page.goto(BASE + '?net=bc');
await page.fill('#myname', 'Tim'); await page.click('[data-act="savename"]'); // first start asks the name (D-17)
check('start shows version A', (await ver(page)) === 'Version t13-a', await ver(page));
await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 8000 });
await page.evaluate(() => caches.open('beerpong-v4').then((c) => c.put('x', new Response('old'))));
await page.screenshot({ path: join(OUT, 'update-1-version-a.png') });

// 2. B is published. Back to the front on the start screen: reload, B everywhere, old caches gone.
serve('t13-b');
await mark(page); await toFront(page);
check('start screen reloads to B', await reloadedTo(page, 't13-b', 12000), await ver(page));
await page.waitForFunction(() => caches.keys().then((k) => k.length === 1 && k[0] === 'beerpong-t13-b'), null, { timeout: 8000 }).catch(() => {});
check('worker of B took over: only its cache is left', JSON.stringify(await cacheNames(page)) === '["beerpong-t13-b"]', JSON.stringify(await cacheNames(page)));
await page.screenshot({ path: join(OUT, 'update-2-version-b.png') });

// 2b. R is published during a solo race (F-05): no reload; giving up loads R. The race file is
// fetched with the running version in its address, so a cache cannot hand out an older one.
S.hits = [];
await page.click('[data-act="racesolo"]');
await page.waitForFunction(() => window.__bt && window.__bt.Game && document.querySelector('#rloading').hidden, null, { timeout: 10000 });
check('race file loaded on first race', S.hits.includes('/race.js'), S.hits.filter((h) => h.includes('race')).join(','));
serve('t13-r');
await mark(page); await toFront(page); await sleep(3000);
check('no reload during a race', await marked(page) && await page.isVisible('#rstage'));
await page.click('#rabort'); // solo: ends at once
check('after the race it reloads to R', await reloadedTo(page, 't13-r', 12000), await ver(page));

// 3. C is published during a solo game: no reload; back on the start screen it loads.
await page.click('[data-act="solo"]');
await page.waitForSelector('#stage:not([hidden])');
serve('t13-c');
await mark(page); await toFront(page); await sleep(3000);
check('no reload during a game', await marked(page) && await page.isVisible('#stage'));
await page.click('#abort'); // solo: ends at once
check('after the game it reloads to C', await reloadedTo(page, 't13-c', 12000), await ver(page));

// 4. D is published while in a room (duel lobby): note, no reload; leaving loads D.
await page.click('[data-act="host"]');
await page.waitForSelector('[data-act="leave"]');
serve('t13-d');
await mark(page); await toFront(page);
const note = await page.waitForSelector('.upd', { timeout: 8000 }).then(() => true).catch(() => false);
check('room shows the update note', note, note ? await page.locator('.upd').textContent() : '');
await sleep(1500);
check('no reload in the room', await marked(page));
await page.screenshot({ path: join(OUT, 'update-3-room-note.png') });
await page.click('[data-act="leave"]'); await page.click('[data-act="leave"]');
check('leaving the room reloads to D', await reloadedTo(page, 't13-d', 12000), await ver(page));

// 5. E is published while a room code is being typed: no reload until the field is left
// (and none at all while a typed code waits in it).
await page.click('#jcode'); await page.keyboard.type('AB');
serve('t13-e');
await mark(page); await toFront(page); await sleep(2500);
check('no reload while typing', await marked(page) && await page.evaluate(() => document.activeElement.id === 'jcode'));
await page.click('h1'); await sleep(2500);
check('no reload while a typed code waits', await marked(page));
await page.fill('#jcode', ''); await page.click('h1');
check('emptied field reloads to E', await reloadedTo(page, 't13-e', 12000), await ver(page));

// 5b. F is published while the name screen is open ("Ändern"): no reload; "Abbrechen" loads F.
await page.click('[data-act="editname"]');
await page.waitForSelector('[data-act="cancelname"]');
await page.click('h1').catch(() => {}); // focus out of the field
serve('t13-f');
await mark(page); await toFront(page); await sleep(2500);
check('no reload on the name screen', await marked(page) && await page.isVisible('[data-act="cancelname"]'));
await page.click('[data-act="cancelname"]');
check('leaving the name screen reloads to F', await reloadedTo(page, 't13-f', 12000), await ver(page));
check('name kept', (await page.locator('#mename').textContent()) === 'Tim');

// 6. The server announces F but still delivers E (a stale copy somewhere): one try, then quiet.
serve('t13-f', 't13-a'); // announces A, delivers F
navs = 0;
await mark(page); await toFront(page);
await page.waitForEvent('framenavigated', { timeout: 12000 }).catch(() => {});
await page.waitForSelector('#ver');
await sleep(1500);
await mark(page); await toFront(page); await sleep(1500); await toFront(page); await sleep(2000);
check('no reload loop', navs === 1 && await marked(page) && (await ver(page)) === 'Version t13-f', 'reloads: ' + navs);

// 7. Offline: no error, no reload, and the app still starts from the cache.
// setOffline does not reach the service worker's own requests in Chromium, so the server drops
// every connection as well.
serve('t13-a');
allowNetErrors = true;
await ctx.setOffline(true); S.down = true;
await mark(page); await toFront(page); await sleep(2000);
check('offline: no reload', await marked(page));
await page.reload();
check('offline: app starts from the cache', (await ver(page)) === 'Version t13-f', await ver(page));
await ctx.setOffline(false); S.down = false;
allowNetErrors = false;
await ctx.close();

// 8. Opened from disk (file://): no service worker, no version poll, no error.
const fctx = await browser.newContext(phoneOpts);
const fpage = await fctx.newPage();
watch(fpage, 'file');
await fpage.goto(pathToFileURL(join(SITE['t13-b'], 'index.html')).href);
await fpage.fill('#myname', 'Tim'); await fpage.click('[data-act="savename"]');
check('file:// shows version, no worker', (await ver(fpage)) === 'Version t13-b' && !(await fpage.evaluate(() => navigator.serviceWorker && navigator.serviceWorker.controller)), await ver(fpage));
await fctx.close();

// 9. Plain http over the LAN address: no service worker, the update still loads in the menu.
const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
if (lan) {
  serve('t13-b');
  const hctx = await browser.newContext(phoneOpts);
  const hpage = await hctx.newPage();
  watch(hpage, 'http');
  await hpage.goto(`http://${lan.address}:${PORT}/?net=bc`);
  await hpage.fill('#myname', 'Tim'); await hpage.click('[data-act="savename"]');
  check('plain http: no worker, version B', (await ver(hpage)) === 'Version t13-b' && await hpage.evaluate(() => !window.isSecureContext), await ver(hpage));
  serve('t13-c');
  await mark(hpage); await toFront(hpage);
  check('plain http: reloads to C', await reloadedTo(hpage, 't13-c'), await ver(hpage));
  await hctx.close();
} else console.log('SKIP plain http: no LAN address');

check('no console errors', errors.length === 0, errors.join(' | '));
await browser.close();
server.close();
rmSync(TMP, { recursive: true, force: true });
execFileSync('./build.sh', [], { cwd: ROOT, env: { ...process.env, VERSION: '' }, stdio: 'pipe' });
console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exit(failed ? 1 : 0);
