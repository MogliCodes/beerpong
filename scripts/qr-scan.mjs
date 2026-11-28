// Headless check of the in-app QR scanner (Sub PRD F-01, D-15, AC-15).
// Chromium gets a fake camera that plays a JPEG file. The script first films a foreign QR code
// (must be refused), then the real QR code from the host's lobby (guest must land in the room),
// then checks the camera is released, a denied camera, and the plain-http case.
// A fake camera in Chromium is not an iPhone: the real camera in the home screen app is checked by hand.
//
//   python3 -m http.server 8124 &
//   PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node scripts/qr-scan.mjs http://localhost:8124/ [http://<lan-ip>:8124/]
//
// Screenshots go to shots/ (ignored by git). Exits non-zero on a failed check or a console error.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseScan } from '../scan.js';

const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const BASE = process.argv[2] || 'http://localhost:8124/';
const LAN = process.argv[3] || '';
const OUT = 'shots';
const CAM = resolve(OUT, 'fake-camera.mjpeg');
mkdirSync(OUT, { recursive: true });

const errors = [];
let failed = 0;
function check(id, ok, info) {
  console.log((ok ? 'PASS ' : 'FAIL ') + id + (info ? '  ' + info : ''));
  if (!ok) failed++;
}

// Parsing rules, without a browser.
const HERE = 'https://moglicodes.github.io/beerpong/';
check('parse own url', parseScan('https://moglicodes.github.io/beerpong/?r=AB3K', HERE) === 'AB3K');
check('parse own index.html', parseScan('https://moglicodes.github.io/beerpong/index.html?r=ab3k', HERE + 'index.html?net=bc') === 'AB3K');
check('parse bare code', parseScan(' x7q2 ', HERE) === 'X7Q2');
check('refuse other site', parseScan('https://example.com/beerpong/?r=AB3K', HERE) === null);
check('refuse other path', parseScan('https://moglicodes.github.io/other/?r=AB3K', HERE) === null);
check('refuse own url without code', parseScan('https://moglicodes.github.io/beerpong/', HERE) === null);
check('refuse text', parseScan('hello world', HERE) === null);

// Placeholder frame, so the fake device exists from launch on; replaced before each scan.
const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + CAM],
});
const origin = new URL(BASE).origin;
const phoneOpts = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE' };
const ctx = await browser.newContext(phoneOpts);
await ctx.grantPermissions(['camera'], { origin });

