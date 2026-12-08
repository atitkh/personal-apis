// Old entity ids -> records (migration 038). Papers and projects no longer have mirror entities: scripts/name-index-apply.js
// moved each one into its record and filed old id -> (domain, record row). A stored entities:N keeps working through here.
// A live entity always wins (ids are never reused, so in practice they never both exist).
const RECORD_TABLES = { papers: 'papers', projects: 'projects' };

// The record an old entity id now is ({ domain, id: slug }), or null.
function target(db, entityId) {
    if (!/^\d+$/.test(String(entityId == null ? '' : entityId).trim())) return null;
    const id = Number(entityId);
    let r;
    try { r = db.prepare('SELECT domain, record_rowid FROM entity_redirects WHERE entity_id = ?').get(id); } catch (e) { return null; }
    if (!r || !RECORD_TABLES[r.domain]) return null;
    if (db.prepare('SELECT 1 FROM entities WHERE id = ?').get(id)) return null;
    const rec = db.prepare(`SELECT slug FROM ${RECORD_TABLES[r.domain]} WHERE id = ?`).get(r.record_rowid);
    return rec ? { domain: r.domain, id: rec.slug } : null;
}

// (domain, id) with a moved entity replaced by its record; anything else as given.
function canon(db, domain, id) {
    if (domain === 'entities') {
        const t = target(db, id);
        if (t) return [t.domain, t.id];
    }
    return [domain, String(id)];
}

module.exports = { target, canon };
