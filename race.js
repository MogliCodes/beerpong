// Copied from the prototype Sandbox/buedchentour-sidescroller/game.js on 2026-11-29 (Sub PRD F-05, D-23).
// Only change: the canvas and the abort button are looked up as #rc and #rabort, because the
// app's beer pong stage already uses #c and #abort. Rules, numbers and course are unchanged.
// Loaded by menu.js on the first run, not part of app.bundle.js.
// Büdchentour: das Laufspiel. Querformat, die Figur läuft von selbst nach rechts.
// Links halten = ducken, rechts tippen = springen. An jedem der 5 Büdchen anhalten und trinken.
// Die Strecke hängt nur vom Startwert (seed) ab, damit alle Handys im Raum dieselbe laufen.
//
// Läuft als normales Skript (kein Modul), damit index.html auch per Doppelklick von der Festplatte startet.
// Alles steckt in einer Funktion, nach außen geht nur window.Game.
//
// Testzugang über URL-Parameter (ohne Parameter wirkungslos):
//   ?drunk=N   startet mit N Bier intus
//   ?kiosk=N   startet kurz vor Büdchen N (1..5)
//   ?auto=1    Autopilot springt, duckt und trinkt; ?autobeer=N Bier pro Büdchen (Standard 1)
//   ?fast=1    kurze Strecke (30 %)
//   ?seed=N    fester Startwert im Alleinspiel
//   ?god=1     keine Zusammenstöße
//   ?bgloop=1  Spielschleife per Timer statt requestAnimationFrame (für Tests mit zwei Tabs, der hintere Tab rechnet sonst nicht)

(() => {
'use strict';
const Q = new URLSearchParams(location.search);
const T = {
  drunk: +Q.get('drunk') || 0,
  kiosk: Math.max(0, Math.min(5, +Q.get('kiosk') || 0)),
  auto: Q.has('auto'),
  autobeer: Q.has('autobeer') ? +Q.get('autobeer') : 1,
  fast: Q.has('fast'),
  god: Q.has('god'),
  bgloop: Q.has('bgloop'),
};

// ---------- Welt ----------
const VIEW_H = 360;          // Welt-Einheiten in der Höhe, die Breite folgt dem Bildschirm
const GROUND = 300;          // Fußlinie der Laufspur
const WALL = 246;            // Unterkante der Hauswand, ab hier Bürgersteig
const CURB = 322;            // Bordstein
const PX = 150;              // Bildschirm-x der Figur
const ACT = 900;             // ab diesem Abstand setzen sich bewegte Hindernisse in Bewegung
const KIOSKS = 5;
const MAX_BEER = 4;          // mehr gibt der Büdchenbesitzer pro Halt nicht raus
const SIPS = 12;             // Schlucke pro Flasche
const BONUS = 3;             // Sekunden Abzug je Bier über das erste pro Büdchen
const HIT_PEN = 2;           // Sekunden Strafe je Zusammenstoß
const LEN_SCALE = T.fast ? 0.3 : 1;
const SEG_LEN = [5200, 6000, 6800, 7600, 8400].map((l) => l * LEN_SCALE);
const G_ACC = 2300, JUMP_V = 760;
const OUT = '#1a0f06';

const speedAt = (x) => 300 + 0.0095 * (x / LEN_SCALE);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// fester Hash für die Kulisse (Häuser, Laternen), unabhängig vom Startwert
function hash(i, k) {
  let h = (i * 374761393 + k * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Hindernis-Typen. w/h ist die Trefferbox (h über dem Boden), y0 ihre Unterkante.
const TYPES = {
  bottle: { w: 30, h: 13, y0: 0 },
  kotze: { w: 80, h: 5, y0: 0 },
  scooter: { w: 74, h: 34, y0: 0 },
  raser: { w: 46, h: 86, y0: 0, vm: 240 },
  junkie: { w: 62, h: 90, y0: 44 },
};
const WEIGHTS = [
  { bottle: 4, kotze: 3, scooter: 3 },
  { bottle: 3, kotze: 2, scooter: 3, junkie: 3 },
  { bottle: 3, kotze: 2, scooter: 2, junkie: 3, raser: 2 },
  { bottle: 2, kotze: 2, scooter: 2, junkie: 3, raser: 3 },
  { bottle: 2, kotze: 2, scooter: 2, junkie: 3, raser: 4 },
];
function pick(R, w) {
  let sum = 0; for (const k in w) sum += w[k];
  let r = R() * sum;
  for (const k in w) { r -= w[k]; if (r <= 0) return k; }
  return Object.keys(w)[0];
}

function buildCourse(seed) {
  const R = mulberry32(seed >>> 0);
  const K = []; let acc = 0;
  for (let i = 0; i < KIOSKS; i++) { acc += SEG_LEN[i]; K.push(acc); }
  const obs = [];
  for (let s = 0; s < KIOSKS; s++) {
    const start = s === 0 ? 0 : K[s - 1];
    let x = start + 750 * Math.max(LEN_SCALE, 0.6);
    let last = null;
    const f = s / (KIOSKS - 1);
    while (x < K[s] - 650) {
      let type = pick(R, WEIGHTS[s]);
      if (type === last && (type === 'raser' || type === 'junkie') && R() < 0.6) type = 'bottle';
      if (!last && type === 'raser') type = 'scooter';
      const d = TYPES[type];
      const v = speedAt(x);
      if (type === 'bottle') {
        const n = 1 + Math.floor(R() * (s < 1 ? 2 : 3));
        const roll = R() < 0.45 ? 40 + R() * 50 : 0;
        for (let i = 0; i < n; i++) obs.push(mk('bottle', x + i * 34, roll, R));
        x += (n - 1) * 34;
      } else if (d.vm) {
        // Bewegtes Hindernis: so weit nach hinten legen, dass es zur selben Zeit ankommt wie ein stehendes an x
        obs.push(mk(type, x + ACT * d.vm / (v + d.vm), d.vm, R));
      } else {
        obs.push(mk(type, x, 0, R));
      }
      const gapT = lerp(1.25, 0.78, f) + R() * lerp(0.95, 0.6, f);
      x += d.w + gapT * v;
      last = type;
    }
  }
  obs.sort((a, b) => a.x0 - b.x0);
  return { K, obs, total: K[KIOSKS - 1] };
}
function mk(type, x0, vm, R) {
  const d = TYPES[type];
  const o = { type, x0, x: x0, w: d.w, h: d.h, y0: d.y0, vm, act: -1, hit: false, ph: R() * 6.28, var: R(), rot: 0 };
  if (type === 'scooter' && o.var < 0.5) { o.w = 46; o.h = 62; }   // steht aufgebockt
  return o;
}

// ---------- Zustand ----------
const cv = document.getElementById('rc');
const ctx = cv.getContext('2d');
const buf = document.createElement('canvas');
const bctx = buf.getContext('2d');
let W = 0, H = 0, DPR = 1, SC = 1, VW = 800, bufQ = -1;
let safeL = 0, safeR = 0;
const probe = document.createElement('div');
probe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;padding-left:env(safe-area-inset-left);padding-right:env(safe-area-inset-right)';
document.body.appendChild(probe);

function resize() {
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = Math.round(innerWidth * DPR); H = Math.round(innerHeight * DPR);
  cv.width = W; cv.height = H;
  SC = H / VIEW_H; VW = W / SC;
  const cs = getComputedStyle(probe);
  safeL = (parseFloat(cs.paddingLeft) || 0) * DPR / SC;
  safeR = (parseFloat(cs.paddingRight) || 0) * DPR / SC;
  bufQ = -1;
}
addEventListener('resize', resize);

let S = null;            // Laufzustand einer Tour
let opts = null;         // { seed, color, name, onProgress, onDone }
let running = false;
let ghosts = [];         // andere Spieler: { dev, name, color, x, v, t, state, beers }
let fontOk = false;
try { document.fonts.load('20px Bungee').then(() => { fontOk = true; }); } catch (e) { fontOk = true; }
const FONT = () => (fontOk ? 'Bungee,' : '') + 'system-ui,sans-serif';

function newRun(o) {
  const course = buildCourse(o.seed);
  const s = {
    course, x: 0, y: 0, vy: 0, duck: false, duckHeld: false, onGround: true,
    run: 0, // Laufgeschwindigkeits-Faktor 0..1 (nach Sturz oder Büdchen)
    phase: 0, state: 'count', countT: 3.2, clock: 0, startAt: 0,
    kiosk: 0, beers: T.drunk, beersHere: 0, sip: 0, lastSip: 0, extra: 0, hits: 0, penalty: 0,
    stumble: 0, slip: 0, inv: 0, jumpBuf: 0, queue: [], shake: 0, t: 0,
    popups: [], finishT: 0, result: null, lastProg: 0, autoDuckUntil: 0, autoNext: 0,
    hint: 6, wobble: 0,
  };
  if (T.kiosk > 1) {
    s.kiosk = T.kiosk - 1;
    s.x = course.K[T.kiosk - 1] - 1400 * Math.max(LEN_SCALE, 0.5);
    course.obs = course.obs.filter((ob) => ob.x0 > s.x + 500);
  }
  return s;
}

// Betrunkenheit 0..1, wächst mit jedem Bier und flacht ab
const drunk = () => 1 - Math.exp(-S.beers / 7);
const inputDelay = () => 0.22 * drunk();

// ---------- Eingabe ----------
const held = new Map();   // pointerId -> 'duck' | 'jump'
function queue(type) { S.queue.push({ at: S.t + inputDelay(), type }); }
function viewPos(e) { return { x: e.clientX * DPR / SC, y: e.clientY * DPR / SC }; }
cv.addEventListener('pointerdown', (e) => {
  if (!running || !S) return;
  e.preventDefault();
  const p = viewPos(e);
  if (S.state === 'kiosk') { kioskTap(p); return; }
  if (S.state !== 'run' && S.state !== 'count') return;
  const side = p.x < VW / 2 ? 'duck' : 'jump';
  held.set(e.pointerId, side);
  if (side === 'duck') queue('duckOn'); else queue('jump');
});
const up = (e) => {
  const side = held.get(e.pointerId);
  held.delete(e.pointerId);
  if (side === 'duck' && S && ![...held.values()].includes('duck')) queue('duckOff');
};
cv.addEventListener('pointerup', up);
cv.addEventListener('pointercancel', up);
addEventListener('keydown', (e) => {
  if (!running || !S || e.repeat) return;
  if (S.state === 'kiosk') {
    if (e.key === ' ' || e.key === 'ArrowUp') kioskSip();
    if (e.key === 'Enter' || e.key === 'ArrowRight') kioskLeave();
    return;
  }
  if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'w') queue('jump');
  if (e.key === 'ArrowDown' || e.key === 's') queue('duckOn');
});
addEventListener('keyup', (e) => {
  if (!running || !S) return;
  if (e.key === 'ArrowDown' || e.key === 's') queue('duckOff');
});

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
  if (ms >= 30) { setTimeout(iosTick, 70); setTimeout(iosTick, 140); }
}

// ---------- Büdchen ----------
function kioskBtn() { const P = kioskPanel(); return { x: P.x, y: P.y + P.h + 12, w: P.w, h: 64 }; }
function kioskTap(p) {
  const b = kioskBtn();
  if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) kioskLeave();
  else kioskSip();
}
function kioskSip() {
  if (S.beersHere >= MAX_BEER) { popup('Mehr gibt\'s nicht!', '#ff8a75'); return; }
  if (S.t - S.lastSip < 0.085) return;
  S.lastSip = S.t;
  S.sip++;
  buzz(6);
  if (S.sip >= SIPS) {
    S.sip = 0; S.beersHere++; S.beers++;
    if (S.beersHere > 1) { S.extra++; popup('−' + BONUS + ' s Bonus', '#7ac36a'); } else popup('Prost!', '#ffcf66');
    buzz(30);
  }
}
function kioskLeave() {
  if (S.beersHere < 1) { popup('Erst ein Bier!', '#ff8a75'); return; }
  S.sip = 0;
  if (S.kiosk >= KIOSKS - 1) { finish(); return; }
  S.kiosk++; S.beersHere = 0; S.state = 'run'; S.run = 0; S.hint = S.kiosk === 1 ? 3 : 0;
  sendProg(true);
}
function popup(txt, col) { S.popups.push({ txt, col, t: 0 }); }
function finish() {
  S.state = 'finish'; S.finishT = 0;
  const time = S.clock;
  S.result = { time, penalty: S.penalty, bonus: S.extra * BONUS, score: time + S.penalty - S.extra * BONUS, beers: S.beers - T.drunk, hits: S.hits };
  sendProg(true);
}

// ---------- Simulation ----------
const STEP = 1 / 120;
function update(dt) {
  S.t += dt;
  S.popups.forEach((p) => { p.t += dt; });
  S.popups = S.popups.filter((p) => p.t < 1.3);
  S.shake = Math.max(0, S.shake - dt * 3);
  S.wobble += dt * (1 + drunk() * 1.5);

  if (S.state === 'count') {
    if (!landscape()) return;
    S.countT -= dt;
    if (S.countT <= 0) { S.state = 'run'; S.startAt = performance.now(); S.run = 0; buzz(20); }
    return;
  }
  if (S.state === 'run' || S.state === 'kiosk') S.clock = (performance.now() - S.startAt) / 1000;
  if (S.state === 'finish') {
    S.finishT += dt;
    if (S.finishT > 2.2 && opts && !S.doneSent) { S.doneSent = true; const r = S.result; const cb = opts.onDone; setTimeout(() => cb && cb(r), 0); }
    return;
  }
  if (S.state === 'kiosk') { if (T.auto) autoKiosk(); return; }

  // verzögerte Eingaben abarbeiten
  while (S.queue.length && S.queue[0].at <= S.t) {
    const q = S.queue.shift();
    if (q.type === 'jump') S.jumpBuf = 0.14;
    if (q.type === 'duckOn') S.duckHeld = true;
    if (q.type === 'duckOff') S.duckHeld = false;
  }
  if (T.auto) autopilot();

  // Tempo
  if (S.stumble > 0) S.stumble -= dt;
  if (S.slip > 0) S.slip -= dt;
  S.inv = Math.max(0, S.inv - dt);
  S.hint = Math.max(0, S.hint - dt);
  const target = S.stumble > 0 || S.slip > 0 ? 0.25 : 1;
  S.run = target < S.run ? target : Math.min(1, S.run + dt / 0.9);
  const v = speedAt(S.x) * S.run;
  S.x += v * dt;
  S.phase += v * dt / 26;

  // Springen und Ducken
  if (S.jumpBuf > 0) {
    S.jumpBuf -= dt;
    if (S.onGround && S.slip <= 0) { S.vy = JUMP_V; S.onGround = false; S.jumpBuf = 0; }
  }
  S.duck = S.duckHeld && S.slip <= 0;
  if (!S.onGround) {
    S.vy -= G_ACC * dt * (S.duckHeld ? 2.2 : 1);
    S.y += S.vy * dt;
    if (S.y <= 0) { S.y = 0; S.vy = 0; S.onGround = true; }
  }

  // Hindernisse bewegen und prüfen
  const obs = S.course.obs;
  const px1 = S.x - 12, px2 = S.x + 12, py1 = S.y, py2 = S.y + (S.duck && S.onGround ? 38 : S.duck ? 46 : 74);
  for (let i = 0; i < obs.length; i++) {
    const ob = obs[i];
    if (ob.x0 - S.x > ACT + 200) break;
    if (ob.vm) {
      if (ob.act < 0 && ob.x0 - S.x < ACT) ob.act = S.t;
      if (ob.act >= 0) ob.x = ob.x0 - ob.vm * (S.t - ob.act);
      if (ob.type === 'bottle' && ob.act >= 0) ob.rot -= ob.vm * dt / 7;
    }
    let ox = ob.x, oy0 = ob.y0, oh = ob.h;
    if (ob.type === 'junkie') {
      ox = ob.x + Math.sin(S.t * 3.6 + ob.ph) * 16;
      oy0 = ob.y0 + Math.sin(S.t * 2.1 + ob.ph) * 3;
    }
    if (ob.hit || S.inv > 0 || T.god) continue;
    if (ox + ob.w < px1 || ox > px2) continue;
    let hit;
    if (ob.type === 'kotze') hit = S.y < 3 && S.x > ox + 10 && S.x < ox + ob.w - 10;
    else hit = py2 > oy0 && py1 < oy0 + oh;
    if (hit) collide(ob);
  }
  if (obs.length && obs[0].x < S.x - 800) obs.shift();

  // Büdchen erreicht
  const kx = S.course.K[S.kiosk];
  if (S.x >= kx) {
    S.x = kx; S.state = 'kiosk'; S.beersHere = 0; S.sip = 0; S.y = 0; S.vy = 0; S.onGround = true; S.duckHeld = false; S.queue = [];
    S.autoT = S.t;
    buzz(20);
    sendProg(true);
  }
  if (S.t - S.lastProg > 0.2) sendProg(false);
}
function collide(ob) {
  ob.hit = true;
  if (T.auto) console.log('HIT', ob.type, Math.round(S.x), 'v', Math.round(speedAt(S.x)), 'drunk', drunk().toFixed(2), 'y', Math.round(S.y), 'duck', S.duck);
  S.hits++; S.penalty += HIT_PEN; S.inv = 1.0; S.shake = 1;
  if (ob.type === 'kotze') { S.slip = 1.1; popup('Ausgerutscht! +' + HIT_PEN + ' s', '#c9d36a'); }
  else { S.stumble = 0.7; popup({ bottle: 'Flasche! ', scooter: 'Scooter! ', raser: 'Umgenietet! ', junkie: 'Festgequatscht! ' }[ob.type] + '+' + HIT_PEN + ' s', '#ff8a75'); }
  if (ob.type === 'raser') ob.vm = 60;
  buzz(40);
}
function sendProg(force) {
  if (!opts || !opts.onProgress) return;
  S.lastProg = S.t;
  opts.onProgress({ x: S.x, v: S.state === 'run' ? speedAt(S.x) * S.run : 0, state: S.state, kiosk: S.kiosk, beers: S.beers }, force);
}

// Autopilot für Tests: schaut nach vorn und rechnet die Eingabeverzögerung mit ein
function autopilot() {
  if (S.t < S.autoNext) return;
  const v = Math.max(80, speedAt(S.x) * S.run);
  const dly = inputDelay();
  for (const ob of S.course.obs) {
    const rel = v + (ob.vm && ob.act >= 0 ? ob.vm : 0);
    const dist = ob.x - (S.x + 12);
    if (ob.x + ob.w + (ob.type === 'junkie' ? 22 : 0) < S.x - 12) continue;
    if (dist > 600) break;
    if (ob.type === 'junkie') {
      if (dist < rel * (dly + 0.12) + 20 && !S.duckHeld) { queue('duckOn'); S.autoDuckUntil = 1; S.autoNext = S.t + 0.05; }
      return;
    }
    const lead = ob.type === 'raser' ? 0.21 : ob.type === 'kotze' ? 0.16 : 0.2;
    if (S.duckHeld && S.autoDuckUntil) { queue('duckOff'); S.autoDuckUntil = 0; }
    if (dist < rel * (dly + lead) && S.onGround) { queue('jump'); S.autoNext = S.t + dly + 0.3; }
    return;
  }
  if (S.duckHeld && S.autoDuckUntil) { queue('duckOff'); S.autoDuckUntil = 0; }
}
function autoKiosk() {
  if (S.t - S.autoT < 0.6) return;
  if (S.beersHere < T.autobeer) { if (S.t - S.lastSip > 0.11) kioskSip(); return; }
  if (S.t - S.autoT > 0.6 + T.autobeer * 1.3 + 0.5) kioskLeave();
}

// ---------- Vorgezeichnete Bilder ----------
// Teure, unbewegte Teile (Himmel, Häuser, Laternen, Büdchen) werden einmal in eine versteckte Zeichenfläche
// gemalt und danach pro Bild nur noch kopiert, pixelgenau und ohne Glättung (siehe render).
// Die Welt-Zeichenfläche hat bei Suff eine kleinere Auflösung (Stufen in Zehnteln), je Stufe gibt es ein eigenes Bild.
// ui = true: für die Anzeigen auf der Hauptfläche, immer volle Auflösung.
const SPR = new Map();
let BS = 1, SNAP = false;
function sprite(key, w, h, ox, oy, paint, ui) {
  const k = ui || !SNAP ? Math.min(SC, 3) : BS;
  const id = key + '@' + k.toFixed(3);
  let s = SPR.get(id);
  if (s) { SPR.delete(id); SPR.set(id, s); return s; }
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.ceil(w * k)); cv.height = Math.max(1, Math.ceil(h * k));
  const g = cv.getContext('2d');
  g.scale(k, k); g.translate(ox, oy); paint(g);
  s = { cv, w, h, ox, oy, k };
  SPR.set(id, s);
  if (SPR.size > 110) SPR.delete(SPR.keys().next().value);
  return s;
}
function blit(c, s, x, y) {
  if (SNAP && c === bctx && s.k === BS) { c.drawImage(s.cv, Math.round((x - s.ox) * BS) / BS, Math.round((y - s.oy) * BS) / BS, s.cv.width / BS, s.cv.height / BS); return; }
  c.drawImage(s.cv, x - s.ox, y - s.oy, s.w, s.h);
}
// Farbe aufhellen (f > 1) oder abdunkeln (f < 1)
function tone(hex, f) {
  const n = parseInt(hex.slice(1, 7), 16);
  const m = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
  return 'rgb(' + m(n >> 16) + ',' + m((n >> 8) & 255) + ',' + m(n & 255) + ')';
}

