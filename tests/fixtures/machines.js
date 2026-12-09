// Invented machines for tests: a project location or deployment host has to be one of them (migration 040: machines are their own
// domain, services/machines.js).
const machines = require('../../services/machines');

// seedMachines(conn, ['builder', 'docker1']) files each as a device (a name can carry its kind: 'tailnet:network') unless it exists.
// `extra[name]` adds aliases, description or fields. Returns { name: machine id }.
function seedMachines(conn, names, extra = {}) {
    const ids = {};
    for (const raw of names) {
        const [name, kind] = raw.includes(':') ? raw.split(':') : [raw, 'device'];
        const row = conn.prepare('SELECT id FROM machines WHERE kind = ? AND name = ? COLLATE NOCASE').get(kind, name);
        const more = { ...(extra[name] || {}) };
        if ('notes' in more) { more.description = more.notes; delete more.notes; }
        ids[name] = row ? row.id : machines.create(conn, { kind, name, ...more }, 'test').id;
    }
    return ids;
}

module.exports = { seedMachines };
