// In-app QR scanner (Sub PRD F-01, D-15). A link scanned with the iPhone camera app always
// opens in Safari, never in the home screen app, so the app reads the other phone's QR code
// itself and joins the room without leaving.
// Decoding: jsQR (vendor/jsqr.min.js, Apache-2.0), loaded on first use. Safari has no
// BarcodeDetector, and one decoder everywhere keeps the behaviour the same on all phones.
// The camera needs a secure context (HTTPS or localhost); on a plain http LAN address the
// scanner is not offered and the code field stays the way in.

const LIB = 'vendor/jsqr.min.js';
const SCAN_MS = 150;          // time between two decode attempts
const MAX_SIDE = 640;         // decode on a downscaled frame, enough for a QR code on a phone screen

const CSS = `
#scanner{position:fixed;inset:0;z-index:50;background:#000;display:flex;flex-direction:column;align-items:center;justify-content:center}
#scanner video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
#scanner .frame{position:relative;width:min(68vw,300px);aspect-ratio:1;border:3px solid var(--amber,#f5a524);border-radius:18px;box-shadow:0 0 0 100vmax rgba(0,0,0,.45)}
#scanner .hint{position:relative;margin:18px 16px 0;padding:8px 12px;border-radius:10px;background:rgba(0,0,0,.6);color:#fff4dc;font-size:15px;text-align:center;max-width:340px}
#scanner .hint.err{color:#ffcf66}
#scanner button{position:relative;margin-top:16px;width:auto;padding:12px 26px;background:rgba(0,0,0,.7);color:#fff4dc;border-color:#fff4dc}
`;

/** True when this page may ask for the camera at all. */
export function scanSupported() {
  return !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

/** True when the camera is only missing because the page is served over plain http. */
export function scanNeedsHttps() {
  return !window.isSecureContext && location.protocol === 'http:';
}

/**
 * Reads a room code from a scanned text. Accepts only codes of this app: its own address with
 * ?r=CODE, or a bare four-character code. Anything else returns null.
 */
export function parseScan(text, here = location.href) {
  const s = String(text || '').trim();
  if (/^[A-Za-z0-9]{4}$/.test(s)) return s.toUpperCase();
  let u, h;
  try { u = new URL(s); h = new URL(here); } catch (e) { return null; }
  const dir = (p) => p.replace(/index\.html$/, '').replace(/\/?$/, '/');
  if (u.origin !== h.origin || dir(u.pathname) !== dir(h.pathname)) return null;
  const r = (u.searchParams.get('r') || '').trim();
  return /^[A-Za-z0-9]{4}$/.test(r) ? r.toUpperCase() : null;
}

let libPromise = null;
function loadLib() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  if (!libPromise) {
    libPromise = new Promise((ok, fail) => {
      const el = document.createElement('script');
      el.src = LIB;
      el.onload = () => (window.jsQR ? ok(window.jsQR) : fail(new Error('jsQR missing')));
      el.onerror = () => { libPromise = null; el.remove(); fail(new Error('jsQR not loaded')); };
      document.head.appendChild(el);
    });
  }
  return libPromise;
}

function cameraError(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Kamera nicht erlaubt. Erlaube die Kamera für diese App in den Einstellungen, oder tippe den Code ein.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError') return 'Keine Kamera gefunden. Tippe den Code ein.';
  if (n === 'NotReadableError') return 'Die Kamera wird gerade von einer anderen App benutzt. Tippe den Code ein.';
  return 'Kamera startet nicht. Tippe den Code ein.';
}

let active = null;

/**
 * Opens the full-screen scanner. Calls onCode(code) once with a valid room code, or
 * onFail(message) when the camera or the decoder cannot start. The camera is released
 * before either callback runs, and also when the user cancels or the app goes to the background.
 */
export function openScanner({ onCode, onFail }) {
  if (active) return;
  if (!document.getElementById('scanner-css')) {
    const st = document.createElement('style'); st.id = 'scanner-css'; st.textContent = CSS;
    document.head.appendChild(st);
  }
  const box = document.createElement('div');
  box.id = 'scanner';
  box.innerHTML = '<video playsinline muted autoplay></video><div class="frame"></div>'
    + '<div class="hint" id="scanhint">Kamera startet …</div>'
    + '<button class="ghost" data-scan="close">Abbrechen</button>';
  document.body.appendChild(box);
  const video = box.querySelector('video'), hint = box.querySelector('#scanhint');
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  const S = { stream: null, timer: 0, closed: false, lastBad: '' };
  active = S;

  function close() {
    if (S.closed) return;
    S.closed = true; active = null;
    clearTimeout(S.timer);
    if (S.stream) S.stream.getTracks().forEach((t) => t.stop());
    S.stream = null; video.srcObject = null;
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('pagehide', close);
    box.remove();
  }
  function onHide() { if (document.hidden) close(); }
  function fail(msg) { close(); if (onFail) onFail(msg); }
  function say(t, err) { hint.textContent = t; hint.classList.toggle('err', !!err); }

  box.addEventListener('click', (e) => { if (e.target.closest('[data-scan="close"]')) close(); });
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', close);

  function tick(jsQR) {
    if (S.closed) return;
    const w = video.videoWidth, h = video.videoHeight;
    if (w && h && video.readyState >= 2) {
      const k = Math.min(1, MAX_SIDE / Math.max(w, h));
      canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const hit = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
      if (hit && hit.data) {
        const code = parseScan(hit.data);
        if (code) { close(); onCode(code); return; }
        if (hit.data !== S.lastBad) { S.lastBad = hit.data; say('Das ist kein Code dieser App. Scanne den QR-Code aus der Lobby des anderen Handys.', true); }
      }
    }
    S.timer = setTimeout(() => tick(jsQR), SCAN_MS);
  }

  // The stream is kept in S as soon as it exists, so close() always releases it,
  // also when the decoder fails to load afterwards.
  navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } })
    .then((stream) => {
      if (S.closed) { stream.getTracks().forEach((t) => t.stop()); throw Object.assign(new Error('closed'), { closed: true }); }
      S.stream = stream;
      return loadLib().catch(() => { throw Object.assign(new Error('lib'), { lib: true }); });
    }).then((jsQR) => {
      if (S.closed) return;
      video.srcObject = S.stream;
      const p = video.play(); if (p && p.catch) p.catch(() => {});
      say('Halte die Kamera auf den QR-Code des anderen Handys.');
      tick(jsQR);
    }).catch((e) => {
      if (S.closed || (e && e.closed)) return;
      fail(e && e.lib ? 'Der Scanner konnte nicht geladen werden. Tippe den Code ein.' : cameraError(e));
    });
}
