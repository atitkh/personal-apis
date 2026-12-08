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
