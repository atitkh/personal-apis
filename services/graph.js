// A read-only view of the links (saved ones, and those a record's own fields say) as a graph, for the dashboard: the neighbourhood of one record out to 1 or 2 hops, the
// most connected records, and the records that have no link yet. Nothing here writes. Node titles are the same safe text that
// links and search show (links.DESCRIBE): never references, amounts or addresses.
const links = require('./links');
const domains = require('./domains');
const { HubError } = require('./errors');

const NODE_CAP = 80;      // the focused view stops growing at this many nodes
const PER_NODE_CAP = 25;  // one record contributes at most this many neighbours per hop (busy ones are summarised)
const UNLINKED_MAX = 100;
const OVERVIEW_CAP = 400; // the whole-graph overview keeps the most connected records up to this many

const bad = (code, message, status = 400) => new HubError(status, code, message);
const key = (d, i) => `${d}:${i}`;
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function describe(db, domain, id) {
    if (!links.DESCRIBE[domain] || !domains.exists(domain) || !domains.isEnabled(db, domain)) return null;
    try { return links.DESCRIBE[domain](db, String(id)); } catch (e) { return null; }
}

// ONE NODE PER PROJECT (migration 030): a project record and the project entity it stands for are the same thing. An end that
// is an entity with a record is drawn as the record; a record's own links and its entity's links are read together.
function canon(db, domain, id) {
    // A removed paper or project mirror entity is its record (migration 038, scripts/name-index-apply.js).
    [domain, id] = require('./entityRedirects').canon(db, domain, id);
    if (domain === 'entities' && /^\d+$/.test(String(id)) && domains.exists('projects') && domains.isEnabled(db, 'projects')) {
        const r = db.prepare('SELECT slug FROM projects WHERE entity_id = ?').get(Number(id));
        if (r) return ['projects', r.slug];
    }
    // And a paper entity and its paper record (migration 035): the node is the record, id = the slug.
    if (domain === 'entities' && /^\d+$/.test(String(id)) && domains.exists('papers') && domains.isEnabled(db, 'papers')) {
        const r = db.prepare('SELECT slug FROM papers WHERE entity_id = ?').get(Number(id));
        if (r) return ['papers', r.slug];
    }
    return [domain, String(id)];
}
// Every (domain, id) a node's links may be stored under.
function identities(db, domain, id) {
    const out = [[domain, String(id)]];
    if (domain === 'projects') {
        const r = db.prepare('SELECT entity_id FROM projects WHERE slug = ? COLLATE NOCASE').get(String(id));
        if (r && r.entity_id != null) out.push(['entities', String(r.entity_id)]);
    }
    if (domain === 'machines') {
        // a device/network entity not yet moved by scripts/machines-apply.js (same number as the machine)
        const r = /^\d+$/.test(String(id)) && db.prepare('SELECT entity_id FROM machines WHERE id = ?').get(Number(id));
        if (r && r.entity_id != null) out.push(['entities', String(r.entity_id)]);
    }
    if (domain === 'papers') {
        const r = db.prepare('SELECT entity_id FROM papers WHERE slug = ? COLLATE NOCASE').get(String(id));
        if (r && r.entity_id != null) out.push(['entities', String(r.entity_id)]);
    }
    return out;
}
const idClause = (ids) => ids.map(() => '(from_domain = ? AND from_id = ?) OR (to_domain = ? AND to_id = ?)').join(' OR ');
const idArgs = (ids) => ids.flatMap(([d, i]) => [d, i, d, i]);
// The two ends of a link row as nodes (canonical), or null when they collapse to one node.
function ends(db, r) {
    const a = canon(db, r.from_domain, r.from_id);
    const b = canon(db, r.to_domain, r.to_id);
    return a[0] === b[0] && a[1] === b[1] ? null : { a, b };
}

// Two nodes, whichever way round.
const pairOf = (e) => [key(...e.a), key(...e.b)].sort().join('|');
const fieldEnds = (r) => ({ a: [r.from_domain, r.from_id], b: [r.to_domain, r.to_id] });
// Every field link whose two domains are on and whose pair has no saved link (`saved`: a set of pairOf). Its ends are records
// already, so nothing is looked up per link.
function openFieldLinks(db, saved) {
    const on = new Map();
    const enabled = (d) => { if (!on.has(d)) on.set(d, domains.exists(d) && domains.isEnabled(db, d)); return on.get(d); };
    return links.allFieldLinks(db).map((r) => ({ ...r, e: fieldEnds(r) }))
        .filter((r) => enabled(r.from_domain) && enabled(r.to_domain) && !saved.has(pairOf(r.e)));
}

