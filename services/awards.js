// Awards (migration 059): hackathon wins, academic honours and the like. Part of the portfolio domain: written at the dashboard only, read by
// the public site and the read-only portfolio tool through services/portfolioProjection.js, which decides what is public.
//   link    "project:<slug>", "paper:<slug>" or "entry:<id>", as on the Portfolio page: what it was won with. On the website that card gets the
//           winner badge when the award has a place (1 to 3).
//   file    a stored portfolio picture or PDF (a photo, a certificate).
const { HubError } = require('./errors');
const validate = require('./lib/validate');
const { needRow, commitRevision, findRevision } = require('./lib/revisions');
const { needConfirm, count } = require('./lib/remove');

class AwardError extends HubError {}
const KINDS = ['hackathon', 'academic', 'other'];
const FIELDS = ['title', 'year', 'issuer', 'kind', 'place', 'description', 'link', 'file'];
const REVISIONS = { table: 'awards', revTable: 'award_revisions', fk: 'award_id' };
const LINKS = {
    project: { byRef: 'SELECT id FROM projects WHERE slug = ? COLLATE NOCASE', byId: 'SELECT slug AS ref, title, public_id FROM projects WHERE id = ?' },
    paper: { byRef: 'SELECT id FROM papers WHERE slug = ? COLLATE NOCASE', byId: 'SELECT slug AS ref, title, public_id FROM papers WHERE id = ?' },
    entry: { byRef: 'SELECT id FROM portfolio_entries WHERE id = ?', byId: 'SELECT id AS ref, title, public_id FROM portfolio_entries WHERE id = ?' },
};
const bad = (code, message, status = 400, field) => Object.assign(new AwardError(status, code, message), field ? { extra: { field } } : {});
const line = (v, name, max) => validate.text((code, message) => bad(code, message, 400, name), v, name, max, { collapse: true }) || null;
const whole = (v) => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v.trim())) ? Number(v) : NaN);

// The record an award points at now, or null when it has none or it was deleted.
const target = (db, kind, id) => { const r = kind && db.prepare(LINKS[kind].byId).get(id); return r ? { kind, ...r } : null; };

function cleanLink(db, v) {
    if (v == null || v === '') return null;
    const [, kind, ref] = /^(project|paper|entry):(.{1,80})$/.exec(String(v)) || [];
    const r = kind && db.prepare(LINKS[kind].byRef).get(ref);
    if (!r) throw bad('bad_link', 'link is a project, paper or entry of the portfolio, like project:dataecho.', 400, 'link');
    return { kind, id: r.id };
}

const CLEAN = {
    title: (v) => { const s = line(v, 'title', 120); if (!s) throw bad('bad_title', 'title is required (1 to 120 characters).', 400, 'title'); return s; },
    year: (v) => { const n = whole(v); if (!(n >= 1950 && n <= 2200)) throw bad('bad_year', 'year is a year like 2026.', 400, 'year'); return n; },
    issuer: (v) => line(v, 'issuer', 160),
    kind: (v) => { if (!KINDS.includes(v)) throw bad('bad_kind', `kind must be one of: ${KINDS.join(', ')}.`, 400, 'kind'); return v; },
    place: (v) => { if (v == null || v === '') return null; const n = whole(v); if (![1, 2, 3].includes(n)) throw bad('bad_place', 'place is 1, 2, 3 or empty.', 400, 'place'); return n; },
    description: (v) => line(v, 'description', 500),
    link: (v, db) => cleanLink(db, v),
    file: (v, db) => {
        if (v == null || v === '') return null;
        if (!/^[a-f0-9]{16}\.(webp|pdf)$/.test(String(v)) || !db.prepare('SELECT 1 FROM portfolio_media WHERE name = ? LIMIT 1').get(v)) throw bad('bad_file', 'file is the name of a stored portfolio picture or PDF (Assets page).', 400, 'file');
        return v;
    },
};

const need = (db, id) => needRow(db, 'awards', id, () => bad('not_found', 'There is no such award.', 404));
// As stored and as kept in a revision: link is { kind, id }.
const fieldsOf = (r) => ({ title: r.title, year: r.year, issuer: r.issuer, kind: r.kind, place: r.place, description: r.description, link: r.link_kind ? { kind: r.link_kind, id: r.link_id } : null, file: r.file });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const commit = (db, id, meta) => commitRevision(db, REVISIONS, id, meta, fieldsOf);

function shape(db, r) {
    const t = target(db, r.link_kind, r.link_id);
    return {
        id: r.id, published: r.published, title: r.title, year: r.year, issuer: r.issuer, kind: r.kind, place: r.place, description: r.description, file: r.file,
        link: t && `${t.kind}:${t.ref}`, link_title: t && t.title, rev: r.current_rev, created_at: r.created_at, updated_at: r.updated_at, updated_by: r.updated_by,
    };
}

