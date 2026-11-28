'use strict';
// Swipe-to-throw feel prototype. World units are meters, y is up, z points away from the player.

const cv = document.getElementById('c');
const ctx = cv.getContext('2d');
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------- constants ----------
const G = 9.81;
const STEP = 1 / 480;
const BR = 0.02;                 // ball radius
const CR = 0.055, CRB = 0.038;   // cup radius top / bottom
const CH = 0.12;                 // cup height
const TW = 0.32, TZ0 = -0.2, TZ1 = 1.5; // table half width, near and far edge
const START = { x: 0, y: 0.15, z: -0.05 };
const VY0 = 2.4, VZ0 = 2.39;     // launch velocity that reaches the rack center
const CAM = { x: 0, y: 0.75, z: -0.45 };
const TH = Math.atan2(0.75, 1.45);
const ST = Math.sin(TH), CT = Math.cos(TH);

const tune = { ref: 2.2, assist: 0.35, side: 0.45 };

// ---------- view ----------
let W = 0, H = 0, F = 1, cx = 0, cy = 0;
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  W = window.innerWidth; H = window.innerHeight;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  F = Math.min(W * 1.5, H * 0.85);
  cx = W / 2; cy = H * 0.42;
}
function proj(x, y, z) {
  const dx = x - CAM.x, dy = y - CAM.y, dz = z - CAM.z;
  const yc = dy * CT + dz * ST, zc = -dy * ST + dz * CT;
  const s = F / zc;
  return { x: cx + dx * s, y: cy - yc * s, s };
}
// Screen point back to the vertical world plane at depth z.
function unproj(sx, sy, z) {
  const dz = z - CAM.z, k = (cy - sy) / F;
  const dy = dz * (k * CT - ST) / (CT + k * ST);
  const zc = -dy * ST + dz * CT;
  return { x: CAM.x + (sx - cx) * zc / F, y: CAM.y + dy };
}
// Flattening of a horizontal circle seen from the camera.
function squash(x, y, z) {
  const d = Math.hypot(x - CAM.x, y - CAM.y, z - CAM.z);
  return clamp((CAM.y - y) / d, 0.05, 1);
}

// ---------- theme ----------
let pal = {};
function readPalette() {
  const cs = getComputedStyle(document.documentElement);
  for (const k of ['base', 'mantle', 'surface0', 'surface1', 'overlay', 'text', 'subtext', 'red', 'maroon', 'green', 'blue', 'ball']) {
    pal[k] = cs.getPropertyValue('--' + k).trim();
  }
}

// ---------- audio and haptics ----------
let ac = null;
function unlockAudio() {
  if (!ac) {
    const A = window.AudioContext || window.webkitAudioContext;
    if (A) ac = new A();
  }
  if (ac && ac.state === 'suspended') ac.resume();
}
function tone(f0, f1, dur, type, vol) {
  if (!ac) return;
  const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(ac.destination);
  o.start(t); o.stop(t + dur);
}
function buzz(ms) { if (navigator.vibrate) navigator.vibrate(ms); }

// ---------- state ----------
let cups = [], ball = null, trail = [], popups = [];
let throws = 0, hits = 0, clearedT = 0, clearedMsg = '';

function rack() {
  cups = [];
  const s = 0.115, rowDz = s * 0.866, z0 = 1.05;
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i <= row; i++) {
      cups.push({ x: (i - row / 2) * s, z: z0 + row * rowDz, sink: 0 });
    }
  }
}
function newBall() {
  ball = { x: START.x, y: START.y, z: START.z, vx: 0, vy: 0, vz: 0, state: 'ready', t: 0, bounces: 0, hidden: false, doneT: 0, scored: false };
  trail = [];
}
function resetGame() {
  throws = 0; hits = 0; clearedT = 0; clearedMsg = '';
  rack(); newBall(); updateHud();
}
function updateHud() {
  $('stats').textContent = 'throws ' + throws + ' · hits ' + hits + ' · cups ' + cups.filter((c) => !c.sink).length;
}

// ---------- input ----------
let pid = null, samples = [], dragOff = { x: 0, y: 0 };

