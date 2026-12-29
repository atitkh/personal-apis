// The map view of a live screen (live.js S.shows it when a screen's view is "map"). The page owns the host element and the
// things that wait for him or are shown; this file draws only what is inside the host. It exposes window.liveMap:
//   show, update and hide, see scene.js: what it shares with the transit view is there
// Two canvases lie on each other: below the places, painted again only when the camera moves; above it what lives.
// Places are in the units of the hub's map ("world"); names, faces and lines are measured on the stage, so they keep their size.
(() => {
  'use strict';
  const scene = window.liveScene({ shown, take, taken: askPlaces, mark: () => links, go, look: steer, ready: () => cam, paint, leave, SEEN_MS: 20000 });
  const { S, INK, BG, RING_MS, STRIP_MAX, SMALL, cl, mix, fade, font, wide, clip, circle, agentsFirst, sizes, redraw, drawFace, drawClock, drawStrip, stripAt, show, update, hide } = scene;
  const HOUR = 3600000, RECENT_MS = 10 * 60000, SEEN_MS = 20000, TRAIL_MS = 2600;
  const CLOSEST = 2.7, NAMES_FROM = 1.45, MARGIN = 40, TRAIL_MAX = 90, SEEN_MAX = 8;
  const DOT_R = [0, 1.7, 2.4, 3.5], PAD = { x: 100, top: 84, bottom: 40 };
  const meets = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

  let places = null, sees = '', asking = false, askAt = 0, askTimer = 0, misses = 0;
  let links = [], glow = [];
  let cam = null, goal = null, far = false;
  let labels = new Map();

  /* ---------- what the hub says ---------- */
  function take(d) {
    if (hand && !S.focus && S.page.cover()) follow(); // something waits for him or is shown
    const s = JSON.stringify(d.screen && d.screen.sees);
    if (s !== sees) { closeCard(); if (sees) { places = null; labels = new Map(); askAt = 0; } sees = s; }
    if (!d.map) return null; // it failed, or a swipe is just being saved: everything stays where it was
    S.items = new Map(d.map.items.map((x) => [x.id, x]));
    links = d.map.links || [];
    return d.map.moves || [];
  }
  function leave() {
    clearTimeout(askTimer); clearTimeout(idle); noTap(); asks++; // an answer about a dot that is still on its way is for nobody
    hand = pin = button = card = S.focus = null; fingers.clear();
    cam = goal = null; links = []; glow = glow.map(() => 0); labels = new Map();
    asking = far = false; misses = askAt = askTimer = 0;
  }
  // The places are asked for once, and again when the hub says that there are others. Until they are here the old picture stays.
  async function askPlaces() {
    clearTimeout(askTimer); askTimer = 0;
    if (asking || !S.host || document.hidden || (places && (!S.data.map || S.data.map.rev === places.rev))) return;
    const left = askAt - Date.now();
    if (left > 0) { askTimer = setTimeout(askPlaces, left); return; }
    const mine = S.shows;
    asking = true;
    let got = null;
    try { got = await S.page.call('places'); } catch (e) { /* asked again below */ }
    if (mine !== S.shows || !S.host) return;
    asking = false;
    misses = got && got.areas ? 0 : misses + 1;
    askAt = Date.now() + (misses ? Math.min(60000, 4000 * 2 ** (misses - 1)) : 10000);
    if (!misses) {
      if (!places) cam = null; // the first picture is simply there
      if (places && places.rev !== got.rev) closeCard();
      places = got; glow = got.areas.map(() => 0); labels = new Map(); S.spots = standing();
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

  const placeOf = (a) => a.at || S.spots[(a.spot - 1) % (S.spots.length || 1)] || { x: 590, y: 370 };

  /* ---------- the stage: its size, the S.strip, what is S.free for the camera ---------- */
  /* ---------- the camera ---------- */
  const X = (x) => S.free.x + S.free.w / 2 + (x - cam.x) * cam.z, Y = (y) => S.free.y + S.free.h / 2 + (y - cam.y) * cam.z;
  const boundsOf = () => (places && places.areas.length ? places.bounds : [0, 0, 1180, 760]);
  function whole() {
    const [x1, y1, x2, y2] = boundsOf();
    return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 + 8, z: Math.max(0.05, Math.min((S.free.w - 40) / Math.max(1, x2 - x1), (S.free.h - 60) / Math.max(1, y2 - y1), CLOSEST)) };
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
    const all = whole(), on = S.actors.filter((a) => !a.gone && !a.asleep && a.at), fit = ([x1, y1, x2, y2]) => cl(Math.min((S.free.w - PAD.x) / (x2 - x1), (S.free.h - PAD.top - PAD.bottom) / (y2 - y1)), all.z, Math.max(all.z, CLOSEST));
    for (const a of on) a.seen = a.seen.filter((s) => ms - s.ms < SEEN_MS);
    const own = around(on.filter((a) => !a.helper)), every = around(on);
    // Once left out they have to come clearly nearer, so that the camera does not go back and forth
    far = Boolean(own && every) && fit(every) < Math.min(NAMES_FROM, fit(own) * 0.8) * (far ? 1.15 : 1);
    let box = far ? own : every;
    // Who is nowhere yet is no reason to come closer
    if (!box) { if (!S.actors.some((a) => !a.gone && !a.asleep)) return { ...all, rest: true }; box = boundsOf(); }
    const [x1, y1, x2, y2] = box, z = fit(box);
    const [b1, b2, b3, b4] = boundsOf(), hold = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : cl(v, lo, hi)), hw = S.free.w / 2 / z, hh = S.free.h / 2 / z;
    return { x: hold((x1 + x2) / 2, b1 - MARGIN + hw, b3 + MARGIN - hw), y: hold((y1 + y2) / 2 - (PAD.top - PAD.bottom) / 2 / z, b2 - MARGIN - 40 + hh, b4 + MARGIN - hh), z, box };
  }
  function steer(ms) {
    if (hand) { stay(); return; } // he moves it himself
    const next = aim(ms), size = `${S.free.x},${S.free.y},${S.free.w},${S.free.h},${places && places.rev}`;
    if (goal && goal.size === size && Boolean(goal.rest) === Boolean(next.rest)) {
      if (next.rest) return;
      // Still good enough: all of it is in the picture and it would not come much closer
      const [x1, y1, x2, y2] = next.box, sx = (x) => (x - goal.x) * goal.z + S.free.w / 2, sy = (y) => (y - goal.y) * goal.z + S.free.h / 2;
      if (sx(x1) > 16 && sx(x2) < S.free.w - 16 && sy(y1) > 30 && sy(y2) < S.free.h - 10 && next.z < goal.z * 1.3) return;
      if (Math.abs(next.x - goal.x) + Math.abs(next.y - goal.y) < 1 && Math.abs(next.z - goal.z) < 0.01) return;
    }
    goal = { ...next, size };
    S.resting = Boolean(goal.rest);
    S.low.classList.toggle('dim', S.resting);
    if (!cam || S.page.calm.matches) { cam = { x: goal.x, y: goal.y, z: goal.z, vx: 0, vy: 0, vz: 0, on: false }; S.lowDirty = true; } else cam.on = true;
    S.dirty = true;
  }
  function pan(dt) {
    if (!cam.on || !goal) return;
    const k = S.resting ? 1.4 : 7, c = 2 * Math.sqrt(k), steps = Math.ceil(dt * 120), d = dt / steps;
    let z = Math.log(cam.z);
    for (let i = 0; i < steps; i++) {
      cam.vx += ((goal.x - cam.x) * k - cam.vx * c) * d; cam.vy += ((goal.y - cam.y) * k - cam.vy * c) * d; cam.vz += ((Math.log(goal.z) - z) * k - cam.vz * c) * d;
      cam.x += cam.vx * d; cam.y += cam.vy * d; z += cam.vz * d;
    }
    cam.z = Math.exp(z);
    if ((Math.abs(goal.x - cam.x) + Math.abs(goal.y - cam.y)) * cam.z < 0.4 && Math.abs(goal.z / cam.z - 1) < 0.001 && (Math.abs(cam.vx) + Math.abs(cam.vy)) * cam.z < 1) Object.assign(cam, { x: goal.x, y: goal.y, z: goal.z, vx: 0, vy: 0, vz: 0, on: false });
    S.lowDirty = true;
  }

  /* ---------- by hand ---------- */
  // Two fingers, a double tap or the wheel zoom in where they are, and from then on one finger drags the map: the camera lets go. It follows the agents
  // again after IDLE_MS without a touch, or with the button. A tap says what lies there. Not zoomed by hand, one finger swipes between the views (live.js).
  const IDLE_MS = 20000, NEAREST = 4, FOCUS = 2.2, TAP_MS = 400, TWICE_MS = 300, SLIP = 10;
  const fingers = new Map(); // on the map now: id -> { x, y, x0, y0, ms }, on the stage
  let hand = false, idle = 0, single = 0, lastTap = null, moved = false, button = null, card = null, pin = null, asks = 0;
  function shown() {
    const on = (name, f) => S.host.addEventListener(name, f, { passive: false }); // the host is taken away with them
    on('pointerdown', down); on('pointermove', drag); on('pointerup', up); on('pointercancel', (e) => { fingers.delete(e.pointerId); });
    on('wheel', (e) => { e.preventDefault(); const [x, y] = point(e); zoomAt(x, y, Math.exp(-cl(e.deltaY, -240, 240) * 0.0022)); });
    on('gesturestart', (e) => e.preventDefault()); // Safari zooms the page otherwise
  }
  // A tap waits a moment for a second one; whatever else he does meanwhile takes it back
  function noTap() { clearTimeout(single); lastTap = null; }
  const point = (e) => { const r = S.host.getBoundingClientRect(), k = S.page.zoom(); return [(e.clientX - r.left) / k, (e.clientY - r.top) / k]; };
  const world = (x, y) => [cam.x + (x - S.free.x - S.free.w / 2) / cam.z, cam.y + (y - S.free.y - S.free.h / 2) / cam.z];
  // Never out of sight of the map, and between all of it and near enough to read
  function within({ x, y, z }) {
    const [b1, b2, b3, b4] = boundsOf(), hold = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : cl(v, lo, hi));
    z = cl(z, whole().z, Math.max(whole().z, NEAREST));
    const hw = S.free.w / 2 / z * 0.6, hh = S.free.h / 2 / z * 0.6;
    return { x: hold(x, b1 - MARGIN + hw, b3 + MARGIN - hw), y: hold(y, b2 - MARGIN + hh, b4 + MARGIN - hh), z };
  }
  function touched() { clearTimeout(idle); idle = setTimeout(() => { closeCard(); if (!S.focus) follow(); }, IDLE_MS); }
  function byHand() {
    touched();
    if (hand) return;
    hand = true;
    S.resting = false; S.low.classList.remove('dim');
    button = document.createElement('button');
    button.type = 'button'; button.className = 'map-follow'; button.textContent = 'Follow';
    button.addEventListener('click', (e) => { e.stopPropagation(); closeCard(); follow(); });
    S.host.append(button);
  }
  function follow() {
    if (!hand) return;
    clearTimeout(idle); noTap();
    S.focus = null; hand = false; goal = null; // the next look finds one and glides there
    if (cam) Object.assign(cam, { vx: 0, vy: 0, vz: 0, on: false });
    if (button) button.remove();
    button = null;
    redraw();
  }
  function put(to, glide) {
    const at = within(to);
    if (glide && !S.page.calm.matches) { goal = at; cam.on = true; } else Object.assign(cam, at, { vx: 0, vy: 0, vz: 0, on: false });
    redraw();
  }
  // A tap on an agent in the strip: the map goes there and stays with it while it walks, until he moves the map
  // himself, taps the same one again or the button, or it is gone; no time ends that
  function focusOn(a) {
    if (!cam) return;
    closeCard();
    if (S.focus === a.key) { follow(); return; }
    byHand();
    S.focus = a.key;
    put({ ...placeOf(a), z: Math.max(cam.z, FOCUS) }, true);
  }
  function stay() {
    if (!S.focus) return;
    const a = S.actors.find((q) => q.key === S.focus && !q.gone);
    if (!a) { S.focus = null; S.dirty = true; touched(); return; }
    const held = cam.on && goal ? goal : cam, to = within({ ...placeOf(a), z: held.z });
    if (Math.hypot(to.x - held.x, to.y - held.y) * to.z < 1) return;
    if (S.page.calm.matches) { Object.assign(cam, to); S.lowDirty = true; } else { goal = to; cam.on = true; }
    S.dirty = true;
  }
  // What is under x, y stays there
  function zoomAt(x, y, by, glide) {
    if (!cam) return;
    noTap(); byHand(); S.focus = null;
    const [wx, wy] = world(x, y), z = within({ ...cam, z: cam.z * by }).z;
    put({ x: wx - (x - S.free.x - S.free.w / 2) / z, y: wy - (y - S.free.y - S.free.h / 2) / z, z }, glide);
  }
  const middle = () => { const [a, b] = [...fingers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, far: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) }; };
  function down(e) {
    if (!cam || e.target.closest('button') || fingers.size === 2) return;
    const [x, y] = point(e);
    if (!fingers.size) moved = false; else { moved = true; noTap(); } // two are no tap
    fingers.set(e.pointerId, { x, y, x0: x, y0: y, ms: performance.now() });
    try { S.host.setPointerCapture(e.pointerId); } catch (err) { /* it is gone already */ }
    if (hand) touched();
  }
  function drag(e) {
    const f = fingers.get(e.pointerId);
    if (!f || !cam) return;
    const [x, y] = point(e), was = fingers.size === 2 ? middle() : null, dx = x - f.x, dy = y - f.y;
    if (Math.hypot(x - f.x0, y - f.y0) > SLIP) { moved = true; noTap(); }
    if (!was) { if (hand && moved) { touched(); S.focus = null; put({ x: cam.x - dx / cam.z, y: cam.y - dy / cam.z, z: cam.z }); f.x = x; f.y = y; } return; }
    f.x = x; f.y = y;
    const is = middle();
    zoomAt(was.x, was.y, is.far / was.far);
    put({ x: cam.x - (is.x - was.x) / cam.z, y: cam.y - (is.y - was.y) / cam.z, z: cam.z });
  }
  function up(e) {
    const f = fingers.get(e.pointerId);
    fingers.delete(e.pointerId);
    if (!f || moved || fingers.size || performance.now() - f.ms > TAP_MS) return;
    const who = stripAt(f.x0, f.y0);
    if (who) { noTap(); focusOn(who); return; }
    if (f.y0 > S.free.y + S.free.h) return; // beside the strip lies no map
    const ms = performance.now();
    if (lastTap && ms - lastTap.ms < TWICE_MS && Math.hypot(f.x0 - lastTap.x, f.y0 - lastTap.y) < 40) { closeCard(); zoomAt(f.x0, f.y0, 2, true); return; }
    lastTap = { x: f.x0, y: f.y0, ms };
    clearTimeout(single);
    single = setTimeout(() => { if (S.host && cam) tap(f.x0, f.y0); }, TWICE_MS); // unless a second one comes
  }

  /* ---------- what lies there ---------- */
  function closeCard() { asks++; if (!pin) return; pin = null; if (card) card.remove(); card = null; S.dirty = true; if (S.host) redraw(); }
  function tap(x, y) {
    const had = pin;
    closeCard();
    if (!places) return;
    const reach = 26 / S.page.zoom(), d = places.dots;
    let best = null;
    const nearer = (wx, wy, what) => { const far = Math.hypot(X(wx) - x, Y(wy) - y); if (far <= reach && (!best || far < best.far - 0.5)) best = { far, x: wx, y: wy, ...what }; };
    for (const i of S.items.values()) if (i.name) nearer(i.x, i.y, { item: i });
    for (let i = 0; i < d.length; i += 3) nearer(d[i], d[i + 1], { dot: true });
    if (best && had && had.x === best.x && had.y === best.y) return; // a second tap closes it
    if (best && best.item) {
      const i = best.item, area = places.areas[i.area];
      openCard(best, [i.name, [i.kind === 'pr' ? 'pull request' : i.kind, area && area.kind === 'project' && area.name], `${i.kind === 'folder' ? 'worked in' : i.change ? 'changed' : 'read'} ${S.page.ago(i.at)}`]);
    } else if (best) askDot(best);
    else {
      const [wx, wy] = world(x, y), a = places.areas.find((q) => Math.hypot(q.x - wx, q.y - wy) <= q.r);
      if (!a || (had && had.x === a.x && had.y === a.y)) return;
      let n = 0;
      for (let i = 0; i < d.length; i += 3) if (Math.hypot(d[i] - a.x, d[i + 1] - a.y) <= a.r) n++;
      const count = a.kind === 'project' ? `${n} ${n === 1 ? 'task' : 'tasks'}` : `${n} ${n === 1 ? 'thing' : 'things'}`;
      openCard({ x: a.x, y: a.y, area: true }, a.name ? [a.name, [a.kind === 'project' ? 'project' : null], count] : [count, [], '']);
    }
  }
  async function askDot(at) {
    const mine = ++asks;
    pin = { x: at.x, y: at.y }; redraw(); // the ring at once, the words when they are here
    touched();
    let got = null;
    try { got = (await S.page.call(`places/at?rev=${places.rev}&x=${at.x}&y=${at.y}`)).dot; } catch (e) { /* as if nothing lay there */ }
    if (mine !== asks || !S.host) return;
    if (!got || got.changed) { closeCard(); return; }
    const kind = got.kind[0].toUpperCase() + got.kind.slice(1);
    openCard(at, got.name ? [got.name, [got.kind, got.project], [got.state, got.changed_at && `changed ${S.page.ago(got.changed_at)}`].filter(Boolean).join(', ')] : [kind, [], '']);
  }
  function openCard(at, [title, about, when]) {
    touched();
    if (card) card.remove();
    pin = { x: at.x, y: at.y, area: at.area };
    card = document.createElement('div');
    card.className = 'map-card';
    const words = about.filter(Boolean).join(' in ');
    for (const [tag, text] of [['b', title], ['span', words && words[0].toUpperCase() + words.slice(1)], ['span', when]]) if (text) { const e = document.createElement(tag); e.textContent = text; card.append(e); }
    S.host.append(card);
    pin.w = card.offsetWidth; pin.h = card.offsetHeight;
    redraw();
  }
  // Beside its place, on the side with room; it goes with the map
  function placeCard() {
    if (!card) return;
    const [x, y] = [X(pin.x), Y(pin.y)], side = x + 20 + pin.w < S.free.x + S.free.w - 12 ? x + 20 : x - 20 - pin.w;
    const seen = x > S.free.x && x < S.free.x + S.free.w && y > S.free.y && y < S.free.y + S.free.h;
    card.style.visibility = seen ? '' : 'hidden';
    card.style.transform = `translate(${Math.round(cl(side, S.free.x + 12, S.free.x + S.free.w - 12 - pin.w))}px, ${Math.round(cl(y - pin.h / 2, S.free.y + 12, S.free.y + S.free.h - pin.h - 4))}px)`;
  }

  /* ---------- the agents ---------- */
  function go(a, id, ms) {
    const x = S.items.get(id);
    if (!x) return;
    if (a.at) { a.seen.push({ ...a.at, ms }); if (a.seen.length > SEEN_MAX) a.seen.shift(); a.flying = true; }
    Object.assign(a, { item: id, at: { x: x.x, y: x.y, area: x.area }, came: ms, spot: 0 });
  }
  const faceR = (a) => cl(19 * Math.sqrt(cam.z), 17, 29) * (a && a.helper ? SMALL : 1);
  // Beside its item and never on it: the first to come on the left, the next on the right, and none on another. Helpers after their agent
  function seats() {
    const on = new Map(), list = S.actors.filter((a) => !a.gone);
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
    for (const a of list) { a.tx = cam.x + (a.tx - S.free.x - S.free.w / 2) / cam.z; a.ty = cam.y + (a.ty - S.free.y - S.free.h / 2) / cam.z; }
  }
  // True while someone walks, comes or goes
  function walk(dt, ms) {
    const calm = S.page.calm.matches;
    let moving = sizes(dt);
    for (const a of S.actors) {
      if (a.x === null || calm) { Object.assign(a, { x: a.tx, y: a.ty, vx: 0, vy: 0, flying: false }); a.trail = []; continue; }
      const steps = Math.ceil(dt * 120), d = dt / steps;
      for (let i = 0; i < steps; i++) { a.vx += ((a.tx - a.x) * 130 - a.vx * 21) * d; a.vy += ((a.ty - a.y) * 130 - a.vy * 21) * d; a.x += a.vx * d; a.y += a.vy * d; }
      if ((Math.abs(a.tx - a.x) + Math.abs(a.ty - a.y)) * cam.z < 0.3 && (Math.abs(a.vx) + Math.abs(a.vy)) * cam.z < 3) Object.assign(a, { x: a.tx, y: a.ty, vx: 0, vy: 0, flying: false }); else moving = true;
      if (a.flying) { a.trail.push({ x: a.x, y: a.y, ms }); if (a.trail.length > TRAIL_MAX) a.trail.shift(); }
      while (a.trail.length && ms - a.trail[0].ms > TRAIL_MS) a.trail.shift();
      if (a.trail.length) moving = true;
    }
    return moving;
  }

  /* ---------- names ---------- */
  // What wants a name now, the most important first: { id, text, px, weight, alpha, ways: [[x, y of the baseline]] }
  function wishes() {
    const list = [], now = S.page.now(), z = cam.z, on = new Set([...S.actors].sort(agentsFirst).filter((a) => !a.gone && !a.asleep && a.at).map((a) => a.item)), near = new Set();
    for (const a of S.actors) if (!a.gone && a.at) near.add(a.at.area);
    for (const x of S.items.values()) if (now - x.at < RECENT_MS) near.add(x.area);
    const nameItem = (x, strong) => {
      const px = strong ? 16 : 13.5, weight = strong ? 600 : 500, text = clip(x.kind === 'folder' ? S.page.folderName(x.name, 26) : x.name, px, weight, Math.min(strong ? 250 : 190, S.W * 0.42));
      const w = wide(text, px, weight), [sx, sy] = [X(x.x), Y(x.y)], s = 6 + 2 * Math.sqrt(z), area = places && places.areas[x.area];
      const right = [sx + s + 5, sy + px * 0.36], left = [sx - s - 5 - w, right[1]], below = [sx - w / 2, sy + s + px], above = [below[0], sy - s - 3];
      const out = area && x.x < area.x ? [left, right] : [right, left];
      list.push({ id: `i${x.id}`, text, px, weight, w, alpha: strong ? 1 : 0.62, ways: strong ? [...out, below, above] : [...out, below] });
    };
    for (const id of on) { const x = S.items.get(id); if (x && x.name) nameItem(x, true); }
    const nameArea = (a, i, px, weight, alpha) => {
      const [sx, sy, r] = [X(a.x), Y(a.y), a.r * z], text = clip(a.name, px, weight, Math.max(150, r * 1.8)), w = wide(text, px, weight);
      const [below, above, inside] = [[sx - w / 2, sy + r + px + 5], [sx - w / 2, sy - r - 8], [sx - w / 2, sy - r + px + 18]];
      list.push({ id: `a${i}`, text, px, weight, w, alpha, ways: a.kind === 'project' ? [above, below, ...(r > 90 ? [inside] : [])] : [below, above] });
    };
    const areas = places ? places.areas : [];
    areas.forEach((a, i) => { if (a.name && a.kind === 'project' && near.has(i)) nameArea(a, i, 15, 600, 0.85); });
    areas.forEach((a, i) => { if (a.name && a.kind !== 'project') nameArea(a, i, 14.5, 500, near.has(i) ? 0.75 : 0.5); });
    if (z > NAMES_FROM) for (const x of [...S.items.values()].sort((a, b) => b.at - a.at)) if (x.name && !on.has(x.id) && now - x.at < HOUR) nameItem(x, false);
    areas.forEach((a, i) => { if (a.name && a.kind === 'project' && !near.has(i) && a.r > 40 && wide(a.name, 13.5, 500) < a.r * z * 2) nameArea(a, i, 13.5, 500, 0.45); });
    return list;
  }
  // Each takes the first way that is free, the one it had before all others. True while a name comes or goes.
  function name(dt) {
    const taken = [], edge = { x: S.free.x + 10, y: S.free.y + 8, r: S.free.x + S.free.w - 10, b: S.free.y + S.free.h - 2 };
    const block = S.actors.filter((a) => !a.gone).map((a) => [X(a.tx), Y(a.ty), faceR(a) * 1.14]), corner = { x: 0, y: 0, w: 178, h: 78 };
    const onFace = (b) => block.some(([x, y, r]) => Math.hypot(x - cl(x, b.x, b.x + b.w), y - cl(y, b.y, b.y + b.h)) < r);
    const next = new Map();
    for (const l of wishes()) {
      const old = labels.get(l.id), order = l.ways.map((_, i) => i);
      if (old && old.way < order.length) order.sort((a, b) => (b === old.way) - (a === old.way));
      for (const way of order) {
        const [x, y] = l.ways[way], box = { x, y: y - l.px * 0.8, w: l.w, h: l.px * 1.08 };
        if (box.x < edge.x || box.x + box.w > edge.r || box.y < edge.y || box.y + box.h > edge.b) continue;
        if (taken.some((b) => meets(b, box, 4)) || (S.free.clock && meets(corner, box, 1)) || onFace(box)) continue;
        taken.push(box);
        next.set(l.id, { ...l, way, box, x, y, a: old && old.way === way && !old.out ? old.a : 0 });
        break;
      }
    }
    // Who lost its place goes out where it was, unless another name is there already
    let moving = false;
    const calm = S.page.calm.matches;
    const out = calm || cam.on ? [] : [...labels.values()].filter((l) => { const n = next.get(l.id); return l.a > 0 && (!n || n.way !== l.way); }).map((l) => ({ ...l, out: true, a: l.a - dt * 6 })).filter((l) => l.a > 0);
    for (const l of next.values()) if (l.a < 1) { if (!out.some((o) => meets(o.box, l.box, 2))) l.a = calm ? 1 : Math.min(1, l.a + dt * 4); if (l.a < 1) moving = true; }
    labels = next;
    for (const l of out) { moving = true; const id = `${l.id.replace(/ out$/, '')} out`; if (![...next.values()].some((n) => n.a > 0 && meets(n.box, l.box, 2))) labels.set(id, { ...l, id }); }
    return moving;
  }

  /* ---------- drawing ---------- */
  function drawLow() {
    S.lowDirty = false;
    const g = S.L, z = cam.z;
    g.setTransform(S.K, 0, 0, S.K, 0, 0);
    g.clearRect(0, 0, S.W, S.H);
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
        if (x < -9 || y < -9 || x > S.W + 9 || y > S.H + 9) continue;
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
    const g = S.T, z = cam.z, now = S.page.now(), below = [...S.actors].sort((a, b) => agentsFirst(b, a)), awake = below.filter((a) => !a.gone && !a.asleep), calm = S.page.calm.matches;
    g.setTransform(S.K, 0, 0, S.K, 0, 0);
    g.clearRect(0, 0, S.W, S.H);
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
    for (const a of S.actors) for (let i = 1; i < a.trail.length; i++) {
      const [p, q] = [a.trail[i - 1], a.trail[i]], u = 1 - (ms - q.ms) / TRAIL_MS;
      if (u <= 0 || q.ms - p.ms > 200) continue;
      g.beginPath(); g.moveTo(X(p.x), Y(p.y)); g.lineTo(X(q.x), Y(q.y));
      g.lineWidth = (1 + 4.5 * u) * (a.helper ? 0.6 : 1); g.strokeStyle = fade(a.colour, 0.55 * u * u); g.stroke();
    }
    const at = new Map(awake.filter((a) => a.at).map((a) => [a.item, a]));
    for (const x of [...S.items.values()].sort((a, b) => a.at - b.at)) {
      const on = at.get(x.id), v = on ? 1 : cl(0.9 - (now - x.at) / HOUR * 0.65, 0.25);
      g.fillStyle = g.strokeStyle = on ? on.colour : mix(BG, S.heat.get(x.id) || '#c9c7c0', v);
      mark(g, x, (on ? 5 : 3.6) * z ** 0.4);
    }
    if (pin && !pin.area) { circle(g, X(pin.x), Y(pin.y), 11 * Math.max(1, z ** 0.3)); g.lineWidth = 2.5; g.strokeStyle = INK; g.stroke(); }
    S.rings = S.rings.filter((o) => ms - o.from < RING_MS);
    for (const o of S.rings) {
      const u = (ms - o.from) / RING_MS, x = S.items.get(o.item);
      if (u < 0 || !x) continue;
      circle(g, X(x.x), Y(x.y), (o.change ? 8 + 34 * u : 8 + 30 * (1 - u)) * Math.max(1, z ** 0.3));
      g.lineWidth = 3.2 * (1 - u) + 0.7; g.strokeStyle = fade(o.colour, o.change ? 1 - u : Math.min(1, u * 3) * (1 - u * 0.5)); g.stroke();
    }
    for (const l of labels.values()) {
      g.globalAlpha = l.a;
      font(g, l.px, l.weight);
      g.lineWidth = 4.5; g.strokeStyle = fade(BG, 0.85); g.strokeText(l.text, l.x, l.y);
      g.fillStyle = fade(INK, l.alpha * (S.resting ? 0.75 : 1)); g.fillText(l.text, l.x, l.y);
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
  function paint(dt, ms) {
    pan(dt); seats();
    let moving = walk(dt, ms) || cam.on;
    const busy = new Set(S.actors.filter((a) => !a.gone && !a.asleep && a.at).map((a) => a.at.area));
    glow.forEach((v, i) => { const to = busy.has(i) ? 1 : 0; if (v !== to) { glow[i] = S.page.calm.matches ? to : v + cl(to - v, -dt * 2.5, dt * 2.5); moving = true; } });
    if (name(dt)) moving = true;
    if (S.lowDirty) drawLow();
    drawTop(ms);
    placeCard();
    return moving;
  }
  window.liveMap = { show, update, hide, byHand: () => hand };
})();
