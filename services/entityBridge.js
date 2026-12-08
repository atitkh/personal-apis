// Entity bridge (stage 7a): every project record (services/projects.js) stands for one project-kind entity (projects.entity_id,
// migration 030), so a person writing [[DataEcho]] and a record called DataEcho are the same thing to the graph and to search.
//
// LINKING records to project entities is gone (name index S4b): new projects and papers get no mirror entity, and
// scripts/name-index-apply.js moves the old mirrors into their records (old ids resolve through entity_redirects).
//
// MERGE (admin only, preview -> apply): entity B is folded into entity A. B's links move to A (a link A already has is
// dropped as a duplicate, a link between A and B disappears), B's name and aliases become aliases of A (so [[wikilinks]] to
// the old names still resolve), A gets a `merge` revision, B's last state and all its revisions are kept in entity_merges, a
// project record on B moves to A (refused when both have one), suggestions pointing at B point at A, then B is deleted.
// PRIVACY: names are content. Audit rows and errors carry ids and counts, never a name; only the preview shown at the
// dashboard (and the report of the admin script) has labels.
const entities = require('./entities');
const { HubError } = require('./errors');
const { toId } = require('./lib/validate');

class BridgeError extends HubError {
    constructor(status, code, message, extra) {
        super(status, code, message);
        if (extra) this.extra = extra;
    }
}
const bad = (code, message, status = 400, extra) => new BridgeError(status, code, message, extra);

const lc = (s) => String(s == null ? '' : s).toLowerCase();

function entitiesAliases(v) { try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (e) { return []; } }


// The project record behind an entity, or null; and the entity behind a record.
const recordOf = (db, entityId) => db.prepare('SELECT id, slug, title FROM projects WHERE entity_id = ?').get(entityId) || null;
const entityOf = (db, slug) => db.prepare('SELECT e.id, e.name, e.kind FROM projects p JOIN entities e ON e.id = p.entity_id WHERE p.slug = ? COLLATE NOCASE').get(slug) || null;

/* ---------- merge ---------- */

const MERGE_KINDS_REFUSED = ['device', 'network']; // project hosts store these ids inside JSON; a merge would orphan them
const ALIAS_MAX = entities.ALIAS_MAX;

function needEntity(db, id, which) {
    const row = toId(id) && db.prepare('SELECT * FROM entities WHERE id = ?').get(toId(id));
    if (!row) throw bad('not_found', `There is no ${which} entity ${String(id).slice(0, 20)}.`, 404);
    return row;
}

// What happens to every link of the entity being merged away: move (re-pointed at the target), dedupe (the target already
// has it) or drop (it joined the two entities, or would point at itself).
function planLinks(db, fromId, intoId) {
    const f = String(fromId);
    const t = String(intoId);
    const touching = db.prepare(`SELECT * FROM links WHERE (from_domain = 'entities' AND from_id = ?) OR (to_domain = 'entities' AND to_id = ?) ORDER BY id`).all(f, f);
    const mine = new Set(touching.map((r) => r.id));
    const key = (r) => [r.from_domain, r.from_id, r.to_domain, r.to_id, r.rel].join('\u0001');
    const have = new Set(db.prepare('SELECT * FROM links').all().filter((r) => !mine.has(r.id)).map(key));
    const ops = [];
    for (const r of touching) {
        const n = { ...r };
        if (r.from_domain === 'entities' && r.from_id === f) n.from_id = t;
        if (r.to_domain === 'entities' && r.to_id === f) n.to_id = t;
        if (n.from_domain === n.to_domain && n.from_id === n.to_id) { ops.push({ id: r.id, action: 'drop' }); continue; }
        if (have.has(key(n))) { ops.push({ id: r.id, action: 'dedupe' }); continue; }
        have.add(key(n));
        ops.push({ id: r.id, action: 'move', from_id: n.from_id, to_id: n.to_id });
    }
    return ops;
}

function mergedAliases(from, into) {
    const names = [from.name, ...entitiesAliases(from.aliases)];
    const out = entitiesAliases(into.aliases);
    const added = [];
    for (const n of names) {
        if (lc(n) === lc(into.name) || out.some((a) => lc(a) === lc(n))) continue;
        out.push(n);
        added.push(n);
    }
    return { aliases: out, added };
}

