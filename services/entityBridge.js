// Entity bridge (stage 7a): every project record (services/projects.js) stands for one project-kind entity (projects.entity_id,
// migration 030), so a person writing [[DataEcho]] and a record called DataEcho are the same thing to the graph and to search.
//
// LINKING (plan -> apply): a record matches the project-kind entities whose name or alias equals its title or its slug (any
// case). One match is linked; none creates a project entity (name = title, alias = slug; a title another new entity already
// took becomes "Title (slug)"); several matches, or a match another record owns, or two records after the same entity, are
// reported as ambiguous and left alone. Never two records on one entity (unique index), never a guess.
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
const NAME_MAX = 120;

/* ---------- linking records to project entities ---------- */

function plan(db) {
    const ents = db.prepare("SELECT id, name, aliases FROM entities WHERE kind = 'project' ORDER BY id").all()
        .map((e) => ({ id: e.id, name: e.name, keys: [e.name, ...entitiesAliases(e.aliases)].map(lc) }));
    const byKey = new Map();
    for (const e of ents) for (const k of new Set(e.keys)) (byKey.get(k) || byKey.set(k, []).get(k)).push(e.id);
    const owner = new Map(db.prepare('SELECT entity_id, slug FROM projects WHERE entity_id IS NOT NULL').all().map((r) => [r.entity_id, r.slug]));
    const records = db.prepare('SELECT id, slug, title, entity_id FROM projects ORDER BY id').all();
    const out = { already: [], link: [], create: [], ambiguous: [] };
    const claims = new Map(); // entity id -> records that would take it
    const decisions = [];
    for (const p of records) {
        if (p.entity_id != null) { out.already.push({ slug: p.slug, entity_id: p.entity_id }); continue; }
        const ids = [...new Set([...(byKey.get(lc(p.title)) || []), ...(byKey.get(lc(p.slug)) || [])])];
        const free = ids.filter((id) => !owner.has(id));
        if (ids.length === 0) decisions.push({ p, kind: 'create' });
        else if (ids.length > 1 || free.length !== 1) {
            decisions.push({ p, kind: 'ambiguous', candidates: ids, reason: ids.length > 1 ? 'several entities match' : `the entity belongs to record ${owner.get(ids[0])}` });
        } else {
            decisions.push({ p, kind: 'link', entity_id: free[0] });
            (claims.get(free[0]) || claims.set(free[0], []).get(free[0])).push(p.slug);
        }
    }
    const taken = new Set(ents.map((e) => lc(e.name)));
    for (const d of decisions) {
        const { p } = d;
        if (d.kind === 'link' && claims.get(d.entity_id).length > 1) {
            out.ambiguous.push({ slug: p.slug, title: p.title, candidates: [d.entity_id], reason: `records ${claims.get(d.entity_id).join(', ')} all match the same entity` });
        } else if (d.kind === 'link') {
            out.link.push({ slug: p.slug, title: p.title, entity_id: d.entity_id });
        } else if (d.kind === 'ambiguous') {
            out.ambiguous.push({ slug: p.slug, title: p.title, candidates: d.candidates, reason: d.reason });
        } else {
            let name = p.title.slice(0, NAME_MAX);
            if (taken.has(lc(name))) name = `${p.title.slice(0, NAME_MAX - p.slug.length - 3)} (${p.slug})`;
            taken.add(lc(name));
            out.create.push({ slug: p.slug, title: p.title, name });
        }
    }
    return out;
}

function entitiesAliases(v) { try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (e) { return []; } }

// Writes the plan (dry-run is `plan`). `only` (a slug) restricts it to one record, as a new project needs. Returns counts and lists.
function linkProjects(db, actor, { only } = {}) {
    return db.transaction(() => {
        const pl = plan(db);
        const mine = (r) => !only || lc(r.slug) === lc(only);
        const set = db.prepare('UPDATE projects SET entity_id = ? WHERE slug = ? COLLATE NOCASE AND entity_id IS NULL');
        const linked = [];
        for (const r of pl.link.filter(mine)) { set.run(r.entity_id, r.slug); linked.push({ slug: r.slug, entity_id: r.entity_id }); }
        const created = [];
        for (const r of pl.create.filter(mine)) {
            const id = entities.create(db, { kind: 'project', name: r.name, aliases: [r.slug] }, actor).id;
            set.run(id, r.slug);
            created.push({ slug: r.slug, entity_id: id });
        }
        return { already: pl.already.length, linked, created, ambiguous: pl.ambiguous.filter(mine) };
    })();
}

const linkedAuditDetail = (r) => ({ linked: r.linked.length, created: r.created.length, ambiguous: r.ambiguous.length, already: r.already });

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

module.exports = { BridgeError, plan, linkProjects, linkedAuditDetail, recordOf, entityOf, mergePreview, merge, mergeAuditDetail, REFUSALS };