// A link as the picture needs it: its row id (to remove it), the two ends, the relation word and the short note, if any.
// A link that comes from a field has no row id and names the field in `from_field`.
const edge = (r, e) => ({ id: r.id, ...(r.from_field ? { from_field: r.from_field } : {}), from: key(e.a[0], e.a[1]), to: key(e.b[0], e.b[1]), rel: r.rel, ...(r.note ? { note: clip(r.note, 200) } : {}), created_at: r.created_at || null });

// One sortable day for the timeline: 'YYYY-MM-DD', or null when the record has no usable date. Accepts a day, a month or a year,
// an ISO time (its UTC day) and an ISO week period such as 2026-W45 (the week's last day, when a weekly digest is complete).
function normTime(value) {
    const s = String(value == null ? '' : value).trim();
    const valid = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
    const day = (y, m, d) => (y >= 1000 && valid(y, m, d) ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);
    let m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(s);
    if (m) return day(+m[1], +m[2], +m[3]);
    m = /^(\d{4})-W(\d{2})$/.exec(s);
    if (m) {
        const y = +m[1];
        const w = +m[2];
        if (w < 1 || w > 53) return null;
        const jan4 = Date.UTC(y, 0, 4);
        const monday1 = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 86400000;
        const sunday = new Date(monday1 + ((w - 1) * 7 + 6) * 86400000);
        return day(sunday.getUTCFullYear(), sunday.getUTCMonth() + 1, sunday.getUTCDate());
    }
    m = /^(\d{4})-(\d{2})$/.exec(s);
    if (m) return day(+m[1], +m[2], 1);
    m = /^(\d{4})$/.exec(s);
    return m ? day(+m[1], 1, 1) : null;
}
// Weekly digests have no date of their own; their id carries the period.
const timeOf = (domain, id, d) => normTime(d.date) || (domain === 'digests' ? normTime(String(id).split('/')[1]) : null);
const node = (domain, id, d) => ({ key: key(domain, id), domain, id: String(id), title: clip(d.title, 80), kind: d.kind || null, date: d.date || null, t: timeOf(domain, id, d) });

// The records within `depth` hops of one record. Busy records show PER_NODE_CAP neighbours and say how many they hid.
// LOG EPISODES are hidden by default: a day makes several and they would bury the records they belong to. `episodes` (true,
// '1', 'true') shows them; hidden ones are not nodes, their links are not edges and do not count in any degree, and the
// result says how many were left out (`hiddenEpisodes`). A focused lifelog record always shows its own links.
const wants = (v) => v === true || v === 1 || v === '1' || v === 'true';

