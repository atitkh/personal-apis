// The transit view of a live screen (live.js shows it when a screen's view is "transit"): a line for each project with what was touched
// lately as its stations, and the agents riding along them. window.liveTransit has show, update and hide, like window.liveMap; layout.js
// says where everything lies and scene.js does what both views share. Below lie the lines, the stations and their names; above it what lives.
(() => {
  'use strict';
  const { S, INK, BG, RING_MS, SMALL, cl, fade, font, wide, clip, circle, agentsFirst, sizes, drawFace, drawClock, drawStrip, crew, show, update, hide } = window.liveScene({ leave, take, go, light, hold, look, paint, still, mark: () => links });
  const COLOURS = ['#4b7fc4', '#bd5a7e', '#cfa63a', '#5e9c76', '#8a78c0', '#b0744f'];
  const HOUR = 3600000, SLIDE_MS = 1000, FADE_MS = 2000, PATIENCE_MS = 10000, SPEED = 0.9, POINTS = 64, PIECES = 28, CLOCK_H = 44, FACE = 19;

  let want = [], links = [], sees = ''; // what the hub says: the lines, and pairs of stations; kept when he swipes away
  let keep = new Map(), hues = new Map(); // line -> its part of the screen and its colour, while it is there
  let geo = null, laid = '', size = '', pending = 0, tried = new Set(); // where all lies now, and since when something else is wanted
  let slide = null, lit = [], below = '';

  /* ---------- ways ---------- */
  const mid = (a, b, t) => a + (b - a) * t;
  const ease = (u) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) ** 2);
  function way(points) { const at = [0]; for (let i = 1; i < points.length; i++) at.push(at[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])); return { points, at, len: at[at.length - 1] }; }
  function spot(w, d) {
    let i = 1;
    while (i < w.at.length - 1 && w.at[i] < d) i++;
    if (w.points.length < 2) return w.points[0];
    const t = cl((d - w.at[i - 1]) / (w.at[i] - w.at[i - 1] || 1));
    return [0, 1].map((k) => mid(w.points[i - 1][k], w.points[i][k], t));
  }
  function piece(w, d0, d1) {
    if (d0 > d1) return piece(w, d1, d0).reverse();
    return [spot(w, d0), ...w.points.filter((_, i) => w.at[i] > d0 && w.at[i] < d1), spot(w, d1)];
  }
  // How far along the way a point of it lies
  function along(w, [x, y]) {
    let best = [Infinity, 0];
    for (let i = 1; i < w.points.length; i++) {
      const [p, q] = [w.points[i - 1], w.points[i]], l = w.at[i] - w.at[i - 1] || 1, t = cl(((x - p[0]) * (q[0] - p[0]) + (y - p[1]) * (q[1] - p[1])) / l / l);
      const far = Math.hypot(mid(p[0], q[0], t) - x, mid(p[1], q[1], t) - y);
      if (far < best[0]) best = [far, w.at[i - 1] + t * l];
    }
    return best[1];
  }
  const even = (w) => way(Array.from({ length: POINTS }, (_, i) => spot(w, w.len * i / (POINTS - 1))));

  /* ---------- where it lies ---------- */
  const manned = (s) => s.agents.length > 0 || s.helpers.length > 0;
  function region() { const top = S.free.clock ? CLOCK_H : 0; return [S.free.x, S.free.y + top, S.free.w, S.free.h - top]; }
  function take(d) {
    if (d.screen.sees !== sees) { sees = d.screen.sees; want = []; links = []; keep = new Map(); hues = new Map(); }
    if (d.transit) { want = d.transit.lines; links = d.transit.links; }
    for (const s of want.flatMap((l) => l.stations)) if (S.items.has(s.id)) Object.assign(S.items.get(s.id), s);
    if (geo) for (const l of geo.lines) l.name = (want.find((x) => x.id === l.id) || l).name;
    const ms = performance.now(), sized = `${S.W} ${S.H}`;
    const missing = want.flatMap((l) => l.stations).some((s) => manned(s) && !S.items.has(s.id) && !tried.has(s.id));
    if (wanted() === laid && !missing) pending = 0; else pending = pending || ms;
    if (pending) { if (!geo || size !== sized || document.hidden || S.page.calm.matches) lay(ms, true); else hold(ms); }
    size = sized;
    return d.transit ? d.transit.moves : null;
  }
  const wanted = () => JSON.stringify([region(), want.map((l) => [l.id, l.stations.map((s) => s.id)])]);
  const riding = (ms) => S.actors.some((a) => a.ride && ms < a.came);
  // Nobody sets out while the lines have to change: who is under way arrives, then all slides to its new place
  function hold(ms) {
    if (pending && (!riding(ms) || ms - pending > PATIENCE_MS)) { lay(ms, false); crew(); }
    return pending > 0;
  }
  function lay(ms, atOnce) {
    const [x, y, w, h] = region(), move = ([p, q]) => [p + x, q + y];
    const out = window.transitLayout(want.map((l) => ({ ...l, stations: l.stations.map((s) => ({ ...s, last: s.at + (manned(s) ? 9e15 : 0) })) })), w, h, { keep });
    keep = out.parts;
    hues = new Map([...hues].filter(([id]) => keep.has(id)));
    for (const p of out.paths) if (!hues.has(p.id)) hues.set(p.id, [...COLOURS.keys()].find((i) => ![...hues.values()].includes(i)) || 0);
    const before = geo, was = S.items;
    geo = { hub: move([out.hub.x, out.hub.y]), lines: out.paths.map((p) => { const own = way(p.points.map(move)); return { id: p.id, name: p.name, colour: COLOURS[hues.get(p.id)], way: own, even: even(own), chip: [...move(p.chip), p.chip[2]] }; }) };
    S.items = new Map(out.stations.map(({ last, ...s }) => { const p = move([s.x, s.y]), l = lineOf(s); return [s.id, { ...s, x: p[0], y: p[1], d: along(l.way, p), alpha: 1 }]; }));
    tried = new Set(want.flatMap((l) => l.stations).map((s) => s.id).filter((id) => !S.items.has(id)));
    for (const l of lit) l.cut = l.cut || ms;
    slide = atOnce || !before ? null : { from: ms, before, was };
    if (!slide) still();
    laid = wanted(); pending = 0; S.dirty = S.lowDirty = true;
    drift(ms);
  }
  const lineOf = (s) => geo.lines.find((l) => l.id === s.line);
  // The lines and stations on their way to the new places; true while they are
  function drift(ms) {
    if (!slide) return false;
    const u = cl((ms - slide.from) / SLIDE_MS), t = ease(u);
    for (const l of geo.lines) {
      const old = slide.before.lines.find((o) => o.id === l.id);
      l.now = old && u < 1 ? way(l.even.points.map((p, i) => [0, 1].map((k) => mid(old.even.points[i][k], p[k], t)))) : l.way;
      l.shift = old ? [0, 1].map((k) => mid(old.chip[k], l.chip[k], t)) : null;
      l.alpha = old ? 1 : t;
    }
    for (const s of S.items.values()) {
      const l = lineOf(s), old = slide.was.get(s.id), had = old && old.line === s.line && slide.before.lines.find((o) => o.id === s.line), to = s.d / l.way.len;
      [s.x, s.y] = u < 1 ? spot(l.now, l.now.len * (had ? mid(old.d / had.way.len, to, t) : to)) : spot(l.way, s.d);
      s.alpha = had ? 1 : t;
    }
    S.lowDirty = true;
    if (u < 1) return true;
    slide = null;
    for (const l of geo.lines) l.now = l.shift = null, l.alpha = 1;
    return true; // the last picture is drawn once more
  }

  /* ---------- who rides ---------- */
  function go(a, id, ms) {
    const x = S.items.get(id), from = S.items.get(a.item);
    if (!x) return;
    a.ride = null;
    if (a.x !== null && !S.page.calm.matches) {
      const l = lineOf(x), start = slide ? slide.from + SLIDE_MS : ms;
      const w = way(from && from.line === x.line ? piece(l.way, from.d, x.d) : [...(from ? piece(lineOf(from).way, from.d, 0) : a.at ? [[a.at.x, a.at.y]] : []), geo.hub, ...piece(l.way, 0, x.d)]);
      a.ride = { way: w, start: Math.max(ms, start), took: cl(w.len / SPEED, 400, 1200), prev: from ? a.item : null };
      lit.push({ ...a.ride, colour: a.colour, thin: Boolean(a.helper) });
      ms = a.ride.start + a.ride.took;
      S.rings.push({ item: id, colour: a.colour, change: true, from: ms });
    }
    Object.assign(a, { item: id, at: { x: x.x, y: x.y }, came: ms, spot: 0 });
  }
  // A station where somebody already stands; on arrival it lights up by itself
  function light(a, m, ms, ring) {
    if (!ring || m.quiet || a.item !== m.item || a.came >= ms || S.page.calm.matches) return;
    S.rings.push({ item: m.item, colour: a.colour, change: m.change, from: ms });
  }
  function still() { lit = []; for (const a of S.actors) if (a.ride) { a.ride = null; a.came = Math.min(a.came, performance.now()); } }
  function look() {
    const rest = !S.actors.some((a) => !a.gone && !a.asleep);
    if (rest !== S.resting) { S.resting = rest; S.dirty = true; }
    S.low.classList.toggle('dim', rest);
  }
  function leave() { geo = slide = null; lit = []; laid = size = below = ''; pending = 0; tried = new Set(); }

  // Beside each other on a station, helpers after their agent; smaller when there are many
  function seats() {
    const on = new Map();
    for (const a of S.actors) if (!a.gone) { const id = a.at ? a.item : ''; on.set(id, [...(on.get(id) || []), a]); }
    for (const [id, here] of on) {
      const first = (a) => (a.helper && here.find((b) => b.key === a.helper.key)) || a;
      here.sort((a, b) => first(a).came - first(b).came || first(a).order - first(b).order || agentsFirst(a, b) || a.came - b.came);
      const r = (a) => FACE * (a.helper ? SMALL : 1), room = id ? (S.items.get(id) || { w: 100 }).w + 8 : 300, all = here.reduce((n, a) => n + 2.3 * r(a), 0), k = cl(room / all, 0.55, 1);
      let x = -all * k / 2;
      for (const a of here) { a.r = r(a) * k; a.tx = x + 1.15 * a.r; x += 2.3 * a.r; }
    }
  }
  // True while someone rides, comes or goes
  function walk(dt, ms) {
    const calm = S.page.calm.matches;
    let moving = sizes(dt);
    for (const a of S.actors) {
      const here = S.items.get(a.item), ride = a.ride;
      let [x, y] = a.at ? [a.at.x, a.at.y] : [geo.hub[0], geo.hub[1] - 32];
      let seat = a.tx;
      a.look = [0, 0];
      if (ride && ms < a.came) {
        const u = cl((ms - ride.start) / ride.took), prev = S.items.get(ride.prev);
        [x, y] = !u && prev ? [prev.x, prev.y] : spot(ride.way, ride.way.len * ease(u));
        if (u && u < 0.7) seat = 0;
        if (u && a.x !== null) a.look = [x + a.dx - a.x, y - 6 - a.y].map((v) => cl(v / 60, -0.2, 0.2));
        moving = true;
      } else {
        if (ride) { a.ride = null; moving = true; } // the last picture is drawn once more
        if (here) { a.at = { x: here.x, y: here.y }; [x, y] = [here.x, here.y]; }
      }
      if (a.x === null || calm || Math.abs(seat - a.dx) < 0.4) a.dx = seat; else { a.dx += (seat - a.dx) * Math.min(1, dt * 12); moving = true; }
      a.x = x + a.dx; a.y = y - 6;
    }
    return moving;
  }

  /* ---------- drawing ---------- */
  function trace(g, points) { g.beginPath(); points.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); }
  // A name on at most two lines
  function two(text, px, weight, w) {
    const rows = [''];
    for (const part of text.split(/(?<=[/ _-])/)) { if (rows[rows.length - 1] && wide((rows[rows.length - 1] + part).trimEnd(), px, weight) > w) rows.push(''); rows[rows.length - 1] += part; }
    return (rows.length > 2 ? [rows[0], rows.slice(1).join('')] : rows).map((r) => clip(r.trim(), px, weight, w));
  }
  function drawLow() {
    S.lowDirty = false;
    const g = S.L, now = S.page.now(), on = new Set(S.actors.filter((a) => !a.gone && a.at && !(a.ride && performance.now() < a.came)).map((a) => a.item));
    g.setTransform(S.K, 0, 0, S.K, 0, 0);
    g.clearRect(0, 0, S.W, S.H);
    g.lineCap = g.lineJoin = 'round'; g.textAlign = 'center';
    const line = (l, w, alpha) => { g.globalAlpha = alpha; trace(g, w.points); g.lineWidth = 10; g.strokeStyle = l.colour; g.stroke(); };
    const gone = slide ? 1 - cl((performance.now() - slide.from) / SLIDE_MS * 2) : 0;
    if (gone) for (const l of slide.before.lines) if (!geo.lines.some((x) => x.id === l.id)) line(l, l.way, gone);
    for (const l of geo.lines) line(l, l.now || l.way, l.alpha ?? 1);
    const station = (s, alpha) => {
      const strong = on.has(s.id), px = strong ? 14 : 13.5, weight = strong ? 600 : 500, old = now - s.at > HOUR;
      g.globalAlpha = alpha;
      circle(g, s.x, s.y, 8.5); g.fillStyle = BG; g.fill(); g.lineWidth = 3.6; g.strokeStyle = old && !strong ? '#b5b4b0' : INK; g.stroke();
      font(g, px, weight); g.fillStyle = fade(INK, strong ? 1 : old ? 0.5 : 0.69);
      two(s.kind === 'folder' ? S.page.folderName(s.name, 34) : s.name, px, weight, s.w).forEach((t, i) => g.fillText(t, s.x, s.y + 27 + i * 15));
    };
    if (gone) for (const s of slide.was.values()) if (!S.items.has(s.id)) station(s, gone);
    for (const s of S.items.values()) station(s, s.alpha);
    g.globalAlpha = 1;
    const [hx, hy] = geo.hub;
    g.beginPath(); g.roundRect(hx - 26, hy - 16, 52, 32, 16); g.fillStyle = BG; g.fill(); g.lineWidth = 4; g.strokeStyle = INK; g.stroke();
    font(g, 14, 600); g.fillStyle = INK; g.fillText('Hub', hx, hy + 5);
    for (const l of geo.lines) {
      const [x, y] = l.shift || l.chip, s = l.chip[2], text = clip(l.name, 14, 600, Math.max(60, S.free.w / 2 - 90)), w = wide(text, 14, 600) + 22;
      g.globalAlpha = l.alpha ?? 1;
      g.beginPath(); g.roundRect(s > 0 ? x : x - w, y - 38, w, 25, 12); g.fillStyle = l.colour; g.fill();
      font(g, 14, 600); g.fillStyle = '#fff'; g.fillText(text, x + s * w / 2, y - 21);
    }
    g.globalAlpha = 1; g.textAlign = 'left';
  }
  function drawTop(ms) {
    const g = S.T, order = [...S.actors].sort((a, b) => agentsFirst(b, a));
    g.setTransform(S.K, 0, 0, S.K, 0, 0);
    g.clearRect(0, 0, S.W, S.H);
    g.lineJoin = 'round'; g.lineCap = 'butt';
    lit = lit.filter((l) => ms < l.start + l.took + FADE_MS && !(l.cut && ms - l.cut > 250));
    for (const l of lit) for (let i = 0; i < PIECES; i++) {
      const past = ms - l.start - l.took * (i + 1) / PIECES;
      if (past < 0) break;
      const u = (1 - past / FADE_MS) * (l.cut ? 1 - (ms - l.cut) / 250 : 1);
      if (u <= 0) continue;
      trace(g, piece(l.way, l.way.len * ease(i / PIECES), l.way.len * ease((i + 1) / PIECES)));
      g.lineWidth = l.thin ? 5 : 10; g.strokeStyle = fade(l.colour, 0.95 * u); g.stroke();
    }
    g.lineCap = 'round';
    const stand = new Map(order.filter((a) => !a.gone && !a.asleep && a.at && !a.ride).map((a) => [a.item, a]));
    g.setLineDash([1, 6]);
    for (const [p, q] of links) {
      const a = stand.get(p) || stand.get(q), [s, t] = [S.items.get(p), S.items.get(q)];
      if (!a || !s || !t || slide) continue;
      const [dx, dy] = [t.x - s.x, t.y - s.y];
      g.beginPath(); g.moveTo(s.x, s.y); g.quadraticCurveTo(s.x + dx / 2 - dy * 0.14, s.y + dy / 2 + dx * 0.14, t.x, t.y);
      g.lineWidth = 2; g.strokeStyle = fade(a.colour, 0.6); g.stroke();
    }
    g.setLineDash([]);
    // The lit line and the curves end at a station, not on it
    const over = new Set([...lit.length ? S.items.keys() : [], ...links.flat(), ...stand.keys()]);
    for (const id of over) { const s = S.items.get(id); if (!s) continue; g.globalAlpha = s.alpha; circle(g, s.x, s.y, 8.5); g.fillStyle = BG; g.fill(); g.lineWidth = 3.6; g.strokeStyle = stand.has(id) ? stand.get(id).colour : INK; g.stroke(); }
    g.globalAlpha = 1;
    if (lit.length) { const [x, y] = geo.hub; g.beginPath(); g.roundRect(x - 26, y - 16, 52, 32, 16); g.fillStyle = BG; g.fill(); g.lineWidth = 4; g.strokeStyle = INK; g.stroke(); font(g, 14, 600); g.textAlign = 'center'; g.fillStyle = INK; g.fillText('Hub', x, y + 5); g.textAlign = 'left'; }
    S.rings = S.rings.filter((o) => ms - o.from < RING_MS);
    for (const o of S.rings) {
      const u = (ms - o.from) / RING_MS, s = S.items.get(o.item);
      if (u < 0 || !s) continue;
      circle(g, s.x, s.y, o.change ? 9 + 30 * u : 9 + 26 * (1 - u));
      g.lineWidth = 3.2 * (1 - u) + 0.7; g.strokeStyle = fade(o.colour, o.change ? 1 - u : Math.min(1, u * 3) * (1 - u * 0.5)); g.stroke();
    }
    for (const a of order) if (a.size > 0) drawFace(g, a, a.x, a.y, a.r * a.size, a.colour, BG, 0.16, a.look, ms);
    drawClock(g);
    drawStrip(g, ms);
  }
  function paint(dt, ms) {
    const slid = drift(ms);
    seats();
    const moving = walk(dt, ms) || slid;
    const now = JSON.stringify([Math.floor(S.page.now() / 60000), geo.lines.map((l) => l.name), [...S.items.values()].map((s) => [s.name, s.at]), S.actors.map((a) => [a.gone, a.item, Boolean(a.ride)])]);
    if (S.lowDirty || now !== below) { below = now; drawLow(); }
    drawTop(ms);
    return moving || lit.length > 0;
  }
  window.liveTransit = { show, update, hide };
})();
