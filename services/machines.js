// Machines: the specs and the role of every device and network in the registry (services/entities.js kinds `device` and `network`),
// as fields instead of free text in the entity's notes.
//
// MODEL (migration 034)
//   (migration 039)   the record also holds its own name, aliases, kind, slug and description, kept in step with the entity.
//   machines          one row per device or network entity (entity_id UNIQUE, deleted with the entity). Fields, all optional:
//                     role, os, cpu, ram, gpu, storage, site (home | lab | cloud | portable), owner, access_notes, vault_ref.
//                     A field may simply stay empty: not every machine has a GPU or an owner, and nothing is marked missing.
//   machine_revisions every change stores the fields as a new revision (rev 1 = the empty record as created, never rewritten);
//                     restore puts the fields back to an earlier revision as a new revision.
//   Records are made by triggers when an entity of kind device or network appears (a new entity, a Tailscale accept, a kind change),
//   so nothing here has to create one. A kind change away from device/network keeps the row, hidden from every read here.
//
// COMPUTED, NEVER STORED: `hosts` (which projects have a location or a deployment on the machine, read from projects.locations and
// projects.deployments by host_id, with the deployments' url, port and container) and the Tailscale state (online, last_seen, from
// machine_status; services/tailscaleSync.js). The tailnet IPs, hostnames and node ids never leave the admin dashboard.
//
// ADDRESSING: a machine is read by its id, its entity id, its name, an alias or the slug of its name (any case). A name that two
// machines share (a device and a network) is refused with 409 and the ids.
//
// WHO MAY WRITE WHAT: agents write fields only; the dashboard also name and aliases. kind and notes belong to the entity (Entities page). There is no
// delete: a machine goes with its entity. access_notes and vault_ref are plain text and refuse anything that looks like a password,
// a key or a number (vault_ref is the NAME of the vault item).
// PRIVACY: names, specs and notes are content. Audit rows carry id, entity id, rev and field NAMES only.
const { HubError } = require('./errors');
const names = require('./names');
const validate = require('./lib/validate');
const { commitRevision, findRevision } = require('./lib/revisions');
const { limitOrDefault, clampOffset } = require('./lib/listing');
const { toId } = validate;

const SITES = ['home', 'lab', 'cloud', 'portable'];
const SPEC_FIELDS = ['role', 'os', 'cpu', 'ram', 'gpu', 'storage'];
const FIELDS = [...SPEC_FIELDS, 'site', 'owner', 'access_notes', 'vault_ref'];
const KINDS = ['device', 'network'];
const LENGTHS = { role: 200, os: 80, cpu: 120, ram: 60, gpu: 120, storage: 200, owner: 60, access_notes: 1000, vault_ref: 120 };
const LIST_MAX = 200;
const VAULT_SENTENCE = 'Keep passwords, numbers and keys in the vault, not here: this field is only the name of the vault item.';

