// Machines: the registry of devices and networks, a domain of its own (migration 040; before that each machine was a mirror of a
// device/network entity). A project location or deployment host has to be one of them (projects.js stores the machine id).
//
// MODEL (migration 034, 039, 040)
//   machines          one row per device or network: name (unique among machines, any case), aliases (up to 10), kind (device |
//                     network), slug, description. entity_id is only the LEGACY entity id of a machine made before 040 (the same
//                     number as its id; old entities:N references resolve through it and entity_redirects). Fields, all optional:
//                     role, os, cpu, ram, gpu, storage, site (home | lab | cloud | portable), owner, access_notes, vault_ref.
//                     A field may simply stay empty: not every machine has a GPU or an owner, and nothing is marked missing.
//   machine_revisions every change stores the fields (and, from 040, name, aliases, kind and description) as a new revision;
//                     restore puts them back to an earlier revision as a new revision (an older revision without the naming keys
//                     leaves the name as it is). Rows of other kinds (left from an entity kind change before 040) stay hidden.
//
// COMPUTED, NEVER STORED: `hosts` (which projects have a location or a deployment on the machine, read from projects.locations and
// projects.deployments by host_id, with the deployments' url, port and container) and the Tailscale state (online, last_seen, from
// machine_status; services/tailscaleSync.js). The tailnet IPs, hostnames and node ids never leave the admin dashboard.
//
// ADDRESSING: a machine is read by its id (= its old entity id for machines made before 040), its name, an alias or the slug of its
// name (any case). A name or alias that two machines share is refused with 409 and the ids.
//
// WHO MAY WRITE WHAT: create, rename, aliases, kind, description and the fields: the dashboard and agents with machines write
// access (machines:agent-write). Delete: the dashboard only, and never while a project location or deployment names the machine.
// access_notes and vault_ref are plain text and refuse anything that looks like a password, a key or a number (vault_ref is the
// NAME of the vault item).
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

// Which projects have a location or deployment on which machine: Map(machine id -> [entry]). Computed on every read, never stored.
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
    const t = ts && ts.get(row.id);
    return {
        id: row.id, name: row.name, kind: row.kind, slug: row.slug || slugOf(row.name), aliases: aliasesOf(row),
        ...editable(row),
        online: t ? t.online : null, last_seen: t ? t.last_seen : null,
        host_count: hosts ? (hosts.get(row.id) || []).length : 0,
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

// One machine by id, name, alias or slug. `rev` shows the fields as they were at that revision (name, kind and aliases are always the current ones).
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
    const ts = tsMap(db).get(row.id);
    const projects = hostIndex(db).get(row.id) || [];
    return {
        machine: { id: row.id, name: row.name, kind: row.kind, online: ts ? ts.online : null, last_seen: ts ? ts.last_seen : null },
        count: projects.length, projects,
    };
}

