// Where everything is on the live map. A place is given once and kept (migration 072), so nothing on the map moves, also not after a restart.
//
// AREAS   circles: one per project with its tasks, one per other domain that has records. A domain has its own seat (SEATS); what has none, and every
//         project, takes the first free spot on a spiral from the middle. A circle has room for ROOM times what it held when it was made, and never moves or grows.
// SLOTS   the places in a circle, outward on the golden angle. A new record takes the lowest free one, a record that is gone frees its own. When a
//         circle is full its slots are divided anew, twice as many: the only time that dots shift, and it is rare.
// RING    the outer band of a project, for what is worked on but is no record of its own: folders, pull requests, the log, the details. When its places
//         are taken the one unused longest is given away, never one that a screen may still list.
// SCREENS what a screen may not see is left out of view(). Without titles all tasks lie in one circle and all projects in another, with slots of their own
//         (anon:), so no place says what belongs together. The seat of a domain is kept free in its full size (`max`), also when it is empty: a gap in the
//         map of a screen without personal things says nothing about how much there is.
// WRITES  only when something is new or gone. The records are read at most every LOOK_MS, and at once for a touched one that has no place yet.
const crypto = require('crypto');
const domains = require('./domains');
const graph = require('./graph');

const LOOK_MS = 30 * 1000;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const ROOM = 1.6;
const MIDDLE = { x: 470, y: 378 };
const GAP = 4; // between two circles
const STEP = 3.1; // of the spiral
const PAD = 4; // from the outermost slot to the edge
const RING = 14; // width of the band
const RING_SLOTS = 12;
const RING_MAX = 24; // when all of them are in use at once
const RING_KEEP_MS = 70 * 60 * 1000; // longer than a screen lists a thing (an hour) and than used_at may be behind
const RING_WRITE_MS = 10 * 60 * 1000;
const MISSING_MAX = 500;
// sp: between two slots, max: the largest circle, size: of a dot (1 to 3). No two seats may overlap (tests/livePlaces.test.js).
const PROJECT = { sp: 9, min: 4, max: 160, size: 2 };
const OTHER = { sp: 7, min: 9, max: 60, size: 2 };
const SEATS = {
    'domain:lifelog': { x: 118, y: 530, sp: 4.4, max: 110, size: 1 },
    'domain:wardrobe': { x: 104, y: 262, sp: 4.4, max: 90, size: 1 },
    'domain:papers': { x: 806, y: 150, sp: 12, max: 75, size: 3 },
    'domain:notes': { x: 972, y: 110, sp: 8, max: 75, size: 2 },
    'domain:entities': { x: 1080, y: 270, sp: 7, max: 80, size: 2 },
    'domain:machines': { x: 850, y: 322, sp: 9, max: 65, size: 2 },
    'domain:digests': { x: 992, y: 436, sp: 5, max: 80, size: 1 },
    'domain:trips': { x: 806, y: 492, sp: 6, max: 65, size: 2 },
    'domain:places': { x: 1106, y: 570, sp: 8, max: 60, size: 2 },
    'domain:deadlines': { x: 962, y: 612, sp: 8, max: 60, size: 2 },
    'domain:preferences': { x: 792, y: 640, sp: 6.6, max: 60, size: 2 },
    'domain:vehicles': { x: 1090, y: 720, sp: 12, max: 40, size: 3 },
    'domain:agent_tasks': { x: 300, y: 740, sp: 8, max: 60, size: 2 }, // the tasks without a project
    'anon:agent_tasks': { x: 390, y: 378, sp: 8, max: 165, size: 2 },
    'anon:projects': { x: 650, y: 378, sp: 9, max: 85, size: 2 },
};
const TOGETHER = { flights: 'trips' }; // domains that share a circle
const NAMES = { 'domain:entities': 'People and topics', 'domain:agent_tasks': 'Other tasks' };

const styleOf = (key) => (key.startsWith('project:') ? PROJECT : { ...OTHER, ...SEATS[key] });
const domainOf = (rec) => { const d = rec.slice(0, rec.indexOf(':')); return d === 'outfit' ? 'wardrobe' : d; };
const round = (n) => Math.round(n * 10) / 10;
const byId = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1);

