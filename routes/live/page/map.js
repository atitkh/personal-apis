// The map view of a live screen (live.js shows it when a screen's view is "map"). The page owns the host element and the
// things that wait for him or are shown; this file draws only what is inside the host. It exposes window.liveMap:
//   show(host, data)  the map is put into the host, with the page's data
//   update(data)      the page's data changed; called once for every new answer while the map shows
//   hide()            the map is taken away; it draws nothing and runs no animation until it is shown again
(() => {
  'use strict';
  let canvas = null, shown = null;
  function show(host, data) {
    hide();
    shown = host;
    canvas = document.createElement('div');
    canvas.className = 'map-canvas';
    canvas.textContent = 'Map';
    host.append(canvas);
    update(data);
  }
  // Nothing is drawn here yet: the map comes in a later part
  function update() {}
  function hide() {
    if (canvas) canvas.remove();
    canvas = null;
    shown = null;
  }
  window.liveMap = { show, update, hide };
})();
