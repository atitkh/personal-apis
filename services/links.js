// Links between records of any two domains. A link is stored once (from -> to, with a short relation word and an
// optional note) and shown from both ends. Endpoints are { domain, id }; each domain has a describe() that says whether
// the record exists and gives a title (the same safe text search shows: no references, amounts or addresses).
// A caller only sees and makes links between domains it may read (`visible`; null = all).
const domains = require('./domains');
const { HubError } = require('./errors');

class LinkError extends HubError {}
const bad = (code, message, status = 400) => new LinkError(status, code, message);

const REL_RE = /^[a-z][a-z0-9_-]{0,29}$/;
const LIST_MAX = 100;
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// domain -> (db, id string) -> { title, date?, kind? } | null
const DESCRIBE = {
    digests(db, id) {
        const m = /^(daily|weekly)\/(\d{4}-\d{2}-\d{2}|\d{4}-W\d{2})$/.exec(id);
        if (!m) return null;
        const r = db.prepare('SELECT kind, period FROM digests WHERE kind = ? AND period = ?').get(m[1], m[2]);
        return r ? { title: `${r.kind === 'weekly' ? 'Weekly' : 'Daily'} digest ${r.period}`, date: r.kind === 'daily' ? r.period : undefined, kind: r.kind } : null;
    },
    deadlines: (db, id) => { const r = db.prepare('SELECT title, due_date, kind FROM deadlines WHERE id = ?').get(id); return r && { title: r.title, date: r.due_date, kind: r.kind }; },
    preferences: (db, id) => { const r = db.prepare('SELECT area, "key" AS k FROM preferences WHERE id = ? AND removed_at IS NULL').get(id); return r && { title: `${r.area}: ${r.k}`, kind: r.area }; },
    places: (db, id) => { const r = db.prepare('SELECT label, kind FROM places WHERE id = ?').get(id); return r && { title: r.label, kind: r.kind }; },
    flights: (db, id) => { const r = db.prepare('SELECT airline_iata, flight_number, origin_iata, dest_iata, dep_local_date FROM flights WHERE id = ?').get(id); return r && { title: `${r.airline_iata} ${r.flight_number} ${r.origin_iata} to ${r.dest_iata}`, date: r.dep_local_date }; },
    trips: (db, id) => { const r = db.prepare('SELECT title, start_date, kind FROM trips WHERE id = ?').get(id); return r && { title: r.title, date: r.start_date || undefined, kind: r.kind }; },
    lifelog: (db, id) => { const r = db.prepare('SELECT title, local_date, kind FROM lifelog_episodes WHERE id = ?').get(id); return r && { title: r.title, date: r.local_date, kind: r.kind }; },
    entities: (db, id) => { const r = db.prepare('SELECT name, kind FROM entities WHERE id = ?').get(id); return r && { title: r.name, kind: r.kind }; },
    // A project is linked by its slug, which never changes. Title and first category only.
    projects: (db, id) => { const r = db.prepare('SELECT slug, title, (SELECT value FROM json_each(categories) LIMIT 1) AS kind, date_sort FROM projects WHERE slug = ? COLLATE NOCASE').get(id); return r && { id: r.slug, title: r.title, kind: r.kind || undefined, date: r.date_sort || undefined }; },
    // A paper is linked by its slug, which never changes. Title and status only.
    papers: (db, id) => { const r = db.prepare('SELECT slug, title, status, deadline FROM papers WHERE slug = ? COLLATE NOCASE').get(id); return r && { id: r.slug, title: r.title, kind: r.status, date: r.deadline || undefined }; },
    // A machine is linked by its id (for a machine made before migration 040, the id of the entity it was). Name and kind only.
    machines: (db, id) => { const r = /^\d+$/.test(String(id)) && db.prepare(`SELECT m.id, m.name, m.kind FROM machines m WHERE m.id = ? AND m.kind IN ('device', 'network')`).get(Number(id)); return r && { id: String(r.id), title: r.name, kind: r.kind }; },
    // Title and status only, never the brief or the log.
    agent_tasks: (db, id) => { const r = /^\d+$/.test(String(id)) && db.prepare('SELECT title, status, updated_at FROM agent_tasks WHERE id = ?').get(Number(id)); return r && { title: r.title, kind: r.status, date: r.updated_at.slice(0, 10) }; },
    // Name, make and model only, never the plate or VIN.
    vehicles: (db, id) => { const r = /^\d+$/.test(String(id)) && db.prepare('SELECT name, make, model FROM vehicles WHERE id = ?').get(Number(id)); return r && { title: r.name, kind: [r.make, r.model].filter(Boolean).join(' ') || undefined }; },
    // An item is linked by its id. Name and category only, never the notes.
    wardrobe: (db, id) => { const r = /^\d+$/.test(String(id)) && db.prepare('SELECT name, category FROM wardrobe_items WHERE id = ?').get(Number(id)); return r && { title: r.name, kind: r.category }; },
    // Titles only, never the body. A note in the trash does not exist for links.
    notes: (db, id) => { const r = db.prepare('SELECT title, kind, updated_at FROM notes WHERE id = ? AND removed_at IS NULL').get(id); return r && { title: r.title, kind: r.kind, date: r.updated_at.slice(0, 10) }; },
    portfolio(db, id) {
        // The public projection: an unpublished project does not exist for portfolio links (hidden, like a deleted record).
        const e = require('./portfolioProjection').entries(db).find((x) => String(x.id) === id);
        return e ? { title: e.title || '', date: e.date ? String(e.date) : undefined } : null;
    },
};
// A domain added later can add itself here with register().
const register = (name, fn) => { DESCRIBE[name] = fn; };
const linkable = () => Object.keys(DESCRIBE).filter((n) => domains.exists(n));

