#!/usr/bin/env node
// Name index S4: remove the paper and project mirror entities (machines move in S5). For each mirror (a record's entity_id):
// its links move to the record (a link the record already has, in either direction with the same rel, is dropped as a
// duplicate; a link that would join the record to itself is dropped), its name and aliases become record aliases (up to the
// alias limit; the rest stay in the mapping row), its notes go to the record (projects: notes_md, as a note; papers: brief,
// when it fits; otherwise kept in the mapping row), suggestions accepted as it point at the record, entities merged into it
// earlier get a mapping row too, its embedding is dropped (the record has its own), then old id -> record is filed in
// entity_redirects (with the entity's last state and its revisions) and the entity is removed.
// Everything runs in ONE transaction; the invariants are checked before commit and any failure rolls it all back.
// Dry run by default: the same work is done and checked, then rolled back. Idempotent: a second --apply finds no mirror.
// Needs migration 038 (start the updated hub once, or db.open, before running it). Prints counts and ids only, never content.
//   node scripts/name-index-apply.js --db <hub.db> [--apply] [--actor name]
const Database = require('better-sqlite3');
const { pendingMigrations } = require('../db');

const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const file = value('--db');
const APPLY = args.includes('--apply');
const ACTOR = value('--actor') || 'name-index-apply';
if (!file) { console.error('usage: node scripts/name-index-apply.js --db <hub.db> [--apply]'); process.exit(2); }

const conn = new Database(file, { fileMustExist: true });
conn.pragma('foreign_keys = ON');
conn.pragma('busy_timeout = 5000');
const pending = pendingMigrations(conn);
if (pending === null || pending.length) { console.error(`refused: migrations not applied (${pending ? pending.join(', ') : 'no migration table'}). Start the updated hub once first.`); process.exit(2); }

const entities = require('../services/entities');
const papers = require('../services/papers');
const projects = require('../services/projects');
const recordAliases = require('../services/lib/recordAliases');
const audit = require('../services/audit');