const states = new WeakMap(); // one per open database
function stateOf(db) {
    if (!states.has(db)) states.set(db, { read: null, version: 0, areas: new Map(), slots: new Map(), where: new Map(), titles: new Map(), missing: new Set(), views: new Map() });
    return states.get(db);
}

// What there is: circle -> its records, in the order they get their first places. A domain that cannot be read is left out, and its places are kept.
function wanted(db) {
    const want = new Map();
    const failed = new Set();
    const put = (area, rec) => { if (!want.has(area)) want.set(area, []); if (rec) want.get(area).push(rec); };
    const titles = new Map();
    const projects = db.prepare('SELECT slug, title FROM projects ORDER BY id').all();
    for (const p of projects) { put(`project:${p.slug}`); put('anon:projects', `projects:${p.slug}`); titles.set(`project:${p.slug}`, p.title); }
    for (const t of db.prepare("SELECT t.id, p.slug FROM agent_tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.status != 'cancelled' ORDER BY t.id").all()) {
        put(t.slug ? `project:${t.slug}` : 'domain:agent_tasks', `agent_tasks:${t.id}`);
        put('anon:agent_tasks', `agent_tasks:${t.id}`);
    }
    const lists = {
        ...graph.LISTERS,
        digests: (conn) => conn.prepare("SELECT kind || '/' || period AS id FROM digests ORDER BY period").all(),
    };
    for (const [domain, list] of Object.entries(lists)) {
        if (domain === 'projects' || domain === 'agent_tasks' || !domains.exists(domain)) continue;
        const area = `domain:${TOGETHER[domain] || domain}`;
        try {
            for (const id of list(db).map((r) => r.id).sort(byId)) put(area, `${domain}:${id}`);
            if (domain === 'wardrobe') for (const o of db.prepare('SELECT id FROM wardrobe_outfits ORDER BY id').all()) put(area, `outfit:${o.id}`);
        } catch (err) { failed.add(area); }
    }
    for (const area of failed) want.delete(area);
    return { want, failed, titles };
}

// The first free spot for a circle, from its seat or the middle outward. `tried`: for one refresh, how far projects of a size have looked already;
// what was taken then still is.
function spotFor(key, r, areas, tried) {
    const others = [];
    const kind = key.split(':')[0];
    const apart = (other) => { const k = other.split(':')[0]; return (k === 'anon' && kind === 'project') || (k === 'project' && kind === 'anon'); }; // never on one map
    for (const [k, a] of areas) if (k !== key && !apart(k)) others.push({ x: a.x, y: a.y, r: Math.max(a.r, SEATS[k] ? SEATS[k].max : 0) });
    for (const [k, s] of Object.entries(SEATS)) if (k !== key && !areas.has(k) && !apart(k)) others.push({ x: s.x, y: s.y, r: s.max });
    const from = SEATS[key] || MIDDLE;
    const first = kind === 'project' ? tried.get(r) || 0 : 0;
    let hit = null; // the circle that was in the way last is most likely in the way again
    const blocks = (o, x, y) => (o.x - x) ** 2 + (o.y - y) ** 2 < (o.r + r + GAP) ** 2;
    for (let i = first; ; i += 1) {
        const d = STEP * Math.sqrt(i);
        const x = round(from.x + d * Math.cos(i * GOLDEN) * 1.12);
        const y = round(from.y + d * Math.sin(i * GOLDEN));
        if (hit && blocks(hit, x, y)) continue;
        hit = others.find((o) => blocks(o, x, y));
        if (hit) continue;
        if (kind === 'project') tried.set(r, i);
        return { x, y };
    }
}

function areaFor(key, count, areas, tried) {
    const s = styleOf(key);
    const cap = Math.max(s.min || OTHER.min, Math.ceil(count * ROOM));
    const r = round(Math.min(s.max, s.sp * Math.sqrt(cap) + (key.startsWith('project:') ? RING : PAD)));
    return { ...spotFor(key, r, areas, tried), r, cap };
}

const lowest = (taken) => { let n = 0; while (taken.has(n)) n += 1; return n; };