function endpoint(db, ref, what) {
    if (!ref || typeof ref !== 'object') throw bad('bad_request', `${what} must be { domain, id }.`);
    let domain = String(ref.domain || '');
    if (!DESCRIBE[domain] || !domains.exists(domain)) throw bad('bad_domain', `${what}: domain must be one of ${linkable().join(', ')}.`);
    let id = String(ref.id == null ? '' : ref.id).trim();
    if (!id || id.length > 40) throw bad('bad_request', `${what}: give the record id.`);
    // An old paper or project mirror entity is its record now (migration 038).
    [domain, id] = require('./entityRedirects').canon(db, domain, id);
    let d = null;
    try { d = DESCRIBE[domain](db, id); } catch (e) { d = null; }
    if (!d) throw bad('not_found', `${what}: there is no ${domain} record ${id.slice(0, 40)}.`, 404);
    return { domain, id, ...d, title: clip(d.title, 140) };
}

// FIELD LINKS: what a record's own fields already say. They are read from the fields each time and never stored, so they cannot
// drift; they have no link id and carry `from_field`. `from` is the record that holds the field. A row is { a, b }: the two
// record ids as links use them (a project or paper by its slug).
// Left out on purpose: trip items, revisions and logs are not records of their own; an episode's place is a guess from its
// text and would bury the places; a project's entity is the same node, not a link.
const FIELD_LINKS = [
    { from: 'agent_tasks', field: 'project_id', to: 'projects', rel: 'part-of', a: 't.id', b: 'r.slug', sql: 'agent_tasks t JOIN projects r ON r.id = t.project_id' },
    // A task is done on or for a machine; it is not a part of it.
    { from: 'agent_tasks', field: 'machine_id', to: 'machines', rel: 'about', a: 't.id', b: 'r.id', sql: 'agent_tasks t JOIN machines r ON r.id = t.machine_id' },
    { from: 'flights', field: 'trip_id', to: 'trips', rel: 'part-of', a: 't.id', b: 'r.id', sql: 'flights t JOIN trips r ON r.id = t.trip_id' },
    { from: 'deadlines', field: 'trip_id', to: 'trips', rel: 'part-of', a: 't.id', b: 'r.id', sql: 'deadlines t JOIN trips r ON r.id = t.trip_id' },
    { from: 'papers', field: 'projects', to: 'projects', rel: 'part-of', a: 't.slug', b: 'r.slug', sql: 'paper_projects x JOIN papers t ON t.id = x.paper_id JOIN projects r ON r.id = x.project_id' },
];
const fieldRows = (db, f, where = '', args = []) => db.prepare(`SELECT ${f.a} AS a, ${f.b} AS b FROM ${f.sql} ${where} ORDER BY t.id DESC, r.id`).all(...args)
    .map((r) => ({ id: null, from_domain: f.from, from_id: String(r.a), to_domain: f.to, to_id: String(r.b), rel: f.rel, note: null, created_at: null, from_field: f.field }));