// Record every camera stream, so the script can see whether its tracks were stopped.
function trackStreams() {
  window.__streams = [];
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;
  const gum = md.getUserMedia.bind(md);
  md.getUserMedia = (c) => gum(c).then((s) => { window.__streams.push(s); return s; });
}
async function phone(c, dev, base = BASE) {
  const page = await c.newPage();
  await page.addInitScript(trackStreams);
  page.on('console', (m) => { if (m.type() === 'error') errors.push(dev + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push(dev + ': ' + e.message));
  await page.goto(base + '?net=bc&dev=' + dev);
  return page;
}
// First start of a fresh ?dev= profile shows the name screen (D-17): type, save, menu.
async function setName(page, name) {
  await page.fill('#myname', name);
  await page.click('[data-act="savename"]');
  await page.waitForSelector('[data-act="editname"]');
}
const text = (p) => p.locator('body').innerText();
const waitText = (p, t, timeout = 8000) => p.waitForFunction((s) => document.body.innerText.toLowerCase().includes(s.toLowerCase()), t, { timeout });
const liveTracks = (p) => p.evaluate(() => window.__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState !== 'ended').length);

// One camera frame: the QR image on a grey table, 640x480, as the fake camera's only frame.
async function filmQr(svgOrPng) {
  const p = await browser.newPage({ viewport: { width: 640, height: 480 } });
  await p.setContent(`<body style="margin:0;background:#888;display:flex;align-items:center;justify-content:center;height:480px">
    <div style="background:#fff;padding:18px;width:300px;height:300px">${svgOrPng}</div></body>`);
  await p.evaluate(() => { const s = document.querySelector('svg'); if (s) { s.setAttribute('width', '300'); s.setAttribute('height', '300'); } });
  writeFileSync(CAM, await p.screenshot({ type: 'jpeg', quality: 92 }));
  await p.close();
}
async function foreignQrSvg(data) {
  const p = await browser.newPage();
  await p.setContent('<body></body>');
  await p.addScriptTag({ url: BASE + 'vendor/qrcode.min.js' });
  const svg = await p.evaluate((d) => { const q = qrcode(0, 'M'); q.addData(d); q.make(); return q.createSvgTag(5, 2); }, data);
  await p.close();
  return svg;
}

await filmQr(await foreignQrSvg('https://example.com/beerpong/?r=AB3K'));

// Host opens a duel and shows its lobby QR.
const host = await phone(ctx, 'h1');
await setName(host, 'Hosti');
await host.click('[data-act="host"]');
await host.waitForSelector('.qr .box svg');
const code = (await host.locator('.bigcode').innerText()).trim();
const lobbySvg = await host.locator('.qr .box').innerHTML();
await host.screenshot({ path: `${OUT}/qr-01-host-lobby.png` });

// Guest: scanner button on the start screen.
const guest = await phone(ctx, 'g1');
await setName(guest, 'Gasti');
check('scan button visible', await guest.locator('[data-act="scan"]').isVisible());
await guest.screenshot({ path: `${OUT}/qr-02-guest-start.png` });

// Foreign code: refused with a message, scanner stays open, camera released on cancel.
await guest.click('[data-act="scan"]');
await guest.waitForSelector('#scanner video');
try { await waitText(guest, 'kein Code dieser App'); check('foreign code refused', true); } catch (e) { check('foreign code refused', false, (await text(guest)).slice(0, 200)); }
check('still on start screen', !(await text(guest)).includes('Raum ' + code));
await guest.screenshot({ path: `${OUT}/qr-03-foreign-refused.png` });
await guest.click('[data-scan="close"]');
check('scanner closed on cancel', (await guest.locator('#scanner').count()) === 0);
check('camera released on cancel', (await liveTracks(guest)) === 0);

// Real lobby code: guest joins the room without leaving the page.
await filmQr(lobbySvg);
const urlBefore = guest.url();
await guest.click('[data-act="scan"]');
try { await waitText(guest, 'Raum ' + code, 10000); check('guest joined by scan', true, 'code ' + code); } catch (e) { check('guest joined by scan', false, (await text(guest)).slice(0, 200)); }
check('page not navigated', guest.url() === urlBefore, guest.url());
check('scanner closed on hit', (await guest.locator('#scanner').count()) === 0);
check('camera released on hit', (await liveTracks(guest)) === 0);
try { await waitText(host, 'Gasti'); check('host sees guest', true); } catch (e) { check('host sees guest', false); }
await guest.screenshot({ path: `${OUT}/qr-04-guest-in-room.png` });
await host.screenshot({ path: `${OUT}/qr-05-host-with-guest.png` });

// Camera denied: clear message, code field still usable. A second browser that answers
// every permission prompt with "deny", as if the user tapped "Nicht erlauben".
const denyBrowser = await chromium.launch({ channel: 'chromium', args: ['--use-fake-device-for-media-stream', '--deny-permission-prompts'] });
const ctxDenied = await denyBrowser.newContext(phoneOpts);
const denied = await phone(ctxDenied, 'g2');
await setName(denied, 'Gasti');
await denied.click('[data-act="scan"]');
try { await waitText(denied, 'Kamera nicht erlaubt'); check('denied camera explained', true); } catch (e) { check('denied camera explained', false, (await text(denied)).slice(0, 300)); }
check('scanner closed on denial', (await denied.locator('#scanner').count()) === 0);
check('code field usable after denial', await denied.locator('#jcode').isEditable());
await denied.screenshot({ path: `${OUT}/qr-06-camera-denied.png` });
await denyBrowser.close();

// Plain http on a LAN address: no scanner button, a note says why.
if (LAN) {
  const ctxLan = await browser.newContext(phoneOpts);
  const lan = await phone(ctxLan, 'g3', LAN);
  await setName(lan, 'Gasti');
  check('http: no scan button', (await lan.locator('[data-act="scan"]').count()) === 0);
  check('http: note shown', (await text(lan)).includes('nur über https'));
  await lan.screenshot({ path: `${OUT}/qr-07-http-lan.png` });
  await ctxLan.close();
} else console.log('SKIP http LAN check (no second argument)');

await browser.close();
check('no console errors', errors.length === 0, errors.join(' | '));
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
