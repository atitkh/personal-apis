// The live screen. It listens to /live/stream (or asks /live/data every few seconds when it cannot) and moves the same tiles between a few layouts:
//   needs you  a fresh task waits for the admin: yellow over most of the screen, the agents small beside it
//   working    the agents share the space; beside them the clock and the last things read and changed
//   resting    nobody works: a large clock and what the day looked like; after QUIET_MS without anything only the clock is left
(() => {
  'use strict';
  const POLL_MS = 4000;
  const TOOL_HOLD_MS = 4000;
  const QUIET_MS = 30 * 60000;
  const PAD = 20, GAP = 14, HOUR = 3600000;
  const shell = parent !== window && parent.liveShell;
  if (!shell) { location.replace(`./${location.hash}`); return; } // opened by itself
  const token = shell.token ? shell.token() : location.hash.slice(1); // an outer page from before `token` puts it in this address
  let wake = 'asking';
  const version = new URL(document.currentScript.src).searchParams.get('v');
  const stage = document.getElementById('stage');
  const message = document.getElementById('message');
  const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  let data = null, skew = 0, failed = 0, stopped = false, W = 1280, H = 800;
  const now = () => Date.now() + skew;
  const minutes = (ms) => { const m = Math.floor(ms / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${Math.floor(m / 1440)} d`; };
  const ago = (at) => { const s = minutes(now() - at); return s === 'just now' ? s : `${s} ago`; };
  const many = (n, one, more) => `${n} ${n === 1 ? one : more || `${one}s`}`;
  const clockText = (t) => new Intl.DateTimeFormat(navigator.language, { hour: 'numeric', minute: '2-digit', timeZone: data && data.tz }).format(t).replace(/\s?[AP]M/i, '');

  /* ---------- tiles ---------- */
  const tiles = new Map();

  /* ---------- movement ---------- */
  // Each plays once, when something changes; nothing loops. A device that asks for less motion gets none.
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const EASE = 'cubic-bezier(.22, .9, .24, 1)';
  const play = (e, frames, ms, delay = 0, more = {}) => (e && !calm.matches ? e.animate(frames, { duration: ms, delay, easing: EASE, fill: 'backwards', ...more }) : null);
  const rise = (e, delay = 0, ms = 420) => play(e, [{ opacity: 0, translate: '0 18px' }, { opacity: 1, translate: '0 0' }], ms, delay);
  // Words that changed: the old ones lift out where they were while the new ones settle in
  function words_(t, selector, before) {
    const now_ = t.querySelector(selector);
    // Nothing to do when they were or are now not on show (a small tile has no note)
    if (!before || !now_ || !before.at.width || !now_.offsetWidth || before.textContent === now_.textContent || calm.matches) return;
    const ghost = before.cloneNode(true);
    ghost.classList.add('ghost');
    Object.assign(ghost.style, { left: `${before.at.left}px`, top: `${before.at.top}px`, width: `${before.at.width}px` });
    now_.parentNode.append(ghost);
    play(ghost, [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 -16px' }], 240, 0, { fill: 'forwards' }).finished.then(() => ghost.remove(), () => ghost.remove());
    rise(now_, 200);
  }
  const held = (t, selector) => { const e = t.querySelector(selector); if (e) e.at = { left: e.offsetLeft, top: e.offsetTop, width: e.offsetWidth }; return e; };
  // While a tile changes size its words are already laid out for where it is going, so nothing re-wraps on the way
  function settle(t, from, w) {
    if (!from || Math.abs(from - w) < 40 || calm.matches || !t.matches('.agent, .ask') || t.matches('.sheet, .one, .shows')) return;
    const s = getComputedStyle(t);
    t.style.setProperty('--inner', `${w - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)}px`);
    t.classList.add('moving');
    clearTimeout(t.settled);
    t.settled = setTimeout(() => t.classList.remove('moving'), 1050);
    for (const c of t.children) if (!c.classList.contains('ghost')) play(c, [{ opacity: .3 }, { opacity: 1 }], 800);
  }
  // A tick that draws itself
  function tick() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('class', 'drawn');
    for (const [tag, attrs, ms, delay] of [['circle', { cx: 50, cy: 50, r: 42 }, 650, 120], ['path', { d: 'M31 52l13 13 26-29' }, 420, 620]]) {
      const e = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      e.setAttribute('pathLength', '100');
      svg.append(e);
      play(e, [{ strokeDashoffset: 100 }, { strokeDashoffset: 0 }], ms, delay);
    }
    return svg;
  }
  function tile(id, cls) {
    let t = tiles.get(id);
    if (!t) { t = el('section', `tile hid ${cls}`); t.sig = ''; tiles.set(id, t); stage.append(t); t.getBoundingClientRect(); }
    return t;
  }
  const place = (t, x, y, w, h, small) => { const from = t.classList.contains('hid') ? 0 : t.w; Object.assign(t.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` }); t.w = w; t.h = h; t.classList.remove('hid'); t.classList.toggle('small', Boolean(small)); t.seen = true; settle(t, from, w); };
  // Only rebuilt when its words change, so that nothing flickers and animations run on.
  const fill = (t, sig, make) => { if (t.sig !== sig) { t.sig = sig; t.replaceChildren(...make()); } };

  /* ---------- the faces that show the work ---------- */
  // Drawn by faces.js: the big one on a tile and the small ones in the project boxes. The state follows from what the agent does now
  // (work, optional in the data); a call to the hub shows for a moment in between.
  const HOLD_MS = 1200, STEP_MS = 4000, PAUSED_MS = 20000, FLASH_MS = { changed: 1300, reading: 2800, searching: 2800 }, BEAT_MS = 28;
  // kind of work: the state of the face, the words while it goes on and afterwards, and whether it changes something
  const KINDS = {
    editing: ['typing', 'editing', 'edited', true], scripting: ['typing', 'writing a script', 'wrote a script', true], reading: ['reading', 'reading', 'read'],
    searching: ['searching', 'searching', 'searched'], browsing: ['searching', 'browsing', 'browsed'], testing: ['testing', 'testing', 'tested'],
    building: ['building', 'building', 'built'], running: ['running', 'running', 'ran'], looking: ['looking', 'looking at pictures', 'looked at pictures'],
    drawing: ['looking', 'drawing', 'drew', true], saving: ['saving', 'saving', 'saved', true], deploying: ['deploying', 'deploying', 'deployed', true],
  };
  const kindOf = (kind) => KINDS[kind] || ['running', 'working', 'worked'];
  const helpersOf = (a) => (a.work && a.work.helpers) || [];
  // The last sign of life. Work that is still running is one, however long it takes
  const lastOf = (a) => (!a.work ? a.last : a.work.running || helpersOf(a).length ? now() : Math.max(a.last, a.work.at));
  const isSearch = (e) => Boolean(e.search || (e.tool && /search/i.test(`${e.what} ${e.doing || ''}`)));
  // Words that change with every step stay long enough to be read. False: too early, `again` is called when it is time
  function due(o, said, again) {
    if (o.said === said) return true;
    const left = HOLD_MS - (Date.now() - (o.saidAt || 0));
    clearTimeout(o.later);
    if (left > 0) { o.later = setTimeout(again, left); return false; }
    o.said = said; o.saidAt = Date.now();
    return true;
  }
  // The end of a folder says the most
  function folderName(name, most) {
    const parts_ = String(name).split('/');
    while (parts_.length > 1 && parts_.join('/').length + 2 > most) parts_.shift();
    const short = parts_.join('/');
    return short === name ? name : `…/${short}`;
  }

  const mugs = new Set();
  let asking = new Set(), covered = false, front = null, zoom = 1, beat = 0, frameAsked = 0, painted = 0;
  function mug(key, r, cls = '') {
    const canvas = el('canvas'), size = Math.ceil(r * 2 * liveFaces.SPACE);
    canvas.style.width = canvas.style.height = `${size}px`;
    return { key, r, size, canvas, e: el('span', `face mug ${cls}`, canvas), state: null, since: 0, flash: null, look: 0 };
  }
  // The face of a helper, the same everywhere: its kind of work, and it thinks between two steps. A row does not say whether a step goes on, work does
  function helperState(h) {
    const a = h.running === undefined && data.working.find((w) => w.key === h.key), x = (a && helpersOf(a).find((q) => q.id === h.id)) || h;
    return x.running === false && now() - x.at >= STEP_MS ? 'thinking' : kindOf(x.kind)[0];
  }
  // alone: its helpers have faces of their own (the boxes, the map, the line on a tile), so this one shows only what it does itself
  function stateOf(key, alone) {
    const a = data.working.find((w) => w.key === key);
    if (!a) return 'awake';
    if (a.done) return 'done';
    if (asking.has(key)) return 'needs';
    const idle = now() - lastOf(a), w = a.work;
    if (idle > QUIET_AFTER_MS) return 'asleep';
    if (!w) return 'awake';
    if (!alone && helpersOf(a).length) return 'helpers';
    if (w.running || now() - w.at < STEP_MS) return kindOf(w.kind)[0];
    if (w.waiting) return 'awake';
    // While it has helpers `last` is theirs too
    const still = helpersOf(a).length ? now() - Math.max(w.at || 0, a.recent[0] ? a.recent[0].at : 0) : idle;
    return still > PAUSED_MS && still < THINK_MS ? 'thinking' : 'awake';
  }
  // For a moment, over what it does otherwise. A change is not lost to a read right after it
  function feel(f, state) {
    if (f.flash && f.flash.state === 'changed' && !f.flash.until && state !== 'changed') return;
    f.flash = { state, until: 0 };
    wake_();
  }
  // Takes the next state when the last one has had its time; gives the milliseconds until it has to look again
  // What goes round goes on where it was when it comes back, so that short steps in between do not show its first second again and again
  const LOOPS = new Set(['reading', 'searching', 'typing', 'testing', 'building', 'running', 'looking', 'thinking', 'saving', 'deploying', 'helpers']);
  // t: how long the state has run in all; age: since it came this time. In seconds
  function faceTime(f, ms) { const age = (ms - f.since) / 1000; return { t: age + ((f.ran && f.ran[f.state]) || 0), age }; }
  function settleFace(f, ms) {
    if (f.flash && f.flash.until && ms >= f.flash.until) f.flash = null;
    const is = f.helper ? helperState(f.helper) : stateOf(f.key, f.alone);
    if (is === 'needs' || is === 'done') f.flash = null;
    const want = f.flash ? f.flash.state : is, had = ms - f.since;
    const again = want === 'changed' && !f.flash.until; // hops for every change
    if ((want !== f.state || again) && f.state && had < HOLD_MS) return HOLD_MS - had;
    if (want !== f.state || again) {
      if (LOOPS.has(f.state)) (f.ran || (f.ran = {}))[f.state] = faceTime(f, ms).t;
      Object.assign(f, { state: want, since: ms });
    }
    if (f.flash && !f.flash.until) f.flash.until = ms + FLASH_MS[want];
    return f.flash ? f.flash.until - ms : 1000;
  }
  const wake_ = () => { if (mapOn) return; clearTimeout(beat); beat = setTimeout(() => { if (!frameAsked) frameAsked = requestAnimationFrame(paint); }, Math.max(0, BEAT_MS - (performance.now() - painted))); };
  // At most about 30 times a second, and only while a face on show moves; otherwise it looks once a second whether there is another state
  function paint() {
    frameAsked = 0;
    if (!data || document.hidden || mapOn) return;
    const ms = painted = performance.now(), k = zoom * Math.min(2, devicePixelRatio || 1);
    let wait = 1000;
    for (const f of mugs) {
      if (!f.e.isConnected) { mugs.delete(f); continue; }
      if ((covered && f.tile !== front) || f.tile.classList.contains('hid')) continue;
      wait = Math.min(wait, settleFace(f, ms));
      const { t, age } = faceTime(f, ms), next = calm.matches ? Infinity : liveFaces.next(f.state, t);
      const a = f.state === 'helpers' && data.working.find((w) => w.key === f.key);
      const helpers = a ? helpersOf(a).map((h) => ({ state: helperState(h) })) : [];
      const sig = [f.state, f.since, k, f.colour, f.ground, f.look, helpers.map((h) => h.state)].join();
      wait = Math.min(wait, next ? next * 1000 : BEAT_MS);
      if (next && f.sig === sig) continue;
      f.sig = next ? sig : ''; // the picture it comes to rest in is drawn once more
      const px = Math.round(f.size * k), ctx = f.canvas.getContext('2d');
      if (f.canvas.width !== px) f.canvas.width = f.canvas.height = px;
      ctx.setTransform(px / f.size, 0, 0, px / f.size, 0, 0);
      ctx.clearRect(0, 0, f.size, f.size);
      liveFaces.draw(ctx, { x: f.size / 2, y: f.size / 2, r: f.r, colour: f.colour, ground: f.ground, rim: f.rim, look: [0, f.look], state: f.state, t: calm.matches ? liveFaces.still(f.state) : t, age: calm.matches ? 1 : age, helpers, shape: f.helper && 'square' });
    }
    clearTimeout(beat);
    beat = setTimeout(() => { if (!frameAsked) frameAsked = requestAnimationFrame(paint); }, wait);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake_(); });
  calm.addEventListener('change', wake_);
  // The page's colours of an agent, from live.css
  const hues = new Map();
  const hue = (e, colour) => { if (!hues.has(colour)) hues.set(colour, getComputedStyle(e).getPropertyValue('--c').trim()); return hues.get(colour); };
  function mugOn(t, a, quiet) {
    const f = t.mug || (t.mug = mug(a.key, 20));
    Object.assign(f, { tile: t, colour: quiet ? '#d9cfc9' : '#15130e', ground: quiet ? '#2b201b' : hue(t, a.colour) });
    mugs.add(f);
    return f;
  }

  // The largest size at which a heading fits its tile
  function heading(t, text, max, room) {
    const h = t.querySelector('h1');
    const inner = t.w - (t.classList.contains('ask') ? 72 : 56);
    let size = max, lines = 1;
    for (; size > 22; size -= 2) { const perLine = inner / (size * 0.5); lines = Math.ceil(text.length / perLine * 1.12); const longest = Math.max(...text.split(' ').map((w) => w.length)); if (lines * size * 1.05 <= room && longest <= perLine) break; }
    h.style.fontSize = `${size}px`;
    h.style.webkitLineClamp = String(Math.max(1, Math.floor(room / (size * 1.05))));
  }
  function agent(a, x, y, w, h, small, waiting) {
    const t = tile(`a:${a.key}`, `agent c${a.colour}`);
    t.who = a.name;
    const before = [held(t, 'h1'), held(t, '.note p')];
    place(t, x, y, w, h, small);
    const head = a.head || { title: 'Working', sub: (a.work && a.work.project) || '' }; // seen only by its own work
    const title = a.task ? a.task.title || 'Working on a task' : head.title;
    const where = a.picked ? `picked up from ${a.picked}` : a.task ? a.task.project || '' : head.sub;
    const did = [a.reads && `read ${many(a.reads, 'thing')}`, a.changes && `changed ${a.changes}`].filter(Boolean).join(', ');
    const small2 = a.note ? ago(a.note.at) : 'so far';
    const text = a.note ? a.note.text : did ? `${did[0].toUpperCase()}${did.slice(1)}${a.areas > 1 ? `, in ${a.areas} parts of the hub` : ''}` : '';
    const quiet = Boolean(a.task) && !waiting && now() - lastOf(a) > QUIET_AFTER_MS;
    const time = waiting ? 'waiting' : quiet ? `quiet for ${minutes(now() - lastOf(a))}` : minutes(now() - a.since);
    const low = !small && h < 330, wide = w > 560;
    t.classList.toggle('quiet', quiet);
    t.classList.toggle('low', low);
    t.classList.toggle('wide', wide);
    t.classList.toggle('done', Boolean(a.done));
    t.classList.add('taps');
    t.onclick = () => openAgent(a);
    t.key = a.key;
    if (!t.path) t.path = walk();
    mugOn(t, a, quiet && !a.done);
    if (a.done) return finished(t, a, small || low);
    t.ended = 0;
    t.path.face.classList.remove('ticked');
    t.path.face.classList.toggle('sleepy', quiet);
    // The minutes are written in place: rebuilding the tile for them would move everything in it
    if (!t.help) t.help = { box: el('div', 'helpline'), text: el('span'), faces: new Map() };
    fill(t, JSON.stringify([a.name, title, where, Boolean(text), text]), () => [
      el('div', 'name', t.mug.e, el('span', '', a.name), el('span', '')), el('h1', '', title), el('div', 'where', where), el('div', 'using'), t.acts || (t.acts = el('div', 'acts')), t.help.box, text && el('div', 'note', el('small', ''), el('p', '', text)), t.path.box].filter(Boolean));
    // Before anything asks for the layout: a new heading would grow from its first size, and the rows below would be counted meanwhile
    if (low) heading(t, title, wide ? 36 : 28, wide ? 40 : 60);
    else heading(t, title, small ? 30 : wide ? 58 : 40, small ? h - 130 : Math.max(48, Math.min(h - 330, wide ? 130 : 92)));
    write(t.querySelector('.name > :last-child'), time);
    write(t.querySelector('.note small'), small2);
    // Tools can change several times a second: each stays long enough to be read
    const work = stepOf(t, a);
    const tool = usingOf(a, work);
    if (tool !== t.tool && !(Date.now() - t.toolAt < TOOL_HOLD_MS)) { t.tool = tool; t.toolAt = Date.now(); t.fresh = true; }
    if (tool !== t.tool) { clearTimeout(t.toolLater); t.toolLater = setTimeout(draw, TOOL_HOLD_MS); }
    const line = t.querySelector('.using');
    if (line.textContent !== (t.tool || '')) { line.textContent = t.tool || ''; if (t.fresh) { line.classList.remove('new'); line.getBoundingClientRect(); line.classList.add('new'); } }
    t.fresh = false;
    words_(t, 'h1', before[0]);
    words_(t, '.note p', before[1]);
    alive(t, a, small, work);
  }

  /* ---------- the signs of life on a tile ---------- */
  const ACT_H = 46, THINK_MS = 3 * 60000, QUIET_AFTER_MS = 10 * 60000, TIGHTEST = 4, HELP_H = 58, HELP_FACES = 3, HELP_MS = 380;
  // "Gitea: reading pull request", "Read the project Personal API"
  const did = (e) => { const s = el('span', ''); if (e.doing) s.append(`${e.what}: ${e.doing.charAt(0).toLowerCase()}${e.doing.slice(1)}`); else { s.append(`${e.verb} ${e.what}`); if (e.title) s.append(' ', el('b', '', e.title)); } if (e.via) s.replaceChildren(`${e.verb} `, el('b', '', e.title), ` in ${e.via}`); return s; };
  // Changes only when the words do
  const write = (e, text) => { if (e && e.textContent !== text) e.textContent = text; };
  // On a tile only what was done and to what: "Changed Day Tracker"
  const did2 = (e) => (e.work && e.title ? el('span', '', `${e.verb} `, el('b', '', e.title)) : e.doing || !e.title ? did(e) : el('span', '', `${e.verb.replace(/ (in|on)$/, '')} `, el('b', '', e.title)));
  // A tool in use is lighter, with a bar for its dot; what belongs to another project than the task says so
  const actRow = (e, short) => el('div', `act${e.tool ? ' tool' : e.change ? ' w' : ''}`, ...[el('i'), short ? did2(e) : did(e), e.aside ? el('u', '', 'not the task') : short && e.via && el('small', '', e.via), el('em', '')].filter(Boolean));
  // The agent's own work as an action: "Testing in routes/live", and when it is over "Tested in routes/live"
  function stepOf(t, a) {
    const w = a.work, waits = Boolean(w && w.waiting);
    if (!w || !(w.kind || waits)) { t.step = null; return null; } // no kind: only its helpers did something
    const o = t.step || (t.step = {}), [, doing, done, change] = kindOf(w.kind);
    const current = waits || w.running || now() - w.at < PAUSED_MS, words = waits ? 'waiting for' : current ? doing : done;
    const place = waits ? (w.helperCount > 1 ? 'its helpers' : 'its helper') : w.folder ? folderName(w.folder, 26) : w.project || '';
    if (due(o, `${words} ${place}`, draw)) o.show = { verb: `${words[0].toUpperCase()}${words.slice(1)}${place && !waits ? ' in' : ''}`, place, change: change && !waits };
    return { ...o.show, current, running: waits || w.running, at: w.at, since: !waits && w.running ? w.at : 0 }; // since: how long this step goes on
  }
  // What it does at this moment, or nothing
  const usingOf = (a, work) => (work && work.current ? [work.verb, work.place].filter(Boolean).join(' ') : a.tool ? (a.head && a.head.title.endsWith(` ${a.tool.name}`) ? a.tool.text : `${a.tool.name}: ${a.tool.text.charAt(0).toLowerCase()}${a.tool.text.slice(1)}`) : '');
  // One line for the map: what it does, or else what it did last
  function lineOf(t, a) {
    const work = stepOf(t, a), last = a.recent && a.recent[0];
    let text = usingOf(a, work);
    if (a.done) text = `Done${a.done.title ? `: ${a.done.title}` : ''}`;
    else if (now() - lastOf(a) > QUIET_AFTER_MS) text = `quiet for ${minutes(now() - lastOf(a))}`;
    else if (!text) text = work && (!last || work.at >= last.at) ? [work.verb, work.place].filter(Boolean).join(' ') : last ? did2(last).textContent : 'Working';
    if (due(t, text, draw)) t.line = text;
    return t.line;
  }
  // "Helper building in web/search", under the last actions. It comes and goes while the list above gives up or takes back the same height
  function helpLine(t, a, on) {
    const o = t.help, first = o.on === undefined, turned = !first && o.on !== on;
    if (turned) {
      const open = { height: `${HELP_H - 12}px`, marginTop: '12px', opacity: 1 }, shut = { height: 0, marginTop: 0, opacity: 0 };
      if (o.moves) o.moves.cancel();
      o.moves = play(o.box, on ? [shut, open] : [open, shut], HELP_MS, 0, { fill: 'both' });
    }
    o.on = on;
    if (!on) {
      const end = () => { if (o.on) return; o.box.hidden = true; o.box.replaceChildren(); o.faces.clear(); };
      if (turned && o.moves) o.moves.finished.then(end, () => {}); else if (first || !o.moves || o.moves.playState !== 'running') end();
      return turned;
    }
    // Each face takes 52 and a letter about 10. A narrow tile has fewer faces and less of the folder
    const inner = t.w - 56 - 8, helpers = helpersOf(a), n = a.work.helperCount || helpers.length, h = helpers[0], list = helpers.slice(0, Math.max(1, Math.min(HELP_FACES, Math.floor((inner - 170) / 52))));
    const doing = `Helper ${kindOf(h.kind)[1]}`, place = h.folder && folderName(h.folder, Math.min(26, Math.floor((inner - 52) / 9.8) - doing.length - 4));
    const said = n > 1 ? `${n} helpers at work` : place ? `${doing} in ${place}` : doing;
    if (due(o, said, draw)) write(o.text, said);
    o.faces = new Map(list.map((x, i) => [x.id ?? i, Object.assign(o.faces.get(x.id ?? i) || mug(a.key, 14), { tile: t, helper: x, colour: '#15130e', ground: hue(t, a.colour) })]));
    const all = [...[...o.faces.values()].map((f) => { mugs.add(f); return f.e; }), o.text];
    if (all.length !== o.box.children.length || all.some((e, i) => o.box.children[i] !== e)) o.box.replaceChildren(...all);
    o.box.hidden = false;
    return turned;
  }
  function alive(t, a, small, work) {
    path(t); // it has its height from here on
    // As many of the last actions as fit between the heading and the note: three, more in a very tall tile
    let room = 0;
    if (!small && !t.classList.contains('low')) {
      // Measured without the list, and with fixed gaps where the layout would otherwise stretch
      t.classList.add('measuring');
      const used = () => [...t.children].reduce((n, c) => (c === t.acts || c === t.help.box || !c.offsetHeight || c.matches('.ghost') ? n : n + c.offsetHeight + parseFloat(getComputedStyle(c).marginTop || 0)), 0);
      // A low tile gives up what matters least, one thing at a time, so that nothing runs into something else (live.css, data-tight)
      for (let tight = 0; tight <= TIGHTEST; tight++) { t.dataset.tight = tight; room = t.h - used() - 64; if (room >= -14) break; }
      t.classList.remove('measuring');
    }
    // The line about its helpers costs rows of the list, but not the last one and no words of the note. Without it they sit on the big face
    const line = helpersOf(a).length > 0 && room - HELP_H >= ACT_H, turned = helpLine(t, a, line);
    if (line) room -= HELP_H;
    t.mug.alone = line;
    const low = t.classList.contains('low');
    const fits = low ? 1 : Math.max(0, Math.min(t.h > 600 ? 7 : 3, Math.floor(room / ACT_H)));
    const rowH = low ? 30 : ACT_H;
    const newest = a.recent[0];
    const have = new Map([...t.acts.children].map((r) => [Number(r.dataset.id), r]));
    const list = [...a.recent];
    if (work) { const i = work.running ? 0 : list.findIndex((e) => e.at <= work.at); list.splice(i < 0 ? list.length : i, 0, { id: 0, verb: work.verb, what: '', title: work.place, change: work.change, at: work.since || (work.current ? now() : work.at), work: true }); }
    const rows = list.slice(0, fits).map((e) => {
      const said = JSON.stringify([e.verb, e.what, e.title, e.doing, e.change, e.tool, e.aside, e.via, low]);
      let r = have.get(e.id);
      if (!r || r.dataset.said !== said) { r = actRow(e, true); r.dataset.id = e.id; r.dataset.said = said; if (t.seen_id && e.id > t.seen_id) { r.classList.add('in'); r.addEventListener('animationend', () => r.classList.remove('in'), { once: true }); } }
      const ago_ = minutes(now() - e.at).replace('just now', 'now');
      const em = r.querySelector('em'); if (em.textContent !== ago_) em.textContent = ago_;
      return r;
    });
    if (rows.length !== t.acts.children.length || rows.some((r, i) => t.acts.children[i] !== r)) t.acts.replaceChildren(...rows);
    const high = `${rows.length * rowH}px`;
    if (turned) play(t.acts, [{ height: t.acts.style.height }, { height: high }], HELP_MS);
    t.acts.style.height = high;
    const note = t.querySelector('.note');
    if (note) note.style.top = low ? `${t.acts.offsetTop}px` : '';
    // the line about the tool in use says the same as the list
    t.querySelector('.using').hidden = rows.length > 0;
    if (newest && t.seen_id && newest.id > t.seen_id) { hubCall(t.mug, newest); react(t.path.face, newest.change); }
    if (newest) t.seen_id = Math.max(t.seen_id || 0, newest.id);
    path(t);
  }
  // A tool says too little to show more than a search
  const hubCall = (f, e) => { if (e.change) feel(f, 'changed'); else if (isSearch(e)) feel(f, 'searching'); else if (!e.tool) feel(f, 'reading'); };
  // The walker looks around when it reads, and hops when it changed something
  function react(face, change) {
    if (change) { face.classList.remove('happy'); face.getBoundingClientRect(); face.classList.add('happy'); return; }
    [['-4px', 0], ['4px', 220], ['-3px', 440], ['0px', 660]].forEach(([x, ms]) => setTimeout(() => face.querySelectorAll('i').forEach((i) => { i.style.translate = x; }), ms));
  }

  // Once: a class left behind would play again whenever the tile around it is rebuilt
  stage.addEventListener('animationend', (e) => e.target.classList.remove('happy', 'new'));

  /* ---------- the path ---------- */
  // The last ten minutes of an agent as a line it walks: time goes to the right, a dot is something it did (filled: a change), a tick a tool it
  // used, dots without a line are quiet time. With a task the upper height is the task's project and the lower one is something else;
  // without one another thing is another height. A tool never changes the height. It stands at the end, which is now.
  const PATH_MS = 10 * 60000, SLOT = 18, PAUSE_MS = 2 * 60000, SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  function walk() {
    const lines = svg('svg', {});
    const face = el('span', 'face walker', el('i'), el('i'));
    return { box: el('div', 'path', lines, face), lines, face, newest: 0 };
  }
  function path(t) {
    if (!data || !t.path || !t.path.box.isConnected) return;
    const lane = data.lanes.find((l) => l.key === t.key);
    const flat = t.classList.contains('low') || t.classList.contains('small');
    const home = Boolean(lane && lane.home);
    const width = t.w - 56, levels = flat || home ? 2 : 3, gap = flat ? 21 : home ? 38 : 19, R = 18, kind = `${levels}${home}`;
    const end = width - R, x0 = 8, k = (end - x0) / PATH_MS, at = t.ended || now(), from = at - PATH_MS;
    // What is close together in time is one dot; the slots stand still in time, so the dots glide instead of jumping
    const slot = SLOT / k, dots = [];
    // A dot keeps the height it got: worked out afresh, the whole line would jump whenever its oldest dot leaves
    if (t.path.kind !== kind) { t.path.kind = kind; t.path.heights = new Map(); }
    const heights = new Map();
    let level = 0, thing = null;
    for (const d of (lane ? lane.dots : [])) {
      if (d.at < from || d.at > at) continue;
      if (t.path.heights.has(d.id)) level = t.path.heights.get(d.id);
      else if (d.tool) { /* stays where it is */ } else if (home) level = d.aside ? 1 : 0;
      else if (thing !== null && d.thing !== thing) { const next = d.thing % levels; level = next === level ? (level + 1) % levels : next; } else if (thing === null) level = d.thing % levels;
      if (!d.tool) thing = d.thing;
      heights.set(d.id, level);
      const n = Math.floor(d.at / slot), last = dots[dots.length - 1];
      const change = d.change && !d.tool, tool = Boolean(d.tool);
      if (last && last.n === n) { last.level = level; last.change = last.change || change; last.tool = last.tool && tool; last.id = d.id; } else dots.push({ n, at: d.at, level, change, tool, id: d.id });
    }
    t.path.heights = heights;
    const y = (l) => R + l * gap;
    for (const d of dots) { d.x = Math.max(x0, Math.min(x0 + ((d.n + 0.5) * slot - from) * k, end - R - 9)); d.y = y(d.level); }
    // The last one stands right before the face; one that would touch it gives way
    while (dots.length > 1 && dots[dots.length - 1].x - dots[dots.length - 2].x < 15) { const [a, b] = dots.slice(-2); b.change = a.change || b.change; b.tool = a.tool && b.tool; dots.splice(-2, 1); }
    // Drawn again only when something would look different: a second drawing would take a new dot's entrance away
    const sig = JSON.stringify([width, levels, dots.map((d) => [Math.round(d.x * 2), d.level, d.change, d.tool])]);
    const last = dots[dots.length - 1], seen = t.path.newest;
    if (last) t.path.newest = Math.max(seen, last.id);
    if (sig === t.path.sig) return;
    t.path.sig = sig;
    const parts = [];
    const line = (d, quiet, faint) => parts.push(svg('path', { d, class: `${quiet ? 'quiet' : ''}${faint ? ' faint' : ''}` }));
    const endY = last ? last.y : t.path.y || R;
    if (!last) line(`M${x0} ${endY}H${end - R}`, true);
    else {
      if (dots[0].x > 34) line(`M${x0} ${dots[0].y}H${dots[0].x - 16}`, true, true);
      for (let i = 1; i < dots.length; i++) { const [a, b] = [dots[i - 1], dots[i]], m = (a.x + b.x) / 2; line(a.y === b.y ? `M${a.x} ${a.y}H${b.x}` : `M${a.x} ${a.y}C${m} ${a.y} ${m} ${b.y} ${b.x} ${b.y}`, b.at - a.at > PAUSE_MS); }
      line(`M${last.x} ${last.y}H${end}`, end - last.x > 48);
    }
    for (const d of dots) parts.push(d.tool ? svg('path', { d: `M${d.x} ${d.y - 8}V${d.y + 8}`, class: `tick${seen && d.id > seen ? ' new' : ''}` }) : svg('circle', { cx: d.x, cy: d.y, r: 7, class: `${d.change ? 'full' : ''}${seen && d.id > seen ? ' new' : ''}` }));
    t.path.y = endY;
    t.path.box.style.height = `${R * 2 + (levels - 1) * gap}px`;
    t.path.lines.replaceChildren(...parts);
    Object.assign(t.path.face.style, { left: `${end - R}px`, top: `${endY - R}px` });
  }
  setInterval(() => { for (const [id, t] of tiles) if (id.startsWith('a:') && !t.classList.contains('hid')) path(t); }, 5000);

  // A finished task: what it came to, for the few minutes its tile stays
  function finished(t, a, short) {
    const d = a.done, title = d.title || 'A task';
    const facts = [d.took != null && [minutes(d.took).replace('just now', '1 min'), 'it took'], d.changes != null && [d.changes, 'changed'], d.reads != null && [d.reads, 'read']].filter(Boolean);
    const said = facts.map(([n, w]) => (w === 'it took' ? n : `${n} ${w}`)).join(', ');
    const first = t.sig && !t.sig.startsWith('done');
    t.ended = d.at + 1000;
    // The counts are written in place: a new tile for them would draw the tick again
    fill(t, `done${JSON.stringify([a.name, d.title, d.at, d.took, facts.length, short])}`, () => [
      el('div', 'name', t.mug.e, el('span', '', a.name), el('span', '', clockText(d.at))),
      el('div', 'did', tick(), el('b', '', 'Done')), el('h1', '', title),
      short ? el('div', 'sums', said) : el('div', 'sums', ...facts.map(([n, w]) => el('div', '', el('b', '', String(n)), el('span', '', w)))),
      !short && t.path.box].filter(Boolean));
    const sums = t.querySelector('.sums');
    if (short) write(sums, said); else facts.forEach(([n], i) => write(sums.children[i].firstChild, String(n)));
    heading(t, title, short ? 26 : 32, short ? 58 : 72);
    t.path.face.classList.add('ticked');
    path(t);
    if (first) t.querySelectorAll('.did b, h1, .sums').forEach((e, i) => rise(e, 200 + i * 120));
  }

  /* ---------- one agent, opened by a tap ---------- */
  let opened = null, closing = 0;
  function closeAgent() { clearTimeout(closing); if (opened) { opened = null; draw(); } }
  function stay() { clearTimeout(closing); closing = setTimeout(closeAgent, 60000); }
  async function openAgent(a) {
    const s = opened = { key: a.key, colour: a.colour, name: a.name, from: tiles.get(`a:${a.key}`), info: null, stamp: stampOf(a.key) };
    stay(); draw();
    await loadAgent(s);
  }
  // Changes when there is something new about this agent, or when what may be shown changes
  const stampOf = (key) => JSON.stringify([data.rev, data.screen.sees, { ...data.working.find((w) => w.key === key), work: null }, placesOf(key)]);
  // Where it and its helpers work and at what, not every step
  const placesOf = (key) => { const a = data.working.find((w) => w.key === key); return a && a.work ? [a.work, ...helpersOf(a)].map((w) => [w.id, w.kind, w.folder, w.project]) : null; };
  function follow_(s) {
    if (![...data.lanes, ...data.working].some((l) => l.key === s.key)) { opened = null; return; }
    const stamp = stampOf(s.key);
    if (stamp === s.stamp) return;
    // Under other switches nothing that is held may stay up while the new answer is on its way
    const other = JSON.parse(stamp)[1] !== JSON.parse(s.stamp)[1];
    if (other) s.info = null;
    s.stamp = stamp;
    // Its work changes often: asked again at most every two seconds
    clearTimeout(s.soon);
    s.soon = setTimeout(() => { if (opened === s) loadAgent(s); }, other ? 0 : Math.max(0, 2000 - (Date.now() - s.askedAt)));
  }
  async function loadAgent(s) {
    const sees = data.screen.sees, asked = s.asks = (s.asks || 0) + 1;
    s.askedAt = Date.now();
    try { const info = await call(`agent?key=${encodeURIComponent(s.key)}`); if (opened === s && s.asks === asked && data.screen.sees === sees) { s.info = info; draw(); } } catch (e) { if (opened === s) closeAgent(); }
  }
  // Where the opened agent works: its own boxes, with the rows and faces of the list beside the clock
  function ownBoxes(t, s, rooms) {
    const had = (t.standsFor === s.key && t.standing) || new Map(), on = t.standing = new Map();
    t.standsFor = s.key; // the tile is the same one for every agent, the faces are not
    const stands = (id, r, is) => { const f = had.get(id) || mug(s.key, r, 'stands'); Object.assign(f, { tile: t, ground: '#26262a', rim: 0.18, colour: hue(t, s.colour), alone: true }, is); on.set(id, f); mugs.add(f); return f.e; };
    return el('div', 'own', ...rooms.map((b) => el('div', 'ownbox', ...(b.name ? [el('b', 'whose', b.name)] : []), ...b.items.map((v) => {
      const faces = [...(v.helpers || []).map((h) => stands(h.id, HELPER_R, { helper: h })), ...v.agents.map(() => stands('', FACE_R))];
      return el('div', `ownrow${faces.length ? ' here' : ''}`, el('div', 'what', el('b', '', v.folder ? folderName(v.name, 24) : v.name || ''), el('small', '', rowSays(v))), ...faces);
    }))));
  }
  function drawAgent(s) {
    const t = tile('one', 'agent one');
    t.className = `tile agent one taps c${s.colour}`;
    if (!s.placed && s.from) { place(t, parseFloat(s.from.style.left), parseFloat(s.from.style.top), s.from.w, s.from.h); t.getBoundingClientRect(); }
    s.placed = true;
    place(t, PAD, PAD, W - PAD * 2, H - PAD * 2);
    t.onclick = (e) => { e.stopPropagation(); closeAgent(); };
    const d = s.info;
    const at = [...t.querySelectorAll('.sides, .sides > div')].map((e) => e.scrollTop); // a rebuild starts at the top
    fill(t, JSON.stringify([s.key, d, d && d.events.map((e) => minutes(now() - e.at)), d && d.wrote.map((n) => minutes(now() - n.at)), d && d.since && minutes(now() - d.since), d && (d.rooms || []).map((b) => [b, b.items.map(rowSays)])]), () => {
      const head = el('div', 'name', el('span', 'face', el('i'), el('i')), el('span', '', d && d.since ? `${s.name}, ${minutes(now() - d.since)} on this` : s.name), el('span', '', 'Close'));
      if (!d) return [head];
      const title = d.task ? d.task.title || 'Working on a task' : (d.head && d.head.title) || 'The last hour';
      const where = d.task ? [d.task.project, `task #${d.task.id}`].filter(Boolean).join(', ') : (d.head && d.head.sub) || '';
      const left = el('div', 'l', ...(d.brief ? [el('h2', '', 'The task'), el('div', 'brief-text', ...d.brief.split(/\n+/).filter(Boolean).map((p) => el('p', '', p)))] : []),
        ...(d.wrote.length ? [el('h2', '', 'What it wrote'), ...d.wrote.map((n) => el('div', 'n', el('small', '', ago(n.at)), el('p', '', n.text)))] : []));
      const right = el('div', 'r', ...(d.rooms && d.rooms.length ? [el('h2', '', 'Where it works'), ownBoxes(t, s, d.rooms)] : []), el('h2', '', `The last hour: ${d.reads} read, ${d.changes} changed`), ...d.events.map((e) => { const r = actRow(e); r.querySelector('em').textContent = minutes(now() - e.at).replace('just now', 'now'); return r; }));
      return [head, el('h1', '', title), el('div', 'where', where), el('div', `sides${left.children.length ? '' : ' alone'}`, ...(left.children.length ? [left, right] : [right]))];
    });
    if (d) heading(t, t.querySelector('h1').textContent, 46, 110);
    for (const [i, e] of [...t.querySelectorAll('.sides, .sides > div')].entries()) { if (at[i]) e.scrollTop = at[i]; }
  }

  /* ---------- approving, on a screen that may ---------- */
  // sheet: the waiting task that is open over the screen. step: load, read, pin, send, done, or gone with a sentence.
  let sheet = null, quiet = 0;
  const later = new Set(); // "Not now", until the task changes
  const mark = (n) => `${n.id}:${n.at}`;
  const call = async (path, body) => {
    const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'X-Live-Token': token, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(15000) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || 'The hub does not answer. Try again.'), d);
    return d;
  };
  const step = (s, change) => { if (sheet !== s) return; Object.assign(s, change); draw(); };
  const close = (s) => { if (sheet === s) { sheet = null; draw(); } };
  // A task left open goes away by itself
  function touched() { clearTimeout(quiet); const s = sheet; quiet = setTimeout(() => { if (s && s.step !== 'send') close(s); }, 3 * 60000); }
  async function openTask(n, notice = '') {
    const yellow = tiles.get('ask');
    const s = sheet = { need: n, step: 'load', pin: '', notice, from: yellow && !yellow.classList.contains('hid') && yellow.box };
    touched(); draw();
    try { const t = await call(`task/${n.id}`); step(s, { task: t, need: { ...s.need, at: t.at, title: t.title }, step: 'read' }); } catch (e) { step(s, { step: 'gone', notice: e.message }); }
  }
  async function send(s) {
    if (s.step === 'send') return;
    const pin = s.pin;
    step(s, { step: 'send', notice: '' });
    try {
      await call(`task/${s.task.id}/approve`, { rev: s.task.rev, ...(pin && { pin }) });
      step(s, { step: 'done', pin: '' });
      setTimeout(() => close(s), 3500);
    } catch (e) {
      if (sheet !== s) return;
      if (e.code === 'changed') openTask(s.need, 'It was changed just now. This is the new text.');
      else if (e.code === 'wrong_pin') step(s, { step: 'pin', pin: '', notice: `That is not the PIN. ${many(e.left, 'try', 'tries')} left.` });
      else if (e.code) step(s, { step: 'gone', pin: '', notice: e.message });
      else step(s, { step: data.screen.pin ? 'pin' : 'read', pin: '', notice: 'The hub does not answer. Try again.' });
    }
  }
  function digit(s, d) {
    if (s.step !== 'pin') return;
    touched();
    step(s, { pin: d === '<' ? s.pin.slice(0, -1) : (s.pin + d).slice(0, 4), notice: '' });
    if (s.pin.length === 4 && d !== '<') send(s);
  }
  const button = (cls, text, act) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', (e) => { e.stopPropagation(); act(); }); return b; };
  function drawSheet(s, box) {
    const t = tile('sheet', 'ask sheet');
    if (t.classList.contains('hid') && s.from) { place(t, ...s.from); t.getBoundingClientRect(); } // it grows out of the yellow tile
    place(t, ...box);
    const task = s.task || {}, title = task.title || s.need.title;
    const small = t.w < 700;
    fill(t, [s.step, title, task.rev, s.notice, s.pin.length, data.screen.locked, small].join('|'), () => {
      const notice = s.notice && el('div', 'say', s.notice);
      const back = (text) => button('plain', text, () => close(s));
      if (s.step === 'done') return [el('div', 'tick-big', tick()), el('h1', '', 'Approved'), el('div', 'where', title), el('div', 'note', el('p', '', `${task.by && task.by !== 'You' ? task.by : 'An agent'} can start.`))];
      if (s.step === 'gone') return [el('div', 'name', el('span', '', 'Not approved'), el('span')), el('h1', '', title), notice, el('div', 'buttons', button('no', 'Close', () => close(s)))];
      if (s.step === 'load') return [el('div', 'name', el('span', '', 'Waiting for you'), back('Close')), el('h1', '', title)];
      if (s.step === 'pin' || (s.step === 'send' && data.screen.pin)) {
        const dots = el('div', 'pins', ...[0, 1, 2, 3].map((i) => el('i', i < s.pin.length || s.step === 'send' ? 'on' : '')));
        const pad = el('div', 'pad', ...['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '<'].map((d) => { if (!d) return el('span'); const b = button('', d === '<' ? '⌫' : d, () => digit(s, d)); if (d === '<') b.setAttribute('aria-label', 'Delete'); return b; }));
        return [el('div', 'name', el('span', '', 'Approve'), button('plain', 'Back', () => step(s, { step: 'read', pin: '', notice: '' }))), el('div', 'ask-pin', el('div', '', el('h1', '', title), dots, notice || el('div', 'where', 'The PIN of this screen')), pad)];
      }
      const blocked = task.kind === 'blocked';
      const text = el('div', 'brief', ...(blocked && task.reason ? [el('p', 'why', task.reason)] : []), ...(task.brief || (blocked ? '' : 'No more text than the title.')).split(/\n+/).filter(Boolean).map((p) => el('p', '', p)));
      const h = task.handoff;
      if (h) text.append(el('p', 'why', `${h.by} worked on this before and left a note for the next agent:`), ...[['done', 'Done'], ['left', 'Still to do'], ['watch', 'Watch out'], ['branch', 'Branch']].filter(([k]) => h[k]).map(([k, label]) => el('p', '', `${label}: ${h[k]}`)));
      const act = blocked ? [button('no', 'Close', () => close(s)), el('span', 'hint-text', 'It needs an answer: Agent tasks in the hub.')]
        : [button('no', 'Not now', () => { later.add(mark(s.need)); close(s); }), data.screen.locked ? el('span', 'hint-text', 'Approving is locked on this screen. Unlock it in Settings, Live screens.') : button('yes', s.step === 'send' ? 'Approving' : 'Approve', () => { touched(); if (data.screen.pin) step(s, { step: 'pin', notice: '' }); else send(s); })];
      return [el('div', 'name', el('span', '', blocked ? `${task.by || 'An agent'} is stuck` : `${task.by === 'You' ? 'You wrote this' : `${task.by || 'An agent'} wants to start this`}`), back('Close')), el('h1', '', title),
        el('div', 'where', [task.project, task.machine && `on ${task.machine}`, `task #${task.id}`].filter(Boolean).join(', ')), notice, text, el('div', 'buttons', ...act)].filter(Boolean);
    });
    // A fade says that there is more text below
    const brief = t.querySelector('.brief');
    if (brief) { const more = () => brief.classList.toggle('more', brief.scrollHeight - brief.scrollTop - brief.clientHeight > 12); brief.onscroll = () => { more(); touched(); }; setTimeout(more, 650); }
    if (s.step === 'done') heading(t, 'Approved', 74, 90);
    else heading(t, title, small ? 40 : 58, s.step === 'pin' ? 180 : Math.min(190, t.h * 0.3));
  }
  addEventListener('keydown', (e) => {
    if (!sheet) return;
    if (/^\d$/.test(e.key)) digit(sheet, e.key); else if (e.key === 'Backspace') digit(sheet, '<'); else if (e.key === 'Escape' && sheet.step !== 'send') close(sheet);
  });

  /* ---------- what an agent shows ---------- */
  // Pictures are fetched with the token in a header, then shown from memory
  const pictures = new Map(); // show id -> object address, or null while it is on the way
  let big = null; // the show that fills the screen
  function pictureOf(s) {
    if (!pictures.has(s.id)) {
      pictures.set(s.id, null);
      fetch(`show/${s.id}`, { headers: { 'X-Live-Token': token }, cache: 'no-store', signal: AbortSignal.timeout(30000) })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then((b) => { pictures.set(s.id, URL.createObjectURL(b)); draw(); })
        .catch(() => setTimeout(() => { pictures.delete(s.id); draw(); }, 15000));
    }
    return pictures.get(s.id);
  }
  // What is showing now; pictures that are over are let go
  function showing() {
    const list = ((data && data.shows) || []).filter((s) => !s.until || s.until > now());
    for (const [id, address] of pictures) if (!list.some((s) => s.id === id)) { if (address) URL.revokeObjectURL(address); pictures.delete(id); }
    if (big && !list.some((s) => s.id === big)) big = null;
    return list;
  }
  function picture(s) {
    const address = pictureOf(s);
    if (!address) return el('div', 'pic wait');
    const img = el('img'); img.src = address; img.alt = s.caption || s.title || 'A picture';
    return el('div', `pic ${s.kind}`, img);
  }
  const day = (d) => (d ? new Intl.DateTimeFormat(navigator.language, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T12:00:00Z`)) : '');
  const hour = (d) => (d ? new Intl.DateTimeFormat(navigator.language, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(`${d}:00Z`)) : '');
  function flightCard(c) {
    const state = c.status === 'cancelled' ? 'Cancelled' : c.status === 'landed' ? 'Landed' : c.status === 'delayed' ? `Delayed ${c.delay_min} min` : 'On schedule';
    const end = (code, city, planned, expected) => el('div', 'end', el('b', '', code || '?'), el('span', '', city || ''), el('strong', '', hour(expected || planned)), expected && expected !== planned && el('s', '', hour(planned)));
    const fact = (label, value) => value && el('div', 'fact', el('small', '', label), el('b', '', value));
    const landed = c.status === 'landed';
    const facts = landed ? [fact('Terminal', c.arr_terminal), fact('Gate', c.arr_gate), fact('Baggage', c.belt)] : [fact('Terminal', c.terminal), fact('Gate', c.gate), fact('Arrival gate', c.arr_gate)];
    return el('div', 'card flight', el('div', 'line1', el('span', '', [c.code, c.airline].filter(Boolean).join(', ')), el('span', '', day(c.dep))),
      el('div', 'legs', end(c.from, c.from_city, c.dep, c.est_dep), el('i', 'arrow', '→'), end(c.to, c.to_city, c.arr, c.est_arr)),
      el('div', 'facts', el('div', `fact state ${c.status}`, el('b', '', state)), ...facts.filter(Boolean)));
  }
  function tripCard(c) {
    const when = c.phase === 'ongoing' ? 'Now' : c.phase === 'past' ? 'Over' : c.phase === 'cancelled' ? 'Cancelled' : c.days_to_start == null ? '' : c.days_to_start === 1 ? 'Tomorrow' : `In ${c.days_to_start} days`;
    return el('div', 'card trip', el('h1', '', c.title), el('div', 'where', [when, c.start && (c.end && c.end !== c.start ? `${day(c.start)} to ${day(c.end)}` : day(c.start)), c.destination].filter(Boolean).join(' · ')),
      el('div', 'its', ...c.rows.map((r) => el('div', '', el('span', '', [day(r.date), r.time && hour(`${r.date}T${r.time}`)].filter(Boolean).join(', ')), el('b', '', r.title), el('em', '', r.extra || '')))));
  }
  function listCard(s) {
    const items = s.items || [];
    const ticks = items.some((i) => typeof i.done === 'boolean');
    const rows = items.map((i, n) => el('div', `li${i.done ? ' done' : ''}`, ticks ? el('i', 'box') : el('b', 'num', String(n + 1)), el('span', '', i.text)));
    const done = items.filter((i) => i.done).length;
    return el('div', 'card note-list', el('h1', '', s.title), s.caption && el('div', 'where', s.caption), el('div', `lines${items.length > 5 ? ' two' : ''}`, ...rows), ...(ticks ? [el('div', 'foot', `${done} of ${items.length} done, ticked by ${s.name}`)] : []));
  }
  function projectCard(c) {
    const kinds = { shipped: 'Shipped', decision: 'Decided', blocker: 'Stuck', note: 'Noted' };
    return el('div', 'card proj', el('h1', '', c.title), el('div', 'chips', el('span', 'chip first', c.status.charAt(0).toUpperCase() + c.status.slice(1)), ...c.chips.map((x) => el('span', 'chip', x))),
      ...(c.next ? [el('div', 'next', el('small', '', 'Next step'), el('b', '', c.next))] : []),
      el('div', 'log', ...c.log.map((l) => el('div', '', el('em', '', day(new Date(l.at).toISOString())), el('span', '', `${kinds[l.type] || 'Noted'}: ${l.text}`)))));
  }
  function deadlineCard(c, caption) {
    const rows = c.rows.map((d, n) => el('div', `due${n === 0 || d.days_left < 0 ? ' soon' : ''}`, el('div', 'n', el('b', '', String(Math.abs(d.days_left))), el('i', '', d.days_left < 0 ? 'late' : d.days_left === 1 ? 'day' : 'days')),
      el('div', 't', d.title, el('small', '', d.kind.charAt(0).toUpperCase() + d.kind.slice(1))), el('div', 'w', day(d.date))));
    return el('div', 'card dues', el('h1', '', caption || (c.rows.some((d) => d.days_left < 0) ? 'Overdue and due soon' : `Due in the next ${c.days} days`)), el('div', 'dl', ...rows), ...(c.more ? [el('div', 'foot', `and ${c.more} more`)] : []));
  }
  const MOVE = 'cubic-bezier(.65, 0, .2, 1)';
  const rect = (e) => ({ left: e.style.left, top: e.style.top, width: e.style.width, height: e.style.height });
  function enter(t) {
    rise(t.querySelector('h1'), 380, 500);
    t.querySelectorAll('.li, .due, .its > div, .log > div, .legs .end, .facts .fact, .next').forEach((row, i) => rise(row, 480 + i * 65));
  }
  // What is over goes back where it came from
  function fold(t) {
    const home = [...tiles.values()].find((x) => x !== t && x.who === t.who_ && !x.classList.contains('hid'));
    t.getAnimations().forEach((a) => a.cancel());
    if (home) play(t, [{ ...rect(t), opacity: 1 }, { opacity: 1, offset: .65 }, { ...rect(home), opacity: 0 }], 700, 0, { easing: MOVE });
    t.showing = null;
  }
  function drawShow(s, box) {
    const t = tile(`show`, 'agent shows');
    const full = big === s.id;
    t.className = `tile agent shows c${s.colour}${full ? ' full' : ''} taps`;
    place(t, ...(full ? [0, 0, W, H] : box));
    t.onclick = (e) => { e.stopPropagation(); big = full ? null : s.id; touched(); draw(); };
    const late = s.late && now() - s.at > 60000;
    const left = s.until ? Math.max(1, Math.ceil((s.until - now()) / 60000)) : null;
    const wide = box[2] > box[3] * 1.15 && s.kind === 'outfit';
    const isCard = ['flight', 'trip', 'list', 'project', 'deadlines'].includes(s.kind);
    if (isCard) { t.classList.remove('taps'); t.onclick = null; }
    const image = isCard ? null : pictureOf(s);
    const arriving = t.showing !== s.id;
    // It comes out of the tile of the agent that sent it
    const sender = arriving && [...tiles.values()].find((x) => x.who === s.name && !x.classList.contains('hid'));
    if (arriving) t.getAnimations().forEach((a) => a.cancel()); // one that was still leaving or arriving
    if (sender && !calm.matches) play(t, [rect(sender), rect(t)], 750, 0, { easing: MOVE });
    t.showing = s.id;
    t.who_ = s.name;
    fill(t, [s.id, full, late, left, Boolean(image), wide, minutes(now() - s.at), JSON.stringify(s.card)].join('|'), () => {
      const head = el('div', 'name', el('span', 'face', el('i'), el('i')), el('span', '', `${s.name} ${late ? 'showed' : 'shows'} you`), el('span', '', minutes(now() - s.at)));
      const note = late && el('span', 'away', 'While this screen was off');
      if (isCard) return [head, note && el('div', 'late', note), s.caption && (s.kind === 'flight' || s.kind === 'trip' || s.kind === 'project') && el('div', 'say', s.caption), s.kind === 'flight' ? flightCard(s.card) : s.kind === 'trip' ? tripCard(s.card) : s.kind === 'project' ? projectCard(s.card) : s.kind === 'deadlines' ? deadlineCard(s.card, s.caption) : listCard(s)].filter(Boolean);
      const pic = picture(s);
      if (full) return [pic, el('div', 'bar2', el('span', 'face', el('i'), el('i')), el('span', '', s.caption || s.title || `${s.name} shows you`), el('em', '', 'Tap to close'))];
      if (note) pic.append(note);
      if (s.kind === 'outfit') {
        const text = el('div', 'txt', el('h1', '', s.caption || s.title), s.caption && el('div', 'where', s.title), el('div', 'its', ...(s.items || []).map((i) => el('div', '', i))));
        return [head, el('div', wide ? 'cols' : 'cols tall', pic, text)];
      }
      return [head, pic, el('div', 'cap', el('b', '', s.caption || ''), left && el('span', '', `${left} min, tap to enlarge`))];
    });
    const h = t.querySelector('.txt h1');
    if (h) h.style.fontSize = `${Math.max(24, Math.min(40, box[2] / 20))}px`;
    if (arriving) enter(t);
  }

  /* ---------- timeline ---------- */
  let river = null, seenPoint = 0;
  function timeline(x, y, w, h, rest, gone) {
    const t = tile('time', 'time-line');
    place(t, x, y, w, h);
    t.classList.toggle('rest', rest);
    t.classList.toggle('gone', gone);
    const at = now();
    const from = rest ? data.day.start : at - HOUR;
    const nowX = Math.round(w - (w < 700 ? 40 : rest ? 60 : 158));
    const k = (nowX - 118) / Math.max(rest ? at - from : HOUR, 60000); // pixels a millisecond
    const all = rest ? data.day.lanes : data.lanes;
    const lanes = all.slice(0, Math.max(1, Math.floor((h - 44) / (rest ? 50 : 62))));
    const pitch = Math.min(rest ? 58 : 76, (h - 46) / Math.max(lanes.length, 1));
    // Under each bar when its agent worked, and below that its calls; when all rest there is only the bar
    const barH = Math.min(42, pitch - (rest ? 20 : 34)), top = (i) => 50 + i * pitch;
    const X = (v) => (v - from) * k + 118;
    const rv = el('div', 'river');
    const step = rest ? 3 * HOUR : 600000;
    const zero = rest ? data.day.start : 0; // whole hours of his day, or tens of minutes
    for (let v = zero + Math.ceil((from - zero) / step) * step; v < at + (w - nowX) / k; v += step) if (X(v) > 100) { const tick = el('div', 'tick', X(v) < nowX - 76 && el('span', '', clockText(v))); tick.style.left = `${X(v)}px`; rv.append(tick); }
    let newest = seenPoint;
    lanes.forEach((l, i) => {
      for (const b of l.bars) {
        if (b.to < from) continue;
        const left = Math.max(X(b.from), 40), right = b.on && !rest ? nowX : X(b.to);
        const wide = Math.max(right - left, 12);
        const bar = el('div', `bar c${l.colour}${b.on && !rest ? ' on' : ''}${wide < 90 || !b.title ? ' short' : ''}`, wide >= 90 && b.title ? b.title : '');
        if (b.on && !rest) bar.dataset.on = left;
        Object.assign(bar.style, { left: `${left}px`, width: `${wide}px`, top: `${top(i)}px`, height: `${barH}px`, lineHeight: `${barH}px` });
        rv.append(bar);
      }
      if (!rest) for (const [cls, list] of [['', l.work], [' long', l.long]]) for (const [a, b, on] of list || []) {
        const left = Math.max(X(a), 40), wide = Math.max(4, (on ? nowX : X(b)) - left);
        if (X(b) < 40) continue;
        const e = el('i', `band c${l.colour}${cls}`);
        if (on) e.dataset.on = left;
        Object.assign(e.style, { left: `${left}px`, width: `${wide}px`, top: `${top(i) + barH + (cls ? 3 : 5)}px` });
        rv.append(e);
      }
      // Points too close to tell apart are one; a change is never hidden behind a read.
      let last = null;
      for (const d of l.dots || []) {
        const px = X(d.at) - 6;
        if (last && px - last.px < 12) { if (d.change) last.e.classList.add('full'); last.id = d.id; if (d.id > seenPoint && seenPoint) last.e.classList.add('new'); newest = Math.max(newest, d.id); continue; }
        const e = el('i', `point c${l.colour}${d.change ? ' full' : ''}${d.id > seenPoint && seenPoint ? ' new' : ''}`);
        Object.assign(e.style, { left: `${px}px`, top: `${top(i) + barH + 17}px` });
        rv.append(e);
        last = { px, e };
        newest = Math.max(newest, d.id);
      }
    });
    seenPoint = Math.max(newest, 1);
    const names = el('div', 'names', ...lanes.map((l, i) => { const s = el('span', '', l.name); s.style.top = `${top(i) + barH / 2 - 10}px`; return s; }));
    const line = el('div', 'now');
    line.style.left = `${nowX}px`;
    const key = !rest && w >= 700 && el('div', 'key', el('span', '', el('i', 'dot'), 'read'), el('span', '', el('i', 'dot full'), 'changed'), lanes.some((l) => l.work) && el('span', '', el('i', 'band'), 'at work'), lanes.some((l) => l.long && l.long.length) && el('span', '', el('i', 'band long'), 'test, build'));
    t.replaceChildren(...[rv, names, line, key].filter(Boolean));
    river = { rv, k, at, rest };
  }
  // Between two answers the river moves on by itself.
  setInterval(() => {
    if (!river || river.rest) return;
    const s = (now() - river.at) * river.k;
    river.rv.style.transform = `translateX(${-s}px)`;
    for (const b of river.rv.querySelectorAll('[data-on]')) b.style.width = `${parseFloat(b.style.width) + river.k * 1000}px`;
  }, 1000);

  /* ---------- clock and list ---------- */
  // How many things fit: beside the clock in a wide tile, under it in a narrow one. listH is the height that so many need.
  const listFits = (w, h) => Math.max(0, w > 560 ? Math.floor((h - 24) / 74) : Math.floor((h - 178) / 74));
  const listH = (w, rows) => (w > 560 ? 28 + rows * 76 : 182 + rows * 74);
  const waitRows = () => (data.needs.length > 0) + (data.prs > 0); // lines under the clock about what waits for him
  function clock(x, y, w, h, rest, quiet = false, story = false) {
    const t = tile('clock', 'clock dark');
    const boxed = Boolean(data.rooms), listed = !rest && w >= 240;
    const n = !listed ? 0 : boxed ? data.rooms.length : Math.min(4, data.things.length, listFits(w, h));
    place(t, x, y, w, h);
    t.classList.toggle('rest', rest);
    t.classList.toggle('quiet', quiet);
    t.classList.toggle('story', story);
    t.classList.toggle('listed', n > 0);
    t.classList.toggle('beside', n > 0 && w > 560);
    if (!t.time) { t.time = el('div', 'time'); t.sum = el('div', 'sum'); t.list = el('div', 'things'); t.append(t.time, t.sum, t.list); }
    t.time.textContent = clockText(now());
    const size = Math.min(rest ? 300 : 118, ((n && w > 560 ? w * 0.42 : w) - 70) / 2.6, rest ? h * 0.62 : n && w <= 560 ? 92 : h * 0.5);
    t.time.style.fontSize = `${size}px`;
    t.sum.style.top = n ? `${28 + size + 12}px` : '';
    const d = data.day, waits = data.needs.length, asks = waitRows() * 24;
    const parts = [];
    if (story) parts.push(el('strong', '', 'Everyone is resting'), d.last ? `since ${clockText(d.last)}` : '');
    else if (rest) parts.push('Everyone is resting.', ' ', d.done ? `${many(d.done, 'task')} done today` : d.changes ? `${many(d.changes, 'change')} today` : 'A quiet day so far', d.agents ? ` by ${many(d.agents, 'agent')}.` : '.', d.last ? ` Last activity ${ago(d.last)}.` : '');
    else parts.push(d.done ? `${many(d.done, 'task')} done today` : `${many(d.changes, 'change')} today`);
    if (data.prs) parts.push(el('br'), el('b', '', `${many(data.prs, 'PR')} to merge`));
    if (waits) parts.push(el('br'), el('b', '', `${waits} waiting for you`));
    t.sum.replaceChildren(...parts);
    things(t, boxed ? 0 : n);
    if (!boxed || !n) noRooms(t);
    else if (w > 560) rooms(t, w * 0.38, 14, w * 0.62 - 14, h - 28, true);
    else rooms(t, 12, 28 + size + 26 + 24 + asks, w - 24, h - size - 90 - asks);
    t.classList.toggle('taps', Boolean(waits && data.screen.approve));
    t.onclick = waits && data.screen.approve ? () => openTask(data.needs[0]) : null;
  }

  /* ---------- what is being worked on, and by whom ---------- */
  const PASS_SHOWN_MS = 60000;
  const passes = new Set();
  const little = (a, cls = '') => el('span', `face little c${a.colour} ${cls}`, el('i'), el('i'));
  const onNow = (x) => now() - x.at < 90000;
  function saysOf(x) {
    if (x.folder) { const [, doing, done] = kindOf(x.kind); const m = minutes(now() - x.at); return x.running ? (m === 'just now' ? `${doing} now` : `${doing}, ${m}`) : `${done} ${ago(x.at).replace('just now', 'now')}`; }
    if (x.pass && now() - x.pass.at < PASS_SHOWN_MS) return x.pass.certain ? `${x.pass.from.name} passed it to ${x.pass.to.name}` : `${x.pass.to.name} is on it now`;
    if (x.together && onNow(x)) return x.agents.length === 2 ? 'both on it now' : `${x.agents.length} on it now`;
    return `${x.change ? 'changed' : 'read'} ${ago(x.at).replace('just now', 'now')}`;
  }
  function things(t, n) {
    const rows = t.rows || (t.rows = new Map());
    const list = data.things.slice(0, n), was = new Map([...rows].map(([id, r]) => [id, r.offsetTop]));
    // A row with a face on its way takes more room, so the last one waits
    const moving = list.findIndex((x) => x.pass && now() - x.pass.at < PASS_SHOWN_MS);
    if (moving >= 0 && list.length === n && n > 2) list.splice(moving === list.length - 1 ? -2 : -1, 1);
    for (const [id, r] of rows) if (!list.some((x) => x.id === id)) { r.remove(); rows.delete(id); }
    list.forEach((x, i) => {
      let r = rows.get(x.id);
      const isNew = !r;
      if (!r) { r = el('div', 'thing'); r.sig = ''; rows.set(x.id, r); }
      const passing = Boolean(x.pass) && now() - x.pass.at < PASS_SHOWN_MS;
      const sig = JSON.stringify([x.name, x.agents, passing && x.pass]);
      if (r.sig !== sig) {
        r.sig = sig;
        const faces = passing ? el('div', 'track', little(x.pass.from, 'gone'), little(x.pass.to, 'comes')) : el('div', 'faces', ...x.agents.map((a) => little(a)));
        r.replaceChildren(el('div', 'txt2', el('b', '', x.name), el('small', '')), faces);
        const mark = passing && `${x.id} ${x.pass.at}`;
        if (mark && !passes.has(mark)) { passes.add(mark); const c = faces.lastChild; requestAnimationFrame(() => play(c, [{ translate: `${-(faces.offsetWidth - 40)}px 0` }, { translate: '0 0' }], 1500, 500, { easing: 'cubic-bezier(.5, 0, .2, 1)' })); }
      }
      const age = now() - x.at;
      r.className = `thing${passing ? ' passing' : ''}${i === 0 && age < QUIET_AFTER_MS ? ' lit' : ''}`;
      r.style.opacity = age < 120000 || (i === 0 && age < QUIET_AFTER_MS) ? '' : age < QUIET_AFTER_MS ? '.85' : age < HOUR / 2 ? '.65' : '.5';
      const small = r.querySelector('small'), says = saysOf(x);
      if (small.textContent !== says) small.textContent = says;
      if (t.list.children[i] !== r) t.list.insertBefore(r, t.list.children[i] || null);
      if (isNew && was.size) rise(r, 80);
    });
    for (const [id, top] of was) { const r = rows.get(id); if (r && Math.abs(r.offsetTop - top) > 4) play(r, [{ translate: `0 ${top - r.offsetTop}px` }, { translate: '0 0' }], 520, 0, { fill: 'none' }); }
  }

  /* ---------- the same as boxes, one per project ---------- */
  // With data.rooms the list is a box per project with its items as rows. One face per agent stands on the item it touched last, and on its
  // way there it visits every call (data.moves). All places are worked out from these sizes; nothing is measured.
  const ROW = 48, NAME_H = 36, EDGE = 6, MORE_H = 24, BETWEEN = 10, ROWS_MAX = 3, BOXES_MAX = 3, FACE_R = 17, HELPER_R = 14;
  // LAG_MS: calls are played this much later, because the hub looks once a second; so they keep the gaps they really had
  const LAG_MS = 1200, STAY_MS = 300, WAIT_MAX = 4, STALE_MS = 8000, FLY_MS = 600, MOTES_MAX = 12;
  let newestMove = null, waiting = [], motes = [], frame = 0, frameAt = 0, arrivals = 0;
  function hear() {
    if (!data.rooms || mapOn) return;
    const known = newestMove, heard = fresh(data.moves || [], known);
    newestMove = heard.known;
    // The first answer only says where everyone stands
    if (known === null || document.hidden || calm.matches) waiting = []; else waiting.push(...heard.moves);
  }
  const whose = (m) => m.helper || m.key; // a step of a helper is walked by the helper
  // What is new in a list of moves, and when each is played; known: the newest of before, null at first. For the boxes and the map.
  function fresh(all, known) {
    // Calls and steps of the own work are counted apart: a step is not a row in the hub's database
    const newest = (work) => all.reduce((n, m) => (Boolean(m.kind) === work ? Math.max(n, m.id) : n), (known && known[work ? 1 : 0]) || 0);
    const moves = known ? all.filter((m) => m.id > known[m.kind ? 1 : 0] && now() - m.at < STALE_MS) : [];
    const lag = moves.length ? Math.max(LAG_MS, now() - moves[0].at) : 0;
    return { known: [newest(false), newest(true)], moves: moves.map((m) => ({ ...m, ...flowOf(m), due: m.at + lag })) };
  }
  // A step of the own work reads or changes the folder it is in, and shows it as a call to the hub does. A test or a build does neither: quiet
  const READS = new Set(['reading', 'searching', 'browsing', 'looking']);
  function flowOf(m) {
    if (!m.kind) return null;
    const change = kindOf(m.kind)[3] === true;
    return { change, quiet: !change && !READS.has(m.kind) };
  }
  // What was there keeps its place; what is new takes the place of what left
  function keep(places, list, id) {
    const left = new Map(list.map((x) => [id(x), x]));
    const out = places.map((p) => { const x = left.get(p) || null; left.delete(p); return x; });
    for (const x of left.values()) { const hole = out.indexOf(null); if (hole < 0) out.push(x); else out[hole] = x; }
    return out.filter(Boolean);
  }
  // Where everyone stands: an agent on one item only, the one it touched last, and each helper where it works. By the agent's key or the helper's id
  function homes() {
    const at = new Map();
    for (const room of data.rooms) for (const x of room.items) for (const a of x.agents) if (!at.has(a.key) || x.at > at.get(a.key).at) at.set(a.key, { at: x.at, item: x.id, colour: a.colour });
    for (const room of data.rooms) for (const x of room.items) for (const h of x.helpers || []) at.set(h.id, { at: x.at, item: x.id, colour: h.colour, helper: h });
    return at;
  }
  // Which boxes and how many rows of each fit: those with an agent first, then those with a helper, then the newest. Rows and boxes with somebody are never
  // too many, only the height can leave one out: every other row, and the lines with "+2 more", make room before that.
  function plan(places, w, h) {
    const on = new Map(), rank = (x) => on.get(x.id) || 0; // 2: an agent, 1: only helpers
    for (const x of homes().values()) on.set(x.item, Math.max(on.get(x.item) || 0, x.helper ? 1 : 2));
    const cols = w >= 440 ? 2 : 1, bw = (w - BETWEEN * (cols - 1)) / cols;
    const all = data.rooms.filter((room) => room.items.length).map((room) => {
      const items = [...room.items].sort((a, b) => rank(b) - rank(a) || b.at - a.at);
      return { room, items, count: items.length + (room.more || 0), busy: items.filter((x) => on.has(x.id)).length, at: Math.max(...items.map((x) => x.at)), n: 1, tail: false };
    }).sort((a, b) => rank(b.items[0]) - rank(a.items[0]) || b.at - a.at);
    const list = [], inPlace = (some) => keep(places, some, (b) => b.room.id);
    const put = (some) => {
      const ends = Array(cols).fill(0);
      for (const b of inPlace(some)) {
        const c = ends.indexOf(Math.min(...ends));
        Object.assign(b, { x: c * (bw + BETWEEN), y: ends[c] && ends[c] + BETWEEN, w: bw, h: (b.room.name ? NAME_H : EDGE) + b.n * ROW + (b.tail && b.count > b.n ? MORE_H : 0) + EDGE });
        ends[c] = b.y + b.h;
      }
      return Math.max(...ends);
    };
    const add = (b) => { for (b.n = Math.max(1, b.busy); b.n; b.n--) if (put([...list, b]) <= h) { list.push(b); return; } };
    const grow = () => { for (let more = true; more;) { more = false; for (const b of inPlace(list)) if (b.n < Math.min(ROWS_MAX, b.items.length)) { b.n++; if (put(list) <= h) more = true; else b.n--; } } };
    const busy = all.filter((b) => b.busy).length, least = Math.max(2, busy);
    all.slice(0, busy).forEach(add);
    for (const b of all) { b.tail = true; if (list.includes(b) && put(list) > h) b.tail = false; }
    all.slice(busy, least).forEach(add); grow();
    all.slice(least, BOXES_MAX).forEach(add); grow();
    return { h: list.length ? put(list) : 0, list: inPlace(list) };
  }
  // The height of the clock tile above the agents: in a few steps, so that they do not change size with every row
  function roomsHead(w, top) {
    const beside = w > 560, around = beside ? 28 : 182 + waitRows() * 24;
    // Two rows of agents need the room more
    const most = beside && data.working.length > 2 ? Math.min(250, top * 0.36) : Math.max(170, top * (beside ? 0.36 : 0.42)), t = tiles.get('clock');
    const need = around + plan((t && t.places) || [], beside ? w * 0.62 - 14 : w - 24, most - around).h;
    return [170, 250, 330].find((x) => x >= need && x <= most) || most;
  }
  function noRooms(t) {
    waiting = [];
    if (!t.rooms) return;
    cancelAnimationFrame(frame); frame = 0; motes = [];
    t.rooms.remove(); t.rooms = null; t.places = [];
  }
  const leave = (e) => { const a = play(e, [{ opacity: 1 }, { opacity: 0 }], 260, 0, { fill: 'forwards' }); if (a) a.finished.then(() => e.remove(), () => e.remove()); else e.remove(); };
  function rooms(t, x, y, w, h, middle) {
    const first = !t.rooms;
    if (first) { t.rooms = el('div', 'rooms'); t.append(t.rooms); t.boxes = new Map(); t.crew = new Map(); t.places = []; }
    const { list, h: high } = plan(t.places, w, h);
    Object.assign(t.rooms.style, { left: `${x}px`, top: `${y + (middle ? (h - high) / 2 : 0)}px`, width: `${w}px`, height: `${high}px` });
    t.places = list.map((b) => b.room.id);
    t.spots = new Map();
    for (const [id, box] of t.boxes) if (!t.places.includes(id)) { leave(box.e); t.boxes.delete(id); }
    for (const b of list) {
      let box = t.boxes.get(b.room.id);
      const isNew = !box;
      if (isNew) { box = { name: el('b', 'of'), more: el('span', 'more2'), rows: new Map(), places: [] }; box.e = el('div', 'room', box.name, box.more); t.boxes.set(b.room.id, box); }
      write(box.name, b.room.name || '');
      write(box.more, b.tail && b.count > b.n ? `+${b.count - b.n} more` : '');
      Object.assign(box.e.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
      const shown = keep(box.places, b.items.slice(0, b.n), (v) => v.id);
      box.places = shown.map((v) => v.id);
      for (const [id, r] of box.rows) if (!box.places.includes(id)) { r.remove(); box.rows.delete(id); }
      shown.forEach((v, i) => {
        let r = box.rows.get(v.id);
        const fresh = !r;
        if (fresh) { r = el('div', 'piece', el('b', ''), el('small', '')); box.rows.set(v.id, r); box.e.append(r); if (!isNew) rise(r); }
        const top = (b.room.name ? NAME_H : EDGE) + i * ROW;
        r.style.top = `${top}px`;
        if (!v.folder) write(r.firstChild, v.name);
        t.spots.set(v.id, { r, v, x: b.x + b.w - 42, y: b.y + top + 6, w: b.w, chars: Math.floor((b.w - 68) / 9) });
        // While a call on it waits to be played, its words wait too
        if (fresh || !waiting.some((m) => m.item === v.id)) says(t, v.id);
      });
      if (isNew) { t.rooms.append(box.e); if (!first) rise(box.e); }
    }
    const at = homes();
    for (const [key, s] of t.crew) if (!at.has(key) || !t.spots.has(at.get(key).item)) { leave(s.e); t.crew.delete(key); }
    for (const [key, home] of at) {
      let s = t.crew.get(key);
      if (!s) {
        if (!t.spots.has(home.item)) continue;
        const start = waiting.find((m) => whose(m) === key && t.spots.has(m.item)) || home;
        s = { key, item: start.item, since: 0, order: ++arrivals, vx: 0, vy: 0, f: mug(home.helper ? home.helper.key : key, home.helper ? HELPER_R : FACE_R, `roamer c${home.colour}`) };
        s.e = s.f.e;
        Object.assign(s.f, { tile: t, ground: '#26262a', rim: 0.18, alone: true });
        mugs.add(s.f);
        t.crew.set(key, s);
        t.rooms.append(s.e);
        play(s.e, [{ scale: 0 }, { scale: 1 }], 420);
      }
      s.home = home.item;
      s.f.helper = home.helper;
      if (s.colour !== home.colour) { s.e.classList.replace(`c${s.colour}`, `c${home.colour}`); s.colour = home.colour; s.ink = s.f.colour = hue(s.e, home.colour); }
      if (calm.matches && t.spots.has(s.home)) s.item = s.home;
    }
    stand(t);
    for (const s of t.crew.values()) if (s.x === undefined || calm.matches) { Object.assign(s, { x: s.tx, y: s.ty, vx: 0, vy: 0 }); pose(s); }
    stir(t);
  }
  // What is said on a row: where only helpers are it says so, beside an agent they are just there. Of several the faces tell what each one does
  function rowSays(v) {
    const n = v.agents.length ? 0 : (v.helpers || []).length;
    return n > 1 ? `${n} helpers at work` : n ? `helper ${saysOf(v)}` : saysOf(v);
  }
  // As much of a folder as the faces on its row leave room for
  const nameRow = (p, name) => { p.r.says = name; write(p.r.firstChild, folderName(name, p.chars - Math.ceil((p.faces || 0) / 9))); };
  function says(t, id) {
    const p = t.spots.get(id);
    if (!p) return;
    if (p.v.folder && !due(p.r, [p.v.name, p.v.kind, p.v.running, p.v.agents.length, (p.v.helpers || []).length].join(), () => says(t, id))) return;
    if (p.v.folder) nameRow(p, p.v.name);
    write(p.r.lastChild, rowSays(p.v));
  }
  // Who stands where: beside each other on one item, the last to come on the left, and helpers next to their agent when it is there
  function stand(t) {
    const on = new Map(), helps = (s) => Boolean(s.f.helper);
    const lead = (s) => { const a = helps(s) && t.crew.get(s.f.helper.key); return a && a.item === s.item ? a.order : s.order; };
    for (const s of [...t.crew.values()].sort((a, b) => lead(a) - lead(b) || helps(a) - helps(b) || a.order - b.order)) on.set(s.item, [...(on.get(s.item) || []), s]);
    for (const [id, p] of t.spots) {
      const here = on.get(id) || [], gap = here.length > 2 ? -3 : 5;
      let wide = 0;
      const left = here.map((s, i) => (i ? wide += here[i - 1].f.r + s.f.r + gap : 0)), k = Math.min(1, p.w * 0.4 / (wide || 1)); // many move closer: the name needs its part
      here.forEach((s, i) => { s.tx = p.x - left[i] * k; s.ty = p.y; });
      p.faces = wide * k;
      if (p.v.folder && p.r.says) nameRow(p, p.r.says);
      p.r.classList.toggle('here', here.length > 0);
      p.r.style.paddingRight = `${46 + p.faces}px`;
    }
  }
  function pose(s) {
    s.e.style.translate = `${s.x}px ${s.y}px`;
    const look = Math.round(Math.max(-4, Math.min(4, s.vy / 90))) / 17; // where it goes
    if (look !== s.f.look) { s.f.look = look; wake_(); }
  }
  function light(t, id, ink, change) {
    const p = t.spots.get(id);
    if (!p) return;
    says(t, id);
    if (p.lit) p.lit.cancel();
    p.lit = play(p.r, [{ backgroundColor: `color-mix(in srgb, ${ink} ${change ? 45 : 18}%, #36363b)`, offset: 0 }], 1200, 0, { easing: 'linear', fill: 'none' });
  }
  function go(t, s, item, ms) { s.item = item; s.since = ms; s.order = ++arrivals; stand(t); }
  // A read sends a ring from the item to the face, a change a dot from the face into the item
  function visit(t, s, m, ms) {
    if (!m.kind) hubCall(s.f, { ...m, tool: !m.item });
    if (!t.spots.has(m.item)) return;
    if (m.quiet) { light(t, m.item, s.ink, false); return; }
    if (!m.change) light(t, m.item, s.ink, false);
    if (motes.length >= MOTES_MAX) { if (m.change) light(t, m.item, s.ink, true); return; }
    const e = el('i', `mote c${s.colour}${m.change ? ' full' : ''}`);
    t.rooms.append(e);
    motes.push({ e, s, item: m.item, change: m.change, from: ms + (ms - s.since < STAY_MS ? 120 : 0) });
  }
  // Runs only while something moves
  const stir = (t) => { if (!frame && !mapOn) { frameAt = 0; frame = requestAnimationFrame((ms) => roam(t, ms)); } };
  function roam(t, ms) {
    frame = 0;
    if (mapOn) return; // the map view draws no frames
    if (!t.isConnected || !t.rooms) { waiting = []; motes = []; return; }
    const dt = frameAt ? Math.min(0.1, (ms - frameAt) / 1000) : 1 / 60, at = now(), played = new Set();
    frameAt = ms;
    let moving = false;
    for (const s of t.crew.values()) {
      const due = waiting.filter((m) => whose(m) === s.key && m.due <= at);
      // Too many to visit them all: the older ones only light up
      for (const m of due.splice(0, Math.max(0, due.length - WAIT_MAX))) { played.add(m); light(t, m.item, s.ink, m.change); }
      for (const m of due) {
        if (m.item !== s.item && t.spots.has(m.item)) { if (ms - s.since < STAY_MS) break; go(t, s, m.item, ms); }
        played.add(m);
        visit(t, s, m, ms);
      }
      if (s.item !== s.home && t.spots.has(s.home) && ms - s.since >= STAY_MS && !waiting.some((m) => whose(m) === s.key && !played.has(m))) go(t, s, s.home, ms);
    }
    waiting = waiting.filter((m) => !played.has(m) && (m.due > at || t.crew.has(whose(m))));
    for (const s of t.crew.values()) {
      // On a longer way it swings out to the left
      const steps = Math.ceil(dt * 120), d = dt / steps;
      for (let i = 0; i < steps; i++) {
        const out = Math.min(1, Math.abs(s.ty - s.y) / 60) * 24;
        s.vx += ((s.tx - out - s.x) * 190 - s.vx * 25) * d; s.vy += ((s.ty - s.y) * 190 - s.vy * 25) * d;
        s.x += s.vx * d; s.y += s.vy * d;
      }
      if (Math.abs(s.tx - s.x) + Math.abs(s.ty - s.y) < 0.3 && Math.abs(s.vx) + Math.abs(s.vy) < 2) Object.assign(s, { x: s.tx, y: s.ty, vx: 0, vy: 0 }); else moving = true;
      if (s.item !== s.home && t.spots.has(s.home)) moving = true;
      pose(s);
    }
    motes = motes.filter((f) => {
      const u = (ms - f.from) / FLY_MS, p = t.spots.get(f.item);
      if (f.change && u >= 0.9) { light(t, f.item, f.s.ink, true); f.change = false; }
      if (u >= 1 || !p || !t.crew.has(f.s.key)) { f.e.remove(); return false; }
      const q = u <= 0 ? 0 : u < 0.5 ? 4 * u ** 3 : 1 - (2 - 2 * u) ** 3 / 2, k = f.e.classList.contains('full') ? 1 - q : q;
      const x0 = p.x - 114, x1 = f.s.x - 6;
      f.e.style.translate = `${x0 + (x1 - x0) * k}px ${p.y + 11 + (f.s.y - p.y) * k - Math.sin(Math.PI * q) * 9}px`;
      f.e.style.opacity = u > 0 ? Math.min(1, u * 6, (1 - u) * 6) : 0;
      return true;
    });
    if (moving || waiting.length || motes.length) frame = requestAnimationFrame((next) => roam(t, next));
  }

  /* ---------- the day, when everyone rests ---------- */
  function blocks(x, y, w, h) {
    const t = tile('blocks', 'blocks');
    place(t, x, y, w, h);
    const d = data.day, tall = w < 700;
    const list = d.blocks.slice(0, tall ? 3 : 4);
    t.classList.toggle('tall', tall);
    t.classList.toggle('dim', Boolean(d.last) && now() - d.last > HOUR);
    const least = Math.max(...list.map((b) => b.changes)) * (tall ? 0.3 : 0.24);
    fill(t, JSON.stringify([list, tall, d.changes, d.done, d.agents]), () => [el('div', 'cap2', 'Today so far'),
      el('div', 'blks', ...list.map((b) => {
        const size = Math.max(b.changes, least), big = size >= Math.max(...list.map((q) => q.changes)) * 0.45;
        const e = el('div', `blk${big ? ' big' : ''}`, el('div', 'cols2', ...b.by.map((a) => { const c = el('i', `c${a.colour}`); c.style.flexGrow = a.n; return c; })),
          el('div', 'in', el('b', '', b.name), b.done ? el('small', '', `${many(b.done, 'task')} done`) : '', el('div', 'btm', el('strong', '', String(b.changes)), el('div', 'faces', ...b.by.slice(0, big ? 3 : 1).map(() => el('span', 'face sleepy', el('i'), el('i')))))));
        e.style.flexGrow = size;
        return e;
      })), el('div', 'cap2', `${many(d.changes, 'change')}${d.agents ? ` by ${many(d.agents, 'agent')}` : ''}.${d.done ? ` ${many(d.done, 'task')} done.` : ''}`)]);
  }

  /* ---------- layouts ---------- */
  // Splits a box among n tiles: beside each other, or in two rows when that would make them narrow.
  function split(n, x, y, w, h) {
    const cols = Math.min(n, Math.max(1, Math.floor((w + GAP) / (290 + GAP))));
    const rows = Math.ceil(n / cols), out = [];
    for (let i = 0; i < n; i++) {
      const r = Math.floor(i / cols), inRow = r === rows - 1 ? n - r * cols : cols, c = i % cols;
      const bw = (w - GAP * (inRow - 1)) / inRow, bh = (h - GAP * (rows - 1)) / rows;
      out.push([x + c * (bw + GAP), y + r * (bh + GAP), bw, bh]);
    }
    return out;
  }
  // The map and the transit view: the map or the lines are the background. mapOn: the one that is shown, or false. Over it come only what waits for him, the sheet and what is shown. The tiles and the timeline are
  // not drawn at all, so their animations and the frames of the figures do not run.
  const MAPS = { map: 'liveMap', transit: 'liveTransit' };
  let mapOn = false, mapHost = null, mapCover = null;
  // What the map shares with the tiles: the states of the faces, the words, the order in which calls are played
  const mapTools = {
    call, now, calm, fresh, whose, hubCall, folderName, STAY_MS, WAIT_MAX, BEAT_MS,
    settle: settleFace, faceTime, helpers: helpersOf, says: lineOf,
    asleep: (a) => !a.done && now() - lastOf(a) > QUIET_AFTER_MS,
    clock: () => clockText(now()), zoom: () => zoom,
    cover: () => mapCover, // [x, y, w, h] of what lies over a part of the map
    covered: () => covered, // all of it is hidden
    hue(colour) { if (hues.has(colour)) return hues.get(colour); const e = el('i', `c${colour}`); mapHost.append(e); const c = hue(e, colour); e.remove(); return c; },
  };
  function enterMap() {
    mapOn = window[MAPS[viewNow()]];
    opened = null; clearTimeout(closing);
    cancelAnimationFrame(frame); frame = 0; motes = []; waiting = [];
    for (const [id, t] of tiles) if (id !== 'ask' && id !== 'sheet' && id !== 'show') { tiles.delete(id); t.remove(); }
    mapHost = el('div', 'map-host');
    stage.prepend(mapHost);
    mapOn.show(mapHost, data, mapTools);
  }
  function leaveMap() {
    mapOn.hide();
    mapOn = false;
    mapHost.remove(); mapHost = null;
    newestMove = null; // the next answer only says where everyone stands
  }
  function drawMap() {
    const tall = H > W, inner = W - PAD * 2;
    const may = data.screen.approve;
    const over = sheet && sheet.step !== 'done';
    const ask = sheet ? sheet.need : data.needs.find((n) => n.fresh && now() - n.at < HOUR / 2 && !later.has(mark(n)));
    asking = askers(ask, data.working);
    const show = !ask && showing()[0];
    const box = tall ? [PAD, PAD, inner, H * 0.5] : ask ? [PAD, PAD, Math.min(inner, 600), Math.min(H - PAD * 2, 420)] : [PAD, PAD, inner * 0.645, H - PAD * 2];
    mapCover = ask || show ? box : null;
    covered = Boolean(over || (show && big));
    if (mapOn && mapOn !== window[MAPS[viewNow()]]) leaveMap();
    if (mapOn) mapOn.update(data); else enterMap();
    for (const t of tiles.values()) t.seen = false;
    if (show) drawShow(show, box);
    if (ask) {
      if (sheet && !over) drawSheet(sheet, box);
      askCard(ask, box, may);
    }
    if (over) drawSheet(sheet, [PAD, PAD, inner, H - PAD * 2]);
    if (covered !== Boolean(over || (show && big))) { covered = !covered; mapOn.update(data); } // a show that just became large, or small
    // What is not drawn now (a task answered, a show gone) goes; the map stays
    for (const [id, t] of tiles) if (!t.seen) { tiles.delete(id); t.remove(); }
  }
  // The yellow tile of a task that waits for him: the same over the tiles and over the map
  function askCard(ask, box, may) {
    const t = tile('ask', 'ask');
    place(t, ...box);
    if (sheet) t.classList.add('hid');
    t.classList.toggle('taps', Boolean(may));
    t.onclick = may ? () => { openTask(ask); } : null;
    t.box = box;
    const title = ask.title || 'A task needs you';
    const from = [ask.by, ask.project && `for ${ask.project}`].filter(Boolean).join(', ');
    const text = ask.kind === 'blocked' ? ask.note || (may ? '' : 'It is blocked. Look in Agent tasks') : may ? '' : 'Approve it in Agent tasks';
    const more = data.needs.filter((x) => x.fresh).length - 1;
    fill(t, [title, from, text, more, may, minutes(now() - ask.at)].join('|'), () => [el('div', 'name', el('span', '', `Waiting for you${more > 0 ? `, and ${more} more` : ''}`), el('span', '', minutes(now() - ask.at))), el('h1', '', title), el('div', 'note', el('small', '', from), text && el('p', '', text)), may && el('div', 'hint', ask.kind === 'blocked' ? 'Tap to read it' : 'Tap to read and approve')].filter(Boolean));
    heading(t, title, 74, box[3] - 220);
  }
  // The agents whose own task waits for him
  const askers = (ask, work) => new Set(ask ? work.filter((a) => ask.by === a.name && (!a.task || a.task.id === ask.id)).map((a) => a.key) : []);
  function draw() {
    if (!data) return;
    if (MAPS[viewNow()]) return drawMap();
    if (mapOn) leaveMap();
    for (const t of tiles.values()) t.seen = false;
    const tall = H > W, inner = W - PAD * 2;
    const may = data.screen.approve;
    const over = sheet && sheet.step !== 'done'; // the open task covers everything
    const ask = sheet ? sheet.need : data.needs.find((n) => n.fresh && now() - n.at < HOUR / 2 && !later.has(mark(n)));
    const work = data.working.slice(0, 6), n = work.length;
    asking = askers(ask, work);
    const shows = showing();
    const show = !ask && shows[0]; // a task that waits for him goes first
    const rest = !n && !ask && !show;
    const still = rest && !(data.day.last && now() - data.day.last < QUIET_MS);
    const lanes = (rest ? data.day.lanes : data.lanes).length;
    // Beside working tiles the timeline is kept low, so that they have room for what was just done
    const lineH = Math.min(H * (rest ? 0.26 : 0.34), 56 + Math.max(lanes, 2) * (rest ? 54 : n && !ask ? 58 : 76));
    const top = H - PAD * 2 - GAP - lineH;
    // Alone on the screen for hours, the clock wanders a little so that it does not burn in
    const step = Math.floor(Date.now() / 300000);
    if (show) {
      const box = tall ? [PAD, PAD, inner, n ? top * 0.64 : top - 190] : [PAD, PAD, inner * 0.645, top];
      drawShow(show, box);
      const side = tall ? [PAD, PAD + box[3] + GAP, inner, top - box[3] - GAP] : [PAD + box[2] + GAP, PAD, inner - box[2] - GAP, top];
      if (n && !tall) { const each = Math.min(n, 2); const clockH = n < 2 ? side[3] / 2 : 0; split(each, side[0], side[1], side[2], side[3] - (clockH ? clockH + GAP : 0)).forEach((b, i) => agent(work[i], ...b, true)); if (clockH) clock(side[0], side[1] + side[3] - clockH, side[2], clockH, false); }
      else if (n) split(n, ...side).forEach((b, i) => agent(work[i], ...b, true));
      else clock(...side, false);
    } else if (rest && data.day.blocks.length) {
      const dx = PAD + [0, 14, 0, -6][step % 4], dy = [0, 0, 10, 10][step % 4], clockH = H * (tall ? 0.34 : 0.46);
      clock(dx, PAD + dy, inner, clockH, true, false, true);
      blocks(dx, PAD + dy + clockH + GAP, inner, H - PAD * 2 - clockH - GAP - 12);
    } else if (still) clock(PAD + [0, 24, 0, -24][step % 4], PAD + [-16, 0, 16, 0][step % 4], inner, H - PAD * 2, true, true);
    else if (rest) clock(PAD, PAD, inner, top, true);
    else if (ask) {
      const box = tall ? [PAD, PAD, inner, n ? top * 0.58 : top - 190] : [PAD, PAD, n ? inner * 0.65 : inner - 390, top];
      if (sheet && !over) drawSheet(sheet, box); // approved: back to the size of the yellow tile
      askCard(ask, box, may);
      const side = tall ? [PAD, PAD + box[3] + GAP, inner, top - box[3] - GAP] : [PAD + box[2] + GAP, PAD, inner - box[2] - GAP, top];
      if (n) split(n, ...side).forEach((b, i) => agent(work[i], ...b, true, asking.has(work[i].key)));
      else clock(...side, false);
    } else if (tall) {
      // On a narrow screen the list stands under the clock and may not take the room of the agents
      const rows = Math.min(3, data.things.length, inner > 560 ? 3 : listFits(inner, top * 0.42));
      let head = rows ? Math.max(170, listH(inner, rows)) : 170;
      if (data.rooms) head = roomsHead(inner, top);
      clock(PAD, PAD, inner, head, false);
      split(n, PAD, PAD + head + GAP, inner, top - head - GAP).forEach((b, i) => agent(work[i], ...b, b[3] < 200));
    } else {
      // The clock and the list of what is being worked on stand beside the agents
      const narrow = Math.max(n > 2 ? 296 : 272, inner * 0.22);
      split(n, PAD, PAD, inner - narrow - GAP, top).forEach((b, i) => agent(work[i], ...b, b[3] < 200));
      clock(PAD + inner - narrow, PAD, narrow, top, false);
    }
    if (over) drawSheet(sheet, [PAD, PAD, inner, H - PAD * 2]);
    if (opened && !over) drawAgent(opened);
    covered = Boolean(over || opened || (show && big));
    front = opened && !over ? tiles.get('one') : null; // its faces go on
    wake_();
    const story = rest && data.day.blocks.length > 0;
    timeline(PAD, still || story ? H + GAP : PAD + top + GAP, inner, lineH, rest, still || story);
    for (const [id, t] of tiles) {
      if (t.seen) continue;
      const shown = !t.classList.contains('hid');
      if (shown && id === 'show' && !(data.shows || []).some((x) => x.id === t.showing)) fold(t);
      // An agent that stopped slides away; one that is only covered for a while just fades
      if (shown && id.startsWith('a:') && !data.working.some((w) => `a:${w.key}` === id)) play(t, [{ opacity: 1, translate: '0 0', scale: 1 }, { opacity: 0, translate: '-60px 0', scale: .9 }], 520, 0, { fill: 'none' });
      t.classList.add('hid');
      if (id.startsWith('a:') && !data.lanes.some((l) => `a:${l.key}` === id)) { tiles.delete(id); setTimeout(() => t.remove(), 600); }
    }
  }

  // The design is 800 units on its short side; everything scales with the screen. It shifts a few pixels over time so that nothing burns in.
  function fit() {
    const w = innerWidth, h = innerHeight;
    const u = w >= h ? Math.min(h / 800, w / 1100) : Math.min(w / (w < 600 ? 560 : 800), h / 1000);
    W = w / u; H = h / u; zoom = u;
    const m = Math.floor(Date.now() / 300000) % 4;
    stage.style.width = `${W}px`; stage.style.height = `${H}px`;
    stage.style.transform = `translate(${[0, 2, 2, 0][m]}px, ${[0, 0, 2, 2][m]}px) scale(${u})`;
    draw();
  }

  /* ---------- asking ---------- */
  function say(title, text, lost) { message.hidden = false; message.className = lost ? 'lost' : ''; message.replaceChildren(...(lost ? [title] : [el('b', '', title), text])); }
  // An ended link never works again, so there is nothing more to ask
  function ended() { if (mapOn) leaveMap(); stopped = true; data = null; sheet = null; opened = null; clearTimeout(closing); river = null; tiles.clear(); stage.replaceChildren(); say('This link has ended', 'Make a new one in the hub: Settings, Live screens.'); }
  function take(d) {
    data = d;
    if (saving) data.screen.view = saving; // a swipe being saved is not undone by what was sent before it
    if (viewNow() !== lastView) { lastView = viewNow(); flashDots(); }
    drawDots();
    // The hub has a newer page. Once per version, so that a stubborn cache cannot make it reload for ever
    if (opened) follow_(opened);
    if (data.version !== version && sessionStorage.getItem('loaded') !== data.version) { sessionStorage.setItem('loaded', data.version); stopped = true; location.reload(); return; }
    skew = data.now - Date.now(); failed = 0; message.hidden = true;
    hear();
    if (sheet && ['load', 'read', 'pin'].includes(sheet.step)) {
      const n = data.needs.find((x) => x.id === sheet.need.id);
      if (!n || !data.screen.approve) sheet = null;
      else if (sheet.step === 'pin' && (!data.screen.pin || data.screen.locked)) Object.assign(sheet, { step: 'read', pin: '', notice: '' });
      else if (sheet.step !== 'load' && n.at > sheet.need.at) { openTask(n, 'It was changed just now. This is the new text.'); return; }
    }
    draw();
  }

  // The hub is told whether the page is in front, so that agents know whether a screen is on
  const visible = () => (document.visibilityState === 'visible' ? '1' : '0');
  // The hub sends what is new over one open connection. True when it worked for a while: then losing it is ordinary, and it connects again.
  let line = null;
  async function listen() {
    const stop = line = new AbortController();
    let heard = false, watch = 0;
    // Something always comes within 20 seconds. Silence means that the connection is gone, or that a proxy holds it back.
    const alive = (ms) => { clearTimeout(watch); watch = setTimeout(() => stop.abort(), ms); };
    alive(10000);
    try {
      const r = await fetch('stream', { headers: { 'X-Live-Token': token, 'X-Live-Visible': visible(), 'X-Live-Awake': wake }, cache: 'no-store', signal: stop.signal });
      if (r.status === 401) { ended(); return true; }
      if (!r.ok || !r.body) return false;
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = '';
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (rest + value).split('\n');
        rest = lines.pop();
        // Only the newest matters
        const last = lines.filter(Boolean).pop();
        if (!last) continue;
        const d = JSON.parse(last);
        if (d.ended) { ended(); return true; }
        heard = true;
        alive(45000);
        take(d);
      }
    } catch (e) { /* closed, or silent for too long */ } finally { clearTimeout(watch); stop.abort(); }
    return heard;
  }
  async function ask() {
    try {
      const r = await fetch('data', { headers: { 'X-Live-Token': token, 'X-Live-Visible': visible(), 'X-Live-Awake': wake }, cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (r.status === 401) ended(); else if (!r.ok) throw new Error(String(r.status)); else take(await r.json());
    } catch (e) {
      failed++;
      if (failed > 2) say(data ? 'Reconnecting' : 'The hub does not answer', 'Trying again.', Boolean(data));
    }
  }
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  // Listens; when that does not work it asks every few seconds, as a screen did before, and tries to listen again now and then.
  async function follow() {
    let misses = 0;
    while (!stopped) {
      if (await listen()) misses = 0; else misses++;
      if (stopped) return;
      const until = Date.now() + (misses < 3 ? 0 : 5 * 60000);
      do {
        const down = failed;
        await ask();
        if (down && !failed) { misses = 0; break; } // the hub is back
        if (!stopped) await pause(Math.max(failed ? Math.min(30000, POLL_MS * failed) : 0, misses ? POLL_MS : 1000));
      } while (!stopped && Date.now() < until);
    }
  }

  /* ---------- a display that stays on ---------- */
  // The page around this one (shell.js) keeps the display on, because it never reloads. It is told of every touch, and says how it went; that
  // goes to the hub (Settings), nothing is shown here.
  shell.watch((state) => { if (state !== wake) { wake = state; if (line) line.abort(); } });
  document.addEventListener('touchend', () => shell.touched(false), { passive: true });
  document.addEventListener('visibilitychange', () => { if (line) line.abort(); }); // connect again, saying whether it is seen
  // After sleep the old connection is often dead without knowing it
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && data && line) draw(); });
  // What was called while nobody could see it is not played afterwards
  document.addEventListener('visibilitychange', () => { newestMove = null; waiting = []; });
  addEventListener('online', () => { if (line) line.abort(); });
  document.addEventListener('click', () => shell.touched(true));
  let idle = 0;
  const moved = () => { document.body.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.add('idle'), 3000); };
  addEventListener('pointermove', moved);
  addEventListener('resize', fit);
  setInterval(fit, 20000);
  // A show ends on the dot
  setInterval(() => { if (data && data.shows && data.shows.some((s) => s.until && s.until <= now())) { data.shows = data.shows.filter((s) => !s.until || s.until > now()); draw(); } }, 1000);
  setInterval(() => { for (const f of document.querySelectorAll('.face')) f.classList.toggle('look', Math.random() < 0.4); }, 3500);
  // A new version of the page is picked up at night, when nobody looks.
  setInterval(() => { if (data && !data.working.length && performance.now() > 20 * HOUR) location.reload(); }, HOUR / 2);

  /* ---------- views: swipe, arrow keys, dots ---------- */
  // A swipe or an arrow key changes the view at once and saves it in the background. Until the save is done, what the hub sends does not
  // undo it; a save that fails is undone by the next answer, once. Nothing changes in a sheet, a PIN or an open agent.
  const viewDots = document.getElementById('views');
  let saving = null, seq = 0, lastView = null, dotsOff = 0, press = null, swiped = 0;
  const viewNow = () => saving || (data && data.screen.view) || 'tiles';
  const viewList = () => (data && data.screen.views) || [];
  function flashDots() { clearTimeout(dotsOff); viewDots.classList.add('on'); dotsOff = setTimeout(() => viewDots.classList.remove('on'), 3000); }
  function drawDots() {
    const list = viewList(), at = list.indexOf(viewNow());
    const sig = `${list.join()}|${at}`;
    if (viewDots.dataset.sig === sig) return;
    viewDots.dataset.sig = sig;
    viewDots.replaceChildren(...(list.length < 2 ? [] : list.map((v, i) => el('i', i === at ? 'on' : ''))));
  }
  function setView(next) {
    if (!data || next === viewNow() || !viewList().includes(next)) return;
    const mine = ++seq;
    saving = next; data.screen.view = next;
    draw(); drawDots(); flashDots();
    call('view', { view: next }).then(() => { if (mine === seq) saving = null; }, () => { if (mine === seq) saving = null; });
  }
  const canSwipe = () => Boolean(data && !sheet && !opened && !stopped && viewList().length > 1);
  function moveView(d) {
    const list = viewList(), at = list.indexOf(viewNow());
    if (at < 0) return;
    setView(list[Math.min(list.length - 1, Math.max(0, at + d))]);
  }
  addEventListener('keydown', (e) => {
    if (!canSwipe() || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); moveView(e.key === 'ArrowRight' ? 1 : -1); }
  });
  // A swipe is a clear horizontal move that starts on the screen itself: not a tap, not a scroll, not a move in a sheet
  stage.addEventListener('pointerdown', (e) => {
    press = e.isPrimary && !e.target.closest('.sheet, button') ? { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() } : null;
  });
  addEventListener('pointercancel', () => { press = null; });
  addEventListener('pointerup', (e) => {
    const p = press; press = null;
    if (!p || p.id !== e.pointerId || !canSwipe()) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (performance.now() - p.at > 900 || Math.abs(dx) < 80 || Math.abs(dx) < 2.5 * Math.abs(dy)) return;
    swiped = performance.now();
    moveView(dx < 0 ? 1 : -1);
  });
  // The click that follows a swipe is not a tap on a tile
  addEventListener('click', (e) => { if (performance.now() - swiped < 400) { e.stopPropagation(); e.preventDefault(); } }, true);

  moved(); fit();
  if (token) follow(); else say('No link', 'Open the full address made in the hub: Settings, Live screens.');
})();