// Every machine with the projects on it (names and slugs only; the detail is hosts(db, ref)).
function hostsAll(db) {
    const ts = tsMap(db);
    const idx = hostIndex(db);
    const machines = rows(db).map((r) => {
        const t = ts.get(r.id);
        const ps = idx.get(r.id) || [];
        return { id: r.id, name: r.name, kind: r.kind, online: t ? t.online : null, last_seen: t ? t.last_seen : null, count: ps.length, projects: ps.map((p) => ({ slug: p.slug, title: p.title, uses: p.uses })) };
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
        for (const p of idx.get(r.id) || []) {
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
            const ps = idx.get(row.id) || [];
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
        online: all.filter((r) => ts.get(r.id) && ts.get(r.id).online === true).length, tracked: all.filter((r) => ts.has(r.id)).length };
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

const auditDetail = (r) => ({ id: r.id, ...(r.kind ? { kind: r.kind } : {}), ...(r.rev != null ? { rev: r.rev } : {}), ...(r.fields ? { fields: r.fields } : {}) });
// What a revision stores: the naming fields and the fields.
const snapshotOf = (row) => ({ name: row.name, aliases: aliasesOf(row), kind: row.kind, description: row.description == null ? null : row.description, ...editable(row) });
const commit = (db, id, meta) => commitRevision(db, REVISIONS, id, meta, snapshotOf);
function write(db, id, f) {
    db.prepare(`UPDATE machines SET ${FIELDS.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...f, id });
}
const NAMING = ['name', 'aliases', 'kind', 'description'];
const DESCRIPTION_MAX = 2000;
// name, aliases, kind and description as sent over the current ones. The name is unique among machines (any case), and no name or
// alias may be another machine's name or alias: one name, one machine.
function buildNaming(db, given, current, selfId) {
    const pick = (k) => (given[k] === undefined ? current[k] : given[k]);
    const kind = lc(pick('kind') == null ? '' : String(pick('kind')).trim());
    if (!KINDS.includes(kind)) throw fieldErr('bad_kind', `kind must be one of: ${KINDS.join(', ')}.`, 'kind');
    const name = validate.text(bad, pick('name'), 'name', 120, { field: true, collapse: true });
    if (!name) throw fieldErr('bad_name', 'name is required (1 to 120 characters).', 'name');
    const entities = require('./entities');
    const raw = pick('aliases');
    let aliases;
    try { aliases = entities.cleanAliases(typeof raw === 'string' && raw.trim().startsWith('[') ? JSON.parse(raw) : raw, name); } catch (err) {
        if (err instanceof SyntaxError) throw fieldErr('bad_aliases', 'aliases must be a list of names.', 'aliases');
        throw fieldErr(err.code || 'bad_aliases', err.message, 'aliases');
    }
    const description = block(pick('description'), 'description', DESCRIPTION_MAX);
    const mine = [name, ...aliases].map(lc);
    for (const r of db.prepare('SELECT id, name, aliases FROM machines WHERE id != ?').all(selfId == null ? -1 : selfId)) {
        const theirs = [r.name, ...aliasesOf(r)].map(lc);
        if (theirs.includes(lc(name))) throw bad('exists', 'There is already a machine with that name.', 409, { id: r.id, field: 'name' });
        if (mine.some((x) => theirs.includes(x))) throw bad('exists', 'Another machine already goes by one of those names.', 409, { id: r.id, field: 'aliases' });
    }
    return { name, aliases, kind, description };
}
const currentNaming = (row) => ({ name: row.name, aliases: aliasesOf(row), kind: row.kind, description: row.description == null ? null : row.description });
function writeNaming(db, id, n, wasName) {
    db.prepare('UPDATE machines SET name = ?, aliases = ?, kind = ?, description = ?, slug = CASE WHEN ? = ? THEN slug ELSE NULL END WHERE id = ?')
        .run(n.name, JSON.stringify(n.aliases), n.kind, n.description, n.name, wasName, id);
    fillSlugs(db);
}
const stampNow = () => new Date().toISOString();
// A new machine: name and kind (device, network) required; aliases, description and the fields optional. Admin and agents with
// machines write access. -> { status: 'created', id, kind, rev }
function create(db, input, actor, { visible = null, admin = false } = {}) {
    const given = input || {};
    for (const k of Object.keys(given)) {
        if (![...NAMING, ...FIELDS, 'note'].includes(k)) throw fieldErr('bad_field', `Unknown field ${String(k).slice(0, 40)}.`, k);
    }
    return db.transaction(() => {
        const n = buildNaming(db, { kind: 'device', ...given }, {}, null);
        const f = build(given, EMPTY);
        if (f.owner != null) f.owner = names.resolve(db, 'machines', f.owner, { stored: null, anyName: admin, visible });
        const at = stampNow();
        const id = Number(db.prepare(`INSERT INTO machines (name, aliases, kind, description, ${FIELDS.join(', ')}, current_rev, created_at, updated_at, updated_by)
            VALUES (@name, @aliases, @kind, @description, ${FIELDS.map((k) => `@${k}`).join(', ')}, 0, @at, @at, @actor)`)
            .run({ ...n, aliases: JSON.stringify(n.aliases), ...f, at, actor: String(actor || 'unknown') }).lastInsertRowid);
        fillSlugs(db);
        if (f.owner != null) names.sync(db, 'machines', id, f.owner, { visible });
        const rev = commit(db, id, { source: 'create', actor, note: given.note ? String(given.note).slice(0, 200) : null });
        return { status: 'created', id, kind: n.kind, rev };
    })();
}
// Changes what is sent (null clears a field): name, aliases, kind, description and the fields, one revision for all of it.
function update(db, ref, input, actor, { source = 'edit', admin = false, visible = null } = {}) {
    const given = input || {};
    for (const k of ['notes', 'entity_id']) {
        if (k in given) throw fieldErr('bad_field', `${k} is not a machine field; use ${k === 'notes' ? 'description' : 'the machine id'}.`, k);
    }
    const allowed = [...NAMING, ...FIELDS];
    if (!Object.keys(given).some((k) => allowed.includes(k))) throw bad('bad_request', `Send at least one of: ${allowed.join(', ')}.`);
    const note = given.note ? String(given.note).slice(0, 200) : null;
    return db.transaction(() => {
        const row = need(db, ref);
        const wasN = currentNaming(row);
        const nowN = NAMING.some((k) => given[k] !== undefined) ? buildNaming(db, given, wasN, row.id) : wasN;
        const renamed = NAMING.filter((k) => !same(nowN[k], wasN[k]));
        const was = editable(row);
        const f = build(given, was);
        const named = 'owner' in given;
        if (named) f.owner = names.resolve(db, 'machines', f.owner, { stored: was.owner, anyName: admin, visible });
        const changed = FIELDS.filter((k) => !same(f[k], was[k]));
        if (named) names.sync(db, 'machines', row.id, f.owner, { visible });
        let rev = row.current_rev;
        if (renamed.length) writeNaming(db, row.id, nowN, row.name);
        if (changed.length) write(db, row.id, f);
        const fields = [...renamed, ...changed];
        if (!fields.length) return { status: 'unchanged', id: row.id, rev };
        rev = commit(db, row.id, { source, actor, note });
        return { status: 'updated', id: row.id, rev, fields };
    })();
}
// Puts the fields (and the name, aliases, kind and description when the revision has them) back to how they were at `rev`.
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
        const wasN = currentNaming(row);
        const back = Object.fromEntries(NAMING.filter((k) => k in snap).map((k) => [k, snap[k]]));
        const nowN = Object.keys(back).length ? buildNaming(db, back, wasN, row.id) : wasN;
        const renamed = NAMING.filter((k) => !same(nowN[k], wasN[k]));
        if (!changed.length && !renamed.length) return { status: 'unchanged', id: row.id, rev: row.current_rev };
        if (renamed.length) writeNaming(db, row.id, nowN, row.name);
        if (changed.length) write(db, row.id, was);
        if (changed.includes('owner')) names.sync(db, 'machines', row.id, was.owner, { visible });
        return { status: 'updated', id: row.id, rev: commit(db, row.id, { source: 'restore', actor, note: `Restored revision ${old.rev}` }), fields: [...renamed, ...changed] };
    })();
}
// Permanent delete (dashboard only, and the Tailscale prune). Refused while a project location or deployment names the machine. Its
// links, Tailscale state and revisions go with it (an accepted Tailscale suggestion stays accepted, as before).
function removalPreview(db, ref) {
    const row = need(db, ref);
    const count = (sql) => db.prepare(sql).get(String(row.id), String(row.id)).n;
    return {
        id: row.id, kind: row.kind, label: row.name,
        counts: {
            links: count("SELECT COUNT(*) AS n FROM links WHERE (from_domain = 'machines' AND from_id = ?) OR (to_domain = 'machines' AND to_id = ?)"),
            revisions: db.prepare('SELECT COUNT(*) AS n FROM machine_revisions WHERE machine_id = ?').get(row.id).n,
            hosts: (hostIndex(db).get(row.id) || []).length,
        },
    };
}
function remove(db, ref, input) {
    if (!input || input.confirm !== true) throw bad('confirm_required', 'Send confirm: true to delete permanently.', 400);
    return db.transaction(() => {
        const pre = removalPreview(db, ref);
        if (pre.counts.hosts) throw bad('in_use', `${pre.counts.hosts === 1 ? 'A project names' : `${pre.counts.hosts} projects name`} this machine as a location or deployment host; change ${pre.counts.hosts === 1 ? 'it' : 'them'} first.`, 409);
        db.prepare('DELETE FROM machines WHERE id = ?').run(pre.id);
        return { status: 'deleted', ...pre };
    })();
}
const removedAuditDetail = (r) => ({ id: r.id, kind: r.kind, links: r.counts.links, revisions: r.counts.revisions });
module.exports = {
    MachineError, SITES, FIELDS, SPEC_FIELDS, KINDS, LENGTHS, LIST_MAX, slugOf, clip,
    need, fillSlugs, list, get, hosts, hostsAll, hostIndex, locate, history, stats, totals, create, update, restore, removalPreview, remove, removedAuditDetail,
    auditDetail, build, editable, NAMING, DESCRIPTION_MAX,
};