// ---------- Zeichnen: Kulisse ----------
const FACADE = ['#5a3a2a', '#4a4036', '#6b4a33', '#3f4a4a', '#5c3d46', '#4d4a33', '#6a5640'];
const HOUSE_W = 230;
// Unterhalb von SKY_B verdecken die Häuser alles (auch der Flachbau beginnt bei 158), dort wird nichts Hinteres gemalt
const SKY_B = 170;
let skyGrad = null, hazeGrad = null, walkGrad = null, roadGrad = null, wallShade = null;
function drawSky(c) {
  if (!skyGrad) {
    skyGrad = c.createLinearGradient(0, 0, 0, WALL);
    skyGrad.addColorStop(0, '#0b0a1a'); skyGrad.addColorStop(0.45, '#1c1530'); skyGrad.addColorStop(0.78, '#38212f'); skyGrad.addColorStop(1, '#5a3220');
  }
  c.fillStyle = skyGrad; c.fillRect(0, 0, VW, SKY_B);
  c.fillStyle = '#f6ead6';
  for (let i = 0; i < 46; i++) {
    const sx = ((hash(i, 1) * 2000 - S.x * 0.02) % 2000 + 2000) % 2000;
    if (sx > VW) continue;
    c.globalAlpha = 0.25 + hash(i, 2) * 0.45 + 0.15 * Math.sin(S.t * (1 + hash(i, 4) * 2) + i);
    const r = hash(i, 5) < 0.15 ? 2.2 : 1.4;
    c.fillRect(sx, 8 + hash(i, 3) * 120, r, r);
  }
  c.globalAlpha = 1;
  blit(c, sprite('mond', 96, 96, 48, 48, paintMoon), VW * 0.8, 58);
}
function paintMoon(g) {
  const halo = g.createRadialGradient(0, 0, 14, 0, 0, 46);
  halo.addColorStop(0, 'rgba(255,233,176,0.28)'); halo.addColorStop(1, 'rgba(255,233,176,0)');
  g.fillStyle = halo; g.fillRect(-48, -48, 96, 96);
  // Sichel: volle Scheibe, die verdeckte Seite wird herausgeschnitten
  const t = document.createElement('canvas'); t.width = t.height = 128;
  const m = t.getContext('2d'); m.scale(2, 2); m.translate(32, 32);
  m.fillStyle = '#ffe9b0'; m.beginPath(); m.arc(0, 0, 18, 0, 7); m.fill();
  m.fillStyle = '#f0d58f'; for (const [x, y, r] of [[-8, 4, 3], [-11, -5, 2], [-4, 11, 2.2]]) { m.beginPath(); m.arc(x, y, r, 0, 7); m.fill(); }
  m.globalCompositeOperation = 'destination-out'; m.beginPath(); m.arc(8, -5, 16, 0, 7); m.fill();
  g.drawImage(t, -32, -32, 64, 64);
}
// Zwei Ebenen Stadt hinter den Häusern, die langsamer ziehen als die Häuserzeile
function skyLayer(c, par, tw, name, paint) {
  const off = S.x * par;
  const i0 = Math.floor(off / tw), i1 = Math.floor((off + VW) / tw);
  for (let i = i0; i <= i1; i++) blit(c, sprite(name + i, tw + 1, SKY_B, 0, 0, (g) => paint(g, i, tw)), i * tw - off, 0);
}
function paintFar(g, i, tw) {
  g.fillStyle = '#1d1629';
  let x = 0, k = 0;
  while (x < tw) {
    const w = 26 + hash(i * 17 + k, 31) * 40, top = 70 + hash(i * 17 + k, 32) * 60;
    g.fillRect(x, top, w + 1, WALL - top);
    if (hash(i * 17 + k, 33) < 0.3) g.fillRect(x + w * 0.3, top - 10, 4, 10);
    x += w; k++;
  }
  if (hash(i, 34) < 0.22) { // Fernsehturm in der Ferne
    const tx = 40 + hash(i, 35) * (tw - 80);
    g.fillRect(tx - 2.5, 30, 5, WALL); g.beginPath(); g.ellipse(tx, 62, 11, 6, 0, 0, 7); g.fill();
    g.fillRect(tx - 0.8, 6, 1.6, 26);
    g.fillStyle = '#ff5a3a'; g.fillRect(tx - 1.2, 5, 2.4, 2.4);
  }
  g.fillStyle = 'rgba(255,207,102,0.35)';
  for (let n = 0; n < 14; n++) g.fillRect(hash(i, 40 + n) * tw, 80 + hash(i, 60 + n) * 90, 2.5, 3);
}
function paintMid(g, i, tw) {
  let x = 0, k = 0;
  while (x < tw) {
    const h1 = hash(i * 13 + k, 51), w = 44 + hash(i * 13 + k, 52) * 50, top = 74 + h1 * 56;
    g.fillStyle = h1 < 0.5 ? '#271d2e' : '#2b2030';
    g.fillRect(x, top, w + 1, WALL - top);
    g.fillStyle = '#1f1726'; g.fillRect(x, top, w + 1, 3);
    if (hash(i * 13 + k, 53) < 0.5) { g.fillStyle = '#271d2e'; g.fillRect(x + w * 0.65, top - 9, 6, 9); g.fillStyle = '#1f1726'; g.fillRect(x + w * 0.65 - 1, top - 10, 8, 2); }
    if (hash(i * 13 + k, 54) < 0.3) { g.strokeStyle = '#1f1726'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(x + 10, top); g.lineTo(x + 10, top - 16); g.moveTo(x + 5, top - 12); g.lineTo(x + 15, top - 12); g.stroke(); }
    for (let r = 0; top + 12 + r * 18 < WALL - 60; r++) for (let q = 0; 8 + q * 13 < w - 6; q++) {
      const lit = hash(i * 131 + k * 7 + r, q + 3) < 0.2;
      g.fillStyle = lit ? 'rgba(255,200,110,0.55)' : 'rgba(10,8,16,0.35)';
      g.fillRect(x + 8 + q * 13, top + 12 + r * 18, 6, 8);
    }
    x += w; k++;
  }
}
function drawSkyline(c) {
  skyLayer(c, 0.1, 300, 'fern', paintFar);
  skyLayer(c, 0.3, 260, 'mitte', paintMid);
  // Dunst zwischen hinterer Stadt und Häuserzeile
  if (!hazeGrad) { hazeGrad = c.createLinearGradient(0, 80, 0, SKY_B); hazeGrad.addColorStop(0, 'rgba(90,50,40,0)'); hazeGrad.addColorStop(1, 'rgba(90,50,40,0.4)'); }
  c.fillStyle = hazeGrad; c.fillRect(0, 80, VW, SKY_B - 80);
}

