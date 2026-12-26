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
  const token = location.hash.slice(1);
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
  // A task that was just finished is marked for a moment before its tile says so
  function celebrate(t) {
    if (calm.matches || t.classList.contains('small')) return;
    const label = el('b', '', 'Task finished');
    const over = el('div', 'cheer', tick(), label);
    t.append(over);
    rise(label, 800);
    play(over, [{ opacity: 0 }, { opacity: 1 }], 260);
    play(over, [{ opacity: 1 }, { opacity: 0 }], 450, 2500, { fill: 'forwards' }).finished.then(() => over.remove(), () => over.remove());
  }
  function tile(id, cls) {
    let t = tiles.get(id);
    if (!t) { t = el('section', `tile hid ${cls}`); t.sig = ''; tiles.set(id, t); stage.append(t); t.getBoundingClientRect(); }
    return t;
  }
  const place = (t, x, y, w, h, small) => { const from = t.classList.contains('hid') ? 0 : t.w; Object.assign(t.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` }); t.w = w; t.h = h; t.classList.remove('hid'); t.classList.toggle('small', Boolean(small)); t.seen = true; settle(t, from, w); };
  // Only rebuilt when its words change, so that nothing flickers and animations run on.
  const fill = (t, sig, make) => { if (t.sig !== sig) { t.sig = sig; t.replaceChildren(...make(), ...[...t.children].filter((c) => c.classList.contains('cheer'))); } };

  // The largest size at which a heading fits its tile
  function heading(t, text, max, room) {
    const h = t.querySelector('h1');
    const inner = t.w - (t.classList.contains('ask') ? 72 : 56);
    let size = max, lines = 1;
    for (; size > 22; size -= 2) { const perLine = inner / (size * 0.5); lines = Math.ceil(text.length / perLine * 1.12); const longest = Math.max(...text.split(' ').map((w) => w.length)); if (lines * size * 1.05 <= room && longest <= perLine) break; }
    h.style.fontSize = `${size}px`;
    h.style.webkitLineClamp = String(Math.max(1, Math.floor(room / (size * 1.05))));
  }
  const words = (e) => { const s = el('span', '', `${e.verb} ${e.what}`); if (e.title) s.append(' ', el('b', '', e.title)); if (e.how) s.append(': ', el('b', '', e.how)); return s; };
  const row = (e, colour, fresh) => el('div', `row c${colour}${fresh ? ' new' : ''}`, el('i', `dot${e.change ? ' full' : ''}`), words(e), el('em', '', minutes(now() - e.at).replace('just now', 'now')));

  function agent(a, x, y, w, h, small, waiting) {
    const t = tile(`a:${a.key}`, `agent c${a.colour}`);
    t.who = a.name;
    const before = [held(t, 'h1'), held(t, '.note p')];
    place(t, x, y, w, h, small);
    const title = a.task ? a.task.title || 'Working on a task' : a.head.title;
    const where = a.task ? a.task.project || '' : a.head.sub;
    const did = [a.reads && `read ${many(a.reads, 'thing')}`, a.changes && `changed ${a.changes}`].filter(Boolean).join(', ');
    const small2 = a.note ? ago(a.note.at) : 'so far';
    const text = a.note ? a.note.text : did ? `${did[0].toUpperCase()}${did.slice(1)}${a.areas > 1 ? `, in ${a.areas} parts of the hub` : ''}` : '';
    const time = waiting ? 'waiting' : minutes(now() - a.since);
    const done = t.hadTask && !a.task && /^Finished/.test(a.head.title);
    t.hadTask = Boolean(a.task);
    // The minutes are written in place: rebuilding the tile for them would move everything in it
    fill(t, JSON.stringify([a.name, title, where, Boolean(text), text]), () => [
      el('div', 'name', el('span', 'face', el('i'), el('i')), el('span', '', a.name), el('span', '')), el('h1', '', title), el('div', 'where', where), el('div', 'using'), t.acts || (t.acts = el('div', 'acts')), text && el('div', 'note', el('small', ''), el('p', '', text)), t.pulse || (t.pulse = el('div', 'pulse', ...Array.from({ length: BARS }, () => el('u'))))].filter(Boolean));
    write(t.querySelector('.name > :last-child'), time);
    write(t.querySelector('.note small'), small2);
    // Tools can change several times a second: each stays long enough to be read
    const tool = a.tool ? (a.head && a.head.title.endsWith(` ${a.tool.name}`) ? a.tool.text : `${a.tool.name}: ${a.tool.text.charAt(0).toLowerCase()}${a.tool.text.slice(1)}`) : '';
    if (tool !== t.tool && !(Date.now() - t.toolAt < TOOL_HOLD_MS)) { t.tool = tool; t.toolAt = Date.now(); t.fresh = true; }
    if (tool !== t.tool) { clearTimeout(t.toolLater); t.toolLater = setTimeout(draw, TOOL_HOLD_MS); }
    const line = t.querySelector('.using');
    if (line.textContent !== (t.tool || '')) { line.textContent = t.tool || ''; if (t.fresh) { line.classList.remove('new'); line.getBoundingClientRect(); line.classList.add('new'); } }
    t.fresh = false;
    heading(t, title, small ? 30 : w > 560 ? 58 : 40, small ? h - 130 : Math.min(h - 330, w > 560 ? 130 : 92));
    t.classList.add('taps');
    t.onclick = () => openAgent(a);
    words_(t, 'h1', before[0]);
    words_(t, '.note p', before[1]);
    if (done) celebrate(t);
    alive(t, a, small);
  }

  /* ---------- the signs of life on a tile ---------- */
  const BARS = 40, BAR_MS = 15000, ACT_H = 46, SLEEPY_MS = 3 * 60000;
  // "Gitea: reading pull request", "Read the project Personal API"
  const did = (e) => { const s = el('span', ''); if (e.doing) s.append(`${e.what}: `, el('b', '', e.doing.charAt(0).toLowerCase() + e.doing.slice(1))); else { s.append(`${e.verb} ${e.what}`); if (e.title) s.append(' ', el('b', '', e.title)); } return s; };
  // Changes only when the words do
  const write = (e, text) => { if (e && e.textContent !== text) e.textContent = text; };
  const actRow = (e) => el('div', `act${e.change ? ' w' : ''}`, el('i'), did(e), el('em', ''));
  function alive(t, a, small) {
    // As many of the last actions as fit between the heading and the note: three, more in a very tall tile
    let room = 0;
    if (!small) {
      // Measured without the list, and with fixed gaps where the layout would otherwise stretch
      t.classList.add('measuring');
      const used = [...t.children].reduce((n, c) => (c === t.acts || !c.offsetHeight || c.matches('.ghost, .cheer') ? n : n + c.offsetHeight + parseFloat(getComputedStyle(c).marginTop || 0)), 0);
      room = t.h - used - 62;
      t.classList.remove('measuring');
    }
    const fits = Math.max(0, Math.min(t.h > 600 ? 7 : 3, Math.floor(room / ACT_H)));
    const newest = a.recent[0];
    const have = new Map([...t.acts.children].map((r) => [Number(r.dataset.id), r]));
    const rows = a.recent.slice(0, fits).map((e) => {
      const said = JSON.stringify([e.verb, e.what, e.title, e.doing, e.change]);
      let r = have.get(e.id);
      if (!r || r.dataset.said !== said) { r = actRow(e); r.dataset.id = e.id; r.dataset.said = said; if (t.seen_id && e.id > t.seen_id) { r.classList.add('in'); r.addEventListener('animationend', () => r.classList.remove('in'), { once: true }); } }
      const ago_ = minutes(now() - e.at).replace('just now', 'now');
      const em = r.querySelector('em'); if (em.textContent !== ago_) em.textContent = ago_;
      return r;
    });
    if (rows.length !== t.acts.children.length || rows.some((r, i) => t.acts.children[i] !== r)) t.acts.replaceChildren(...rows);
    t.acts.style.height = `${rows.length * ACT_H}px`;
    // the line about the tool in use says the same as the list
    t.querySelector('.using').hidden = rows.length > 0;
    t.listed = rows.length > 0;
    const face = t.querySelector('.face');
    face.classList.toggle('sleepy', Boolean(newest) && now() - newest.at > SLEEPY_MS);
    if (newest && t.seen_id && newest.id > t.seen_id) react(face, newest.change);
    if (newest) t.seen_id = Math.max(t.seen_id || 0, newest.id);
    t.key = a.key;
    pulse(t);
  }
  // It looks around when it reads, and hops when it changed something
  function react(face, change) {
    if (change) { face.classList.remove('happy'); face.getBoundingClientRect(); face.classList.add('happy'); return; }
    [['-4px', 0], ['4px', 220], ['-3px', 440], ['0px', 660]].forEach(([x, ms]) => setTimeout(() => face.querySelectorAll('i').forEach((i) => { i.style.translate = x; }), ms));
  }
  // The last ten minutes: a short bar for a read, a tall one for a change
  function pulse(t) {
    if (!t.pulse || !data) return;
    const lane = data.lanes.find((l) => l.key === t.key);
    const end = Math.ceil(now() / BAR_MS) * BAR_MS;
    const kinds = new Array(BARS).fill('');
    for (const d of (lane ? lane.dots : [])) { const i = BARS - 1 - Math.floor((end - d.at) / BAR_MS); if (i >= 0 && i < BARS && kinds[i] !== 'w') kinds[i] = d.change ? 'w' : 'r'; }
    [...t.pulse.children].forEach((u, i) => { if (u.className !== kinds[i]) u.className = kinds[i]; });
  }
  setInterval(() => { for (const [id, t] of tiles) if (id.startsWith('a:')) pulse(t); }, BAR_MS);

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
  const stampOf = (key) => JSON.stringify([data.rev, data.screen.sees, data.working.find((w) => w.key === key)]);
  function follow_(s) {
    if (!data.lanes.some((l) => l.key === s.key)) { opened = null; return; }
    const stamp = stampOf(s.key);
    if (stamp === s.stamp) return;
    // Under other switches nothing that is held may stay up while the new answer is on its way
    if (JSON.parse(stamp)[1] !== JSON.parse(s.stamp)[1]) s.info = null;
    s.stamp = stamp;
    loadAgent(s);
  }
  async function loadAgent(s) {
    const asked = s.stamp;
    try { const info = await call(`agent?key=${encodeURIComponent(s.key)}`); if (opened === s && s.stamp === asked) { s.info = info; draw(); } } catch (e) { if (opened === s) closeAgent(); }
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
    fill(t, JSON.stringify([s.key, d, d && d.events.map((e) => minutes(now() - e.at)), d && d.wrote.map((n) => minutes(now() - n.at)), d && d.since && minutes(now() - d.since)]), () => {
      const head = el('div', 'name', el('span', 'face', el('i'), el('i')), el('span', '', d && d.since ? `${s.name}, ${minutes(now() - d.since)} on this` : s.name), el('span', '', 'Close'));
      if (!d) return [head];
      const title = d.task ? d.task.title || 'Working on a task' : (d.head && d.head.title) || 'The last hour';
      const where = d.task ? [d.task.project, `task #${d.task.id}`].filter(Boolean).join(', ') : (d.head && d.head.sub) || '';
      const left = el('div', 'l', ...(d.brief ? [el('h2', '', 'The task'), el('div', 'brief-text', ...d.brief.split(/\n+/).filter(Boolean).map((p) => el('p', '', p)))] : []),
        ...(d.wrote.length ? [el('h2', '', 'What it wrote'), ...d.wrote.map((n) => el('div', 'n', el('small', '', ago(n.at)), el('p', '', n.text)))] : []));
      const right = el('div', 'r', el('h2', '', `The last hour: ${d.reads} read, ${d.changes} changed`), ...d.events.map((e) => { const r = actRow(e); r.querySelector('em').textContent = minutes(now() - e.at).replace('just now', 'now'); return r; }));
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
    const top = (i) => 50 + i * pitch;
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
        Object.assign(bar.style, { left: `${left}px`, width: `${wide}px`, top: `${top(i)}px`, height: `${Math.min(42, pitch - 20)}px`, lineHeight: `${Math.min(42, pitch - 20)}px` });
        rv.append(bar);
      }
      // Points too close to tell apart are one; a change is never hidden behind a read.
      let last = null;
      for (const d of l.dots || []) {
        const px = X(d.at) - 6;
        if (last && px - last.px < 12) { if (d.change) last.e.classList.add('full'); last.id = d.id; if (d.id > seenPoint && seenPoint) last.e.classList.add('new'); newest = Math.max(newest, d.id); continue; }
        const e = el('i', `point c${l.colour}${d.change ? ' full' : ''}${d.id > seenPoint && seenPoint ? ' new' : ''}`);
        Object.assign(e.style, { left: `${px}px`, top: `${top(i) + Math.min(42, pitch - 20) + 5}px` });
        rv.append(e);
        last = { px, e };
        newest = Math.max(newest, d.id);
      }
    });
    seenPoint = Math.max(newest, 1);
    const names = el('div', 'names', ...lanes.map((l, i) => { const s = el('span', '', l.name); s.style.top = `${top(i) + Math.min(42, pitch - 20) / 2 - 10}px`; return s; }));
    const line = el('div', 'now');
    line.style.left = `${nowX}px`;
    const key = !rest && w >= 700 && el('div', 'key', el('span', '', el('i', 'dot'), 'read'), el('span', '', el('i', 'dot full'), 'changed'));
    t.replaceChildren(...[rv, names, line, key].filter(Boolean));
    river = { rv, k, at, rest };
  }
  // Between two answers the river moves on by itself.
  setInterval(() => {
    if (!river || river.rest) return;
    const s = (now() - river.at) * river.k;
    river.rv.style.transform = `translateX(${-s}px)`;
    for (const b of river.rv.querySelectorAll('[data-on]')) b.style.width = `${Math.max(12, parseFloat(b.style.width) + river.k * 1000)}px`;
  }, 1000);

  /* ---------- clock and list ---------- */
  function clock(x, y, w, h, rest, quiet = false) {
    const t = tile('clock', 'clock dark');
    place(t, x, y, w, h);
    t.classList.toggle('rest', rest);
    t.classList.toggle('quiet', quiet);
    if (!t.time) { t.time = el('div', 'time'); t.sum = el('div', 'sum'); t.append(t.time, t.sum); }
    t.time.textContent = clockText(now());
    t.time.style.fontSize = `${Math.min(rest ? 300 : 118, (w - 70) / 2.6, rest ? h * 0.62 : h * 0.5)}px`;
    const d = data.day, waits = data.needs.length;
    const parts = [];
    if (rest) parts.push('Everyone is resting.', ' ', d.done ? `${many(d.done, 'task')} done today` : d.changes ? `${many(d.changes, 'change')} today` : 'A quiet day so far', d.agents ? ` by ${many(d.agents, 'agent')}.` : '.', d.last ? ` Last activity ${ago(d.last)}.` : '');
    else parts.push(d.done ? `${many(d.done, 'task')} done today` : `${many(d.changes, 'change')} today`);
    if (waits) parts.push(el('br'), el('b', '', `${waits} waiting for you`));
    t.sum.replaceChildren(...parts);
    t.classList.toggle('taps', Boolean(waits && data.screen.approve));
    t.onclick = waits && data.screen.approve ? () => openTask(data.needs[0]) : null;
  }
  let seenRow = 0;
  function list(events, x, y, w, h, colour) {
    const t = tile('feed', 'feed dark');
    place(t, x, y, w, h);
    t.classList.toggle('narrow', w < 340);
    const narrow = w < 340, fits = [];
    let left = h - 28;
    for (const e of events) { left -= narrow ? (e.text ? 78 : 58) : e.text ? 68 : 46; if (left < 0 && fits.length) break; fits.push(e); }
    fill(t, JSON.stringify([w, fits.map((e) => [e.id, e.verb, e.what, e.title, e.text, minutes(now() - e.at)])]), () => fits.map((e) => {
      const r = row(e, colour == null ? e.colour : colour, seenRow && e.id > seenRow);
      if (!narrow && e.text) { r.classList.add('two'); r.querySelector('span').append(el('small', '', e.text)); }
      if (narrow) { r.classList.add('two'); r.querySelector('em').remove(); const did = `${e.verb} ${e.what}`; r.querySelector('span').replaceChildren(el('b', '', e.title || did), el('small', '', e.text || [e.title ? did : e.how, minutes(now() - e.at).replace('just now', 'now')].filter(Boolean).join(' · '))); if (e.text) r.classList.add('says'); }
      return r;
    }));
    if (fits.length) seenRow = Math.max(seenRow, fits[0].id);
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
  function draw() {
    if (!data) return;
    for (const t of tiles.values()) t.seen = false;
    const tall = H > W, inner = W - PAD * 2;
    const may = data.screen.approve;
    const over = sheet && sheet.step !== 'done'; // the open task covers everything
    const ask = sheet ? sheet.need : data.needs.find((n) => n.fresh && now() - n.at < HOUR / 2 && !later.has(mark(n)));
    const work = data.working.slice(0, 6), n = work.length;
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
    } else if (still) clock(PAD + [0, 24, 0, -24][step % 4], PAD + [-16, 0, 16, 0][step % 4], inner, H - PAD * 2, true, true);
    else if (rest) clock(PAD, PAD, inner, top, true);
    else if (ask) {
      const waits = (a) => ask.by === a.name && (!a.task || a.task.id === ask.id);
      const box = tall ? [PAD, PAD, inner, n ? top * 0.58 : top - 190] : [PAD, PAD, n ? inner * 0.65 : inner - 390, top];
      if (sheet && !over) drawSheet(sheet, box); // approved: back to the size of the yellow tile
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
      const side = tall ? [PAD, PAD + box[3] + GAP, inner, top - box[3] - GAP] : [PAD + box[2] + GAP, PAD, inner - box[2] - GAP, top];
      if (n) split(n, ...side).forEach((b, i) => agent(work[i], ...b, true, waits(work[i])));
      else clock(...side, false);
    } else if (tall) {
      const head = 170, feedH = Math.min(330, top * 0.3), mid = top - head - feedH - GAP * 2;
      clock(PAD, PAD, inner, head, false);
      // Upright too: when the tiles can carry their own lists, they get the list's place
      const full = split(n, PAD, PAD + head + GAP, inner, top - head - GAP);
      const own = full.every((b) => b[3] >= 420);
      (own ? full : split(n, PAD, PAD + head + GAP, inner, mid)).forEach((b, i) => agent(work[i], ...b, b[3] < 250));
      if (!own) list(n === 1 && !work[0].task ? work[0].recent : data.feed, PAD, PAD + head + mid + GAP * 2, inner, feedH, n === 1 && !work[0].task ? work[0].colour : null);
    } else {
      const side = n === 1 ? inner * 0.42 : Math.max(292, inner * 0.24);
      const head = Math.min(200, top * 0.42);
      // When every tile carries its own list, only the clock stays beside them
      const narrow = Math.max(262, inner * 0.21);
      const boxes = split(n, PAD, PAD, inner - narrow - GAP, top);
      if (boxes.every((b) => b[3] >= 420)) {
        boxes.forEach((b, i) => agent(work[i], ...b, false));
        clock(PAD + inner - narrow, PAD, narrow, top, false);
      } else {
        split(n, PAD, PAD, inner - side - GAP, top).forEach((b, i) => agent(work[i], ...b, b[3] < 250));
        clock(PAD + inner - side, PAD, side, head, false);
        list(data.feed, PAD + inner - side, PAD + head + GAP, side, top - head - GAP);
      }
    }
    if (over) drawSheet(sheet, [PAD, PAD, inner, H - PAD * 2]);
    if (opened && !over) drawAgent(opened);
    timeline(PAD, still ? H + GAP : PAD + top + GAP, inner, lineH, rest, still);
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
    W = w / u; H = h / u;
    const m = Math.floor(Date.now() / 300000) % 4;
    stage.style.width = `${W}px`; stage.style.height = `${H}px`;
    stage.style.transform = `translate(${[0, 2, 2, 0][m]}px, ${[0, 0, 2, 2][m]}px) scale(${u})`;
    draw();
  }

  /* ---------- asking ---------- */
  function say(title, text, lost) { message.hidden = false; message.className = lost ? 'lost' : ''; message.replaceChildren(...(lost ? [title] : [el('b', '', title), text])); }
  // An ended link never works again, so there is nothing more to ask
  function ended() { stopped = true; data = null; sheet = null; opened = null; clearTimeout(closing); river = null; tiles.clear(); stage.replaceChildren(); say('This link has ended', 'Make a new one in the hub: Settings, Live screens.'); }
  function take(d) {
    data = d;
    // The hub has a newer page. Once per version, so that a stubborn cache cannot make it reload for ever
    if (opened) follow_(opened);
    if (data.version !== version && sessionStorage.getItem('loaded') !== data.version) { sessionStorage.setItem('loaded', data.version); stopped = true; location.reload(); return; }
    skew = data.now - Date.now(); failed = 0; message.hidden = true;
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
  // Keeping the display on. The system may take the lock back at any time (power saving, a system panel), so it is watched and asked
  // for again: when it goes, every half minute, and at any touch. How it went is told to the hub (Settings), nothing is shown here.
  let lock = null, asking = false;
  function tell(state) { if (state !== wake) { wake = state; if (line) line.abort(); } }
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
  document.addEventListener('visibilitychange', awake);
  document.addEventListener('touchend', awake, { passive: true });
  setInterval(awake, 30000);
  document.addEventListener('visibilitychange', () => { if (line) line.abort(); }); // connect again, saying whether it is seen
  // After sleep the old connection is often dead without knowing it
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && data && line) draw(); });
  addEventListener('online', () => { if (line) line.abort(); });
  document.addEventListener('click', () => { awake(); if (!document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); });
  let idle = 0;
  const moved = () => { document.body.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.add('idle'), 3000); };
  addEventListener('pointermove', moved);
  addEventListener('resize', fit);
  addEventListener('hashchange', () => location.reload());
  setInterval(fit, 20000);
  // A show ends on the dot
  setInterval(() => { if (data && data.shows && data.shows.some((s) => s.until && s.until <= now())) { data.shows = data.shows.filter((s) => !s.until || s.until > now()); draw(); } }, 1000);
  setInterval(() => { for (const f of document.querySelectorAll('.face')) f.classList.toggle('look', Math.random() < 0.4); }, 3500);
  // A new version of the page is picked up at night, when nobody looks.
  setInterval(() => { if (data && !data.working.length && performance.now() > 20 * HOUR) location.reload(); }, HOUR / 2);

  moved(); awake(); fit();
  if (token) follow(); else say('No link', 'Open the full address made in the hub: Settings, Live screens.');
})();
