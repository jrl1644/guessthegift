// Guess the Gift service worker.
// Keeps the game's look (page, styles, script, art) on the device so the app opens instantly
// and still shows up on a bad connection. Game data (/api/*) is never stored here.
const CACHE = 'gtg-shell-v1';
const SHELL = ['/', '/app.css', '/app.js', '/gifts.svg', '/wire-h.svg', '/wire-v.svg', '/snowflake.svg', '/favicon.svg', '/icon-192.png', '/site.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first, so every redeploy shows up right away; the saved copy is only a fallback.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  const key = e.request.mode === 'navigate' ? '/' : e.request;
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(key, copy)); }
      return res;
    }).catch(() => caches.match(key).then(hit => hit || Response.error()))
  );
});
