#!/usr/bin/env node
// Work episodes: ONE per project per local day. Folds the older "Working on X" episodes (one per work stretch, some per repo)
// into the earliest one of each (project, day), moves their links to it, then links each project's day digest to the project
// (digests -worked-on-> entities). Dry run by default (writes nothing); --apply writes, after a backup copy.
// Run inside the container so it uses the same database file as the server:
//   docker exec personal-hub node scripts/merge-work-episodes.js            (report only)
//   docker exec personal-hub node scripts/merge-work-episodes.js --apply
// Options: --apply, --db <hub.db> (default: the server's file), --no-backup (apply without the pre-delete copy), --quiet (totals only).
// Idempotent: a second --apply merges and links nothing. Names are printed here (this is the operator's console), never audited.
// The episodes that go are deleted for good (their revisions too); their raw observation lines stay and move to the survivor.
const db = require('../db');
const work = require('../services/workEpisodes');
const backup = require('../services/backup');
const audit = require('../services/audit');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const n = (conn, sql) => conn.prepare(sql).get().n;
const counts = (conn) => ({
    work_episodes: n(conn, "SELECT COUNT(*) AS n FROM lifelog_episodes WHERE kind = 'work' AND status = 'active'"),
    episodes: n(conn, 'SELECT COUNT(*) AS n FROM lifelog_episodes'),
    links: n(conn, 'SELECT COUNT(*) AS n FROM links'),
    worked_on_links: n(conn, "SELECT COUNT(*) AS n FROM links WHERE rel = 'worked-on'"),
});
const ACTOR = 'merge-work-episodes-script';

async function main() {
    const conn = value('--db') ? db.open(value('--db')) : db.get();
    const apply = flag('--apply');
    const quiet = flag('--quiet');
    console.log(`${apply ? 'APPLY' : 'DRY RUN'}  before: ${JSON.stringify(counts(conn))}`);
    const p = work.plan(conn);
    const todo = p.groups.filter((g) => g.episodes.length > 1);
    if (apply && todo.length && !flag('--no-backup')) console.log(`backup: ${await backup.snapshotBeforeDelete(conn)}`);

    const per = new Map();   // entity name -> { before, after }
    const tot = { groups: todo.length, removed: 0, moved: 0, deduped: 0, observations: 0 };
    for (const g of p.groups) { const e = per.get(g.entity.name) || { days: 0, before: 0 }; e.days += 1; e.before += g.episodes.length; per.set(g.entity.name, e); }
    for (const g of todo) {
        const r = work.merge(conn, g, ACTOR, { dry: !apply });
        tot.removed += r.removed; tot.moved += r.moved; tot.deduped += r.deduped; tot.observations += r.observations;
        if (!quiet) console.log(`  ${g.entity.name} ${g.date}: ${g.episodes.length} -> 1  (links moved ${r.moved}, deduped ${r.deduped}, observation links ${r.observations})`);
    }
    if (p.unresolved.length) console.log(`${p.unresolved.length} work episode(s) name no project (no during-link, no matching entity); left alone`);
    const before = p.episodes;
    console.log(`work episodes: ${before} -> ${before - tot.removed} (${tot.groups} day/project groups merged, ${tot.removed} ${apply ? 'deleted' : 'to delete'})`);
    console.log(`links: ${tot.moved} ${apply ? 'moved' : 'to move'}, ${tot.deduped} duplicates dropped with their episode; observation links carried over ${tot.observations}`);
    for (const [name, e] of [...per].sort((a, b) => b[1].before - a[1].before).slice(0, 12)) console.log(`  ${name}: ${e.before} episodes over ${e.days} day(s) -> ${e.days}`);

    const w = work.workedOn(conn, ACTOR, { dry: !apply });
    console.log(`digest -worked-on-> project: ${w.created} ${apply ? 'created' : 'to create'}, ${w.existing} already there, ${w.noDigest} (day, project) pairs have no day digest`);
    if (apply && (tot.removed || w.created)) {
        audit.record(conn, ACTOR, 'work_episodes_merged', { groups: tot.groups, removed: tot.removed, moved: tot.moved, deduped: tot.deduped, observations: tot.observations, worked_on: w.created }, null);
    }
    console.log(`${apply ? 'after' : 'unchanged'}: ${JSON.stringify(counts(conn))}`);
    conn.close();
}

main().catch((err) => { console.error('Error:', err.message); process.exit(1); });
