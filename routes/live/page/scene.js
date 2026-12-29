// What the map and the transit view of a live screen share (map.js, transit.js): who is there and what each does, the queue of what was called, two
// canvases in the host, the clock, the strip and the frames. window.liveScene(view) gives a view its own scene:
//   show(host, data, page)  the view is put into the host, with the page's data; page is what live.js shares (mapTools there)
//   update(data)            the page's data changed, or its size did
//   hide()                  it is taken away: no frame or timer is left
// The view: take(data) keeps its own part and gives the moves in it (null: nothing new), go(actor, item, ms) sets one on its way, look(ms) before
// it is decided whether to draw, paint(dt, ms) draws and says whether something moves, leave(), and, only where needed: mark() what else the picture
// depends on, shown() when it is put into the host, taken() after an update, light(..) for its own way to light up a place, hold(ms) true while nobody may set out, still() ends all motion.
window.liveScene = (view) => {
  'use strict';
  const INK = '#f1f0ec', DARK = '#15130e', BG = '#0d0d0f', FONT = 'Geist, system-ui, sans-serif';
  const RINGS_MAX = 24, RING_MS = 800, STRIP_MAX = 6, SMALL = 0.75, MINIS_MAX = 3, MINI_W = 28;
  const cl = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const parts = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const mix = (a, b, t) => { const [p, q] = [parts(a), parts(b)]; return `#${p.map((v, i) => Math.round(v * (1 - t) + q[i] * t).toString(16).padStart(2, '0')).join('')}`; };
  const fade = (h, a) => h + Math.round(cl(a) * 255).toString(16).padStart(2, '0');
  const agentsFirst = (a, b) => Boolean(a.helper) - Boolean(b.helper);
  const circle = (g, x, y, r) => { g.beginPath(); g.arc(x, y, Math.max(0, r), 0, 7); };

  // Who stands or walks on the map: the agents, and their helpers that have a place, each as one of its own. Everything that draws reads only this list.
  // { key: of the agent or the id of the helper, helper: only of a helper, minis: the faces of its helpers in the strip, colour, state..: how the face looks (live.js, settleFace), item: where it is, home: where the hub says it is, at: that place,
  //   x, y, vx, vy, tx, ty: on the map, seat: which place beside the item, trail, seen: where it was lately, size: 0 to 1 }
  // page, host, data: null while it is not shown. L and T: the contexts of the canvases low and top; W, H, K: their size; free: what is not covered
  const S = { focus: null, page: null, host: null, data: null, low: null, top: null, L: null, T: null, W: 0, H: 0, K: 1, dirty: false, lowDirty: false, shows: 0, items: new Map(), spots: [], actors: [], rings: [], heat: new Map(), free: { x: 0, y: 0, w: 1, h: 1 }, strip: null, resting: false };
  let known = null, waiting = [], beat = 0, frame = 0, frameAt = 0, painted = 0, picture = '', minute = 0;
  const widths = new Map();

  /* ---------- what the hub says ---------- */
  function show(on, d, tools) {
    hide();
    S.shows++;
    S.page = tools; S.host = on;
    [S.low, S.top] = ['map-canvas', 'map-canvas'].map((c) => { const e = document.createElement('canvas'); e.className = c; S.host.append(e); return e; });
    S.L = S.low.getContext('2d'); S.T = S.top.getContext('2d');
    document.addEventListener('visibilitychange', seenAgain);
    S.page.calm.addEventListener('change', redraw);
    if (view.shown) view.shown();
    const mine = S.shows;
    if (document.fonts) Promise.all([500, 600].map((w) => document.fonts.load(`${w} 16px Geist`))).then(() => { if (S.host && mine === S.shows) { widths.clear(); redraw(); } }, () => {});
    update(d);
  }
  function hide() {
    if (!S.host) return;
    clearTimeout(beat); cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', seenAgain);
    S.page.calm.removeEventListener('change', redraw);
    for (const a of S.actors) clearTimeout(a.said.later), clearTimeout(a.said.step && a.said.step.later);
    for (const c of [S.low, S.top]) { c.width = c.height = 0; c.remove(); } // gives the memory back at once
    Object.assign(S, { low: null, top: null, L: null, T: null, host: null, page: null, data: null, strip: null, actors: [], rings: [], items: new Map(), heat: new Map() });
    beat = frame = frameAt = 0; picture = ''; known = null; waiting = []; widths.clear();
    view.leave();
  }
  const redraw = () => { S.dirty = S.lowDirty = true; stir(); };
  // What was called while nobody could see it is not played afterwards
  function seenAgain() { known = null; waiting = []; S.rings = []; frameAt = 0; for (const a of S.actors) a.trail = []; if (view.still) view.still(); if (!document.hidden) redraw(); }

  function update(d) {
    if (!S.host) return;
    S.data = d;
    measure();
    const moves = view.take(d);
    if (moves) for (const id of S.heat.keys()) if (!S.items.has(id)) S.heat.delete(id);
    crew();
    if (moves && !document.hidden) {
      const heard = S.page.fresh(moves, known);
      if (known && !S.page.calm.matches) waiting.push(...heard.moves);
      known = heard.known;
    }
    if (view.taken) view.taken();
    // The page draws often (every step of anyone, and every 20 seconds); only another picture is worth a frame
    const now_ = JSON.stringify([S.W, S.H, S.K, S.free, S.items.size && [...S.items.values()], view.mark && view.mark(), S.actors.map((a) => [a.key, a.colour, a.name, a.words, a.item, a.asleep, a.minis && a.minis.map((m) => m.helper.id)]), Math.floor(S.page.now() / 60000)]);
    if (now_ !== picture) { picture = now_; S.dirty = true; }
    stir();
  }
  // The agents that work now, each on the thing it touched last, and their helpers, each where it works
  function crew() {
    const home = new Map(), helpers = [];
    for (const x of S.items.values()) for (const h of x.helpers || []) helpers.push([h, x]);
    for (const x of S.items.values()) for (const k of x.agents) if (!home.has(k) || x.at > home.get(k).at) home.set(k, x);
    const keys = new Set();
    const actor = (key, h, is) => {
      keys.add(key);
      let a = S.actors.find((x) => x.key === key);
      if (!a) { a = { key, alone: true, state: null, since: 0, flash: null, item: null, home: null, at: null, spot: 0, x: null, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, came: 0, trail: [], seen: [], size: 0, said: {} }; S.actors.push(a); }
      Object.assign(a, is, { gone: false, home: h ? h.id : null });
      if (!a.item && h) view.go(a, h.id, performance.now()); // the first time, or its first thing
      const here = S.items.get(a.item);
      if (here) a.at = { x: here.x, y: here.y, area: here.area };
      else if (a.item && h) view.go(a, h.id, performance.now());
      return a;
    };
    S.data.working.slice(0, STRIP_MAX).forEach((w, order) => {
      const colour = S.page.hue(w.colour), a = actor(w.key, home.get(w.key), { name: w.name, colour, asleep: S.page.asleep(w), order }), had = a.minis || [];
      a.words = S.page.says(a.said, w);
      a.minis = S.page.helpers(w).slice(0, MINIS_MAX).map((helper) => Object.assign(had.find((m) => m.helper.id === helper.id) || { state: null, since: 0, flash: null }, { helper }));
      for (const [helper, x] of helpers) if (helper.key === w.key) actor(helper.id, x, { helper, colour, asleep: false, order });
    });
    for (const a of S.actors) if (!keys.has(a.key)) a.gone = true;
    const taken = new Set(S.actors.filter((a) => !a.at && a.spot).map((a) => a.spot));
    for (const a of S.actors) if (!a.at && !a.spot) { a.spot = 1; while (taken.has(a.spot)) a.spot++; taken.add(a.spot); }
  }

  /* ---------- the stage: its size, the strip, what is free ---------- */
  function measure() {
    [S.W, S.H] = [S.host.clientWidth, S.host.clientHeight];
    S.K = S.page.zoom() * Math.min(2, devicePixelRatio || 1);
    const [w, h] = [Math.round(S.W * S.K), Math.round(S.H * S.K)];
    if (S.top.width !== w || S.top.height !== h) { for (const c of [S.low, S.top]) { c.width = w; c.height = h; } S.dirty = S.lowDirty = true; }
    // Something waits for him or is shown: the camera and the strip take the larger part beside it
    const over = S.page.cover();
    let [x, y, r, b] = [0, 0, S.W, S.H];
    if (over) { const right = (S.W - over[0] - over[2]) * S.H, below = (S.H - over[1] - over[3]) * S.W; if (right > below) x = over[0] + over[2]; else y = over[1] + over[3]; }
    const n = Math.min(STRIP_MAX, S.data.working.length), room = r - x - 40;
    let cols = Math.max(1, Math.min(n, Math.floor((room + 10) / 260)));
    if (n > cols) cols = Math.ceil(n / Math.ceil(n / cols)); // rows of the same length
    const rows = n ? Math.ceil(n / cols) : 0, rowH = rows > 1 ? 56 : 66;
    S.strip = { x: x + 20, y: b - Math.max(34, 30 / S.page.zoom()) - rows * (rowH + 8) + 8, w: Math.min(560, (room - 10 * (cols - 1)) / cols), h: rowH, cols };
    S.free = { x, y, w: r - x, h: (n ? S.strip.y - 6 : b - 16) - y, clock: !over };
  }

  /* ---------- the agents ---------- */
  const light = (a, m, ms, ring) => {
    if (!S.items.has(m.item)) return;
    S.heat.set(m.item, a.colour);
    if (!ring || m.quiet || S.page.calm.matches) return;
    S.rings.push({ item: m.item, colour: a.colour, change: m.change, from: ms + (ms - a.came < S.page.STAY_MS ? 160 : 0) });
    if (S.rings.length > RINGS_MAX) S.rings.shift();
  };
  // Every call is visited in its order, as in the boxes; the oldest of too many only light up. True while something is still to come.
  function roam(ms) {
    if (view.hold && view.hold(ms)) return Infinity; // the frames of who is under way go on
    const at = S.page.now(), played = new Set();
    let next = Infinity;
    for (const a of S.actors) {
      const mine = waiting.filter((m) => S.page.whose(m) === a.key), due = mine.filter((m) => m.due <= at);
      for (const m of due.splice(0, Math.max(0, due.length - S.page.WAIT_MAX))) { played.add(m); (view.light || light)(a, m, ms, false); S.dirty = true; }
      for (const m of due) {
        if (m.item !== a.item && S.items.has(m.item)) { if (ms - a.came < S.page.STAY_MS) { next = Math.min(next, S.page.STAY_MS - (ms - a.came)); break; } view.go(a, m.item, ms); }
        played.add(m); S.dirty = true;
        if (!m.kind) S.page.hubCall(a, { ...m, tool: !m.item });
        (view.light || light)(a, m, ms, true);
      }
      const left = mine.filter((m) => !played.has(m));
      for (const m of left) next = Math.min(next, Math.max(0, m.due - at));
      if (!left.length && a.home && a.item !== a.home && S.items.has(a.home)) { if (ms - a.came >= S.page.STAY_MS) { view.go(a, a.home, ms); S.dirty = true; } else next = Math.min(next, S.page.STAY_MS - (ms - a.came)); }
    }
    waiting = waiting.filter((m) => !played.has(m) && (m.due > at || S.actors.some((a) => a.key === S.page.whose(m))));
    return next;
  }
  // Who came grows, who left shrinks and is gone; true while someone does
  function sizes(dt) {
    let moving = false;
    for (const a of S.actors) {
      const to = a.gone ? 0 : 1;
      a.size = S.page.calm.matches ? to : a.size + cl(to - a.size, -dt * 3.5, dt * 3.5);
      if (a.size !== to) moving = true;
    }
    if (S.actors.some((a) => a.gone && a.size <= 0)) S.actors = S.actors.filter((a) => !(a.gone && a.size <= 0));
    return moving;
  }

  /* ---------- names ---------- */
  const font = (g, px, weight) => { g.font = `${weight} ${px}px ${FONT}`; };
  function wide(text, px, weight) {
    const key = `${px} ${weight} ${text}`;
    if (!widths.has(key)) { if (widths.size > 600) widths.clear(); font(S.T, px, weight); widths.set(key, S.T.measureText(text).width); }
    return widths.get(key);
  }
  function clip(text, px, weight, most) {
    if (wide(text, px, weight) <= most) return text;
    let [a, b] = [1, text.length];
    while (a < b) { const m = Math.ceil((a + b) / 2); if (wide(`${text.slice(0, m).trimEnd()}…`, px, weight) <= most) a = m; else b = m - 1; }
    return `${text.slice(0, a).trimEnd()}…`;
  }

  /* ---------- drawing ---------- */
  const drawFace = (g, a, x, y, r, colour, ground, rim, look, ms) => liveFaces.draw(g, { x, y, r, colour, ground, rim, look, state: a.state || 'awake', ...(S.page.calm.matches ? { t: liveFaces.still(a.state || 'awake') } : S.page.faceTime(a, ms)), shape: a.helper && 'square' });
  function drawClock(g) {
    if (!S.free.clock) return;
    font(g, 38, 600);
    g.fillStyle = INK; g.letterSpacing = '-1px'; g.fillText(S.page.clock(), 28, 56); g.letterSpacing = '0px';
  }
  const inStrip = () => S.actors.filter((a) => !a.gone && !a.helper).sort((a, b) => a.order - b.order);
  const stripBox = (i) => ({ x: S.strip.x + (i % S.strip.cols) * (S.strip.w + 10), y: S.strip.y + Math.floor(i / S.strip.cols) * (S.strip.h + 8) });
  // The agent whose box in the strip lies there, or null
  const stripAt = (x, y) => (S.strip && inStrip().find((a, i) => { const b = stripBox(i); return x >= b.x && x <= b.x + S.strip.w && y >= b.y - 4 && y <= b.y + S.strip.h + 4; })) || null;
  // Who works, and what each does: the same words as on its tile. The one the view is held on (S.focus) has a line around it. At the right end its helpers, as many as leave room for the words
  function drawStrip(g, ms) {
    if (!S.data.working.length) return;
    const shade = g.createLinearGradient(0, S.strip.y - 44, 0, S.strip.y - 4); // the map ends softly above it
    shade.addColorStop(0, fade(BG, 0)); shade.addColorStop(1, fade(BG, 0.94));
    g.fillStyle = shade; g.fillRect(0, S.strip.y - 44, S.W, S.H);
    inStrip().forEach((a, i) => {
      const { w, h } = S.strip, { x, y } = stripBox(i), r = h > 60 ? 17 : 15;
      const ground = a.asleep ? mix('#14110f', a.colour, 0.24) : a.colour, ink = a.asleep ? '#d9cfc9' : DARK;
      const minis = a.minis.slice(0, Math.max(1, Math.floor((w - 220) / MINI_W))), room = w - 82 - (minis.length && minis.length * MINI_W + 8);
      g.save();
      g.beginPath(); g.roundRect(x, y, w, h, 22); g.fillStyle = ground; g.fill();
      g.clip(); // what a face holds stays in its box
      drawFace(g, a, x + 37, y + h / 2, r, ink, ground, 0, [0, 0], ms);
      minis.forEach((m, n) => drawFace(g, m, x + w - 24 - (minis.length - 1 - n) * MINI_W, y + h / 2, 9.5, ink, ground, 0, [0, 0], ms));
      font(g, 18, 600); g.fillStyle = ink; g.fillText(clip(a.name, 18, 600, room), x + 68, y + h / 2 - 4);
      font(g, 15, 500); g.fillStyle = fade(ink, 0.78); g.fillText(clip(a.words, 15, 500, room), x + 68, y + h / 2 + 16);
      g.restore();
      if (S.focus === a.key) { g.beginPath(); g.roundRect(x - 3.5, y - 3.5, w + 7, h + 7, 25); g.lineWidth = 3; g.strokeStyle = INK; g.stroke(); }
    });
  }

  /* ---------- time ---------- */
  // Asks for the next look. Looking costs next to nothing; a frame is drawn only when the picture would be another one.
  function stir(wait = 0) {
    clearTimeout(beat);
    if (S.host && !frame) beat = setTimeout(look, wait);
  }
  function look() {
    if (!S.host || frame || document.hidden || S.page.covered()) { frameAt = 0; return; }
    const ms = performance.now();
    let wait = roam(ms), moving = frameAt > 0;
    view.look(ms);
    for (const a of S.actors) {
      if (a.gone) { moving = true; continue; }
      const turned = a.turning;
      a.turning = false;
      for (const f of [a, ...(a.minis || [])]) {
        const before = `${f.state} ${f.since}`;
        wait = Math.min(wait, S.page.settle(f, ms));
        const next = S.page.calm.matches ? Infinity : liveFaces.next(f.state, S.page.faceTime(f, ms).t);
        if (before !== `${f.state} ${f.since}`) S.dirty = true;
        if (!next) a.turning = true;
        wait = Math.min(wait, next * 1000);
      }
      if (a.turning || turned) S.dirty = true; // it comes to rest: the last picture is drawn once more
      for (const s of a.seen) wait = Math.min(wait, view.SEEN_MS - (ms - s.ms) + 20);
    }
    const m = Math.floor(S.page.now() / 60000);
    if (m !== minute) { minute = m; S.dirty = true; }
    wait = Math.min(wait, (m + 1) * 60000 - S.page.now() + 50);
    if (S.dirty || moving || S.lowDirty) frame = requestAnimationFrame(paint); else stir(Math.max(10, wait));
  }
  function paint() {
    const ms = performance.now(); // not the time of the frame: that may lie before the start of a state set in look
    frame = 0;
    if (!S.host || document.hidden) { frameAt = 0; return; }
    if (view.ready && !view.ready()) { stir(); return; }
    const dt = frameAt ? Math.min(0.1, (ms - frameAt) / 1000) : 1 / 30;
    S.dirty = false; painted = ms;
    const moving = view.paint(dt, ms) || S.rings.length > 0;
    frameAt = moving ? ms : 0;
    // As the faces in the tiles: about 30 times a second
    stir(moving || S.actors.some((a) => a.turning) ? Math.max(0, S.page.BEAT_MS - (performance.now() - painted)) : 0);
  }
  return { S, INK, BG, RING_MS, STRIP_MAX, SMALL, cl, mix, fade, font, wide, clip, circle, agentsFirst, sizes, crew, redraw, drawFace, drawClock, drawStrip, stripAt, show, update, hide };
};
