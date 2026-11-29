// Menu, rooms and duel flow. One phone hosts a room, the other joins by code or QR link.
// The host holds the shared state G and sends it to the guest after every change.
// Networking: PeerJS (WebRTC data channel, public PeerJS broker for the handshake).
// Test mode ?net=bc uses a BroadcastChannel so two tabs of one browser can play each other.
// A room is either a game room (mode 'duel', up to 6 players, the host picks the game, Sub PRD F-05)
// or a kiosk tour (Sub PRD F-01, 2 to 8 players). Beer pong with two is the duel as before.
import { Game } from './throw.js';
import { ROUTE, GAMES } from './route.js';
import * as Tour from './tour.js';
import * as Scan from './scan.js';
import * as Race from './race-load.js';

const THROWS = 6;
const PEER_PREFIX = 'wurfbp-';
// Mode 'duel' keeps its name so rooms saved by older versions resume; it now means "game room".
const MAX_PLAYERS = { duel: 6, tour: 8 };
// Games a room can play (F-05, D-18). A third game adds a row here and its round handlers.
const ROOM_GAMES = {
  beerpong: { name: 'Beerpong', icon: '🏓' },
  race: { name: 'Büdchenlauf', icon: '🏃' },
};
const COLORS = ['#f5a524', '#4fb3ff', '#e4513b', '#7ac36a', '#c08af5', '#ff7ab8'];

const $ = (s) => document.querySelector(s);
const app = $('#app');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const Q = new URLSearchParams(location.search);
// Debug mode is on by default while the tour is tested (Sub PRD F-01, D-13); ?debug=0 turns it off.
const DEBUG = Q.get('debug') !== '0';
const NS = 'wurfbp' + (Q.get('dev') ? '-' + Q.get('dev') : '') + ':';
const ls = {
  get(k, d) { try { const v = localStorage.getItem(NS + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem(NS + k); } catch (e) { /* storage unavailable */ } },
};
const DEV = Q.get('dev') || ls.get('dev', null) || (() => { const d = 'd' + Math.random().toString(36).slice(2, 9); ls.set('dev', d); return d; })();
// The name is asked once and kept in localStorage (D-17). Until one is saved, the app shows only the name screen.
const NAME_MAX = 16;
const tidyName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
let myName = tidyName(ls.get('name', ''));
let G = null;                                    // shared room state, owned by the host
const L = { mode: null, code: null, status: '', ui: {}, playRound: 0, doneHits: null, inGame: false, solo: false, stage: null, raceDone: null, soloResult: null };
const POS = new Map();                           // race: dev -> last position, for the shadows (F-05)
let pendingRender = false;
// Set by build.sh (D-16); 'dev' when menu.js runs without the build.
const APP_VERSION = typeof __VERSION__ !== 'undefined' ? __VERSION__ : 'dev';

/* ---------- network ---------- */
const USE_BC = Q.get('net') === 'bc';
const NET = { peer: null, conns: new Map(), conn: null, bc: null, timer: null, reconnect: null, posTimer: null };
function setStatus(s) {
  if (L.status === s) return;
  L.status = s;
  const el = $('#netst'); if (el) el.textContent = stIcon();
  if (L.mode === 'client' && !G) scheduleRender();
}
function stIcon() { return { online: '🟢', noroom: '🔴', nolib: '🔴', full: '🔴', offline: '🔴' }[L.status] || '🟠'; }
function netStop() {
  clearTimeout(NET.timer); clearInterval(NET.posTimer);
  try { NET.peer && NET.peer.destroy(); } catch (e) { /* already gone */ }
  try { NET.bc && NET.bc.close(); } catch (e) { /* already gone */ }
  NET.peer = null; NET.conn = null; NET.bc = null; NET.reconnect = null; NET.conns.clear(); NET.posTimer = null;
}
function netHost(code) {
  netStop();
  NET.posTimer = setInterval(hostBroadcastPos, 200);
  if (USE_BC) {
    NET.bc = new BroadcastChannel(PEER_PREFIX + code);
    NET.bc.onmessage = (e) => { const m = e.data; if (m.to === 'host') hostRecv(m.from, m.msg, null); };
    setStatus('online'); return;
  }
  if (typeof Peer === 'undefined') { setStatus('nolib'); return; }
  let peer;
  try { peer = new Peer(PEER_PREFIX + code.toLowerCase(), { debug: 0 }); } catch (e) { setStatus('nolib'); return; }
  NET.peer = peer; setStatus('connecting');
  peer.on('open', () => setStatus('online'));
  peer.on('connection', (conn) => {
    conn.on('data', (d) => {
      if (d && d.t === 'hello') {
        conn._dev = d.dev;
        const old = NET.conns.get(d.dev);
        if (old && old !== conn) try { old.close(); } catch (e) { /* already closed */ }
        NET.conns.set(d.dev, conn);
      }
      if (conn._dev) hostRecv(conn._dev, d, conn);
    });
    conn.on('close', () => {
      if (conn._dev && NET.conns.get(conn._dev) === conn) { NET.conns.delete(conn._dev); if (G) hostAct(conn._dev, { a: 'offline' }); }
    });
    conn.on('error', () => {});
  });
  peer.on('disconnected', () => {
    setStatus('reconnecting'); clearTimeout(NET.timer);
    NET.timer = setTimeout(() => { try { if (NET.peer === peer && !peer.destroyed) peer.reconnect(); } catch (e) { /* retried on next event */ } }, 2000);
  });
  peer.on('error', (e) => {
    if (e.type === 'unavailable-id') {
      setStatus('idtaken'); clearTimeout(NET.timer);
      NET.timer = setTimeout(() => { if (L.mode === 'host' && NET.peer === peer) netHost(code); }, 5000);
    } else if (e.type === 'browser-incompatible') setStatus('nolib');
    else setStatus('reconnecting');
  });
}
function hostSendAll(msg) {
  if (NET.bc) { NET.bc.postMessage({ to: 'all', msg }); return; }
  NET.conns.forEach((c) => { try { if (c.open) c.send(msg); } catch (e) { /* guest will resync on reconnect */ } });
}
function hostSendTo(dev, conn, msg) {
  if (NET.bc) { NET.bc.postMessage({ to: dev, msg }); return; }
  try { if (conn && conn.open) conn.send(msg); } catch (e) { /* guest is gone */ }
}
function hostRecv(dev, msg, conn) {
  if (!msg || !dev || !G) return;
  if (msg.t === 'hello') {
    const known = G.players.some((p) => p.dev === dev);
    const max = MAX_PLAYERS[modeOf()];
    if (!known && G.players.length >= max) { hostSendTo(dev, conn, { t: 'full', max }); return; }
    hostAct(dev, { a: 'hello', name: msg.name });
    return;
  }
  if (msg.t === 'pos') { if (isRace() && G.screen === 'play' && msg.round === G.round) POS.set(dev, Object.assign({}, msg.p, { t: performance.now() })); return; }
  if (msg.t === 'act') hostAct(dev, msg);
}
// Race positions go as small 'pos' messages five times a second, never through G (prototype design).
function hostBroadcastPos() {
  if (!G || !isRace() || G.screen !== 'play' || POS.size === 0) return;
  const P = {};
  POS.forEach((p, dev) => { P[dev] = { x: p.x, v: p.v, state: p.state, kiosk: p.kiosk, beers: p.beers }; });
  hostSendAll({ t: 'pos', round: G.round, P });
  pushGhosts();
}
function netJoin(code) {
  netStop();
  if (USE_BC) {
    NET.bc = new BroadcastChannel(PEER_PREFIX + code);
    NET.bc.onmessage = (e) => { const m = e.data; if (m.to === 'all' || m.to === DEV) clientRecv(m.msg); };
    setStatus('connecting');
    const hi = () => { if (L.mode === 'client' && !G && L.status !== 'full') { clientSend({ t: 'hello', dev: DEV, name: myName }); NET.timer = setTimeout(hi, 1500); } };
    hi(); return;
  }
  if (typeof Peer === 'undefined') { setStatus('nolib'); return; }
  let peer;
  try { peer = new Peer({ debug: 0 }); } catch (e) { setStatus('nolib'); return; }
  NET.peer = peer; setStatus('connecting');
  const retry = () => { clearTimeout(NET.timer); NET.timer = setTimeout(connect, 3000); };
  function connect() {
    if (NET.peer !== peer || L.mode !== 'client') return;
    if (peer.destroyed) { netJoin(code); return; }
    if (peer.disconnected) { try { peer.reconnect(); } catch (e) { /* retried below */ } retry(); return; }
    if (NET.conn && NET.conn.open) return;
    const c = peer.connect(PEER_PREFIX + code.toLowerCase(), { reliable: true }); NET.conn = c;
    c.on('open', () => { setStatus('online'); c.send({ t: 'hello', dev: DEV, name: myName }); });
    c.on('data', clientRecv);
    c.on('close', () => { if (NET.conn === c && L.status !== 'full') { setStatus('reconnecting'); retry(); } });
    c.on('error', () => {});
    setTimeout(() => { if (NET.conn === c && !c.open) { try { c.close(); } catch (e) { /* already closed */ } retry(); } }, 8000);
  }
  NET.reconnect = connect;
  peer.on('open', connect);
  peer.on('disconnected', () => { setStatus('reconnecting'); retry(); });
  peer.on('error', (e) => {
    if (e.type === 'peer-unavailable') setStatus('noroom');
    else if (e.type === 'browser-incompatible') { setStatus('nolib'); return; }
    else setStatus('reconnecting');
    retry();
  });
}
function clientSend(msg) {
  if (NET.bc) { NET.bc.postMessage({ to: 'host', from: DEV, msg }); return true; }
  if (NET.conn && NET.conn.open) { try { NET.conn.send(msg); return true; } catch (e) { /* reported as failure */ } }
  return false;
}
function clientRecv(msg) {
  if (!msg) return;
  if (msg.t === 'full') { clearTimeout(NET.timer); L.fullMax = msg.max || 2; setStatus('full'); scheduleRender(); return; }
  if (msg.t === 'pos') {
    if (!G || msg.round !== G.round) return;
    const now = performance.now();
    for (const dev in msg.P) if (dev !== DEV) POS.set(dev, Object.assign({}, msg.P[dev], { t: now }));
    pushGhosts();
    return;
  }
  if (msg.t !== 'state') return;
  if (NET.bc) { clearTimeout(NET.timer); setStatus('online'); }
  G = msg.G;
  onState();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (L.mode === 'client' && !NET.bc && !(NET.conn && NET.conn.open) && NET.reconnect) NET.reconnect();
  if (L.mode === 'host' && NET.peer) {
    if (NET.peer.destroyed) netHost(L.code);
    else if (NET.peer.disconnected) try { NET.peer.reconnect(); } catch (e) { /* retried by the peer events */ }
  }
});

