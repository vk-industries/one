/* ONE.AI service worker – app shell + runtime caching.
   __BUILD_ID__ is replaced at build time (scripts/postbuild.mjs) so every deploy gets fresh caches. */
const VERSION = '__BUILD_ID__';
const SHELL = `one-shell-${VERSION}`;
const RUNTIME = `one-runtime-${VERSION}`;
const PRECACHE = ['/', '/offline.html', '/site.webmanifest', '/favicon.ico', '/android-chrome-192x192.png', '/bg.webp'];
const MAX_RUNTIME_ENTRIES = 120;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE).catch(() => {})));
  // No skipWaiting() here: the page shows an "Update ready" toast and asks first.
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => ![SHELL, RUNTIME].includes(k)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > max) await Promise.all(keys.slice(0, keys.length - max).map((k) => cache.delete(k)));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;

  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  // Fonts are the only cross-origin assets we cache. Never touch ads, analytics or the API.
  if (!sameOrigin) {
    if (/(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
      event.respondWith(
        caches.open(RUNTIME).then(async (cache) => {
          const hit = await cache.match(req);
          const net = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => hit);
          return hit || net;
        }),
      );
    }
    return;
  }

  if (url.pathname.startsWith('/api/')) return;
  if (['video', 'audio'].includes(req.destination)) return;

  // Page navigations: network first, fall back to the cached page, then the cached app shell, then offline page.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); }
          return res;
        })
        .catch(async () => (await caches.match(req)) || (await caches.match('/')) || (await caches.match('/offline.html'))),
    );
    return;
  }

  // Hashed build assets never change: cache first. Everything else: stale-while-revalidate.
  const immutable = url.pathname.startsWith('/assets/');
  event.respondWith(
    caches.open(RUNTIME).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit && immutable) return hit;
      const net = fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') { cache.put(req, res.clone()); trim(RUNTIME, MAX_RUNTIME_ENTRIES); }
          return res;
        })
        .catch(() => hit);
      return hit || net;
    }),
  );
});
