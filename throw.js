// Swipe-to-throw feel prototype. World units are meters, y is up, z points away from the player.
// Rendering: Three.js (vendored in ./vendor). Input, launch mapping and physics are identical to v1-2d/.
import * as THREE from './vendor/three.module.min.js';

const cv = document.getElementById('c');     // transparent 2D overlay: text and pointer input
const glc = document.getElementById('gl');   // WebGL canvas underneath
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

// Debug hook, inert without URL parameters:
//   ?demo=up,angleDeg[,freezeSeconds]  auto-launch a known throw, optionally freeze the sim that long after launch
//   ?theme=dark|light                  force a theme
//   ?debug=1                           expose window.__throw for automated checks
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo') ? params.get('demo').split(',').map(Number) : null;
const DEBUG = DEMO !== null || params.has('debug');
if (params.get('theme') === 'dark' || params.get('theme') === 'light') {
  document.documentElement.dataset.theme = params.get('theme');
}

// ---------- view ----------
// proj/unproj are the same pinhole model as in v1. The Three.js camera is set up to match it exactly
// (same position, pitch, focal length and vertical principal point), so drag mapping is unchanged.
let W = 0, H = 0, F = 1, cx = 0, cy = 0;
const renderer = new THREE.WebGLRenderer({ canvas: glc, antialias: true, powerPreference: 'high-performance' });
const camera = new THREE.PerspectiveCamera(60, 1, 0.08, 30);
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  F = Math.min(W * 1.5, H * 0.85);
  cx = W / 2; cy = H * 0.42;
  renderer.setPixelRatio(dpr);
  renderer.setSize(W, H, false);
  camera.fov = 2 * Math.atan(H / (2 * F)) * 180 / Math.PI;
  camera.aspect = W / H;
  camera.updateProjectionMatrix();
  // Shift the principal point from the screen center up to cy.
  camera.projectionMatrix.elements[9] = -(1 - 2 * cy / H);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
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

// ---------- theme ----------
let pal = {};
function readPalette() {
  const cs = getComputedStyle(document.documentElement);
  for (const k of ['base', 'mantle', 'surface0', 'surface1', 'overlay', 'text', 'subtext', 'red', 'maroon', 'green', 'blue', 'ball']) {
    pal[k] = cs.getPropertyValue('--' + k).trim();
  }
}
function isDark() {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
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
// iOS Safari has no vibration API. Toggling a native switch control gives one
// system haptic tick (iOS 18+), so a hidden switch is clicked through its label.
function iosTick() {
  const label = document.createElement('label');
  label.style.display = 'none';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  label.appendChild(input);
  document.head.appendChild(label);
  label.click();
  label.remove();
}
function buzz(ms) {
  if (navigator.vibrate) { navigator.vibrate(ms); return; }
  iosTick();
  if (ms >= 30) { setTimeout(iosTick, 70); setTimeout(iosTick, 140); } // stronger event: three ticks
}

// ---------- state ----------
let cups = [], ball = null, trail = [], popups = [];
let throws = 0, hits = 0, clearedT = 0, clearedMsg = '';
// The loop only simulates and renders while a game is on screen (the menu covers it otherwise).
let active = false;
// Duel mode: { limit, onUpdate(throws, hits), onDone(hits) }. null means endless practice.
let match = null, matchOver = false;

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
  $('hudsub').textContent = match
    ? 'Wurf ' + throws + '/' + match.limit
    : 'Übung · ' + throws + (throws === 1 ? ' Wurf' : ' Würfe');
  $('hudhits').textContent = hits + ' Treffer';
  if (match && match.onUpdate) match.onUpdate(throws, hits);
}
function endMatch() {
  matchOver = true;
  ball.hidden = true;
  const m = match, h = hits;
  setTimeout(() => { if (match === m && m.onDone) m.onDone(h); }, 500);
}
function startGame(cfg) {
  match = cfg || null; matchOver = false;
  $('stage').hidden = false;
  resize();
  resetGame();
  lastT = performance.now(); acc = 0;
  active = true;
}
function stopGame() {
  active = false; match = null;
  $('stage').hidden = true;
}
export const Game = {
  start: startGame,
  stop: stopGame,
  setInfo(text) { $('hudinfo').textContent = text || ''; },
  onAbort: null,
};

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
  buzz(8);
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
    if (!cups.length && !match) { clearedT = 1.6; clearedMsg = 'Abgeräumt in ' + throws + ' Würfen'; }
  }
  if (matchOver) return;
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
    if (ball.doneT > (ball.scored ? 0.6 : 0.25)) {
      if (match && throws >= match.limit) endMatch(); else newBall();
    }
  }
}

