// Headless check of the name prompt (Sub PRD F-01, D-17, AC-16).
// First start asks for the name, a saved name survives a reload, the name can be changed,
// and a join link opened without a saved name asks the name first and then joins the room.
// Each ?dev= profile has its own storage, so every phone below starts without a name.
//
//   python3 -m http.server 8124 &
//   PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node scripts/name-prompt.mjs http://localhost:8124/
//
// Screenshots go to shots/ (ignored by git). Exits non-zero on a failed check or a console error.
import { mkdirSync } from 'node:fs';

const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const BASE = process.argv[2] || 'http://localhost:8124/';
const OUT = 'shots';
mkdirSync(OUT, { recursive: true });

const errors = [];
let failed = 0;
function check(id, ok, info) {
  console.log((ok ? 'PASS ' : 'FAIL ') + id + (info ? '  ' + info : ''));
  if (!ok) failed++;
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
async function phone(dev, query = '') {
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(dev + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push(dev + ': ' + e.message));
  await page.goto(BASE + '?net=bc&dev=' + dev + query);
  return page;
}
const text = (p) => p.locator('#app').innerText();
const waitText = (p, t, timeout = 8000) => p.waitForFunction((s) => document.querySelector('#app').innerText.toLowerCase().includes(s.toLowerCase()), t, { timeout });
const has = async (p, sel) => (await p.locator(sel).count()) > 0;
const stored = (p, dev) => p.evaluate((k) => localStorage.getItem(k), 'wurfbp-' + dev + ':name');

/* ---------- first start ---------- */
const A = await phone('n1');
await A.waitForSelector('#myname');
check('first start: name screen', await has(A, '[data-act="savename"]'));
check('first start: no menu behind it', !(await has(A, '[data-act="host"]')) && !(await has(A, '[data-act="tourhost"]')));
await A.screenshot({ path: `${OUT}/name-01-first-start.png` });

await A.fill('#myname', '   ');
await A.click('[data-act="savename"]');
check('blank name refused', (await text(A)).includes('Bitte gib einen Namen ein') && !(await has(A, '[data-act="host"]')));
check('blank name not stored', (await stored(A, 'n1')) === null);
await A.screenshot({ path: `${OUT}/name-02-blank-refused.png` });

await A.fill('#myname', 'abcdefghijklmnopqrstuvwxyz');
check('field caps at 16 characters', (await A.inputValue('#myname')).length === 16);
await A.fill('#myname', '  Dennis    Fink ');
await A.press('#myname', 'Enter');
await A.waitForSelector('[data-act="editname"]');
check('saved name trimmed', (await A.locator('#mename').innerText()) === 'Dennis Fink', await A.locator('#mename').innerText());
check('saved name in localStorage', (await stored(A, 'n1')) === '"Dennis Fink"', await stored(A, 'n1'));
check('menu after save', await has(A, '[data-act="host"]'));
check('no big name field in menu', !(await has(A, '#myname')));
await A.screenshot({ path: `${OUT}/name-03-menu.png` });

/* ---------- reload ---------- */
await A.reload();
await A.waitForSelector('[data-act="host"]');
check('reload: straight to menu', !(await has(A, '#myname')));
check('reload: name kept', (await A.locator('#mename').innerText()) === 'Dennis Fink');

/* ---------- change ---------- */
await A.click('[data-act="editname"]');
check('change: field prefilled', (await A.inputValue('#myname')) === 'Dennis Fink');
await A.screenshot({ path: `${OUT}/name-04-change.png` });
await A.fill('#myname', 'Egal');
await A.click('[data-act="cancelname"]');
check('change: cancel keeps old name', (await A.locator('#mename').innerText()) === 'Dennis Fink' && (await stored(A, 'n1')) === '"Dennis Fink"');
await A.click('[data-act="editname"]');
await A.fill('#myname', 'Tim');
await A.click('[data-act="savename"]');
await A.waitForSelector('[data-act="editname"]');
await A.reload();
await A.waitForSelector('[data-act="editname"]');
check('change: new name after reload', (await A.locator('#mename').innerText()) === 'Tim');

/* ---------- join link without a name ---------- */
await A.click('[data-act="host"]');
await waitText(A, 'Spieler (1/6)'); // a room holds up to six since F-05
const code = (await A.locator('.bigcode').innerText()).trim();
check('host uses saved name', (await text(A)).includes('Tim'));

const B = await phone('n2', '&r=' + code);
await B.waitForSelector('#myname');
check('link: name screen first', !(await has(B, '[data-act="joinurl"]')) && (await text(B)).includes(code));
check('link: button says join', (await B.locator('[data-act="savename"]').innerText()).includes('beitreten'));
await B.screenshot({ path: `${OUT}/name-05-link-no-name.png` });
await B.fill('#myname', 'Gast Ina');
await B.click('[data-act="savename"]');
try { await waitText(B, 'Spieler (2/6)'); check('link: in the room after one tap', true); } catch (e) { check('link: in the room after one tap', false, (await text(B)).slice(0, 200)); }
try { await waitText(A, 'Gast Ina'); check('host sees the guest name', true); } catch (e) { check('host sees the guest name', false); }
await B.screenshot({ path: `${OUT}/name-06-link-joined.png` });

/* ---------- leave keeps the name ---------- */
await B.click('[data-act="leave"]');
await B.click('[data-act="leave"]');
await B.waitForSelector('[data-act="editname"]');
check('leave: name kept', (await B.locator('#mename').innerText()) === 'Gast Ina');
await B.goto(BASE + '?net=bc&dev=n2');
await B.waitForSelector('[data-act="editname"]');
check('reopen: name kept', (await B.locator('#mename').innerText()) === 'Gast Ina');

/* ---------- profiles stay apart ---------- */
const C = await phone('n3');
await C.waitForSelector('#myname');
check('other ?dev= profile has its own storage', (await C.inputValue('#myname')) === '');

check('no console errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exit(failed ? 1 : 0);
