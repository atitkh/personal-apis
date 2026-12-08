// Name index S4b: records without mirror entities, old entity ids through entity_redirects, and scripts/name-index-apply.js.
// Every name in this file is invented.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const db = require('../db');
const entities = require('../services/entities');
const links = require('../services/links');
const papers = require('../services/papers');
const projects = require('../services/projects');
const graph = require('../services/graph');
const nameIndex = require('../services/nameIndex');
const wikiresolve = require('../services/lib/wikiresolve');
const { legacyMirror } = require('./fixtures/legacyMirror');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'name-index-apply.js');
let dir;
let file;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ni-apply-')); file = path.join(dir, 'hub.db'); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (...extra) => execFileSync(process.execPath, [SCRIPT, '--db', file, ...extra], { encoding: 'utf8' });
const count = (conn, sql, ...a) => conn.prepare(sql).pluck().get(...a);

// A small hub with two mirrors, the shapes the live data has: links in and out, a link between the two mirrors, a link the
// record already has (duplicate), a self link, notes, a name differing from the title, a suggestion and a past merge.
function seed() {
    const conn = db.open(file);
    const p = projects.create(conn, { title: 'Quillfeather Rig' }, 'test', { admin: true }).slug;
    const q = papers.create(conn, { title: 'On Quillfeathers' }, 'test').slug;
    const e = legacyMirror(conn, 'projects', p, { name: 'Quillfeather (old)', aliases: [p, 'QFR'] });
    const f = legacyMirror(conn, 'papers', q);
    conn.prepare('UPDATE entities SET notes = ? WHERE id = ?').run('Built in the basement.', e);
    const person = entities.create(conn, { kind: 'person', name: 'Mirabel Thorn' }, 'test').id;
    const note = conn.prepare("INSERT INTO notes (title, kind, tags, body, pinned, current_rev, created_at, created_by, updated_at, updated_by) VALUES ('Log', 'note', '[]', 'see [[entities:' || ? || ']]', 0, 1, 'x', 't', 'x', 't')").run(e).lastInsertRowid;
    const add = (a, b, rel) => links.add(conn, { from: a, to: b, rel }, 'test');
    add({ domain: 'notes', id: String(note) }, { domain: 'entities', id: String(e) }, 'mentions');
    add({ domain: 'entities', id: String(e) }, { domain: 'entities', id: String(f) }, 'related');
    add({ domain: 'entities', id: String(person) }, { domain: 'entities', id: String(e) }, 'worked-on');
    add({ domain: 'entities', id: String(person) }, { domain: 'projects', id: p }, 'worked-on'); // the same once moved
    add({ domain: 'entities', id: String(e) }, { domain: 'projects', id: p }, 'about');           // a self link once moved
    conn.prepare("INSERT INTO entity_suggestions (name, kind, first_seen, last_seen, status, resolved_entity_id) VALUES ('QF rig', 'project', 'x', 'x', 'accepted', ?)").run(e);
    conn.prepare("INSERT INTO entity_merges (from_id, into_id, from_snapshot, from_revisions, links_moved, links_deduped, links_dropped, actor, at) VALUES (9999, ?, '{}', '[]', 0, 0, 0, 't', 'x')").run(e);
    conn.prepare("INSERT INTO embeddings (domain, record_id, model, dim, vector, text_hash, title, updated_at) VALUES ('entities', ?, 'm', 1, x'00', 'h', 't', 'x')").run(String(e));
    conn.close();
    return { p, q, e, f, person, note };
}

test('new papers and projects get no mirror entity', () => {
    const conn = db.open(':memory:');
    const before = count(conn, 'SELECT COUNT(*) FROM entities');
    expect(projects.get(conn, projects.create(conn, { title: 'Bramble Kiln' }, 'test', { admin: true }).slug).entity_id).toBeNull();
    expect(papers.get(conn, papers.create(conn, { title: 'Kilns of Bramble' }, 'test').slug).entity_id).toBeNull();
    expect(count(conn, 'SELECT COUNT(*) FROM entities')).toBe(before);
    expect(nameIndex.resolve(conn, 'Bramble Kiln').map((m) => m.domain)).toEqual(['projects']);
    conn.close();
});

test('the dry run checks everything and writes nothing', () => {
    seed();
    const out = run();
    expect(out).toMatch(/dry run, rolled back/);
    expect(out).toMatch(/invariants: ok/);
    const conn = db.open(file);
    expect(count(conn, 'SELECT COUNT(*) FROM entity_redirects')).toBe(0);
    expect(count(conn, 'SELECT COUNT(*) FROM projects WHERE entity_id IS NOT NULL')).toBe(1);
    conn.close();
});