function addSample(e) {
  samples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
  if (samples.length > 40) samples.shift();
}
cv.addEventListener('pointerdown', (e) => {
  unlockAudio();
  if (pid !== null || !ball || (ball.state !== 'ready' && ball.state !== 'return')) return;
  pid = e.pointerId;
  try { cv.setPointerCapture(pid); } catch (_) { /* not critical */ }
  const g = unproj(e.clientX, e.clientY, START.z);
  dragOff = { x: ball.x - g.x, y: ball.y - g.y };
  samples = [];
  addSample(e);
  ball.state = 'drag';
  e.preventDefault();
});
cv.addEventListener('pointermove', (e) => {
  if (e.pointerId !== pid || ball.state !== 'drag') return;
  const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  if (list.length) list.forEach(addSample); else addSample(e);
  const g = unproj(e.clientX, e.clientY, START.z);
  ball.x = clamp(g.x + dragOff.x, -0.3, 0.3);
  ball.y = clamp(g.y + dragOff.y, 0.04, 0.5);
  e.preventDefault();
});
function endDrag(e, cancelled) {
  if (e.pointerId !== pid) return;
  pid = null;
  if (!ball || ball.state !== 'drag') return;
  ball.state = 'return';
  if (cancelled || samples.length < 2) return;
  const last = samples[samples.length - 1];
  if (e.timeStamp - last.t > 80) return; // finger rested before release: no throw
  let first = last;
  for (let i = samples.length - 1; i >= 0; i--) {
    if (last.t - samples[i].t > 90) break;
    first = samples[i];
  }
  const dt = (last.t - first.t) / 1000;
  if (dt < 0.012) return;
  const vxPx = (last.x - first.x) / dt, vyPx = (last.y - first.y) / dt;
  const up = -vyPx / H; // swipe speed in screen heights per second
  if (up < 0.5) return;
  launch(up, Math.atan2(vxPx, -vyPx));
}
cv.addEventListener('pointerup', (e) => endDrag(e, false));
cv.addEventListener('pointercancel', (e) => endDrag(e, true));

function launch(up, angle) {
  // Range grows roughly with v squared, so take the root to keep range close to linear in swipe speed.
  const range = clamp(Math.pow(up / tune.ref, 0.7), 0.35, 1.9);
  const k = Math.sqrt(range);
  const vy = VY0 * k;
  let vz = VZ0 * k;
  let vx = vz * Math.tan(clamp(angle, -1.2, 1.2) * tune.side);

  // Aim assist: pull the landing point at rim height toward the nearest cup.
  const t = (vy + Math.sqrt(vy * vy + 2 * G * Math.max(0, ball.y - CH))) / G;
  let lx = ball.x + vx * t, lz = ball.z + vz * t;
  let best = null, bestD = 0.14;
  for (const c of cups) {
    if (c.sink) continue;
    const d = Math.hypot(c.x - lx, c.z - lz);
    if (d < bestD) { bestD = d; best = c; }
  }
  if (best && tune.assist > 0) {
    lx += (best.x - lx) * tune.assist;
    lz += (best.z - lz) * tune.assist;
    vx = (lx - ball.x) / t;
    vz = (lz - ball.z) / t;
  }

  ball.vx = vx; ball.vy = vy; ball.vz = vz;
  ball.state = 'fly'; ball.t = 0; ball.bounces = 0;
  throws++;
  updateHud();
  $('last').textContent = 'last: ' + up.toFixed(2) + ' h/s, ' + (angle * 180 / Math.PI).toFixed(0) + '°';
  tone(300, 520, 0.08, 'sine', 0.08);
}