function paintWindow(g, wx, wy, col, lit, v) {
  g.fillStyle = tone(col, 1.18); g.fillRect(wx - 5, wy - 7, 38, 4);            // Sturz
  g.fillStyle = '#21160e'; g.fillRect(wx - 3, wy - 3, 34, 42);                 // Laibung
  if (lit) {
    const gr = g.createLinearGradient(0, wy, 0, wy + 36);
    const tv = v < 0.12;
    gr.addColorStop(0, tv ? '#9fc0ff' : '#ffd98a'); gr.addColorStop(1, tv ? '#4a6ad0' : '#e38c2c');
    g.fillStyle = gr; g.fillRect(wx, wy, 28, 36);
    if (v > 0.5) { // Vorhänge
      g.fillStyle = 'rgba(150,40,30,0.55)'; g.fillRect(wx, wy, 7, 36); g.fillRect(wx + 21, wy, 7, 36);
    } else if (v > 0.3) { // Pflanze auf der Fensterbank
      g.fillStyle = 'rgba(40,30,20,0.75)'; g.fillRect(wx + 6, wy + 28, 8, 8);
      g.beginPath(); g.arc(wx + 10, wy + 25, 6, 0, 7); g.fill();
    }
  } else {
    g.fillStyle = '#19151f'; g.fillRect(wx, wy, 28, 36);
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.beginPath(); g.moveTo(wx + 4, wy + 36); g.lineTo(wx + 16, wy); g.lineTo(wx + 22, wy); g.lineTo(wx + 10, wy + 36); g.fill();
  }
  g.fillStyle = '#2a1d14'; g.fillRect(wx + 13, wy, 2, 36); g.fillRect(wx, wy + 14, 28, 2);   // Sprossen
  g.fillStyle = tone(col, 1.3); g.fillRect(wx - 5, wy + 38, 38, 3);              // Fensterbank
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(wx - 4, wy + 41, 36, 3);
}
function paintHouse(g, i) {
  const r = (k) => hash(i, k);
  const cw = HOUSE_W;
  const low = r(26) < 0.13;                       // eingeschossiger Flachbau, dahinter sieht man die Stadt
  const top = low ? 158 : 62 + r(21) * 48;
  const col = FACADE[Math.floor(r(22) * FACADE.length)];
  // Dach
  if (!low && r(28) < 0.45) {
    g.fillStyle = '#2a1f24';
    g.beginPath(); g.moveTo(-2, top); g.lineTo(cw + 3, top); g.lineTo(cw - 18, top - 26); g.lineTo(18, top - 26); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.05)'; g.lineWidth = 1;
    for (let k = 1; k < 5; k++) { const y = top - k * 5; g.beginPath(); g.moveTo(-2 + k * 4, y); g.lineTo(cw + 3 - k * 4, y); g.stroke(); }
    if (r(29) < 0.6) { // Gaube
      const dx = 60 + r(30) * 100;
      g.fillStyle = '#2a1f24'; g.fillRect(dx - 2, top - 24, 28, 22);
      g.fillStyle = r(31) < 0.4 ? '#f2b04a' : '#19151f'; g.fillRect(dx + 4, top - 19, 16, 15);
      g.fillStyle = '#1d1519'; g.beginPath(); g.moveTo(dx - 5, top - 22); g.lineTo(dx + 12, top - 32); g.lineTo(dx + 29, top - 22); g.fill();
    }
  }
  if (!low && r(32) < 0.5) { g.fillStyle = '#3a2c2a'; g.fillRect(cw * 0.7, top - 38, 12, 30); g.fillStyle = '#2a1f1d'; g.fillRect(cw * 0.7 - 2, top - 40, 16, 4); }
  // Wand
  g.fillStyle = col; g.fillRect(0, top, cw + 1, WALL - top);
  const sh = g.createLinearGradient(0, top, 0, WALL);
  sh.addColorStop(0, 'rgba(0,0,0,0.22)'); sh.addColorStop(0.6, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(255,170,80,0.10)');
  g.fillStyle = sh; g.fillRect(0, top, cw + 1, WALL - top);
  if (r(27) < 0.3) { // Klinker
    g.fillStyle = 'rgba(0,0,0,0.09)';
    for (let y = top + 4, row = 0; y < WALL; y += 6, row++) for (let x = (row % 2) * 7; x < cw; x += 14) g.fillRect(x, y, 12, 1);
  }
  // Gesims oben
  g.fillStyle = tone(col, 0.7); g.fillRect(-3, top - 2, cw + 7, 9);
  g.fillStyle = tone(col, 1.25); g.fillRect(-3, top - 2, cw + 7, 2);
  // Obergeschosse
  if (!low) {
    for (let row = 0; ; row++) {
      const wy = top + 22 + row * 50;
      if (wy + 40 > 166) break;
      for (let k = 0; k < 3; k++) paintWindow(g, 26 + k * 66, wy, col, hash(i * 7 + row, k) < 0.38, hash(i * 11 + row, k + 5));
    }
    g.fillStyle = tone(col, 0.72); g.fillRect(-3, 166, cw + 7, 7);              // Gesims über dem Erdgeschoss
    g.fillStyle = tone(col, 1.2); g.fillRect(-3, 166, cw + 7, 1.5);
  }
  // Erdgeschoss
  g.fillStyle = tone(col, 0.8); g.fillRect(0, WALL - 9, cw + 1, 9);              // Sockel
  // Haustür
  g.fillStyle = tone(col, 1.2); g.fillRect(16, 180, 54, 3);
  g.fillStyle = '#20160e'; g.fillRect(18, 182, 50, WALL - 182);
  g.fillStyle = '#3d2c1b'; g.fillRect(22, 196, 42, WALL - 198);
  g.fillStyle = r(36) < 0.5 ? '#f2c46a' : '#2a2026'; g.fillRect(22, 186, 42, 8); // Oberlicht
  g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1.5; g.strokeRect(26, 202, 15, 18); g.strokeRect(45, 202, 15, 18); g.strokeRect(26, 224, 15, 14); g.strokeRect(45, 224, 15, 14);
  g.fillStyle = '#ffcf66'; g.fillRect(57, 214, 3, 4);
  g.fillStyle = tone(col, 0.6); g.fillRect(14, WALL - 4, 58, 4);                 // Stufe
  g.fillStyle = '#e8dcc0'; g.fillRect(74, 194, 10, 8); g.fillStyle = '#3a2a19'; g.font = 'bold 7px system-ui,sans-serif'; g.textAlign = 'center'; g.fillText(String(1 + 2 * (((i % 60) + 60) % 60)), 79, 201);
  const kind = Math.floor(r(23) * 4);
  if (kind === 0) { // Rollladen mit Graffiti
    g.fillStyle = '#2a2622'; g.fillRect(88, 178, 126, WALL - 178);
    g.fillStyle = '#6e6862'; g.fillRect(91, 182, 120, WALL - 186);
    g.fillStyle = 'rgba(0,0,0,0.22)'; for (let k = 0; k < 7; k++) g.fillRect(91, 186 + k * 8, 120, 2);
    g.fillStyle = 'rgba(255,255,255,0.08)'; for (let k = 0; k < 7; k++) g.fillRect(91, 184 + k * 8, 120, 1);
    g.save(); g.translate(151, 216); g.rotate(-0.08);
    g.font = '21px ' + FONT(); g.textAlign = 'center'; g.textBaseline = 'middle';
    const tag = ['KIEZ', 'PROST', 'BÜDCHEN', 'HALLO', 'OI!'][Math.floor(r(24) * 5)];
    g.lineJoin = 'round'; g.lineWidth = 6; g.strokeStyle = '#1a0f06'; g.strokeText(tag, 0, 0);
    g.fillStyle = ['#e4513b', '#7ac36a', '#f5a524', '#c08af5'][Math.floor(r(25) * 4)]; g.fillText(tag, 0, 0);
    g.fillStyle = 'rgba(255,255,255,0.25)'; g.fillText(tag, -1, -1.5);
    g.restore();
  } else if (kind === 1) { // Laden, beleuchtet, mit Schild und Markise
    const name = ['PIZZA', 'FRISÖR', 'IMBISS', 'WASCHSALON', 'BLUMEN'][((i % 5) + 5) % 5];   // reihum, nie zweimal nebeneinander
    g.fillStyle = '#20160e'; g.fillRect(88, 176, 126, 16);
    g.font = '10px ' + FONT(); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#f6ead6'; g.fillText(name, 151, 185);
    g.fillStyle = '#2a1d14'; g.fillRect(86, 194, 130, WALL - 200);
    const gr = g.createLinearGradient(0, 198, 0, WALL - 8);
    gr.addColorStop(0, '#f6c66c'); gr.addColorStop(1, '#d9862e');
    g.fillStyle = gr; g.fillRect(90, 198, 122, WALL - 208);
    g.fillStyle = 'rgba(60,30,10,0.45)'; for (let k = 0; k < 5; k++) g.fillRect(98 + k * 23, WALL - 26 - (k % 2) * 8, 14, 18 + (k % 2) * 8);
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.moveTo(100, WALL - 10); g.lineTo(130, 198); g.lineTo(142, 198); g.lineTo(112, WALL - 10); g.fill();
    g.fillStyle = '#2a1d14'; g.fillRect(150, 198, 2, WALL - 208);
  } else { // dunkles Fenster, manchmal mit Zettel
    g.fillStyle = '#2a1d14'; g.fillRect(90, 182, 112, 52);
    g.fillStyle = '#1c1820'; g.fillRect(94, 186, 104, 44);
    g.fillStyle = 'rgba(255,255,255,0.06)'; g.beginPath(); g.moveTo(100, 230); g.lineTo(120, 186); g.lineTo(130, 186); g.lineTo(110, 230); g.fill();
    g.fillStyle = tone(col, 1.3); g.fillRect(88, 234, 116, 3);
    if (kind === 3) { g.fillStyle = '#e8dcc0'; g.save(); g.translate(160, 204); g.rotate(0.06); g.fillRect(-12, -9, 24, 18); g.fillStyle = '#3a2a19'; g.fillRect(-9, -5, 18, 2); g.fillRect(-9, -1, 14, 2); g.fillRect(-9, 3, 16, 2); g.restore(); }
  }
  // Regenrohr
  g.fillStyle = tone(col, 0.55); g.fillRect(cw - 10, top, 5, WALL - top);
  g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(cw - 9, top, 1.5, WALL - top);
  g.fillStyle = tone(col, 0.45); for (let y = top + 30; y < WALL; y += 46) g.fillRect(cw - 12, y, 9, 3);
  // Kante zum Nachbarhaus
  g.fillStyle = 'rgba(0,0,0,0.28)'; g.fillRect(0, top, 3, WALL - top);
  g.fillStyle = 'rgba(255,255,255,0.06)'; g.fillRect(3, top, 1, WALL - top);
}
function drawFacades(c) {
  const par = 0.85, cw = HOUSE_W, off = S.x * par;
  const i0 = Math.floor(off / cw), i1 = Math.floor((off + VW) / cw);
  for (let i = i0; i <= i1; i++) blit(c, sprite('haus' + i + (fontOk ? 'b' : ''), cw + 6, WALL - 10, 3, -10, (g) => paintHouse(g, i)), i * cw - off, 0);
}
function drawSidewalk(c) {
  if (!walkGrad) {
    walkGrad = c.createLinearGradient(0, WALL, 0, CURB); walkGrad.addColorStop(0, '#564e45'); walkGrad.addColorStop(1, '#7a7063');
    wallShade = c.createLinearGradient(0, WALL, 0, WALL + 12); wallShade.addColorStop(0, 'rgba(0,0,0,0.4)'); wallShade.addColorStop(1, 'rgba(0,0,0,0)');
    roadGrad = c.createLinearGradient(0, CURB + 10, 0, VIEW_H); roadGrad.addColorStop(0, '#29282d'); roadGrad.addColorStop(1, '#202024');
  }
  c.fillStyle = walkGrad; c.fillRect(0, WALL, VW, CURB - WALL);
  c.fillStyle = wallShade; c.fillRect(0, WALL, VW, 12);
  c.fillStyle = '#b0a696'; c.fillRect(0, CURB, VW, 3);                  // Bordstein oben
  c.fillStyle = '#8a8174'; c.fillRect(0, CURB + 3, VW, 5);              // Bordstein vorn
  c.fillStyle = '#1b1a1e'; c.fillRect(0, CURB + 8, VW, 2);              // Rinne
  c.fillStyle = roadGrad; c.fillRect(0, CURB + 10, VW, VIEW_H - CURB - 10);
  // Platten: Fugen laufen mit, schräg wegen der Draufsicht
  const tw = 46, off = S.x % tw;
  c.lineWidth = 1.2;
  c.strokeStyle = 'rgba(30,24,18,0.45)';
  c.beginPath();
  for (let x = -off; x < VW + tw; x += tw) { c.moveTo(x, WALL + 1); c.lineTo(x - 18, CURB); }
  c.moveTo(0, WALL + 25); c.lineTo(VW, WALL + 25);
  c.moveTo(0, WALL + 51); c.lineTo(VW, WALL + 51);
  c.stroke();
  c.strokeStyle = 'rgba(255,240,210,0.08)';
  c.beginPath();
  for (let x = -off; x < VW + tw; x += tw) { c.moveTo(x + 1.2, WALL + 1); c.lineTo(x - 16.8, CURB); }
  c.moveTo(0, WALL + 26.2); c.lineTo(VW, WALL + 26.2);
  c.moveTo(0, WALL + 52.2); c.lineTo(VW, WALL + 52.2);
  c.stroke();
  // Bordsteinfugen
  const kw = 92, koff = S.x % kw;
  c.fillStyle = 'rgba(0,0,0,0.3)';
  for (let x = -koff; x < VW + kw; x += kw) c.fillRect(x, CURB, 1.2, 8);
  // Mittelstreifen
  c.fillStyle = 'rgba(216,208,184,0.85)';
  const dw = 120, doff = S.x % dw;
  for (let x = -doff; x < VW + dw; x += dw) c.fillRect(x, 348, 60, 3.5);
}
// Laternen stehen hinten am Bürgersteig, das Licht fällt nach vorn auf die Laufspur
function paintLamp(g) {
  const cone = g.createLinearGradient(0, 112, 0, 300);
  cone.addColorStop(0, 'rgba(255,214,130,0.30)'); cone.addColorStop(1, 'rgba(255,214,130,0)');
  g.fillStyle = cone;
  g.beginPath(); g.moveTo(22, 116); g.lineTo(36, 116); g.lineTo(120, 300); g.lineTo(-60, 300); g.closePath(); g.fill();
  const pool = g.createRadialGradient(30, 286, 4, 30, 286, 90);
  pool.addColorStop(0, 'rgba(255,214,130,0.30)'); pool.addColorStop(1, 'rgba(255,214,130,0)');
  g.save(); g.translate(30, 286); g.scale(1, 0.22); g.translate(-30, -286);
  g.fillStyle = pool; g.beginPath(); g.arc(30, 286, 90, 0, 7); g.fill();
  g.restore();
  // Mast
  g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.ellipse(0, 258, 9, 2.5, 0, 0, 7); g.fill();
  g.fillStyle = '#26252a'; g.fillRect(-5, 236, 10, 22); g.fillRect(-3, 112, 6, 126);
  g.fillStyle = '#4a4850'; g.fillRect(-2, 112, 1.6, 146);
  g.fillStyle = '#26252a'; g.fillRect(-6, 234, 12, 3);
  // Ausleger und Leuchte
  g.strokeStyle = '#26252a'; g.lineWidth = 4; g.lineCap = 'round';
  g.beginPath(); g.moveTo(0, 116); g.quadraticCurveTo(2, 100, 18, 104); g.lineTo(30, 106); g.stroke();
  g.fillStyle = '#1e1d22'; g.beginPath(); g.moveTo(18, 104); g.lineTo(42, 104); g.lineTo(38, 112); g.lineTo(22, 112); g.closePath(); g.fill();
  const halo = g.createRadialGradient(30, 114, 1, 30, 114, 22);
  halo.addColorStop(0, 'rgba(255,240,190,0.9)'); halo.addColorStop(0.3, 'rgba(255,214,130,0.35)'); halo.addColorStop(1, 'rgba(255,214,130,0)');
  g.fillStyle = halo; g.fillRect(6, 92, 48, 44);
  g.fillStyle = '#fff4cf'; g.fillRect(23, 112, 14, 3);
}
function drawLamps(c) {
  const sp = 560, s = sprite('laterne', 200, 222, 70, -88, paintLamp);
  const i0 = Math.floor((S.x - PX - 140) / sp), i1 = Math.floor((S.x - PX + VW + 80) / sp);
  for (let i = i0; i <= i1; i++) blit(c, s, i * sp - S.x + PX, 0);
}

