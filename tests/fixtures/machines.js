// Invented device and network entities for tests: a project location or deployment host has to be one of them.
const entities = require('../../services/entities');

// seedMachines(conn, ['builder', 'docker1']) files each as a device (a name can carry its kind: 'tailnet:network') unless it exists.
function seedMachines(conn, names, extra = {}) {
    const ids = {};
    for (const raw of names) {
        const [name, kind] = raw.includes(':') ? raw.split(':') : [raw, 'device'];
        const row = conn.prepare('SELECT id FROM entities WHERE kind = ? AND name = ? COLLATE NOCASE').get(kind, name);
        ids[name] = row ? row.id : entities.create(conn, { kind, name, ...(extra[name] || {}) }, 'test').id;
    }
    return ids;
}

module.exports = { seedMachines };