// ---------- scene ----------
// Three.js is right-handed, the game projection is left-handed (x right, y up, z away),
// so game x is mirrored when placing objects: three.x = -game.x. The scene itself is symmetric.
const FLOOR_Y = -0.75;
const WALL_Z = 3.6;
const LIQ_Y = 0.095;             // liquid surface height inside a cup
const cupR = (y) => CRB + (CR - CRB) * y / CH;

renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
camera.position.set(CAM.x, CAM.y, CAM.z);
camera.lookAt(0, 0, 1.0);

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function canvasTex(w, h, paint, srgb = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  paint(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return t;
}
// Wood grain along the canvas y axis, in planks side by side.
function paintWood(g, w, h, planks, base, rnd, opts = {}) {
  const pw = w / planks, k = opts.scale || 1;
  for (let p = 0; p < planks; p++) {
    const x0 = p * pw;
    const l = (rnd() - 0.5) * (opts.vary || 10);
    g.fillStyle = `hsl(${base[0] + (rnd() - 0.5) * 4}, ${base[1]}%, ${base[2] + l}%)`;
    g.fillRect(x0, 0, pw + 1, h);
    const n = Math.round(pw * 0.9 / k);
    for (let i = 0; i < n; i++) {
      const x = x0 + rnd() * pw;
      const dark = rnd() < 0.7;
      g.strokeStyle = dark ? `rgba(60,32,10,${0.04 + rnd() * 0.1})` : `rgba(255,225,170,${0.03 + rnd() * 0.07})`;
      g.lineWidth = (0.5 + rnd() * 1.6) * k;
      g.beginPath();
      let y = -20 + rnd() * h * 0.3;
      const len = h * (0.3 + rnd() * 0.9);
      g.moveTo(x, y);
      const amp = (1 + rnd() * 4) * k;
      for (let s = 1; s <= 6; s++) g.lineTo(x + Math.sin(s * 1.3 + i) * amp, y + len * s / 6);
      g.stroke();
    }
    if (opts.pores) {
      g.fillStyle = 'rgba(45,22,6,0.22)';
      for (let i = 0; i < pw * h / 220; i++) g.fillRect(x0 + rnd() * pw, rnd() * h, 1, 3 + rnd() * 9);
    }
    // a knot now and then
    if (rnd() < (opts.knots || 0.5)) {
      const kx = x0 + pw * (0.25 + rnd() * 0.5), ky = rnd() * h, kr = (4 + rnd() * 7) * k;
      for (let r = kr * 3; r > 1; r -= 1.5 * k) {
        g.strokeStyle = `rgba(50,26,8,${0.05 + 0.25 * (1 - r / (kr * 3))})`;
        g.lineWidth = k;
        g.beginPath(); g.ellipse(kx, ky, r * 0.6, r * 1.5, 0, 0, Math.PI * 2); g.stroke();
      }
    }
    g.fillStyle = 'rgba(30,15,5,0.55)';
    g.fillRect(x0 - 0.75 * k, 0, 1.5 * k, h);
  }
}

// --- table ---
const TL = TZ1 - TZ0, TMID = (TZ0 + TZ1) / 2;
const tableTopTex = canvasTex(1024, 2720, (g, w, h) => {
  const rnd = rng(7);
  paintWood(g, w, h, 5, [27, 38, 40], rnd, { vary: 6, knots: 0.6, scale: 2, pores: true });
  const px = w / (TW * 2);                       // pixels per meter
  const X = (x) => (x + TW) * px, Z = (z) => (z - TZ0) * px; // canvas top is the near edge
  g.strokeStyle = 'rgba(244,240,228,0.92)';
  g.lineJoin = 'miter';
  g.lineWidth = 0.012 * px;
  g.strokeRect(X(-TW + 0.03), Z(TZ0 + 0.03), (TW * 2 - 0.06) * px, (TL - 0.06) * px);
  g.lineWidth = 0.006 * px;
  g.beginPath(); g.moveTo(X(0), Z(TZ0 + 0.03)); g.lineTo(X(0), Z(0.9)); g.stroke();
  // distance marks every 25 cm
  for (let z = 0.25; z < 0.95; z += 0.25) {
    g.beginPath(); g.moveTo(X(-TW + 0.03), Z(z)); g.lineTo(X(-TW + 0.09), Z(z));
    g.moveTo(X(TW - 0.09), Z(z)); g.lineTo(X(TW - 0.03), Z(z)); g.stroke();
  }
  // rack triangle
  g.lineWidth = 0.008 * px;
  g.beginPath();
  g.moveTo(X(0), Z(0.955)); g.lineTo(X(0.2), Z(1.33)); g.lineTo(X(-0.2), Z(1.33)); g.closePath();
  g.stroke();
  // wear: light scuffs and dark specks
  for (let i = 0; i < 500; i++) {
    g.fillStyle = rnd() < 0.5 ? `rgba(255,240,210,${rnd() * 0.05})` : `rgba(40,20,5,${rnd() * 0.07})`;
    g.fillRect(rnd() * w, rnd() * h, 2 + rnd() * 28, 1 + rnd() * 3);
  }
});
const woodSideTex = canvasTex(256, 64, (g, w, h) => {
  g.save(); g.translate(0, h); g.rotate(-Math.PI / 2);
  paintWood(g, h, w, 1, [28, 44, 44], rng(11), { vary: 2, knots: 0 });
  g.restore();
});
const matTableTop = new THREE.MeshStandardMaterial({ map: tableTopTex, roughness: 0.42, metalness: 0 });
const matTableSide = new THREE.MeshStandardMaterial({ map: woodSideTex, roughness: 0.55 });
const matLeg = new THREE.MeshStandardMaterial({ color: 0x24201c, roughness: 0.5, metalness: 0.3 });

const table = new THREE.Group();
{
  const top = new THREE.Mesh(new THREE.PlaneGeometry(TW * 2, TL), matTableTop);
  top.rotation.x = -Math.PI / 2; top.position.set(0, 0, TMID);
  top.receiveShadow = true;
  const slab = new THREE.Mesh(new THREE.BoxGeometry(TW * 2, 0.03, TL), matTableSide);
  slab.position.set(0, -0.0152, TMID);
  slab.castShadow = true;
  const apron = new THREE.Mesh(new THREE.BoxGeometry(TW * 2 - 0.08, 0.07, TL - 0.1), matTableSide);
  apron.position.set(0, -0.065, TMID);
  apron.castShadow = true;
  table.add(top, slab, apron);
  for (const sx of [-1, 1]) for (const z of [TZ0 + 0.09, TZ1 - 0.09]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.045, -FLOOR_Y - 0.03, 0.045), matLeg);
    leg.position.set(sx * (TW - 0.07), (FLOOR_Y - 0.03) / 2, z);
    leg.castShadow = true;
    table.add(leg);
  }
}
scene.add(table);

