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

// ---- Notifications (REMINDERS). The push handlers below are the only places the worker talks to /api (to
// re-subscribe); the fetch handler above still never touches it. iOS ends a subscription that receives a push
// without showing a notification, so `push` ALWAYS shows one, whatever the payload looks like.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  if (!data || typeof data !== 'object') data = {};
  const title = typeof data.title === 'string' && data.title ? data.title : 'Atlas';
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    icon: '/icon-192.png',
    data: { url: typeof data.url === 'string' && data.url ? data.url : '/', nodeId: typeof data.nodeId === 'string' ? data.nodeId : null },
  };
  // a newer alert for the same task replaces the older one and buzzes again
  if (typeof data.tag === 'string' && data.tag) {
    options.tag = data.tag;
    options.renotify = true;
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const d = event.notification.data || {};
  const url = new URL(typeof d.url === 'string' ? d.url : '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of open) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        try {
          await client.focus();
        } catch {
          /* iOS may refuse focus; the message below still reaches the page */
        }
        if (d.nodeId) client.postMessage({ type: 'atlas-open', item: d.nodeId });
        return;
      }
      await self.clients.openWindow(url.href);
    })(),
  );
});

// the browser replaced or expired the subscription: make a new one and tell the server (it knows the old one as dead)
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const { publicKey } = await (await fetch('/api/push/key', { credentials: 'same-origin' })).json();
        const pad = '='.repeat((4 - (publicKey.length % 4)) % 4);
        const raw = atob((publicKey + pad).replace(/-/g, '+').replace(/_/g, '/'));
        const key = Uint8Array.from(raw, (c) => c.charCodeAt(0));
        const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        const me = await (await fetch('/api/me', { credentials: 'same-origin' })).json();
        if (!me.csrfToken) return;
        await fetch('/api/push/subscriptions', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken },
          body: JSON.stringify(sub.toJSON()),
        });
      } catch {
        /* signed out or offline: the next time Atlas opens it re-subscribes */
      }
    })(),
  );
});
