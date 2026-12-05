#!/usr/bin/env node
// Name index: for every name a [[wikilink]] can resolve, count single, collapsed (mirror pair) and ambiguous matches, and
// list any whose link would be stored elsewhere than by the resolver before the index.
// Prints names, domains and ids only. The only write is the rebuild of the derived table
// (and any pending migration, as the server itself does on start).
//   docker exec personal-hub node scripts/name-index-compare.js [--rebuild-only] [--db <hub.db>]
const db = require('../db');
const nameIndex = require('../services/nameIndex');
const { walk } = require('../services/lib/wikiresolve');

const key = (m) => `${m.domain}:${m.id}`;

// Where the resolver before the index stored a plain [[name]]: the newest note of that title, else the newest entity.
function legacy(conn, n) {
    const note = conn.prepare(`SELECT id FROM notes WHERE title = ? COLLATE NOCASE AND removed_at IS NULL
        ORDER BY updated_at DESC, id DESC`).get(n);
    if (note) return `notes:${note.id}`;
    const e = conn.prepare(`SELECT id FROM entities WHERE name = @n COLLATE NOCASE
        OR EXISTS (SELECT 1 FROM json_each(aliases) WHERE value = @n COLLATE NOCASE) ORDER BY updated_at DESC, id DESC`).get({ n });
    return e ? `entities:${e.id}` : null;
}

// -> { names, same (one match), collapsed (one match, a mirror pair), differ (the link would be stored elsewhere than before),
// ambiguous (more than one match after collapsing) }; the last two list { name, today, index }.
function compare(conn) {
    nameIndex.rebuild(conn);
    const known = conn.prepare('SELECT name AS n FROM name_index').all();
    const out = { names: 0, same: 0, collapsed: 0, differ: [], ambiguous: [] };
    for (const name of new Map(known.map((r) => [nameIndex.norm(r.n), r.n])).values()) {
        // A name that cannot be written as a plain [[target]] has no resolution to compare.
        if (/[\[\]|\r\n]/.test(name)) continue;
        const before = legacy(conn, name);
        const [stored] = walk(conn, `[[${name}]]`).targets;
        const found = nameIndex.resolve(conn, name);
        if (!stored || !found.length) continue;
        out.names += 1;
        const line = { name, today: before || '-', index: found.map(key) };
        if (before && before !== key(stored)) out.differ.push(line);
        if (found.length > 1) out.ambiguous.push(line);
        else if (found[0].entityMatched) out.collapsed += 1;
        else out.same += 1;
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
        console.log(`Names: ${r.names}, same: ${r.same}, collapsed: ${r.collapsed}, differ: ${r.differ.length}, ambiguous: ${r.ambiguous.length}`);
        for (const [label, list] of [['DIFFER', r.differ], ['AMBIGUOUS', r.ambiguous]]) {
            for (const l of list) console.log(`${label} ${JSON.stringify(l.name)} today=${l.today} index=${l.index.join(',') || '-'}`);
        }
    } finally {
        conn.close();
    }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { compare };
