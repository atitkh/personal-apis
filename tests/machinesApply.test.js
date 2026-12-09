// Machines S5b: machines are their own domain (migration 040), old device/network entity ids resolve through entity_redirects, and
// scripts/machines-apply.js removes the mirror entities. Every name in this file is invented.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');
const db = require('../db');
const entities = require('../services/entities');
const links = require('../services/links');
const machines = require('../services/machines');
const projects = require('../services/projects');
const graph = require('../services/graph');
const nameIndex = require('../services/nameIndex');
const redirects = require('../services/entityRedirects');
const tailscale = require('../services/tailscaleSync');
const apiKeys = require('../services/apiKeys');
const { legacyMachine } = require('./fixtures/legacyMirror');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'machines-apply.js');
let dir;
let file;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mach-apply-')); file = path.join(dir, 'hub.db'); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (...extra) => execFileSync(process.execPath, [SCRIPT, '--db', file, ...extra], { encoding: 'utf8' });
const count = (conn, sql, ...a) => conn.prepare(sql).pluck().get(...a);
const rawLink = (conn, a, b, rel) => conn.prepare("INSERT INTO links (from_domain, from_id, to_domain, to_id, rel, created_at, actor) VALUES (?, ?, ?, ?, ?, 'x', 'test')")
    .run(a[0], String(a[1]), b[0], String(b[1]), rel);
const ALERT_NOW = new Date('2100-01-01T00:00:00Z');

// Two machines still with their entities (as after migration 040), the link shapes the live data has, a project host, a Tailscale
// status row that raises the offline alert, a webhook filtered to entities and a key that reads entities only.
function seed() {
    const conn = db.open(file);
    const a = legacyMachine(conn, 'Bramble Box', { aliases: ['bramble'], notes: 'Device. Under the stairs.' });
    const b = legacyMachine(conn, 'Hearth Lan', { kind: 'network' });
    const person = entities.create(conn, { kind: 'person', name: 'Mirabel Thorn' }, 'test').id;
    const p = projects.create(conn, { title: 'Kiln Watch', locations: [{ host: 'bramble', path: '/srv/kiln' }] }, 'test', { admin: true }).slug;
    const note = Number(conn.prepare("INSERT INTO notes (title, kind, tags, body, pinned, current_rev, created_at, created_by, updated_at, updated_by) VALUES ('Log', 'note', '[]', 'see [[entities:' || ? || ']]', 0, 1, 'x', 't', 'x', 't')").run(a).lastInsertRowid);
    rawLink(conn, ['notes', note], ['entities', a], 'mentions');
    rawLink(conn, ['entities', a], ['entities', b], 'related');
    rawLink(conn, ['entities', person], ['entities', a], 'owner');
    rawLink(conn, ['machines', a], ['entities', person], 'owner');   // the same once moved: a duplicate
    rawLink(conn, ['entities', a], ['machines', a], 'about');        // a self link once moved
    conn.prepare("INSERT INTO embeddings (domain, record_id, model, dim, vector, text_hash, title, updated_at) VALUES ('entities', ?, 'm', 1, x'00', 'h', 't', 'x')").run(String(a));
    conn.prepare("INSERT INTO machine_status (machine_id, ts_node_id, online, last_seen, synced_at) VALUES (?, 'n1', 0, '2026-01-01T00:00:00Z', 'x')").run(a);
    conn.prepare("UPDATE machine_sync SET state = 'available' WHERE id = 1").run();
    conn.prepare("INSERT INTO webhooks (name, url, domains, created_at, updated_at) VALUES ('w', 'https://example.invalid/h', '[\"entities\"]', 'x', 'x')").run();
    const key = apiKeys.create(conn, { name: 'reader', scopes: ['entities:read'] });
    conn.close();
    return { a, b, person, p, note, keyId: key.id };
}

test('migration 040: a machine made now is a record of its own, with no entity', () => {
    const conn = db.open(':memory:');
    const m = machines.create(conn, { name: 'Fresh Box', kind: 'device' }, 't');
    expect(count(conn, "SELECT COUNT(*) FROM entities WHERE kind IN ('device', 'network')")).toBe(0);
    expect(machines.get(conn, m.id)).not.toHaveProperty('entity_id');
    expect(() => entities.create(conn, { kind: 'device', name: 'Old Style' }, 't')).toThrow(/machines/i);
    expect(nameIndex.resolve(conn, 'Fresh Box').map((x) => [x.domain, x.id])).toEqual([['machines', String(m.id)]]);
    conn.close();
});

