// Digests: dated narratives of Atit's days and weeks. Every change adds a revision; revision 1 is never
// touched, so a human edit can always be compared with what was generated.
const { HubError } = require('./errors');
const { clampLimit, clampOffset } = require('./lib/listing');
const { count } = require('./lib/remove');
const wikiresolve = require('./lib/wikiresolve');

const PERIOD_RE = {
    daily: /^\d{4}-\d{2}-\d{2}$/,   // 2026-11-08, the local (America/Chicago) date
    weekly: /^\d{4}-W\d{2}$/,       // 2026-W45
};
const MAX_BODY = 64 * 1024;
const MAX_META = 4 * 1024;
const HUMAN = new Set(['edit', 'restore']);
const SOURCES = new Set(['generated', 'import']);

class DigestError extends HubError {}

function check(kind, period) {
    if (!Object.prototype.hasOwnProperty.call(PERIOD_RE, kind)) {
        throw new DigestError(400, 'bad_kind', `Kind must be one of: ${Object.keys(PERIOD_RE).join(', ')}.`);
    }
    if (!PERIOD_RE[kind].test(String(period))) {
        throw new DigestError(400, 'bad_period', `A ${kind} period looks like ${kind === 'daily' ? '2026-11-08' : '2026-W45'}.`);
    }
    if (kind === 'daily' && Number.isNaN(Date.parse(`${period}T00:00:00Z`))) {
        throw new DigestError(400, 'bad_period', `${period} is not a real date.`);
    }
}

