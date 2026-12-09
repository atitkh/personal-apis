// Old entity ids -> records (migration 038, 040). Papers, projects and machines no longer have mirror entities:
// scripts/name-index-apply.js and scripts/machines-apply.js moved each one into its record and filed old id -> (domain, record row).
// A stored entities:N keeps working through here. A live entity always wins (ids are never reused, so in practice they never both
// exist), except a device or network entity left over before scripts/machines-apply.js: that one already is its machine.
const RECORD_TABLES = { papers: 'papers', projects: 'projects', machines: 'machines' };
const MACHINE_KINDS = ['device', 'network'];

// The machine an old device/network entity id is (migration 040 gave every machine its entity's id; machines.entity_id keeps it).
function machineFor(db, id) {
    let m;
    try { m = db.prepare("SELECT id FROM machines WHERE entity_id = ? AND kind IN ('device', 'network')").get(id); } catch (e) { return null; }
    return m ? { domain: 'machines', id: String(m.id) } : null;
}

// The record an old entity id now is ({ domain, id: slug, or the machine id }), or null.
function target(db, entityId) {
    if (!/^\d+$/.test(String(entityId == null ? '' : entityId).trim())) return null;
    const id = Number(entityId);
    const live = db.prepare('SELECT kind FROM entities WHERE id = ?').get(id);
    if (live) return MACHINE_KINDS.includes(live.kind) ? machineFor(db, id) : null;
    let r;
    try { r = db.prepare('SELECT domain, record_rowid FROM entity_redirects WHERE entity_id = ?').get(id); } catch (e) { return null; }
    if (!r || !RECORD_TABLES[r.domain]) return machineFor(db, id);
    if (r.domain === 'machines') return db.prepare('SELECT 1 FROM machines WHERE id = ?').get(r.record_rowid) ? { domain: 'machines', id: String(r.record_rowid) } : null;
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
