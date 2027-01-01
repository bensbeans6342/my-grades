// Shared by every page: makes the site work as an installed app.
(() => {
  // Works offline and can be installed (see sw.js).
  navigator.serviceWorker?.register('/sw.js').catch(() => {});

  // The phone's status bar matches the page, including when you pick a light or dark appearance.
  const root = document.documentElement, dark = matchMedia('(prefers-color-scheme:dark)');
  const meta = document.querySelector('meta[name=theme-color]');
  const paint = () => {
    const t = root.getAttribute('data-theme');
    if (meta) meta.content = (t ? t === 'dark' : dark.matches) ? '#000000' : '#f5f5f7';
  };
  paint();
  dark.addEventListener?.('change', paint);
  new MutationObserver(paint).observe(root, { attributes: true, attributeFilter: ['data-theme'] });

  // Android only allows notifications through the service worker; `new Notification` is the fallback.
  window.showNote = async (title, options = {}) => {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const o = { icon: '/icon-192.png', data: { url: location.pathname }, ...options };
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg?.active) await reg.showNotification(title, o); else new Notification(title, o);
    } catch (e) {}
  };
})();