class MachineError extends HubError {
    constructor(status, code, message, extra) {
        super(status, code, message);
        if (extra) this.extra = extra;
    }
}
const bad = (code, message, status = 400, extra) => new MachineError(status, code, message, extra);
const fieldErr = (code, message, field) => bad(code, message, 400, { field });
const REVISIONS = { table: 'machines', revTable: 'machine_revisions', fk: 'machine_id' };
const parse = (v, fallback) => { try { const x = JSON.parse(v); return x == null ? fallback : x; } catch (e) { return fallback; } };
const lc = (s) => String(s == null ? '' : s).toLowerCase();
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function slugOf(name) {
    return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/* ---------- cleaning ---------- */

const line = (v, name, max) => validate.text(bad, v, name, max, { field: true, collapse: true });

// Multi-line text kept as written apart from trimming the ends; blank means none.
function block(v, name, max) {
    if (v == null) return null;
    if (typeof v !== 'string') throw fieldErr('bad_request', `${name} must be text.`, name);
    if (v.length > max) throw fieldErr('bad_request', `${name} is longer than ${max} characters.`, name);
    const s = v.trim();
    return s || null;
}

function noSecret(s, name, what) {
    if (s != null && require('./preferences').looksSecret(s)) throw fieldErr('secret_like', `${what} look${what.endsWith('s') ? '' : 's'} like a password, number or key. ${VAULT_SENTENCE}`, name);
    return s;
}

const CLEAN = {
    site: (v) => {
        if (v == null || v === '') return null;
        const s = lc(String(v).trim());
        if (!SITES.includes(s)) throw fieldErr('bad_site', `site must be one of: ${SITES.join(', ')} (or empty).`, 'site');
        return s;
    },
    access_notes: (v) => noSecret(block(v, 'access_notes', LENGTHS.access_notes), 'access_notes', 'Those access notes'),
    vault_ref: (v) => noSecret(line(v, 'vault_ref', LENGTHS.vault_ref), 'vault_ref', 'That'),
};
for (const k of ['role', 'os', 'cpu', 'ram', 'gpu', 'storage', 'owner']) CLEAN[k] = (v) => line(v, k, LENGTHS[k]);

const EMPTY = Object.fromEntries(FIELDS.map((k) => [k, null]));

// input as sent (undefined = leave, null or blank = clear) over the current fields.
function build(input, current = EMPTY) {
    const f = { ...current };
    for (const k of FIELDS) if (input[k] !== undefined) f[k] = CLEAN[k](input[k]);
    return f;
}

const editable = (row) => Object.fromEntries(FIELDS.map((k) => [k, row[k] == null ? null : row[k]]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ---------- reading ---------- */

const SELECT = "SELECT * FROM machines WHERE kind IN ('device', 'network')";
const rows = (db) => db.prepare(`${SELECT} ORDER BY CASE kind WHEN 'device' THEN 0 ELSE 1 END, name COLLATE NOCASE`).all();
const aliasesOf = (row) => parse(row.aliases, []).filter((a) => typeof a === 'string');
const tsMap = (db) => require('./tailscaleSync').statusMap(db);

function need(db, ref) {
    const s = typeof ref === 'string' || typeof ref === 'number' ? String(ref).trim() : '';
    if (!s || s.length > 120) throw bad('not_found', `There is no machine ${String(ref).slice(0, 40)}.`, 404);
    const all = rows(db);
    if (/^\d+$/.test(s)) {
        const n = Number(s);
        const hit = all.find((r) => r.id === n) || all.find((r) => r.entity_id === n);
        if (hit) return hit;
    }
    const n = lc(s);
    const by = (fn) => all.filter(fn);
    for (const hits of [by((r) => lc(r.name) === n), by((r) => aliasesOf(r).some((a) => lc(a) === n)), by((r) => slugOf(r.name) === slugOf(s) && slugOf(s)), by((r) => r.slug === n)]) {
        if (hits.length > 1) throw bad('ambiguous', `More than one machine goes by that name (${hits.map((h) => `${h.id}: ${h.kind}`).join(', ')}). Use the id.`, 409, { ids: hits.map((h) => h.id) });
        if (hits.length) return hits[0];
    }
    throw bad('not_found', `There is no machine ${s.slice(0, 40)}.`, 404);
}

// Which projects have a location or deployment on which machine: Map(entity id -> [entry]). Computed on every read, never stored.
// entry: { slug, title, status, uses: ['location', 'deployment'], locations: [{ path, note }], deployments: [{ url, port, container, note }] }
function hostIndex(db) {
    const out = new Map();
    for (const p of db.prepare('SELECT slug, title, status, locations, deployments, na FROM projects ORDER BY title COLLATE NOCASE').all()) {
        const na = parse(p.na, []);
        const per = new Map();
        const at = (id) => per.get(id) || per.set(id, { slug: p.slug, title: p.title, status: p.status, uses: [], locations: [], deployments: [] }).get(id);
        if (!na.includes('no_location')) {
            for (const l of parse(p.locations, [])) {
                if (!l || l.host_id == null) continue;
                const e = at(Number(l.host_id));
                if (!e.uses.includes('location')) e.uses.push('location');
                e.locations.push({ path: l.path, note: l.note || null });
            }
        }
        if (!na.includes('not_deployed')) {
            for (const d of parse(p.deployments, [])) {
                if (!d || d.host_id == null) continue;
                const e = at(Number(d.host_id));
                if (!e.uses.includes('deployment')) e.uses.push('deployment');
                e.deployments.push({ url: d.url || null, port: d.port == null ? null : d.port, container: d.container || null, note: d.note || null });
            }
        }
        for (const [id, e] of per) (out.get(id) || out.set(id, []).get(id)).push(e);
    }
    return out;
}

// A record as read. online/last_seen come from machine_status (null = Tailscale does not know this machine, or is unavailable); no IPs.
function shape(row, ts, hosts) {
    const t = ts && ts.get(row.entity_id);
    return {
        id: row.id, entity_id: row.entity_id, name: row.name, kind: row.kind, slug: row.slug || slugOf(row.name), aliases: aliasesOf(row),
        ...editable(row),
        online: t ? t.online : null, last_seen: t ? t.last_seen : null,
        host_count: hosts ? (hosts.get(row.entity_id) || []).length : 0,
        rev: row.current_rev, created_at: row.created_at, updated_at: row.updated_at, updated_by: row.updated_by,
    };
}

// What a list row says: no description, no access notes.
function brief(row, ts, hosts) {
    const { access_notes: _a, created_at: _c, updated_by: _u, ...out } = shape(row, ts, hosts);
    return out;
}

const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true';
const falsy = (v) => v === false || v === 0 || v === '0' || v === 'false';

// Filters: kind (device | network), site, online (true = Tailscale says online, false = offline; unknown machines match neither),
// q (a piece of the name, an alias or any field except the access notes).
function list(db, { kind, site, online, q, limit, offset } = {}) {
    if (kind != null && kind !== '' && !KINDS.includes(kind)) throw fieldErr('bad_kind', `kind must be one of: ${KINDS.join(', ')}.`, 'kind');
    if (site != null && site !== '' && !SITES.includes(site)) throw fieldErr('bad_site', `site must be one of: ${SITES.join(', ')}.`, 'site');
    if (online != null && online !== '' && !truthy(online) && !falsy(online)) throw fieldErr('bad_request', 'online is 1 or 0.', 'online');
    const ts = tsMap(db);
    const hosts = hostIndex(db);
    let all = rows(db).map((r) => brief(r, ts, hosts));
    if (kind) all = all.filter((m) => m.kind === kind);
    if (site) all = all.filter((m) => m.site === site);
    if (online != null && online !== '') all = all.filter((m) => m.online === (truthy(online) ? true : false));
    if (typeof q === 'string' && q.trim()) {
        const n = lc(q.trim().slice(0, 80));
        all = all.filter((m) => [m.name, m.kind, ...m.aliases, ...FIELDS.filter((k) => k !== 'access_notes').map((k) => m[k])].some((x) => lc(x).includes(n)));
    }
    const off = clampOffset(offset);
    const lim = limitOrDefault(limit, LIST_MAX, LIST_MAX);
    return { total: all.length, offset: off, limit: lim, machines: all.slice(off, off + lim) };
}

// One machine by id, entity id, name, alias or slug. `rev` shows the fields as they were at that revision (name, kind and aliases are always the current ones).
function get(db, ref, { rev } = {}) {
    const row = need(db, ref);
    const ts = tsMap(db);
    const hosts = hostIndex(db);
    let out = { ...shape(row, ts, hosts), description: row.description == null ? null : row.description };
    if (rev != null && rev !== '' && Number(rev) !== row.current_rev) {
        const r = findRevision(db, REVISIONS, row.id, rev);
        if (!r) throw bad('no_revision', `Revision ${String(rev).slice(0, 10)} does not exist.`, 404);
        out = { ...out, ...{ ...EMPTY, ...JSON.parse(r.snapshot) }, rev: r.rev, updated_at: r.at, updated_by: r.actor };
    }
    return { ...out, revisions: row.current_rev };
}

// The projects that live or run on one machine, from projects.locations and projects.deployments (computed on read).
function hosts(db, ref) {
    const row = need(db, ref);
    const ts = tsMap(db).get(row.entity_id);
    const projects = hostIndex(db).get(row.entity_id) || [];
    return {
        machine: { id: row.id, entity_id: row.entity_id, name: row.name, kind: row.kind, online: ts ? ts.online : null, last_seen: ts ? ts.last_seen : null },
        count: projects.length, projects,
    };
}

// Every machine with the projects on it (names and slugs only; the detail is hosts(db, ref)).
function hostsAll(db) {
    const ts = tsMap(db);
    const idx = hostIndex(db);
    const machines = rows(db).map((r) => {
        const t = ts.get(r.entity_id);
        const ps = idx.get(r.entity_id) || [];
        return { id: r.id, entity_id: r.entity_id, name: r.name, kind: r.kind, online: t ? t.online : null, last_seen: t ? t.last_seen : null, count: ps.length, projects: ps.map((p) => ({ slug: p.slug, title: p.title, uses: p.uses })) };
    });
    return { count: machines.length, machines };
}

// "Where is it": a machine name, alias or hostname, a spec or role, a project, a path or a container fragment -> the machines it points at, best first.
function locate(db, q, { limit = 10 } = {}) {
    const raw = line(q, 'q', 200);
    if (!raw || raw.length < 2) throw fieldErr('bad_request', 'Give at least two characters to look for.', 'q');
    const n = lc(raw);
    const ts = tsMap(db);
    const idx = hostIndex(db);
    const found = [];
    for (const r of rows(db)) {
        let score = 0;
        const why = new Set();
        const hit = (s, reason) => { if (s > 0) { score = Math.max(score, s); why.add(reason); } };
        const name = lc(r.name);
        if (name === n || slugOf(r.name) === slugOf(raw)) hit(100, 'name'); else if (name.includes(n)) hit(60, 'name');
        for (const a of aliasesOf(r).map(lc)) { if (a === n) hit(90, 'alias'); else if (a.includes(n)) hit(45, 'alias'); }
        for (const k of ['role', 'os', 'cpu', 'ram', 'gpu', 'storage', 'owner', 'site']) if (lc(r[k]).includes(n)) hit(30, k);
        for (const p of idx.get(r.entity_id) || []) {
            if (p.slug === n || lc(p.title) === n) hit(55, 'project'); else if (p.slug.includes(n) || lc(p.title).includes(n)) hit(40, 'project');
            for (const l of p.locations) if (lc(l.path).includes(n)) hit(50, 'path');
            for (const d of p.deployments) if ([d.container, d.url].some((x) => lc(x).includes(n))) hit(42, 'deployment');
        }
        if (score) found.push({ score, row: r, why: [...why] });
    }
    found.sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name));
    const max = Math.min(Math.max(Number(limit) || 10, 1), 20);
    return {
        count: Math.min(found.length, max), total: found.length,
        machines: found.slice(0, max).map(({ row, why }) => {
            const m = brief(row, ts, idx);
            const ps = idx.get(row.entity_id) || [];
            return { ...m, matched: why, projects: ps.slice(0, 10).map((p) => ({ slug: p.slug, title: p.title, uses: p.uses })) };
        }),
    };
}

// Newest first; what changed is read with get(ref, { rev }). Revision rows carry no field values.
function history(db, ref) {
    const row = need(db, ref);
    return db.prepare('SELECT rev, source, actor, note, at FROM machine_revisions WHERE machine_id = ? ORDER BY rev DESC').all(row.id)
        .map((r) => ({ ...r, current: r.rev === row.current_rev }));
}

function stats(db) {
    const all = rows(db);
    return { records: all.length, label: all.length === 1 ? 'machine' : 'machines', lastChange: all.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), '') || null };
}