// Every field link, one query per field, shaped like rows of the links table.
const allFieldLinks = (db) => FIELD_LINKS.flatMap((f) => fieldRows(db, f));
// The field links of one record: first what its own fields say, then the records whose fields name it.
const fieldLinksOf = (db, domain, id) => [
    ...FIELD_LINKS.filter((f) => f.from === domain).flatMap((f) => fieldRows(db, f, `WHERE ${f.a} = ?`, [String(id)])),
    ...FIELD_LINKS.filter((f) => f.to === domain).flatMap((f) => fieldRows(db, f, `WHERE ${f.b} = ?`, [String(id)])),
];
// The field link between two records, in either direction, if there is one.
const fieldLinkBetween = (db, a, b) => fieldLinksOf(db, a.domain, a.id).find((r) => (r.from_domain === b.domain && r.from_id === b.id) || (r.to_domain === b.domain && r.to_id === b.id));
const useTheField = (r) => bad('from_field', `This link comes from the ${r.from_field} field of ${r.from_domain} ${r.from_id}. Change that field instead.`, 409);

const sees = (visible, domain) => !visible || visible.includes(domain);
// An endpoint the caller may read. Its domain is checked before the record is looked up, so a refusal does not say whether it exists.
// An old entity that is a paper or project now is "not there" for a caller who may not read those: the answer must not say what it became.
function readable(db, ref, what, visible) {
    const domain = String((ref && ref.domain) || '');
    if (DESCRIBE[domain] && !sees(visible, domain)) throw bad('not_allowed', `This key cannot read ${domain}.`, 403);
    const e = endpoint(db, ref, what);
    if (!sees(visible, e.domain)) throw bad('not_found', `${what}: there is no ${domain} record ${String(ref.id).slice(0, 40)}.`, 404);
    return e;
}

