// The map view of a live screen (live.js shows it when a screen's view is "map"). The page owns the host element and the
// things that wait for him or are shown; this file draws only what is inside the host. It exposes window.liveMap:
//   show(host, data, page)  the map is put into the host, with the page's data; page is what live.js shares (mapTools there)
//   update(data)            the page's data changed, or its size did
//   hide()                  the map is taken away: no frame, timer or question to the hub is left
// Two canvases lie on each other: below the places, painted again only when the camera moves; above it what lives.
// Places are in the units of the hub's map ("world"); names, faces and lines are measured on the stage, so they keep their size.
(() => {
  'use strict';
  const INK = '#f1f0ec', DARK = '#15130e', BG = '#0d0d0f', FONT = 'Geist, system-ui, sans-serif';
  const HOUR = 3600000, RECENT_MS = 10 * 60000, SEEN_MS = 20000, TRAIL_MS = 2600, RING_MS = 800;
  const CLOSEST = 2.7, NAMES_FROM = 1.45, MARGIN = 40, RINGS_MAX = 24, TRAIL_MAX = 90, SEEN_MAX = 8, STRIP_MAX = 6, SMALL = 0.75, MINIS_MAX = 3, MINI_W = 28;
  const DOT_R = [0, 1.7, 2.4, 3.5], PAD = { x: 100, top: 84, bottom: 40 };
  const cl = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const parts = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const mix = (a, b, t) => { const [p, q] = [parts(a), parts(b)]; return `#${p.map((v, i) => Math.round(v * (1 - t) + q[i] * t).toString(16).padStart(2, '0')).join('')}`; };
  const fade = (h, a) => h + Math.round(cl(a) * 255).toString(16).padStart(2, '0');
  const meets = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

  let page = null, host = null, data = null; // null while the map is not shown
  let low = null, top = null, L = null, T = null; // the canvases and their contexts
  let W = 0, H = 0, K = 1, beat = 0, frame = 0, frameAt = 0, painted = 0;
  let dirty = false, lowDirty = false, picture = '', minute = 0;
  // Kept when he swipes away, so that coming back asks the hub nothing: { rev, areas, dots, bounds }, for what this screen may see
  let places = null, sees = '', asking = false, askAt = 0, askTimer = 0, misses = 0, shows = 0;
  let items = new Map(), links = [], glow = [], spots = [];
  // Who stands or walks on the map: the agents, and their helpers that have a place, each as one of its own. Everything that draws reads only this list.
  // { key: of the agent or the id of the helper, helper: only of a helper, minis: the faces of its helpers in the strip, colour, state..: how the face looks (live.js, settleFace), item: where it is, home: where the hub says it is, at: that place,
  //   x, y, vx, vy, tx, ty: on the map, seat: which place beside the item, trail, seen: where it was lately, size: 0 to 1 }
  let actors = [], known = null, waiting = [], rings = [], heat = new Map();
  let cam = null, goal = null, free = { x: 0, y: 0, w: 1, h: 1 }, strip = null, resting = false, far = false;
  let labels = new Map(), widths = new Map();

  /* ---------- what the hub says ---------- */
  function show(on, d, tools) {
    hide();
    shows++;
    page = tools; host = on;
    [low, top] = ['map-canvas', 'map-canvas'].map((c) => { const e = document.createElement('canvas'); e.className = c; host.append(e); return e; });
    L = low.getContext('2d'); T = top.getContext('2d');
    document.addEventListener('visibilitychange', seenAgain);
    page.calm.addEventListener('change', redraw);
    const mine = shows;
    if (document.fonts) Promise.all([500, 600].map((w) => document.fonts.load(`${w} 16px Geist`))).then(() => { if (host && mine === shows) { widths.clear(); redraw(); } }, () => {});
    update(d);
  }
  function hide() {
    if (!host) return;
    clearTimeout(beat); clearTimeout(askTimer); cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', seenAgain);
    page.calm.removeEventListener('change', redraw);
    for (const a of actors) clearTimeout(a.said.later), clearTimeout(a.said.step && a.said.step.later);
    for (const c of [low, top]) { c.width = c.height = 0; c.remove(); } // gives the memory back at once
    low = top = L = T = host = page = data = cam = goal = strip = null;
    beat = frame = frameAt = askTimer = 0; picture = '';
    actors = []; known = null; waiting = []; rings = []; links = []; glow = glow.map(() => 0);
    items = new Map(); heat = new Map(); labels = new Map(); widths = new Map();
    asking = far = false; misses = 0; askAt = 0;
  }
  const redraw = () => { dirty = lowDirty = true; stir(); };
  // What was called while nobody could see it is not played afterwards
  function seenAgain() { known = null; waiting = []; rings = []; frameAt = 0; for (const a of actors) a.trail = []; if (!document.hidden) redraw(); }

  // The places are asked for once, and again when the hub says that there are others. Until they are here the old picture stays.
  async function askPlaces() {
    clearTimeout(askTimer); askTimer = 0;
    if (asking || !host || document.hidden || (places && (!data.map || data.map.rev === places.rev))) return;
    const left = askAt - Date.now();
    if (left > 0) { askTimer = setTimeout(askPlaces, left); return; }
    const mine = shows;
    asking = true;
    let got = null;
    try { got = await page.call('places'); } catch (e) { /* asked again below */ }
    if (mine !== shows || !host) return;
    asking = false;
    misses = got && got.areas ? 0 : misses + 1;
    askAt = Date.now() + (misses ? Math.min(60000, 4000 * 2 ** (misses - 1)) : 10000);
    if (!misses) {
      if (!places) cam = null; // the first picture is simply there
      places = got; glow = got.areas.map(() => 0); labels = new Map(); spots = standing();
      redraw();
    }
    askPlaces();
  }
  // Free places beside the projects, for who is nowhere yet
  function standing() {
    const all = places.areas, of = all.filter((a) => a.kind === 'project'), some = of.length ? of : all, out = [];
    const mid = (k) => some.reduce((n, a) => n + a[k] * a.r, 0) / (some.reduce((n, a) => n + a.r, 0) || 1), cx = some.length ? mid('x') : 590, cy = some.length ? mid('y') : 370;
    for (let i = 0; i < 6000 && out.length < STRIP_MAX; i++) {
      const d = 6 * Math.sqrt(i), g = i * Math.PI * (3 - Math.sqrt(5)), x = cx + d * Math.cos(g), y = cy + d * Math.sin(g);
      if (all.every((a) => Math.hypot(a.x - x, a.y - y) > a.r + 24) && out.every((o) => Math.hypot(o.x - x, o.y - y) > 60)) out.push({ x, y });
    }
    return out;
  }

  function update(d) {
    if (!host) return;
    data = d;
    const s = JSON.stringify(d.screen && d.screen.sees);
    if (s !== sees) { if (sees) { places = null; labels = new Map(); askAt = 0; } sees = s; }
    measure();
    if (d.map) { // without it (it failed, or a swipe is just being saved) everything stays where it was
      items = new Map(d.map.items.map((x) => [x.id, x]));
      links = d.map.links || [];
      for (const id of heat.keys()) if (!items.has(id)) heat.delete(id);
    }
    crew();
    if (d.map && !document.hidden) {
      const heard = page.fresh(d.map.moves || [], known);
      if (known && !page.calm.matches) waiting.push(...heard.moves);
      known = heard.known;
    }
    askPlaces();
    // The page draws often (every step of anyone, and every 20 seconds); only another picture is worth a frame
    const now_ = JSON.stringify([W, H, K, free, items.size && [...items.values()], links, actors.map((a) => [a.key, a.colour, a.name, a.words, a.item, a.asleep, a.minis && a.minis.map((m) => m.helper.id)]), Math.floor(page.now() / 60000)]);
    if (now_ !== picture) { picture = now_; dirty = true; }
    stir();
  }
  // The agents that work now, each on the thing it touched last, and their helpers, each where it works
  function crew() {
    const home = new Map(), helpers = [];
    for (const x of items.values()) for (const h of x.helpers || []) helpers.push([h, x]);
    for (const x of items.values()) for (const k of x.agents) if (!home.has(k) || x.at > home.get(k).at) home.set(k, x);
    const keys = new Set();
    const actor = (key, h, is) => {
      keys.add(key);
      let a = actors.find((x) => x.key === key);
      if (!a) { a = { key, alone: true, state: null, since: 0, flash: null, item: null, home: null, at: null, spot: 0, x: null, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, came: 0, trail: [], seen: [], size: 0, said: {} }; actors.push(a); }
      Object.assign(a, is, { gone: false, home: h ? h.id : null });
      if (!a.item && h) go(a, h.id, performance.now()); // the first time, or its first thing
      const here = items.get(a.item);
      if (here) a.at = { x: here.x, y: here.y, area: here.area };
      else if (a.item && h) go(a, h.id, performance.now());
      return a;
    };
    data.working.slice(0, STRIP_MAX).forEach((w, order) => {
      const colour = page.hue(w.colour), a = actor(w.key, home.get(w.key), { name: w.name, colour, asleep: page.asleep(w), order }), had = a.minis || [];
      a.words = page.says(a.said, w);
      a.minis = page.helpers(w).slice(0, MINIS_MAX).map((helper) => Object.assign(had.find((m) => m.helper.id === helper.id) || { state: null, since: 0, flash: null }, { helper }));
      for (const [helper, x] of helpers) if (helper.key === w.key) actor(helper.id, x, { helper, colour, asleep: false, order });
    });
    for (const a of actors) if (!keys.has(a.key)) a.gone = true;
    const taken = new Set(actors.filter((a) => !a.at && a.spot).map((a) => a.spot));
    for (const a of actors) if (!a.at && !a.spot) { a.spot = 1; while (taken.has(a.spot)) a.spot++; taken.add(a.spot); }
  }
  const placeOf = (a) => a.at || spots[(a.spot - 1) % (spots.length || 1)] || { x: 590, y: 370 };

  /* ---------- the stage: its size, the strip, what is free for the camera ---------- */
  function measure() {
    [W, H] = [host.clientWidth, host.clientHeight];
    K = page.zoom() * Math.min(2, devicePixelRatio || 1);
    const [w, h] = [Math.round(W * K), Math.round(H * K)];
    if (top.width !== w || top.height !== h) { for (const c of [low, top]) { c.width = w; c.height = h; } dirty = lowDirty = true; }
    // Something waits for him or is shown: the camera and the strip take the larger part beside it
    const over = page.cover();
    let [x, y, r, b] = [0, 0, W, H];
    if (over) { const right = (W - over[0] - over[2]) * H, below = (H - over[1] - over[3]) * W; if (right > below) x = over[0] + over[2]; else y = over[1] + over[3]; }
    const n = Math.min(STRIP_MAX, data.working.length), room = r - x - 40;
    let cols = Math.max(1, Math.min(n, Math.floor((room + 10) / 260)));
    if (n > cols) cols = Math.ceil(n / Math.ceil(n / cols)); // rows of the same length
    const rows = n ? Math.ceil(n / cols) : 0, rowH = rows > 1 ? 56 : 66;
    strip = { x: x + 20, y: b - Math.max(34, 30 / page.zoom()) - rows * (rowH + 8) + 8, w: Math.min(560, (room - 10 * (cols - 1)) / cols), h: rowH, cols };
    free = { x, y, w: r - x, h: (n ? strip.y - 6 : b - 16) - y, clock: !over };
  }

  /* ---------- the camera ---------- */
  const X = (x) => free.x + free.w / 2 + (x - cam.x) * cam.z, Y = (y) => free.y + free.h / 2 + (y - cam.y) * cam.z;
  const boundsOf = () => (places && places.areas.length ? places.bounds : [0, 0, 1180, 760]);
  function whole() {
    const [x1, y1, x2, y2] = boundsOf();
    return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 + 8, z: Math.min((free.w - 40) / (x2 - x1), (free.h - 60) / (y2 - y1), CLOSEST) };
  }
  // What the camera has to show of these: the projects they are and were in. Null for nobody
  function around(list) {
    const box = [Infinity, Infinity, -Infinity, -Infinity], take = (x1, y1, x2, y2) => { box[0] = Math.min(box[0], x1); box[1] = Math.min(box[1], y1); box[2] = Math.max(box[2], x2); box[3] = Math.max(box[3], y2); };
    for (const a of list) for (const p of [a.at, ...a.seen]) {
      const area = places && places.areas[p.area];
      if (area && area.kind === 'project') take(area.x - area.r, area.y - area.r, area.x + area.r, area.y + area.r); else take(p.x - 40, p.y - 40, p.x + 40, p.y + 40);
    }
    return box[0] > box[2] ? null : box;
  }
  // Around where the agents that are awake and the helpers were in the last 20 seconds, so that it does not swing between two places.
  // Helpers that work far away are left out when with them no name could be read any more: the agents' own places count more.
  function aim(ms) {
    const all = whole(), on = actors.filter((a) => !a.gone && !a.asleep && a.at), fit = ([x1, y1, x2, y2]) => cl(Math.min((free.w - PAD.x) / (x2 - x1), (free.h - PAD.top - PAD.bottom) / (y2 - y1)), all.z, Math.max(all.z, CLOSEST));
    for (const a of on) a.seen = a.seen.filter((s) => ms - s.ms < SEEN_MS);
    const own = around(on.filter((a) => !a.helper)), every = around(on);
    // Once left out they have to come clearly nearer, so that the camera does not go back and forth
    far = Boolean(own && every) && fit(every) < Math.min(NAMES_FROM, fit(own) * 0.8) * (far ? 1.15 : 1);
    let box = far ? own : every;
    // Who is nowhere yet is no reason to come closer
    if (!box) { if (!actors.some((a) => !a.gone && !a.asleep)) return { ...all, rest: true }; box = boundsOf(); }
    const [x1, y1, x2, y2] = box, z = fit(box);
    const [b1, b2, b3, b4] = boundsOf(), hold = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : cl(v, lo, hi)), hw = free.w / 2 / z, hh = free.h / 2 / z;
    return { x: hold((x1 + x2) / 2, b1 - MARGIN + hw, b3 + MARGIN - hw), y: hold((y1 + y2) / 2 - (PAD.top - PAD.bottom) / 2 / z, b2 - MARGIN - 40 + hh, b4 + MARGIN - hh), z, box };
  }
  function steer(ms) {
    const next = aim(ms), size = `${free.x},${free.y},${free.w},${free.h},${places && places.rev}`;
    if (goal && goal.size === size && Boolean(goal.rest) === Boolean(next.rest)) {
      if (next.rest) return;
      // Still good enough: all of it is in the picture and it would not come much closer
      const [x1, y1, x2, y2] = next.box, sx = (x) => (x - goal.x) * goal.z + free.w / 2, sy = (y) => (y - goal.y) * goal.z + free.h / 2;
      if (sx(x1) > 16 && sx(x2) < free.w - 16 && sy(y1) > 30 && sy(y2) < free.h - 10 && next.z < goal.z * 1.3) return;
      if (Math.abs(next.x - goal.x) + Math.abs(next.y - goal.y) < 1 && Math.abs(next.z - goal.z) < 0.01) return;
    }
    goal = { ...next, size };
    resting = Boolean(goal.rest);
    low.classList.toggle('dim', resting);
    if (!cam || page.calm.matches) { cam = { x: goal.x, y: goal.y, z: goal.z, vx: 0, vy: 0, vz: 0, on: false }; lowDirty = true; } else cam.on = true;
    dirty = true;
  }
  function pan(dt) {
    if (!cam.on) return;
    const k = resting ? 1.4 : 7, c = 2 * Math.sqrt(k), steps = Math.ceil(dt * 120), d = dt / steps;
    let z = Math.log(cam.z);
    for (let i = 0; i < steps; i++) {
      cam.vx += ((goal.x - cam.x) * k - cam.vx * c) * d; cam.vy += ((goal.y - cam.y) * k - cam.vy * c) * d; cam.vz += ((Math.log(goal.z) - z) * k - cam.vz * c) * d;
      cam.x += cam.vx * d; cam.y += cam.vy * d; z += cam.vz * d;
    }
    cam.z = Math.exp(z);
    if ((Math.abs(goal.x - cam.x) + Math.abs(goal.y - cam.y)) * cam.z < 0.4 && Math.abs(goal.z / cam.z - 1) < 0.001 && (Math.abs(cam.vx) + Math.abs(cam.vy)) * cam.z < 1) Object.assign(cam, { x: goal.x, y: goal.y, z: goal.z, vx: 0, vy: 0, vz: 0, on: false });
    lowDirty = true;
  }

  /* ---------- the agents ---------- */
  function go(a, id, ms) {
    const x = items.get(id);
    if (!x) return;
    if (a.at) { a.seen.push({ ...a.at, ms }); if (a.seen.length > SEEN_MAX) a.seen.shift(); a.flying = true; }
    Object.assign(a, { item: id, at: { x: x.x, y: x.y, area: x.area }, came: ms, spot: 0 });
  }
  const light = (a, m, ms, ring) => {
    if (!items.has(m.item)) return;
    heat.set(m.item, a.colour);
    if (!ring || m.kind || page.calm.matches) return; // the own work comes in many steps, and the face shows it
    rings.push({ item: m.item, colour: a.colour, change: m.change, from: ms + (ms - a.came < page.STAY_MS ? 160 : 0) });
    if (rings.length > RINGS_MAX) rings.shift();
  };
  // Every call is visited in its order, as in the boxes; the oldest of too many only light up. True while something is still to come.
  function roam(ms) {
    const at = page.now(), played = new Set();
    let next = Infinity;
    for (const a of actors) {
      const mine = waiting.filter((m) => page.whose(m) === a.key), due = mine.filter((m) => m.due <= at);
      for (const m of due.splice(0, Math.max(0, due.length - page.WAIT_MAX))) { played.add(m); light(a, m, ms, false); dirty = true; }
      for (const m of due) {
        if (m.item !== a.item && items.has(m.item)) { if (ms - a.came < page.STAY_MS) { next = Math.min(next, page.STAY_MS - (ms - a.came)); break; } go(a, m.item, ms); }
        played.add(m); dirty = true;
        if (!m.kind) page.hubCall(a, { ...m, tool: !m.item });
        light(a, m, ms, true);
      }
      const left = mine.filter((m) => !played.has(m));
      for (const m of left) next = Math.min(next, Math.max(0, m.due - at));
      if (!left.length && a.home && a.item !== a.home && items.has(a.home)) { if (ms - a.came >= page.STAY_MS) { go(a, a.home, ms); dirty = true; } else next = Math.min(next, page.STAY_MS - (ms - a.came)); }
    }
    waiting = waiting.filter((m) => !played.has(m) && (m.due > at || actors.some((a) => a.key === page.whose(m))));
    return next;
  }
  const faceR = (a) => cl(19 * Math.sqrt(cam.z), 17, 29) * (a && a.helper ? SMALL : 1);
  // Beside its item and never on it: the first to come on the left, the next on the right, and none on another. Helpers after their agent
  function seats() {
    const on = new Map(), list = actors.filter((a) => !a.gone);
    for (const a of list) { const id = a.at ? a.item : `spot ${a.spot}`; on.set(id, [...(on.get(id) || []), a]); }
    for (const here of on.values()) {
      const first = (a) => (a.helper && here.find((b) => b.key === a.helper.key)) || a, helps = (a) => Boolean(a.helper), reach = [faceR() / 2, faceR() / 2];
      here.map((a) => [a, first(a)]).sort(([a, p], [b, q]) => p.came - q.came || p.order - q.order || helps(a) - helps(b) || a.came - b.came).forEach(([a], i) => {
        const p = placeOf(a), side = i % 2 ? 1 : -1, r = faceR(a), out = reach[i % 2] + 1.3 * r;
        reach[i % 2] = out + 1.3 * r;
        a.tx = X(p.x) + (a.at ? side * out : 0); a.ty = Y(p.y) - (a.at ? 1.3 * r : 0); // what it holds in its hands reaches this far
      });
    }
    for (let n = 0; n < 12; n++) {
      let ok = true;
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i], list[j]], dx = b.tx - a.tx || 0.1, dy = b.ty - a.ty, d = Math.hypot(dx, dy), need = 1.3 * (faceR(a) + faceR(b)) - d;
        // Between an agent and a helper it is the helper that moves
        if (need > 0.5) { ok = false; const u = need / d, k = Boolean(a.helper) === Boolean(b.helper) ? 0.5 : a.helper ? 1 : 0; a.tx -= dx * u * k; a.ty -= dy * u * k; b.tx += dx * u * (1 - k); b.ty += dy * u * (1 - k); }
      }
      // and not on the thing of another
      for (const a of list) for (const o of list) {
        if (o === a || !o.at || (a.at && a.item === o.item)) continue;
        const dx = a.tx - X(o.at.x) || 0.1, dy = a.ty - Y(o.at.y), d = Math.hypot(dx, dy), need = 1.5 * faceR(a) - d;
        if (need > 0.5) { ok = false; a.tx += dx * need / d; a.ty += dy * need / d; }
      }
      if (ok) break;
    }
    // Back to the map, where they walk: the camera may move meanwhile
    for (const a of list) { a.tx = cam.x + (a.tx - free.x - free.w / 2) / cam.z; a.ty = cam.y + (a.ty - free.y - free.h / 2) / cam.z; }
  }
  // True while someone walks, comes or goes
  function walk(dt, ms) {
    let moving = false;
    const calm = page.calm.matches;
    for (const a of actors) {
      const to = a.gone ? 0 : 1;
      a.size = calm ? to : a.size + cl(to - a.size, -dt * 3.5, dt * 3.5);
      if (a.size !== to) moving = true;
      if (a.x === null || calm) { Object.assign(a, { x: a.tx, y: a.ty, vx: 0, vy: 0, flying: false }); a.trail = []; continue; }
      const steps = Math.ceil(dt * 120), d = dt / steps;
      for (let i = 0; i < steps; i++) { a.vx += ((a.tx - a.x) * 130 - a.vx * 21) * d; a.vy += ((a.ty - a.y) * 130 - a.vy * 21) * d; a.x += a.vx * d; a.y += a.vy * d; }
      if ((Math.abs(a.tx - a.x) + Math.abs(a.ty - a.y)) * cam.z < 0.3 && (Math.abs(a.vx) + Math.abs(a.vy)) * cam.z < 3) Object.assign(a, { x: a.tx, y: a.ty, vx: 0, vy: 0, flying: false }); else moving = true;
      if (a.flying) { a.trail.push({ x: a.x, y: a.y, ms }); if (a.trail.length > TRAIL_MAX) a.trail.shift(); }
      while (a.trail.length && ms - a.trail[0].ms > TRAIL_MS) a.trail.shift();
      if (a.trail.length) moving = true;
    }
    if (actors.some((a) => a.gone && a.size <= 0)) actors = actors.filter((a) => !(a.gone && a.size <= 0));
    return moving;
  }

  /* ---------- names ---------- */
  const font = (g, px, weight) => { g.font = `${weight} ${px}px ${FONT}`; };
  function wide(text, px, weight) {
    const key = `${px} ${weight} ${text}`;
    if (!widths.has(key)) { if (widths.size > 600) widths.clear(); font(T, px, weight); widths.set(key, T.measureText(text).width); }
    return widths.get(key);
  }
  function clip(text, px, weight, most) {
    if (wide(text, px, weight) <= most) return text;
    let [a, b] = [1, text.length];
    while (a < b) { const m = Math.ceil((a + b) / 2); if (wide(`${text.slice(0, m).trimEnd()}…`, px, weight) <= most) a = m; else b = m - 1; }
    return `${text.slice(0, a).trimEnd()}…`;
  }
  const agentsFirst = (a, b) => Boolean(a.helper) - Boolean(b.helper);
  // What wants a name now, the most important first: { id, text, px, weight, alpha, ways: [[x, y of the baseline]] }
  function wishes() {
    const list = [], now = page.now(), z = cam.z, on = new Set([...actors].sort(agentsFirst).filter((a) => !a.gone && !a.asleep && a.at).map((a) => a.item)), near = new Set();
    for (const a of actors) if (!a.gone && a.at) near.add(a.at.area);
    for (const x of items.values()) if (now - x.at < RECENT_MS) near.add(x.area);
    const nameItem = (x, strong) => {
      const px = strong ? 16 : 13.5, weight = strong ? 600 : 500, text = clip(x.kind === 'folder' ? page.folderName(x.name, 26) : x.name, px, weight, Math.min(strong ? 250 : 190, W * 0.42));
      const w = wide(text, px, weight), [sx, sy] = [X(x.x), Y(x.y)], s = 6 + 2 * Math.sqrt(z), area = places && places.areas[x.area];
      const right = [sx + s + 5, sy + px * 0.36], left = [sx - s - 5 - w, right[1]], below = [sx - w / 2, sy + s + px], above = [below[0], sy - s - 3];
      const out = area && x.x < area.x ? [left, right] : [right, left];
      list.push({ id: `i${x.id}`, text, px, weight, w, alpha: strong ? 1 : 0.62, ways: strong ? [...out, below, above] : [...out, below] });
    };
    for (const id of on) { const x = items.get(id); if (x && x.name) nameItem(x, true); }
    const nameArea = (a, i, px, weight, alpha) => {
      const [sx, sy, r] = [X(a.x), Y(a.y), a.r * z], text = clip(a.name, px, weight, Math.max(150, r * 1.8)), w = wide(text, px, weight);
      const [below, above, inside] = [[sx - w / 2, sy + r + px + 5], [sx - w / 2, sy - r - 8], [sx - w / 2, sy - r + px + 18]];
      list.push({ id: `a${i}`, text, px, weight, w, alpha, ways: a.kind === 'project' ? [above, below, ...(r > 90 ? [inside] : [])] : [below, above] });
    };
    const areas = places ? places.areas : [];
    areas.forEach((a, i) => { if (a.name && a.kind === 'project' && near.has(i)) nameArea(a, i, 15, 600, 0.85); });
    areas.forEach((a, i) => { if (a.name && a.kind !== 'project') nameArea(a, i, 14.5, 500, near.has(i) ? 0.75 : 0.5); });
    if (z > NAMES_FROM) for (const x of [...items.values()].sort((a, b) => b.at - a.at)) if (x.name && !on.has(x.id) && now - x.at < HOUR) nameItem(x, false);
    areas.forEach((a, i) => { if (a.name && a.kind === 'project' && !near.has(i) && a.r > 40 && wide(a.name, 13.5, 500) < a.r * z * 2) nameArea(a, i, 13.5, 500, 0.45); });
    return list;
  }
  // Each takes the first way that is free, the one it had before all others. True while a name comes or goes.
  function name(dt) {
    const taken = [], edge = { x: free.x + 10, y: free.y + 8, r: free.x + free.w - 10, b: free.y + free.h - 2 };
    const block = actors.filter((a) => !a.gone).map((a) => [X(a.tx), Y(a.ty), faceR(a) * 1.14]), corner = { x: 0, y: 0, w: 178, h: 78 };
    const onFace = (b) => block.some(([x, y, r]) => Math.hypot(x - cl(x, b.x, b.x + b.w), y - cl(y, b.y, b.y + b.h)) < r);
    const next = new Map();
    for (const l of wishes()) {
      const old = labels.get(l.id), order = l.ways.map((_, i) => i);
      if (old && old.way < order.length) order.sort((a, b) => (b === old.way) - (a === old.way));
      for (const way of order) {
        const [x, y] = l.ways[way], box = { x, y: y - l.px * 0.8, w: l.w, h: l.px * 1.08 };
        if (box.x < edge.x || box.x + box.w > edge.r || box.y < edge.y || box.y + box.h > edge.b) continue;
        if (taken.some((b) => meets(b, box, 4)) || (free.clock && meets(corner, box, 1)) || onFace(box)) continue;
        taken.push(box);
        next.set(l.id, { ...l, way, box, x, y, a: old && old.way === way && !old.out ? old.a : 0 });
        break;
      }
    }
    // Who lost its place goes out where it was, unless another name is there already
    let moving = false;
    const calm = page.calm.matches;
    const out = calm || cam.on ? [] : [...labels.values()].filter((l) => { const n = next.get(l.id); return l.a > 0 && (!n || n.way !== l.way); }).map((l) => ({ ...l, out: true, a: l.a - dt * 6 })).filter((l) => l.a > 0);
    for (const l of next.values()) if (l.a < 1) { if (!out.some((o) => meets(o.box, l.box, 2))) l.a = calm ? 1 : Math.min(1, l.a + dt * 4); if (l.a < 1) moving = true; }
    labels = next;
    for (const l of out) { moving = true; const id = `${l.id.replace(/ out$/, '')} out`; if (![...next.values()].some((n) => n.a > 0 && meets(n.box, l.box, 2))) labels.set(id, { ...l, id }); }
    return moving;
  }

  /* ---------- drawing ---------- */
  const circle = (g, x, y, r) => { g.beginPath(); g.arc(x, y, Math.max(0, r), 0, 7); };
  function drawLow() {
    lowDirty = false;
    const g = L, z = cam.z;
    g.setTransform(K, 0, 0, K, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!places) return;
    for (const a of places.areas) {
      const project = a.kind === 'project';
      circle(g, X(a.x), Y(a.y), a.r * z);
      g.fillStyle = project ? '#ffffff09' : '#ffffff07'; g.fill();
      if (project) { g.lineWidth = 1.2; g.strokeStyle = '#ffffff16'; g.stroke(); }
    }
    g.fillStyle = '#ffffff38';
    for (const size of [1, 2, 3]) {
      const r = Math.max(1.15, DOT_R[size] * z ** 0.7), d = places.dots;
      g.beginPath();
      for (let i = 0; i < d.length; i += 3) {
        if (d[i + 2] !== size) continue;
        const x = X(d[i]), y = Y(d[i + 1]);
        if (x < -9 || y < -9 || x > W + 9 || y > H + 9) continue;
        g.moveTo(x + r, y); g.arc(x, y, r, 0, 7);
      }
      g.fill();
    }
  }
  // Folders are small squares, texts small pages, pull requests rings, everything else a dot
  function mark(g, x, r) {
    const [sx, sy] = [X(x.x), Y(x.y)];
    g.beginPath();
    if (x.kind === 'folder') g.roundRect(sx - r, sy - r, r * 2, r * 2, r * 0.55);
    else if (['paper', 'note', 'digest', 'log', 'details'].includes(x.kind)) g.roundRect(sx - r * 0.82, sy - r * 1.1, r * 1.64, r * 2.2, r * 0.4);
    else g.arc(sx, sy, r, 0, 7);
    if (x.kind === 'pr') { g.fillStyle = BG; const ink = g.strokeStyle; g.fill(); g.strokeStyle = ink; g.lineWidth = r * 0.6; g.stroke(); } else g.fill();
  }
  function drawTop(ms) {
    const g = T, z = cam.z, now = page.now(), below = [...actors].sort((a, b) => agentsFirst(b, a)), awake = below.filter((a) => !a.gone && !a.asleep), calm = page.calm.matches;
    g.setTransform(K, 0, 0, K, 0, 0);
    g.clearRect(0, 0, W, H);
    g.lineCap = g.lineJoin = 'round';
    if (places) places.areas.forEach((a, i) => {
      if (!(glow[i] > 0)) return;
      circle(g, X(a.x), Y(a.y), a.r * z);
      g.fillStyle = fade('#ffffff', 0.035 * glow[i]); g.fill();
      g.lineWidth = 1.4; g.strokeStyle = fade('#ffffff', 0.24 * glow[i]); g.stroke();
    });
    for (const a of awake) {
      if (!a.at || a.x === null) continue;
      const u = calm ? 1 : cl((ms - a.came - 200) / 500);
      if (u) for (const [x1, y1, x2, y2] of links) {
        if (Math.abs(x1 - a.at.x) > 0.11 || Math.abs(y1 - a.at.y) > 0.11) continue;
        const [p, q, dx, dy] = [X(x1), Y(y1), (x2 - x1) * z, (y2 - y1) * z];
        g.beginPath(); g.moveTo(p, q); g.quadraticCurveTo(p + dx / 2 - dy * 0.14, q + dy / 2 + dx * 0.14, p + dx, q + dy);
        g.lineWidth = 1.6; g.strokeStyle = fade(a.colour, 0.42 * u); g.stroke();
        circle(g, p + dx, q + dy, 3.4); g.fillStyle = fade(a.colour, 0.75 * u); g.fill();
      }
    }
    g.lineCap = 'butt'; // round ends would show as beads where the pieces meet
    for (const a of actors) for (let i = 1; i < a.trail.length; i++) {
      const [p, q] = [a.trail[i - 1], a.trail[i]], u = 1 - (ms - q.ms) / TRAIL_MS;
      if (u <= 0 || q.ms - p.ms > 200) continue;
      g.beginPath(); g.moveTo(X(p.x), Y(p.y)); g.lineTo(X(q.x), Y(q.y));
      g.lineWidth = (1 + 4.5 * u) * (a.helper ? 0.6 : 1); g.strokeStyle = fade(a.colour, 0.55 * u * u); g.stroke();
    }
    const at = new Map(awake.filter((a) => a.at).map((a) => [a.item, a]));
    for (const x of [...items.values()].sort((a, b) => a.at - b.at)) {
      const on = at.get(x.id), v = on ? 1 : cl(0.9 - (now - x.at) / HOUR * 0.65, 0.25);
      g.fillStyle = g.strokeStyle = on ? on.colour : mix(BG, heat.get(x.id) || '#c9c7c0', v);
      mark(g, x, (on ? 5 : 3.6) * z ** 0.4);
    }
    rings = rings.filter((o) => ms - o.from < RING_MS);
    for (const o of rings) {
      const u = (ms - o.from) / RING_MS, x = items.get(o.item);
      if (u < 0 || !x) continue;
      circle(g, X(x.x), Y(x.y), (o.change ? 8 + 34 * u : 8 + 30 * (1 - u)) * Math.max(1, z ** 0.3));
      g.lineWidth = 3.2 * (1 - u) + 0.7; g.strokeStyle = fade(o.colour, o.change ? 1 - u : Math.min(1, u * 3) * (1 - u * 0.5)); g.stroke();
    }
    for (const l of labels.values()) {
      g.globalAlpha = l.a;
      font(g, l.px, l.weight);
      g.lineWidth = 4.5; g.strokeStyle = fade(BG, 0.85); g.strokeText(l.text, l.x, l.y);
      g.fillStyle = fade(INK, l.alpha * (resting ? 0.75 : 1)); g.fillText(l.text, l.x, l.y);
    }
    g.globalAlpha = 1;
    for (const a of below) {
      if (a.x === null || a.size <= 0) continue;
      const v = [a.vx * z, a.vy * z], walks = Math.hypot(...v) > 25;
      drawFace(g, a, X(a.x), Y(a.y), faceR(a) * a.size, a.colour, BG, 0.16, walks ? v.map((q) => cl(q / 1500, -0.2, 0.2)) : [0, 0], ms);
    }
    drawClock(g);
    drawStrip(g, ms);
  }
  const drawFace = (g, a, x, y, r, colour, ground, rim, look, ms) => liveFaces.draw(g, { x, y, r, colour, ground, rim, look, state: a.state || 'awake', t: page.calm.matches ? liveFaces.still(a.state || 'awake') : (ms - a.since) / 1000, shape: a.helper && 'square' });
  function drawClock(g) {
    if (!free.clock) return;
    font(g, 38, 600);
    g.fillStyle = INK; g.letterSpacing = '-1px'; g.fillText(page.clock(), 28, 56); g.letterSpacing = '0px';
  }
  // Who works, and what each does: the same words as on its tile. At the right end its helpers, as many as leave room for the words
  function drawStrip(g, ms) {
    if (!data.working.length) return;
    const shade = g.createLinearGradient(0, strip.y - 44, 0, strip.y - 4); // the map ends softly above it
    shade.addColorStop(0, fade(BG, 0)); shade.addColorStop(1, fade(BG, 0.94));
    g.fillStyle = shade; g.fillRect(0, strip.y - 44, W, H);
    actors.filter((a) => !a.gone && !a.helper).sort((a, b) => a.order - b.order).forEach((a, i) => {
      const { w, h, cols } = strip, x = strip.x + (i % cols) * (w + 10), y = strip.y + Math.floor(i / cols) * (h + 8), r = h > 60 ? 17 : 15;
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
    });
  }

  /* ---------- time ---------- */
  // Asks for the next look. Looking costs next to nothing; a frame is drawn only when the picture would be another one.
  function stir(wait = 0) {
    clearTimeout(beat);
    if (host && !frame) beat = setTimeout(look, wait);
  }
  function look() {
    if (!host || frame || document.hidden || page.covered()) { frameAt = 0; return; }
    const ms = performance.now();
    let wait = roam(ms), moving = frameAt > 0;
    steer(ms);
    for (const a of actors) {
      if (a.gone) { moving = true; continue; }
      const turned = a.turning;
      a.turning = false;
      for (const f of [a, ...(a.minis || [])]) {
        const before = `${f.state} ${f.since}`;
        wait = Math.min(wait, page.settle(f, ms));
        const next = page.calm.matches ? Infinity : liveFaces.next(f.state, (ms - f.since) / 1000);
        if (before !== `${f.state} ${f.since}`) dirty = true;
        if (!next) a.turning = true;
        wait = Math.min(wait, next * 1000);
      }
      if (a.turning || turned) dirty = true; // it comes to rest: the last picture is drawn once more
      for (const s of a.seen) wait = Math.min(wait, SEEN_MS - (ms - s.ms) + 20);
    }
    const m = Math.floor(page.now() / 60000);
    if (m !== minute) { minute = m; dirty = true; }
    wait = Math.min(wait, (m + 1) * 60000 - page.now() + 50);
    if (dirty || moving || lowDirty) frame = requestAnimationFrame(paint); else stir(Math.max(10, wait));
  }
  function paint() {
    const ms = performance.now(); // not the time of the frame: that may lie before the start of a state set in look
    frame = 0;
    if (!host || document.hidden) { frameAt = 0; return; }
    if (!cam) { stir(); return; } // the places came between the look and the frame
    const dt = frameAt ? Math.min(0.1, (ms - frameAt) / 1000) : 1 / 30;
    dirty = false; painted = ms;
    pan(dt); seats();
    let moving = walk(dt, ms) || cam.on;
    const busy = new Set(actors.filter((a) => !a.gone && !a.asleep && a.at).map((a) => a.at.area));
    glow.forEach((v, i) => { const to = busy.has(i) ? 1 : 0; if (v !== to) { glow[i] = page.calm.matches ? to : v + cl(to - v, -dt * 2.5, dt * 2.5); moving = true; } });
    if (name(dt)) moving = true;
    if (lowDirty) drawLow();
    drawTop(ms);
    if (rings.length) moving = true;
    frameAt = moving ? ms : 0;
    // As the faces in the tiles: about 30 times a second
    stir(moving || actors.some((a) => a.turning) ? Math.max(0, page.BEAT_MS - (performance.now() - painted)) : 0);
  }
  window.liveMap = { show, update, hide };
})();
