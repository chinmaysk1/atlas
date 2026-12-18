// Atlas service worker: keeps the app shell and the world files (terrain, models, fonts, icons) so the
// map opens fast and offline. It NEVER touches /api: not a read, not a write, not the live event stream.
// Offline writes are not handled here; the app keeps its own outbox (IndexedDB) and syncs on reconnect.
const SHELL = 'atlas-shell-v1';
const FILES = 'atlas-files-v2' /* v2: v1 could hold the HTML page under a replaced bundle's name */;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(['/', '/manifest.webmanifest']))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== FILES).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const isFile = (p) => p.startsWith('/assets/') || p.startsWith('/world/') || /^\/(icon-|apple-touch-icon)/.test(p);

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // the API is never cached or answered from here
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    // newest page when online; the saved shell when not
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(SHELL).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/').then((r) => r ?? Response.error())),
    );
    return;
  }

  if (isFile(url.pathname)) {
    // hashed bundles and baked world files never change under the same name: cache first
    event.respondWith(
      caches.open(FILES).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        const html = (res.headers.get('content-type') ?? '').startsWith('text/html');
        if (res.status === 200 && !html) void cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  if (url.pathname === '/manifest.webmanifest') {
    event.respondWith(fetch(req).catch(() => caches.match(req).then((r) => r ?? Response.error())));
  }
});