// Compares what there is with what has a place, and writes the difference
function refresh(db, now) {
    const s = stateOf(db);
    const { want, failed, titles } = wanted(db);
    const areas = new Map(db.prepare('SELECT key, x, y, r, cap FROM live_map_areas').all().map(({ key, ...a }) => [key, a]));
    const slots = new Map([...areas.keys()].map((k) => [k, new Map()]));
    for (const r of db.prepare("SELECT area, key, slot FROM live_map_slots WHERE area NOT LIKE '%#ring%'").all()) if (slots.has(r.area)) slots.get(r.area).set(r.key, r.slot);
    const todo = [];
    const later = (sql, ...args) => todo.push([sql, args]);

    for (const key of [...areas.keys()]) {
        if (!key.startsWith('project:') || want.has(key)) continue;
        later('DELETE FROM live_map_areas WHERE key = ?', key);
        later('DELETE FROM live_map_slots WHERE area IN (?, ?, ?)', key, `${key}#ring`, `${key}#ring+`);
        areas.delete(key);
        slots.delete(key);
    }
    // Seats before projects, and big projects before small ones, so that those come in the middle
    const fresh = [...want.keys()].filter((k) => !areas.has(k)).map((key, i) => ({ key, i, n: want.get(key).length, project: key.startsWith('project:') }));
    const tried = new Map();
    for (const { key, n } of fresh.sort((a, b) => a.project - b.project || b.n - a.n || a.i - b.i)) {
        const a = areaFor(key, n, areas, tried);
        areas.set(key, a);
        slots.set(key, new Map());
        later('INSERT INTO live_map_areas (key, x, y, r, cap) VALUES (?, ?, ?, ?, ?)', key, a.x, a.y, a.r, a.cap);
    }
    for (const [key, a] of areas) {
        if (failed.has(key)) continue;
        const has = slots.get(key);
        const list = want.get(key) || [];
        const there = new Set(list);
        for (const rec of [...has.keys()]) if (!there.has(rec)) { has.delete(rec); later('DELETE FROM live_map_slots WHERE area = ? AND key = ?', key, rec); }
        const add = list.filter((rec) => !has.has(rec));
        if (!add.length) continue;
        const taken = new Set(has.values());
        const { cap } = a;
        for (const rec of add) {
            const slot = lowest(taken);
            taken.add(slot);
            has.set(rec, slot);
            while (slot >= a.cap) a.cap *= 2;
            later('INSERT INTO live_map_slots (area, key, slot) VALUES (?, ?, ?)', key, rec, slot);
        }
        if (a.cap !== cap) later('UPDATE live_map_areas SET cap = ? WHERE key = ?', a.cap, key);
    }
    if (todo.length) db.transaction(() => { for (const [sql, args] of todo) db.prepare(sql).run(...args); })();

    const renamed = titles.size !== s.titles.size || [...titles].some(([k, t]) => s.titles.get(k) !== t);
    if (todo.length || renamed || s.read === null) { s.version += 1; s.views.clear(); }
    s.where = new Map();
    for (const [area, has] of slots) for (const rec of has.keys()) s.where.set(area.startsWith('anon:') ? `anon ${rec}` : rec, area);
    Object.assign(s, { areas, slots, titles, read: now });
}

// Reads the records again when it is time, or when one of `recs` has no place and was not looked for before
function look(db, now, recs = []) {
    const s = stateOf(db);
    const lost = recs.filter((rec) => !s.where.has(rec) && !s.missing.has(rec));
    if (s.read === null || lost.length || now - s.read >= LOOK_MS || now < s.read) refresh(db, now);
    if (s.missing.size > MISSING_MAX) s.missing.clear();
    for (const rec of lost) if (!s.where.has(rec)) s.missing.add(rec);
    return s;
}

const inner = (key, a) => a.r - (key.startsWith('project:') ? RING : PAD);
function pointOf(key, a, slot) {
    const d = inner(key, a) * Math.sqrt((slot + 0.5) / a.cap);
    return [round(a.x + d * Math.cos(slot * GOLDEN)), round(a.y + d * Math.sin(slot * GOLDEN))];
}

