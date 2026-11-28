// Menu, rooms and duel flow. One phone hosts a room, the other joins by code or QR link.
// The host holds the shared state G and sends it to the guest after every change.
// Networking: PeerJS (WebRTC data channel, public PeerJS broker for the handshake).
// Test mode ?net=bc uses a BroadcastChannel so two tabs of one browser can play each other.
import { Game } from './throw.js';

const THROWS = 6;
const PEER_PREFIX = 'wurfbp-';

const $ = (s) => document.querySelector(s);
const app = $('#app');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const Q = new URLSearchParams(location.search);
const NS = 'wurfbp' + (Q.get('dev') ? '-' + Q.get('dev') : '') + ':';
const ls = {
  get(k, d) { try { const v = localStorage.getItem(NS + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem(NS + k); } catch (e) { /* storage unavailable */ } },
};
const DEV = Q.get('dev') || ls.get('dev', null) || (() => { const d = 'd' + Math.random().toString(36).slice(2, 9); ls.set('dev', d); return d; })();
let myName = ls.get('name', '');
let G = null;                                    // shared room state, owned by the host
const L = { mode: null, code: null, status: '', ui: {}, playRound: 0, doneHits: null, inGame: false, solo: false };
let pendingRender = false;

/* ---------- network ---------- */
const USE_BC = Q.get('net') === 'bc';
const NET = { peer: null, conns: new Map(), conn: null, bc: null, timer: null, reconnect: null };
function setStatus(s) {
  if (L.status === s) return;
  L.status = s;
  const el = $('#netst'); if (el) el.textContent = stIcon();
  if (L.mode === 'client' && !G) scheduleRender();
}
function stIcon() { return { online: '🟢', noroom: '🔴', nolib: '🔴', full: '🔴', offline: '🔴' }[L.status] || '🟠'; }
function netStop() {
  clearTimeout(NET.timer);
  try { NET.peer && NET.peer.destroy(); } catch (e) { /* already gone */ }
  try { NET.bc && NET.bc.close(); } catch (e) { /* already gone */ }
  NET.peer = null; NET.conn = null; NET.bc = null; NET.reconnect = null; NET.conns.clear();
}
function netHost(code) {
  netStop();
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
    if (!known && G.players.length >= 2) { hostSendTo(dev, conn, { t: 'full' }); return; }
    hostAct(dev, { a: 'hello', name: msg.name });
    return;
  }
  if (msg.t === 'act') hostAct(dev, msg);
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
  if (msg.t === 'full') { clearTimeout(NET.timer); setStatus('full'); scheduleRender(); return; }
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
function newG(code, name) {
  return { code, rev: 0, round: 0, screen: 'lobby', players: [{ dev: DEV, name: cleanName(name), online: true }], scores: {} };
}
function cleanName(n) { return (n || '').trim().slice(0, 16) || 'Gast'; }
function uniqueName(n, self) {
  const b = cleanName(n); let x = b, i = 2;
  while (G.players.some((p) => p !== self && p.name.toLowerCase() === x.toLowerCase())) x = b + ' ' + i++;
  return x;
}
function commit() { G.rev++; ls.set('hostG', G); hostSendAll({ t: 'state', G }); onState(); }
function startRound() {
  G.round++; G.scores = {};
  G.players.forEach((p) => { G.scores[p.dev] = { throws: 0, hits: 0, done: false }; });
  G.screen = 'play';
}
function checkAllDone() {
  if (G.players.every((p) => G.scores[p.dev] && G.scores[p.dev].done)) G.screen = 'result';
}
function hostAct(dev, m) {
  const isHost = dev === DEV, P = G.players;
  const me = P.find((p) => p.dev === dev);
  const s = G.scores[dev];
  switch (m.a) {
    case 'hello':
      if (me) { me.online = true; if (m.name) me.name = uniqueName(m.name, me); }
      else P.push({ dev, name: uniqueName(m.name), online: true });
      break;
    case 'offline': if (!me) return; me.online = false; break;
    case 'bye':
      if (!me || isHost) return;
      if (G.screen === 'play' && s) { s.done = true; s.left = true; me.online = false; checkAllDone(); }
      else { G.players = P.filter((p) => p !== me); delete G.scores[dev]; G.screen = 'lobby'; }
      break;
    case 'start': case 'again':
      if (!isHost || P.length !== 2 || G.screen === 'play') return;
      startRound(); break;
    case 'progress':
      if (G.screen !== 'play' || !s || s.done || m.round !== G.round) return;
      s.throws = clamp(m.throws | 0, 0, THROWS); s.hits = clamp(m.hits | 0, 0, THROWS); break;
    case 'done':
      if (G.screen !== 'play' || !s || s.done || m.round !== G.round) return;
      s.hits = clamp(m.hits | 0, 0, THROWS); s.throws = m.gaveUp ? clamp(m.throws | 0, 0, THROWS) : THROWS;
      s.done = true; if (m.gaveUp) s.gaveUp = true;
      checkAllDone(); break;
    case 'force': if (!isHost || G.screen !== 'play') return; G.screen = 'result'; break;
    case 'lobby': if (!isHost) return; G.screen = 'lobby'; G.scores = {}; break;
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
function startHost(resume) {
  const saved = ls.get('hostG', null);
  if (resume && saved) {
    G = saved;
    G.players.forEach((p) => { p.online = p.dev === DEV; });
    if (G.screen === 'play') { G.screen = 'lobby'; G.scores = {}; }
  } else G = newG(genCode(), myName);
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
  L.mode = null; L.code = null; L.status = ''; L.ui = {}; G = null;
  render();
}
function joinUrl() { return location.href.split('#')[0].split('?')[0] + '?r=' + (L.code || ''); }

/* ---------- game orchestration ---------- */
const myScore = () => (G && G.scores[DEV]) || null;
const opponent = () => (G ? G.players.find((p) => p.dev !== DEV) : null);
function showStage(on) { L.inGame = on; app.hidden = on; }
function endGame() {
  if (L.inGame) Game.stop();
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
  if (!L.inGame || L.solo) return;
  const o = opponent(), s = o && G.scores[o.dev];
  Game.setInfo(o && s ? o.name + ': ' + s.hits + ' Treffer (' + s.throws + '/' + THROWS + ')' : '');
}
// Runs after every state change, on host and guest alike.
function onState() {
  const s = myScore();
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
document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && !isTyping()) render(); }, 60));
function render() {
  pendingRender = false;
  let h;
  if (!L.mode) h = vStart();
  else if (!G) h = topbar() + vConnecting();
  else h = topbar() + ({ lobby: vLobby, play: vPlay, result: vResult }[G.screen] || vLobby)();
  const screen = L.mode ? (G ? G.screen : 'connecting') : 'start';
  const keepScroll = L.ui.lastScreen === screen; L.ui.lastScreen = screen;
  const y = app.scrollTop;
  app.innerHTML = '<div class="wrap">' + h + '</div>';
  app.scrollTop = keepScroll ? y : 0;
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
  <button class="mini" data-act="leave">${L.ui.leaveArm ? 'Wirklich verlassen?' : 'Verlassen'}</button></div>${L.ui.flash ? `<div class="msg err">${esc(L.ui.flash)}</div>` : ''}`;
}
function vStart() {
  const saved = ls.get('hostG', null), r = (Q.get('r') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  return `
  <h1 style="margin-top:14px">Beerpong<br>Duell 🍻</h1>
  <p class="sub">Fordere jemanden heraus. Jeder wirft auf seinem Handy: 6 Becher, 6 Würfe. Wer weniger trifft, gibt einen aus.</p>
  <section class="card"><label class="f" style="margin-top:0">Dein Name</label><input id="myname" maxlength="16" value="${esc(myName)}" placeholder="z. B. Tim" autocomplete="off"></section>
  ${r ? `<button class="big" data-act="joinurl" data-code="${esc(r)}">Herausforderung ${esc(r)} annehmen</button>` : ''}
  <section class="card"><h2>Herausfordern</h2>
    <p class="note" style="margin-top:0">Du bekommst einen Code und einen QR-Code. Dein Gegner tritt damit bei.</p>
    <button class="big" data-act="host">Herausforderung erstellen</button>
    ${saved ? `<button class="ghost" data-act="resume">Raum ${esc(saved.code)} fortsetzen</button>` : ''}</section>
  <section class="card"><h2>Herausforderung annehmen</h2>
    <div class="row"><input id="jcode" class="code" maxlength="4" placeholder="CODE" value="${esc(r)}" autocomplete="off" autocapitalize="characters"><button data-act="join" style="background:var(--amber);color:#1a1006;font-weight:800;white-space:nowrap">Beitreten</button></div>
    <p class="note" style="margin-bottom:0">Oder den QR-Code auf dem anderen Handy mit der Kamera scannen.</p></section>
  <button class="ghost" data-act="solo">Alleine üben</button>
  <div class="msg err" id="startmsg">${esc(L.ui.startErr || '')}</div>`;
}
function vConnecting() {
  const t = {
    noroom: `Raum ${esc(L.code)} nicht gefunden. Ist die Seite auf dem anderen Handy noch geöffnet? Wir versuchen es weiter …`,
    nolib: 'Der Verbindungsdienst konnte nicht geladen werden. Bist du online?',
    full: `Raum ${esc(L.code)} ist schon voll. Ein Duell hat genau zwei Spieler.`,
  }[L.status] || 'Verbinde mit Raum ' + esc(L.code) + ' …';
  return `<div class="icon-xl">📡</div><h1 style="text-align:center">Verbinde …</h1><div class="wait">${t}</div>`;
}
function playerRows() {
  return G.players.map((p, i) => `<div class="pl"><span class="dot ${p.online ? 'on' : ''}"></span><div class="nm"><b>${esc(p.name)}</b>${p.dev === DEV ? ' <small>(dieses Handy)</small>' : ''}${i === 0 ? ' <small>👑 Host</small>' : ''}</div></div>`).join('');
}
function vLobby() {
  const host = L.mode === 'host', P = G.players, o = opponent();
  const qr = host ? qrSvg(joinUrl()) : '';
  const ready = P.length === 2 && o && o.online;
  return `
  <h1>Lobby</h1>
  ${host ? `<section class="card qr"><h2 style="margin:0">Gegner einladen</h2>${qr ? `<div class="box">${qr}</div>` : ''}<div class="bigcode">${esc(G.code)}</div>
    <div class="note" style="text-align:center">QR-Code scannen oder Code eingeben</div>
    <div class="row" style="width:100%"><button class="ghost" style="margin:0" data-act="copy">${L.ui.copied ? '✅ Kopiert' : '🔗 Link kopieren'}</button>${navigator.share ? '<button class="ghost" style="margin:0" data-act="share">📤 Teilen</button>' : ''}</div></section>` : ''}
  <section class="card"><h2>Spieler (${P.length}/2)</h2>${playerRows()}</section>
  ${host ? `<button class="big" data-act="start" ${ready ? '' : 'disabled'}>Duell starten 🍺</button>
    ${ready ? '' : `<p class="note">${P.length < 2 ? 'Warte auf deinen Gegner …' : esc(o.name) + ' ist gerade nicht verbunden.'}</p>`}`
    : `<div class="wait">⏳ Warte, bis ${esc(P[0].name)} das Duell startet …</div>`}`;
}
function scoreRows(loserDev) {
  return G.players.map((p) => {
    const s = G.scores[p.dev] || { throws: 0, hits: 0 };
    const txt = s.done ? `${s.hits} Treffer${s.gaveUp ? ' (aufgegeben)' : s.left ? ' (weg)' : ''}` : `<span class="note">⏳ ${s.hits} Treffer · Wurf ${s.throws}/${THROWS}</span>`;
    return `<div class="rank ${p.dev === loserDev ? 'lose' : ''}"><span>${esc(p.name)}${p.dev === DEV ? ' <small class="note">(du)</small>' : ''}</span><b>${txt}</b></div>`;
  }).join('');
}
function vPlay() {
  const host = L.mode === 'host', s = myScore(), o = opponent();
  return `
  <div class="icon-xl">🏓</div><h1 style="text-align:center">Fertig!</h1>
  <p class="sub" style="text-align:center">Du hast ${s ? s.hits : 0} von ${THROWS} getroffen.</p>
  <div class="wait">⏳ Warte auf ${esc(o ? o.name : 'deinen Gegner')} …</div>
  <section class="card"><h2>Stand</h2>${scoreRows(null)}</section>
  ${host ? '<button class="ghost" data-act="force">Jetzt auswerten</button><button class="ghost" data-act="lobby">Duell abbrechen</button>' : ''}`;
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
  ${host ? `<button class="big" data-act="again" ${P.length === 2 ? '' : 'disabled'}>Revanche 🍺</button><button class="ghost" data-act="lobby">Zur Lobby</button>`
    : `<div class="wait">⏳ ${esc(P[0].name)} kann eine Revanche starten …</div>`}`;
}