// --- room ---
const floorTex = canvasTex(512, 512, (g, w, h) => {
  g.save(); g.translate(w, 0); g.rotate(Math.PI / 2);
  paintWood(g, h, w, 4, [28, 14, 62], rng(23), { vary: 12, knots: 0.3 });
  g.restore();
});
floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
floorTex.repeat.set(9, 9);
const matFloor = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.6, dithering: true });
const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), matFloor);
floor.rotation.x = -Math.PI / 2; floor.position.set(0, FLOOR_Y, 2);
floor.receiveShadow = true;
scene.add(floor);

const matWall = new THREE.MeshStandardMaterial({ roughness: 0.95, dithering: true });   // dithering hides banding in the soft gradients
const matPanel = new THREE.MeshStandardMaterial({ roughness: 0.6, dithering: true });
const room = new THREE.Group();
{
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(14, 4), matWall);
  wall.rotation.y = Math.PI; wall.position.set(0, FLOOR_Y + 2, WALL_Z);
  room.add(wall);
  // wainscot: panel, chair rail, baseboard and battens give scale and vertical references
  const box = (w, h, d, x, y, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), matPanel);
    m.position.set(x, y, z);
    room.add(m);
  };
  box(14, 0.95, 0.02, 0, FLOOR_Y + 0.475, WALL_Z - 0.01);
  box(14, 0.05, 0.05, 0, FLOOR_Y + 0.97, WALL_Z - 0.025);
  box(14, 0.12, 0.04, 0, FLOOR_Y + 0.06, WALL_Z - 0.02);
  for (let i = -6; i <= 6; i++) box(0.06, 0.8, 0.035, i * 0.55 + 0.27, FLOOR_Y + 0.53, WALL_Z - 0.0175);
}
scene.add(room);

// --- lights ---
const hemi = new THREE.HemisphereLight(0xffffff, 0x8a7a66, 1);
scene.add(hemi);
const LAMP = [0.16, 2.0, 0.3];    // pendant lamp above the table: shadows fall almost straight down, so the
                                  // ball shadow marks the spot under the ball
