// Portfolio entries that are neither a project nor a paper: press, talks and events (migration 058). They hold the public fields of a project
// (services/projects.js PUBLIC_FIELDS) and are cleaned by the same rules, so the public site reads both alike; nothing here is private.
//   published   the "Show on website" switch. The first showing gives the public id, which stays with the entry and is never given again.
//   revisions   every change stores the fields as they are then; restore puts an entry back as a new revision.
// Dashboard only: no API key or agent writes here; the public answers and the read-only portfolio tool go through portfolioProjection.
const projects = require('./projects');
const { needRow, commitRevision, findRevision } = require('./lib/revisions');
const { needConfirm, count } = require('./lib/remove');
const validate = require('./lib/validate');

const { ProjectError: EntryError, PUBLIC_FIELDS: FIELDS } = projects;
const JSON_FIELDS = ['tech', 'categories', 'links', 'extras'];
const REVISIONS = { table: 'portfolio_entries', revTable: 'portfolio_entry_revisions', fk: 'entry_id' };
const bad = (code, message, status = 400) => new EntryError(status, code, message);
const stamp = () => new Date().toISOString();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const need = (db, id) => needRow(db, 'portfolio_entries', id, () => bad('not_found', 'There is no such entry.', 404));
const fieldsOf = (row) => Object.fromEntries(FIELDS.map((k) => [k, JSON_FIELDS.includes(k) ? JSON.parse(row[k]) : row[k]]));
const commit = (db, id, meta) => commitRevision(db, REVISIONS, id, meta, fieldsOf);
const column = (f, k) => (JSON_FIELDS.includes(k) ? JSON.stringify(f[k]) : f[k]);

function shape(row) {
    const { extras, ...f } = fieldsOf(row);
    void extras; // carried along for the site, not edited by hand
    return { id: row.id, public_id: row.public_id, published: row.published, ...f, rev: row.current_rev, created_at: row.created_at, updated_at: row.updated_at, updated_by: row.updated_by };
}

// Checked by the project rules; only the public fields exist here.
function build(db, input, current, opts = {}) {
    const given = {};
    for (const [k, v] of Object.entries(input || {})) {
        if (k === 'note') continue;
        if (!FIELDS.includes(k)) throw bad('bad_field', `Unknown field ${k.slice(0, 40)}.`);
        given[k] = v;
    }
    const all = projects.build(given, current, { db, ...opts });
    return Object.fromEntries(FIELDS.map((k) => [k, all[k]]));
}

const list = (db) => db.prepare('SELECT * FROM portfolio_entries ORDER BY date_sort DESC, id DESC').all().map(shape);
function get(db, id) {
    const row = need(db, id);
    return {
        ...shape(row),
        history: db.prepare('SELECT rev, source, actor, note, at FROM portfolio_entry_revisions WHERE entry_id = ? ORDER BY rev DESC').all(row.id).map((r) => ({ ...r, current: r.rev === row.current_rev })),
    };
}
// The fields as they were at one revision.
function revision(db, id, rev) {
    const row = need(db, id);
    const r = findRevision(db, REVISIONS, row.id, rev);
    if (!r) throw bad('no_revision', 'That revision does not exist.', 404);
    return { ...shape(row), ...JSON.parse(r.snapshot), rev: r.rev };
}

function insert(db, f, { publicId = null, published = 0, source, actor }) {
    const at = stamp();
    const args = { publicId, published, at, actor, ...Object.fromEntries(FIELDS.map((k) => [k, column(f, k)])) };
    const id = Number(db.prepare(`INSERT INTO portfolio_entries (public_id, published, ${FIELDS.join(', ')}, created_at, updated_at, updated_by)
        VALUES (@publicId, @published, ${FIELDS.map((k) => `@${k}`).join(', ')}, @at, @at, @actor)`).run(args).lastInsertRowid);
    return { id, rev: commit(db, id, { source, actor }) };
}

function create(db, input, actor) {
    const f = build(db, input);
    if (!f.title) throw bad('bad_title', 'title is required (1 to 120 characters).');
    return db.transaction(() => ({ status: 'created', ...insert(db, f, { source: 'create', actor }) }))();
}