/* ---------- events ---------- */
function readName() {
  const el = $('#myname');
  if (el) { myName = el.value.trim().slice(0, 16); ls.set('name', myName); }
  return true;
}
function doJoin(code) {
  readName();
  if (!startJoin(code)) { L.ui.startErr = 'Der Code hat 4 Zeichen.'; render(); }
}
app.addEventListener('input', (e) => {
  if (e.target.id === 'myname') { myName = e.target.value.trim().slice(0, 16); ls.set('name', myName); }
});
app.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'jcode') { e.target.blur(); doJoin(e.target.value); }
});
app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const a = b.dataset.act;
  L.ui.startErr = '';
  switch (a) {
    case 'host': readName(); startHost(false); return;
    case 'resume': readName(); startHost(true); return;
    case 'join': doJoin($('#jcode').value); return;
    case 'joinurl': doJoin(b.dataset.code); return;
    case 'solo': readName(); startSolo(); return;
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
    case 'start': case 'again': case 'force': case 'lobby':
      if (!act({ a })) { L.ui.flash = 'Keine Verbindung. Kurz warten …'; render(); }
      return;
    default:
  }
});

/* ---------- pwa ---------- */
// Service workers need HTTPS (or localhost). On a plain http LAN address this is skipped.
if ('serviceWorker' in navigator && window.isSecureContext && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

if (!Q.has('demo') && !Q.has('solo')) render();
else showStage(true), (L.solo = true);
