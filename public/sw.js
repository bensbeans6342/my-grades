// Saves the site's pages (and the few files they need) in this browser, so they open fast and offline.
// Grades aren't kept here (they're in local storage), and nothing under /api/ is ever saved.
//
// Settings > Saved copy picks how it's used (kept in the settings cache as { mode, hours }):
//   hours   open from the saved copy; once it's older than `hours` (default 24), update it first
//   manual  always open from the saved copy; it only changes when someone taps Update
//   none    save nothing; always load from the network
// In the first two, pages are told when the site has changed since the copy was saved.
importScripts('/offline-files.js');
const FILES = self.OFFLINE_FILES;
// Renaming CACHE throws away everyone's saved copy, even for people who turned automatic updates off.
const CACHE = 'mygrades-offline-3', SETTINGS = 'mygrades-settings';
const ALIAS = { '/sample': '/dashboard', '/login': '/dashboard' };   // the sample student and sign-in are the dashboard page at other addresses
const SLOW_MS = 4000, CHECK_MS = 60 * 1000, RETRY_MS = 10 * 1000;

const readJ = async (cache, key) => { try { return await (await (await caches.open(cache)).match(key)).json(); } catch (e) { return null; } };
const writeJ = async (cache, key, v) => (await caches.open(cache)).put(key, new Response(JSON.stringify(v)));
const getPref = async () => ({ mode: 'hours', hours: 24, ...(await readJ(SETTINGS, '/pref')) });
// About the saved copy: { savedAt, version }, plus { checkedAt, latest } from the last look for changes.
const getInfo = () => readJ(CACHE, '/saved-info');
const putInfo = v => writeJ(CACHE, '/saved-info', v);
const liveVersion = async () => {
  const r = await fetch('/api/version', { cache: 'no-store' });
  const v = r.ok && (await r.json()).version;
  if (!v) throw new Error('No version');
  return v;
};
const tell = async (type, except) => {
  for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) if (c.id !== except) c.postMessage({ type });
};

// Saves every file, or leaves the old copy alone if any of them fails. Says whether anything changed.
let updating = null;
const update = () => updating ||= (async () => {
  const before = await getInfo();
  const version = await liveVersion();   // read first: a deploy during the save then shows up as a change
  const got = await Promise.all(FILES.map(async f => {
    const r = await fetch(f, { cache: 'no-cache' });
    if (!r.ok || r.redirected) throw new Error(f);
    return [f, new Response(await r.blob(), { headers: r.headers })];
  }));
  if ((await getPref()).mode === 'none') return false;
  const c = await caches.open(CACHE);
  await Promise.all(got.map(([f, r]) => c.put(f, r)));
  const now = Date.now();
  await putInfo({ savedAt: now, version, checkedAt: now, latest: version });
  return !!before && before.version !== version;
})().finally(() => { updating = null; });

// Has the site changed since the copy was saved? Asks the server at most once a minute.
const check = async () => {
  let info = await getInfo();
  if (!info || (await getPref()).mode === 'none') return false;
  if (Date.now() - info.checkedAt > CHECK_MS) {
    const latest = await liveVersion().catch(() => null);
    if (latest) {
      info = await getInfo();
      if (!info) return false;
      info = { ...info, checkedAt: Date.now(), latest };
      await putInfo(info);
    }
  }
  return info.latest !== info.version;
};

// Someone asked for an update. To keep taps from turning into requests, this asks for the version (one
// small request, at most once a minute) and downloads the files only if it's different. After a failure
// it waits 10 seconds before trying again.
let failedAt = 0;
const ask = async () => {
  if (Date.now() - failedAt < RETRY_MS) throw new Error('Just failed');
  try {
    const info = await getInfo();
    if (info && info.latest === info.version) {
      if (Date.now() - info.checkedAt < CHECK_MS) return false;
      const latest = await liveVersion();
      if (latest === info.version) { await putInfo({ ...info, checkedAt: Date.now() }); return false; }
    }
    return await update();
  } catch (err) { failedAt = Date.now(); throw err; }
};
// How long until asking again would do anything: 0 when it's allowed, or when an update is known to be waiting.
const waitLeft = info => (info && info.latest === info.version ? Math.max(0, info.checkedAt + CHECK_MS - Date.now()) : 0);

self.addEventListener('install', e => {
  self.skipWaiting();
  // A new version of this file leaves an existing copy alone: the setting decides when it updates.
  e.waitUntil((async () => {
    if ((await getPref()).mode !== 'none' && !(await getInfo())) await update().catch(() => {});
  })());
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('mygrades-offline-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const path = url.pathname.replace(/(.)\/$/, '$1'), key = ALIAS[path] || path;
  if (!FILES.includes(key)) return;
  const opening = e.request.mode === 'navigate';
  let done;
  e.waitUntil(new Promise(ok => { done = ok; }));   // stays awake for an update that outlasts the page load

  e.respondWith((async () => {
    let later = null;
    try {
      const pref = await getPref();
      if (pref.mode === 'none') return await fetch(e.request);
      const find = () => caches.match(key, { cacheName: CACHE });
      const info = await getInfo();
      if (!info || !(await find())) {
        if (opening) later = update().catch(() => {});
        return await fetch(e.request);
      }
      if (opening && pref.mode === 'hours' && Date.now() - info.savedAt > pref.hours * 3600000) {
        // Too old: update first, but don't keep anyone waiting on a slow connection.
        let slow = false;
        const job = update().catch(() => false);
        later = job.then(changed => changed && tell('updated', slow ? null : e.resultingClientId));
        await Promise.race([job, new Promise(ok => setTimeout(() => { slow = true; ok(); }, SLOW_MS))]);
      }
      return (await find()) || await fetch(e.request);
    } finally { Promise.resolve(later).then(done, done); }
  })());
});

// Questions from the pages (see app.js). Each gets one answer back.
self.addEventListener('message', e => {
  const port = e.ports[0], { type, pref } = e.data || {};
  if (!port) return;
  e.waitUntil((async () => {
    let ok = true, changed = false;
    try {
      if (type === 'pref') {
        await writeJ(SETTINGS, '/pref', pref);
        if (pref.mode === 'none') await caches.delete(CACHE);
        else if (!(await getInfo())) await update();
      } else if (type === 'update') {
        changed = await ask();
        if (changed) await tell('updated', e.source?.id);
      }
      const stale = await check(), info = await getInfo();
      port.postMessage({ ok, changed, pref: await getPref(), info, stale, wait: waitLeft(info) });
    } catch (err) { port.postMessage({ ok: false, pref: await getPref(), info: await getInfo() }); }
  })());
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