const lamp = new THREE.SpotLight(0xffffff, 20, 0, 0.62, 0.9, 2);
lamp.position.set(...LAMP);
lamp.target.position.set(0, 0, 0.65);
lamp.castShadow = true;
lamp.shadow.mapSize.set(2048, 2048);
lamp.shadow.camera.near = 0.8; lamp.shadow.camera.far = 5;
lamp.shadow.radius = 4;
lamp.shadow.bias = -0.0008;
lamp.shadow.normalBias = 0.004;
scene.add(lamp, lamp.target);
// Kicker without shadows, from below on the left, standing in for light bounced off the table. Seen from above,
// the tapered cup walls only catch highlights from below the horizon; this gives them their glossy streak.
const kicker = new THREE.DirectionalLight(0xffffff, 1);
kicker.position.set(1.35, -1.9, -0.7);
kicker.target.position.set(0, 0.06, 1.1);
scene.add(kicker, kicker.target);
// dim wash on the back wall so the room reads as a room
const wallLight = new THREE.PointLight(0xffffff, 1, 0, 2);
wallLight.position.set(-0.7, 0.35, WALL_Z - 1.5);
scene.add(wallLight);

// Environment map for reflections on cups, ball and varnish. Rendered once per theme from a tiny box room.
const pmrem = new THREE.PMREMGenerator(renderer);
const envCache = {};
function makeEnv(dark) {
  const s = new THREE.Scene();
  const hdr = (r, g, b) => new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), side: THREE.DoubleSide });
  const shell = new THREE.Mesh(new THREE.BoxGeometry(8, 5, 8),
    new THREE.MeshBasicMaterial({ color: dark ? new THREE.Color(0.012, 0.012, 0.02) : new THREE.Color(0.5, 0.47, 0.42), side: THREE.BackSide }));
  s.add(shell);
  // Cups are seen from above, so their walls mirror what lies below the horizon: the lit table and a low side light.
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), dark ? hdr(0.3, 0.17, 0.08) : hdr(0.55, 0.4, 0.27));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.8;
  s.add(ground);
  const lampDisc = new THREE.Mesh(new THREE.CircleGeometry(0.35, 24), dark ? hdr(14, 10.5, 6.5) : hdr(14, 13, 11));
  lampDisc.rotation.x = Math.PI / 2; lampDisc.position.set(...LAMP);
  s.add(lampDisc);
  const soft = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 2.2), dark ? hdr(1.6, 1.3, 1.0) : hdr(5, 4.8, 4.4));
  soft.position.set(1.3, 1.2, -2.6); soft.lookAt(0, 0.1, 1.1);
  s.add(soft);
  for (const sx of [-1, 1]) {
    const low = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 2.6), sx > 0 ? (dark ? hdr(5, 3.8, 2.4) : hdr(9, 8.6, 8)) : (dark ? hdr(1.2, 1.3, 2.2) : hdr(3, 3.2, 3.6)));
    low.position.set(sx * 2.4, -0.6, -1.4); low.lookAt(0, 0.1, 1.1);
    s.add(low);
  }
  if (!dark) {
    const win = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.4), hdr(5, 6, 7.5));
    win.rotation.y = -Math.PI / 2; win.position.set(3.9, 0.9, 0.3);
    s.add(win);
    const win2 = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2), hdr(2.2, 2.2, 2.2));
    win2.position.set(-0.5, 1.2, -3.9);
    s.add(win2);
  }
  const rt = pmrem.fromScene(s, 0.03, 0.1, 20);
  s.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  return rt;
}
const LOOK = {
  light: { bg: 0x5f7069, wall: 0x5d7068, panel: 0x7c8f86, floor: 0xa89c8c, hemi: 0.42, hemiSky: 0xfff7ea, hemiGround: 0x9a7a58,
           lamp: 0xfff0dc, lampI: 21, wallI: 4, kick: 0.9, kickC: 0xfff4e6, env: 0.65, exposure: 1.0, fog: [5, 16] },
  dark:  { bg: 0x0b0b12, wall: 0x4a4d6a, panel: 0x43465f, floor: 0x7a6a5c, hemi: 0.5, hemiSky: 0x7f8cf0, hemiGround: 0x8a5a30,
           lamp: 0xffd9aa, lampI: 30, wallI: 9, kick: 0.5, kickC: 0xffd9aa, env: 0.5, exposure: 1.0, fog: [4, 13] },
};
function applyTheme() {
  const dark = isDark(), L = dark ? LOOK.dark : LOOK.light;
  scene.background = new THREE.Color(L.bg);
  scene.fog = new THREE.Fog(L.bg, L.fog[0], L.fog[1]);
  matWall.color.set(L.wall); matPanel.color.set(L.panel); matFloor.color.set(L.floor);
  hemi.intensity = L.hemi; hemi.color.set(L.hemiSky); hemi.groundColor.set(L.hemiGround);
  lamp.color.set(L.lamp); lamp.intensity = L.lampI;
  wallLight.color.set(L.lamp); wallLight.intensity = L.wallI;
  kicker.color.set(L.kickC); kicker.intensity = L.kick;
  renderer.toneMappingExposure = L.exposure;
  const key = dark ? 'dark' : 'light';
  if (!envCache[key]) envCache[key] = makeEnv(dark);
  scene.environment = envCache[key].texture;
  scene.environmentIntensity = L.env;
}

