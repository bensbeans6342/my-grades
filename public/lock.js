// The front page: covers your grades when the app opens, until you swipe it up. Loaded in the dashboard's
// head, before anything is drawn. It hides the screen; it doesn't encrypt what's saved in the browser.
//   swipe   swipe up (or click, or press Enter)
//   device  swipe up, then fingerprint, face or the device's own screen lock (WebAuthn, checked on this device)
//   off
// The installed app starts on swipe; the website starts off. Away for a minute brings it back.
window.appLock = (() => {
  const html = document.documentElement, KEY = 'mygrades.lock', CRED = 'mygrades.lockkey', AWAY = 60 * 1000;
  const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } };
  const ss = (k, v) => { try { if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) { return null; } };
  const inApp = matchMedia('(display-mode:standalone)').matches || !!navigator.standalone;
  const mode = () => { const m = ls(KEY); return m === 'device' && !ls(CRED) ? 'swipe' : ['device', 'swipe', 'off'].includes(m) ? m : inApp ? 'swipe' : 'off'; };
  const hasGrades = () => { try { return JSON.parse(ls('mygrades.v1')).classes.length > 0; } catch (e) { return false; } };
  let exempt = /^\/sample\/?$/.test(location.pathname);   // the sample student and sign-in have nothing to hide
  const applies = () => !exempt && mode() !== 'off' && hasGrades();
  const fresh = () => !!ss('mygrades.unlocked') && Date.now() - (+ss('mygrades.seen') || 0) < AWAY;   // seen: see app.js

  // ---------- fingerprint, face or screen lock ----------
  const bytes = n => crypto.getRandomValues(new Uint8Array(n));
  const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))), unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const canDevice = async () => { try { return !!(await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable()); } catch (e) { return false; } };
  async function enroll() {
    const c = await navigator.credentials.create({ publicKey: {
      challenge: bytes(32), rp: { name: 'My Grades' }, user: { id: bytes(16), name: 'App lock', displayName: 'App lock' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000 } });
    ls(CRED, b64(c.rawId)); ls(KEY, 'device');
  }
  async function verify() {
    const a = await navigator.credentials.get({ publicKey: { challenge: bytes(32), userVerification: 'required', timeout: 60000,
      allowCredentials: [{ type: 'public-key', id: unb64(ls(CRED)), transports: ['internal'] }] } });
    return !!(new Uint8Array(a.response.authenticatorData)[32] & 4);   // the "user verified" flag
  }

  // ---------- the front page ----------
  const HINT = matchMedia('(pointer:coarse)').matches ? 'Swipe up' : 'Click';
  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
  let box = null, asking = false, clock = null;
  function draw() {
    if (box) return;
    if (!document.body) { document.addEventListener('DOMContentLoaded', () => html.classList.contains('locked') && draw(), { once: true }); return; }
    box = document.createElement('div');
    box.id = 'lock'; box.tabIndex = 0; box.setAttribute('role', 'button'); box.setAttribute('aria-label', 'Open My Grades');
    box.innerHTML = `<div class="ltime"><b></b><span></span></div>
      <div class="lmark"><svg viewBox="0 0 100 100" aria-hidden="true"><rect width="100" height="100" rx="22.5" fill="#1a7bf0"/><path d="M26.9 51.7 41.2 66 73.1 34M57.1 34h16v16" fill="none" stroke="#fff" stroke-width="9.2" stroke-linecap="round" stroke-linejoin="round"/></svg>My Grades</div>
      <div class="lhint"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15l7-7 7 7"/></svg><span role="status">${HINT} to open</span></div>
      <button type="button" class="lreset" hidden>Can't unlock?</button>`;
    document.body.append(box);
    const tick = () => {
      const d = new Date();
      box.querySelector('b').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
      box.querySelector('.ltime span').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    };
    tick(); clock = setInterval(tick, 5000);
    drag();
  }
  const say = t => { const p = box?.querySelector('.lhint span'); if (p) p.textContent = t; };
  // Follows the finger. Let go past a third of the way, or with a flick, and it opens; otherwise it settles back.
  function drag() {
    const el = box;
    let y0 = null, t0 = 0, dy = 0, moved = false;
    const move = y => { el.style.transform = `translateY(${y}px)`; el.style.setProperty('--p', Math.min(1, -y / innerHeight * 1.6)); };
    const rest = () => { el.classList.add('settle'); move(0); setTimeout(() => el.classList.remove('settle'), 450); };
    el.onpointerdown = e => {
      if (asking || e.button || e.target.closest('button')) return;
      y0 = e.clientY; t0 = e.timeStamp; dy = 0; moved = false;
      el.setPointerCapture(e.pointerId); el.classList.remove('settle');
      if (mode() === 'swipe') html.classList.remove('locked');   // what's underneath shows as it lifts
    };
    el.onpointermove = e => {
      if (y0 === null) return;
      const d = e.clientY - y0; if (Math.abs(d) > 6) moved = true;
      dy = d < 0 ? d : d * .18;   // pulling down only stretches a little
      move(dy);
    };
    const end = e => {
      if (y0 === null) return;
      const speed = dy / Math.max(1, e.timeStamp - t0), mouse = e.pointerType === 'mouse';
      y0 = null;
      if (e.type === 'pointerup' && (dy < -innerHeight / 3 || (dy < -40 && speed < -.45) || (mouse && !moved))) return open();
      html.classList.add('locked'); rest();
      if (!moved && !mouse) { el.classList.remove('nudge'); void el.offsetWidth; el.classList.add('nudge'); }   // a tap shows which way
    };
    el.onpointerup = el.onpointercancel = end;
    el.onkeydown = e => { if (e.target === el && ['Enter', ' ', 'ArrowUp'].includes(e.key)) { e.preventDefault(); open(); } };
    el.onwheel = e => { if (e.deltaY > 20 && y0 === null) open(); };
    async function open() {
      if (asking) return;
      if (mode() === 'device') {
        html.classList.add('locked'); rest(); asking = true;
        let ok = false; try { ok = await verify(); } catch (err) {}
        asking = false;
        if (!ok) { say(HINT + ' to try again'); el.querySelector('.lreset').hidden = false; return; }
      }
      pass();
    }
    const reset = el.querySelector('.lreset');
    reset.onclick = () => {
      if (!reset.dataset.armed) { reset.dataset.armed = '1'; reset.textContent = 'Erase grades here and sign in again'; return; }
      for (const k of ['mygrades.v1', 'mygrades.login', 'mygrades.auto', 'mygrades.usage', 'mygrades.bell', KEY, CRED]) ls(k, null);
      location.replace('/login');
    };
  }
  // Opens: the front page slides the rest of the way up and off.
  function pass() {
    ss('mygrades.unlocked', '1'); ss('mygrades.seen', Date.now());
    html.classList.remove('locked');
    const el = box; if (!el) return;
    box = null; clearInterval(clock);
    el.style.pointerEvents = 'none';
    const from = getComputedStyle(el).transform;
    const a = el.animate(calm ? [{ opacity: 1 }, { opacity: 0 }] : [{ transform: from === 'none' ? 'translateY(0)' : from }, { transform: 'translateY(-105%)' }],
      { duration: calm ? 150 : 420, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'forwards' });
    a.onfinish = a.oncancel = () => el.remove();
  }
  function uncover() { html.classList.remove('locked'); clearInterval(clock); box?.remove(); box = null; }
  function cover() { html.classList.add('locked'); draw(); }
  const check = () => { if (!applies() || fresh()) uncover(); else { ss('mygrades.unlocked', null); cover(); } };

  // Covered as soon as you leave, so the app switcher doesn't show grades.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); else if (applies()) cover(); });
  check();
  return {
    mode, canDevice, pass, check,
    exempt(on) { exempt = on; check(); },
    async set(m) { if (m === 'device') await enroll(); else ls(KEY, m); ss('mygrades.unlocked', '1'); ss('mygrades.seen', Date.now()); },
    on: () => mode() !== 'off',
  };
})();
