// Shared by every page: makes the site work as an installed app.
(() => {
  // Works offline and can be installed (see sw.js).
  navigator.serviceWorker?.register('/sw.js').catch(() => {});

  // The phone's status bar matches the page, including when you pick a light or dark appearance.
  const root = document.documentElement, dark = matchMedia('(prefers-color-scheme:dark)');
  const meta = document.querySelector('meta[name=theme-color]'), manifest = document.querySelector('link[rel=manifest]');
  const paint = () => {
    const t = root.getAttribute('data-theme'), isDark = t ? t === 'dark' : dark.matches;
    if (meta) meta.content = isDark ? '#000000' : '#f5f5f7';
    // Android takes the bottom bar's color from the manifest, which holds only one, so there are two:
    // dark (the default) and light. They're the same except for the colors: change both. The id keeps
    // them one app. Neither is in offline-files.js, so an install never uses an outdated color.
    const url = isDark ? '/manifest.webmanifest' : '/manifest-light.webmanifest';
    if (manifest && manifest.getAttribute('href') !== url) manifest.setAttribute('href', url);
  };
  paint();
  dark.addEventListener?.('change', paint);
  new MutationObserver(paint).observe(root, { attributes: true, attributeFilter: ['data-theme'] });

  // The installed app stays upright. The manifests say so too, but a phone can take days to notice a changed manifest.
  // iPhones ignore both, so there a cover asks you to turn the phone back (navigator.standalone is only on Apple's).
  if (matchMedia('(display-mode:standalone)').matches) { try { screen.orientation?.lock?.('portrait')?.catch(() => {}); } catch (e) {} }
  if (navigator.standalone && Math.min(screen.width, screen.height) < 600) {
    const css = document.createElement('style');
    css.textContent = `#upright{display:none}@media (orientation:landscape){html{overflow:hidden}body>:not(#upright),body>:not(#upright) *{visibility:hidden!important}#upright#upright{visibility:visible!important;position:fixed;inset:0;z-index:200;display:grid;place-content:center;background:#0b1230;color:#fff;font-size:20px;font-weight:600;letter-spacing:-.02em}}`;
    const add = () => { const d = document.createElement('div'); d.id = 'upright'; d.textContent = 'Turn your phone upright'; document.body.append(d); };
    document.head.append(css);
    if (document.body) add(); else document.addEventListener('DOMContentLoaded', add, { once: true });
  }

  // When the app was last on screen, for the front page (lock.js).
  const seen = () => { try { sessionStorage.setItem('mygrades.seen', Date.now()); } catch (e) {} };
  document.addEventListener('visibilitychange', () => { if (document.hidden) seen(); });
  addEventListener('pagehide', () => { if (!document.hidden) seen(); });

  // Android only allows notifications through the service worker; `new Notification` is the fallback.
  window.showNote = async (title, options = {}) => {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const o = { icon: '/icon-192.png', data: { url: location.pathname }, ...options };
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg?.active) await reg.showNotification(title, o); else new Notification(title, o);
    } catch (e) {}
  };

  // The saved copy of the site (see sw.js). type: 'status', 'update', or 'pref' with { mode, hours }.
  // Resolves to { ok, changed, pref, info, stale, wait }, or null where saved copies aren't supported.
  window.siteCopy = async (type, pref) => {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg?.active) return null;
    return new Promise(done => {
      const ch = new MessageChannel();
      ch.port1.onmessage = e => done(e.data);
      setTimeout(done, 30000, null);
      reg.active.postMessage({ type, pref }, [ch.port2]);
    });
  };

  // Says when the site has changed since the saved copy was made.
  let bar = null, hushed = false;
  function offer(ready) {   // ready: the new copy is saved, and this page only needs to reload
    if (hushed && !ready) return;
    bar?.remove();
    bar = document.createElement('div');
    bar.id = 'siteUpdate'; bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;z-index:60;left:50%;bottom:calc(16px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;align-items:center;gap:6px;max-width:calc(100vw - 24px);padding:8px 8px 8px 16px;border-radius:14px;background:var(--card);color:var(--ink);font-size:14px;white-space:nowrap;box-shadow:0 0 0 .5px rgba(0,0,0,.15),0 8px 30px rgba(0,0,0,.25)';
    const text = document.createElement('span'); text.textContent = 'Site update available';
    const btn = (label, css, fn) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      b.style.cssText = 'font:inherit;border:0;border-radius:9px;padding:7px 12px;cursor:pointer;' + css; b.onclick = fn; return b;
    };
    const go = btn(ready ? 'Reload' : 'Update', 'background:var(--accent);color:#fff;font-weight:600;margin-left:8px', async () => {
      if (ready) { location.reload(); return; }
      go.disabled = true; go.textContent = 'Updating…';
      const r = await siteCopy('update');
      if (r?.ok) location.reload();
      else { go.disabled = false; go.textContent = 'Try again'; }
    });
    bar.append(text, go, btn('Later', 'background:none;color:var(--muted)', () => { hushed = true; bar.remove(); }));
    document.body.append(bar);
  }
  const look = async () => { if (!document.hidden && (await siteCopy('status'))?.stale) offer(false); };
  navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.type === 'updated') offer(true); });
  navigator.serviceWorker?.startMessages?.();
  addEventListener('load', look);
  document.addEventListener('visibilitychange', look);
  setInterval(look, 30 * 60 * 1000);
})();