function neighborhood(db, { domain, id, depth = 1, episodes = false } = {}) {
    const hops = Math.min(Math.max(Number(depth) || 1, 1), 2);
    [domain, id] = canon(db, domain, id);
    const d0 = describe(db, domain, id);
    if (!d0) throw bad('not_found', `There is no ${String(domain).slice(0, 20)} record ${String(id).slice(0, 40)}.`, 404);
    const nodes = new Map([[key(domain, id), { ...node(domain, id, d0), depth: 0, hidden: 0 }]]);
    const edges = new Map();
    let frontier = [key(domain, id)];
    let truncated = false;
    const showEp = wants(episodes) || domain === 'lifelog';
    const hiddenEp = new Set();
    const savedOf = (n) => {
        const ids = identities(db, n.domain, n.id);
        const rows = db.prepare(`SELECT * FROM links WHERE ${idClause(ids)} ORDER BY id DESC`).all(...idArgs(ids));
        if (showEp) return rows;
        return rows.filter((r) => {
            const side = r.from_domain === 'lifelog' ? r.from_id : r.to_domain === 'lifelog' ? r.to_id : null;
            if (side == null) return true;
            hiddenEp.add(String(side));
            return false;
        });
    };
    // A record's saved links and field links, each once, with their two ends as nodes.
    const cache = new Map();
    const rowsOf = (n) => {
        if (cache.has(n.key)) return cache.get(n.key);
        const saved = savedOf(n).map((r) => ({ r, e: ends(db, r) })).filter((x) => x.e);
        const pairs = new Set(saved.map((x) => pairOf(x.e)));
        const said = links.fieldLinksOf(db, n.domain, n.id).map((r) => ({ r, e: fieldEnds(r) })).filter((x) => !pairs.has(pairOf(x.e)));
        cache.set(n.key, { saved, said });
        return cache.get(n.key);
    };
    // Neighbours a record could not show; one that a later pass or another record brings in is not counted.
    // `cut`: there was no room. A record that is gone or switched off is only hidden, the picture is not cut short by it.
    const missed = new Map();
    const left = (from, to, cut) => missed.set(from, (missed.get(from) || new Map()).set(to, cut));
    const edgeKey = (r, e) => (r.id == null ? `${pairOf(e)}|${r.from_field}` : r.id);
    const FIELD_PLACES = 8;
    for (let level = 1; level <= hops; level += 1) {
        const next = [];
        const shownBy = new Map();
        // Saved links of the whole level first, but they leave a few places for field links, so a busy project still shows
        // some of its tasks. The last pass hands the places the field links did not use back to the saved ones.
        const passes = [['saved', true], ['said', false], ['saved', false]];
        for (const [k, part, reserve] of passes.flatMap(([p, r]) => frontier.map((f) => [f, p, r]))) {
            const n = nodes.get(k);
            const other = (e) => (key(e.a[0], e.a[1]) === k ? key(e.b[0], e.b[1]) : key(e.a[0], e.a[1]));
            const kept = reserve ? Math.min(FIELD_PLACES, new Set(rowsOf(n).said.map((x) => other(x.e)).filter((o) => !nodes.has(o))).size) : 0;
            let shown = shownBy.get(k) || 0;
            for (const { r, e } of rowsOf(n)[part]) {
                const mine = key(e.a[0], e.a[1]) === k;
                const [od, oi] = mine ? e.b : e.a;
                const ok = key(od, oi);
                const seen = nodes.has(ok);
                if (!seen) {
                    if (shown >= PER_NODE_CAP - kept || nodes.size >= NODE_CAP) { left(k, ok, true); continue; }
                    const d = describe(db, od, oi);
                    if (!d) { left(k, ok, false); continue; }
                    nodes.set(ok, { ...node(od, oi, d), depth: level, hidden: 0 });
                    next.push(ok);
                    shown += 1;
                }
                edges.set(edgeKey(r, e), edge(r, e));
            }
            shownBy.set(k, shown);
        }
        frontier = next;
    }
    // Edges between two shown nodes are all kept (a record linked to two neighbours shows a triangle), so add the ones not
    // reached through the walk.
    for (const n of [...nodes.values()]) {
        const { saved, said } = rowsOf(n);
        for (const { r, e } of [...saved, ...said]) {
            if (nodes.has(key(...e.a)) && nodes.has(key(...e.b))) edges.set(edgeKey(r, e), edge(r, e));
        }
    }
    for (const [k, others] of missed) {
        const gone = [...others].filter(([o]) => !nodes.has(o));
        nodes.get(k).hidden += gone.length;
        if (gone.some(([, cut]) => cut)) truncated = true;
    }
    const deg = new Map();
    for (const e of edges.values()) { deg.set(e.from, (deg.get(e.from) || 0) + 1); deg.set(e.to, (deg.get(e.to) || 0) + 1); }
    for (const [k, n] of nodes) n.degree = deg.get(k) || 0;
    return { center: key(domain, id), depth: hops, nodes: [...nodes.values()], edges: [...edges.values()], truncated, episodes: showEp, hiddenEpisodes: hiddenEp.size };
}