// ---------- simulation ----------
function finish(scored) {
  ball.state = 'done'; ball.doneT = 0; ball.scored = scored;
  if (scored) ball.hidden = true;
}
function score(c) {
  c.sink = 0.0001;
  hits++;
  const p = proj(c.x, CH, c.z);
  popups.push({ x: p.x, y: p.y, t: 0 });
  tone(520, 170, 0.2, 'sine', 0.3);
  buzz(35);
  finish(true);
  updateHud();
}
function flyStep(dt) {
  const b = ball;
  b.t += dt;
  b.vy -= G * dt;
  b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;

  // table
  if (b.y < BR && b.y > -0.03 && b.vy < 0 && Math.abs(b.x) < TW && b.z > TZ0 && b.z < TZ1) {
    b.y = BR;
    if (-b.vy > 0.5) { tone(900, 600, 0.04, 'triangle', 0.12); buzz(8); }
    b.vy = -b.vy * 0.72;
    if (b.vy < 0.25) b.vy = 0;
    b.vx *= 0.9; b.vz *= 0.9;
    b.bounces++;
  }

  // cups
  for (const c of cups) {
    if (c.sink) continue;
    const dx = b.x - c.x, dz = b.z - c.z, d = Math.hypot(dx, dz);
    if (d >= CR + BR || b.y >= CH + BR) continue;
    if (d < CR && b.y < CH - BR * 0.5) { score(c); return; }
    const nx = d > 1e-6 ? dx / d : 1, nz = d > 1e-6 ? dz / d : 0;
    const rd = d - CR, ry = b.y - CH, dist = Math.hypot(rd, ry);
    if (dist < BR && dist > 1e-6) {
      // rim: bounce off the nearest point of the rim circle
      const Nx = nx * rd / dist, Ny = ry / dist, Nz = nz * rd / dist;
      const push = BR - dist;
      b.x += Nx * push; b.y += Ny * push; b.z += Nz * push;
      const vn = b.vx * Nx + b.vy * Ny + b.vz * Nz;
      if (vn < 0) {
        b.vx -= 1.45 * vn * Nx; b.vy -= 1.45 * vn * Ny; b.vz -= 1.45 * vn * Nz;
        if (vn < -0.4) { tone(1500, 1100, 0.03, 'square', 0.05); buzz(8); }
      }
    } else if (d > CR && b.y < CH) {
      // outer wall
      b.x = c.x + nx * (CR + BR); b.z = c.z + nz * (CR + BR);
      const vn = b.vx * nx + b.vz * nz;
      if (vn < 0) {
        b.vx -= 1.5 * vn * nx; b.vz -= 1.5 * vn * nz;
        if (vn < -0.4) tone(700, 500, 0.04, 'triangle', 0.08);
      }
    }
  }

  if (b.y < -0.4 || b.z > TZ1 + 1 || b.t > 4 || b.bounces >= 5) finish(false);
}
function step(dt) {
  for (const c of cups) if (c.sink) c.sink += dt;
  if (cups.some((c) => c.sink > 0.4)) {
    cups = cups.filter((c) => !(c.sink > 0.4));
    if (!cups.length) { clearedT = 1.6; clearedMsg = 'cleared in ' + throws + ' throws'; }
  }
  if (clearedT > 0) {
    clearedT -= dt;
    if (clearedT <= 0) resetGame();
    return;
  }
  if (!ball) return;
  if (ball.state === 'fly') {
    flyStep(dt);
  } else if (ball.state === 'return') {
    const k = Math.min(1, 14 * dt);
    ball.x += (START.x - ball.x) * k; ball.y += (START.y - ball.y) * k;
    if (Math.hypot(ball.x - START.x, ball.y - START.y) < 0.002) ball.state = 'ready';
  } else if (ball.state === 'done') {
    ball.doneT += dt;
    if (ball.doneT > (ball.scored ? 0.6 : 0.25)) newBall();
  }
}

