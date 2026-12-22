// App-shell cache for offline use. /time and /cdn-cgi/* are never cached or intercepted.
// Bump CACHE whenever the shell changes shape; the page and the other shell assets also refresh in the
// background on every fetch, so a changed manifest or icon reaches existing installs without a bump.
const CACHE = 'wwvb-shell-v5';
// '/index.html' is not cached: Workers static assets answer it with a 307 to '/', and a redirected
// response cannot be used for a navigation.
const SHELL = ['/', '/manifest.webmanifest', '/icon.svg', '/icon-maskable.svg'];
// A navigation waits this long for the network before falling back to the cached shell, so a stalled
// link (signal bars but no packets) still opens the app quickly.
const NAV_TIMEOUT_MS = 2500;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function put(key, res) {
  if (!res || !res.ok || res.redirected) return Promise.resolve();
  const copy = res.clone();
  return caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {});
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/time' || url.pathname.startsWith('/cdn-cgi/')) return; // network only

  const isPage = req.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html';
  if (isPage) {
    // Network first so updates land, but never wait more than NAV_TIMEOUT_MS when a cached shell exists.
    const net = fetch(req);
    // Only a navigation to the shell itself refreshes the cached shell: opening /icon.svg or the manifest
    // in a tab is a navigation too, and must not overwrite the app with an image or JSON.
    const refresh = url.pathname === '/' ? net.then((res) => put('/', res)).catch(() => {}) : net.catch(() => {});
    event.waitUntil(refresh);
    event.respondWith(new Promise((resolve, reject) => {
      let done = false;
      const fallback = () => caches.match('/').then((hit) => {
        if (hit && !done) { done = true; resolve(hit); }
        return hit;
      });
      const timer = setTimeout(fallback, NAV_TIMEOUT_MS);
      net.then((res) => {
        clearTimeout(timer);
        if (!done) { done = true; resolve(res); }
      }, (err) => {
        clearTimeout(timer);
        fallback().then((hit) => { if (!hit && !done) { done = true; reject(err); } });
      });
    }));
    return;
  }
  if (SHELL.includes(url.pathname)) {
    // Stale-while-revalidate: answer from the cache, refresh it in the background.
    const net = fetch(req);
    event.waitUntil(net.then((res) => put(req, res)).catch(() => {}));
    event.respondWith(caches.match(req).then((hit) => hit || net));
    return;
  }
  // Anything else same-origin: network, falling back to a cached copy if one exists.
  event.respondWith(fetch(req).catch(() => caches.match(req).then((hit) => hit || Promise.reject(new TypeError('offline')))));
});