// A link from a to b (both must be readable by the caller). Same pair and relation, in either direction, is a duplicate.
function add(db, input, actor, { visible = null } = {}) {
    const given = input || {};
    const a = readable(db, given.from, 'from', visible);
    const b = readable(db, given.to, 'to', visible);
    if (a.domain === b.domain && a.id === b.id) throw bad('bad_request', 'A record cannot be linked to itself.');
    const rel = given.rel == null || given.rel === '' ? 'related' : String(given.rel).trim().toLowerCase();
    if (!REL_RE.test(rel)) throw bad('bad_rel', 'rel is a short lowercase word such as for, about, during or related.');
    const note = given.note == null || given.note === '' ? null : clip(given.note, 200);
    return db.transaction(() => {
        const dup = db.prepare(`SELECT id FROM links WHERE rel = ? AND ((from_domain = ? AND from_id = ? AND to_domain = ? AND to_id = ?)
            OR (from_domain = ? AND from_id = ? AND to_domain = ? AND to_id = ?))`).get(rel, a.domain, a.id, b.domain, b.id, b.domain, b.id, a.domain, a.id);
        if (dup) return { status: 'exists', id: dup.id };
        const said = fieldLinkBetween(db, a, b);
        if (said) throw useTheField(said);
        const id = Number(db.prepare('INSERT INTO links (from_domain, from_id, to_domain, to_id, rel, note, created_at, actor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(a.domain, a.id, b.domain, b.id, rel, note, new Date().toISOString(), String(actor || 'unknown')).lastInsertRowid);
        return { status: 'created', id, from: `${a.domain}:${a.id}`, to: `${b.domain}:${b.id}`, rel };
    })();
}

// Removes one link; `visible` limits it to links whose two ends the caller can read. A field link has no id: given its two
// `ends` ({ from, to }) instead, the answer names the field to change.
function remove(db, linkId, { visible = null, ends = null } = {}) {
    if (ends && ends.from && ends.to && !/^\d+$/.test(String(linkId))) {
        const said = fieldLinkBetween(db, readable(db, ends.from, 'from', visible), readable(db, ends.to, 'to', visible));
        if (said) throw useTheField(said);
        throw bad('bad_request', 'Give the link id to remove a saved link.');
    }
    const id = Number(linkId);
    const row = Number.isInteger(id) && id > 0 ? db.prepare('SELECT * FROM links WHERE id = ?').get(id) : null;
    if (!row) throw bad('not_found', `There is no link ${String(linkId).slice(0, 20)}.`, 404);
    if (!sees(visible, row.from_domain) || !sees(visible, row.to_domain)) throw bad('not_allowed', 'This key cannot read both ends of that link.', 403);
    db.prepare('DELETE FROM links WHERE id = ?').run(id);
    return { status: 'removed', id, from: `${row.from_domain}:${row.from_id}`, to: `${row.to_domain}:${row.to_id}`, rel: row.rel };
}

// The links of one record, each with the other end described: what its own fields say, then the saved links newest first, then
// the records whose fields name it (`more` says how many of those did not fit). A pair that is also saved shows as the saved
// link only. Links to domains the caller cannot read are counted in `hidden`, not shown.
function listFor(db, domain, id, { visible = null, limit = LIST_MAX } = {}) {
    // The answer gives the record's title, so it must be readable too.
    const self = readable(db, { domain, id }, 'record', visible);
    const rows = db.prepare(`SELECT * FROM links WHERE (from_domain = ? AND from_id = ?) OR (to_domain = ? AND to_id = ?) ORDER BY id DESC LIMIT ?`)
        .all(self.domain, self.id, self.domain, self.id, Math.min(Math.max(Number(limit) || LIST_MAX, 1), LIST_MAX));
    const isSaved = db.prepare('SELECT 1 FROM links WHERE (from_domain = ? AND from_id = ? AND to_domain = ? AND to_id = ?) OR (to_domain = ? AND to_id = ? AND from_domain = ? AND from_id = ?)');
    const said = fieldLinksOf(db, self.domain, self.id).filter((r) => {
        const pair = [r.from_domain, r.from_id, r.to_domain, r.to_id];
        return !isSaved.get(...pair, ...pair);
    });
    const own = said.filter((r) => r.from_domain === self.domain && r.from_id === self.id);
    const naming = said.filter((r) => !own.includes(r));
    // A field link needs both ends readable, this record's too.
    const selfOk = sees(visible, self.domain) && domains.isEnabled(db, self.domain);
    const out = [];
    let hidden = 0;
    let more = 0;
    let named = 0;
    for (const r of [...own, ...rows, ...naming]) {
        const mine = r.from_domain === self.domain && r.from_id === self.id;
        const od = mine ? r.to_domain : r.from_domain;
        const oi = mine ? r.to_id : r.from_id;
        if (!sees(visible, od) || !domains.isEnabled(db, od) || (r.from_field && !selfOk)) { hidden += 1; continue; }
        if (r.from_field && !mine && (named += 1) > LIST_MAX) { more += 1; continue; }
        let d = null;
        try { d = DESCRIBE[od] ? DESCRIBE[od](db, oi) : null; } catch (e) { d = null; }
        if (!d) { hidden += 1; continue; }
        out.push({ link_id: r.id, rel: r.rel, note: r.note, direction: mine ? 'out' : 'in', created_at: r.created_at, ...(r.from_field ? { from_field: r.from_field } : {}), other: { domain: od, id: oi, title: clip(d.title, 140), ...(d.date ? { date: d.date } : {}), ...(d.kind ? { kind: d.kind } : {}) } });
    }
    return { record: { domain: self.domain, id: self.id, title: self.title }, links: out, hidden, ...(more ? { more } : {}) };
}

const stats = (db) => {
    const n = db.prepare('SELECT COUNT(*) AS n FROM links').get().n;
    const last = db.prepare('SELECT MAX(created_at) AS at FROM links').get().at;
    return { records: n, label: n === 1 ? 'link' : 'links', lastChange: last };
};

const auditDetail = (r) => ({ id: r.id, from: r.from, to: r.to, rel: r.rel });

module.exports = { add, remove, listFor, allFieldLinks, fieldLinksOf, stats, auditDetail, register, linkable, LinkError, DESCRIBE, REL_RE, LIST_MAX };
