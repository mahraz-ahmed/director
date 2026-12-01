// Caches the app's files so director opens offline. Data is handled by the app itself (localStorage + outbox).
const CACHE = 'director-0.50.1';
const SHELL = ['/', '/app.js', '/recur.js', '/ical.js', '/suggestions.js', '/changelog.js', '/fonts/Outfit-latin.woff2', '/fonts/Outfit-latin-ext.woff2', '/fonts/GeistMono-Variable.woff2', '/styles.css', '/manifest.webmanifest', '/icon.svg', '/logo.svg', '/icon-180.png', '/icon-512.png'];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never installs stale files.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

// Stale-while-revalidate: answer from the cache instantly (fast on bad signal), refresh it in the background,
// so a new deploy shows up on the next launch.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(e.request, { ignoreSearch: true });
      const fresh = fetch(e.request)
        .then((res) => {
          if (res.ok) cache.put(e.request, res.clone());
          return res;
        })
        .catch(() => cached || cache.match('/'));
      if (cached) e.waitUntil(fresh);
      return cached || fresh;
    }),
  );
});
