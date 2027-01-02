// The front page: covers your grades when the app opens, until you swipe it up (or click it, or press Enter).
// Loaded in the dashboard's head, before anything is drawn. It's a cover, not a lock.
// On in the installed app and off on the website unless Settings says otherwise. Away for a minute brings it back.
window.appLock = (() => {
  const html = document.documentElement, KEY = 'mygrades.lock', AWAY = 60 * 1000;
  const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } };
  const ss = (k, v) => { try { if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) { return null; } };
  const inApp = matchMedia('(display-mode:standalone)').matches || !!navigator.standalone;
  // '1' or '0' once it's been set. Anything else (older values) means not set.
  const on = () => { const m = ls(KEY); return m === '1' || (m !== '0' && inApp); };
  const hasGrades = () => { try { return JSON.parse(ls('mygrades.v1')).classes.length > 0; } catch (e) { return false; } };
  let exempt = /^\/sample\/?$/.test(location.pathname);   // the sample student and sign-in have nothing to hide
  const applies = () => !exempt && on() && hasGrades();
  const fresh = () => !!ss('mygrades.unlocked') && Date.now() - (+ss('mygrades.seen') || 0) < AWAY;   // seen: see app.js

  // ---------- the front page ----------
  const HINT = matchMedia('(pointer:coarse)').matches ? 'Swipe up' : 'Click';
  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
  let box = null, veil = null, clock = null;

  // The check mark draws itself and wipes away left to right, like the logo at the bottom of the home page:
  // it shows from `from` to `to` along its line, and the arrow tip comes and goes last.
  const clamp = n => Math.min(1, Math.max(0, n)), smooth = n => (n = clamp(n), n * n * (3 - 2 * n));
  const mark = { from: 0, to: 0 };
  function paint(el = box) {
    if (!el) return;
    const { from, to } = mark, tick = el.querySelector('.ltick'), len = to - from;
    tick.style.strokeDasharray = `${Math.max(0, len)} 3`; tick.style.strokeDashoffset = -from;
    tick.style.opacity = len > .01 ? 1 : 0;
    el.querySelector('.ltip').style.opacity = smooth((to - .85) / .15) * (1 - smooth((from - .85) / .15));
  }
  // Runs step(0 to 1) over `ms`. A slow frame holds it up instead of making it skip. Returns a way to stop it.
  function run(ms, step, done) {
    let t = 0, last = 0, id = requestAnimationFrame(function f(now) {
      t += Math.min(34, now - (last || now)); last = now;
      const k = ms ? clamp(t / ms) : 1;
      step(k);
      if (k < 1) id = requestAnimationFrame(f); else if (done) done();
    });
    return () => cancelAnimationFrame(id);
  }
  let stopIntro = null, stopWipe = null;
  function intro() {
    if (!box || stopIntro || mark.to === 1) return;
    if (calm) { mark.to = 1; paint(); return; }
    if (document.hidden) return;   // drawn when you come back
    stopIntro = run(900, k => { mark.to = smooth(k); paint(); }, () => { stopIntro = null; });
  }
  function blank() { stopIntro?.(); stopWipe?.(); stopIntro = stopWipe = null; mark.from = mark.to = 0; paint(); }
  // What's behind stays blurred while you swipe, and clears once it opens.
  const BLUR = 28;
  function blur(el, px) { el.style.backdropFilter = el.style.webkitBackdropFilter = px > .1 ? `blur(${px}px)` : 'none'; }
  function draw() {
    if (box) return intro();
    if (!document.body) { document.addEventListener('DOMContentLoaded', () => html.classList.contains('locked') && draw(), { once: true }); return; }
    box = document.createElement('div');
    box.id = 'lock'; box.tabIndex = 0; box.setAttribute('role', 'button'); box.setAttribute('aria-label', 'Open My Grades');
    box.innerHTML = `<div class="ltime"><b></b><span></span></div>
      <div class="lmark"><svg viewBox="0 0 100 100" aria-hidden="true"><rect width="100" height="100" rx="22.5" fill="#1a7bf0"/><g fill="none" stroke="#fff" stroke-width="9.2" stroke-linecap="round" stroke-linejoin="round"><path class="ltick" d="M26.9 51.7 41.2 66 73.1 34" pathLength="1"/><path class="ltip" d="M57.1 34h16v16"/></g></svg>My Grades</div>
      <div class="lhint"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15l7-7 7 7"/></svg><span>${HINT} to open</span></div>`;
    veil = document.createElement('div');
    veil.id = 'lockveil'; veil.setAttribute('aria-hidden', 'true'); blur(veil, BLUR);
    document.body.append(veil, box);
    const tick = () => {
      const d = new Date();
      box.querySelector('b').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
      box.querySelector('.ltime span').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    };
    tick(); clock = setInterval(tick, 5000);
    drag();
    blank(); intro();
  }
  // Follows the finger. Let go past a third of the way, or with a flick, and it opens; otherwise it settles back.
  function drag() {
    const el = box, behind = veil;
    let y0 = null, t0 = 0, dy = 0, moved = false, relock = 0;
    const move = y => { el.style.transform = `translateY(${y}px)`; el.style.setProperty('--p', clamp(-y / innerHeight * 1.6)); };
    const wipe = y => {
      const k = clamp(-y / innerHeight / .42);   // nearly gone by the time letting go would open it
      if (!calm) { mark.from = k; paint(); }
      blur(behind, BLUR - 14 * k);
    };
    const rest = () => {
      el.classList.add('settle'); move(0); setTimeout(() => el.classList.remove('settle'), 450);
      const a = mark.from;
      stopWipe = run(a ? 350 : 0, k => { mark.from = a * (1 - smooth(k)); paint(); }, () => { stopWipe = null; });
      blur(behind, BLUR);
      relock = setTimeout(() => { if (box === el) html.classList.add('locked'); }, 620);   // once it's back down
    };
    el.onpointerdown = e => {
      if (e.button) return;
      y0 = e.clientY; t0 = e.timeStamp; dy = 0; moved = false;
      clearTimeout(relock); stopWipe?.(); stopWipe = null;
      el.setPointerCapture(e.pointerId); el.classList.remove('settle');
      html.classList.remove('locked');   // what's underneath shows as it lifts
    };
    el.onpointermove = e => {
      if (y0 === null) return;
      const d = e.clientY - y0; if (Math.abs(d) > 6) moved = true;
      dy = d < 0 ? d : d * .18;   // pulling down only stretches a little
      move(dy); wipe(dy);
    };
    const end = e => {
      if (y0 === null) return;
      const speed = dy / Math.max(1, e.timeStamp - t0), mouse = e.pointerType === 'mouse';
      y0 = null;
      if (e.type === 'pointerup' && (dy < -innerHeight / 3 || (dy < -40 && speed < -.45) || (mouse && !moved))) return pass();
      rest();
      if (!moved && !mouse) { el.classList.remove('nudge'); void el.offsetWidth; el.classList.add('nudge'); }   // a tap shows which way
    };
    el.onpointerup = el.onpointercancel = end;
    el.onkeydown = e => { if (['Enter', ' ', 'ArrowUp'].includes(e.key)) { e.preventDefault(); pass(); } };
    el.onwheel = e => { if (e.deltaY > 20 && y0 === null) pass(); };
  }
  // Opens: the front page slides the rest of the way up and off.
  function pass() {
    ss('mygrades.unlocked', '1'); ss('mygrades.seen', Date.now());
    html.classList.remove('locked');
    const el = box, behind = veil; if (!el) return;
    stopIntro?.(); stopWipe?.(); stopIntro = stopWipe = null;
    // A click or a key wipes the check mark first; a swipe is already on its way, so the rest goes as it slides.
    const a = mark.from, left = 1 - a, wait = calm || a > .02 ? 0 : 260, full = BLUR - 14 * a;
    if (!calm) run(wait ? 380 : 200 * left, k => { if (box) return; mark.from = a + left * smooth(k); paint(el); });   // box: it's been covered again since
    setTimeout(() => run(calm ? 150 : 420, k => blur(behind, full * (1 - smooth(k))), () => behind.remove()), wait);
    box = veil = null; clearInterval(clock);
    el.style.pointerEvents = 'none';
    const from = getComputedStyle(el).transform;
    const slide = el.animate(calm ? [{ opacity: 1 }, { opacity: 0 }] : [{ transform: from === 'none' ? 'translateY(0)' : from }, { transform: 'translateY(-105%)' }],
      { duration: calm ? 150 : 420, delay: wait, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'forwards' });
    slide.onfinish = slide.oncancel = () => el.remove();
  }
  function uncover() { html.classList.remove('locked'); clearInterval(clock); blank(); box?.remove(); veil?.remove(); box = veil = null; }
  function cover() { html.classList.add('locked'); draw(); }
  const check = () => { if (!applies() || fresh()) uncover(); else { ss('mygrades.unlocked', null); cover(); } };

  // Covered as soon as you leave, so the app switcher doesn't show grades.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); else if (applies()) { blank(); cover(); } });
  check();
  return {
    on, pass,
    exempt(yes) { exempt = yes; check(); },
    set(yes) { ls(KEY, yes ? '1' : '0'); ss('mygrades.unlocked', '1'); ss('mygrades.seen', Date.now()); },
  };
})();