// ---------- rendering ----------
function drawTable() {
  const a = proj(-TW, 0, TZ0), b = proj(TW, 0, TZ0), c = proj(TW, 0, TZ1), d = proj(-TW, 0, TZ1);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.closePath();
  ctx.fillStyle = pal.surface0; ctx.fill();
  ctx.strokeStyle = pal.overlay; ctx.lineWidth = 1; ctx.stroke();
  const m0 = proj(0, 0, TZ0), m1 = proj(0, 0, TZ1);
  ctx.beginPath(); ctx.moveTo(m0.x, m0.y); ctx.lineTo(m1.x, m1.y);
  ctx.strokeStyle = pal.surface1; ctx.stroke();
}
function drawCup(c) {
  const top = proj(c.x, CH, c.z), bot = proj(c.x, 0, c.z);
  const rt = CR * top.s, rb = CRB * bot.s;
  const et = squash(c.x, CH, c.z), eb = squash(c.x, 0, c.z);
  ctx.globalAlpha = c.sink ? clamp(1 - c.sink / 0.4, 0, 1) : 1;
  ctx.beginPath();
  ctx.moveTo(top.x - rt, top.y);
  ctx.lineTo(bot.x - rb, bot.y);
  ctx.ellipse(bot.x, bot.y, rb, rb * eb, 0, Math.PI, 0, true);
  ctx.lineTo(top.x + rt, top.y);
  ctx.closePath();
  ctx.fillStyle = pal.red; ctx.fill();
  ctx.beginPath(); ctx.ellipse(top.x, top.y, rt, rt * et, 0, 0, Math.PI * 2);
  ctx.fillStyle = pal.maroon; ctx.fill();
  ctx.strokeStyle = pal.base; ctx.lineWidth = 1; ctx.stroke();
  ctx.beginPath(); ctx.ellipse(top.x, top.y + rt * et * 0.1, rt * 0.82, rt * et * 0.8, 0, 0, Math.PI * 2);
  ctx.fillStyle = c.sink ? pal.green : pal.mantle; ctx.fill();
  ctx.globalAlpha = 1;
}
function drawShadow() {
  const b = ball;
  if (b.hidden || b.y < 0 || Math.abs(b.x) > TW || b.z < TZ0 || b.z > TZ1) return;
  const p = proj(b.x, 0, b.z);
  const r = BR * p.s * (1 + b.y * 1.5);
  ctx.globalAlpha = 0.35 / (1 + b.y * 4);
  ctx.beginPath(); ctx.ellipse(p.x, p.y, r, r * squash(b.x, 0, b.z), 0, 0, Math.PI * 2);
  ctx.fillStyle = '#000'; ctx.fill();
  ctx.globalAlpha = 1;
}
function drawBall() {
  const b = ball;
  if (b.hidden) return;
  for (let i = 0; i < trail.length; i++) {
    const q = trail[i], p = proj(q.x, q.y, q.z);
    ctx.globalAlpha = 0.25 * (i + 1) / trail.length;
    ctx.beginPath(); ctx.arc(p.x, p.y, BR * p.s * 0.7, 0, Math.PI * 2);
    ctx.fillStyle = pal.ball; ctx.fill();
  }
  ctx.globalAlpha = 1;
  const p = proj(b.x, b.y, b.z), r = BR * p.s;
  ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fillStyle = pal.ball; ctx.fill();
  ctx.strokeStyle = pal.overlay; ctx.lineWidth = 1; ctx.stroke();
}
function draw(dt) {
  ctx.fillStyle = pal.base; ctx.fillRect(0, 0, W, H);
  drawTable();
  if (ball) drawShadow();

  const sorted = cups.slice().sort((a, b) => b.z - a.z);
  let ballDrawn = !ball;
  for (const c of sorted) {
    if (!ballDrawn && ball.z > c.z) { drawBall(); ballDrawn = true; }
    drawCup(c);
  }
  if (!ballDrawn) drawBall();

  ctx.font = '600 16px "IBM Plex Mono", ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  for (const p of popups) {
    p.t += dt;
    ctx.globalAlpha = clamp(1 - p.t / 0.7, 0, 1);
    ctx.fillStyle = pal.green;
    ctx.fillText('+1', p.x, p.y - 16 - p.t * 50);
  }
  ctx.globalAlpha = 1;
  popups = popups.filter((p) => p.t < 0.7);

  ctx.fillStyle = pal.subtext;
  ctx.font = '13px "IBM Plex Mono", ui-monospace, Menlo, monospace';
  if (clearedT > 0) {
    ctx.fillStyle = pal.text;
    ctx.fillText(clearedMsg, cx, H * 0.3);
  } else if (throws === 0 && ball && ball.state === 'ready') {
    const p = proj(START.x, START.y, START.z);
    ctx.fillText('swipe up to throw', p.x, p.y + 44);
  }
}

// ---------- loop ----------
let lastT = performance.now(), acc = 0, trailT = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  acc += dt;
  while (acc >= STEP) { step(STEP); acc -= STEP; }
  if (ball && ball.state === 'fly') {
    trailT += dt;
    if (trailT > 0.012) {
      trailT = 0;
      trail.push({ x: ball.x, y: ball.y, z: ball.z });
      if (trail.length > 12) trail.shift();
    }
  }
  draw(dt);
  requestAnimationFrame(frame);
}

// ---------- ui ----------
function bindSlider(id, out, key) {
  const el = $(id);
  const sync = () => { tune[key] = parseFloat(el.value); $(out).textContent = tune[key].toFixed(2); };
  el.addEventListener('input', sync);
  sync();
}
bindSlider('sRef', 'vRef', 'ref');
bindSlider('sAssist', 'vAssist', 'assist');
bindSlider('sSide', 'vSide', 'side');
$('bTune').addEventListener('click', () => { $('panel').hidden = !$('panel').hidden; });
$('bReset').addEventListener('click', resetGame);
$('bTheme').addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  readPalette();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readPalette);
window.addEventListener('resize', resize);
document.addEventListener('touchmove', (e) => {
  if (e.target === cv) e.preventDefault();
}, { passive: false });

resize();
readPalette();
resetGame();
requestAnimationFrame(frame);
