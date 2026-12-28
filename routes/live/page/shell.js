// The page that stays. Safari lets a page keep the display on only after a touch, and forgets that when the page loads again. So the live
// screen itself (screen.html, live.js) sits in a frame, where it can load a new version of itself at any time, and this page, which never
// reloads, holds the lock. Keep it small: a change here only reaches a screen when somebody opens it again.
(() => {
  'use strict';
  let lock = null, asking = false, state = 'asking', heard = () => {};
  const tell = (s) => { if (s !== state) { state = s; heard(s); } };
  // The system may take the lock back at any time (power saving, a system panel), so it is asked for again: when it goes, every half minute,
  // when the screen is looked at again, and at any touch (a touch in the frame counts for this page too).
  async function awake() {
    if (!navigator.wakeLock) return tell('unsupported');
    if (asking || (lock && !lock.released) || document.visibilityState !== 'visible') return;
    asking = true;
    try {
      const got = await navigator.wakeLock.request('screen');
      lock = got;
      got.addEventListener('release', () => { if (lock !== got) return; lock = null; if (document.visibilityState === 'visible') { tell('released'); setTimeout(awake, 1000); } });
      tell('on');
    } catch (e) { tell(`refused:${String(e.name).replace(/[^A-Za-z]/g, '').slice(0, 30)}`); } finally { asking = false; }
  }
  function touched(full) {
    awake();
    const page = document.documentElement;
    if (full && !document.fullscreenElement && page.requestFullscreen) page.requestFullscreen().catch(() => {});
  }
  // For the screen in the frame: `watch` gives how it stands now and on every change
  window.liveShell = { touched, watch: (fn) => { heard = fn; fn(state); } };

  const frame = document.createElement('iframe');
  frame.title = 'Live screen';
  const open = () => { frame.src = `screen.html${location.hash}`; };
  open();
  document.body.append(frame);
  addEventListener('hashchange', () => { frame.remove(); open(); document.body.append(frame); });
  document.addEventListener('visibilitychange', awake);
  setInterval(awake, 30000);
  awake();
})();