// ---------- Zeichnen: Figuren ----------
function stroke(c, pts, w, col) {
  c.lineCap = 'round'; c.lineJoin = 'round';
  c.beginPath(); c.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
  c.strokeStyle = OUT; c.lineWidth = w + 4; c.stroke();
  c.strokeStyle = col; c.lineWidth = w; c.stroke();
}
function blob(c, x, y, r, col) {
  c.beginPath(); c.arc(x, y, r, 0, 7);
  c.fillStyle = col; c.fill(); c.lineWidth = 3; c.strokeStyle = OUT; c.stroke();
}
function rrect(c, x, y, w, h, r) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

// Läufer: x/y = Füße auf dem Boden, pose run|duck|jump|stumble|slip|stand|drink
// Maße bleiben bei der Trefferfläche (24 breit, 74 hoch, geduckt 38).
function drawRunner(c, x, y, o) {
  const shirt = o.color || '#f5a524', shirtD = shade(shirt), pants = '#2f4a78', skin = '#f0c090';
  const p = o.phase || 0;
  c.save(); c.translate(x, y);
  if (o.alpha != null) c.globalAlpha = o.alpha;
  let lean = 0.12 + (o.lean || 0);
  if (o.pose === 'stumble') lean = 0.55;
  if (o.pose === 'slip') { c.translate(0, -10); c.rotate(-0.9 + Math.sin(p * 3) * 0.2); }
  if (o.pose === 'stand' || o.pose === 'drink') lean = o.lean || 0;
  const running = o.pose === 'run' || o.pose === 'stumble';
  // zwei Hüpfer pro Doppelschritt, tiefster Punkt beim Aufsetzen
  const bob = running ? -(1 - Math.cos(2 * p)) * 1.7 : 0;
  c.translate(0, bob);
  const duck = o.pose === 'duck';
  const hipY = duck ? -20 : -34;
  // Beine: Oberschenkel schwingt, Knie beugt sich in der Rückholphase stärker
  const leg = (q, back) => {
    let a, k;
    if (running) { a = Math.sin(q) * 0.8; k = 0.15 + Math.max(0, Math.sin(q + 1.9)) * 1.35; }
    else if (o.pose === 'jump') { a = back ? -0.45 : 0.95; k = back ? 1.3 : 1.7; }
    else if (duck) { a = back ? 0.2 : 1.3; k = back ? 2.2 : 1.9; }
    else { a = back ? -0.08 : 0.08; k = 0.05; }
    const kx = Math.sin(a) * 17, ky = hipY + Math.cos(a) * 17;
    const fx = kx + Math.sin(a - k) * 17, fy = ky + Math.cos(a - k) * 17;
    stroke(c, [0, hipY, kx, ky, fx, fy], 8.5, back ? '#253d66' : pants);
    // Turnschuh, kippt mit dem Unterschenkel
    const fa = running ? clamp(-(a - k) * 0.6, -0.5, 0.9) : 0;
    c.save(); c.translate(fx, fy); c.rotate(fa);
    rrect(c, -4, -4.5, 14, 7.5, 3.5);
    c.fillStyle = back ? '#d4ccbc' : '#f4efe6'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = OUT; c.stroke();
    c.fillStyle = back ? '#8a3a2a' : '#c0402e'; c.fillRect(-2.5, 0.5, 11, 1.8);
    c.restore();
  };
  // Arme: Ärmel am Oberarm, Unterarm in Hautfarbe, Ellbogen beim Laufen angewinkelt
  const arm = (q, back) => {
    let a, bend = 0.9;
    if (o.pose === 'run') { a = -Math.sin(q) * 0.95; bend = 1.35; }
    else if (o.pose === 'jump') a = back ? -2.4 : 2.2;
    else if (o.pose === 'stumble' || o.pose === 'slip') a = back ? -2.6 : 2.5;
    else if (duck) { a = back ? 0.9 : 1.2; bend = 1.2; }
    else { a = back ? -0.15 : 0.2; bend = 0.25; }
    const sx = duck ? 6 : 2, sy = duck ? -34 : -56;
    const ex = sx + Math.sin(a) * 13, ey = sy + Math.cos(a) * 13;
    const hx = ex + Math.sin(a + bend) * 12, hy = ey + Math.cos(a + bend) * 12;
    stroke(c, [ex, ey, hx, hy], 5.5, back ? '#d8a878' : skin);
    stroke(c, [sx, sy, ex, ey], 7, back ? shade(shirtD) : shirtD);
    blob(c, hx, hy, 3.8, back ? '#d8a878' : skin);
  };
  c.save(); c.rotate(lean); arm(p, true); c.restore();
  leg(p + Math.PI, true);
  leg(p, false);
  // Oberkörper
  c.save(); c.translate(0, hipY); c.rotate(lean + (duck ? 0.9 : 0)); c.translate(0, -hipY);
  rrect(c, -11, hipY - 27, 23, 31, 9);
  c.fillStyle = shirt; c.fill();
  c.save(); c.clip(); c.fillStyle = shirtD; c.fillRect(-11, hipY - 27, 6, 31); c.fillStyle = 'rgba(255,255,255,0.18)'; c.fillRect(4, hipY - 24, 3, 22); c.restore();
  c.lineWidth = 3; c.strokeStyle = OUT; c.stroke();
  c.fillStyle = shirtD; c.fillRect(-9, hipY - 2, 19, 3);                     // Bund
  // Kopf
  const hx = 3, hy = hipY - 40;
  c.fillStyle = skin; c.fillRect(hx - 4, hy + 9, 8, 8); c.lineWidth = 2.5; c.strokeStyle = OUT; c.strokeRect(hx - 4, hy + 9, 8, 6);   // Hals
  blob(c, hx, hy, 13, skin);
  c.fillStyle = '#e0a878'; c.beginPath(); c.ellipse(hx - 5, hy + 1, 3.2, 4, 0, 0, 7); c.fill(); c.lineWidth = 2; c.stroke();   // Ohr
  c.fillStyle = skin; c.beginPath(); c.ellipse(hx + 12.5, hy + 2, 4.2, 3.4, 0.25, 0, 7); c.fill(); c.lineWidth = 2.2; c.stroke(); // Nase
  // Auge, halb zu bei Suff
  const lid = clamp((o.drunk || 0) * 1.2, 0, 0.8);
  c.fillStyle = '#fff'; c.beginPath(); c.ellipse(hx + 6, hy - 3, 3.4, 4, 0, 0, 7); c.fill(); c.lineWidth = 1.5; c.stroke();
  c.fillStyle = OUT; c.beginPath(); c.arc(hx + 7.2, hy - 2.4, 1.7, 0, 7); c.fill();
  if (lid > 0.05) { c.fillStyle = skin; c.fillRect(hx + 2.2, hy - 7.6, 7.6, 8 * lid); c.strokeStyle = OUT; c.lineWidth = 1.5; c.beginPath(); c.moveTo(hx + 2.2, hy - 7.6 + 8 * lid); c.lineTo(hx + 9.8, hy - 7.6 + 8 * lid); c.stroke(); }
  // rote Wangen bei Suff
  if ((o.drunk || 0) > 0.15) { c.fillStyle = 'rgba(230,70,60,' + Math.min(0.55, o.drunk) + ')'; c.beginPath(); c.ellipse(hx + 4, hy + 5, 4, 3, 0, 0, 7); c.fill(); }
  // Mund
  c.strokeStyle = OUT; c.lineWidth = 2; c.beginPath();
  if (o.pose === 'stumble' || o.pose === 'slip') { c.fillStyle = '#5a1a1a'; c.ellipse(hx + 8, hy + 8, 2.6, 3.2, 0, 0, 7); c.fill(); c.stroke(); }
  else if (o.pose === 'drink') { c.arc(hx + 9, hy + 7, 2, 0, 7); c.stroke(); }
  else { c.arc(hx + 6, hy + 5, 3.6, 0.3, 1.5); c.stroke(); }
  // Schirmmütze in Spielerfarbe: Kappe, Schirm nach vorn, Knopf oben
  c.beginPath(); c.moveTo(hx - 13.5, hy - 2); c.bezierCurveTo(hx - 14, hy - 19, hx + 13, hy - 19, hx + 13, hy - 4); c.lineTo(hx - 13.5, hy - 2); c.closePath();
  c.fillStyle = shirtD; c.fill(); c.lineWidth = 2.8; c.strokeStyle = OUT; c.stroke();
  c.fillStyle = 'rgba(255,255,255,0.22)'; c.beginPath(); c.ellipse(hx - 3, hy - 12, 6, 2.2, -0.2, 0, 7); c.fill();
  c.beginPath(); c.moveTo(hx + 9, hy - 5); c.quadraticCurveTo(hx + 19, hy - 6.5, hx + 23, hy - 2); c.quadraticCurveTo(hx + 17, hy - 0.5, hx + 9, hy - 1.5); c.closePath();
  c.fillStyle = shade(shirtD); c.fill(); c.lineWidth = 2.4; c.stroke();
  c.fillStyle = OUT; c.beginPath(); c.arc(hx - 0.5, hy - 16, 1.8, 0, 7); c.fill();
  // Trinken: Flaschenhals am Mund, Flasche schräg nach oben
  if (o.pose === 'drink') {
    drawBottleShape(c, hx + 19, hy - 1, 2.6, 0.78);
  }
  c.restore();
  // vorderer Arm
  c.save(); c.rotate(lean);
  if (o.pose === 'drink') {
    const sy = -56;
    stroke(c, [14, -46, 24, -72], 5.5, skin);
    stroke(c, [2, sy, 14, -46], 7, shirtD);
    blob(c, 24, -73, 4, skin);
  } else arm(p, false);
  c.restore();
  c.restore();
}
function shade(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) * 0.72, g = ((n >> 8) & 255) * 0.72, b = (n & 255) * 0.72;
  return 'rgb(' + (r | 0) + ',' + (g | 0) + ',' + (b | 0) + ')';
}
function drawBottleShape(c, x, y, rot, s) {
  c.save(); c.translate(x, y); c.rotate(rot); c.scale(s, s);
  c.beginPath();
  c.moveTo(-16, -6); c.lineTo(4, -6); c.quadraticCurveTo(8, -6, 10, -3); c.lineTo(17, -3); c.lineTo(17, 3); c.lineTo(10, 3);
  c.quadraticCurveTo(8, 6, 4, 6); c.lineTo(-16, 6); c.quadraticCurveTo(-18, 0, -16, -6); c.closePath();
  c.fillStyle = '#7a4212'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = OUT; c.stroke();
  c.fillStyle = '#f4e3b0'; c.fillRect(-11, -4, 9, 8);
  c.fillStyle = '#ffffff55'; c.fillRect(-14, -4, 14, 2);
  c.restore();
}

