#!/usr/bin/env node
// Name index S3: dry run of removing the paper and project mirror entities (machines move in S5). Opens the database
// read only and writes nothing to it. Prints counts and ids only.
//   node scripts/name-index-dryrun.js <hub.db> [slug:slug ...]     (each pair is a duplicate-project impact report)
const Database = require('better-sqlite3');

const [file, ...pairArgs] = process.argv.slice(2);
const db = new Database(file, { readonly: true, fileMustExist: true });
const all = (sql, ...a) => db.prepare(sql).all(...a);
const n = (sql, ...a) => db.prepare(sql).pluck().get(...a);
const tally = (list, key) => list.reduce((o, x) => ((o[key(x)] = (o[key(x)] || 0) + 1), o), {});
const show = (o) => Object.entries(o).sort().map(([k, v]) => `${k}=${v}`).join(' ') || 'none';

const mirrors = new Map(); // entity id (string) -> { domain, id }
const shared = [];
for (const domain of ['papers', 'projects']) {
    for (const r of all(`SELECT slug, entity_id FROM ${domain} WHERE entity_id IS NOT NULL ORDER BY entity_id`)) {
        const e = String(r.entity_id);
        if (mirrors.has(e)) shared.push(e);
        mirrors.set(e, { domain, id: r.slug });
    }
}

const links = all('SELECT id, from_domain, from_id, to_domain, to_id, rel FROM links ORDER BY id');
const mirrorEnd = (d, i) => d === 'entities' && mirrors.has(String(i));
const move = (d, i) => (mirrorEnd(d, i) ? `${mirrors.get(String(i)).domain}:${mirrors.get(String(i)).id}` : `${d}:${i}`);
const seen = new Map();
const moved = [];
const dup = [];
const self = [];
// Links that do not move are seen first, so the row dropped as a duplicate is always one that would have moved.
const touches = (l) => mirrorEnd(l.from_domain, l.from_id) || mirrorEnd(l.to_domain, l.to_id);
for (const l of [...links.filter((x) => !touches(x)), ...links.filter(touches)]) {
    const a = move(l.from_domain, l.from_id);
    const b = move(l.to_domain, l.to_id);
    if (touches(l)) moved.push(l);
    if (a === b) { if (touches(l)) self.push(l); continue; }
    const key = `${l.rel}|${[a, b].sort().join('|')}`;
    if (!seen.has(key)) seen.set(key, l.id);
    else if (touches(l)) dup.push(`${l.id}~${seen.get(key)}`);
}

const ids = [...mirrors.keys()].map(Number);
const inIds = `(${ids.join(',') || 'NULL'})`;
const texts = [
    ...all('SELECT body FROM notes WHERE removed_at IS NULL').map((r) => ['notes', r.body]),
    ...all('SELECT r.body FROM digests d JOIN digest_revisions r ON r.digest_id = d.id AND r.rev = d.current_rev').map((r) => ['digests', r.body]),
];
const explicit = {};
for (const [where, body] of texts) {
    for (const m of String(body || '').matchAll(/\[\[entities:(\d+)\s*(?:\||\]\])/g)) {
        if (mirrors.has(m[1])) explicit[where] = (explicit[where] || 0) + 1;
    }
}

const ents = all(`SELECT id, name, aliases, notes FROM entities WHERE id IN ${inIds}`);
const title = (m) => n(`SELECT title FROM ${m.domain} WHERE slug = ?`, m.id);
const norm = (s) => String(s || '').trim().toLowerCase();
const renamed = ents.filter((e) => norm(e.name) !== norm(title(mirrors.get(String(e.id))))).map((e) => e.id);
const aliased = ents.filter((e) => JSON.parse(e.aliases || '[]').length).map((e) => e.id);
const noted = ents.filter((e) => norm(e.notes)).map((e) => e.id);

const machineOf = new Map(all('SELECT id, entity_id FROM machines').map((m) => [String(m.entity_id), `machines:${m.id}`]));
const owners = new Map(); // name -> records that go by it once the mirrors are gone (a machine and its entity are one)
for (const r of all('SELECT domain, record_id, name_norm FROM name_index')) {
    if (r.domain === 'entities' && mirrors.has(String(r.record_id))) continue;
    if (!owners.has(r.name_norm)) owners.set(r.name_norm, new Set());
    owners.get(r.name_norm).add((r.domain === 'entities' && machineOf.get(String(r.record_id))) || `${r.domain}:${r.record_id}`);
}
const ambiguous = [...owners.values()].filter((s) => s.size > 1).map((s) => [...s].join('+'));
const state = db.prepare('SELECT version, built FROM name_index_state WHERE id = 1').get();

