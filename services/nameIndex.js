// The shared name index: which records go by a name. Derived from the registry's `names` hooks into name_index and
// rebuilt lazily when a source table changed (migration 036). resolve() returns ALL matches and never picks one.
// Nothing resolves through it yet (stage S1).
const { REGISTRY } = require('./domains');

const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();

// Empties and refills the index in one transaction. -> { records, names }
function rebuild(db) {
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

// Every record called `name` (name or alias, any case) -> [{ domain, id, name (the matched text), isAlias, kindLabel }].
// `visible` is the domains the caller can read (null = all); `kinds` keeps only those kind labels.
function resolve(db, name, { kinds = null, visible = null } = {}) {
    const n = norm(name);
    if (!n) return [];
    refresh(db);
    return db.prepare(`SELECT domain, record_id, name, is_alias, kind_label FROM name_index WHERE name_norm = ?
        ORDER BY domain, CAST(record_id AS INTEGER)`).all(n)
        .filter((r) => (!visible || visible.includes(r.domain)) && (!kinds || kinds.includes(r.kind_label)))
        .map((r) => ({ domain: r.domain, id: r.record_id, name: r.name, isAlias: !!r.is_alias, kindLabel: r.kind_label }));
}

module.exports = { rebuild, resolve, norm };