function save(db, row, f, meta) {
    const was = fieldsOf(row);
    const changed = FIELDS.filter((k) => !same(f[k], was[k]));
    if (!changed.length) return { status: 'unchanged', id: row.id, rev: row.current_rev };
    db.prepare(`UPDATE portfolio_entries SET ${changed.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ id: row.id, ...Object.fromEntries(changed.map((k) => [k, column(f, k)])) });
    return { status: 'updated', id: row.id, rev: commit(db, row.id, meta), fields: changed };
}

function update(db, id, input, actor) {
    return db.transaction(() => {
        const row = need(db, id);
        return save(db, row, build(db, input, fieldsOf(row)), { source: 'edit', actor, note: input && input.note ? String(input.note).slice(0, 200) : null });
    })();
}

// Categories deleted since are left out: the entry could not be saved with them.
function restore(db, id, rev, actor) {
    return db.transaction(() => {
        const row = need(db, id);
        const old = validate.toId(rev) && findRevision(db, REVISIONS, row.id, rev);
        if (!old) throw bad('no_revision', 'That revision does not exist.', 404);
        const f = JSON.parse(old.snapshot);
        const known = require('./projectCategories').names(db);
        f.categories = f.categories.filter((c) => known.includes(c));
        return save(db, row, f, { source: 'restore', actor, note: `Restored revision ${old.rev}` });
    })();
}

function setShown(db, id, want, actor) {
    if (typeof want !== 'boolean') throw bad('bad_request', 'show is true or false.');
    return db.transaction(() => {
        const row = need(db, id);
        if ((row.published === 1) === want) return { status: 'unchanged', id: row.id, rev: row.current_rev };
        const publicId = row.public_id != null || !want ? row.public_id : projects.nextPublicId(db);
        db.prepare('UPDATE portfolio_entries SET published = ?, public_id = ? WHERE id = ?').run(want ? 1 : 0, publicId, row.id);
        return { status: 'updated', id: row.id, rev: commit(db, row.id, { source: 'edit', actor, note: want ? 'Shown on the website' : 'Taken off the website' }), fields: ['published'], published: want ? 1 : 0, public_id: publicId };
    })();
}

function removalPreview(db, id) {
    const row = need(db, id);
    return { id: row.id, label: row.title, published: row.published, counts: { revisions: count(db, 'SELECT COUNT(*) AS n FROM portfolio_entry_revisions WHERE entry_id = ?', row.id) } };
}
function remove(db, id, input) {
    needConfirm(bad, input);
    return db.transaction(() => {
        const pre = removalPreview(db, id);
        db.prepare('DELETE FROM portfolio_entries WHERE id = ?').run(pre.id);
        return { status: 'deleted', ...pre };
    })();
}

// For services/projectCategories.js: the catalog is mid-rename, so the names are not checked against it.
function renameCategory(db, id, categories, actor, note) {
    const row = need(db, id);
    return save(db, row, { ...fieldsOf(row), categories }, { source: 'edit', actor, note });
}

const auditDetail = (r) => ({ id: r.id, ...(r.rev != null ? { rev: r.rev } : {}), ...(r.fields ? { fields: r.fields } : {}), ...(r.published != null ? { published: r.published } : {}) });
const removedAuditDetail = (r) => ({ id: r.id, published: r.published, ...r.counts });

// Files what atit.json holds and no record owns, word for word, shown and under the ids it has. Running it again adds nothing.
function importFile(db, { dryRun = false, actor = 'import' } = {}) {
    const projection = require('./portfolioProjection');
    const { fieldsOf: legacy, readMd } = require('./projectsImport');
    return db.transaction(() => {
        const found = projection.build(db).highlights;
        const made = [];
        for (const e of found) {
            if (!Number.isInteger(e.id) || typeof e.title !== 'string' || !e.title) throw bad('bad_entry', `Entry ${String(e.id).slice(0, 20)} of the file has no whole-number id or no title.`);
            const { status, ...given } = legacy(e, readMd(projection.MD_DIR, e.id));
            void status;
            const f = build(db, given, undefined, { verbatim: true });
            if (!dryRun) insert(db, f, { publicId: e.id, published: 1, source: 'import', actor });
            made.push({ public_id: e.id, title: e.title });
        }
        return { dry_run: dryRun, entries: made };
    })();
}

module.exports = { EntryError, FIELDS, list, get, revision, create, update, restore, setShown, removalPreview, remove, renameCategory, importFile, auditDetail, removedAuditDetail, shape };