function build(db, input, current = {}) {
    const f = { issuer: null, kind: 'other', place: null, description: null, link: null, file: null, ...current };
    for (const [k, v] of Object.entries(input || {})) {
        if (k === 'note') continue;
        if (!FIELDS.includes(k)) throw bad('bad_field', `Unknown field ${k.slice(0, 40)}.`);
        f[k] = CLEAN[k](v, db);
    }
    for (const k of ['title', 'year']) if (f[k] == null) CLEAN[k](undefined, db);
    return f;
}
const columns = (f) => ({ title: f.title, year: f.year, issuer: f.issuer, kind: f.kind, place: f.place, description: f.description, link_kind: f.link && f.link.kind, link_id: f.link && f.link.id, file: f.file });

const list = (db) => db.prepare('SELECT * FROM awards ORDER BY year DESC, id').all().map((r) => shape(db, r));
function get(db, id) {
    const row = need(db, id);
    return { ...shape(db, row), history: db.prepare('SELECT rev, source, actor, note, at FROM award_revisions WHERE award_id = ? ORDER BY rev DESC').all(row.id).map((r) => ({ ...r, current: r.rev === row.current_rev })) };
}
function revision(db, id, rev) {
    const row = need(db, id);
    const r = findRevision(db, REVISIONS, row.id, rev);
    if (!r) throw bad('no_revision', 'That revision does not exist.', 404);
    return shape(db, { ...row, ...columns(JSON.parse(r.snapshot)), current_rev: r.rev });
}

function create(db, input, actor) {
    const f = build(db, input);
    return db.transaction(() => {
        const at = new Date().toISOString();
        const c = { ...columns(f), at, actor };
        const id = Number(db.prepare(`INSERT INTO awards (title, year, issuer, kind, place, description, link_kind, link_id, file, created_at, updated_at, updated_by)
            VALUES (@title, @year, @issuer, @kind, @place, @description, @link_kind, @link_id, @file, @at, @at, @actor)`).run(c).lastInsertRowid);
        return { status: 'created', id, rev: commit(db, id, { source: 'create', actor }) };
    })();
}

function save(db, row, f, meta) {
    const changed = FIELDS.filter((k) => !same(f[k], fieldsOf(row)[k]));
    if (!changed.length) return { status: 'unchanged', id: row.id, rev: row.current_rev };
    const c = columns(f);
    db.prepare(`UPDATE awards SET ${Object.keys(c).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...c, id: row.id });
    return { status: 'updated', id: row.id, rev: commit(db, row.id, meta), fields: changed };
}
const update = (db, id, input, actor) => db.transaction(() => {
    const row = need(db, id);
    return save(db, row, build(db, input, fieldsOf(row)), { source: 'edit', actor, note: input && input.note ? String(input.note).slice(0, 200) : null });
})();

// A record or file deleted since is left out.
const restore = (db, id, rev, actor) => db.transaction(() => {
    const row = need(db, id);
    const old = validate.toId(rev) && findRevision(db, REVISIONS, row.id, rev);
    if (!old) throw bad('no_revision', 'That revision does not exist.', 404);
    const f = JSON.parse(old.snapshot);
    if (f.link && !target(db, f.link.kind, f.link.id)) f.link = null;
    if (f.file && !db.prepare('SELECT 1 FROM portfolio_media WHERE name = ? LIMIT 1').get(f.file)) f.file = null;
    return save(db, row, f, { source: 'restore', actor, note: `Restored revision ${old.rev}` });
})();

const setShown = (db, id, want, actor) => db.transaction(() => {
    if (typeof want !== 'boolean') throw bad('bad_request', 'show is true or false.');
    const row = need(db, id);
    if ((row.published === 1) === want) return { status: 'unchanged', id: row.id, rev: row.current_rev };
    db.prepare('UPDATE awards SET published = ? WHERE id = ?').run(want ? 1 : 0, row.id);
    return { status: 'updated', id: row.id, rev: commit(db, row.id, { source: 'edit', actor, note: want ? 'Shown on the website' : 'Taken off the website' }), fields: ['published'], published: want ? 1 : 0 };
})();

function removalPreview(db, id) {
    const row = need(db, id);
    return { id: row.id, label: row.title, published: row.published, counts: { revisions: count(db, 'SELECT COUNT(*) AS n FROM award_revisions WHERE award_id = ?', row.id) } };
}
function remove(db, id, input) {
    needConfirm(bad, input);
    return db.transaction(() => {
        const pre = removalPreview(db, id);
        db.prepare('DELETE FROM awards WHERE id = ?').run(pre.id);
        return { status: 'deleted', ...pre };
    })();
}

const auditDetail = (r) => ({ id: r.id, ...(r.rev != null ? { rev: r.rev } : {}), ...(r.fields ? { fields: r.fields } : {}), ...(r.published != null ? { published: r.published } : {}) });
const removedAuditDetail = (r) => ({ id: r.id, published: r.published, ...r.counts });

module.exports = { AwardError, KINDS, list, get, revision, create, update, restore, setShown, removalPreview, remove, target, auditDetail, removedAuditDetail };
