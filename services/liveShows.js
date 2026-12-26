// What an agent put on the live screens: a picture, an outfit, a trip, a flight, a list, a project or the coming deadlines. The hub draws it; an agent never sends markup or code.
// Trips, flights, projects and deadlines are read again each time (services/liveCards.js), so what changes there changes on the screen.
//   WHO        the key needs screens:show and the agent's "May show things" switch in Settings must be on (and the agent shown at all).
//   ONE EACH   a new one replaces the agent's old one.
//   HOW LONG   `minutes` from the moment a visible screen first has it. Until one does it waits WAIT_MS, then goes.
//   PRIVACY    outfits, trips, flights and deadlines are personal, a project is work; a picture is personal unless the agent says it is not. A personal one only reaches screens that allow
//              personal things, and nothing reaches a screen without titles.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const screens = require('./liveScreens');
const cards = require('./liveCards');
const { writeAtomic, toWebp } = require('./assetStore');
const { HubError } = require('./errors');

const MINUTES = 5;
const MINUTES_MAX = 30;
const WAIT_MS = 12 * 60 * 60 * 1000;
const ON_MS = 10 * 1000; // a screen that asked this recently, while visible, is on
const LATE_MS = 90 * 1000; // first seen this long after it was sent: the screen was off then
const CAPTION_MAX = 120;
const SIDE_MAX = 1600;
const BYTES_MAX = 15 * 1024 * 1024;
const NAME = /^[a-f0-9]{16}\.webp$/;

const bad = (message, status = 400, code = 'bad_request') => new HubError(status, code, message);
const onAt = new Map(); // screen id -> when it last asked while visible
const saw = (screenId, now = Date.now()) => onAt.set(screenId, now);
// What a screen says about staying on: 'on', 'released', 'unsupported' or 'refused:<reason>'. Kept in memory only.
const wakes = new Map();
const WAKE = /^(on|released|unsupported|refused:[A-Za-z]{0,30})$/;
const woke = (screenId, state) => { if (WAKE.test(String(state))) wakes.set(screenId, state); };
const wakeOf = (screenId, now = Date.now()) => (isOn(screenId, now) ? wakes.get(screenId) || null : null);
const isOn = (screenId, now = Date.now()) => now - (onAt.get(screenId) || 0) <= ON_MS;

function folder(db) {
    if (db.memory) throw bad('Pictures need a database file.', 503, 'no_folder');
    return path.join(path.dirname(db.name), 'shows');
}
const pathFor = (db, name) => (NAME.test(name) && !db.memory ? path.join(folder(db), name) : null);
function dropFile(db, name) {
    if (!NAME.test(name) || db.memory || db.prepare('SELECT 1 FROM live_shows WHERE file = ? LIMIT 1').get(name)) return;
    try { fs.unlinkSync(path.join(folder(db), name)); } catch (e) { /* already gone */ }
}

const over = (r, now) => (r.seen_at ? now - Date.parse(r.seen_at) >= r.minutes * 60000 : now - Date.parse(r.created_at) >= WAIT_MS);
function drop(db, r) {
    db.prepare('DELETE FROM live_shows WHERE id = ?').run(r.id);
    dropFile(db, r.file);
}
// The shows that are still to be seen, newest first; finished ones are removed here.
function living(db, now = Date.now()) {
    const out = [];
    for (const r of db.prepare('SELECT * FROM live_shows ORDER BY id DESC').all()) { if (over(r, now)) drop(db, r); else out.push(r); }
    return out;
}

// Removes finished shows and any file no show points at, also when no screen is open to notice
function sweep(db, now = Date.now()) {
    living(db, now);
    if (db.memory || !fs.existsSync(folder(db))) return;
    for (const f of fs.readdirSync(folder(db))) dropFile(db, f);
}
const SWEEP_MS = 10 * 60 * 1000;
function start(getDb) {
    const run = () => { try { sweep(getDb()); } catch (e) { console.error('show cleanup failed:', e.message); } };
    run();
    setInterval(run, SWEEP_MS).unref();
}

// May this agent show things? Answers with why not, in words for the agent.
function needAllowed(db, keyName) {
    const a = screens.agentsFor(db, [keyName]).get(keyName);
    if (!a.may_show || !a.shown) throw bad(`Not allowed yet. Atit turns it on in the hub: Settings, Live screens, Agents, "${a.shown ? 'May show things' : 'Show'}" for ${a.name}.`, 403, 'not_allowed');
}