console.log('NAME INDEX S3 DRY RUN (nothing written)');
console.log(`mirrors to remove: ${mirrors.size} (${show(tally([...mirrors.values()], (m) => m.domain))}); shared by two records: ${shared.length}`);
console.log(`entities: ${n('SELECT COUNT(*) FROM entities')} -> ${n('SELECT COUNT(*) FROM entities') - ents.length}; machine entities left for S5: ${n('SELECT COUNT(*) FROM machines')}`);
console.log(`links: ${links.length} total, ${moved.length} move, ${dup.length} duplicates dropped, ${self.length} self links dropped -> ${links.length - dup.length - self.length}`);
console.log(`moved by rel: ${show(tally(moved, (l) => l.rel))}`);
console.log(`moved by other end: ${show(tally(moved, (l) => (mirrorEnd(l.from_domain, l.from_id) ? `to:${l.to_domain}` : `from:${l.from_domain}`)))}`);
console.log(`duplicate link ids (dropped~kept): ${dup.join(' ') || 'none'}`);
console.log(`self link ids: ${self.map((l) => l.id).join(' ') || 'none'}`);
console.log(`[[entities:N]] references to mirrors in text: ${show(explicit)}`);
console.log(`mirror aliases to move (records have no aliases column yet): ${aliased.length} [${aliased.join(' ')}]`);
console.log(`mirror notes to move: ${noted.length} [${noted.join(' ')}]`);
console.log(`mirror name differs from record title (keep as alias): ${renamed.length} [${renamed.join(' ')}]`);
console.log(`mirror entity_revisions: ${n(`SELECT COUNT(*) FROM entity_revisions WHERE entity_id IN ${inIds}`)}; embeddings: ${n(`SELECT COUNT(*) FROM embeddings WHERE domain = 'entities' AND record_id IN (${ids.map((i) => `'${i}'`).join(',') || 'NULL'})`)}; suggestions resolved to a mirror: ${n(`SELECT COUNT(*) FROM entity_suggestions WHERE resolved_entity_id IN ${inIds}`)}; merges into a mirror: ${n(`SELECT COUNT(*) FROM entity_merges WHERE into_id IN ${inIds}`)}`);
console.log(`name_index fresh: ${state.version === state.built}; names ambiguous after (record row ids): ${ambiguous.length} [${ambiguous.join(' ')}]`);
console.log(`mapping (entity id>record): ${[...mirrors].map(([e, m]) => `${e}>${m.domain}:${m.id}`).join(' ')}`);

for (const pair of pairArgs) {
    console.log(`\nPAIR ${pair.replace(':', ' <- ')}`);
    for (const slug of pair.split(':')) {
        const p = db.prepare('SELECT * FROM projects WHERE slug = ?').get(slug);
        if (!p) { console.log(`  ${slug}: not found`); continue; }
        const e = String(p.entity_id);
        const ends = [['projects', p.slug], ['entities', e], ['portfolio', String(p.public_id)]];
        console.log(`  ${slug} (project ${p.id}, entity ${e}, public ${p.public_id})`);
        for (const [d, i] of ends) {
            const mine = links.filter((l) => (l.from_domain === d && String(l.from_id) === i) || (l.to_domain === d && String(l.to_id) === i));
            const side = (l) => (l.from_domain === d && String(l.from_id) === i ? `out:${l.to_domain}:${l.rel}` : `in:${l.from_domain}:${l.rel}`);
            console.log(`    links ${d}:${i}: ${mine.length}${mine.length ? ` (${show(tally(mine, side))}) ids ${mine.map((l) => l.id).join(' ')}` : ''}`);
        }
        const needles = [`[[projects:${p.slug}`, `[[entities:${e}`].map(norm);
        const names = [p.title, n('SELECT name FROM entities WHERE id = ?', p.entity_id)].map(norm);
        const count = (where, f) => texts.filter(([w, b]) => w === where && f(norm(b))).length;
        for (const where of ['notes', 'digests']) {
            console.log(`    ${where}: explicit refs ${count(where, (b) => needles.some((x) => b.includes(`${x}]`) || b.includes(`${x}|`)))}, text containing its title or entity name ${count(where, (b) => names.some((x) => x && b.includes(x)))}`);
        }
        const list = (v) => JSON.parse(v || '[]').length;
        console.log(`    paper_projects ${n('SELECT COUNT(*) FROM paper_projects WHERE project_id = ?', p.id)}; machine refs: locations ${list(p.locations)}, deployments ${list(p.deployments)}; repos ${list(p.repos)}; public links ${list(p.links)}`);
        console.log(`    project_log ${n('SELECT COUNT(*) FROM project_log WHERE project_id = ?', p.id)}; project_revisions ${n('SELECT COUNT(*) FROM project_revisions WHERE project_id = ?', p.id)}; repo_activity ${n('SELECT COUNT(*) FROM project_repo_activity WHERE project_id = ?', p.id)}; entity_revisions ${n('SELECT COUNT(*) FROM entity_revisions WHERE entity_id = ?', p.entity_id)}; published ${p.published}`);
    }
    const [a, b] = pair.split(':').map((s) => db.prepare('SELECT * FROM projects WHERE slug = ?').get(s));
    if (a && b) console.log(`  columns that differ: ${Object.keys(a).filter((k) => a[k] !== b[k]).join(', ')}`);
}
