// Loads the race game (race.js, about 80 KB) on first use, not at app start (Sub PRD F-05, D-23).
// race.js is a classic script that sets window.Game; the loader takes it and puts back whatever
// window.Game was before, so nothing else on the page sees a second Game.
let promise = null;

export function load(version) {
  if (promise) return promise;
  promise = new Promise((ok, fail) => {
    const prev = window.Game, had = 'Game' in window;
    const el = document.createElement('script');
    el.src = 'race.js' + (version && version !== 'dev' ? '?v=' + encodeURIComponent(version) : '');
    el.onload = () => {
      const g = window.Game;
      if (had) window.Game = prev; else delete window.Game;
      if (g && g !== prev && typeof g.start === 'function') ok(g); else { promise = null; fail(new Error('race game missing')); }
    };
    el.onerror = () => { promise = null; el.remove(); fail(new Error('race.js not loaded')); };
    document.head.appendChild(el);
  });
  return promise;
}

// The installed Android app may turn to landscape only by request (F-05, D-21); browsers and
// iOS refuse, the turn prompt covers that case.
export function lockLandscape() {
  try { const p = screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape'); if (p && p.catch) p.catch(() => {}); } catch (e) { /* not supported */ }
}
export function unlock() {
  try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) { /* not supported */ }
}