/* ---------- host logic ---------- */
function newG(code, name, mode, game) {
  const g = { code, mode: mode || 'duel', rev: 0, round: 0, screen: 'lobby', players: [{ dev: DEV, name: cleanName(name), online: true, color: COLORS[0] }], scores: {} };
  if (g.mode === 'tour') g.tour = newTour();
  else g.game = ROOM_GAMES[game] ? game : 'beerpong';
  return g;
}
// Rooms saved by an older version have no mode: they are duels. No game: beer pong (D-18).
const modeOf = () => (G && G.mode) || 'duel';
const isTour = () => modeOf() === 'tour';
const roomGame = () => (G && !isTour() && ROOM_GAMES[G.game] ? G.game : 'beerpong');
const isRace = () => !!G && !isTour() && roomGame() === 'race';
// Beer pong with three or more in a room: a round for all like at a tour kiosk (F-05, D-20).
const isGroupBP = () => !!G && !isTour() && !isRace() && !!G.groupRound;
function freeColor() { return COLORS.find((c) => !G.players.some((p) => p.color === c)) || COLORS[G.players.length % COLORS.length]; }
const colorOf = (p) => p.color || COLORS[Math.max(0, G.players.indexOf(p)) % COLORS.length];
function newTour() { return { route: ROUTE, cur: 0, tally: {}, log: [], pending: null }; }
const curStation = () => (G && G.tour ? G.tour.route.stations[G.tour.cur] : null);
function cleanName(n) { return (n || '').trim().slice(0, 16) || 'Gast'; }
function uniqueName(n, self) {
  const b = cleanName(n); let x = b, i = 2;
  while (G.players.some((p) => p !== self && p.name.toLowerCase() === x.toLowerCase())) x = b + ' ' + i++;
  return x;
}
function commit() { G.rev++; ls.set('hostG', G); hostSendAll({ t: 'state', G }); onState(); }
function startRound() {
  G.round++; G.scores = {};
  if (isRace()) { // F-05: same seed for everyone in the round, a new one per round
    G.seed = (Math.random() * 2 ** 31) | 0; POS.clear();
    G.players.filter((p) => p.online).forEach((p) => { G.scores[p.dev] = { done: false }; });
    G.screen = 'play'; return;
  }
  if (!isTour()) G.groupRound = G.players.length > 2;
  // A tour or group round has the players that are online when it starts; latecomers play the next one.
  G.players.filter((p) => !(isTour() || G.groupRound) || p.online).forEach((p) => { G.scores[p.dev] = { throws: 0, hits: 0, done: false }; });
  G.screen = 'play';
}
function checkAllDone() {
  const inRound = G.players.filter((p) => G.scores[p.dev]);
  if (inRound.length && inRound.every((p) => G.scores[p.dev].done)) toResult();
}
function toResult() {
  G.screen = 'result';
  if (isTour()) G.tour.pending = decideLoser();
  else if (isGroupBP()) G.group = decideLoser();
}
// BR-04, BR-05: fewest hits buys; a tie at the bottom is drawn at random.
function decideLoser() {
  const sc = G.players.filter((p) => G.scores[p.dev]).map((p) => {
    const s = G.scores[p.dev];
    return { dev: p.dev, name: p.name, hits: s.hits, gaveUp: !!s.gaveUp, left: !!s.left };
  }).sort((a, b) => b.hits - a.hits);
  if (!sc.length) return null;
  const min = sc[sc.length - 1].hits, tied = sc.filter((s) => s.hits === min);
  const loser = tied[Math.floor(Math.random() * tied.length)];
  return { scores: sc, loser: loser.dev, loserName: loser.name, tie: tied.length > 1 };
}
function hostAct(dev, m) {
  const isHost = dev === DEV, P = G.players;
  const me = P.find((p) => p.dev === dev);
  const s = G.scores[dev];
  switch (m.a) {
    case 'hello':
      if (me) { me.online = true; if (m.name) me.name = uniqueName(m.name, me); }
      else P.push({ dev, name: uniqueName(m.name), online: true, color: freeColor() });
      break;
    case 'offline': if (!me) return; me.online = false; break;
    case 'bye':
      if (!me || isHost) return;
      if (G.screen === 'play' && s) { s.done = true; s.left = true; me.online = false; checkAllDone(); }
      // A duel without its opponent goes back to the lobby; a tour, race or group round keeps its screen.
      else { G.players = P.filter((p) => p !== me); delete G.scores[dev]; if (!isTour() && !isRace() && !isGroupBP()) G.screen = 'lobby'; }
      break;
    case 'start': case 'again':
      if (isTour() || !isHost || G.screen === 'play') return;
      if (isRace() ? !P.some((p) => p.online) : P.length < 2 || (P.length > 2 && P.filter((p) => p.online).length < 2)) return;
      startRound(); break;
    case 'game': // F-05, D-18: host picks the game in the lobby
      if (isTour() || !isHost || G.screen !== 'lobby' || !ROOM_GAMES[m.g] || G.game === m.g) return;
      G.game = m.g; G.scores = {}; break;
    /* ---- tour (Sub PRD F-01) ---- */
    case 'tstart': case 'tagain':
      if (!isTour() || !isHost || P.filter((p) => p.online).length < 2) return;
      G.tour = newTour(); G.scores = {}; G.screen = 'tour'; break;
    case 'arrive': // BR-03: counts once per station, from any player
      if (!isTour() || !me || G.screen !== 'tour' || m.st !== G.tour.cur) return;
      G.tour.arrivedBy = me.name; G.tour.pending = null;
      startRound(); break;
    case 'paid': { // BR-06: host or loser confirms the round is ordered
      const R = isTour() && G.screen === 'result' && G.tour.pending;
      if (!R || !(isHost || dev === R.loser)) return;
      const t = G.tour, st = curStation();
      t.tally[R.loser] = (t.tally[R.loser] || 0) + 1;
      t.log.push({ station: st.name, game: st.game, loser: R.loserName });
      t.cur++; t.pending = null; G.scores = {};
      G.screen = t.cur >= t.route.stations.length ? 'end' : 'tour';
      break;
    }
    case 'endtour': if (!isTour() || !isHost) return; G.screen = 'end'; G.scores = {}; break;
    case 'progress':
      if (G.screen !== 'play' || !s || s.done || m.round !== G.round) return;
      s.throws = clamp(m.throws | 0, 0, THROWS); s.hits = clamp(m.hits | 0, 0, THROWS); break;
    case 'done':
      if (G.screen !== 'play' || !s || s.done || m.round !== G.round) return;
      if (isRace()) {
        const r = m.r || {};
        Object.assign(s, { done: true, time: +r.time || 0, penalty: +r.penalty || 0, bonus: +r.bonus || 0, score: +r.score || 0, beers: r.beers | 0, hits: r.hits | 0, gaveUp: !!m.gaveUp });
        checkAllDone(); break;
      }
      s.hits = clamp(m.hits | 0, 0, THROWS); s.throws = m.gaveUp ? clamp(m.throws | 0, 0, THROWS) : THROWS;
      s.done = true; if (m.gaveUp) s.gaveUp = true;
      checkAllDone(); break;
    case 'force': if (!isHost || G.screen !== 'play') return; toResult(); break;
    case 'lobby': if (!isHost) return; G.screen = 'lobby'; G.scores = {}; G.group = null; if (isTour()) G.tour = newTour(); break;
    default: return;
  }
  commit();
}
function act(m) {
  if (L.mode === 'host') { hostAct(DEV, m); return true; }
  return clientSend(Object.assign({ t: 'act' }, m));
}