// Every record that has at least one link, in the enabled domains, with the links between them. At most `cap` records: the
// most connected ones are kept and `leftOut` says how many more there are (never silently dropped). `domains` counts what is
// shown and what exists per domain, for the legend. Records that no longer exist are skipped.
function overview(db, { cap = OVERVIEW_CAP, episodes = false } = {}) {
    const limit = Math.min(Math.max(Math.floor(Number(cap)) || OVERVIEW_CAP, 1), OVERVIEW_CAP);
    const on = new Map();
    const enabled = (d) => { if (!on.has(d)) on.set(d, Boolean(links.DESCRIBE[d]) && domains.exists(d) && domains.isEnabled(db, d)); return on.get(d); };
    const showEp = wants(episodes);
    const hiddenEp = new Set();
    const deg = new Map();
    const rows = [];
    for (const r of db.prepare('SELECT id, from_domain, from_id, to_domain, to_id, rel, note, created_at FROM links').all()) {
        const e = ends(db, r);
        if (!e || !enabled(e.a[0]) || !enabled(e.b[0])) continue;
        if (!showEp && (e.a[0] === 'lifelog' || e.b[0] === 'lifelog')) { hiddenEp.add(e.a[0] === 'lifelog' ? key(...e.a) : key(...e.b)); continue; }
        rows.push({ ...r, e });
    }
    const count = (list) => { for (const r of list) for (const k of [key(...r.e.a), key(...r.e.b)]) deg.set(k, (deg.get(k) || 0) + 1); };
    count(rows);
    const savedDeg = new Map(deg);
    const said = openFieldLinks(db, new Set(rows.map((r) => pairOf(r.e))));
    count(said);
    rows.push(...said);
    // Equally connected: a record someone linked by hand stays before one that only has its field.
    const order = [...deg.entries()].sort((a, b) => b[1] - a[1] || (savedDeg.get(b[0]) || 0) - (savedDeg.get(a[0]) || 0) || (a[0] < b[0] ? -1 : 1));
    const nodes = new Map();
    const total = {};
    let leftOut = 0;
    for (const [k, n] of order) {
        const at = k.indexOf(':');
        const domain = k.slice(0, at);
        const id = k.slice(at + 1);
        if (nodes.size >= limit) { leftOut += 1; total[domain] = (total[domain] || 0) + 1; continue; }
        const d = describe(db, domain, id);
        if (!d) continue;
        nodes.set(k, { ...node(domain, id, d), degree: n });
        total[domain] = (total[domain] || 0) + 1;
    }
    const counts = {};
    for (const n of nodes.values()) (counts[n.domain] || (counts[n.domain] = { shown: 0, total: 0 })).shown += 1;
    for (const [d, t] of Object.entries(total)) (counts[d] || (counts[d] = { shown: 0, total: 0 })).total = t;
    const edges = rows.filter((r) => nodes.has(key(r.e.a[0], r.e.a[1])) && nodes.has(key(r.e.b[0], r.e.b[1])))
        .map((r) => edge(r, r.e));
    return { nodes: [...nodes.values()], edges, shown: nodes.size, leftOut, cap: limit, domains: counts, episodes: showEp, hiddenEpisodes: hiddenEp.size };
}

// The records with the most links: good places to start looking from (digests and episodes are many and thinly linked, so left out).
function hubs(db, { limit = 12 } = {}) {
    const rows = db.prepare(`SELECT d, i, COUNT(*) AS n FROM (
            SELECT from_domain AS d, from_id AS i FROM links UNION ALL SELECT to_domain AS d, to_id AS i FROM links)
        WHERE d NOT IN ('digests', 'lifelog') GROUP BY d, i`).all();
    const merged = new Map();
    for (const r of rows) {
        const [d, i] = canon(db, r.d, r.i);
        const k = key(d, i);
        merged.set(k, { d, i, n: ((merged.get(k) || {}).n || 0) + r.n });
    }
    // Only pairs a field could name need comparing: records of those domains, or an entity that stands for one.
    const could = "('agent_tasks', 'machines', 'flights', 'deadlines', 'trips', 'papers', 'projects', 'entities')";
    const saved = db.prepare(`SELECT from_domain, from_id, to_domain, to_id FROM links WHERE from_domain IN ${could} AND to_domain IN ${could}`).all()
        .map((r) => ends(db, r)).filter(Boolean).map(pairOf);
    for (const r of openFieldLinks(db, new Set(saved))) {
        for (const [d, i] of [r.e.a, r.e.b]) merged.set(key(d, i), { d, i, n: ((merged.get(key(d, i)) || {}).n || 0) + 1 });
    }
    const top = [...merged.values()].sort((a, b) => b.n - a.n || (a.d < b.d ? -1 : a.d > b.d ? 1 : a.i < b.i ? -1 : 1));
    const out = [];
    for (const r of top) {
        const d = describe(db, r.d, r.i);
        if (d) out.push({ ...node(r.d, r.i, d), degree: r.n });
        if (out.length >= Math.min(Math.max(Number(limit) || 12, 1), 50)) break;
    }
    return out;
}