// ---------- Zeichnen: Hindernisse ----------
// Unbewegte Formen sind vorgezeichnet. Größe folgt der Trefferfläche aus TYPES.
function groundShadow(c, x, w, gy) {
  c.fillStyle = 'rgba(0,0,0,0.32)'; c.beginPath(); c.ellipse(x, gy + 1, w, 3.2, 0, 0, 7); c.fill();
}
// Flasche liegend, Mitte im Ursprung, Hals nach rechts. Gleiche Maße wie drawBottleShape in 0,95.
function paintFloorBottle(g) {
  g.scale(0.95, 0.95);
  g.beginPath();
  g.moveTo(-16, -6); g.lineTo(4, -6); g.quadraticCurveTo(8, -6, 10, -3); g.lineTo(17, -3); g.lineTo(17, 3); g.lineTo(10, 3);
  g.quadraticCurveTo(8, 6, 4, 6); g.lineTo(-16, 6); g.quadraticCurveTo(-18, 0, -16, -6); g.closePath();
  const gr = g.createLinearGradient(0, -6, 0, 6);
  gr.addColorStop(0, '#b36a22'); gr.addColorStop(0.45, '#7a4212'); gr.addColorStop(1, '#4a2408');
  g.fillStyle = gr; g.fill();
  g.save(); g.clip();
  g.fillStyle = '#f4e3b0'; g.fillRect(-11, -6, 10, 12);
  g.fillStyle = '#c0302a'; g.fillRect(-11, -1.2, 10, 2.4);
  g.fillStyle = '#d8b040'; g.fillRect(9, -6, 9, 12);
  g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(-15, -4.2, 13, 1.6); g.fillRect(0, -4.2, 6, 1.4);
  g.restore();
  g.lineWidth = 2.5; g.lineJoin = 'round'; g.strokeStyle = OUT; g.stroke();
}
function paintKotze(g, v) {
  // Pfütze flach auf dem Boden, x 0..80, leicht in die Tiefe gezogen
  const R = mulberry32(1000 + v);
  g.beginPath();
  const pts = [];
  for (let k = 0; k <= 20; k++) {
    const a = k / 20 * Math.PI * 2;
    const r = 1 + (R() - 0.5) * 0.22;
    pts.push([40 + Math.cos(a) * 39 * r, 1 + Math.sin(a) * 6.5 * r]);
  }
  g.moveTo((pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2);
  for (let k = 1; k < pts.length; k++) { const n = pts[(k + 1) % pts.length]; g.quadraticCurveTo(pts[k][0], pts[k][1], (pts[k][0] + n[0]) / 2, (pts[k][1] + n[1]) / 2); }
  g.closePath();
  const gr = g.createLinearGradient(0, -6, 0, 8);
  gr.addColorStop(0, '#d0cc5a'); gr.addColorStop(1, '#94943a');
  g.fillStyle = gr; g.fill();
  g.lineWidth = 2.5; g.strokeStyle = OUT; g.stroke();
  g.save(); g.clip();
  g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, 3, 80, 6);
  for (let k = 0; k < 14; k++) {
    g.fillStyle = ['#e8a040', '#c46a2a', '#8a8a2c', '#f0d070'][k % 4];
    g.beginPath(); g.ellipse(8 + R() * 64, -2 + R() * 6, 1.6 + R() * 1.6, 1.2 + R(), 0, 0, 7); g.fill();
  }
  g.fillStyle = 'rgba(255,255,230,0.55)';
  g.beginPath(); g.ellipse(26, -2.5, 7, 1.2, -0.05, 0, 7); g.fill();
  g.beginPath(); g.ellipse(55, -1.5, 4, 0.9, 0, 0, 7); g.fill();
  g.restore();
  // Klumpen obendrauf, damit man es auch verschwommen erkennt
  for (let k = 0; k < 7; k++) {
    const lx = 12 + k * 9.5 + R() * 3, lr = 4 + R() * 2.5, ly = -2 - R() * 1.5;
    g.beginPath(); g.ellipse(lx, ly, lr, lr * 0.75, 0, Math.PI, 0); g.closePath();
    g.fillStyle = k % 2 ? '#c4c24e' : '#d6d260'; g.fill(); g.lineWidth = 2; g.strokeStyle = OUT; g.stroke();
  }
  // Spritzer daneben
  g.fillStyle = '#b8b84a'; g.strokeStyle = OUT; g.lineWidth = 1.5;
  for (const [x, y, r] of [[-3, 3, 2.2], [83, 0, 1.8], [76, 7, 1.5]]) { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke(); }
}
function scooterColor(ob) { return ob.var > 0.75 || (ob.var < 0.5 && ob.var > 0.25) ? '#2fd8b0' : '#b47bff'; }
function paintWheel(g, x, y, r) {
  g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = '#1e1e22'; g.fill(); g.lineWidth = 2.5; g.strokeStyle = OUT; g.stroke();
  g.beginPath(); g.arc(x, y, r * 0.45, 0, 7); g.fillStyle = '#8a8a92'; g.fill();
  g.fillStyle = '#d0d0d8'; g.fillRect(x - 0.8, y - r * 0.45, 1.6, r * 0.3);
}
function paintQr(g, x, y, s) {
  g.fillStyle = '#f6f6f0'; g.fillRect(x, y, s, s);
  g.fillStyle = '#1a1a1a';
  const n = 5, u = (s - 2) / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if ((i * 7 + j * 13 + i * j) % 3 === 0 || (i < 2 && j < 2)) g.fillRect(x + 1 + i * u, y + 1 + j * u, u, u);
}
function paintScooterUp(g, col) {
  // steht aufgebockt, Trefferfläche 46 breit, 62 hoch
  g.translate(23, 0); g.rotate(-0.08); g.translate(-23, 0);
  stroke(g, [14, -7, 8, 0], 2.2, '#3a3a40');                                  // Ständer
  stroke(g, [40, -9, 36, -60], 4.5, '#5a5a62');                               // Lenkstange
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(39.3, -12); g.lineTo(35.6, -56); g.stroke();
  stroke(g, [27, -61, 46, -62], 4.5, '#3a3a40');                              // Lenker
  stroke(g, [26.5, -61, 30, -61.2], 4.5, '#141416'); stroke(g, [43, -62, 46.5, -62.2], 4.5, '#141416');
  rrect(g, 2, -15, 44, 9, 3.5); g.fillStyle = col; g.fill(); g.lineWidth = 2.8; g.strokeStyle = OUT; g.stroke();
  g.fillStyle = '#26262c'; g.fillRect(6, -15, 30, 2.5);                         // Trittfläche
  g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(5, -10, 38, 1.2);
  g.fillStyle = col; g.beginPath(); g.arc(42, -6, 8, Math.PI * 1.05, Math.PI * 1.75); g.lineTo(42, -6); g.closePath(); g.fill(); g.lineWidth = 2; g.stroke(); // Schutzblech
  paintWheel(g, 6, -5.5, 6); paintWheel(g, 42, -5.5, 6);
  rrect(g, 30, -50, 13, 16, 3); g.fillStyle = col; g.fill(); g.lineWidth = 2.2; g.stroke();
  paintQr(g, 32, -47, 9);
}
function paintScooterDown(g, col) {
  // liegt quer, Trefferfläche 74 breit, 34 hoch
  stroke(g, [6, -8, 62, -27], 4.5, '#5a5a62');
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(10, -10.5); g.lineTo(60, -27.5); g.stroke();
  stroke(g, [55, -31, 73, -18], 4.5, '#3a3a40');
  stroke(g, [54.5, -31.5, 57.5, -29.5], 4.5, '#141416'); stroke(g, [70, -20, 73.5, -17.5], 4.5, '#141416');
  rrect(g, 0, -16, 56, 11, 3.5); g.fillStyle = col; g.fill(); g.lineWidth = 2.8; g.strokeStyle = OUT; g.stroke();
  g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(2, -9, 52, 3);
  paintWheel(g, 6, -5.5, 6.5); paintWheel(g, 52, -5.5, 6.5);
  g.font = '7.5px ' + FONT(); g.textBaseline = 'middle'; g.lineJoin = 'round';
  g.lineWidth = 2.5; g.strokeStyle = OUT; g.strokeText('LEIH MICH', 13, -10.5);
  g.fillStyle = '#fff'; g.fillText('LEIH MICH', 13, -10.5);
}
function drawObstacle(c, ob, sx) {
  const gy = GROUND;
  const fk = fontOk ? 'b' : '';
  if (ob.type === 'bottle') {
    groundShadow(c, sx + 15, 15, gy);
    c.save(); c.translate(sx + 15, gy - 6.5); c.rotate(ob.rot + (ob.var > 0.5 ? 0 : Math.PI));
    paintFloorBottle(c);
    c.restore();
  } else if (ob.type === 'kotze') {
    const v = Math.floor(ob.var * 3);
    blit(c, sprite('kotze' + v, 96, 24, 8, 12, (g) => paintKotze(g, v)), sx, gy);
    c.save(); c.translate(sx, gy);
    // Gestank und Fliegen
    c.strokeStyle = 'rgba(201,211,106,0.6)'; c.lineWidth = 2; c.lineCap = 'round';
    for (let k = 0; k < 3; k++) {
      const wx = 18 + k * 22, t = S.t * 2 + k;
      c.beginPath(); c.moveTo(wx, -8);
      c.bezierCurveTo(wx + 6, -16, wx - 6, -22, wx + Math.sin(t) * 3, -30); c.stroke();
    }
    c.fillStyle = OUT;
    for (let k = 0; k < 3; k++) { const t = S.t * 5 + k * 2; const fx = 40 + Math.sin(t) * 18, fy = -20 + Math.cos(t * 1.3) * 8; c.fillRect(fx - 1.2, fy - 1.2, 2.4, 2.4); c.fillStyle = 'rgba(255,255,255,0.5)'; c.fillRect(fx - 2.5, fy - 2.5, 1.8, 1.2); c.fillStyle = OUT; }
    c.restore();
  } else if (ob.type === 'scooter') {
    const col = scooterColor(ob);
    if (ob.var < 0.5) {
      groundShadow(c, sx + 24, 24, gy);
      blit(c, sprite('scooterA' + col, 64, 80, 8, 72, (g) => paintScooterUp(g, col)), sx, gy);
      if (Math.sin(S.t * 8) > 0) { c.fillStyle = '#ff5a3a'; c.beginPath(); c.arc(sx + 35.5, gy - 63.5, 3, 0, 7); c.fill(); c.fillStyle = 'rgba(255,90,58,0.3)'; c.beginPath(); c.arc(sx + 35.5, gy - 63.5, 7, 0, 7); c.fill(); }
    } else {
      groundShadow(c, sx + 36, 36, gy);
      blit(c, sprite('scooterB' + col + fk, 90, 46, 8, 38, (g) => paintScooterDown(g, col)), sx, gy);
      if (Math.sin(S.t * 8) > 0) { c.fillStyle = '#ff5a3a'; c.beginPath(); c.arc(sx + 62, gy - 28, 3, 0, 7); c.fill(); c.fillStyle = 'rgba(255,90,58,0.3)'; c.beginPath(); c.arc(sx + 62, gy - 28, 7, 0, 7); c.fill(); }
    }
  } else if (ob.type === 'raser') {
    drawRaser(c, sx, gy, ob);
  } else if (ob.type === 'junkie') {
    const swayX = Math.sin(S.t * 3.6 + ob.ph) * 16, bob = Math.sin(S.t * 2.1 + ob.ph) * 3;
    drawJunkie(c, sx + 28 + swayX, gy, bob, ob);
  }
}
function drawRaser(c, sx, gy, ob) {
  groundShadow(c, sx + 25, 26, gy);
  c.save(); c.translate(sx, gy);
  // Fahrtwind
  c.strokeStyle = '#f6ead680'; c.lineWidth = 2;
  for (let k = 0; k < 4; k++) { const yy = -20 - k * 18; c.beginPath(); c.moveTo(56 + k * 6, yy); c.lineTo(86 + k * 10 + Math.sin(S.t * 20 + k) * 4, yy); c.stroke(); }
  // Scooter
  stroke(c, [4, -8, 0, -64], 4, '#444');
  stroke(c, [-8, -64, 8, -64], 4, '#222');
  rrect(c, 0, -12, 50, 7, 3); c.fillStyle = '#e4513b'; c.fill(); c.lineWidth = 3; c.strokeStyle = OUT; c.stroke();
  blob(c, 4, -5, 5.5, '#222'); blob(c, 46, -5, 5.5, '#222');
  // Fahrer, nach links gelehnt, Anzug und Kopfhörer
  const legs = [26, -12, 22, -38, 34, -12];
  stroke(c, [20, -12, 22, -38], 8, '#2a2a3a'); stroke(c, [34, -12, 26, -38], 8, '#33334a');
  c.save(); c.translate(24, -36); c.rotate(-0.62);
  rrect(c, -11, -30, 22, 32, 8); c.fillStyle = '#3d4f6e'; c.fill(); c.lineWidth = 3; c.strokeStyle = OUT; c.stroke();
  c.fillStyle = '#e4513b'; c.fillRect(-2, -26, 4, 16);
  blob(c, -2, -44, 12, '#f0c090');
  // Sonnenbrille
  c.fillStyle = OUT; rrect(c, -14, -50, 14, 6, 2); c.fill();
  // Mund weit auf
  c.beginPath(); c.ellipse(-10, -38, 3.5, 4, 0, 0, 7); c.fillStyle = '#6a1010'; c.fill(); c.lineWidth = 2; c.stroke();
  // Helm
  c.beginPath(); c.arc(-2, -47, 13, Math.PI * 1.05, Math.PI * 2.05); c.fillStyle = '#7ac36a'; c.fill(); c.lineWidth = 3; c.stroke();
  // Arm zum Lenker
  stroke(c, [-6, -24, -18, -14, -24, -24], 5, '#3d4f6e');
  c.restore();
  void legs;
  // Sprechblase
  // Sprechblase nur, solange er noch nicht bei der Figur ist, sonst liegt sie über ihr
  if (!ob.hit && sx > PX + 60) bubble(c, -14, -124, 'BAHN FREI!', '#e4513b');
  c.restore();
}
function drawJunkie(c, sx, gy, bob, ob) {
  // Steht hinten an der Hauswand, klappt in der Hüfte nach vorn über den Bürgersteig, Hand auf Kopfhöhe
  c.save(); c.translate(sx, gy);
  const tw = Math.sin(S.t * 23 + ob.ph) * 0.8;      // Zucken
  const back = -40;
  const hip = [46, -94 + bob * 0.3];
  c.fillStyle = 'rgba(0,0,0,0.3)'; c.beginPath(); c.ellipse(48, back + 1, 18, 3, 0, 0, 7); c.fill();
  stroke(c, [56, back, 54, back - 28, hip[0] + 4, hip[1]], 8, '#3b3550');
  stroke(c, [40, back, 44, back - 28, hip[0], hip[1]], 8, '#4a4366');
  stroke(c, [34, back, 43, back], 6, '#d8d0c0'); stroke(c, [50, back, 59, back], 6, '#c8c0b0');
  // Oberkörper: Trainingsjacke, vornübergebeugt
  const sh = [12, -74 + bob];
  stroke(c, [hip[0], hip[1], (hip[0] + sh[0]) / 2, (hip[1] + sh[1]) / 2 - 6, sh[0], sh[1]], 20, '#7a5a8a');
  stroke(c, [hip[0] - 2, hip[1] - 2, sh[0] + 2, sh[1] - 4], 3, '#f6ead6');   // Streifen
  // hinterer Arm winkt nach oben
  const wave = Math.sin(S.t * 6 + ob.ph);
  stroke(c, [sh[0] + 6, sh[1] - 4, 14, -102 + bob, 4 + wave * 10, -118 + bob], 6, '#6a4c7a');
  blob(c, 4 + wave * 10, -121 + bob, 4.5, '#d9cfa0');
  // Kopf vorn, Blick zum Spieler
  const hx = 0 + tw, hy = -66 + bob;
  blob(c, hx, hy, 13, '#d9cfa0');
  // Haare abstehend
  for (let k = 0; k < 5; k++) stroke(c, [hx + 2 + k * 2.5, hy - 11, hx + 4 + k * 4 - 3, hy - 20 - (k % 2) * 4], 2, '#3a3020');
  // Nase, Augenringe, Glubschaugen
  c.fillStyle = '#d9cfa0'; c.beginPath(); c.ellipse(hx - 13, hy + 1, 4.5, 3.5, 0, 0, 7); c.fill(); c.lineWidth = 2; c.strokeStyle = OUT; c.stroke();
  for (const ex of [-8, 1]) {
    c.fillStyle = '#9a7a9a'; c.beginPath(); c.ellipse(hx + ex, hy - 2, 5.2, 6.4, 0, 0, 7); c.fill();
    c.fillStyle = '#fff'; c.beginPath(); c.ellipse(hx + ex, hy - 3.5, 4.2, 4.8, 0, 0, 7); c.fill(); c.lineWidth = 1.5; c.strokeStyle = OUT; c.stroke();
    c.fillStyle = OUT; c.beginPath(); c.arc(hx + ex - 1.5 + Math.sin(S.t * 31 + ex) * 0.9, hy - 3.5, 1.3, 0, 7); c.fill();
  }
  // Grinsen mit Zahnlücke
  c.fillStyle = '#5a1a1a'; c.beginPath(); c.ellipse(hx - 4, hy + 7, 5.5, 3, 0, 0, Math.PI); c.fill();
  c.fillStyle = '#f4efe6'; c.fillRect(hx - 8, hy + 7, 2.5, 2); c.fillRect(hx - 2, hy + 7, 2.5, 2);
  c.fillStyle = '#0005'; for (let k = 0; k < 6; k++) c.fillRect(hx - 9 + k * 2.6, hy + 11 + (k % 2), 1, 1);
  // vorderer Arm, offene Hand auf Kopfhöhe des Läufers
  stroke(c, [sh[0] - 2, sh[1] + 6, -14, -60 + bob, -30, -63 + bob], 6, '#7a5a8a');
  blob(c, -33, -63 + bob, 5, '#d9cfa0');
  stroke(c, [-36, -66 + bob, -40, -69 + bob], 2, '#d9cfa0');
  c.restore();
  if (!ob.hit && Math.sin(S.t * 1.4 + ob.ph) > -0.3) {
    c.save(); c.translate(sx, gy); bubble(c, -78, -150, ['Haste ma \'n Euro?', 'Ey, Kollege!', 'Haste Feuer?'][Math.floor(ob.var * 3)], '#f6ead6'); c.restore();
  }
}
function bubble(c, x, y, txt, col) {
  c.font = '11px ' + FONT();
  const w = c.measureText(txt).width + 14;
  rrect(c, x, y, w, 20, 8); c.fillStyle = '#fff4dc'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = OUT; c.stroke();
  c.beginPath(); c.moveTo(x + w / 2 - 4, y + 20); c.lineTo(x + w / 2 + 6, y + 30); c.lineTo(x + w / 2 + 6, y + 20); c.fillStyle = '#fff4dc'; c.fill(); c.stroke();
  c.fillStyle = col === '#f6ead6' ? '#3a2a19' : col; c.textBaseline = 'middle'; c.fillText(txt, x + 7, y + 11); c.textBaseline = 'alphabetic';
}