test('migration 040 on a 039 database: every machine takes its entity id; revisions, status and suggestions follow', () => {
    const raw = new Database(file);
    const dirm = path.join(__dirname, '..', 'db', 'migrations');
    raw.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const files = fs.readdirSync(dirm).filter((f) => f.endsWith('.sql')).sort();
    const step = (f) => {
        const sql = fs.readFileSync(path.join(dirm, f), 'utf8');
        const off = /^PRAGMA\s+foreign_keys\s*=\s*OFF\s*;/im.test(sql);
        if (off) raw.pragma('foreign_keys = OFF');
        raw.transaction(() => { raw.exec(sql); raw.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(f, 'x'); })();
        if (off) { expect(raw.pragma('foreign_key_check')).toEqual([]); raw.pragma('foreign_keys = ON'); }
    };
    raw.pragma('foreign_keys = ON');
    for (const f of files.filter((x) => x < '040')) step(f);
    const ins = raw.prepare("INSERT INTO entities (kind, name, aliases, notes, current_rev, created_at, updated_at, updated_by) VALUES (?, ?, '[]', NULL, 0, 'x', 'x', 'x')");
    ins.run('person', 'Filler One'); ins.run('person', 'Filler Two');
    const dev = Number(ins.run('device', 'Old Box').lastInsertRowid);
    const net = Number(ins.run('network', 'Old Net').lastInsertRowid);
    const before = raw.prepare('SELECT id, entity_id FROM machines ORDER BY entity_id').all();
    expect(before.map((r) => r.entity_id)).toEqual([dev, net]);
    expect(before[0].id).not.toBe(dev); // the record had its own small id
    raw.prepare("UPDATE machines SET role = 'Test rig' WHERE entity_id = ?").run(dev);
    raw.prepare("INSERT INTO machine_status (entity_id, ts_node_id, online, synced_at) VALUES (?, 'n9', 1, 'x')").run(dev);
    raw.prepare("INSERT INTO machine_suggestions (ts_node_id, hostname, status, entity_id, seen_at) VALUES ('n9', 'old-box', 'accepted', ?, 'x')").run(dev);
    step(files.find((f) => f.startsWith('040_')));
    expect(raw.prepare('SELECT id, entity_id, name, role FROM machines ORDER BY id').all())
        .toEqual([{ id: dev, entity_id: dev, name: 'Old Box', role: 'Test rig' }, { id: net, entity_id: net, name: 'Old Net', role: null }]);
    expect(raw.prepare('SELECT machine_id FROM machine_revisions ORDER BY machine_id').pluck().all()).toEqual([dev, net]);
    expect(raw.prepare('SELECT machine_id FROM machine_status').pluck().all()).toEqual([dev]);
    expect(raw.prepare('SELECT machine_id FROM machine_suggestions').pluck().all()).toEqual([dev]);
    // an entity no longer takes its machine with it, and no trigger makes one
    raw.prepare('DELETE FROM entities WHERE id = ?').run(dev);
    expect(raw.prepare('SELECT COUNT(*) FROM machines').pluck().get()).toBe(2);
    ins.run('device', 'Newer Box');
    expect(raw.prepare('SELECT COUNT(*) FROM machines').pluck().get()).toBe(2);
    raw.close();
});

test('before the apply: an old device entity already is its machine for links, graph, names and search', () => {
    const { a, person } = seed();
    const conn = db.open(file);
    expect(redirects.target(conn, a)).toEqual({ domain: 'machines', id: String(a) });
    expect(redirects.target(conn, person)).toBeNull();
    links.add(conn, { from: { domain: 'entities', id: String(person) }, to: { domain: 'entities', id: String(a) }, rel: 'uses' }, 'test');
    expect(conn.prepare("SELECT to_domain, to_id FROM links WHERE rel = 'uses'").get()).toEqual({ to_domain: 'machines', to_id: String(a) });
    expect(graph.neighborhood(conn, { domain: 'entities', id: String(a) }).center).toBe(`machines:${a}`);
    expect(nameIndex.resolve(conn, 'bramble').map((x) => x.domain)).toEqual(['machines']);
    expect(() => entities.update(conn, a, { notes: 'x' }, 't')).toThrow(/machines/i);
    conn.close();
});