// Listers for the domains that live in the database (portfolio is a file, digests are linked by the nightly job).
const LISTERS = {
    entities: (db) => db.prepare(`SELECT id, name AS title, kind FROM entities WHERE id NOT IN (SELECT entity_id FROM projects WHERE entity_id IS NOT NULL) AND id NOT IN (SELECT entity_id FROM papers WHERE entity_id IS NOT NULL)
        AND kind NOT IN ('device', 'network') ORDER BY kind, name`).all(),
    machines: (db) => db.prepare(`SELECT m.id, m.name AS title, m.kind FROM machines m WHERE m.kind IN ('device', 'network') ORDER BY m.kind, m.name`).all(),
    projects: (db) => db.prepare('SELECT slug AS id, title, (SELECT value FROM json_each(categories) LIMIT 1) AS kind, date_sort AS date FROM projects ORDER BY title COLLATE NOCASE').all(),
    papers: (db) => db.prepare('SELECT slug AS id, title, status AS kind, deadline AS date FROM papers ORDER BY title COLLATE NOCASE').all(),
    notes: (db) => db.prepare('SELECT id, title, kind, substr(updated_at, 1, 10) AS date FROM notes WHERE removed_at IS NULL ORDER BY updated_at DESC').all(),
    trips: (db) => db.prepare('SELECT id, title, kind, start_date AS date FROM trips ORDER BY start_date DESC').all(),
    places: (db) => db.prepare('SELECT id, label AS title, kind FROM places ORDER BY label').all(),
    deadlines: (db) => db.prepare('SELECT id, title, kind, due_date AS date FROM deadlines ORDER BY due_date').all(),
    preferences: (db) => db.prepare('SELECT id, area || \' / \' || "key" AS title, area AS kind FROM preferences WHERE removed_at IS NULL ORDER BY area, "key"').all(),
    lifelog: (db) => db.prepare("SELECT id, title, kind, local_date AS date FROM lifelog_episodes WHERE status = 'active' ORDER BY start_at DESC").all(),
    vehicles: (db) => db.prepare("SELECT id, name AS title, 'vehicle' AS kind FROM vehicles WHERE status = 'active' ORDER BY name COLLATE NOCASE").all(),
    wardrobe: (db) => db.prepare("SELECT id, name AS title, category AS kind FROM wardrobe_items WHERE status = 'active' ORDER BY name COLLATE NOCASE").all(),
    agent_tasks: (db) => db.prepare("SELECT id, title, status AS kind, substr(updated_at, 1, 10) AS date FROM agent_tasks WHERE status != 'cancelled' ORDER BY id DESC").all(),
    flights: (db) => db.prepare('SELECT id, airline_iata || flight_number || \' \' || origin_iata || \'-\' || dest_iata AS title, \'flight\' AS kind, dep_local_date AS date FROM flights ORDER BY dep_local_date DESC').all(),
};