// Büdchen: steht an der Hauswand, die Figur hält direkt vor der Theke (sx = Haltepunkt der Figur).
// Alles Unbewegte ist vorgezeichnet, pro Bild kommt nur das Leuchten der Schrift dazu.
const KX0 = -78, KX1 = 128;          // Korpus links und rechts, relativ zum Haltepunkt
function paintBottle(g, x, y, h, col) {
  const w = h * 0.42;
  g.fillStyle = col;
  g.beginPath(); g.moveTo(x - w / 2, y); g.lineTo(x - w / 2, y - h * 0.62); g.quadraticCurveTo(x - w / 2, y - h * 0.75, x - w * 0.18, y - h * 0.8);
  g.lineTo(x - w * 0.18, y - h); g.lineTo(x + w * 0.18, y - h); g.lineTo(x + w * 0.18, y - h * 0.8);
  g.quadraticCurveTo(x + w / 2, y - h * 0.75, x + w / 2, y - h * 0.62); g.lineTo(x + w / 2, y); g.closePath(); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(x - w / 2 + 1, y - h * 0.6, 1.2, h * 0.5);
  g.fillStyle = '#f4e3b0'; g.fillRect(x - w / 2, y - h * 0.45, w, h * 0.22);
}
function paintCrate(g, x, y, col) {
  // Bierkasten, y = Unterkante
  g.fillStyle = OUT; g.fillRect(x - 1.5, y - 23.5, 41, 25);
  g.fillStyle = col; g.fillRect(x, y - 22, 38, 22);
  g.fillStyle = tone(col, 0.7); g.fillRect(x, y - 22, 38, 3); g.fillRect(x + 12, y - 16, 14, 5);
  g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(x + 2, y - 8, 34, 1.5);
  g.fillStyle = '#6a3a10';
  for (let k = 0; k < 5; k++) g.fillRect(x + 3 + k * 7.2, y - 30, 4, 8);
  g.fillStyle = '#e8c860';
  for (let k = 0; k < 5; k++) g.fillRect(x + 2.6 + k * 7.2, y - 31.5, 4.8, 2);
}
function paintKiosk(g, n) {
  const x0 = KX0, x1 = KX1, w = x1 - x0, roof = 96, base = WALL + 24;
  // Lichtschein auf Wand und Bürgersteig
  let gr = g.createRadialGradient(25, 190, 20, 25, 190, 190);
  gr.addColorStop(0, 'rgba(255,207,102,0.30)'); gr.addColorStop(1, 'rgba(255,207,102,0)');
  g.fillStyle = gr; g.fillRect(x0 - 140, 20, w + 280, base - 20);
  g.save(); g.translate(25, base + 12); g.scale(1, 0.18);
  gr = g.createRadialGradient(0, 0, 10, 0, 0, 170);
  gr.addColorStop(0, 'rgba(255,207,102,0.35)'); gr.addColorStop(1, 'rgba(255,207,102,0)');
  g.fillStyle = gr; g.beginPath(); g.arc(0, 0, 170, 0, 7); g.fill(); g.restore();
  // Bierkästen links neben dem Büdchen
  paintCrate(g, x0 - 46, base, '#c0392b'); paintCrate(g, x0 - 44, base - 24, '#e0a020'); paintCrate(g, x0 - 88, base, '#2f7a3a');
  // Korpus mit Brettern
  g.fillStyle = '#2f5a3a'; g.fillRect(x0, roof, w, base - roof);
  g.fillStyle = 'rgba(0,0,0,0.16)'; for (let x = x0 + 10; x < x1; x += 11) g.fillRect(x, roof, 1.5, base - roof);
  g.fillStyle = 'rgba(255,255,255,0.05)'; for (let x = x0 + 11.5; x < x1; x += 11) g.fillRect(x, roof, 1, base - roof);
  g.fillStyle = '#1f3d28'; g.fillRect(x0, base - 12, w, 12);
  g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x0, base - 12, w, 1.5);
  // Fenster mit Regalen
  const wx = x0 + 12, wy = 132, ww = w - 24, wh = 82;
  g.fillStyle = '#3a2414'; g.fillRect(wx - 5, wy - 5, ww + 10, wh + 5);
  gr = g.createLinearGradient(0, wy, 0, wy + wh);
  gr.addColorStop(0, '#ffe3a0'); gr.addColorStop(1, '#eaa64c');
  g.fillStyle = gr; g.fillRect(wx, wy, ww, wh);
  const BC = ['#7a4212', '#2f6a2a', '#8a4a16', '#c0302a', '#6a3a10', '#cfd8c8'];
  for (let r = 0; r < 2; r++) {
    const sy = wy + 30 + r * 28;
    g.fillStyle = '#8a5a2a'; g.fillRect(wx, sy, ww, 3);
    g.fillStyle = 'rgba(0,0,0,0.15)'; g.fillRect(wx, sy + 3, ww, 3);
    for (let k = 0; k < 13; k++) paintBottle(g, wx + 8 + k * 12.6, sy, 17 + (k % 3 === 1 ? 3 : 0), BC[(k * 3 + r * 2 + n) % BC.length]);
  }
  // Chipstüten oben am Fensterrand
  for (let k = 0; k < 6; k++) {
    g.fillStyle = ['#e4513b', '#f5a524', '#4fb3ff', '#7ac36a'][(k + n) % 4];
    g.fillRect(wx + 4 + k * 12, wy + 2, 10, 13);
    g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillRect(wx + 6 + k * 12, wy + 6, 6, 3);
  }
  // Büdchenbesitzer mit Schnauzer, Arme auf der Theke
  const bx = 78, by = wy + wh;
  rrect(g, bx - 20, by - 34, 40, 40, 12); g.fillStyle = '#f6ead6'; g.fill(); g.lineWidth = 2.5; g.strokeStyle = OUT; g.stroke();
  g.fillStyle = '#e2d4b8'; g.beginPath(); g.moveTo(bx - 9, by - 34); g.lineTo(bx, by - 26); g.lineTo(bx + 9, by - 34); g.fill();
  blob(g, bx, by - 48, 15, '#e8b080');
  g.fillStyle = '#3a2a20';
  g.beginPath(); g.arc(bx, by - 52, 15.5, Math.PI * 1.05, Math.PI * 1.95); g.lineTo(bx + 9, by - 58); g.quadraticCurveTo(bx, by - 62, bx - 9, by - 58); g.closePath(); g.fill();
  g.fillStyle = OUT; g.beginPath(); g.arc(bx - 6, by - 50, 1.8, 0, 7); g.arc(bx + 6, by - 50, 1.8, 0, 7); g.fill();
  g.strokeStyle = OUT; g.lineWidth = 2; g.beginPath(); g.moveTo(bx - 10, by - 54); g.quadraticCurveTo(bx - 6, by - 58, bx - 2, by - 56); g.moveTo(bx + 2, by - 56); g.quadraticCurveTo(bx + 6, by - 58, bx + 10, by - 54); g.stroke();
  g.fillStyle = '#d89a68'; g.beginPath(); g.ellipse(bx, by - 45, 3.5, 4, 0, 0, 7); g.fill();
  g.fillStyle = '#2a1a10'; g.beginPath(); g.moveTo(bx - 12, by - 38); g.quadraticCurveTo(bx, by - 46, bx + 12, by - 38); g.quadraticCurveTo(bx, by - 40, bx - 12, by - 38); g.fill();
  g.strokeStyle = OUT; g.lineWidth = 1.8; g.beginPath(); g.arc(bx, by - 39, 5, 0.3, Math.PI - 0.3); g.stroke();
  stroke(g, [bx - 18, by - 22, bx - 26, by - 4], 7, '#e8b080'); stroke(g, [bx + 18, by - 22, bx + 24, by - 4], 7, '#e8b080');
  // Theke mit Bonbonglas
  g.fillStyle = '#5a3a1a'; g.fillRect(wx - 8, wy + wh, ww + 16, 9);
  g.fillStyle = '#7a5226'; g.fillRect(wx - 8, wy + wh, ww + 16, 2.5);
  g.lineWidth = 2.5; g.strokeStyle = OUT; g.strokeRect(wx - 8, wy + wh, ww + 16, 9);
  g.fillStyle = 'rgba(230,240,255,0.55)'; rrect(g, wx + 14, by - 20, 18, 20, 4); g.fill(); g.lineWidth = 1.5; g.stroke();
  for (let k = 0; k < 7; k++) { g.fillStyle = ['#e4513b', '#7ac36a', '#f5a524', '#c08af5'][k % 4]; g.beginPath(); g.arc(wx + 18 + (k % 3) * 5, by - 4 - Math.floor(k / 3) * 5, 2.2, 0, 7); g.fill(); }
  g.fillStyle = '#c0302a'; g.fillRect(wx + 12, by - 23, 22, 4);
  // Plakat unter der Theke
  g.fillStyle = '#f6ead6'; g.fillRect(x1 - 62, base - 42, 46, 27); g.lineWidth = 2; g.strokeStyle = OUT; g.strokeRect(x1 - 62, base - 42, 46, 27);
  g.font = '9px ' + FONT(); g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#2f6a2a'; g.fillText('ZEITUNG', x1 - 39, base - 34); g.fillStyle = '#e4513b'; g.fillText('LOTTO', x1 - 39, base - 23);
  // Rahmen
  g.lineWidth = 3; g.strokeStyle = OUT; g.strokeRect(x0, roof, w, base - roof);
  // Markise mit Bögen
  const ax0 = x0 - 8, aw = w + 16, at = roof + 4, ah = 20, nst = 9;
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(x0, at + ah, w, 10);
  for (let k = 0; k < nst; k++) {
    const sx = ax0 + k * aw / nst, sw = aw / nst;
    g.fillStyle = k % 2 ? '#f6ead6' : '#e4513b';
    g.beginPath(); g.moveTo(sx, at); g.lineTo(sx + sw, at); g.lineTo(sx + sw, at + ah); g.arc(sx + sw / 2, at + ah, sw / 2, 0, Math.PI); g.closePath(); g.fill();
    g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(sx, at, sw, 5);
  }
  g.lineWidth = 2.5; g.strokeStyle = OUT; g.beginPath();
  g.moveTo(ax0, at); g.lineTo(ax0 + aw, at); g.lineTo(ax0 + aw, at + ah);
  for (let k = nst - 1; k >= 0; k--) g.arc(ax0 + (k + 0.5) * aw / nst, at + ah, aw / nst / 2, 0, Math.PI);
  g.closePath(); g.stroke();
  // Dach und Schild
  g.fillStyle = '#1c2a20'; g.fillRect(x0 - 12, roof - 6, w + 24, 10);
  g.fillStyle = 'rgba(255,255,255,0.15)'; g.fillRect(x0 - 12, roof - 6, w + 24, 2);
  g.lineWidth = 2.5; g.strokeStyle = OUT; g.strokeRect(x0 - 12, roof - 6, w + 24, 10);
  g.fillStyle = '#26262a'; g.fillRect(x0 + 20, roof - 14, 3, 8); g.fillRect(x1 - 23, roof - 14, 3, 8);
  rrect(g, x0 - 6, roof - 46, w + 12, 34, 5); g.fillStyle = '#1a1006'; g.fill(); g.lineWidth = 3; g.stroke();
  g.strokeStyle = 'rgba(245,165,36,0.35)'; g.lineWidth = 1.5; rrect(g, x0 - 1, roof - 41, w + 2, 24, 3); g.stroke();
  g.font = '19px ' + FONT();
  g.shadowColor = '#f5a524'; g.shadowBlur = 10; g.fillStyle = '#ffcf66';
  g.fillText('BÜDCHEN ' + n, (x0 + x1) / 2, roof - 28); g.shadowBlur = 0;
  g.fillStyle = '#fff4dc'; g.globalAlpha = 0.6; g.fillText('BÜDCHEN ' + n, (x0 + x1) / 2, roof - 28.5); g.globalAlpha = 1;
  // Aufsteller rechts vorn
  const ax = x1 + 14, ay = base + 10;
  g.strokeStyle = OUT; g.lineWidth = 3; g.beginPath(); g.moveTo(ax + 4, ay); g.lineTo(ax + 10, ay - 60); g.lineTo(ax + 40, ay); g.stroke();
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.beginPath(); g.ellipse(ax + 22, ay + 1, 22, 3, 0, 0, 7); g.fill();
  rrect(g, ax, ay - 62, 36, 54, 3); g.fillStyle = '#2a2420'; g.fill(); g.lineWidth = 3; g.strokeStyle = OUT; g.stroke();
  g.fillStyle = '#3a332e'; g.fillRect(ax + 3, ay - 59, 30, 48);
  g.font = '9px ' + FONT(); g.fillStyle = '#ffcf66'; g.fillText('BIER', ax + 18, ay - 50); g.fillText('KALT', ax + 18, ay - 39);
  g.fillStyle = '#f6ead6'; g.font = '10px ' + FONT(); g.fillText('1,20', ax + 18, ay - 22);
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
}
function drawKiosk(c, sx, n, active) {
  blit(c, sprite('kiosk' + n + (fontOk ? 'b' : ''), 420, 320, 200, 0, (g) => paintKiosk(g, n)), sx, 0);
  if (active) {
    // Schild leuchtet stärker, solange man davor steht
    const s = sprite('kioskglow' + n + (fontOk ? 'b' : ''), KX1 - KX0 + 60, 60, 30 - KX0, 60, (g) => {
      g.font = '19px ' + FONT(); g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb020'; g.shadowBlur = 16; g.fillStyle = '#ffe9a8';
      g.fillText('BÜDCHEN ' + n, (KX0 + KX1) / 2, -28); g.fillText('BÜDCHEN ' + n, (KX0 + KX1) / 2, -28);
    });
    c.globalAlpha = 0.45 + 0.4 * Math.sin(S.t * 4);
    blit(c, s, sx, 96);
    c.globalAlpha = 1;
  }
}

