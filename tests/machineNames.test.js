process.env.HUB_DB_FILE = ':memory:';

// Machines S5a: the record owns name, aliases, kind, slug and description. Every machine here is invented.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const db = require('../db');
const machines = require('../services/machines');
const entities = require('../services/entities');
const nameIndex = require('../services/lib/namehooks');

const DIR = path.join(__dirname, '..', 'db', 'migrations');
const record = (c, entityId) => c.prepare('SELECT name, aliases, kind, slug, description FROM machines WHERE entity_id = ?').get(entityId);

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

test('migration 039 copies the entity into existing records and slugs are unique', () => {
    const old = new Database(':memory:');
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
    const at = files.findIndex((f) => f.startsWith('039'));
    for (const f of files.slice(0, at)) old.exec(fs.readFileSync(path.join(DIR, f), 'utf8'));
    const add = old.prepare(`INSERT INTO entities (kind, name, aliases, notes, current_rev, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, 'x', 'x', 't')`);
    add.run('device', 'Zed Box', '["zed"]', 'A box.');
    add.run('network', 'Zed Box', '[]', null);
    old.exec(fs.readFileSync(path.join(DIR, files[at]), 'utf8'));
    machines.fillSlugs(old);
    expect(record(old, 1)).toEqual({ name: 'Zed Box', aliases: '["zed"]', kind: 'device', slug: 'zed-box', description: 'A box.' });
    expect(record(old, 2)).toMatchObject({ kind: 'network', slug: 'zed-box-2' });
    old.close();
});

test('rename and aliases from the dashboard reach the record, the entity and the name index', () => {
    const e = entities.create(conn, { kind: 'device', name: 'Zed Box' }, 't');
    expect(record(conn, e.id)).toMatchObject({ name: 'Zed Box', slug: 'zed-box', kind: 'device' });
    const r = machines.update(conn, 'Zed Box', { name: 'Big Rig', aliases: ['rig', 'tower'] }, 'admin', { admin: true });
    expect(r).toMatchObject({ status: 'updated', fields: ['name', 'aliases'] });
    expect(record(conn, e.id)).toMatchObject({ name: 'Big Rig', aliases: '["rig","tower"]', slug: 'big-rig' });
    expect(entities.get(conn, e.id)).toMatchObject({ name: 'Big Rig', aliases: ['rig', 'tower'] });
    for (const ref of ['tower', 'big-rig', 'BIG RIG']) expect(machines.get(conn, ref)).toMatchObject({ name: 'Big Rig', slug: 'big-rig' });
    expect(nameIndex.machines(conn)).toEqual([expect.objectContaining({ name: 'Big Rig', aliases: ['rig', 'tower'] })]);
});

test('an edit on the entity reaches the record too; agents cannot rename', () => {
    const e = entities.create(conn, { kind: 'device', name: 'Zed Box' }, 't');
    entities.update(conn, e.id, { name: 'Other', aliases: ['o'], notes: 'Now described.' }, 't');
    expect(record(conn, e.id)).toEqual({ name: 'Other', aliases: '["o"]', kind: 'device', slug: 'other', description: 'Now described.' });
    expect(() => machines.update(conn, 'o', { name: 'Nope' }, 'agent')).toThrow(/belongs to the entity/);
});

test('a name another device has is refused and nothing changes', () => {
    entities.create(conn, { kind: 'device', name: 'One' }, 't');
    const two = entities.create(conn, { kind: 'device', name: 'Two' }, 't');
    expect(() => machines.update(conn, 'Two', { name: 'one', role: 'x' }, 'admin', { admin: true })).toThrow(/already/);
    expect(record(conn, two.id).name).toBe('Two');
    expect(machines.get(conn, 'Two').role).toBeNull();
});

test('accepting a Tailscale or an entity suggestion fills the record, and its alias resolves', () => {
    const ts = require('../services/tailscaleSync');
    const id = Number(conn.prepare(`INSERT INTO machine_suggestions (hostname, dns_name, os, online, seen_at, ts_node_id, status)
        VALUES ('quill', 'quill.example.ts.net', 'linux', 1, 'x', 'n1', 'new')`).run().lastInsertRowid);
    ts.accept(conn, id, 'admin');
    expect(machines.get(conn, 'quill.example.ts.net')).toMatchObject({ name: 'quill', slug: 'quill', kind: 'device' });
    const suggestions = require('../services/entitySuggestions');
    suggestions.suggest(conn, { name: 'Attic Net' }, 't');
    suggestions.accept(conn, conn.prepare("SELECT id FROM entity_suggestions WHERE name = 'Attic Net'").get().id, { kind: 'network' }, 'admin');
    expect(machines.get(conn, 'attic-net')).toMatchObject({ name: 'Attic Net', kind: 'network' });
});