test('apply moves links, aliases, notes, suggestions and merges to the records, then removes the mirrors; again is a no-op', () => {
    const s = seed();
    let conn = db.open(file);
    const linksBefore = count(conn, 'SELECT COUNT(*) FROM links');
    conn.close();
    const out = run('--apply');
    expect(out).toMatch(/APPLIED/);
    expect(out).toMatch(/mirrors=2 papers=1 projects=1 links_moved=2 links_deduped=1 links_self_dropped=1/);
    conn = db.open(file);
    expect(count(conn, 'SELECT COUNT(*) FROM entities WHERE id IN (?, ?)', s.e, s.f)).toBe(0);
    expect(count(conn, 'SELECT COUNT(*) FROM links')).toBe(linksBefore - 2);
    expect(count(conn, "SELECT COUNT(*) FROM links WHERE (from_domain = 'entities' AND from_id IN (?, ?)) OR (to_domain = 'entities' AND to_id IN (?, ?))", String(s.e), String(s.f), String(s.e), String(s.f))).toBe(0);
    // the two mirrors' link is now record to record
    expect(count(conn, "SELECT COUNT(*) FROM links WHERE from_domain = 'projects' AND from_id = ? AND to_domain = 'papers' AND to_id = ?", s.p, s.q)).toBe(1);
    const rec = projects.get(conn, s.p);
    expect(rec.entity_id).toBeNull();
    expect(rec.aliases).toEqual(expect.arrayContaining(['Quillfeather (old)', 'QFR']));
    expect(conn.prepare('SELECT notes_md FROM projects WHERE slug = ?').get(s.p).notes_md).toContain('Built in the basement.');
    expect(conn.prepare('SELECT resolved_domain, resolved_record_id, resolved_entity_id FROM entity_suggestions').get()).toEqual({ resolved_domain: 'projects', resolved_record_id: s.p, resolved_entity_id: null });
    expect(conn.prepare('SELECT domain, record_slug, via FROM entity_redirects WHERE entity_id = 9999').get()).toEqual({ domain: 'projects', record_slug: s.p, via: 'merge' });
    expect(count(conn, "SELECT COUNT(*) FROM embeddings WHERE domain = 'entities'")).toBe(0);
    expect(JSON.parse(conn.prepare('SELECT revisions FROM entity_redirects WHERE entity_id = ?').get(s.e).revisions).length).toBeGreaterThan(0);

    // old ids keep working: links, [[entities:N]], entities get, graph, a new link given the old id, names
    expect(links.listFor(conn, 'entities', String(s.e))).toEqual(links.listFor(conn, 'projects', s.p));
    expect(wikiresolve.resolveTargets(conn, [`entities:${s.e}`]).resolved[0]).toMatchObject({ domain: 'projects', id: s.p });
    expect(() => entities.get(conn, s.e)).toThrow(/There is no entity/);
    expect(require('../services/entityRedirects').target(conn, s.e)).toEqual({ domain: 'projects', id: s.p });
    expect(graph.neighborhood(conn, { domain: 'entities', id: String(s.f) })).toEqual(graph.neighborhood(conn, { domain: 'papers', id: s.q }));
    expect(links.add(conn, { from: { domain: 'entities', id: String(s.person) }, to: { domain: 'entities', id: String(s.f) }, rel: 'reviewed' }, 't').to).toBe(`papers:${s.q}`);
    expect(nameIndex.resolve(conn, 'QFR').map((m) => `${m.domain}:${m.id}`)).toEqual([`projects:${s.p}`]);
    expect(nameIndex.resolve(conn, 'On Quillfeathers').map((m) => m.domain)).toEqual(['papers']);
    conn.close();

    const again = run('--apply');
    expect(again).toMatch(/mirrors=0 papers=0 projects=0 links_moved=0/);
    expect(again).toMatch(/invariants: ok/);
});

test('refuses a database whose migrations are not applied', () => {
    const conn = db.open(file);
    conn.prepare("DELETE FROM schema_migrations WHERE name = '038_entity_redirects.sql'").run();
    conn.close();
    expect(() => execFileSync(process.execPath, [SCRIPT, '--db', file, '--apply'], { stdio: 'pipe' })).toThrow();
});
