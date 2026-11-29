// Network first, cache as fallback: a fresh version always wins when online,
// the last loaded version still opens (practice mode) when offline.
// VERSION is stamped by build.sh when the site is assembled (D-16); 'dev' when served from the repo.
// A new VERSION means a new sw.js, so the browser installs this worker, it takes over the open
// page at once and deletes the caches of older versions.
const VERSION = 'dev';
const CACHE = 'beerpong-' + VERSION;
const SHELL = [
  './', 'index.html', 'app.bundle.js', 'race.js', 'manifest.webmanifest',
  'vendor/peerjs.min.js', 'vendor/qrcode.min.js', 'vendor/jsqr.min.js', 'vendor/bungee.woff2',
  'vendor/leaflet.js', 'vendor/leaflet.css',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];
// GitHub Pages lets the browser reuse a file for 10 minutes (max-age=600). Every request of this
// worker asks the server again ('no-cache': a short "not modified" answer when nothing changed),
// so a new version is never hidden behind the browser's HTTP cache.
const fresh = (req) => new Request(req, { cache: 'no-cache' });
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map(fresh))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
// Map tiles and fonts come from another origin and are left alone below: no caching, no prefetch.
// Tapping the arrival notification brings the open app to the front.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      if (list.length) return list[0].focus();
      return self.clients.openWindow('./index.html');
    }),
  );
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // The version poll goes straight to the network and is never cached.
  if (url.pathname.endsWith('/version.json')) return;
  e.respondWith(
    fetch(fresh(req))
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true })),
  );
});
