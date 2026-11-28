#!/usr/bin/env node
// Entity bridge (stage 7a) for an existing database: link every project record to its project entity, then fold the
// duplicate DataEcho repo entities into DataEcho. Dry run by default (writes nothing); --apply writes, after a backup copy.
// Run inside the container so it uses the same database file as the server:
//   docker exec personal-hub node scripts/entity-bridge.js            (report only)
//   docker exec personal-hub node scripts/entity-bridge.js --apply
// Options: --apply, --db <hub.db> (default: the server's file), --no-backup (apply without the pre-delete copy).
// Idempotent: a second --apply links and merges nothing. Names are printed here (this is the operator's console), never audited.
// Asyncvr_mindmap_analysis is NOT merged here: nothing in its notes or links says it is the Asymmetric VR Study's repo.
const db = require('../db');
const entities = require('../services/entities');
const bridge = require('../services/entityBridge');
const backup = require('../services/backup');
const audit = require('../services/audit');

const MERGES = [
    ['dataecho-mcp', 'DataEcho'], ['dataecho-ml', 'DataEcho'], ['eac-dataecho', 'DataEcho'], ['eac-dataecho-backend', 'DataEcho'],
];

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const n = (conn, sql) => conn.prepare(sql).get().n;
const counts = (conn) => ({
    entities: n(conn, 'SELECT COUNT(*) AS n FROM entities'),
    links: n(conn, 'SELECT COUNT(*) AS n FROM links'),
    entity_revisions: n(conn, 'SELECT COUNT(*) AS n FROM entity_revisions'),
    projects: n(conn, 'SELECT COUNT(*) AS n FROM projects'),
    projects_linked: n(conn, 'SELECT COUNT(*) AS n FROM projects WHERE entity_id IS NOT NULL'),
});
const byName = (conn, name) => conn.prepare("SELECT id FROM entities WHERE kind = 'project' AND name = ? COLLATE NOCASE").get(name);

async function main() {
    const conn = value('--db') ? db.open(value('--db')) : db.get();
    const apply = flag('--apply');
    console.log(`${apply ? 'APPLY' : 'DRY RUN'}  before: ${JSON.stringify(counts(conn))}`);
    if (apply && !flag('--no-backup')) console.log(`backup: ${await backup.snapshotBeforeDelete(conn)}`);

    const plan = bridge.plan(conn);
    console.log(`link: ${plan.already.length} already linked, ${plan.link.length} to link, ${plan.create.length} entities to create, ${plan.ambiguous.length} ambiguous`);
    for (const r of plan.link) console.log(`  link    ${r.slug} -> entity ${r.entity_id}`);
    for (const r of plan.create) console.log(`  create  ${r.slug} -> new project entity "${r.name}"`);
    for (const r of plan.ambiguous) console.log(`  AMBIGUOUS ${r.slug}: ${r.reason} (entities ${r.candidates.join(', ')}); left alone`);
    if (apply) {
        const res = bridge.linkProjects(conn, 'entity-bridge-script');
        if (res.linked.length || res.created.length) audit.record(conn, 'entity-bridge-script', 'entities_bridge_linked', bridge.linkedAuditDetail(res), null);
        console.log(`linked ${res.linked.length}, created ${res.created.length}`);
    }

    for (const [from, into] of MERGES) {
        const f = byName(conn, from);
        const t = byName(conn, into);
        if (!f) { console.log(`merge ${from} -> ${into}: ${from} not found (already merged?)`); continue; }
        if (!t) { console.log(`merge ${from} -> ${into}: target ${into} not found; skipped`); continue; }
        const pre = bridge.mergePreview(conn, f.id, t.id);
        console.log(`merge ${from} (${f.id}) -> ${into} (${t.id}): links ${JSON.stringify(pre.links)}, aliases +${pre.aliases_added.length}, revisions kept ${pre.revisions_kept}, blockers ${JSON.stringify(pre.blockers)}`);
        if (apply && !pre.blockers.length) {
            const res = bridge.merge(conn, f.id, t.id, 'entity-bridge-script', { confirm: true });
            audit.record(conn, 'entity-bridge-script', 'entity_merged', bridge.mergeAuditDetail(res), null);
            console.log(`  merged: ${JSON.stringify(res.counts)}`);
        }
    }
    console.log(`${apply ? 'after' : 'unchanged'}: ${JSON.stringify(counts(conn))}  (entity kinds: ${entities.KINDS.join(', ')})`);
    conn.close();
}

main().catch((err) => { console.error('Error:', err.message); process.exit(1); });
