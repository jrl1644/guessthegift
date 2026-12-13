// Guess the Gift service worker.
// Keeps the game's look (page, styles, script, art) on the device so the app opens instantly
// and still shows up on a bad connection. Game data (/api/*) is never stored here.
const CACHE = 'gtg-shell-v2';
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

// Daily reminders
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(m.title || 'Guess the Gift 🎁', {
    body: m.body || 'You have guesses waiting today!',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: m.tag || 'daily',          // a new reminder replaces yesterday's
    renotify: true,
    data: { url: m.url || '/' },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(location.origin));
    return open ? open.focus().then(c => c.navigate?.(url) ?? c) : self.clients.openWindow(url);
  }));
});