test('the dry run checks everything and writes nothing', () => {
    seed();
    const out = run();
    expect(out).toMatch(/dry run, rolled back/);
    expect(out).toMatch(/invariants: ok/);
    expect(out).toMatch(/mirrors=2 /);
    const conn = db.open(file);
    expect(count(conn, "SELECT COUNT(*) FROM entities WHERE kind IN ('device', 'network')")).toBe(2);
    expect(count(conn, 'SELECT COUNT(*) FROM entity_redirects')).toBe(0);
    conn.close();
});

test('apply: links move (duplicates and self links dropped), old ids resolve, hosts and alerts unchanged; a second run does nothing', () => {
    const s = seed();
    let conn = db.open(file);
    const alertsBefore = tailscale.offlineItems(conn, ALERT_NOW).map((i) => i.id);
    expect(alertsBefore).toEqual([expect.stringMatching(new RegExp(`^machines:${s.a}:offline-`))]);
    const linksBefore = count(conn, 'SELECT COUNT(*) FROM links');
    conn.close();

    const out = run('--apply');
    expect(out).toMatch(/\(APPLIED\)/);
    expect(out).toMatch(/links_moved=2 links_deduped=1 links_self_dropped=1/);
    expect(out).toMatch(/webhooks_widened=1/);
    expect(out).toMatch(new RegExp(`api keys ${s.keyId}`));

    conn = db.open(file);
    expect(count(conn, "SELECT COUNT(*) FROM entities WHERE kind IN ('device', 'network')")).toBe(0);
    expect(count(conn, 'SELECT COUNT(*) FROM links')).toBe(linksBefore - 2);
    expect(count(conn, "SELECT COUNT(*) FROM links WHERE from_domain = 'entities' AND from_id IN (?, ?) OR to_domain = 'entities' AND to_id IN (?, ?)", String(s.a), String(s.b), String(s.a), String(s.b))).toBe(0);
    expect(links.listFor(conn, 'machines', String(s.a), {}).links.length).toBe(3);
    // old entities:N still works, through entity_redirects
    expect(redirects.target(conn, s.a)).toEqual({ domain: 'machines', id: String(s.a) });
    expect(links.listFor(conn, 'entities', String(s.a), {}).record).toMatchObject({ domain: 'machines', id: String(s.a) });
    expect(count(conn, "SELECT COUNT(*) FROM entity_redirects WHERE domain = 'machines'")).toBe(2);
    // the machine kept its name, aliases and description, and has a revision with its naming
    expect(machines.get(conn, 'bramble')).toMatchObject({ id: s.a, name: 'Bramble Box', description: 'Device. Under the stairs.' });
    expect(machines.history(conn, s.a)[0]).toMatchObject({ source: 'import' });
    // project host, Tailscale state and the offline alert are untouched
    const loc = projects.get(conn, s.p).locations[0];
    expect(loc).toMatchObject({ host_id: s.a, host: 'Bramble Box' });
    expect(loc.unlinked).toBeUndefined();
    expect(machines.get(conn, s.a).online).toBe(false);
    expect(tailscale.offlineItems(conn, ALERT_NOW).map((i) => i.id)).toEqual(alertsBefore);
    expect(tailscale.offlineItems(conn, ALERT_NOW)[0].ref).toEqual({ domain: 'machines', id: String(s.a) });
    expect(JSON.parse(conn.prepare('SELECT domains FROM webhooks').pluck().get())).toEqual(['entities', 'machines']);
    expect(JSON.parse(conn.prepare('SELECT scopes FROM api_keys WHERE id = ?').pluck().get(s.keyId))).toEqual(['entities:read']);
    expect(count(conn, "SELECT COUNT(*) FROM embeddings WHERE domain = 'entities' AND record_id = ?", String(s.a))).toBe(0);
    conn.close();

    const again = run('--apply');
    expect(again).toMatch(/mirrors=0 /);
    expect(again).toMatch(/links_moved=0 /);
    expect(again).toMatch(/invariants: ok/);
});

test('--grant-machines-read adds machines:read to keys that read entities only', () => {
    const s = seed();
    expect(run('--apply', '--grant-machines-read')).toMatch(/scopes_granted=1/);
    const conn = db.open(file);
    expect(JSON.parse(conn.prepare('SELECT scopes FROM api_keys WHERE id = ?').pluck().get(s.keyId))).toEqual(['entities:read', 'machines:read']);
    conn.close();
});

test('refuses a database whose migrations are not applied', () => {
    const raw = new Database(file);
    raw.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    raw.close();
    let msg = '';
    try { run(); } catch (e) { msg = String(e.stderr); }
    expect(msg).toMatch(/migrations not applied/);
});