// --- soft contact shadows (cheap ambient occlusion under cups and ball) ---
const blobTex = canvasTex(64, 64, (g, w) => {
  const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
  gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(0.55, 'rgba(0,0,0,0.75)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, w);
});
const blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
function makeBlob(opacity) {
  const m = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity, color: 0x000000 }));
  m.renderOrder = 1;
  return m;
}

// --- cups ---
const cupGeo = (() => {
  const P = (r, y) => new THREE.Vector2(r, y);
  const outer = [P(0, 0), P(CRB - 0.002, 0), P(CRB, 0.002)];
  // two shallow steps like on a party cup
  for (const y of [0.04, 0.078]) { outer.push(P(cupR(y) - 0.0004, y), P(cupR(y) + 0.0012, y + 0.003)); }
  outer.push(P(CR + 0.0002, CH - 0.004));
  const inner = [P(CR - 0.0035, CH - 0.003), P(CRB - 0.002, 0.004), P(0, 0.004)];
  const rimR = 0.0028;
  return {
    outer: new THREE.LatheGeometry(outer, 40),
    inner: new THREE.LatheGeometry(inner, 40),
    rim: new THREE.TorusGeometry(CR - 0.001, rimR, 8, 48).rotateX(Math.PI / 2).translate(0, CH - rimR, 0),
    liquid: new THREE.CircleGeometry(cupR(LIQ_Y) - 0.0035, 40).rotateX(-Math.PI / 2).translate(0, LIQ_Y, 0),
  };
})();
const liquidTex = canvasTex(128, 128, (g, w) => {
  const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
  gr.addColorStop(0, '#b06a12'); gr.addColorStop(0.8, '#c98a22'); gr.addColorStop(0.93, '#e9c877'); gr.addColorStop(1, '#f6e8bf');
  g.fillStyle = gr; g.fillRect(0, 0, w, w);
  const rnd = rng(5);
  for (let i = 0; i < 40; i++) {            // a few foam bubbles near the edge
    const a = rnd() * 6.283, r = w * (0.36 + rnd() * 0.12);
    g.fillStyle = `rgba(250,238,200,${0.25 + rnd() * 0.4})`;
    g.beginPath(); g.arc(w / 2 + Math.cos(a) * r, w / 2 + Math.sin(a) * r, 1 + rnd() * 2.5, 0, 6.283); g.fill();
  }
});
const cupMats = {
  outer: new THREE.MeshStandardMaterial({ color: 0xc4121c, roughness: 0.22, metalness: 0 }),
  inner: new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.45 }),
  rim: new THREE.MeshStandardMaterial({ color: 0xf6f4ee, roughness: 0.3 }),
  liquid: new THREE.MeshStandardMaterial({ map: liquidTex, roughness: 0.08, metalness: 0 }),
};
function makeCupVisual() {
  const g = new THREE.Group();
  const parts = {};
  for (const k of ['outer', 'inner', 'rim', 'liquid']) {
    const m = new THREE.Mesh(cupGeo[k], cupMats[k]);
    m.castShadow = k === 'outer' || k === 'rim';
    m.receiveShadow = true;
    parts[k] = m; g.add(m);
  }
  const blob = makeBlob(0.6);
  blob.scale.setScalar(CRB * 3.4); blob.position.y = 0.0012;
  g.add(blob);
  return { group: g, parts, blob, dying: false, t: 0, ghost: null, ripple: null };
}
const cupVis = new Map();   // sim cup -> visual
let dyingVis = [];          // visuals that outlive their sim cup for the removal animation

