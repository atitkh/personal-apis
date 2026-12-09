// A paper or project mirror entity made the way the hub did before name index S4b (new records no longer get one). Tests of
// code that must keep working while old mirrors are still in a database, and of scripts/name-index-apply.js, use it.
const entities = require('../../services/entities');

function legacyMirror(conn, domain, slug, { name, aliases } = {}) {
    const rec = conn.prepare(`SELECT id, slug, title FROM ${domain} WHERE slug = ?`).get(slug);
    const kind = domain === 'papers' ? 'paper' : 'project';
    const id = entities.create(conn, { kind, name: name || rec.title, aliases: aliases || [rec.slug] }, 'test').id;
    conn.prepare(`UPDATE ${domain} SET entity_id = ? WHERE id = ?`).run(id, rec.id);
    return id;
}

module.exports = { legacyMirror };

// A device or network entity and its machine the way a database has them right after migration 040 and before
// scripts/machines-apply.js: the machine has the entity's id and keeps it in entity_id. Returns the id (both).
function legacyMachine(conn, name, { kind = 'device', aliases = [], notes = null } = {}) {
    const at = '2026-01-01T00:00:00.000Z';
    const id = Number(conn.prepare(`INSERT INTO entities (kind, name, aliases, notes, current_rev, created_at, updated_at, updated_by)
        VALUES (?, ?, ?, ?, 1, ?, ?, 'test')`).run(kind, name, JSON.stringify(aliases), notes, at, at).lastInsertRowid);
    conn.prepare(`INSERT INTO entity_revisions (entity_id, rev, snapshot, source, actor, note, at) VALUES (?, 1, ?, 'create', 'test', NULL, ?)`)
        .run(id, JSON.stringify({ kind, name, aliases, notes }), at);
    conn.prepare(`INSERT INTO machines (id, entity_id, name, aliases, kind, description, current_rev, created_at, updated_at, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 'entity')`).run(id, id, name, JSON.stringify(aliases), kind, notes, at, at);
    conn.prepare(`INSERT INTO machine_revisions (machine_id, rev, snapshot, source, actor, note, at) VALUES (?, 1, '{}', 'create', 'entity', NULL, ?)`).run(id, at);
    require('../../services/machines').fillSlugs(conn);
    return id;
}

module.exports.legacyMachine = legacyMachine;