// Digest files start with "# <date>"; the title is shown from the period, so it is not part of the body.
function cleanBody(body) {
    if (typeof body !== 'string') throw new DigestError(400, 'bad_body', 'A text body is required.');
    const text = body.replace(/\r\n/g, '\n').replace(/^# .*\n+/, '').trim();
    if (!text) throw new DigestError(400, 'bad_body', 'The body is empty.');
    if (Buffer.byteLength(text) > MAX_BODY) throw new DigestError(413, 'too_large', 'The body is over 64 KB.');
    return text;
}

function cleanMeta(meta) {
    if (meta == null) return null;
    const json = JSON.stringify(meta);
    if (typeof meta !== 'object' || Array.isArray(meta)) throw new DigestError(400, 'bad_meta', 'meta must be an object.');
    if (json.length > MAX_META) throw new DigestError(413, 'too_large', 'meta is over 4 KB.');
    return json;
}

const row = (db, kind, period) => db.prepare('SELECT * FROM digests WHERE kind = ? AND period = ?').get(kind, period);
const revision = (db, id, rev) => db.prepare('SELECT * FROM digest_revisions WHERE digest_id = ? AND rev = ?').get(id, rev);

function index(db, id, body) {
    db.prepare('DELETE FROM digest_search WHERE rowid = ?').run(id);
    db.prepare('INSERT INTO digest_search (rowid, body) VALUES (?, ?)').run(id, body);
}

// [[wikilinks]] in a digest work as in notes: each resolved target gets a link from the digest (domain 'digests', id
// kind/period) with rel 'mentions'. Only those rows are managed here; other rels (such as 'covers') are never touched.
const ref = (kind, period) => ({ domain: 'digests', id: `${kind}/${period}` });
const sync = (db, kind, period, body, actor, visible) => wikiresolve.syncMentions(db, ref(kind, period), body, actor, { visible: visible || null });

function shape(d, r, revisions) {
    return {
        kind: d.kind,
        period: d.period,
        rev: r.rev,
        body: r.body,
        source: r.source,
        actor: r.actor,
        model: r.model,
        note: r.note,
        meta: r.meta ? JSON.parse(r.meta) : null,
        revisedAt: r.at,
        createdAt: d.created_at,
        revisions,
    };
}

function addRevision(db, d, { body, source, actor, model, note, meta, at: when }) {
    const rev = d.current_rev + 1;
    const at = when || new Date().toISOString();
    db.prepare('INSERT INTO digest_revisions (digest_id, rev, body, source, actor, model, note, meta, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(d.id, rev, body, source, actor, model || null, note || null, meta, at);
    db.prepare('UPDATE digests SET current_rev = ?, updated_at = ? WHERE id = ?').run(rev, at, d.id);
    index(db, d.id, body);
    return rev;
}

// The nightly job and the importer. Safe to repeat. A revision made by a human is never replaced by
// generated text unless force is set.
// `at` backdates an imported file to when it was originally written; it is ignored for any other source.
function put(db, kind, period, { body, source = 'generated', actor, model, meta, force = false, at: given }, { visible = null } = {}) {
    check(kind, period);
    if (!SOURCES.has(source)) throw new DigestError(400, 'bad_source', 'source must be generated or import.');
    const text = cleanBody(body);
    const metaJson = cleanMeta(meta);
    const stamp = source === 'import' && given && !Number.isNaN(Date.parse(given)) ? new Date(given).toISOString() : null;

    return db.transaction(() => {
        const existing = row(db, kind, period);
        if (!existing) {
            const at = stamp || new Date().toISOString();
            const id = Number(db.prepare('INSERT INTO digests (kind, period, current_rev, created_at, updated_at) VALUES (?, ?, 1, ?, ?)')
                .run(kind, period, at, at).lastInsertRowid);
            db.prepare('INSERT INTO digest_revisions (digest_id, rev, body, source, actor, model, note, meta, at) VALUES (?, 1, ?, ?, ?, ?, NULL, ?, ?)')
                .run(id, text, source, actor, model || null, metaJson, at);
            index(db, id, text);
            sync(db, kind, period, text, actor, visible);
            return { status: 'created', rev: 1 };
        }
        const current = revision(db, existing.id, existing.current_rev);
        if (current.body === text) { sync(db, kind, period, text, actor, visible); return { status: 'unchanged', rev: current.rev }; }
        if (HUMAN.has(current.source) && !force) {
            throw new DigestError(409, 'edited', `The ${kind} digest for ${period} has been edited by hand. Send force to replace it.`);
        }
        const rev = addRevision(db, existing, { body: text, source, actor, model, meta: metaJson, at: stamp });
        sync(db, kind, period, text, actor, visible);
        return { status: 'updated', rev };
    })();
}

// A human edit.
function edit(db, kind, period, { body, actor, note }, { visible = null } = {}) {
    check(kind, period);
    const text = cleanBody(body);
    return db.transaction(() => {
        const d = row(db, kind, period);
        if (!d) throw new DigestError(404, 'not_found', `No ${kind} digest for ${period}.`);
        const current = revision(db, d.id, d.current_rev);
        sync(db, kind, period, text, actor, visible);
        if (current.body === text) return { status: 'unchanged', rev: current.rev };
        return { status: 'updated', rev: addRevision(db, d, { body: text, source: 'edit', actor, note: note ? String(note).slice(0, 200) : null }) };
    })();
}

function restore(db, kind, period, rev, actor, { visible = null } = {}) {
    check(kind, period);
    return db.transaction(() => {
        const d = row(db, kind, period);
        if (!d) throw new DigestError(404, 'not_found', `No ${kind} digest for ${period}.`);
        const old = revision(db, d.id, Number(rev));
        if (!old) throw new DigestError(404, 'no_revision', `Revision ${rev} does not exist.`);
        const current = revision(db, d.id, d.current_rev);
        sync(db, kind, period, old.body, actor, visible);
        if (current.body === old.body) return { status: 'unchanged', rev: current.rev };
        return { status: 'updated', rev: addRevision(db, d, { body: old.body, source: 'restore', actor, note: `Restored revision ${old.rev}` }) };
    })();
}

// One digest. `wikilinks` says how each [[target]] in the shown revision resolves now (left out with wikilinks: false).
function get(db, kind, period, { rev, visible = null, wikilinks = true } = {}) {
    check(kind, period);
    const d = row(db, kind, period);
    if (!d) throw new DigestError(404, 'not_found', `No ${kind} digest for ${period}.`);
    const wanted = rev == null || rev === '' ? d.current_rev : Number(rev);
    const r = revision(db, d.id, wanted);
    if (!r) throw new DigestError(404, 'no_revision', `Revision ${rev} does not exist.`);
    const out = shape(d, r, d.current_rev);
    if (wikilinks) out.wikilinks = wikiresolve.resolveBody(db, r.body, { self: ref(kind, period), visible });
    return out;
}

// For the editor: how do these typed targets resolve right now? -> same shape as get().wikilinks.
function resolveTargets(db, kind, period, targets, { visible = null } = {}) {
    check(kind, period);
    return wikiresolve.resolveTargets(db, targets, { self: ref(kind, period), visible });
}

function latest(db, kind) {
    check(kind, kind === 'daily' ? '2000-01-01' : '2000-W01');
    const d = db.prepare('SELECT * FROM digests WHERE kind = ? ORDER BY period DESC LIMIT 1').get(kind);
    if (!d) throw new DigestError(404, 'not_found', `There is no ${kind} digest yet.`);
    return shape(d, revision(db, d.id, d.current_rev), d.current_rev);
}

function revisions(db, kind, period) {
    check(kind, period);
    const d = row(db, kind, period);
    if (!d) throw new DigestError(404, 'not_found', `No ${kind} digest for ${period}.`);
    return db.prepare('SELECT rev, source, actor, model, note, at, length(body) AS chars FROM digest_revisions WHERE digest_id = ? ORDER BY rev DESC').all(d.id)
        .map((r) => ({ ...r, current: r.rev === d.current_rev }));
}

// Newest first. Without a body, so lists stay small.
function list(db, { kind, from, to, limit = 50, offset = 0, preview = false } = {}) {
    const where = [];
    const args = [];
    if (kind) { check(kind, kind === 'daily' ? '2000-01-01' : '2000-W01'); where.push('d.kind = ?'); args.push(kind); }
    if (from) { where.push('d.period >= ?'); args.push(String(from)); }
    if (to) { where.push('d.period <= ?'); args.push(String(to)); }
    const n = clampLimit(limit, 50, 500);
    const o = clampOffset(offset);
    const sql = `SELECT d.kind, d.period, d.current_rev AS rev, r.source, r.actor, r.model, r.meta, r.at AS revisedAt, length(r.body) AS chars${preview ? ', substr(r.body, 1, 800) AS head' : ''}
                 FROM digests d JOIN digest_revisions r ON r.digest_id = d.id AND r.rev = d.current_rev
                 ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY d.period DESC, d.kind LIMIT ? OFFSET ?`;
    const rows = db.prepare(sql).all(...args, n, o).map((r) => ({ ...r, meta: r.meta ? JSON.parse(r.meta) : null }));
    if (!preview) return rows;
    const linked = db.prepare("SELECT COUNT(*) AS n FROM links WHERE (from_domain = 'digests' AND from_id = ?) OR (to_domain = 'digests' AND to_id = ?)");
    return rows.map(({ head, ...r }) => ({ ...r, preview: previewOf(head), links: linked.get(`${r.kind}/${r.period}`, `${r.kind}/${r.period}`).n }));
}

// The first lines of a digest as plain text: headings and markdown marks left out.
function previewOf(body) {
    return String(body || '').split('\n').filter((l) => !/^\s*#/.test(l)).join(' ')
        .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`>]/g, '')
        .replace(/(^|\s)[-+] /g, '$1').replace(/\s+/g, ' ').trim().slice(0, 220);
}

// The newest `count` digests of a kind with their text, for agents and the weekly review.
function recent(db, kind, count = 7) {
    const items = list(db, { kind, limit: clampLimit(count, 7, 31) });
    return items.map((i) => get(db, i.kind, i.period, { wikilinks: false }));
}

// Every digest of a kind in [from, to] with its text, oldest first.
function range(db, kind, from, to) {
    return list(db, { kind, from, to, limit: 500 }).reverse().map((i) => get(db, i.kind, i.period, { wikilinks: false }));
}

function search(db, q, { kind, limit = 20 } = {}) {
    const terms = String(q || '').match(/[\p{L}\p{N}]+/gu) || [];
    if (terms.length === 0) throw new DigestError(400, 'bad_query', 'Give at least one word to search for.');
    const match = terms.map((t) => `"${t}"`).join(' ');
    const n = clampLimit(limit, 20, 100);
    const sql = `SELECT d.kind, d.period, snippet(digest_search, 0, '[', ']', '…', 14) AS snippet
                 FROM digest_search JOIN digests d ON d.id = digest_search.rowid
                 WHERE digest_search MATCH ? ${kind ? 'AND d.kind = ?' : ''} ORDER BY rank LIMIT ?`;
    return db.prepare(sql).all(...(kind ? [match, kind, n] : [match, n]));
}

function stats(db) {
    const total = db.prepare('SELECT COUNT(*) AS n FROM digests').get().n;
    const last = db.prepare('SELECT MAX(updated_at) AS at FROM digests').get().at;
    return { records: total, label: total === 1 ? 'digest' : 'digests', lastChange: last };
}

// The first and last period of a kind and how many there are (the dashboard calendar uses it to tell
// "missing" days from days before digests began).
function bounds(db, kind) {
    check(kind, kind === 'daily' ? '2000-01-01' : '2000-W01');
    const r = db.prepare('SELECT MIN(period) AS first, MAX(period) AS last, COUNT(*) AS count FROM digests WHERE kind = ?').get(kind);
    return { first: r.first || null, last: r.last || null, count: r.count };
}

/* ---------- permanent delete (admin only: never on /hub or MCP) ---------- */

// One day's (or week's) digest with all its revisions and its search row. The nightly job does not recreate a past day.
function removalPreview(db, kind, period) {
    check(kind, period);
    const d = row(db, kind, period);
    if (!d) throw new DigestError(404, 'not_found', `No ${kind} digest for ${period}.`);
    return { id: d.id, kind, period, label: `${kind} ${period}`, counts: { revisions: count(db, 'SELECT COUNT(*) AS n FROM digest_revisions WHERE digest_id = ?', d.id) } };
}

function remove(db, kind, period, input) {
    if (!input || input.confirm !== true) throw new DigestError(400, 'confirm_required', 'Send confirm: true to delete permanently.');
    return db.transaction(() => {
        const pre = removalPreview(db, kind, period);
        db.prepare('DELETE FROM digest_search WHERE rowid = ?').run(pre.id);
        db.prepare('DELETE FROM digests WHERE id = ?').run(pre.id);
        db.prepare("DELETE FROM links WHERE from_domain = 'digests' AND from_id = ? AND rel = 'mentions'").run(`${kind}/${period}`);
        return { status: 'deleted', ...pre };
    })();
}

// kind, period and the revision count: never the text.
const removedAuditDetail = (r) => ({ kind: r.kind, period: r.period, ...r.counts });

module.exports = { removalPreview, remove, removedAuditDetail, DigestError, put, edit, restore, get, resolveTargets, latest, revisions, list, recent, range, search, stats, bounds, PERIOD_RE };