// ---------- Frame ----------
function landscape() { return innerWidth >= innerHeight || Q.has('portrait'); }

function drawWorld(c) {
  c.save();
  drawSky(c); drawSkyline(c); drawFacades(c);
  drawLamps(c);
  drawSidewalk(c);
  const cam = S.x - PX;
  // Büdchen
  for (let i = 0; i < KIOSKS; i++) {
    const sx = S.course.K[i] - cam;
    if (sx > -240 && sx < VW + 220) drawKiosk(c, sx, i + 1, S.state === 'kiosk' && S.kiosk === i);
  }
  // Ziel-Banner hinter Büdchen 5
  const fx = S.course.K[KIOSKS - 1] - cam + 310;
  if (fx > -40 && fx < VW + 40) {
    c.fillStyle = '#f6ead6'; c.fillRect(fx, 120, 6, 200);
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) { c.fillStyle = (r + k) % 2 ? OUT : '#f6ead6'; c.fillRect(fx + 6 + k * 10, 120 + r * 10, 10, 10); }
  }
  // andere Spieler als Schatten
  const now = performance.now();
  for (const gh of ghosts) {
    const gx = gh.x + (gh.state === 'run' ? gh.v * Math.min(0.5, (now - gh.t) / 1000) : 0);
    const sx = gx - cam;
    if (sx < -40 || sx > VW + 40) continue;
    // Schatten laufen etwas weiter hinten auf dem Bürgersteig und etwas kleiner
    c.save(); c.translate(sx, GROUND - 22); c.scale(0.88, 0.88);
    drawRunner(c, 0, 0, { color: gh.color, phase: gx / 26, pose: gh.state === 'run' ? 'run' : 'stand', alpha: 0.5, drunk: 1 - Math.exp(-(gh.beers || 0) / 7) });
    c.restore();
    c.globalAlpha = 0.85; c.font = '11px ' + FONT(); c.textAlign = 'center';
    c.fillStyle = OUT; c.fillText(gh.name, sx + 1, GROUND - 115); c.fillStyle = gh.color; c.fillText(gh.name, sx, GROUND - 116);
    c.textAlign = 'left'; c.globalAlpha = 1;
  }
  // Hindernisse
  for (const ob of S.course.obs) {
    const sx = ob.x - cam;
    if (sx > VW + 120) break;
    if (sx < -160) continue;
    if (ob.vm && ob.act < 0 && ob.x0 - S.x > ACT) continue;
    drawObstacle(c, ob, sx);
  }
  // Spieler
  const d = drunk();
  let pose = 'run';
  if (S.state === 'count') pose = 'stand';
  else if (S.state === 'kiosk' || S.state === 'finish') pose = S.sip > 0 || (S.t - S.lastSip < 0.4) ? 'drink' : 'stand';
  else if (S.slip > 0) pose = 'slip';
  else if (S.stumble > 0) pose = 'stumble';
  else if (!S.onGround) pose = S.duck ? 'duck' : 'jump';
  else if (S.duck) pose = 'duck';
  const blink = S.inv > 0 && Math.sin(S.t * 40) > 0.3;
  if (!blink) {
    c.fillStyle = '#0004'; c.beginPath(); c.ellipse(PX, GROUND + 2, 16 - Math.min(10, S.y / 10), 4, 0, 0, 7); c.fill();
    drawRunner(c, PX, GROUND - S.y, { color: opts.color, phase: S.phase, pose, drunk: d, lean: Math.sin(S.wobble * 1.7) * 0.18 * d });
  }
  // Popups über der Figur (am Büdchen stehen sie in der Karte)
  if (S.state === 'kiosk') { c.restore(); return; }
  c.font = '15px ' + FONT(); c.textAlign = 'center';
  for (const p of S.popups) {
    c.globalAlpha = 1 - p.t / 1.3;
    c.lineWidth = 4; c.strokeStyle = OUT; c.strokeText(p.txt, PX + 20, GROUND - 110 - p.t * 30);
    c.fillStyle = p.col; c.fillText(p.txt, PX + 20, GROUND - 110 - p.t * 30);
  }
  c.globalAlpha = 1; c.textAlign = 'left';
  c.restore();
}