// --- ball ---
const ballTex = canvasTex(256, 128, (g, w, h) => {
  g.fillStyle = '#f3f1ea'; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(120,120,128,0.35)'; g.fillRect(0, h / 2 - 0.7, w, 1.4);   // seam
  g.fillStyle = '#d9541e';                                                     // small print, makes spin readable
  g.font = '700 15px ui-monospace, Menlo, monospace';
  g.textAlign = 'center';
  g.fillText('★★★', w * 0.25, h * 0.42);
  g.fillStyle = '#3a3f55';
  g.font = '600 9px ui-monospace, Menlo, monospace';
  g.fillText('40+', w * 0.25, h * 0.53);
});
const ballGeo = new THREE.SphereGeometry(BR, 32, 20);
const matBall = new THREE.MeshStandardMaterial({ map: ballTex, roughness: 0.32, metalness: 0 });
const ballMesh = new THREE.Mesh(ballGeo, matBall);
ballMesh.castShadow = true;
// The wide-angle projection stretches a sphere away from the image center into an egg. The holder squashes the
// ball by the same factor along that direction so it looks round, as it would to the eye. Purely visual.
const ballHolder = new THREE.Group();
ballHolder.add(ballMesh);
scene.add(ballHolder);
const ballSpin = new THREE.Quaternion();
const FWD = new THREE.Vector3(0, -ST, CT), UP = new THREE.Vector3(0, 1, 0);
const _r = new THREE.Vector3(), _u = new THREE.Vector3(), _qi = new THREE.Quaternion();
const ballBlob = makeBlob(0.5);
scene.add(ballBlob);
// short motion-blur streak: faint copies at the positions of the last few rendered frames
const streak = [];
for (let i = 0; i < 4; i++) {
  const m = new THREE.Mesh(ballGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
  m.visible = false; scene.add(m);
  streak.push(m);
}
let streakN = 0;

// --- splash particles ---
const matDrop = new THREE.MeshStandardMaterial({ color: 0xd9a03a, roughness: 0.1 });
const dropGeo = new THREE.SphereGeometry(0.004, 8, 6);
const drops = [];
for (let i = 0; i < 12; i++) {
  const m = new THREE.Mesh(dropGeo, matDrop);
  m.visible = false; scene.add(m);
  drops.push({ m, vx: 0, vy: 0, vz: 0, life: 0 });
}
const rippleGeo = new THREE.RingGeometry(0.72, 1, 32).rotateX(-Math.PI / 2);

let shake = 0, shakeT = 0;
const _q = new THREE.Quaternion(), _ax = new THREE.Vector3();

function startDying(c, v) {
  v.dying = true; v.t = 0;
  cupVis.delete(c);
  dyingVis.push(v);
  // own materials so this cup can fade without touching the others
  for (const k in v.parts) {
    const m = v.parts[k].material.clone();
    m.transparent = true;
    v.parts[k].material = m;
  }
  // the sim hides the ball on a hit; show it dropping into the drink instead
  if (ball && ball.hidden) {
    const gh = new THREE.Mesh(ballGeo, matBall.clone());
    gh.material.transparent = true;
    gh.position.set(-(ball.x - c.x), ball.y, ball.z - c.z);
    gh.quaternion.copy(ballSpin);
    gh.castShadow = true;
    v.group.add(gh); v.ghost = gh;
  }
  const rp = new THREE.Mesh(rippleGeo, new THREE.MeshBasicMaterial({ color: 0xfff3d0, transparent: true, opacity: 0.7, depthWrite: false }));
  rp.position.y = LIQ_Y + 0.001; rp.scale.setScalar(0.012);
  v.group.add(rp); v.ripple = rp;
  const rnd = Math.random;
  for (const d of drops) {
    const a = rnd() * 6.283, sp = 0.15 + rnd() * 0.35;
    d.m.position.set(-c.x + Math.cos(a) * 0.012, LIQ_Y + 0.005, c.z + Math.sin(a) * 0.012);
    d.vx = Math.cos(a) * sp; d.vz = Math.sin(a) * sp; d.vy = 0.7 + rnd() * 0.8;
    d.life = 0.45; d.m.visible = true;
  }
  shake = 1; shakeT = 0;
}
function disposeVisual(v) {
  scene.remove(v.group);
  if (v.dying) for (const k in v.parts) v.parts[k].material.dispose();
  v.blob.material.dispose();
  if (v.ghost) v.ghost.material.dispose();
  if (v.ripple) v.ripple.material.dispose();
}

// Copy sim state into the scene. dt is render time and only drives cosmetic animation.
function syncScene(dt) {
  // cups
  const alive = new Set(cups);
  for (const [c, v] of cupVis) {
    if (!alive.has(c)) { cupVis.delete(c); disposeVisual(v); }
  }
  for (const c of cups) {
    let v = cupVis.get(c);
    if (!v && !c.sink) {
      v = makeCupVisual();
      v.group.position.set(-c.x, 0, c.z);
      scene.add(v.group);
      cupVis.set(c, v);
    }
    if (v && c.sink) startDying(c, v);
  }
  for (const v of dyingVis) {
    v.t += dt;
    const t = v.t;
    if (v.ghost) {
      // settle into the drink, then bob
      const k = Math.min(1, 16 * dt);
      const gp = v.ghost.position;
      gp.x += (0 - gp.x) * k * 0.6; gp.z += (0.006 - gp.z) * k * 0.6;
      gp.y += (LIQ_Y + 0.006 + Math.sin(t * 22) * 0.003 * Math.max(0, 1 - t * 3) - gp.y) * k;
    }
    if (v.ripple) {
      const r = Math.min(1, t / 0.3);
      v.ripple.scale.setScalar(0.012 + r * 0.03);
      v.ripple.material.opacity = 0.7 * (1 - r);
    }
    // lift the cup away and fade it
    const u = clamp((t - 0.16) / 0.42, 0, 1);
    v.group.position.y = u * u * 0.32;
    const op = 1 - clamp((u - 0.45) / 0.55, 0, 1);
    for (const k in v.parts) v.parts[k].material.opacity = op;
    if (v.ghost) v.ghost.material.opacity = op;
    v.blob.material.opacity = 0.6 * (1 - clamp(u * 3, 0, 1));
    const cast = op > 0.5;
    v.parts.outer.castShadow = cast; v.parts.rim.castShadow = cast;
    if (v.ghost) v.ghost.castShadow = cast;
  }
  if (dyingVis.some((v) => v.t > 0.6)) {
    for (const v of dyingVis) if (v.t > 0.6) disposeVisual(v);
    dyingVis = dyingVis.filter((v) => v.t <= 0.6);
  }

  // splash drops
  for (const d of drops) {
    if (d.life <= 0) continue;
    d.life -= dt;
    d.vy -= G * dt;
    d.m.position.x += d.vx * dt; d.m.position.y += d.vy * dt; d.m.position.z += d.vz * dt;
    if (d.life <= 0 || d.m.position.y < 0.002) { d.life = 0; d.m.visible = false; }
  }

  // ball
  const b = ball;
  const show = !!b && !b.hidden;
  ballHolder.visible = show;
  ballBlob.visible = false;
  if (!show || b.state !== 'fly') streakN = 0;
  for (let i = 0; i < streak.length; i++) {
    streak[i].visible = i > 0 && i < streakN;
    streak[i].material.opacity = 0.16 / i;
    streak[i].scale.setScalar(1 - i * 0.08);
  }
  if (show) {
    ballHolder.position.set(-b.x, b.y, b.z);
    if (b.state === 'fly') {
      // cosmetic spin: roll axis follows the horizontal velocity
      const vh = Math.hypot(b.vx, b.vz);
      if (vh > 0.01) {
        _ax.set(b.vz, 0, b.vx).normalize();
        ballSpin.premultiply(_q.setFromAxisAngle(_ax, vh / BR * 0.3 * dt));
      }
    }
    _r.set(-b.x - CAM.x, b.y - CAM.y, b.z - CAM.z).normalize();
    const cosPhi = _r.dot(FWD);
    _u.copy(FWD).addScaledVector(_r, -cosPhi);
    if (_u.lengthSq() > 1e-8) {
      ballHolder.quaternion.setFromUnitVectors(UP, _u.normalize());
      ballHolder.scale.set(1, cosPhi, 1);
    } else {
      ballHolder.quaternion.identity(); ballHolder.scale.set(1, 1, 1);
    }
    ballMesh.quaternion.copy(_qi.copy(ballHolder.quaternion).invert()).multiply(ballSpin);
    // motion streak
    if (b.state === 'fly' && dt > 0) {
      for (let i = streak.length - 1; i > 0; i--) streak[i].position.copy(streak[i - 1].position);
      streak[0].position.copy(ballHolder.position);
      streakN = Math.min(streak.length, streakN + 1);
    } else if (b.state !== 'fly') streakN = 0;
    const overTable = Math.abs(b.x) < TW && b.z > TZ0 && b.z < TZ1 && b.y >= 0;
    const near = 1 - clamp((b.y - BR) / 0.09, 0, 1);
    if (overTable && near > 0) {
      ballBlob.visible = true;
      ballBlob.position.set(-b.x, 0.0014, b.z);
      ballBlob.scale.setScalar(BR * (2.2 + (b.y - BR) * 14));
      ballBlob.material.opacity = 0.55 * near;
    }
  }

  // light camera kick on a hit; decays well before the next ball can be thrown
  camera.position.set(CAM.x, CAM.y, CAM.z);
  if (shake > 0) {
    shakeT += dt;
    shake = Math.max(0, 1 - shakeT / 0.3);
    const a = 0.0035 * shake * shake;
    camera.position.x += Math.sin(shakeT * 70) * a;
    camera.position.y += Math.cos(shakeT * 53) * a;
  }
}

// ---------- rendering ----------
function label(text, x, y, color) {
  ctx.lineWidth = 2.5; ctx.lineJoin = 'round';
  ctx.strokeStyle = pal.base;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}
function drawOverlay(dt) {
  ctx.clearRect(0, 0, W, H);
  ctx.font = '20px "Bungee", system-ui, sans-serif';
  ctx.textAlign = 'center';
  for (const p of popups) {
    p.t += dt;
    ctx.globalAlpha = clamp(1 - p.t / 0.7, 0, 1);
    label('+1', p.x, p.y - 16 - p.t * 50, pal.green);
  }
  ctx.globalAlpha = 1;
  popups = popups.filter((p) => p.t < 0.7);

  if (clearedT > 0) {
    label(clearedMsg, cx, H * 0.3, pal.text);
  } else if (throws === 0 && ball && ball.state === 'ready') {
    ctx.font = '600 14px system-ui, -apple-system, sans-serif';
    const p = proj(START.x, START.y, START.z);
    label('Nach oben wischen zum Werfen', p.x, p.y + 46, pal.text);
  }
}
function draw(dt) {
  syncScene(dt);
  renderer.render(scene, camera);
  drawOverlay(dt);
}

// ---------- loop ----------
let lastT = performance.now(), acc = 0;
let frozen = false, demoClock = -1, demoWait = 0.35;
const traj = [];
function frame(now) {
  if (!active) { lastT = now; requestAnimationFrame(frame); return; }
  let dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  if (frozen) dt = 0;
  acc += dt;
  while (acc >= STEP) {
    const flying = DEBUG && ball && ball.state === 'fly';
    step(STEP); acc -= STEP;
    if (flying) traj.push([ball.t, ball.x, ball.y, ball.z]);
    if (DEMO) {
      if (demoClock >= 0) demoClock += STEP;
      else if ((demoWait -= STEP) <= 0 && ball && ball.state === 'ready') { launch(DEMO[0], (DEMO[1] || 0) * Math.PI / 180); demoClock = 0; }
      if (DEMO.length > 2 && demoClock >= DEMO[2]) { frozen = true; acc = 0; break; }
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
// ?tune=1 shows the feel sliders and the last-throw readout.
if (params.has('tune')) { $('bTune').hidden = false; $('last').hidden = false; }
$('abort').addEventListener('click', () => { if (Game.onAbort) Game.onAbort(); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readPalette(); applyTheme(); });
window.addEventListener('resize', resize);
document.addEventListener('touchmove', (e) => {
  if (e.target === cv) e.preventDefault();
}, { passive: false });

resize();
readPalette();
applyTheme();
resetGame();
requestAnimationFrame(frame);
// ?demo=... and ?solo=1 skip the menu and go straight to practice.
if (DEMO || params.has('solo')) startGame(null);

if (DEBUG) {
  window.__throw = {
    traj,
    get ball() { return ball; },
    get cups() { return cups; },
    get frozen() { return frozen; },
    get stats() { return { throws, hits }; },
    launch, proj, unproj,
    // largest pixel distance between the v1 pinhole model and the Three.js camera over a few world points
    cameraError() {
      let worst = 0;
      const v = new THREE.Vector3();
      camera.updateMatrixWorld();
      for (const [x, y, z] of [[0, 0.15, -0.05], [0.3, 0, -0.2], [-0.3, 0.5, 0.4], [0.1, 0.12, 1.2], [-0.32, 0, 1.5], [0, -0.75, 3]]) {
        const p = proj(x, y, z);
        v.set(-x, y, z).project(camera);
        worst = Math.max(worst, Math.hypot((v.x + 1) / 2 * W - p.x, (1 - v.y) / 2 * H - p.y));
      }
      return worst;
    },
    info: () => renderer.info.render,
    memory: () => ({ ...renderer.info.memory, children: scene.children.length }),
  };
}