const all = (sql, ...a) => conn.prepare(sql).all(...a);
const one = (sql, ...a) => conn.prepare(sql).get(...a);
const n = (sql, ...a) => conn.prepare(sql).pluck().get(...a);
const lc = (s) => String(s == null ? '' : s).toLowerCase();
const list = (v) => { try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const SERVICE = { papers, projects };
const PAPER_BRIEF_MAX = 1500;
const NOTES_MAX = 100000;
const NOTE_APPEND_MAX = 5000;

const counts = () => ({
    entities: n('SELECT COUNT(*) FROM entities'),
    mirrors: n('SELECT COUNT(*) FROM papers WHERE entity_id IS NOT NULL') + n('SELECT COUNT(*) FROM projects WHERE entity_id IS NOT NULL'),
    links: n('SELECT COUNT(*) FROM links'),
    links_to_entities: n("SELECT COUNT(*) FROM links WHERE from_domain = 'entities' OR to_domain = 'entities'"),
    entity_revisions: n('SELECT COUNT(*) FROM entity_revisions'),
    entity_embeddings: n("SELECT COUNT(*) FROM embeddings WHERE domain = 'entities'"),
    redirects: n('SELECT COUNT(*) FROM entity_redirects'),
    machines: n('SELECT COUNT(*) FROM machines'),
});
const show = (o) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(' ');

class Rollback extends Error {}

function run() {
    const before = counts();
    const report = { mirrors: 0, papers: 0, projects: 0, links_moved: 0, links_deduped: 0, links_self_dropped: 0, aliases_added: 0,
        aliases_kept_in_mapping: 0, notes_moved: 0, notes_already_there: 0, notes_kept_in_mapping: 0, suggestions_repointed: 0,
        merge_redirects: 0, embeddings_dropped: 0, revisions_archived: 0 };
    const failures = [];

    // 1. the mirrors: entity id -> record. Two records on one entity, or a mapped id that is still an entity, stops it.
    const mirrors = new Map();
    for (const domain of ['papers', 'projects']) {
        for (const r of all(`SELECT id, slug, title, aliases, entity_id FROM ${domain} WHERE entity_id IS NOT NULL ORDER BY entity_id`)) {
            if (mirrors.has(r.entity_id)) throw new Error(`entity ${r.entity_id} is the mirror of two records`);
            if (!one('SELECT 1 FROM entities WHERE id = ?', r.entity_id)) throw new Error(`record ${domain}:${r.id} points at missing entity ${r.entity_id}`);
            mirrors.set(r.entity_id, { domain, rowid: r.id, slug: r.slug, title: r.title, aliases: list(r.aliases) });
        }
    }
    for (const r of all('SELECT entity_id FROM entity_redirects')) if (one('SELECT 1 FROM entities WHERE id = ?', r.entity_id)) throw new Error(`entity ${r.entity_id} is mapped but still exists`);
    report.mirrors = mirrors.size;
    const linkIdsBefore = new Set(all('SELECT id FROM links').map((r) => r.id));

    // 2. links: plan every row touching a mirror at once (two mirrors linked to each other both move).
    const repoint = (d, i) => (d === 'entities' && mirrors.has(Number(i)) && /^\d+$/.test(i) ? [mirrors.get(Number(i)).domain, mirrors.get(Number(i)).slug] : [d, i]);
    const touching = [];
    const kept = [];
    for (const r of all('SELECT * FROM links ORDER BY id')) {
        const hit = (r.from_domain === 'entities' && mirrors.has(Number(r.from_id))) || (r.to_domain === 'entities' && mirrors.has(Number(r.to_id)));
        (hit ? touching : kept).push(r);
    }
    const key = (a, b, rel) => { const x = `${a[0]}:${a[1].toLowerCase()}`; const y = `${b[0]}:${b[1].toLowerCase()}`; return [x < y ? x : y, x < y ? y : x, rel].join('\u0001'); };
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
        report[m.domain] += 1;
        conn.prepare(`UPDATE ${m.domain} SET entity_id = NULL WHERE id = ?`).run(m.rowid);

        // aliases: the entity's name (when it differs) and aliases, not the title or slug, not twice, within the limit
        const taken = new Set([lc(m.title), lc(m.slug), ...m.aliases.map(lc)]);
        const next = [...m.aliases];
        const overflow = [];
        for (const a of [e.name, ...list(e.aliases)]) {
            if (!a || taken.has(lc(a))) continue;
            taken.add(lc(a));
            let ok = next.length < entities.ALIAS_MAX;
            if (ok) { try { recordAliases.clean([...next, a]); } catch (err) { ok = false; } }
            if (ok) next.push(a); else overflow.push(a);
        }
        if (next.length > m.aliases.length) {
            SERVICE[m.domain].update(conn, m.slug, { aliases: next, note: `aliases from entity ${eid}` }, ACTOR, { admin: true });
            report.aliases_added += next.length - m.aliases.length;
        }
        report.aliases_kept_in_mapping += overflow.length;

        // notes
        let notesLeft = null;
        const notes = String(e.notes || '').trim();
        if (notes) {
            if (m.domain === 'projects') {
                const cur = one('SELECT notes_md FROM projects WHERE id = ?', m.rowid).notes_md || '';
                const text = `From the former entity ${eid}:\n\n${notes}`;
                if (cur.includes(notes)) report.notes_already_there += 1;
                else if (text.length <= NOTE_APPEND_MAX && cur.length + text.length + 2 <= NOTES_MAX) { projects.addNote(conn, m.slug, text, ACTOR); report.notes_moved += 1; }
                else { notesLeft = notes; report.notes_kept_in_mapping += 1; }
            } else {
                const cur = one('SELECT brief FROM papers WHERE id = ?', m.rowid).brief || '';
                const next = cur ? `${cur}\n\n${notes}` : notes;
                if (cur.includes(notes)) report.notes_already_there += 1;
                else if (next.length <= PAPER_BRIEF_MAX) { papers.update(conn, m.slug, { brief: next }, ACTOR, { admin: true }); report.notes_moved += 1; }
                else { notesLeft = notes; report.notes_kept_in_mapping += 1; }
            }
        }

        // suggestions accepted as this entity
        report.suggestions_repointed += conn.prepare('UPDATE entity_suggestions SET resolved_domain = ?, resolved_record_id = ?, resolved_entity_id = NULL WHERE resolved_entity_id = ?')
            .run(m.domain, m.slug, eid).changes;
        report.embeddings_dropped += conn.prepare("DELETE FROM embeddings WHERE domain = 'entities' AND record_id = ?").run(String(eid)).changes;
        report.revisions_archived += revs.length;
        conn.prepare(`INSERT INTO entity_redirects (entity_id, domain, record_rowid, record_slug, via, name, kind, aliases, notes, snapshot, revisions, moved_at, moved_by)
            VALUES (?, ?, ?, ?, 'mirror', ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(eid, m.domain, m.rowid, m.slug, e.name, e.kind, e.aliases, notesLeft, JSON.stringify(e), JSON.stringify(revs), stamp, ACTOR);
    }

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

    // 5. entities merged earlier into a mirror (or into one of those): their old ids reach the record too
    for (let again = true; again;) {
        again = false;
        for (const mg of all('SELECT m.from_id, r.domain, r.record_rowid, r.record_slug FROM entity_merges m JOIN entity_redirects r ON r.entity_id = m.into_id WHERE m.from_id NOT IN (SELECT entity_id FROM entity_redirects) ORDER BY m.id')) {
            if (one('SELECT 1 FROM entities WHERE id = ?', mg.from_id)) continue;
            conn.prepare("INSERT INTO entity_redirects (entity_id, domain, record_rowid, record_slug, via, moved_at, moved_by) VALUES (?, ?, ?, ?, 'merge', ?, ?)")
                .run(mg.from_id, mg.domain, mg.record_rowid, mg.record_slug, stamp, ACTOR);
            report.merge_redirects += 1;
            again = true;
        }
    }

    // 6. invariants
    const after = counts();
    const check = (ok, what) => { if (!ok) failures.push(what); };
    check(after.mirrors === 0, 'a paper or project still has a mirror entity');
    check(after.entities === before.entities - mirrors.size, `entities ${before.entities} - ${mirrors.size} != ${after.entities}`);
    check(after.links === before.links - report.links_deduped - report.links_self_dropped, 'link count: a link was lost beyond duplicates and self links');
    const dropped = new Set(ops.filter((o) => o.action !== 'move').map((o) => o.r.id));
    const nowIds = new Set(all('SELECT id FROM links').map((r) => r.id));
    check([...linkIdsBefore].every((id) => nowIds.has(id) || dropped.has(id)), 'a link id vanished');
    for (const eid of mirrors.keys()) {
        check(!one('SELECT 1 FROM entities WHERE id = ?', eid), `entity ${eid} still exists`);
        check(!!one('SELECT 1 FROM entity_redirects WHERE entity_id = ?', eid), `entity ${eid} is not mapped`);
    }
    const redirected = new Set(all('SELECT entity_id FROM entity_redirects').map((r) => String(r.entity_id)));
    check(!all("SELECT from_id AS i FROM links WHERE from_domain = 'entities' UNION ALL SELECT to_id FROM links WHERE to_domain = 'entities'").some((r) => redirected.has(String(r.i))), 'a link still points at a removed entity');
    check(all('SELECT domain, record_rowid FROM entity_redirects').every((r) => one(`SELECT 1 FROM ${r.domain} WHERE id = ?`, r.record_rowid)), 'a mapping points at no record');
    const describe = require('../services/links').DESCRIBE;
    for (const o of ops.filter((x) => x.action === 'move')) for (const [d, i] of [o.a, o.b]) check(!!describe[d] && !!describe[d](conn, String(i)), `moved link ${o.r.id} has a dangling end`);
    check(n('SELECT COUNT(*) FROM entity_suggestions WHERE resolved_entity_id IS NOT NULL AND resolved_entity_id NOT IN (SELECT id FROM entities)') === 0, 'a suggestion points at a missing entity');
    check(conn.pragma('foreign_key_check').length === 0, 'foreign key check failed');
    const textRefs = all('SELECT body FROM notes WHERE removed_at IS NULL').concat(all('SELECT r.body FROM digests d JOIN digest_revisions r ON r.digest_id = d.id AND r.rev = d.current_rev'))
        .reduce((k, r) => k + [...String(r.body || '').matchAll(/\[\[entities:(\d+)/g)].filter((x) => redirected.has(x[1])).length, 0);
    return { before, after, report, failures, textRefs };
}

let out;
try {
    conn.transaction(() => {
        out = run();
        if (out.failures.length) throw new Rollback('invariants failed');
        if (APPLY && out.report.mirrors) audit.record(conn, ACTOR, 'name_index_mirrors_removed', out.report, null);
        if (!APPLY) throw new Rollback('dry run');
    })();
} catch (e) {
    if (!(e instanceof Rollback)) { console.error(`aborted, nothing written: ${e.message}`); process.exit(1); }
}
const { before, after, report, failures, textRefs } = out;
console.log(`NAME INDEX S4 APPLY (${APPLY && !failures.length ? 'APPLIED' : 'dry run, rolled back'})`);
console.log(`before: ${show(before)}`);
console.log(`after:  ${show(after)}`);
console.log(`moved:  ${show(report)}`);
console.log(`[[entities:N]] text references now resolved through the mapping: ${textRefs}`);
if (failures.length) { console.log(`INVARIANTS FAILED (rolled back): ${failures.slice(0, 10).join('; ')}`); process.exit(1); }
console.log('invariants: ok');
conn.close();
