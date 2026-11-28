// Kiosk tour helpers (Sub PRD F-01): own position, distance, arrival check,
// OpenStreetMap card and the local arrival notification.
// Positions never leave the phone; only "arrived at station n" goes to the host.

export const ARRIVE_M = 40;

export function haversine(a, b) {
  const R = 6371000, t = (x) => (x * Math.PI) / 180;
  const dLa = t(b.lat - a.lat), dLo = t(b.lng - a.lng);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(t(a.lat)) * Math.cos(t(b.lat)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export function fmtDist(d) { return d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(1).replace('.', ',') + ' km'; }

/* ---------- position ---------- */
// ok: null = unknown yet, true = have a fix, false = denied or unavailable.
// fake: set by the debug button, wins over real fixes until the tour ends.
const geo = { ok: null, pos: null, watch: null, fake: false, onPos: null };
export function geoState() { return geo; }
export function onPosition(fn) { geo.onPos = fn; }
function emit() { if (geo.onPos) geo.onPos(geo.pos); }
export function startGeo() {
  if (geo.watch !== null || geo.fake) return;
  if (!navigator.geolocation) { geo.ok = false; emit(); return; }
  try {
    geo.watch = navigator.geolocation.watchPosition(
      (p) => { if (geo.fake) return; geo.ok = true; geo.pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }; emit(); },
      () => { if (geo.fake) return; geo.ok = false; stopGeo(); emit(); },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
  } catch (e) { geo.ok = false; emit(); }
}
export function stopGeo() {
  try { if (geo.watch !== null) navigator.geolocation.clearWatch(geo.watch); } catch (e) { /* already cleared */ }
  geo.watch = null;
}
// Debug mode (D-06): pretend to stand at a station. Goes through the same
// callback as a real fix, so the arrival check under test is the real one.
export function fakeAt(st) {
  stopGeo();
  geo.fake = true; geo.ok = true; geo.pos = { lat: st.lat, lng: st.lng, acc: 0 };
  emit();
}
export function resetGeo() { stopGeo(); geo.fake = false; geo.ok = null; geo.pos = null; }

/* ---------- map ---------- */
// One map element lives across renders: render() replaces the page HTML, so the
// map is moved into the placeholder #mapslot after every render.
const M = { el: null, map: null, stations: null, me: null, key: '', offline: false };
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIB = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>-Mitwirkende';

function leaflet() { return typeof window !== 'undefined' ? window.L : undefined; }
function stIcon(Lf, i, cls) {
  return Lf.divIcon({ className: 'stm ' + cls, html: '<b>' + (i + 1) + '</b>', iconSize: [28, 28], iconAnchor: [14, 14] });
}
export function mountMap(slot, stations, cur) {
  const Lf = leaflet();
  if (!slot) return;
  if (!Lf) { slot.innerHTML = '<div class="mapnote">Karte nicht verfügbar</div>'; return; }
  if (!M.el) {
    M.el = document.createElement('div');
    M.el.className = 'map';
    M.note = document.createElement('div');
    M.note.className = 'mapnote'; M.note.textContent = 'Karte offline'; M.note.hidden = true;
    M.wrap = document.createElement('div');
    M.wrap.className = 'mapwrap';
    M.wrap.append(M.el, M.note);
  }
  slot.appendChild(M.wrap);
  if (!M.map) {
    M.map = Lf.map(M.el, { zoomControl: false, attributionControl: true });
    const tiles = Lf.tileLayer(TILE_URL, { maxZoom: 19, attribution: ATTRIB });
    tiles.on('tileerror', () => { M.note.hidden = false; });
    tiles.on('tileload', () => { M.note.hidden = true; });
    tiles.addTo(M.map);
    Lf.control.zoom({ position: 'bottomright' }).addTo(M.map);
  }
  M.map.invalidateSize();
  requestAnimationFrame(() => M.map && M.map.invalidateSize()); // size again once the re-attached card is laid out
  const key = stations.map((s) => s.id).join('|') + '#' + cur;
  if (key !== M.key) {
    if (M.stations) M.stations.remove();
    const g = Lf.layerGroup();
    Lf.polyline(stations.map((s) => [s.lat, s.lng]), { color: '#f5a524', weight: 3, opacity: 0.7, dashArray: '6 8' }).addTo(g);
    stations.forEach((s, i) => {
      Lf.marker([s.lat, s.lng], { icon: stIcon(Lf, i, i < cur ? 'done' : i === cur ? 'next' : 'later'), title: s.name, zIndexOffset: i === cur ? 1000 : 0 }).addTo(g);
    });
    g.addTo(M.map); M.stations = g;
    const first = !M.key; M.key = key;
    fitView(stations, cur, first);
  }
  updateMe();
}
function fitView(stations, cur, all) {
  const Lf = leaflet(); if (!Lf || !M.map) return;
  const pts = all || !stations[cur] ? stations.map((s) => [s.lat, s.lng]) : [[stations[cur].lat, stations[cur].lng]];
  if (geo.pos) pts.push([geo.pos.lat, geo.pos.lng]);
  if (pts.length === 1) M.map.setView(pts[0], 16);
  else M.map.fitBounds(pts, { paddingTopLeft: [30, 30], paddingBottomRight: [60, 40], maxZoom: 17 });
}
export function updateMe() {
  const Lf = leaflet(); if (!Lf || !M.map) return;
  if (!geo.pos) { if (M.me) { M.me.remove(); M.me = null; } return; }
  const ll = [geo.pos.lat, geo.pos.lng];
  if (!M.me) M.me = Lf.circleMarker(ll, { radius: 8, color: '#fff4dc', weight: 3, fillColor: '#4aa3ff', fillOpacity: 1 }).addTo(M.map);
  else M.me.setLatLng(ll);
}

/* ---------- notification ---------- */
// D-05: a local notification shown by the app itself, no push from a server.
// iPhone: only in the home screen app, after a tap on "erlauben". Android: also in the browser.
export function notifyState() {
  if (typeof Notification === 'undefined' || !('serviceWorker' in navigator)) return 'unsupported';
  return Notification.permission; // 'default' | 'granted' | 'denied'
}
export function askNotify() {
  if (notifyState() !== 'default') return Promise.resolve(notifyState());
  try { return Promise.resolve(Notification.requestPermission()).catch(() => notifyState()); } catch (e) { return Promise.resolve(notifyState()); }
}
export function vib(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) { /* not supported */ } }
// Shows the system notification when allowed. Returns a promise of true when it was shown.
export function notifyArrival(title, body) {
  vib([120, 80, 120]);
  if (notifyState() !== 'granted') return Promise.resolve(false);
  return navigator.serviceWorker.getRegistration()
    .then((reg) => (reg ? reg.showNotification(title, { body, tag: 'arrival', renotify: true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' }).then(() => true) : false))
    .catch(() => false);
}
