// The shared name index: which records go by a name. Derived from the registry's `names` hooks into name_index and
// rebuilt lazily when a source table changed (migration 036). resolve() returns ALL matches and never picks one.
// A mirror entity (the entity_id of a paper, project or machine) is collapsed into its record.

const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();

// Empties and refills the index in one transaction. -> { records, names }
function rebuild(db) {
    const { REGISTRY } = require('./domains');
    return db.transaction(() => {
        const { version } = db.prepare('SELECT version FROM name_index_state WHERE id = 1').get();
        db.prepare('DELETE FROM name_index').run();
        // The name goes in first, so an alias equal to it (any case) is dropped.
        const add = db.prepare(`INSERT OR IGNORE INTO name_index (domain, record_id, name, name_norm, is_alias, kind_label)
            VALUES (?, ?, ?, ?, ?, ?)`);
        let records = 0;
        let names = 0;
        for (const def of Object.values(REGISTRY)) {
            if (!def.names) continue;
            for (const r of def.names(db)) {
                records += 1;
                [r.name, ...r.aliases].forEach((n, i) => {
                    if (norm(n)) names += add.run(r.domain, r.id, n.trim(), norm(n), i ? 1 : 0, r.kindLabel).changes;
                });
            }
        }
        db.prepare('UPDATE name_index_state SET built = ? WHERE id = 1').run(version);
        return { records, names };
    })();
}

function refresh(db) {
    const s = db.prepare('SELECT version, built FROM name_index_state WHERE id = 1').get();
    if (s.built !== s.version) rebuild(db);
}

// name_index holds row ids; these give the id links.js knows the record by, its title and its mirror entity.
const MIRRORED = {
    papers: 'SELECT slug AS id, title, entity_id FROM papers WHERE id = ?',
    projects: 'SELECT slug AS id, title, entity_id FROM projects WHERE id = ?',
    machines: 'SELECT m.entity_id AS id, e.name AS title, m.entity_id FROM machines m JOIN entities e ON e.id = m.entity_id WHERE m.id = ?',
};

// Every record called `name` (name or alias, any case) -> [{ domain, id (as links use it), name (the matched text), isAlias,
// kindLabel }]. A paper, project or machine with a mirror entity also has `entityId`; when that entity matched too, the two are
// one match (the record, `entityMatched: true`). `visible` is the domains the caller can read (null = all), applied before
// collapsing; `kinds` keeps only those kind labels.
function resolve(db, name, { kinds = null, visible = null } = {}) {
    const n = norm(name);
    if (!n) return [];
    refresh(db);
    const all = db.prepare(`SELECT domain, record_id, name, is_alias, kind_label FROM name_index WHERE name_norm = ?
        ORDER BY domain, CAST(record_id AS INTEGER)`).all(n)
        .filter((r) => (!visible || visible.includes(r.domain)) && (!kinds || kinds.includes(r.kind_label)))
        .map((r) => {
            const m = { domain: r.domain, id: r.record_id, name: r.name, isAlias: !!r.is_alias, kindLabel: r.kind_label };
            const rec = MIRRORED[r.domain] && db.prepare(MIRRORED[r.domain]).get(r.record_id);
            if (!rec) return m;
            return { ...m, id: String(rec.id), title: rec.title, ...(rec.entity_id != null ? { entityId: String(rec.entity_id) } : {}) };
        });
    const entityIds = new Set(all.filter((m) => m.domain === 'entities').map((m) => m.id));
    const mirrors = new Set();
    for (const m of all) {
        if (!m.entityId || !entityIds.has(m.entityId)) continue;
        m.entityMatched = true;
        mirrors.add(m.entityId);
    }
    return all.filter((m) => m.domain !== 'entities' || !mirrors.has(m.id));
}

module.exports = { rebuild, resolve, norm };