// The Machines page header: counts per kind and site, how many Tailscale says are online.
function totals(db) {
    const ts = tsMap(db);
    const all = rows(db);
    const by_site = Object.fromEntries(SITES.map((s) => [s, 0]));
    for (const r of all) if (r.site in by_site) by_site[r.site]++;
    return { machines: all.length, devices: all.filter((r) => r.kind === 'device').length, networks: all.filter((r) => r.kind === 'network').length, by_site,
        online: all.filter((r) => ts.get(r.entity_id) && ts.get(r.entity_id).online === true).length, tracked: all.filter((r) => ts.has(r.entity_id)).length };
}

/* ---------- writes ---------- */

// Gives every record without a slug (new, or just renamed) one from its name, with -2, -3... when it is taken.
function fillSlugs(db) {
    const taken = db.prepare('SELECT 1 FROM machines WHERE slug = ?');
    const set = db.prepare('UPDATE machines SET slug = ? WHERE id = ?');
    for (const r of db.prepare('SELECT id, name FROM machines WHERE slug IS NULL ORDER BY id').all()) {
        const base = slugOf(r.name) || 'machine';
        let slug = base;
        for (let i = 2; taken.get(slug); i++) slug = `${base}-${i}`;
        set.run(slug, r.id);
    }
}

const auditDetail = (r) => ({ id: r.id, ...(r.entity_id != null ? { entity_id: r.entity_id } : {}), ...(r.rev != null ? { rev: r.rev } : {}), ...(r.fields ? { fields: r.fields } : {}) });
const commit = (db, id, meta) => commitRevision(db, REVISIONS, id, meta, editable);