// Nothing is written. `blockers` lists codes that make apply refuse. Labels are for the person at the dashboard only.
function mergePreview(db, fromId, intoId) {
    const from = needEntity(db, fromId, 'merged');
    const into = needEntity(db, intoId, 'target');
    const blockers = [];
    if (from.id === into.id) blockers.push('same_entity');
    if (from.kind !== into.kind) blockers.push('kind_mismatch');
    if (MERGE_KINDS_REFUSED.includes(from.kind) || MERGE_KINDS_REFUSED.includes(into.kind)) blockers.push('machine_kind');
    const rf = recordOf(db, from.id);
    const rt = recordOf(db, into.id);
    if (rf && rt && from.id !== into.id) blockers.push('both_have_records');
    const ops = from.id === into.id ? [] : planLinks(db, from.id, into.id);
    const al = mergedAliases(from, into);
    if (al.aliases.length > ALIAS_MAX) blockers.push('too_many_aliases');
    const n = (a) => ops.filter((o) => o.action === a).length;
    const before = db.prepare(`SELECT COUNT(*) AS n FROM links WHERE (from_domain = 'entities' AND from_id = ?) OR (to_domain = 'entities' AND to_id = ?)`).get(String(into.id), String(into.id)).n;
    return {
        from: { id: from.id, kind: from.kind, label: from.name, rev: from.current_rev },
        into: { id: into.id, kind: into.kind, label: into.name, rev: into.current_rev },
        links: { total: ops.length, moved: n('move'), deduped: n('dedupe'), dropped: n('drop'), target_before: before, target_after: before - n('drop') + n('move') },
        aliases_added: al.added,
        revisions_kept: db.prepare('SELECT COUNT(*) AS n FROM entity_revisions WHERE entity_id = ?').get(from.id).n,
        project_record: { from: rf ? rf.slug : null, into: rt ? rt.slug : null, moves: Boolean(rf && !rt) },
        blockers,
    };
}

const REFUSALS = {
    same_entity: 'An entity cannot be merged into itself.',
    kind_mismatch: 'Both entities must be the same kind.',
    machine_kind: 'Devices and networks are the machine registry (project hosts point at them) and cannot be merged.',
    both_have_records: 'Both entities have a project record; one record per entity. Merge or remove one of the records first.',
    too_many_aliases: `The target would have more than ${ALIAS_MAX} aliases.`,
};

function merge(db, fromId, intoId, actor, { confirm } = {}) {
    if (confirm !== true) throw bad('confirm_required', 'Merging is permanent. Send confirm: true to apply.');
    return db.transaction(() => {
        const pre = mergePreview(db, fromId, intoId);
        if (pre.blockers.length) throw bad('merge_blocked', REFUSALS[pre.blockers[0]], 409, { blockers: pre.blockers });
        const from = db.prepare('SELECT * FROM entities WHERE id = ?').get(pre.from.id);
        const into = db.prepare('SELECT * FROM entities WHERE id = ?').get(pre.into.id);
        const ops = planLinks(db, from.id, into.id);
        const mv = db.prepare('UPDATE links SET from_id = ?, to_id = ? WHERE id = ?');
        const del = db.prepare('DELETE FROM links WHERE id = ?');
        for (const o of ops) { if (o.action === 'move') mv.run(o.from_id, o.to_id, o.id); else del.run(o.id); }
        const al = mergedAliases(from, into);
        db.prepare('UPDATE entities SET aliases = ? WHERE id = ?').run(JSON.stringify(al.aliases), into.id);
        const rev = entities.commit(db, into.id, { source: 'merge', actor, note: `Merged entity ${from.id} (${pre.links.moved} links moved, ${pre.links.deduped} duplicates)` });
        const revisions = db.prepare('SELECT rev, snapshot, source, actor, note, at FROM entity_revisions WHERE entity_id = ? ORDER BY rev').all(from.id);
        db.prepare(`INSERT INTO entity_merges (from_id, into_id, from_snapshot, from_revisions, links_moved, links_deduped, links_dropped, actor, at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(from.id, into.id,
            JSON.stringify({ kind: from.kind, name: from.name, aliases: entitiesAliases(from.aliases), notes: from.notes, rev: from.current_rev, created_at: from.created_at }),
            JSON.stringify(revisions), pre.links.moved, pre.links.deduped, pre.links.dropped, String(actor || 'unknown'), new Date().toISOString());
        if (pre.project_record.moves) db.prepare('UPDATE projects SET entity_id = ? WHERE entity_id = ?').run(into.id, from.id);
        db.prepare('UPDATE entity_suggestions SET resolved_entity_id = ? WHERE resolved_entity_id = ?').run(into.id, from.id);
        db.prepare('DELETE FROM entities WHERE id = ?').run(from.id);
        return {
            status: 'merged', id: into.id, kind: into.kind, rev, from_id: from.id, label: into.name,
            counts: { links_moved: pre.links.moved, links_deduped: pre.links.deduped, links_dropped: pre.links.dropped,
                aliases_added: al.added.length, revisions_kept: revisions.length, record_moved: pre.project_record.moves ? 1 : 0 },
        };
    })();
}

const mergeAuditDetail = (r) => ({ from_id: r.from_id, into_id: r.id, kind: r.kind, rev: r.rev, ...r.counts });

module.exports = { BridgeError, recordOf, entityOf, mergePreview, merge, mergeAuditDetail, REFUSALS };