// screen: a name or an id; nothing means every screen.
function findScreen(db, wanted) {
    if (wanted == null || wanted === '') return null;
    const all = screens.list(db);
    const s = all.find((x) => String(x.id) === String(wanted) || x.name.toLowerCase() === String(wanted).trim().toLowerCase());
    if (!s) throw bad(`There is no screen "${String(wanted).slice(0, 40)}". There is: ${all.map((x) => x.name).join(', ') || 'none'}.`, 404, 'not_found');
    return s.id;
}

// What an agent asked for, checked before anything is stored
function request(db, keyName, input = {}) {
    needAllowed(db, keyName);
    const minutes = input.minutes == null ? MINUTES : Number(input.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MINUTES_MAX) throw bad(`minutes is 1 to ${MINUTES_MAX}.`);
    const caption = String(input.caption == null ? '' : input.caption).replace(/\s+/g, ' ').trim();
    if (caption.length > CAPTION_MAX) throw bad(`A caption has at most ${CAPTION_MAX} characters.`);
    return { minutes, caption: caption || null, screen_id: findScreen(db, input.screen), personal: input.personal !== false };
}

const usable = (s, r) => s.titles && (s.personal || !r.personal) && (r.screen_id == null || r.screen_id === s.id);

function put(db, keyName, req, content, buffer = null) {
    needAllowed(db, keyName); // the switch may have gone off since the request
    // The chosen screen may have been removed since then
    if (req.screen_id != null && !screens.list(db).some((s) => s.id === req.screen_id)) throw bad('That screen was removed.', 404, 'not_found');
    const name = buffer ? `${crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16)}.webp` : null;
    if (name) {
        fs.mkdirSync(folder(db), { recursive: true });
        writeAtomic(path.join(folder(db), name), buffer);
    }
    const old = db.prepare('SELECT * FROM live_shows WHERE key_name = ?').get(keyName);
    let id;
    try {
        // Together, so that a failure keeps the old one
        id = db.transaction(() => {
            if (old) db.prepare('DELETE FROM live_shows WHERE id = ?').run(old.id);
            return Number(db.prepare('INSERT INTO live_shows (key_name, kind, file, ref, caption, title, items, personal, minutes, screen_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(keyName, content.kind, name, content.ref || null, req.caption, content.title || null, content.items ? JSON.stringify(content.items) : null, +content.personal, req.minutes, req.screen_id, new Date().toISOString()).lastInsertRowid);
        })();
    } catch (err) {
        if (name) dropFile(db, name);
        throw err;
    }
    if (old) dropFile(db, old.file);
    const r = db.prepare('SELECT * FROM live_shows WHERE id = ?').get(id);
    const all = screens.list(db).filter((s) => !s.expires_at || Date.parse(s.expires_at) > Date.now());
    const can = all.filter((s) => usable(s, r));
    const on = can.filter((s) => isOn(s.id)).map((s) => s.name);
    return {
        status: 'shown', id, minutes: req.minutes,
        now_on: on,
        note: on.length ? `It is on ${on.join(', ')} now.` : can.length ? 'No screen that may show it is on. It waits up to 12 hours; send it another way if it cannot wait.'
            : all.length ? 'No screen may show it (personal things or titles are off, or the chosen screen does not allow it).' : 'There are no screens.',
    };
}

async function picture(db, keyName, req, buffer) {
    needAllowed(db, keyName); // before any work on the file
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw bad('Send an image file.');
    if (buffer.length > BYTES_MAX) throw bad('The picture is larger than 15 MB.', 413, 'too_large');
    let out;
    try { out = await toWebp(buffer, SIDE_MAX, 88); } catch (err) { throw bad('The file must be a PNG, JPEG or WebP image.'); }
    return put(db, keyName, req, { kind: 'picture', personal: req.personal }, out);
}

// A picture the hub already stores (the Assets page): no upload. Only what is public in the portfolio counts as not personal.
async function asset(db, keyName, req, group, name) {
    const assets = require('./assets');
    const { file: from, mime } = assets.open(db, group, name);
    if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw bad('Only a PNG, JPEG or WebP picture can be shown.');
    // A portfolio file the public site does not serve (unpublished, unused) is as private as anything else
    const open = /^portfolio/.test(group) && assets.list(db).some((a) => a.group === group && a.name === name && a.access === 'public');
    return picture(db, keyName, { ...req, personal: !open }, fs.readFileSync(from));
}

async function outfit(db, keyName, req, outfitId) {
    const o = require('./wardrobe').getOutfit(db, outfitId);
    const { buffer } = await require('./wardrobeCollage').render(db, o.id, { width: 900 });
    return put(db, keyName, req, { kind: 'outfit', personal: true, title: o.name || `Outfit ${o.id}`, items: o.items.map((i) => i.name).slice(0, 8) }, buffer);
}

// A trip or a flight by its number; it must exist
function card(db, keyName, req, kind, id) {
    cards[kind](db, id);
    return put(db, keyName, req, { kind, ref: Number(id), personal: true });
}

const LIST_MAX = 10;
// Lines the agent wrote itself. `done` on any of them makes it a checklist; it is ticked by sending it again.
function list_(db, keyName, req, input = {}) {
    const line = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
    const title = line(input.title, 60);
    if (!title) throw bad('A list needs a title.');
    const items = Array.isArray(input.items) ? input.items : [];
    if (!items.length || items.length > LIST_MAX) throw bad(`A list has 1 to ${LIST_MAX} items.`);
    const clean = items.map((i) => {
        const text = line(i && typeof i === 'object' ? i.text : i, 70);
        if (!text) throw bad('Every item needs some text.');
        return i && typeof i.done === 'boolean' ? { text, done: i.done } : { text };
    });
    return put(db, keyName, req, { kind: 'list', title, items: clean, personal: req.personal });
}

function projectCard(db, keyName, req, id) {
    cards.project(db, id);
    return put(db, keyName, req, { kind: 'project', ref: Number(id), personal: false });
}

function deadlinesCard(db, keyName, req, days = 30) {
    const d = typeof days === 'number' ? days : NaN;
    if (!Number.isInteger(d) || d < 1 || d > 365) throw bad('days is 1 to 365.');
    if (!cards.deadlines(db, d).rows.length) throw bad(`Nothing is due in the next ${d} days.`, 404, 'not_found');
    return put(db, keyName, req, { kind: 'deadlines', ref: d, personal: true });
}

function clear(db, keyName) {
    const r = db.prepare('SELECT * FROM live_shows WHERE key_name = ?').get(keyName);
    if (r) drop(db, r);
    return { status: r ? 'cleared' : 'unchanged' };
}

const list = (db, now = Date.now()) => screens.list(db).filter((s) => !s.expires_at || Date.parse(s.expires_at) > now)
    .map((s) => ({ name: s.name, on: isOn(s.id, now), personal: s.personal && s.titles, shows_pictures: s.titles }));

// What this screen shows now. A visible screen that gets it starts its minutes.
function forScreen(db, screen, visible, now = Date.now()) {
    const known = new Map(screens.agents(db).map((a) => [a.key, a]));
    return living(db, now).filter((r) => { const a = known.get(r.key_name); return a && a.may_show && a.shown && usable(screen, r); }).flatMap((r) => {
        let data = null;
        if (r.ref != null) { try { data = cards[r.kind](db, r.ref, new Date(now), { notes: screen.notes }); } catch (e) { drop(db, r); return []; } } // the record was deleted
        if (visible && !r.seen_at) {
            r.seen_at = new Date(now).toISOString();
            db.prepare('UPDATE live_shows SET seen_at = ? WHERE id = ?').run(r.seen_at, r.id);
        }
        const a = known.get(r.key_name);
        // Paid, done or moved away since it was sent: there is nothing left to say
        if (r.kind === 'deadlines' && !data.rows.length) { drop(db, r); return []; }
        return [{
            id: r.id, kind: r.kind, card: data, name: a.name, colour: a.colour, caption: r.caption, title: r.title, items: r.items ? JSON.parse(r.items) : null,
            at: Date.parse(r.created_at), until: r.seen_at ? Date.parse(r.seen_at) + r.minutes * 60000 : null, late: Boolean(r.seen_at) && Date.parse(r.seen_at) - Date.parse(r.created_at) > LATE_MS,
        }];
    });
}

// The picture itself, only for a screen that may show it
function file(db, screen, id, now = Date.now()) {
    const r = /^\d{1,9}$/.test(String(id)) && living(db, now).find((x) => x.id === Number(id));
    const p = r && usable(screen, r) && forScreen(db, screen, false, now).some((x) => x.id === r.id) && pathFor(db, r.file);
    if (!p || !fs.existsSync(p)) throw bad('That is not shown any more.', 404, 'gone');
    return p;
}

module.exports = { list_, projectCard, deadlinesCard, woke, wakeOf, needAllowed, sweep, start, request, picture, asset, outfit, card, put, clear, list, forScreen, file, saw, isOn, living, MINUTES, MINUTES_MAX, WAIT_MS };