function write(db, id, f) {
    db.prepare(`UPDATE machines SET ${FIELDS.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...f, id });
}

// Changes the fields sent (null clears). A person at the dashboard (admin) may also rename and set the aliases: that goes through the
// entity service (same limits, name clash check and entity revision) and reaches the record in the same transaction.
const NAMING = ['name', 'aliases'];
function update(db, ref, input, actor, { source = 'edit', admin = false, visible = null } = {}) {
    const given = input || {};
    for (const k of [...(admin ? [] : NAMING), 'kind', 'notes', 'entity_id']) {
        if (k in given) throw fieldErr('entity_field', `${k} belongs to the entity (Entities page); a machine only holds ${FIELDS.join(', ')}.`, k);
    }
    const allowed = admin ? [...NAMING, ...FIELDS] : FIELDS;
    if (!Object.keys(given).some((k) => allowed.includes(k))) throw bad('bad_request', `Send at least one of: ${allowed.join(', ')}.`);
    const note = given.note ? String(given.note).slice(0, 200) : null;
    return db.transaction(() => {
        const row = need(db, ref);
        let renamed = [];
        const naming = Object.fromEntries(NAMING.filter((k) => given[k] !== undefined).map((k) => [k, given[k]]));
        if (Object.keys(naming).length) renamed = require('./entities').update(db, row.entity_id, { ...naming, note }, actor).fields || [];
        const was = editable(row);
        const f = build(given, was);
        const named = 'owner' in given;
        if (named) f.owner = names.resolve(db, 'machines', f.owner, { stored: was.owner, anyName: admin, visible });
        const changed = FIELDS.filter((k) => !same(f[k], was[k]));
        if (named) names.sync(db, 'machines', row.entity_id, f.owner, { visible });
        let rev = row.current_rev;
        if (changed.length) {
            write(db, row.id, f);
            rev = commit(db, row.id, { source, actor, note });
        }
        const fields = [...renamed, ...changed];
        if (!fields.length) return { status: 'unchanged', id: row.id, entity_id: row.entity_id, rev };
        return { status: 'updated', id: row.id, entity_id: row.entity_id, rev, fields };
    })();
}

// Puts the fields back to how they were at `rev` as a new revision.
function restore(db, ref, rev, actor, { visible = null } = {}) {
    return db.transaction(() => {
        const row = need(db, ref);
        const target = rev == null || rev === '' ? row.current_rev : toId(rev);
        const old = target && findRevision(db, REVISIONS, row.id, target);
        if (!old) throw bad('no_revision', `Revision ${String(rev).slice(0, 10)} does not exist.`, 404);
        const now = editable(row);
        const snap = JSON.parse(old.snapshot);
        const was = Object.fromEntries(FIELDS.map((k) => [k, k in snap && snap[k] != null ? snap[k] : null]));
        const changed = FIELDS.filter((k) => !same(was[k], now[k]));
        if (!changed.length) return { status: 'unchanged', id: row.id, entity_id: row.entity_id, rev: row.current_rev };
        write(db, row.id, was);
        if (changed.includes('owner')) names.sync(db, 'machines', row.entity_id, was.owner, { visible });
        return { status: 'updated', id: row.id, entity_id: row.entity_id, rev: commit(db, row.id, { source: 'restore', actor, note: `Restored revision ${old.rev}` }), fields: changed };
    })();
}

module.exports = {
    MachineError, SITES, FIELDS, SPEC_FIELDS, KINDS, LENGTHS, LIST_MAX, slugOf, clip,
    need, fillSlugs, list, get, hosts, hostsAll, hostIndex, locate, history, stats, totals, update, restore, auditDetail, build, editable,
};