/* ---------- create, join, leave ---------- */
function genCode() { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 4; i++) s += A[Math.floor(Math.random() * A.length)]; return s; }
function startHost(resume, mode, game) {
  const saved = ls.get('hostG', null);
  if (resume && saved) {
    G = saved;
    G.players.forEach((p) => { p.online = p.dev === DEV; });
    if (G.screen === 'play') { G.screen = isTour() ? 'tour' : 'lobby'; G.scores = {}; }
  } else G = newG(genCode(), myName, mode, game);
  const me = G.players.find((p) => p.dev === DEV); if (me && myName) me.name = uniqueName(myName, me);
  L.mode = 'host'; L.code = G.code; L.playRound = G.round;
  netHost(G.code); commit();
}
function startJoin(code) {
  code = (code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  if (code.length !== 4) return false;
  L.mode = 'client'; L.code = code; L.playRound = 0; G = null;
  netJoin(code); render();
  return true;
}
function leave() {
  if (L.mode === 'client') clientSend({ t: 'act', a: 'bye' });
  if (L.mode === 'host') ls.del('hostG');
  endGame();
  netStop();
  Tour.resetGeo(); L.arrivedSent = -1; L.notified = 0;
  L.mode = null; L.code = null; L.status = ''; L.ui = {}; G = null;
  render();
}
function joinUrl() { return location.href.split('#')[0].split('?')[0] + '?r=' + (L.code || ''); }

/* ---------- game orchestration ---------- */
const myScore = () => (G && G.scores[DEV]) || null;
const opponent = () => (G ? G.players.find((p) => p.dev !== DEV) : null);
function showStage(on) { L.inGame = on; app.hidden = on; if (!on) L.stage = null; else if (!L.stage) L.stage = 'bp'; }
function endGame() {
  if (L.inGame) {
    if (L.stage === 'race') { if (RG) RG.stop(); $('#rstage').hidden = true; Race.unlock(); } else Game.stop();
  }
  showStage(false); L.solo = false; armAbort(false);
}
function startDuelGame() {
  L.playRound = G.round; L.doneHits = null; L.solo = false; L.last = { throws: 0, hits: 0 };
  const round = G.round;
  showStage(true);
  Game.start({
    limit: THROWS,
    onUpdate(throws, hits) { L.last = { throws, hits }; act({ a: 'progress', round, throws, hits }); },
    onDone(hits) {
      L.doneHits = { round, hits };
      endGame();
      act({ a: 'done', round, hits });
      render();
    },
  });
  updateOpponentInfo();
}
function updateOpponentInfo() {
  if (!L.inGame || L.solo || L.stage !== 'bp') return;
  if (isTour() || isGroupBP()) {
    Game.setInfo(G.players.filter((p) => p.dev !== DEV && G.scores[p.dev]).map((p) => p.name + ': ' + G.scores[p.dev].hits).join(' · '));
    return;
  }
  const o = opponent(), s = o && G.scores[o.dev];
  Game.setInfo(o && s ? o.name + ': ' + s.hits + ' Treffer (' + s.throws + '/' + THROWS + ')' : '');
}
// Runs after every state change, on host and guest alike.
function onState() {
  if (isTour()) tourOnState();
  const s = myScore();
  if (isRace()) {
    if (G.screen === 'play' && s && !s.done) {
      if (L.playRound !== G.round) startRaceGame();
      else if (L.raceDone && L.raceDone.round === G.round) act(Object.assign({ a: 'done' }, L.raceDone)); // resend after a reconnect
      else if (!L.inGame) { L.playRound = 0; startRaceGame(); } // reloaded mid-race: run again from the start
    } else if (L.inGame && !L.solo) endGame();
    scheduleRender();
    return;
  }
  if (L.inGame && L.stage === 'race' && !L.solo) endGame(); // game switched while a race stage was open
  if (G.screen === 'play' && s && !s.done) {
    if (L.playRound !== G.round) startDuelGame();
    else if (L.doneHits && L.doneHits.round === G.round) act(Object.assign({ a: 'done' }, L.doneHits)); // resend after a reconnect
    else if (!L.inGame) { L.playRound = 0; startDuelGame(); } // reloaded mid-round: play it again
  } else if (L.inGame && !L.solo) {
    endGame();
  }
  updateOpponentInfo();
  scheduleRender();
}
/* ---------- tour on every phone ---------- */
L.arrivedSent = -1; L.notified = 0;
function tourOnState() {
  if (G.screen === 'play' && G.tour.arrivedBy !== undefined && L.notified !== G.round) {
    L.notified = G.round;
    const st = curStation(), g = GAMES[st.game] || { name: st.game, icon: '🎲' };
    const title = 'Ihr seid am ' + st.name + '!';
    toast('📍 ' + title + ' ' + g.icon + ' ' + g.name + ' startet.');
    Tour.notifyArrival(title, g.name + ' startet. Station ' + (G.tour.cur + 1) + ' von ' + G.tour.route.stations.length + '.');
  }
  if (G.screen !== 'play') hideToast(); // the arrival banner belongs to the round, not to the result
  if (G.screen === 'end') Tour.stopGeo();
}
// Every phone measures its own distance (D-04); the first inside the radius tells the host.
Tour.onPosition(() => { updDist(); checkArrival(); });
function checkArrival() {
  if (!G || !isTour() || G.screen !== 'tour') return;
  const st = curStation(), pos = Tour.geoState().pos;
  const key = G.tour.cur + '@' + G.round; // one report per station visit
  if (!st || !pos || L.arrivedSent === key) return;
  if (Tour.haversine(pos, st) <= Tour.ARRIVE_M) {
    L.arrivedSent = key;
    if (!act({ a: 'arrive', st: G.tour.cur })) L.arrivedSent = -1; // retried on the next fix
  }
}
function updDist() {
  const el = $('#dist'); Tour.updateMe();
  if (!el || !G || !isTour()) return;
  const st = curStation(), geo = Tour.geoState();
  el.className = 'dist';
  if (!st) { el.textContent = ''; return; }
  if (geo.ok === false) { el.textContent = 'Standort nicht verfügbar. Startet, wenn ihr da seid.'; return; }
  if (!geo.pos) { el.textContent = '📡 Suche Standort …'; return; }
  const d = Tour.haversine(geo.pos, st);
  if (d <= Tour.ARRIVE_M) { el.textContent = '✅ Ihr seid da! (' + Math.round(d) + ' m)'; el.className = 'dist here'; }
  else el.innerHTML = '📍 Noch <b>' + Tour.fmtDist(d) + '</b>';
}
let toastTimer = null;
function hideToast() { clearTimeout(toastTimer); const el = $('#toast'); if (el) el.hidden = true; }
document.addEventListener('click', (e) => { if (e.target.id === 'toast') hideToast(); });
function toast(text) {
  const el = $('#toast'); if (!el) return;
  el.textContent = text; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}
function afterRender() {
  if (!G || !isTour()) return;
  if (G.screen === 'tour') {
    Tour.mountMap($('#mapslot'), G.tour.route.stations, G.tour.cur);
    Tour.startGeo();
    updDist();
    setTimeout(checkArrival, 0); // a fix from before this screen may already be inside the radius
  }
}

/* ---------- race game (Sub PRD F-05) ---------- */
let RG = null; // the race game from race.js, once loaded
function showRaceStage() {
  L.stage = 'race'; showStage(true);
  $('#rstage').hidden = false; $('#rloading').hidden = false;
  Race.lockLandscape();
}
function withRace(run, fail) {
  Race.load(APP_VERSION).then((g) => {
    if (!RG) { RG = g; RG.onAbort = onRaceAbort; }
    $('#rloading').hidden = true;
    run(RG);
  }).catch(fail);
}
function startRaceGame() {
  const round = G.round, seed = G.seed, me = G.players.find((p) => p.dev === DEV);
  L.playRound = round; L.raceDone = null; L.solo = false;
  if (L.mode !== 'host') POS.clear();
  showRaceStage();
  withRace((g) => {
    if (!L.inGame || L.stage !== 'race' || !G || G.round !== round || G.screen !== 'play') return;
    g.start({
      seed, color: me ? colorOf(me) : COLORS[0], name: myName,
      onProgress(p) {
        if (L.mode === 'host') POS.set(DEV, Object.assign({}, p, { t: performance.now() }));
        else clientSend({ t: 'pos', round, p });
      },
      onDone(r) {
        L.raceDone = { round, r };
        endGame();
        act({ a: 'done', round, r });
        render();
      },
    });
    pushGhosts();
  }, () => {
    // Could not load the game: count as given up so the round does not hang on this phone.
    L.raceDone = { round, r: { time: 0, score: 0 }, gaveUp: true };
    endGame(); L.ui.flash = 'Das Spiel konnte nicht geladen werden. Bist du online?';
    act(Object.assign({ a: 'done' }, L.raceDone)); render();
  });
}
function pushGhosts() {
  if (!RG || !L.inGame || L.stage !== 'race' || L.solo || !G) return;
  const list = [];
  POS.forEach((p, dev) => {
    if (dev === DEV) return;
    const pl = G.players.find((x) => x.dev === dev);
    if (pl) list.push({ dev, name: pl.name, color: colorOf(pl), x: p.x, v: p.v, t: p.t, state: p.state, beers: p.beers });
  });
  RG.setGhosts(list);
}
function startRaceSolo() {
  L.solo = true; L.soloResult = null;
  showRaceStage();
  const seed = Q.has('seed') ? +Q.get('seed') : (Math.random() * 2 ** 31) | 0;
  withRace((g) => {
    if (!L.inGame || L.stage !== 'race') return;
    g.setGhosts([]);
    g.start({ seed, color: COLORS[0], name: myName, onDone(r) { L.soloResult = r; endGame(); render(); } });
  }, () => { endGame(); L.ui.startErr = 'Das Spiel konnte nicht geladen werden. Bist du online?'; render(); });
}
function onRaceAbort() {
  if (L.solo) { endGame(); render(); return; }
  if (!L.abortArmed) { armAbort(true); return; }
  const round = L.playRound;
  L.raceDone = { round, r: { time: 0, score: 0 }, gaveUp: true };
  endGame();
  act(Object.assign({ a: 'done' }, L.raceDone));
  render();
}

function startSolo() {
  L.solo = true;
  showStage(true);
  Game.setInfo('');
  Game.start(null);
}
let abortTimer = null;
function armAbort(on) {
  clearTimeout(abortTimer);
  L.abortArmed = on;
  $('#abort').textContent = on ? 'Aufgeben?' : '✕';
  $('#rabort').textContent = on ? 'Aufgeben?' : '✕';
  if (on) abortTimer = setTimeout(() => armAbort(false), 3000);
}
Game.onAbort = () => {
  if (L.solo) { endGame(); render(); return; }
  if (!L.abortArmed) { armAbort(true); return; }
  // Giving up counts the hits made so far.
  const round = L.playRound, last = L.last || { throws: 0, hits: 0 };
  L.doneHits = { round, hits: last.hits, throws: last.throws, gaveUp: true };
  endGame();
  act(Object.assign({ a: 'done' }, L.doneHits));
  render();
};

/* ---------- rendering ---------- */
function isTyping() { const a = document.activeElement; return a && app.contains(a) && a.tagName === 'INPUT'; }
function scheduleRender() { if (isTyping()) { pendingRender = true; return; } render(); }
document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && !isTyping()) render(); else maybeUpdate(); }, 60));
function render() {
  pendingRender = false;
  let h;
  if (!L.mode) h = needName() ? vName() : L.soloResult ? vSoloResult() : vStart();
  else if (!G) h = topbar() + vConnecting();
  else if (isTour()) h = topbar() + ({ lobby: vTourLobby, tour: vTour, play: vPlay, result: vTourResult, end: vTourEnd }[G.screen] || vTourLobby)();
  else if (isRace()) h = topbar() + ({ lobby: vLobby, play: vRacePlay, result: vRaceResult }[G.screen] || vLobby)();
  else h = topbar() + ({ lobby: vLobby, play: vPlay, result: isGroupBP() ? vGroupResult : vResult }[G.screen] || vLobby)();
  const screen = L.mode ? (G ? G.screen : 'connecting') : needName() ? 'name' : L.soloResult ? 'solo' : 'start';
  const keepScroll = L.ui.lastScreen === screen; L.ui.lastScreen = screen;
  const y = app.scrollTop;
  app.innerHTML = '<div class="wrap">' + h + '</div>';
  app.scrollTop = keepScroll ? y : 0;
  afterRender();
  maybeUpdate(); // back on the start screen after a room or a game
}
function qrSvg(text) {
  try {
    if (typeof qrcode === 'undefined') return '';
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    return q.createSvgTag(5, 2);
  } catch (e) { return ''; }
}
function topbar() {
  return `<div class="topbar"><span><span id="netst">${stIcon()}</span> Raum <b>${esc(L.code)}</b>${L.mode === 'host' ? ' · Host' : ''}</span>
  <button class="mini" data-act="leave">${L.ui.leaveArm ? 'Wirklich verlassen?' : 'Verlassen'}</button></div>${updateNote()}${L.ui.flash ? `<div class="msg err">${esc(L.ui.flash)}</div>` : ''}`;
}
const linkCode = () => (Q.get('r') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
function needName() { return !myName || !!L.ui.editName; }
// First start (no saved name) or "Ändern": one field, one save button. A join link waits behind it.
function vName() {
  const first = !myName, r = first ? linkCode() : '';
  const val = L.ui.nameDraft != null ? L.ui.nameDraft : myName;
  return `
  <h1 style="margin-top:14px">Beerpong<br>Duell 🍻</h1>
  <p class="sub">${first ? (r ? `Du wurdest zu Raum <b>${esc(r)}</b> herausgefordert. Wie heißt du?` : 'Wie heißt du? Das sehen die anderen im Raum.') : 'Neuer Name für dieses Handy.'}</p>
  <section class="card"><label class="f" for="myname" style="margin-top:0">Dein Name</label>
    <input id="myname" maxlength="${NAME_MAX}" value="${esc(val)}" placeholder="z. B. Tim" autocomplete="off" autocapitalize="words" enterkeyhint="done">
    <div class="msg err" id="namemsg">${esc(L.ui.nameErr || '')}</div>
    <button class="big" data-act="savename">${r ? 'Speichern und beitreten' : 'Speichern'}</button>
    ${first ? '<p class="note" style="margin-bottom:0">Wird nur auf diesem Handy gespeichert. Ändern kannst du ihn später im Menü.</p>' : '<button class="ghost" data-act="cancelname">Abbrechen</button>'}</section>`;
}
function saveName() {
  const el = $('#myname'), n = tidyName(el ? el.value : '');
  if (!n) { L.ui.nameErr = 'Bitte gib einen Namen ein.'; L.ui.nameDraft = el ? el.value : ''; render(); $('#myname') && $('#myname').focus(); return; }
  const first = !myName;
  myName = n; ls.set('name', n);
  L.ui.editName = false; L.ui.nameErr = ''; L.ui.nameDraft = null;
  if (el) el.blur();
  const r = first ? linkCode() : '';
  if (r) { doJoin(r); return; } // came by link or camera scan: straight into the room
  render();
}
function vStart() {
  const saved = ls.get('hostG', null), r = linkCode();
  return `
  <h1 style="margin-top:14px">Beerpong<br>Duell 🍻</h1>
  <p class="sub">Fordere jemanden heraus. Jeder wirft auf seinem Handy: 6 Becher, 6 Würfe. Wer weniger trifft, gibt einen aus.</p>
  <div class="whoami"><span>Du spielst als <b id="mename">${esc(myName)}</b></span><button class="mini" data-act="editname">Ändern</button></div>
  ${r ? `<button class="big" data-act="joinurl" data-code="${esc(r)}">Herausforderung ${esc(r)} annehmen</button>` : ''}
  <section class="card"><h2>Herausfordern</h2>
    <p class="note" style="margin-top:0">Du bekommst einen Code und einen QR-Code. Dein Gegner tritt damit bei.</p>
    <button class="big" data-act="host">Herausforderung erstellen</button>
    ${saved ? `<button class="ghost" data-act="resume">Raum ${esc(saved.code)} fortsetzen</button>` : ''}</section>
  <section class="card"><h2>Herausforderung annehmen</h2>
    <div class="row"><input id="jcode" class="code" maxlength="4" placeholder="CODE" value="${esc(r)}" autocomplete="off" autocapitalize="characters"><button data-act="join" style="background:var(--amber);color:#1a1006;font-weight:800;white-space:nowrap">Beitreten</button></div>
    ${scanHtml()}</section>
  <section class="card"><h2>Büdchenlauf 🏃</h2>
    <p class="note" style="margin-top:0">Ein Rennen über den Bürgersteig, das Handy quer. Bis zu ${MAX_PLAYERS.duel} Leute laufen dieselbe Strecke, jeder auf seinem Handy.</p>
    <button class="big" data-act="racehost">Lauf starten</button>
    <button class="ghost" data-act="racesolo">Alleine laufen</button></section>
  <section class="card"><h2>Büdchentour 🗺️</h2>
    <p class="note" style="margin-top:0">${esc(ROUTE.name)}: ${ROUTE.stations.length} Kioske. An jedem wird gespielt, wer verliert, gibt die Runde aus. Mit 2 bis ${MAX_PLAYERS.tour} Leuten.</p>
    <button class="big" data-act="tourhost">Büdchentour starten</button></section>
  <button class="ghost" data-act="solo">Alleine üben</button>
  <div class="msg err" id="startmsg">${esc(L.ui.startErr || '')}</div>
  <p class="ver" id="ver">Version ${esc(APP_VERSION)}</p>`;
}
// In-app scanner (D-15): offered where the camera can work, explained where it cannot.
function scanHtml() {
  if (Scan.scanSupported()) return '<button class="ghost" data-act="scan">📷 QR-Code scannen</button>'
    + (L.ui.scanErr ? `<div class="msg err" id="scanmsg">${esc(L.ui.scanErr)}</div>` : '');
  if (Scan.scanNeedsHttps()) return '<p class="note" style="margin-bottom:0">Der QR-Scanner in der App geht nur über https. Scanne mit der Kamera-App oder tippe den Code ein.</p>';
  return '<p class="note" style="margin-bottom:0">Oder den QR-Code auf dem anderen Handy mit der Kamera scannen.</p>';
}
function vConnecting() {
  const t = {
    noroom: `Raum ${esc(L.code)} nicht gefunden. Ist die Seite auf dem anderen Handy noch geöffnet? Wir versuchen es weiter …`,
    nolib: 'Der Verbindungsdienst konnte nicht geladen werden. Bist du online?',
    full: (L.fullMax || 2) === 2 ? `Raum ${esc(L.code)} ist schon voll. Ein Duell hat genau zwei Spieler.` : `Raum ${esc(L.code)} ist schon voll (höchstens ${L.fullMax} Spieler).`,
  }[L.status] || 'Verbinde mit Raum ' + esc(L.code) + ' …';
  return `<div class="icon-xl">📡</div><h1 style="text-align:center">Verbinde …</h1><div class="wait">${t}</div>`;
}
function playerRows() {
  return G.players.map((p, i) => `<div class="pl">${isRace() ? `<span class="dot" style="background:${colorOf(p)};opacity:${p.online ? 1 : 0.35}"></span>` : `<span class="dot ${p.online ? 'on' : ''}"></span>`}<div class="nm"><b>${esc(p.name)}</b>${p.dev === DEV ? ' <small>(dieses Handy)</small>' : ''}${i === 0 ? ' <small>👑 Host</small>' : ''}</div></div>`).join('');
}
const RACE_RULES = `<ol class="rules">
  <li>Du läufst von selbst. <b>Links halten</b> = ducken, <b>rechts tippen</b> = springen.</li>
  <li>Weich Flaschen, Kotze, Scootern, Rasern und Schnorrern aus. Jeder Sturz kostet <b>+2 s</b>.</li>
  <li>An jedem der <b>5 Büdchen</b> mindestens ein Bier. Jedes weitere: <b>−3 s</b>, aber du siehst doppelt und reagierst später.</li>
  <li>Es wird mit jedem Meter schneller. Beste Wertung gewinnt.</li></ol>`;
// Host picks the game in the lobby (F-05, D-18); guests see which one is chosen.
function gameChoice(host) {
  const cur = roomGame();
  if (!host) return `<div class="note" style="margin:8px 0 0">Spiel: <b>${ROOM_GAMES[cur].icon} ${esc(ROOM_GAMES[cur].name)}</b></div>`;
  return `<section class="card"><h2>Spiel</h2><div class="gsel">${Object.keys(ROOM_GAMES).map((k) => `<button data-act="game" data-g="${k}" class="${k === cur ? 'on' : ''}" aria-pressed="${k === cur}">${ROOM_GAMES[k].icon} ${esc(ROOM_GAMES[k].name)}</button>`).join('')}</div></section>`;
}
function vLobby() {
  const host = L.mode === 'host', P = G.players, o = opponent(), race = isRace();
  const qr = host ? qrSvg(joinUrl()) : '';
  const online = P.filter((p) => p.online).length, group = !race && P.length > 2;
  const ready = race ? online >= 1 : group ? online >= 2 : P.length === 2 && o && o.online;
  const what = race ? 'den Lauf' : group ? 'die Runde' : 'das Duell';
  const btn = race ? 'Lauf starten 🍺' : group ? 'Beerpong starten 🍺' : 'Duell starten 🍺';
  const note = race ? (P.length < 2 ? 'Du kannst auch allein starten. Wer später kommt, läuft die nächste Runde mit.' : 'Alle laufen dieselbe Strecke. Handy quer halten.')
    : group ? (ready ? 'Alle werfen 6 Mal. Wer am wenigsten trifft, gibt einen aus.' : 'Mindestens 2 Mitspieler, die gerade verbunden sind.')
    : ready ? '' : P.length < 2 ? 'Warte auf deinen Gegner …' : esc(o.name) + ' ist gerade nicht verbunden.';
  return `
  <h1>Lobby</h1>
  ${host ? `<section class="card qr"><h2 style="margin:0">${race || group ? 'Leute einladen' : 'Gegner einladen'}</h2>${qr ? `<div class="box">${qr}</div>` : ''}<div class="bigcode">${esc(G.code)}</div>
    <div class="note" style="text-align:center">QR-Code scannen oder Code eingeben</div>
    <div class="row" style="width:100%"><button class="ghost" style="margin:0" data-act="copy">${L.ui.copied ? '✅ Kopiert' : '🔗 Link kopieren'}</button>${navigator.share ? '<button class="ghost" style="margin:0" data-act="share">📤 Teilen</button>' : ''}</div></section>` : ''}
  ${gameChoice(host)}
  <section class="card"><h2>Spieler (${P.length}/${MAX_PLAYERS.duel})</h2>${playerRows()}</section>
  ${race ? `<section class="card">${RACE_RULES}</section>` : ''}
  ${host ? `<button class="big" data-act="start" ${ready ? '' : 'disabled'}>${btn}</button>
    ${note ? `<p class="note">${note}</p>` : ''}`
    : `<div class="wait">⏳ Warte, bis ${esc(P[0].name)} ${what} startet …${race ? ' Handy schon mal quer halten.' : ''}</div>`}`;
}
function scoreRows(loserDev) {
  return G.players.filter((p) => !(isTour() || isGroupBP()) || G.scores[p.dev]).map((p) => {
    const s = G.scores[p.dev] || { throws: 0, hits: 0 };
    const txt = s.done ? `${s.hits} Treffer${s.gaveUp ? ' (aufgegeben)' : s.left ? ' (weg)' : ''}` : `<span class="note">⏳ ${s.hits} Treffer · Wurf ${s.throws}/${THROWS}</span>`;
    return `<div class="rank ${p.dev === loserDev ? 'lose' : ''}"><span>${esc(p.name)}${p.dev === DEV ? ' <small class="note">(du)</small>' : ''}</span><b>${txt}</b></div>`;
  }).join('');
}
function vPlay() {
  const host = L.mode === 'host', s = myScore(), o = opponent();
  return `
  ${isTour() ? `<div class="progress">${esc(curStation().name)} · Station ${G.tour.cur + 1}/${G.tour.route.stations.length}</div>` : ''}
  <div class="icon-xl">🏓</div><h1 style="text-align:center">${s ? 'Fertig!' : 'Gleich weiter'}</h1>
  <p class="sub" style="text-align:center">Du hast ${s ? s.hits : 0} von ${THROWS} getroffen.</p>
  ${isTour() && !s ? `<div class="wait">⏳ Hier läuft gerade eine Runde. Du spielst ab der nächsten Station mit.</div>` : isGroupBP() && !s ? '<div class="wait">⏳ Hier läuft gerade eine Runde. Du spielst die nächste mit.</div>' : `<div class="wait">⏳ Warte auf ${isTour() || isGroupBP() ? 'die anderen' : esc(o ? o.name : 'deinen Gegner')} …</div>`}
  <section class="card"><h2>Stand</h2>${scoreRows(null)}</section>
  ${host ? `<button class="ghost" data-act="force">Jetzt auswerten</button>${isTour() ? '' : '<button class="ghost" data-act="lobby">Duell abbrechen</button>'}` : ''}`;
}
function vResult() {
  const host = L.mode === 'host', P = G.players;
  const sc = P.map((p) => ({ p, hits: (G.scores[p.dev] || { hits: 0 }).hits })).sort((a, b) => b.hits - a.hits);
  const tie = sc.length < 2 || sc[0].hits === sc[1].hits;
  const loser = tie ? null : sc[sc.length - 1].p;
  const iLost = loser && loser.dev === DEV;
  return `
  <div class="loser"><div style="font-size:54px">${tie ? '🤝' : '🍺'}</div>
    <div class="disp">${tie ? 'Unentschieden!' : iLost ? 'Du gibst<br>einen aus!' : esc(loser.name) + '<br>gibt einen aus!'}</div>
    ${tie ? '<p class="note" style="margin:10px 0 0">Gleich viele Treffer. Das schreit nach einer Revanche.</p>' : ''}</div>
  <section class="card"><h2>Ergebnis</h2>${scoreRows(loser ? loser.dev : null)}</section>
  ${host ? `<button class="big" data-act="again" ${P.length >= 2 ? '' : 'disabled'}>Revanche 🍺</button><button class="ghost" data-act="lobby">Zur Lobby</button>`
    : `<div class="wait">⏳ ${esc(P[0].name)} kann eine Revanche starten …</div>`}`;
}

/* ---------- beer pong for three or more in a room (F-05, D-20) ---------- */
function vGroupResult() {
  const R = G.group, host = L.mode === 'host';
  const back = host ? '<button class="big" data-act="again">Nochmal 🍺</button><button class="ghost" data-act="lobby">Zur Lobby</button>'
    : `<div class="wait">⏳ ${esc(G.players[0].name)} kann eine neue Runde starten …</div>`;
  if (!R) return `<div class="wait">Keine Ergebnisse.</div>${back}`;
  const mine = R.loser === DEV;
  return `
  <div class="loser"><div style="font-size:54px">🍺</div><div class="disp">${mine ? 'Du gibst<br>einen aus!' : esc(R.loserName) + '<br>gibt einen aus!'}</div>
    ${R.tie ? '<p class="note" style="margin:10px 0 0">Gleichstand ganz unten. Der Kronkorken hat entschieden.</p>' : ''}</div>
  <section class="card"><h2>Ergebnis</h2>${R.scores.map((x, i) => `<div class="rank ${x.dev === R.loser ? 'lose' : ''}"><span>${i + 1}. ${esc(x.name)}${x.dev === DEV ? ' <small class="note">(du)</small>' : ''}</span><b>${x.hits} Treffer${x.gaveUp ? ' (aufgegeben)' : x.left ? ' (weg)' : ''}</b></div>`).join('')}</section>
  ${back}`;
}

/* ---------- race views (F-05), texts from the prototype ---------- */
function fmtT(t) {
  const m = Math.floor(t / 60), x = t - m * 60;
  return m + ':' + (x < 10 ? '0' : '') + x.toFixed(1).replace('.', ',');
}
function raceRanked() {
  const rows = G.players.filter((p) => G.scores[p.dev]).map((p) => ({ p, s: G.scores[p.dev], pos: POS.get(p.dev) }));
  const ok = (r) => r.s.done && !r.s.gaveUp && !r.s.left;
  return { fin: rows.filter(ok).sort((a, b) => a.s.score - b.s.score), rest: rows.filter((r) => !ok(r)) };
}
function raceRows() {
  const { fin, rest } = raceRanked();
  const row = (r, i) => {
    const s = r.s; let right, sub;
    if (s.done && !s.gaveUp && !s.left) { right = fmtT(Math.max(0, s.score)); sub = `${fmtT(s.time)} · ${s.hits} Stürze +${s.penalty} s · ${s.beers} Bier −${s.bonus} s`; }
    else if (s.gaveUp || s.left) { right = '–'; sub = s.left ? 'weg' : 'aufgegeben'; }
    else { right = '⏳'; sub = r.pos ? (r.pos.state === 'kiosk' ? `trinkt an Büdchen ${r.pos.kiosk + 1}` : `unterwegs zu Büdchen ${r.pos.kiosk + 1}`) : 'unterwegs'; }
    return `<div class="rank rrank ${r.p.dev === DEV ? 'mine' : ''}"><span class="pos">${i == null ? '' : i + 1 + '.'}</span><span class="dot" style="background:${colorOf(r.p)}"></span>
      <span class="nm">${esc(r.p.name)}${r.p.dev === DEV ? ' (du)' : ''}<small>${sub}</small></span><b>${right}</b></div>`;
  };
  return fin.map((r, i) => row(r, i)).join('') + rest.map((r) => row(r, null)).join('');
}
function vRacePlay() {
  const host = L.mode === 'host', s = myScore();
  return `
  ${s ? `<div class="icon-xl">${s.gaveUp ? '🏳️' : '🏁'}</div><h1 style="text-align:center">${s.gaveUp ? 'Aufgegeben' : 'Im Ziel!'}</h1><div class="wait">⏳ Warte auf die anderen …</div>`
    : '<div class="icon-xl">🏃</div><div class="wait">⏳ Hier läuft gerade ein Lauf. Du läufst die nächste Runde mit.</div>'}
  <section class="card"><h2>Zwischenstand</h2>${raceRows()}</section>
  ${host ? '<button class="ghost" data-act="force">Jetzt auswerten</button><button class="ghost" data-act="lobby">Lauf abbrechen</button>' : ''}`;
}
function vRaceResult() {
  const host = L.mode === 'host', { fin } = raceRanked();
  const win = fin[0], lastP = fin.length > 1 ? fin[fin.length - 1] : null, iWon = win && win.p.dev === DEV;
  return `
  <div class="loser"><div style="font-size:54px">${win ? '🏆' : '🤷'}</div>
    <div class="disp">${win ? (iWon ? 'Du hast<br>gewonnen!' : esc(win.p.name) + '<br>gewinnt!') : 'Keiner im Ziel'}</div>
    ${lastP ? `<p class="note" style="margin:10px 0 0">${lastP.p.dev === DEV ? 'Du bist Letzter und gibst die nächste Runde aus.' : esc(lastP.p.name) + ' ist Letzter und gibt die nächste Runde aus.'}</p>` : ''}</div>
  <section class="card"><h2>Rangfolge</h2>${raceRows()}</section>
  ${host ? '<button class="big" data-act="again">Nochmal 🍺</button><button class="ghost" data-act="lobby">Zur Lobby</button>'
    : `<div class="wait">⏳ ${esc(G.players[0].name)} kann einen neuen Lauf starten …</div>`}`;
}
function vSoloResult() {
  const r = L.soloResult;
  return `
  <div class="loser"><div style="font-size:54px">🍺</div><div class="disp">Lauf geschafft!</div>
    <p class="note" style="margin:10px 0 0">Wertung ${fmtT(Math.max(0, r.score))}</p></div>
  <section class="card"><h2>Dein Lauf</h2>
    <div class="rank"><span class="nm">Laufzeit</span><b>${fmtT(r.time)}</b></div>
    <div class="rank"><span class="nm">Stürze (${r.hits})</span><b>+${r.penalty} s</b></div>
    <div class="rank"><span class="nm">Bier (${r.beers})</span><b>−${r.bonus} s</b></div>
    <div class="rank"><span class="nm"><b>Wertung</b></span><b>${fmtT(Math.max(0, r.score))}</b></div></section>
  <button class="big" data-act="racesolo">Nochmal laufen</button>
  <button class="ghost" data-act="home">Zum Start</button>`;
}

/* ---------- tour views (Sub PRD F-01) ---------- */
const gameOf = (st) => GAMES[st.game] || { name: st.game, icon: '🎲' };
function inviteCard() {
  const qr = qrSvg(joinUrl());
  return `<section class="card qr"><h2 style="margin:0">Freunde einladen</h2>${qr ? `<div class="box">${qr}</div>` : ''}<div class="bigcode">${esc(G.code)}</div>
    <div class="note" style="text-align:center">QR-Code scannen oder Code eingeben</div>
    <div class="row" style="width:100%"><button class="ghost" style="margin:0" data-act="copy">${L.ui.copied ? '✅ Kopiert' : '🔗 Link kopieren'}</button>${navigator.share ? '<button class="ghost" style="margin:0" data-act="share">📤 Teilen</button>' : ''}</div></section>`;
}
function routeRows() {
  const t = G.tour, S = t.route.stations;
  return S.map((s, i) => `<div class="st ${i < t.cur ? 'done' : i === t.cur && G.screen !== 'lobby' ? 'next' : ''}"><div class="n">${i < t.cur ? '✓' : i + 1}</div><div class="i"><b>${esc(s.name)}</b><small>${gameOf(s).icon} ${esc(gameOf(s).name)}</small></div></div>`).join('');
}
function notifyCard() {
  const n = Tour.notifyState();
  if (n === 'default') return '<button class="ghost" data-act="notify">🔔 Bei Ankunft benachrichtigen</button>';
  if (n === 'denied') return '<p class="note">🔕 Benachrichtigungen sind aus. Die Ankunft siehst du hier in der App.</p>';
  if (n === 'unsupported') return '<p class="note">🔕 Dieses Gerät zeigt keine Benachrichtigungen. Auf dem iPhone geht es nur aus der App auf dem Home-Bildschirm.</p>';
  return '';
}
function tallyRows() {
  return G.players.map((p) => {
    const n = G.tour.tally[p.dev] || 0;
    return `<div class="tally"><span><span class="dot ${p.online ? 'on' : ''}"></span> ${esc(p.name)}${p.dev === DEV ? ' <small class="note">(du)</small>' : ''}</span><span class="beers">${n ? '🍺'.repeat(Math.min(n, 10)) + (n > 10 ? ' ×' + n : '') : '<span class="note">noch nix</span>'}</span></div>`;
  }).join('');
}
function vTourLobby() {
  const host = L.mode === 'host', P = G.players, online = P.filter((p) => p.online).length;
  return `
  <h1>Büdchentour</h1>
  ${host ? inviteCard() : ''}
  <section class="card"><h2>Route: ${esc(G.tour.route.name)}</h2>${routeRows()}</section>
  <section class="card"><h2>Spieler (${P.length}/${MAX_PLAYERS.tour})</h2>${playerRows()}</section>
  ${notifyCard()}
  ${host ? `<button class="big" data-act="tstart" ${online >= 2 ? '' : 'disabled'}>Tour starten 🍺</button>
    ${online >= 2 ? '' : '<p class="note">Mindestens 2 Mitspieler, die gerade verbunden sind.</p>'}`
    : `<div class="wait">⏳ Warte, bis ${esc(P[0].name)} die Tour startet …</div>`}`;
}
function vTour() {
  const st = curStation(), host = L.mode === 'host', g = gameOf(st), n = G.tour.route.stations.length;
  return `
  <div class="progress">Station ${G.tour.cur + 1} von ${n}</div>
  <h1>${esc(st.name)}</h1><div class="badge">${g.icon} ${esc(g.name)}</div>
  <div class="dist" id="dist">…</div>
  <div id="mapslot" class="card mapcard"></div>
  ${DEBUG ? '<button class="ghost debug" data-act="fake">🐞 Ankunft vortäuschen</button>' : ''}
  ${notifyCard()}
  ${host ? '<button class="big" data-act="arrive">Wir sind da, Spiel starten</button>' : '<div class="wait">Sobald ein Handy am Kiosk ist, startet das Spiel bei allen.</div>'}
  <section class="card"><h2>Strichliste</h2>${tallyRows()}</section>
  <section class="card"><h2>Route</h2>${routeRows()}</section>
  ${host ? '<button class="ghost" data-act="endtour">Tour beenden</button>' : ''}`;
}
function vTourResult() {
  const R = G.tour.pending, st = curStation(), g = gameOf(st), host = L.mode === 'host';
  if (!R) return `<div class="wait">Keine Ergebnisse.</div>${host ? '<button class="big" data-act="endtour">Tour beenden</button>' : ''}`;
  const mine = R.loser === DEV;
  return `
  <div class="progress">${esc(st.name)} · ${g.icon} ${esc(g.name)}</div>
  <div class="loser"><div style="font-size:54px">🍺</div><div class="disp">${mine ? 'Du gibst<br>einen aus!' : esc(R.loserName) + '<br>gibt einen aus!'}</div>
    ${R.tie ? '<p class="note" style="margin:10px 0 0">Gleichstand ganz unten. Der Kronkorken hat entschieden.</p>' : ''}</div>
  <section class="card"><h2>Ergebnis</h2>${R.scores.map((s, i) => `<div class="rank ${s.dev === R.loser ? 'lose' : ''}"><span>${i + 1}. ${esc(s.name)}${s.dev === DEV ? ' <small class="note">(du)</small>' : ''}</span><b>${s.hits} Treffer${s.gaveUp ? ' (aufgegeben)' : s.left ? ' (weg)' : ''}</b></div>`).join('')}</section>
  ${host || mine ? '<button class="big" data-act="paid">Runde ist bestellt ✔</button>' : '<div class="wait">🍻 Prost! Weiter geht es, sobald die Runde bestellt ist.</div>'}`;
}
function vTourEnd() {
  const t = G.tour, host = L.mode === 'host';
  const ps = G.players.slice().sort((a, b) => (t.tally[b.dev] || 0) - (t.tally[a.dev] || 0));
  const top = ps[0], topN = top ? t.tally[top.dev] || 0 : 0;
  return `
  <div class="icon-xl">🏆</div><h1 style="text-align:center">Tour vorbei!</h1>
  ${topN ? `<div class="loser"><div class="note">Spender des Abends</div><div class="disp">${esc(top.name)}</div><div class="note">${topN} Runde${topN > 1 ? 'n' : ''} ausgegeben. Prost!</div></div>` : ''}
  <section class="card"><h2>Strichliste</h2>${tallyRows()}</section>
  <section class="card"><h2>Verlauf</h2>${t.log.length ? t.log.map((l) => `<div class="rank"><span>${esc(l.station)}<br><small class="note">${gameOf(l).icon} ${esc(gameOf(l).name)}</small></span><b>🍺 ${esc(l.loser)}</b></div>`).join('') : '<div class="wait">Keine Station gespielt.</div>'}</section>
  ${host ? '<button class="big" data-act="tagain">Gleiche Route nochmal</button><button class="ghost" data-act="lobby">Zurück in die Lobby</button>' : ''}`;
}

/* ---------- events ---------- */
function doJoin(code) {
  if (!startJoin(code)) { L.ui.startErr = 'Der Code hat 4 Zeichen.'; render(); }
}
app.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'myname') { e.preventDefault(); saveName(); return; }
  if (e.key === 'Enter' && e.target.id === 'jcode') { e.target.blur(); doJoin(e.target.value); }
});
app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const a = b.dataset.act;
  L.ui.startErr = ''; L.ui.scanErr = '';
  switch (a) {
    case 'savename': saveName(); return;
    case 'editname': L.ui.editName = true; L.ui.nameErr = ''; L.ui.nameDraft = null; render(); return;
    case 'cancelname': L.ui.editName = false; L.ui.nameErr = ''; L.ui.nameDraft = null; render(); return;
    case 'host': startHost(false); return;
    case 'tourhost': startHost(false, 'tour'); return;
    case 'racehost': startHost(false, 'duel', 'race'); return;
    case 'racesolo': L.soloResult = null; startRaceSolo(); return;
    case 'home': L.soloResult = null; render(); return;
    case 'game':
      if (!act({ a: 'game', g: b.dataset.g })) { L.ui.flash = 'Keine Verbindung. Kurz warten …'; render(); }
      return;
    case 'notify': Tour.askNotify().then(() => render()); return;
    case 'fake': { const st = curStation(); if (st) Tour.fakeAt(st); return; }
    case 'arrive':
      if (!act({ a: 'arrive', st: G.tour.cur })) { L.ui.flash = 'Keine Verbindung. Kurz warten …'; render(); }
      return;
    case 'tstart': case 'tagain':
      Tour.askNotify().finally(() => { if (!act({ a })) { L.ui.flash = 'Keine Verbindung. Kurz warten …'; render(); } });
      return;
    case 'resume': startHost(true); return;
    case 'join': doJoin($('#jcode').value); return;
    case 'joinurl': doJoin(b.dataset.code); return;
    case 'scan':
      Scan.openScanner({ onCode: (code) => doJoin(code), onFail: (msg) => { L.ui.scanErr = msg; render(); } });
      return;
    case 'solo': startSolo(); return;
    case 'leave':
      if (L.ui.leaveArm) { leave(); return; }
      L.ui.leaveArm = true; render();
      setTimeout(() => { if (L.ui.leaveArm) { L.ui.leaveArm = false; scheduleRender(); } }, 3000);
      return;
    case 'copy':
      try {
        navigator.clipboard.writeText(joinUrl()).then(() => {
          L.ui.copied = true; render();
          setTimeout(() => { L.ui.copied = false; scheduleRender(); }, 2000);
        }).catch(() => {});
      } catch (err) { /* clipboard not available on this origin */ }
      return;
    case 'share':
      try { navigator.share({ title: 'Beerpong Duell', text: 'Ich fordere dich zum Beerpong heraus. Raum ' + L.code + ' 🍻', url: joinUrl() }).catch(() => {}); } catch (err) { /* share sheet not available */ }
      return;
    case 'start': case 'again': case 'force': case 'lobby': case 'paid': case 'endtour':
      if (!act({ a })) { L.ui.flash = 'Keine Verbindung. Kurz warten …'; render(); }
      return;
    default:
  }
});