// Records with no link, per domain (counts), and the list for one domain.
function unlinked(db, { domain, limit = 50 } = {}) {
    const linked = {};
    for (const r of db.prepare('SELECT d, i FROM (SELECT from_domain AS d, from_id AS i FROM links UNION SELECT to_domain AS d, to_id AS i FROM links)').all()) {
        (linked[r.d] || (linked[r.d] = new Set())).add(String(r.i));
    }
    for (const r of links.allFieldLinks(db)) {
        for (const [d, i] of [[r.from_domain, r.from_id], [r.to_domain, r.to_id]]) (linked[d] || (linked[d] = new Set())).add(i);
    }
    // a record and its entity are one node: linked at either end counts as linked
    for (const p of db.prepare('SELECT slug, entity_id FROM projects WHERE entity_id IS NOT NULL').all()) {
        if (linked.entities && linked.entities.has(String(p.entity_id))) (linked.projects || (linked.projects = new Set())).add(p.slug);
    }
    for (const p of db.prepare('SELECT slug, entity_id FROM papers WHERE entity_id IS NOT NULL').all()) {
        if (linked.entities && linked.entities.has(String(p.entity_id))) (linked.papers || (linked.papers = new Set())).add(p.slug);
    }
    for (const m of db.prepare(`SELECT m.id, m.entity_id FROM machines m WHERE m.kind IN ('device', 'network') AND m.entity_id IS NOT NULL`).all()) {
        if (linked.entities && linked.entities.has(String(m.entity_id))) (linked.machines || (linked.machines = new Set())).add(String(m.id));
    }
    const counts = {};
    let list = [];
    for (const name of Object.keys(LISTERS)) {
        if (!domains.exists(name) || !domains.isEnabled(db, name)) continue;
        let rows = [];
        try { rows = LISTERS[name](db); } catch (e) { rows = []; }
        const free = rows.filter((r) => !(linked[name] && linked[name].has(String(r.id))));
        counts[name] = { total: rows.length, unlinked: free.length };
        if (name === domain) {
            list = free.slice(0, Math.min(Math.max(Number(limit) || 50, 1), UNLINKED_MAX)).map((r) => ({
                domain: name, id: String(r.id), title: clip(r.title, 100), kind: r.kind || null, date: r.date || null }));
        }
    }
    if (domain && !counts[domain]) throw bad('bad_domain', 'domain must be one of ' + Object.keys(counts).join(', ') + '.');
    return { counts, domain: domain || null, records: list };
}

// What is this part of? The records above it, nearest first (`steps` away), from its fields and from saved part-of links. A saved
// link reads "from is part-of to", so only links that start at the record lead up. Each record is given once, which also ends a
// loop. A parent the caller cannot read (`visible`; null = all) or that is switched off is counted in `hidden`, and nothing is
// reached through it. Read only.
const PARENT_DEPTH = 5;
function partOf(db, { domain, id, depth = PARENT_DEPTH } = {}, { visible = null } = {}) {
    const sees = (d) => !visible || visible.includes(d);
    if (!sees(domain)) throw bad('not_allowed', `This key cannot read ${String(domain).slice(0, 20)}.`, 403);
    const asked = `There is no ${String(domain).slice(0, 20)} record ${String(id).slice(0, 40)}.`;
    [domain, id] = canon(db, domain, id);
    // An entity that stands for a project the caller may not read: the answer does not say so
    const d0 = sees(domain) ? describe(db, domain, id) : null;
    if (!d0) throw bad('not_found', asked, 404);
    const met = new Set([key(domain, id)]);
    const parents = [];
    let hidden = 0;
    let level = [[domain, id]];
    const last = Math.min(Math.max(Math.floor(Number(depth)) || PARENT_DEPTH, 1), PARENT_DEPTH);
    for (let steps = 1; steps <= last && level.length; steps += 1) {
        const next = [];
        for (const [cd, ci] of level) {
            const ids = identities(db, cd, ci);
            const up = [
                ...links.fieldLinksOf(db, cd, ci).filter((r) => r.rel === 'part-of' && r.from_domain === cd && r.from_id === ci),
                ...db.prepare(`SELECT * FROM links WHERE rel = 'part-of' AND (${ids.map(() => '(from_domain = ? AND from_id = ?)').join(' OR ')}) ORDER BY id DESC`).all(...ids.flat()),
            ];
            for (const r of up) {
                const [pd, pi] = canon(db, r.to_domain, r.to_id);
                if (met.has(key(pd, pi))) continue;
                met.add(key(pd, pi));
                const d = sees(pd) ? describe(db, pd, pi) : null;
                if (!d) { hidden += 1; continue; }
                parents.push({ ...node(pd, pi, d), steps });
                next.push([pd, pi]);
            }
        }
        level = next;
    }
    return { record: node(domain, id, d0), parents, hidden };
}

module.exports = { LISTERS, canon, neighborhood, overview, hubs, unlinked, partOf, normTime, NODE_CAP, PER_NODE_CAP, OVERVIEW_CAP };
