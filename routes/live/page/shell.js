// The page that stays. Safari lets a page keep the display on only after a touch, and forgets that when the page loads again. So the live
// screen itself (screen.html, live.js) sits in a frame, where it can load a new version of itself at any time, and this page, which never
// reloads, holds the lock. Keep it small: a change here only reaches a screen when somebody opens it again.
(() => {
  'use strict';
  const nobody = () => {};
  let lock = null, asking = false, state = 'asking', heard = nobody;
  // While the frame loads again its old listener may be gone; that must not look like a refused lock
  const tell = (s) => { if (s !== state) { state = s; try { heard(s); } catch (e) { heard = nobody; } } };
  // The system may take the lock back at any time (power saving, a system panel), so it is asked for again: when it goes, every half minute,
  // when the screen is looked at again, and at any touch (a touch in the frame counts for this page too).
  async function awake() {
    if (!navigator.wakeLock) return tell('unsupported');
    if (asking || (lock && !lock.released) || document.visibilityState !== 'visible') return;
    asking = true;
    try {
      const got = await navigator.wakeLock.request('screen');
      lock = got;
      const gone = () => { if (lock !== got) return; lock = null; tell('released'); if (document.visibilityState === 'visible') setTimeout(awake, 1000); };
      got.addEventListener('release', gone);
      if (got.released) gone(); else tell('on');
    } catch (e) { tell(`refused:${String(e.name).replace(/[^A-Za-z]/g, '').slice(0, 30)}`); } finally { asking = false; }
  }
  function touched(full) {
    awake();
    const page = document.documentElement;
    if (full && !document.fullscreenElement && page.requestFullscreen) page.requestFullscreen().catch(() => {});
  }
  // For the screen in the frame: `watch` gives how it stands now and on every change; `token` is asked for here, so it is not in the frame's address
  window.liveShell = { touched, token: () => location.hash.slice(1), watch: (fn) => { heard = fn; fn(state); } };

  const frame = document.createElement('iframe');
  frame.title = 'Live screen';
  frame.src = 'screen.html';
  document.body.append(frame);
  addEventListener('hashchange', () => { heard = nobody; frame.remove(); document.body.append(frame); }); // put back, it loads anew
  document.addEventListener('visibilitychange', awake);
  setInterval(awake, 30000);
  awake();
})();