// The domains a screen may see on the map. Notes are what somebody wrote, so they need `notes` as well as `titles`.
function sees(db, screen) {
    const { PERSONAL } = require('./liveFeed');
    return new Set(domains.names().filter((d) => domains.isEnabled(db, d) && (screen.personal || !PERSONAL.has(d)) && (d !== 'notes' || (screen.notes && screen.titles))));
}

// The whole map for this kind of screen. `body` is what GET /live/places sends; `index` (circle -> its number in areas) and `may` stay here.
function view(db, screen, now = Date.now(), recs = []) {
    const s = look(db, now, recs);
    const may = sees(db, screen);
    const kind = `${+screen.titles} ${[...may].join()}`;
    if (s.views.has(kind)) return s.views.get(kind);
    const areas = [];
    const dots = [];
    const at = new Map(); // where a dot lies -> its record; stays here
    const index = new Map();
    for (const [key, a] of [...s.areas].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
        const [type, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
        if (type === 'project' ? !(screen.titles && may.has('projects')) : (type === 'anon' || id === 'agent_tasks') && (type === 'anon') === screen.titles) continue;
        const shown = [...s.slots.get(key)].filter(([rec]) => may.has(domainOf(rec))).sort((x, y) => x[1] - y[1]);
        if (type !== 'project' && !shown.length) continue;
        const { size } = styleOf(key);
        for (const [rec, slot] of shown) { const p = pointOf(key, a, slot); dots.push(...p, size); at.set(p.join(), { rec, project: type === 'project' ? key : null }); }
        index.set(key, areas.length);
        const title = () => s.titles.get(key) || NAMES[key] || [id, ...Object.keys(TOGETHER).filter((d) => TOGETHER[d] === id)].filter((d) => may.has(d)).map((d, i) => (i ? domains.REGISTRY[d].title.toLowerCase() : domains.REGISTRY[d].title)).join(' and ');
        areas.push({ kind: type === 'project' ? 'project' : 'domain', name: screen.titles ? title().replace(/\s+/g, ' ').trim().slice(0, 60) : null, x: a.x, y: a.y, r: a.r });
    }
    const edge = (f, pick) => (areas.length ? round(pick(...areas.map(f))) : 0);
    const bounds = [edge((a) => a.x - a.r, Math.min), edge((a) => a.y - a.r, Math.min), edge((a) => a.x + a.r, Math.max), edge((a) => a.y + a.r, Math.max)];
    const map = { areas, dots, bounds };
    // Of what is sent and nothing else, so it changes with that only, and is the same after a restart
    const rev = crypto.createHash('sha256').update(JSON.stringify(map)).digest('hex').slice(0, 12);
    const out = { body: { rev, ...map }, index, may, at };
    s.views.set(kind, out);
    return out;
}

// The place of a record ("domain:id") on that map, or null
function placeOf(db, screen, map, rec) {
    const s = stateOf(db);
    const key = (!screen.titles && s.where.get(`anon ${rec}`)) || s.where.get(rec);
    if (!key || !map.index.has(key) || !map.may.has(domainOf(rec))) return null;
    const [x, y] = pointOf(key, s.areas.get(key), s.slots.get(key).get(rec));
    return { x, y, area: map.index.get(key) };
}
// The middle of a project's circle
function projectAt(db, map, slug) {
    const key = `project:${slug}`;
    return map.index.has(key) ? { x: stateOf(db).areas.get(key).x, y: stateOf(db).areas.get(key).y, area: map.index.get(key) } : null;
}

// Places on the rings for `items` ({ key, project, at }): key -> { x, y, area }. A screen with personal things has rings of its own, so a gap on another
// screen's ring says nothing about them. Only with titles.
function ringPlaces(db, screen, map, items, now = Date.now()) {
    const out = new Map();
    if (!screen.titles) return out;
    const todo = [];
    const rings = new Map();
    for (const it of items) if (map.index.has(`project:${it.project}`)) { if (!rings.has(it.project)) rings.set(it.project, []); rings.get(it.project).push(it); }
    for (const [slug, list] of rings) {
        const area = `project:${slug}`;
        const ring = `${area}#ring${screen.personal ? '+' : ''}`;
        const has = new Map(db.prepare('SELECT key, slot, used_at FROM live_map_slots WHERE area = ?').all(ring).map((r) => [r.key, { slot: r.slot, used: Date.parse(r.used_at) || 0 }]));
        const asked = new Set(list.map((it) => it.key));
        const a = stateOf(db).areas.get(area);
        for (const it of list) {
            const used = new Date(it.at).toISOString();
            let mine = has.get(it.key);
            if (mine) {
                if (it.at - mine.used > RING_WRITE_MS) { todo.push(['UPDATE live_map_slots SET used_at = ? WHERE area = ? AND key = ?', [used, ring, it.key]]); mine.used = it.at; }
            } else {
                let slot = lowest(new Set([...has.values()].map((h) => h.slot)));
                if (slot >= RING_SLOTS) {
                    const old = [...has].filter(([k, h]) => !asked.has(k) && now - h.used > RING_KEEP_MS).sort((x, y) => x[1].used - y[1].used || x[1].slot - y[1].slot)[0];
                    if (old) { slot = old[1].slot; has.delete(old[0]); todo.push(['DELETE FROM live_map_slots WHERE area = ? AND key = ?', [ring, old[0]]]); } else if (slot >= RING_MAX) continue;
                }
                mine = { slot, used: it.at };
                has.set(it.key, mine);
                todo.push(['INSERT INTO live_map_slots (area, key, slot, used_at) VALUES (?, ?, ?, ?)', [ring, it.key, slot, used]]);
            }
            const d = a.r - RING / 2;
            out.set(it.key, { x: round(a.x + d * Math.cos(mine.slot * GOLDEN)), y: round(a.y + d * Math.sin(mine.slot * GOLDEN)), area: map.index.get(area) });
        }
    }
    if (todo.length) db.transaction(() => { for (const [sql, args] of todo) db.prepare(sql).run(...args); })();
    return out;
}

// What the dot at x, y is, for a tap on it: only what lies on the map this screen has (`rev`). Null when there is none, { changed } when the map is
// another one by now. Without titles only the kind.
const TABLES = { lifelog: 'lifelog_episodes', wardrobe: 'wardrobe_items' }; // the others go by their domain
function dotAt(db, screen, { rev, x, y }, now = Date.now()) {
    const { NOUN } = require('./liveFeed');
    const map = view(db, screen, now);
    if (rev !== map.body.rev) return { changed: true };
    const hit = map.at.get([Number(x), Number(y)].join());
    if (!hit) return null;
    const [part, domain] = [hit.rec.slice(0, hit.rec.indexOf(':')), domainOf(hit.rec)];
    const id = hit.rec.slice(part.length + 1);
    const kind = part === 'outfit' ? 'outfit' : NOUN[domain] || 'record';
    if (!screen.titles) return { kind, name: null, state: null, project: null, changed_at: null };
    let row;
    if (part === 'outfit') row = db.prepare('SELECT name AS title, updated_at FROM wardrobe_outfits WHERE id = ?').get(id);
    else if (domain === 'digests') row = { title: id.replace('/', ' '), ...db.prepare("SELECT updated_at FROM digests WHERE kind || '/' || period = ? ORDER BY updated_at DESC").get(id) };
    else {
        const key = domain === 'projects' || domain === 'papers' ? 'slug' : 'id';
        const found = graph.LISTERS[domain](db).find((r) => String(r.id) === id);
        row = found && { title: found.title, state: domain === 'agent_tasks' || domain === 'papers' ? found.kind : null, ...db.prepare(`SELECT updated_at FROM ${TABLES[domain] || domain} WHERE ${key} = ?`).get(id) };
    }
    if (!row) return null; // gone since the map was read
    return { kind, name: String(row.title || '').replace(/\s+/g, ' ').trim().slice(0, 120) || null, state: row.state || null, project: (hit.project && stateOf(db).titles.get(hit.project)) || null, changed_at: Date.parse(row.updated_at) || null };
}

const version = (db) => stateOf(db).version;

module.exports = { sees, view, dotAt, placeOf, projectAt, ringPlaces, version, SEATS, GAP, RING_SLOTS, LOOK_MS };
