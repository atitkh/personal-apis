#!/usr/bin/env node
// Machines S5: remove the device and network mirror entities (migration 040 made machines their own domain and gave every machine
// its entity's id, so host references, Tailscale status rows and briefing item ids already use the right number). For each device
// or network entity E and its machine M (machines.entity_id = E):
//   links on entities:E move to machines:M (a link M already has, in either direction with the same rel, is dropped as a duplicate;
//   one that would join M to itself is dropped); the entity's name and aliases that the machine lacks become machine aliases (up to
//   the limit; the rest stay in the mapping row); its notes become the description when the machine has none; suggestions accepted as
//   E point at the machine; entities merged into E get a mapping row too; E's embedding is dropped (the machine has its own); the
//   machine gets one revision (source import) that records its naming as it is now; old id -> machine is filed in entity_redirects
//   with the entity's last state and its revisions; then E is removed.
// Webhooks with a domain filter that has entities but not machines get machines added, so the offline alerts (now in the machines
// briefing hook, same item ids) keep reaching them. API keys and OAuth grants are only REPORTED (ids and scope names): a key that
// could read entities but not machines saw machine names as entities and sees none after this; --grant-machines-read adds
// machines:read to those (it also shows the specs, hosts and access notes, so it is a decision, not a default).
// Everything runs in ONE transaction; the invariants are checked before commit and any failure rolls it all back.
// Dry run by default: the same work is done and checked, then rolled back. Idempotent: a second --apply finds no mirror.
// Needs migration 040 (start the updated hub once, or db.open, before running it). Prints counts and ids only, never content.
//   node scripts/machines-apply.js --db <hub.db> [--apply] [--grant-machines-read] [--actor name]
const Database = require('better-sqlite3');
const { pendingMigrations } = require('../db');

const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const file = value('--db');
const APPLY = args.includes('--apply');
const GRANT = args.includes('--grant-machines-read');
const ACTOR = value('--actor') || 'machines-apply';
if (!file) { console.error('usage: node scripts/machines-apply.js --db <hub.db> [--apply] [--grant-machines-read]'); process.exit(2); }

const conn = new Database(file, { fileMustExist: true });
conn.pragma('foreign_keys = ON');
conn.pragma('busy_timeout = 5000');
const pending = pendingMigrations(conn);
if (pending === null || pending.length) { console.error(`refused: migrations not applied (${pending ? pending.join(', ') : 'no migration table'}). Start the updated hub once first.`); process.exit(2); }

const entities = require('../services/entities');
const machines = require('../services/machines');
const audit = require('../services/audit');
const { commitRevision } = require('../services/lib/revisions');

