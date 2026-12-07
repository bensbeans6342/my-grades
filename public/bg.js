// The slow-moving gradient behind the dashboard and the bell schedule. Its position comes from the
// clock, so both pages (and any number of open tabs) always show the same moment of it.
(() => {
  const css = document.createElement('style');
  css.textContent = `
:root{--g1:#d3e5ff;--g2:#e9defc;--g3:#d6f3ea;--g4:#fdeadf}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--g1:#0e3468;--g2:#341c62;--g3:#083f3a;--g4:#40201f}}
:root[data-theme=dark]{--g1:#0e3468;--g2:#341c62;--g3:#083f3a;--g4:#40201f}
html{background:var(--bg)}
body{background:transparent!important}
.layout>aside{background:color-mix(in srgb,var(--side) 62%,transparent)}
#bg{position:fixed;inset:0;z-index:-1;overflow:hidden;pointer-events:none}
#bg i{position:absolute;width:110vmax;height:110vmax;border-radius:50%;will-change:transform;animation:bg1 32s linear infinite}
#bg i:nth-child(1){left:-42vmax;top:-58vmax;background:radial-gradient(closest-side,var(--g1),transparent)}
#bg i:nth-child(2){right:-38vmax;top:-48vmax;background:radial-gradient(closest-side,var(--g2),transparent);animation:bg2 40s linear infinite}
#bg i:nth-child(3){right:-30vmax;bottom:-58vmax;background:radial-gradient(closest-side,var(--g3),transparent);animation:bg1 48s linear infinite reverse}
#bg i:nth-child(4){left:-35vmax;bottom:-58vmax;background:radial-gradient(closest-side,var(--g4),transparent);animation:bg2 36s linear infinite reverse}
@keyframes bg1{from{transform:rotate(0) translateX(17vmax)}to{transform:rotate(360deg) translateX(17vmax)}}
@keyframes bg2{from{transform:rotate(360deg) translateX(15vmax)}to{transform:rotate(0) translateX(15vmax)}}
@media (prefers-reduced-motion:reduce){#bg i{animation:none!important}}
@media (prefers-contrast:more),print{#bg{display:none}}`;
  document.head.append(css);
  const bg = document.createElement('div');
  bg.id = 'bg'; bg.setAttribute('aria-hidden', 'true'); bg.innerHTML = '<i></i><i></i><i></i><i></i>';
  document.body.prepend(bg);

  function sync() {
    const t = document.timeline.currentTime;
    for (const el of bg.children) for (const a of el.getAnimations()) a.startTime = t - Date.now() % a.effect.getTiming().duration;
  }
  sync();
  addEventListener('pageshow', sync);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
})();
