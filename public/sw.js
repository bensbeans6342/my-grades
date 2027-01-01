// Makes the site work offline. Loading either the grades page or the bell schedule saves both
// (and the few files they need) in this browser. Online, the newest copy always comes first; the saved
// copy is used only when there's no connection or it takes too long. Grades aren't kept here (they're
// in local storage), and nothing under /api/ is ever saved.
const CACHE = 'mygrades-offline-2';
const FILES = ['/', '/dashboard', '/schedule', '/bell-schedules.json', '/grades-data.js', '/bg.js', '/favicon.svg', '/app.js', '/manifest.webmanifest', '/icon-192.png', '/privacy', '/terms', '/legal.css'];
const ALIAS = { '/sample': '/dashboard' };   // the sample student is the dashboard page at another address
const SLOW_MS = 4000;

const saveAll = async () => {
  const c = await caches.open(CACHE);
  await c.addAll(FILES.map(f => new Request(f, { cache: 'no-cache' })));
};
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(saveAll()); });
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('mygrades-offline-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

let refreshed = Date.now();
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const path = url.pathname.replace(/(.)\/$/, '$1'), key = ALIAS[path] || path;
  if (!FILES.includes(key)) return;

  const net = fetch(e.request).then(async r => {
    if (r.ok && !r.redirected) await (await caches.open(CACHE)).put(key, r.clone());
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  e.respondWith((async () => {
    const saved = await caches.match(key, { cacheName: CACHE });
    if (!saved) return net;
    const slow = new Promise(ok => setTimeout(ok, SLOW_MS, saved));
    return Promise.race([net.then(r => (r.status >= 500 ? saved : r), () => saved), slow]);
  })());
  // Opening any page also brings the other saved files up to date, at most every 10 minutes.
  if (e.request.mode === 'navigate' && Date.now() - refreshed > 600000) {
    refreshed = Date.now();
    e.waitUntil(saveAll().catch(() => {}));
  }
});

// Tapping a notification goes back to the page it came from.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const path = e.notification.data?.url || '/dashboard';
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const page = open.find(c => new URL(c.url).pathname === path);
    return page ? page.focus() : self.clients.openWindow(path);
  })());
});