const all = (sql, ...a) => conn.prepare(sql).all(...a);
const one = (sql, ...a) => conn.prepare(sql).get(...a);
const n = (sql, ...a) => conn.prepare(sql).pluck().get(...a);
const lc = (s) => String(s == null ? '' : s).toLowerCase();
const list = (v) => { try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const KINDS = "('device', 'network')";
const ALERT_NOW = new Date('2100-01-01T00:00:00Z'); // far enough ahead that every outage counts; the ids are what is compared

const counts = () => ({
    entities: n('SELECT COUNT(*) FROM entities'),
    machine_entities: n(`SELECT COUNT(*) FROM entities WHERE kind IN ${KINDS}`),
    machines: n(`SELECT COUNT(*) FROM machines WHERE kind IN ${KINDS}`),
    links: n('SELECT COUNT(*) FROM links'),
    links_machines: n("SELECT COUNT(*) FROM links WHERE from_domain = 'machines' OR to_domain = 'machines'"),
    status_rows: n('SELECT COUNT(*) FROM machine_status'),
    machine_revisions: n('SELECT COUNT(*) FROM machine_revisions'),
    entity_revisions: n('SELECT COUNT(*) FROM entity_revisions'),
    redirects_machines: n("SELECT COUNT(*) FROM entity_redirects WHERE domain = 'machines'"),
    entity_embeddings: n("SELECT COUNT(*) FROM embeddings WHERE domain = 'entities'"),
});
const show = (o) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(' ');

// Every (project, host_id) that names a machine: these must all still name one afterwards.
function hostRefs() {
    const out = [];
    for (const p of all('SELECT slug, locations, deployments FROM projects ORDER BY slug')) {
        for (const x of [...list(p.locations), ...list(p.deployments)]) if (x && x.host_id != null) out.push({ slug: p.slug, id: Number(x.host_id) });
    }
    return out;
}
const isMachine = (id) => !!one(`SELECT 1 FROM machines WHERE id = ? AND kind IN ${KINDS}`, id);
const alertIds = () => { try { return require('../services/tailscaleSync').offlineItems(conn, ALERT_NOW).map((i) => i.id).sort(); } catch (e) { return ['error']; } };

class Rollback extends Error {}

function run() {
    const before = counts();
    const report = { mirrors: 0, id_differs: 0, links_moved: 0, links_deduped: 0, links_self_dropped: 0, aliases_added: 0, aliases_kept_in_mapping: 0,
        descriptions_filled: 0, notes_kept_in_mapping: 0, suggestions_repointed: 0, merge_redirects: 0, embeddings_dropped: 0, revisions_archived: 0,
        machine_revisions_added: 0, hidden_machine_rows: 0, webhooks_widened: 0, keys_without_machines: 0, grants_without_machines: 0, scopes_granted: 0 };
    const failures = [];
    const hostsBefore = hostRefs();
    const hostsResolvingBefore = hostsBefore.filter((h) => isMachine(h.id));
    const alertsBefore = alertIds();

    // 1. the mirrors: entity id -> machine. A device/network entity without a machine, or one machine for two entities, stops it.
    const mirrors = new Map();
    for (const e of all(`SELECT id FROM entities WHERE kind IN ${KINDS} ORDER BY id`)) {
        const m = one('SELECT id, name, aliases, kind, description, slug FROM machines WHERE entity_id = ?', e.id);
        if (!m) throw new Error(`entity ${e.id} (device/network) has no machine record`);
        mirrors.set(e.id, { id: m.id, name: m.name, aliases: list(m.aliases), description: m.description, slug: m.slug || String(m.id) });
        if (m.id !== e.id) report.id_differs += 1;
    }
    for (const r of all("SELECT entity_id FROM entity_redirects WHERE domain = 'machines'")) if (one('SELECT 1 FROM entities WHERE id = ?', r.entity_id)) throw new Error(`entity ${r.entity_id} is mapped but still exists`);
    report.mirrors = mirrors.size;
    report.hidden_machine_rows = n(`SELECT COUNT(*) FROM machines WHERE kind NOT IN ${KINDS}`);
    const linkIdsBefore = new Set(all('SELECT id FROM links').map((r) => r.id));

    // 2. links: plan every row touching a mirror at once (two mirrors linked to each other both move).
    const repoint = (d, i) => (d === 'entities' && /^\d+$/.test(i) && mirrors.has(Number(i)) ? ['machines', String(mirrors.get(Number(i)).id)] : [d, i]);
    const touching = [];
    const kept = [];
    for (const r of all('SELECT * FROM links ORDER BY id')) {
        const hit = (r.from_domain === 'entities' && mirrors.has(Number(r.from_id))) || (r.to_domain === 'entities' && mirrors.has(Number(r.to_id)));
        (hit ? touching : kept).push(r);
    }
    const key = (a, b, rel) => { const x = `${a[0]}:${lc(a[1])}`; const y = `${b[0]}:${lc(b[1])}`; return [x < y ? x : y, x < y ? y : x, rel].join('\u0001'); };
    const have = new Map(kept.map((r) => [key([r.from_domain, r.from_id], [r.to_domain, r.to_id], r.rel), r]));
    const ops = [];
    for (const r of touching) {
        const a = repoint(r.from_domain, r.from_id);
        const b = repoint(r.to_domain, r.to_id);
        if (a[0] === b[0] && lc(a[1]) === lc(b[1])) { ops.push({ r, action: 'self' }); continue; }
        const k = key(a, b, r.rel);
        if (have.has(k)) { ops.push({ r, action: 'dedupe', keep: have.get(k) }); continue; }
        have.set(k, { ...r, from_domain: a[0], from_id: a[1], to_domain: b[0], to_id: b[1] });
        ops.push({ r, action: 'move', a, b });
    }

    // 3. each mirror
    const stamp = new Date().toISOString();
    for (const [eid, m] of mirrors) {
        const e = one('SELECT * FROM entities WHERE id = ?', eid);
        const revs = all('SELECT * FROM entity_revisions WHERE entity_id = ? ORDER BY rev', eid);
        const row = one('SELECT * FROM machines WHERE id = ?', m.id);

        // naming: the entity's name and aliases the machine does not go by yet (and no other machine does), within the limit
        const taken = new Set([lc(row.name), ...list(row.aliases).map(lc)]);
        const others = new Set(all('SELECT name, aliases FROM machines WHERE id != ?', m.id).flatMap((o) => [o.name, ...list(o.aliases)]).map(lc));
        const next = list(row.aliases);
        const overflow = [];
        for (const a of [e.name, ...list(e.aliases)]) {
            if (!a || taken.has(lc(a))) continue;
            taken.add(lc(a));
            let ok = next.length < entities.ALIAS_MAX && !others.has(lc(a));
            if (ok) { try { entities.cleanAliases([...next, a], row.name); } catch (err) { ok = false; } }
            if (ok) next.push(a); else overflow.push(a);
        }
        if (next.length > list(row.aliases).length) {
            conn.prepare('UPDATE machines SET aliases = ? WHERE id = ?').run(JSON.stringify(next), m.id);
            report.aliases_added += next.length - list(row.aliases).length;
        }
        report.aliases_kept_in_mapping += overflow.length;
        let notesLeft = null;
        const notes = String(e.notes || '').trim();
        const desc = String(row.description || '').trim();
        if (notes && !desc.includes(notes)) {
            if (!desc && notes.length <= machines.DESCRIPTION_MAX) { conn.prepare('UPDATE machines SET description = ? WHERE id = ?').run(notes, m.id); report.descriptions_filled += 1; }
            else { notesLeft = notes; report.notes_kept_in_mapping += 1; }
        }
        // one revision that holds the naming as it is now (older machine revisions only had the fields)
        commitRevision(conn, { table: 'machines', revTable: 'machine_revisions', fk: 'machine_id' }, m.id,
            { source: 'import', actor: ACTOR, note: `Moved from entity ${eid} (its ${revs.length} revisions are kept with the mapping)` },
            (r) => ({ name: r.name, aliases: list(r.aliases), kind: r.kind, description: r.description == null ? null : r.description, ...machines.editable(r) }));
        report.machine_revisions_added += 1;

        report.suggestions_repointed += conn.prepare('UPDATE entity_suggestions SET resolved_domain = ?, resolved_record_id = ?, resolved_entity_id = NULL WHERE resolved_entity_id = ?')
            .run('machines', String(m.id), eid).changes;
        report.embeddings_dropped += conn.prepare("DELETE FROM embeddings WHERE domain = 'entities' AND record_id = ?").run(String(eid)).changes;
        report.revisions_archived += revs.length;
        conn.prepare(`INSERT INTO entity_redirects (entity_id, domain, record_rowid, record_slug, via, name, kind, aliases, notes, snapshot, revisions, moved_at, moved_by)
            VALUES (?, 'machines', ?, ?, 'mirror', ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(eid, m.id, m.slug, e.name, e.kind, JSON.stringify(overflow), notesLeft, JSON.stringify(e), JSON.stringify(revs), stamp, ACTOR);
    }
    machines.fillSlugs(conn);

    // 4. move the links, then remove the entities (their delete trigger would take any link still on them)
    for (const op of ops) {
        if (op.action === 'move') {
            conn.prepare('UPDATE links SET from_domain = ?, from_id = ?, to_domain = ?, to_id = ? WHERE id = ?').run(op.a[0], op.a[1], op.b[0], op.b[1], op.r.id);
            report.links_moved += 1;
        } else {
            if (op.action === 'dedupe' && op.r.note && !op.keep.note) conn.prepare('UPDATE links SET note = ? WHERE id = ? AND note IS NULL').run(op.r.note, op.keep.id);
            conn.prepare('DELETE FROM links WHERE id = ?').run(op.r.id);
            report[op.action === 'dedupe' ? 'links_deduped' : 'links_self_dropped'] += 1;
        }
    }
    for (const eid of mirrors.keys()) conn.prepare('DELETE FROM entities WHERE id = ?').run(eid);

    // 5. entities merged earlier into a mirror (or into one of those): their old ids reach the machine too
    for (let again = true; again;) {
        again = false;
        for (const mg of all("SELECT m.from_id, r.record_rowid, r.record_slug FROM entity_merges m JOIN entity_redirects r ON r.entity_id = m.into_id WHERE r.domain = 'machines' AND m.from_id NOT IN (SELECT entity_id FROM entity_redirects)")) {
            if (one('SELECT 1 FROM entities WHERE id = ?', mg.from_id)) continue;
            conn.prepare("INSERT INTO entity_redirects (entity_id, domain, record_rowid, record_slug, via, moved_at, moved_by) VALUES (?, 'machines', ?, ?, 'merge', ?, ?)")
                .run(mg.from_id, mg.record_rowid, mg.record_slug, stamp, ACTOR);
            report.merge_redirects += 1;
            again = true;
        }
    }

    // 6. who reads what: webhooks keep their offline alerts; keys and grants are reported (and mapped only with --grant-machines-read)
    for (const h of all('SELECT id, domains FROM webhooks WHERE domains IS NOT NULL')) {
        const d = list(h.domains);
        if (d.includes('entities') && !d.includes('machines')) {
            conn.prepare('UPDATE webhooks SET domains = ? WHERE id = ?').run(JSON.stringify([...d, 'machines']), h.id);
            report.webhooks_widened += 1;
        }
    }
    const apiKeys = require('../services/apiKeys');
    const lacking = (scopes) => apiKeys.hasScope(scopes, 'entities:read') && !apiKeys.hasScope(scopes, 'machines:read');
    const keyIds = [];
    const grantIds = [];
    for (const k of all('SELECT id, scopes FROM api_keys WHERE revoked_at IS NULL')) {
        const s = list(k.scopes);
        if (!lacking(s)) continue;
        keyIds.push(k.id);
        if (GRANT) { conn.prepare('UPDATE api_keys SET scopes = ? WHERE id = ?').run(JSON.stringify([...s, 'machines:read']), k.id); report.scopes_granted += 1; }
    }
    for (const g of all('SELECT id, scopes FROM oauth_grants WHERE revoked_at IS NULL')) {
        const s = list(g.scopes);
        if (!lacking(s)) continue;
        grantIds.push(g.id);
        if (GRANT) { conn.prepare('UPDATE oauth_grants SET scopes = ? WHERE id = ?').run(JSON.stringify([...s, 'machines:read']), g.id); report.scopes_granted += 1; }
    }
    report.keys_without_machines = keyIds.length;
    report.grants_without_machines = grantIds.length;

    // 7. invariants
    const after = counts();
    const check = (ok, what) => { if (!ok) failures.push(what); };
    check(after.machine_entities === 0, 'a device or network entity is left');
    check(after.entities === before.entities - mirrors.size, `entities ${before.entities} - ${mirrors.size} != ${after.entities}`);
    check(after.machines === before.machines, 'the number of machines changed');
    check(after.status_rows === before.status_rows, 'a Tailscale status row was lost');
    check(after.links === before.links - report.links_deduped - report.links_self_dropped, 'link count: a link was lost beyond duplicates and self links');
    const dropped = new Set(ops.filter((o) => o.action !== 'move').map((o) => o.r.id));
    const nowIds = new Set(all('SELECT id FROM links').map((r) => r.id));
    check([...linkIdsBefore].every((id) => nowIds.has(id) || dropped.has(id)), 'a link id vanished');
    for (const [eid, m] of mirrors) {
        check(!one('SELECT 1 FROM entities WHERE id = ?', eid), `entity ${eid} still exists`);
        check(!!one("SELECT 1 FROM entity_redirects WHERE entity_id = ? AND domain = 'machines' AND record_rowid = ?", eid, m.id), `entity ${eid} is not mapped`);
        const t = require('../services/entityRedirects').target(conn, eid);
        check(!!t && t.domain === 'machines' && t.id === String(m.id), `entities:${eid} does not resolve to its machine`);
    }
    const redirected = new Set(all('SELECT entity_id FROM entity_redirects').map((r) => String(r.entity_id)));
    check(!all("SELECT from_id AS i FROM links WHERE from_domain = 'entities' UNION ALL SELECT to_id FROM links WHERE to_domain = 'entities'").some((r) => redirected.has(String(r.i))), 'a link still points at a mapped entity');
    check(all("SELECT record_rowid FROM entity_redirects WHERE domain = 'machines'").every((r) => isMachine(r.record_rowid)), 'a mapping points at no machine');
    const describe = require('../services/links').DESCRIBE;
    check(all("SELECT from_id AS i FROM links WHERE from_domain = 'machines' UNION ALL SELECT to_id FROM links WHERE to_domain = 'machines'").every((r) => !!describe.machines(conn, String(r.i))), 'a link points at a machine that does not exist');
    for (const o of ops.filter((x) => x.action === 'move')) for (const [d, i] of [o.a, o.b]) check(!!describe[d] && !!describe[d](conn, String(i)), `moved link ${o.r.id} has a dangling end`);
    check(hostsResolvingBefore.every((h) => isMachine(h.id)), 'a project host no longer resolves to a machine');
    check(hostRefs().length === hostsBefore.length, 'a project host reference changed');
    check(n('SELECT COUNT(*) FROM machine_status WHERE machine_id NOT IN (SELECT id FROM machines)') === 0, 'a status row has no machine');
    check(n('SELECT COUNT(*) FROM entity_suggestions WHERE resolved_entity_id IS NOT NULL AND resolved_entity_id NOT IN (SELECT id FROM entities)') === 0, 'a suggestion points at a missing entity');
    check(JSON.stringify(alertIds()) === JSON.stringify(alertsBefore), 'the offline alert item ids changed');
    check(conn.pragma('foreign_key_check').length === 0, 'foreign key check failed');
    const textRefs = all('SELECT body FROM notes WHERE removed_at IS NULL').concat(all('SELECT r.body FROM digests d JOIN digest_revisions r ON r.digest_id = d.id AND r.rev = d.current_rev'))
        .reduce((k, r) => k + [...String(r.body || '').matchAll(/\[\[entities:(\d+)/g)].filter((x) => redirected.has(x[1]) && mirrors.has(Number(x[1]))).length, 0);
    return { before, after, report, failures, textRefs, hosts: hostsResolvingBefore.length, alerts: alertsBefore.length, keyIds, grantIds };
}

let out;
try {
    conn.transaction(() => {
        out = run();
        if (out.failures.length) throw new Rollback('invariants failed');
        if (APPLY && (out.report.mirrors || out.report.webhooks_widened || out.report.scopes_granted)) audit.record(conn, ACTOR, 'machines_mirrors_removed', out.report, null);
        if (!APPLY) throw new Rollback('dry run');
    })();
} catch (e) {
    if (!(e instanceof Rollback)) { console.error(`aborted, nothing written: ${e.message}`); process.exit(1); }
}
const { before, after, report, failures, textRefs, hosts, alerts, keyIds, grantIds } = out;
console.log(`MACHINES S5 APPLY (${APPLY && !failures.length ? 'APPLIED' : 'dry run, rolled back'})`);
console.log(`before: ${show(before)}`);
console.log(`after:  ${show(after)}`);
console.log(`moved:  ${show(report)}`);
console.log(`project host references resolving: ${hosts}; offline alert items (same ids before and after): ${alerts}`);
console.log(`[[entities:N]] text references to moved machines, now resolved through the mapping: ${textRefs}`);
if (keyIds.length || grantIds.length) console.log(`can read entities but not machines (machine names no longer visible to them${GRANT ? '; machines:read added' : '; run with --grant-machines-read to add machines:read'}): api keys ${keyIds.join(', ') || 'none'}; oauth grants ${grantIds.join(', ') || 'none'}`);
if (failures.length) { console.log(`INVARIANTS FAILED (rolled back): ${failures.slice(0, 10).join('; ')}`); process.exit(1); }
console.log('invariants: ok');
conn.close();