function render() {
  const d = drunk();
  // Unschärfe: die Welt wird bei Suff in geringerer Auflösung gezeichnet und hochskaliert
  const blurQ = Math.round((1 - 0.62 * d * (0.85 + 0.15 * Math.sin(S.t * 1.3))) * 10) / 10;
  if (blurQ !== bufQ || buf.width !== Math.round(W * blurQ)) {
    bufQ = blurQ; buf.width = Math.max(2, Math.round(W * blurQ)); buf.height = Math.max(2, Math.round(H * blurQ));
  }
  const bs = SC * blurQ;
  bctx.setTransform(bs, 0, 0, bs, 0, 0);
  // Vorgezeichnete Bilder liegen in voller Auflösung vor und werden pixelgenau kopiert, dann ist Glättung unnötig
  // und das Kopieren deutlich billiger. Nur auf sehr großen Bildschirmen (SC > 3) wird skaliert und geglättet.
  BS = bs; SNAP = SC <= 3;
  bctx.imageSmoothingEnabled = !SNAP;
  drawWorld(bctx);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
  // Schwanken
  const t = S.t;
  const rot = d * 0.05 * Math.sin(t * 0.9) + d * 0.02 * Math.sin(t * 2.3);
  const sh = S.shake * 6 * SC;
  const ox = d * 14 * SC * Math.sin(t * 0.7) + (Math.random() - 0.5) * sh, oy = d * 6 * SC * Math.sin(t * 1.1) + (Math.random() - 0.5) * sh;
  const zoom = 1 + d * 0.08;
  ctx.save();
  ctx.translate(W / 2 + ox, H / 2 + oy); ctx.rotate(rot); ctx.scale(zoom, zoom); ctx.translate(-W / 2, -H / 2);
  ctx.drawImage(buf, 0, 0, W, H);
  // Doppelbilder
  if (d > 0.05) {
    const dx = (10 + 26 * d) * SC * d * (0.6 + 0.4 * Math.sin(t * 0.8)), dy = 5 * SC * d * Math.sin(t * 1.3);
    ctx.globalAlpha = 0.18 + 0.32 * d;
    ctx.drawImage(buf, dx, dy, W, H);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
  // Tunnelblick
  if (d > 0.02) {
    const cx = (PX + 140) * SC, cy = 200 * SC;
    const r1 = W * lerp(0.62, 0.16, d), r2 = W * lerp(0.95, 0.52, d);
    const g = ctx.createRadialGradient(cx, cy, r1, cx, cy, r2);
    g.addColorStop(0, 'rgba(10,6,3,0)'); g.addColorStop(1, 'rgba(10,6,3,' + Math.min(0.97, 0.4 + 0.6 * d) + ')');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  ctx.setTransform(SC, 0, 0, SC, 0, 0);
  drawHud(ctx);
  if (S.state === 'kiosk') drawKioskUi(ctx);
  if (S.state === 'count') drawCount(ctx);
  if (S.state === 'finish') drawFinish(ctx);
}

function fmt(t) {
  const m = Math.floor(t / 60), s = t - m * 60;
  return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1).replace('.', ',');
}
function drawHud(c) {
  const L = safeL + 12, R = VW - safeR - 62;
  // Zeit
  c.fillStyle = '#000a'; rrect(c, L - 6, 6, 96, 30, 8); c.fill();
  c.font = '18px ' + FONT(); c.fillStyle = '#ffcf66'; c.textBaseline = 'middle';
  c.fillText(fmt(S.state === 'finish' ? S.result.time : S.clock), L + 2, 22);
  // Bier und Bonus
  // gezeichnetes Glas statt Emoji, damit es auf jedem Handy gleich aussieht
  const parts = [[String(S.beers), '#f6ead6']];
  if (S.extra) parts.push(['−' + S.extra * BONUS + ' s', '#7ac36a']);
  if (S.penalty) parts.push(['+' + S.penalty + ' s', '#ff8a75']);
  c.font = '13px ' + FONT();
  let tw = 0; for (const q of parts) tw += c.measureText(q[0]).width; tw += (parts.length - 1) * 9;
  const bw = tw + 38;
  c.fillStyle = '#000a'; rrect(c, R - bw, 6, bw, 30, 8); c.fill();
  c.save(); c.translate(R - bw + 15, 22); c.scale(0.62, 0.62); blit(c, glassSprite(true), 0, 1); c.restore();
  let tx = R - bw + 28;
  for (const q of parts) { c.fillStyle = q[1]; c.fillText(q[0], tx, 22); tx += c.measureText(q[0]).width + 9; }
  // Fortschritt mit Büdchen und Schatten
  const x1 = L + 104, x2 = R - bw - 14, by = 21, tot = S.course.total;
  c.fillStyle = '#000a'; rrect(c, x1 - 6, 6, x2 - x1 + 12, 30, 8); c.fill();
  c.strokeStyle = '#6b5a44'; c.lineWidth = 3; c.beginPath(); c.moveTo(x1, by); c.lineTo(x2, by); c.stroke();
  c.strokeStyle = '#f5a524'; c.beginPath(); c.moveTo(x1, by); c.lineTo(x1 + (x2 - x1) * clamp(S.x / tot, 0, 1), by); c.stroke();
  c.font = '9px ' + FONT(); c.textAlign = 'center';
  for (let i = 0; i < KIOSKS; i++) {
    const kx = x1 + (x2 - x1) * S.course.K[i] / tot;
    c.fillStyle = i < S.kiosk || (i === S.kiosk && S.state !== 'run' && S.state !== 'count') ? '#f5a524' : '#3a2a19';
    c.beginPath(); c.arc(kx, by, 7, 0, 7); c.fill(); c.lineWidth = 1.5; c.strokeStyle = '#ffcf66'; c.stroke();
    c.fillStyle = '#fff4dc'; c.fillText(String(i + 1), kx, by + 1);
  }
  const now = performance.now();
  for (const gh of ghosts) {
    const gx = gh.x + (gh.state === 'run' ? gh.v * Math.min(0.5, (now - gh.t) / 1000) : 0);
    const px = x1 + (x2 - x1) * clamp(gx / tot, 0, 1);
    c.fillStyle = gh.color; c.beginPath(); c.arc(px, by - 9, 4, 0, 7); c.fill(); c.lineWidth = 1.5; c.strokeStyle = OUT; c.stroke();
  }
  const mx = x1 + (x2 - x1) * clamp(S.x / tot, 0, 1);
  c.fillStyle = opts.color; c.beginPath(); c.moveTo(mx, by + 4); c.lineTo(mx - 6, by + 13); c.lineTo(mx + 6, by + 13); c.closePath(); c.fill(); c.strokeStyle = OUT; c.stroke();
  c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  // Tipp-Zonen
  if (S.state === 'run' || S.state === 'count') {
    const a = S.hint > 0 ? 0.75 : 0.22;
    c.globalAlpha = a; c.font = '13px ' + FONT();
    const duckOn = [...held.values()].includes('duck');
    c.fillStyle = duckOn ? '#ffcf66' : '#f6ead6';
    c.fillText('▼ DUCKEN', L, VIEW_H - 14);
    c.textAlign = 'right'; c.fillStyle = '#f6ead6';
    c.fillText('SPRINGEN ▲', VW - safeR - 14, VIEW_H - 14);
    c.textAlign = 'left'; c.globalAlpha = 1;
  }
}
function drawCount(c) {
  c.fillStyle = '#0008'; c.fillRect(0, 0, VW, VIEW_H);
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = '64px ' + FONT();
  const n = Math.ceil(S.countT - 0.2);
  const txt = n > 0 ? String(n) : 'LOS!';
  c.lineWidth = 8; c.strokeStyle = OUT; c.strokeText(txt, VW / 2, 160); c.fillStyle = '#ffcf66'; c.fillText(txt, VW / 2, 160);
  c.font = '14px ' + FONT(); c.fillStyle = '#f6ead6';
  c.fillText('Links halten: ducken · Rechts tippen: springen', VW / 2, 222);
  c.fillText('An jedem Büdchen mindestens ein Bier', VW / 2, 246);
  c.textAlign = 'left'; c.textBaseline = 'alphabetic';
}
// Bierglas für die Büdchen-Karte und die Anzeige oben, voll oder leer
function paintGlass(g, full) {
  g.beginPath(); g.moveTo(-9, -12); g.lineTo(9, -12); g.lineTo(7, 12); g.quadraticCurveTo(7, 14, 5, 14); g.lineTo(-5, 14); g.quadraticCurveTo(-7, 14, -7, 12); g.closePath();
  if (full) {
    const gr = g.createLinearGradient(-9, 0, 9, 0);
    gr.addColorStop(0, '#f7b437'); gr.addColorStop(0.5, '#ffd56a'); gr.addColorStop(1, '#d9861c');
    g.fillStyle = gr; g.fill();
    g.fillStyle = '#fff4dc'; g.beginPath(); g.moveTo(-10, -9); g.quadraticCurveTo(-11, -17, -4, -16); g.quadraticCurveTo(0, -20, 4, -16); g.quadraticCurveTo(11, -17, 10, -9); g.closePath(); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(-6, -6, 2, 15);
    g.fillStyle = 'rgba(255,255,255,0.7)'; g.beginPath(); g.arc(2, 2, 1.2, 0, 7); g.arc(-1, 7, 0.9, 0, 7); g.fill();
  } else {
    g.fillStyle = 'rgba(255,244,220,0.08)'; g.fill();
  }
  g.lineWidth = 2; g.lineJoin = 'round'; g.strokeStyle = full ? OUT : 'rgba(255,244,220,0.35)';
  g.beginPath(); g.moveTo(-9, -12); g.lineTo(-7, 12); g.quadraticCurveTo(-7, 14, -5, 14); g.lineTo(5, 14); g.quadraticCurveTo(7, 14, 7, 12); g.lineTo(9, -12); g.stroke();
}
const glassSprite = (full) => sprite(full ? 'glas1' : 'glas0', 26, 38, 13, 20, (g) => paintGlass(g, full), true);
function kioskPanel() { const w = 268; return { x: VW - safeR - 14 - w, y: 48, w, h: 196 }; }
function drawKioskUi(c) {
  const d = drunk();
  const P = kioskPanel();
  const sway = Math.sin(S.wobble * 2) * 4 * d;
  c.save(); c.translate(sway, 0);
  c.fillStyle = 'rgba(0,0,0,0.35)'; rrect(c, P.x + 3, P.y + 4, P.w, P.h, 14); c.fill();
  c.fillStyle = 'rgba(22,15,9,0.94)'; rrect(c, P.x, P.y, P.w, P.h, 14); c.fill(); c.lineWidth = 2; c.strokeStyle = '#f5a524'; c.stroke();
  c.font = '16px ' + FONT(); c.fillStyle = '#ffcf66'; c.fillText('BÜDCHEN ' + (S.kiosk + 1) + ' VON ' + KIOSKS, P.x + 14, P.y + 27);
  c.font = '12px system-ui,sans-serif'; c.fillStyle = '#d8c6a8';
  c.fillText('Tippen = Schluck. Ein Bier ist Pflicht.', P.x + 14, P.y + 46);
  c.fillText('Jedes weitere: −' + BONUS + ' s, aber du wirst blauer.', P.x + 14, P.y + 61);
  c.fillStyle = '#3a2a19'; c.fillRect(P.x + 12, P.y + 71, P.w - 24, 1);
  // Flasche mit Füllstand
  const bx = P.x + 44, bT = P.y + 80, bB = P.y + P.h - 12;
  const sc = (bB - bT) / 168;
  c.save(); c.translate(bx, bT); c.scale(sc, sc);
  c.beginPath();
  c.moveTo(-9, 0); c.lineTo(9, 0); c.lineTo(9, 34); c.quadraticCurveTo(30, 54, 30, 76);
  c.lineTo(30, 162); c.quadraticCurveTo(30, 168, 24, 168); c.lineTo(-24, 168); c.quadraticCurveTo(-30, 168, -30, 162);
  c.lineTo(-30, 76); c.quadraticCurveTo(-30, 54, -9, 34); c.closePath();
  c.fillStyle = '#3b200a'; c.fill();
  c.save(); c.clip();
  const full = S.beersHere >= MAX_BEER ? 0 : 1 - S.sip / SIPS;
  const ly = 168 - 158 * full;
  c.fillStyle = '#e8961c'; c.fillRect(-32, ly, 64, 168 - ly);
  c.fillStyle = '#c47512'; c.fillRect(14, ly, 18, 168 - ly);
  c.fillStyle = '#fff4dc'; c.fillRect(-32, ly - 5, 64, 6);
  c.fillStyle = 'rgba(255,255,255,0.22)'; c.fillRect(-22, 60, 6, 92);
  c.restore();
  c.lineWidth = 3.5 / sc; c.strokeStyle = OUT; c.stroke();
  c.fillStyle = '#c0302a'; c.fillRect(-9, -4, 18, 10); c.lineWidth = 2.5 / sc; c.strokeRect(-9, -4, 18, 10);
  c.fillStyle = '#f4e3b0'; c.fillRect(-26, 96, 52, 40); c.strokeRect(-26, 96, 52, 40);
  c.font = '12px ' + FONT(); c.fillStyle = '#7a4212'; c.textAlign = 'center';
  c.fillText('KIEZ', 0, 113); c.fillText('PILS', 0, 128);
  c.restore();
  // Bierzähler 2x2: Glas und Beschriftung
  c.textAlign = 'left'; c.textBaseline = 'middle';
  for (let i = 0; i < MAX_BEER; i++) {
    const cx = P.x + 92 + (i % 2) * 84, cy = P.y + 100 + Math.floor(i / 2) * 48;
    const on = i < S.beersHere;
    blit(c, glassSprite(on), cx + 12, cy);
    c.font = '11px ' + FONT();
    c.fillStyle = on ? (i === 0 ? '#ffcf66' : '#7ac36a') : (i === 0 ? 'rgba(255,207,102,0.55)' : 'rgba(122,195,106,0.5)');
    c.fillText(i === 0 ? 'PFLICHT' : '−' + BONUS + ' S', cx + 28, cy + 1);
  }
  c.font = '12px system-ui,sans-serif'; c.fillStyle = '#b49f80';
  c.fillText('Intus: ' + S.beers + ' Bier', P.x + 92, P.y + P.h - 16);
  c.textBaseline = 'alphabetic';
  // Popups über den Gläsern
  c.font = '17px ' + FONT(); c.textAlign = 'center'; c.lineJoin = 'round';
  for (const p of S.popups) {
    c.globalAlpha = 1 - p.t / 1.3;
    c.lineWidth = 5; c.strokeStyle = OUT; c.strokeText(p.txt, P.x + 176, P.y + 130 - p.t * 14);
    c.fillStyle = p.col; c.fillText(p.txt, P.x + 176, P.y + 130 - p.t * 14);
  }
  c.globalAlpha = 1; c.textAlign = 'left';
  c.restore();
  // Weiter-Knopf
  const b = kioskBtn(), ok = S.beersHere >= 1;
  c.save(); c.translate(-sway, 0);
  c.fillStyle = ok ? '#8a5a10' : 'rgba(0,0,0,0.35)'; rrect(c, b.x, b.y + 4, b.w, b.h, 14); c.fill();
  c.fillStyle = ok ? '#f5a524' : '#2a1d12'; rrect(c, b.x, b.y, b.w, b.h, 14); c.fill();
  c.lineWidth = 2; c.strokeStyle = ok ? '#ffcf66' : '#5a4630'; c.stroke();
  c.font = '18px ' + FONT(); c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillStyle = ok ? '#1a1006' : '#8a7660';
  c.fillText(S.kiosk >= KIOSKS - 1 ? 'TOUR BEENDEN' : (ok ? 'WEITER ➜' : 'ERST EIN BIER'), b.x + b.w / 2, b.y + b.h / 2 + 1);
  c.restore();
  c.textAlign = 'left'; c.textBaseline = 'alphabetic';
}
function drawFinish(c) {
  const k = clamp(S.finishT / 0.35, 0, 1);
  c.fillStyle = 'rgba(0,0,0,' + (0.6 * k) + ')'; c.fillRect(0, 0, VW, VIEW_H);
  const r = S.result, w = 360, h = 178, x = VW / 2 - w / 2, y = 112 + (1 - k) * 20;
  c.globalAlpha = k;
  c.fillStyle = 'rgba(0,0,0,0.35)'; rrect(c, x + 4, y + 5, w, h, 16); c.fill();
  c.fillStyle = 'rgba(22,15,9,0.95)'; rrect(c, x, y, w, h, 16); c.fill(); c.lineWidth = 2; c.strokeStyle = '#f5a524'; c.stroke();
  c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
  c.font = '34px ' + FONT(); c.lineWidth = 7; c.strokeStyle = OUT;
  c.strokeText('TOUR GESCHAFFT!', VW / 2, y - 30); c.fillStyle = '#ffcf66'; c.fillText('TOUR GESCHAFFT!', VW / 2, y - 30);
  const cols = [['ZEIT', fmt(r.time), '#f6ead6'], ['STÜRZE', '+' + r.penalty + ' s', '#ff8a75'], ['BIERBONUS', '−' + r.bonus + ' s', '#7ac36a']];
  cols.forEach((q, i) => {
    const cx = x + w / 6 + i * w / 3;
    c.font = '10px ' + FONT(); c.fillStyle = '#b49f80'; c.fillText(q[0], cx, y + 48);
    c.font = '18px ' + FONT(); c.fillStyle = q[2]; c.fillText(q[1], cx, y + 72);
  });
  c.fillStyle = '#3a2a19'; c.fillRect(x + 16, y + 96, w - 32, 1);
  c.font = '11px ' + FONT(); c.fillStyle = '#b49f80'; c.fillText('WERTUNG', VW / 2, y + 116);
  c.font = '32px ' + FONT(); c.fillStyle = '#7ac36a'; c.fillText(fmt(Math.max(0, r.score)), VW / 2, y + 148);
  c.globalAlpha = 1;
  c.textAlign = 'left'; c.textBaseline = 'alphabetic';
}

// ---------- Schleife ----------
let last = 0, accT = 0;
function frame(now) {
  if (!running) return;
  if (T.bgloop) setTimeout(() => frame(performance.now()), 16); else requestAnimationFrame(frame);
  const dt = Math.min(0.25, (now - (last || now)) / 1000);
  last = now;
  accT += dt;
  while (accT >= STEP) { update(STEP); accT -= STEP; }
  render();
}

const Game = {
  onAbort: null,
  // o: { seed, color, name, onProgress(p, force), onDone(result) }
  start(o) {
    opts = o; ghosts = []; held.clear();
    resize();
    S = newRun(o);
    running = true; last = 0; accT = 0;
    if (T.bgloop) setTimeout(() => frame(performance.now()), 16); else requestAnimationFrame(frame);
  },
  stop() { running = false; S = null; },
  setGhosts(list) { ghosts = list; },
  // nur für Tests: Blick in den Zustand
  peek() { const nx = S && S.course.obs.find((o) => o.x + o.w > S.x - 12); return S && { next: nx && nx.type, dist: nx && Math.round(nx.x - S.x), x: S.x, state: S.state, kiosk: S.kiosk, beers: S.beers, hits: S.hits, clock: S.clock, total: S.course.total, delay: inputDelay(), drunk: drunk() }; },
};
document.getElementById('rabort').addEventListener('click', () => { if (Game.onAbort) Game.onAbort(); });
window.Game = Game;
})();
