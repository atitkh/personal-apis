#!/usr/bin/env node
// Name index (S1): for every name today's [[wikilink]] resolver can resolve, compare its pick with the index's matches.
// Prints names, domains and ids only. Resolves nothing differently; the only write is the rebuild of the derived table
// (and any pending migration, as the server itself does on start).
//   docker exec personal-hub node scripts/name-index-compare.js [--rebuild-only] [--db <hub.db>]
const db = require('../db');
const nameIndex = require('../services/nameIndex');
const { resolveTargets } = require('../services/lib/wikiresolve');

const key = (m) => `${m.domain}:${m.id}`;

// -> { names, same, differ: [{ name, today, index }], ambiguous: [{ name, today, index }] }
function compare(conn) {
    nameIndex.rebuild(conn);
    const known = conn.prepare(`SELECT title AS n FROM notes WHERE removed_at IS NULL
        UNION SELECT name FROM entities
        UNION SELECT j.value FROM entities, json_each(entities.aliases) j`).all();
    const out = { names: 0, same: 0, differ: [], ambiguous: [] };
    for (const name of new Map(known.map((r) => [nameIndex.norm(r.n), r.n])).values()) {
        // A name that cannot be written as a plain [[target]] has no resolution to compare.
        if (/[\[\]|\r\n]/.test(name)) continue;
        const [today] = resolveTargets(conn, [name]).resolved.filter((r) => nameIndex.norm(r.target) === nameIndex.norm(name));
        if (!today) continue;
        out.names += 1;
        const found = nameIndex.resolve(conn, name).map(key);
        const line = { name, today: key(today), index: found };
        if (found.length === 1 && found[0] === line.today) out.same += 1;
        else if (!found.includes(line.today)) out.differ.push(line);
        else out.ambiguous.push(line);
    }
    return out;
}

function main(args) {
    const i = args.indexOf('--db');
    const conn = db.open(i >= 0 ? args[i + 1] : undefined);
    try {
        if (args.includes('--rebuild-only')) {
            const r = nameIndex.rebuild(conn);
            console.log(`Rebuilt: ${r.records} records, ${r.names} names.`);
            return;
        }
        const r = compare(conn);
        console.log(`Names: ${r.names}, same: ${r.same}, differ: ${r.differ.length}, ambiguous: ${r.ambiguous.length}`);
        for (const [label, list] of [['DIFFER', r.differ], ['AMBIGUOUS', r.ambiguous]]) {
            for (const l of list) console.log(`${label} ${JSON.stringify(l.name)} today=${l.today} index=${l.index.join(',') || '-'}`);
        }
    } finally {
        conn.close();
    }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { compare };