/* ---------- pwa ---------- */
// Service workers need HTTPS (or localhost). On a plain http LAN address this is skipped.
const HAS_SW = 'serviceWorker' in navigator && window.isSecureContext && location.protocol !== 'file:';
if (HAS_SW) navigator.serviceWorker.register('sw.js').catch(() => {});

/* ---------- self update (D-16) ---------- */
// At start and whenever the app comes back to the front it asks the server for the published
// version. A newer one is loaded right away on the start screen, and never during a room,
// a game, a tour, the scanner, the name screen or while a field is being typed in: there a note waits until the
// player is back on the start screen. One attempt per published version (another after
// RETRY_MS), so a reload that brings no newer version cannot loop.
const RETRY_MS = 15 * 60 * 1000;
const UPD = { remote: null, busy: false };
function inMenu() {
  const j = $('#jcode'); // a typed room code would be lost
  return !L.mode && !L.inGame && !L.soloResult && !needName() && !document.getElementById('scanner') && !isTyping() && !(j && j.value && j.value !== j.defaultValue);
}
function checkVersion() {
  if (location.protocol === 'file:' || UPD.busy) return;
  fetch('version.json?t=' + Date.now(), { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const v = j && typeof j.version === 'string' ? j.version : null;
      if (!v) return;
      const was = UPD.remote;
      UPD.remote = v === APP_VERSION ? null : v;
      if (UPD.remote) {
        const t = ls.get('updTry', null);
        if (t && t.v === v && Date.now() - t.at < RETRY_MS) UPD.remote = null; // tried already, no luck
      }
      if (!maybeUpdate() && was !== UPD.remote && L.mode) scheduleRender(); // show or hide the note
    })
    .catch(() => { /* offline or no version file: keep running what is loaded */ });
}
function maybeUpdate() {
  if (!UPD.remote || UPD.busy || !inMenu()) return false;
  UPD.busy = true;
  // Let the new service worker install and take over first (it preloads the app files, about
  // 2.5 s on a fast line), so it serves the reload and the old cache is gone. At most 8 s: the
  // worker asks the server for every file anyway, so the reload is fresh without it, too.
  const swReady = !HAS_SW || !navigator.serviceWorker.controller ? Promise.resolve()
    : new Promise((done) => {
      navigator.serviceWorker.addEventListener('controllerchange', done, { once: true });
      setTimeout(done, 8000);
      navigator.serviceWorker.getRegistration().then((reg) => reg && reg.update()).catch(done);
    });
  swReady.then(() => {
    if (!inMenu()) { UPD.busy = false; return; }
    ls.set('updTry', { v: UPD.remote, at: Date.now() });
    location.reload();
  });
  return true;
}
function updateNote() {
  return UPD.remote ? '<div class="note upd">✨ Neue Version bereit. Sie wird geladen, wenn du zurück im Menü bist.</div>' : '';
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });
window.addEventListener('pageshow', (e) => { if (e.persisted) checkVersion(); }); // back from the page cache
checkVersion();

// Test access for the race checks, same shape as in the prototype (window.__bt): game, local state, room state, positions.
window.__bt = { get Game() { return RG; }, L, get G() { return G; }, POS };
// ?race=1 starts the run alone straight away (F-05, D-24); race.js reads its own test parameters.
if (Q.has('race')) startRaceSolo();
else if (!Q.has('demo') && !Q.has('solo')) render();
else showStage(true), (L.solo = true);
