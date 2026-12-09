process.env.HUB_DB_FILE = ':memory:';

// Machine registry (stage 5a; migration 040): project hosts are machine records (before 040 device or network entities). Every project in this file is invented.
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const db = require('../db');
const projects = require('../services/projects');
const machines = require('../services/machines');
const entities = require('../services/entities');
const briefingHooks = require('../services/briefingHooks');
const { seedMachines } = require('./fixtures/machines');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const err = (fn) => { try { fn(); } catch (e) { return e; } return null; };
const mk = (extra = {}) => projects.create(conn, { title: 'Frobnicator Lab', status: 'active', ...extra }, 'tester');
const fileLegacy = (slug, locations, deployments = []) => {
    // A row as stage 1 stored it: free-text hosts, no host_id.
    const id = mk({ title: slug, slug }).id;
    conn.prepare('UPDATE projects SET locations = ?, deployments = ? WHERE id = ?').run(JSON.stringify(locations), JSON.stringify(deployments), id);
    return id;
};

describe('hosts are validated against the machines', () => {
    test('name or alias, any case: stores the entity id and the canonical name', () => {
        const ids = seedMachines(conn, ['Dev Box', 'tailnet:network'], { 'Dev Box': { aliases: ['devbox-1', 'builder'] } });
        mk({ locations: [{ host: 'dev box', path: '/srv/a' }, { host: 'BUILDER', path: '/srv/b' }], deployments: [{ host: 'Tailnet', url: 'http://x.example', container: 'c' }] });
        const p = projects.get(conn, 'frobnicator-lab');
        expect(p.locations.map((l) => [l.host, l.host_id])).toEqual([['Dev Box', ids['Dev Box']], ['Dev Box', ids['Dev Box']]]);
        expect(p.locations[0]).toMatchObject({ host_kind: 'device', host_aliases: ['devbox-1', 'builder'] });
        expect(p.deployments[0]).toMatchObject({ host: 'tailnet', host_id: ids.tailnet, host_kind: 'network' });
        // stored as the canonical name plus the id
        const raw = JSON.parse(conn.prepare('SELECT locations FROM projects').get().locations);
        expect(raw[1]).toEqual({ host_id: ids['Dev Box'], host: 'Dev Box', path: '/srv/b', note: null });
        expect(p.unlinked).toBeUndefined();
        expect(projects.list(conn).projects[0].unlinked_hosts).toBe(0);
    });

    test('a host_id alone works, and the get output can be sent back unchanged', () => {
        const ids = seedMachines(conn, ['Dev Box']);
        mk({ locations: [{ host_id: ids['Dev Box'], path: '/srv/a' }] });
        const p = projects.get(conn, 'frobnicator-lab');
        expect(p.locations[0].host).toBe('Dev Box');
        expect(projects.update(conn, 'frobnicator-lab', { locations: p.locations, deployments: p.deployments }, 'tester').status).toBe('unchanged');
        expect(err(() => mk({ title: 'x2', locations: [{ host_id: 99999, path: '/p' }] })).code).toBe('unknown_host');
        expect(err(() => mk({ title: 'x3', locations: [{ host_id: 'abc', path: '/p' }] })).code).toBe('bad_request');
    });

    test('the text decides when it names a machine; a host_id fills in only when it names nothing', () => {
        const ids = seedMachines(conn, ['Alpha', 'Beta']);
        mk({ locations: [{ host: 'Beta', host_id: ids.Alpha, path: '/p' }, { host: 'stale old name', host_id: ids.Alpha, path: '/q' }] });
        expect(projects.get(conn, 'frobnicator-lab').locations.map((l) => l.host)).toEqual(['Beta', 'Alpha']);
    });

    test('an unknown host is refused with the valid names and a hint to add the machine in Machines', () => {
        seedMachines(conn, ['Dev Box', 'tailnet:network']);
        entities.create(conn, { kind: 'person', name: 'Mira Delgado' }, 't'); // a person is not a machine
        entities.create(conn, { kind: 'other', name: 'Old Server' }, 't');
        for (const field of ['locations', 'deployments']) {
            const e = err(() => mk({ [field]: [field === 'locations' ? { host: 'Typo Box', path: '/p' } : { host: 'Typo Box', container: 'c' }] }));
            expect(e).toMatchObject({ status: 400, code: 'unknown_host', extra: { field, valid: ['Dev Box', 'tailnet'] } });
            expect(e.message).toMatch(/"Typo Box" is not a known machine/);
            expect(e.message).toMatch(/Valid hosts in .*: Dev Box, tailnet/);
            expect(e.message).toMatch(/added in Machines first/);
            expect(e.message).not.toMatch(/Mira|Old Server/);
        }
        expect(err(() => mk({ locations: [{ host: 'Old Server', path: '/p' }] })).code).toBe('unknown_host');
        expect(err(() => mk({ locations: [{ host: 'Mira Delgado', path: '/p' }] })).code).toBe('unknown_host');
        expect(projects.list(conn).total).toBe(0);
    });

    test('with no machines at all the message says to add one first; update refuses too', () => {
        const e = err(() => mk({ locations: [{ host: 'x', path: '/p' }] }));
        expect(e.code).toBe('unknown_host');
        expect(e.message).toMatch(/no machines yet/);
        seedMachines(conn, ['Dev Box']);
        mk({ locations: [{ host: 'Dev Box', path: '/p' }] });
        expect(err(() => projects.update(conn, 'frobnicator-lab', { deployments: [{ host: 'nope' }] }, 't')).code).toBe('unknown_host');
    });

    test('a deployment without a host (url or container only) stays valid and is not flagged', () => {
        seedMachines(conn, ['Dev Box']);
        mk({ deployments: [{ url: 'https://app.example.test' }, { container: 'web' }] });
        const p = projects.get(conn, 'frobnicator-lab');
        expect(p.deployments.map((d) => [d.host, d.host_id, d.unlinked])).toEqual([[null, null, undefined], [null, null, undefined]]);
        expect(projects.hostCheck(conn).count).toBe(0);
    });

    test('an alias that two machines share is refused as ambiguous, the exact name still works', () => {
        // machines refuse a shared alias now (migration 040); an older pair that shares one is still read as ambiguous
        seedMachines(conn, ['Alpha', 'Beta'], { Alpha: { aliases: ['shared'] } });
        conn.prepare("UPDATE machines SET aliases = '[\"shared\"]' WHERE name = 'Beta'").run();
        expect(err(() => mk({ locations: [{ host: 'shared', path: '/p' }] })).code).toBe('ambiguous_host');
        mk({ locations: [{ host: 'alpha', path: '/p' }] });
    });
});

describe('a rename of the machine follows', () => {
    test('get, list-level checks and locate show the new name; the saved name is the old one until the next save', () => {
        const ids = seedMachines(conn, ['Dev Box'], { 'Dev Box': { aliases: ['devbox-1'] } });
        mk({ locations: [{ host: 'Dev Box', path: '/srv/a' }], deployments: [{ host: 'devbox-1', container: 'c' }] });
        machines.update(conn, ids['Dev Box'], { name: 'Workshop PC' }, 't');
        const p = projects.get(conn, 'frobnicator-lab');
        expect(p.locations[0]).toMatchObject({ host: 'Workshop PC', host_id: ids['Dev Box'] });
        expect(p.deployments[0]).toMatchObject({ host: 'Workshop PC' });
        expect(p.locations[0].unlinked).toBeUndefined();
        expect(JSON.parse(conn.prepare('SELECT locations FROM projects').get().locations)[0].host).toBe('Dev Box');
        expect(projects.locate(conn, 'Workshop PC').projects[0].slug).toBe('frobnicator-lab');
        expect(projects.list(conn).projects[0].unlinked_hosts).toBe(0);
        // the old name is no longer a name of anything: it is refused now
        expect(err(() => mk({ title: 'Other', locations: [{ host: 'Dev Box', path: '/p' }] })).code).toBe('unknown_host');
    });

    test('a machine that is deleted (or no longer a device or network) turns the row into an unlinked one with its saved text', () => {
        const ids = seedMachines(conn, ['Dev Box', 'Lab Rack']);
        mk({ locations: [{ host: 'Dev Box', path: '/a' }, { host: 'Lab Rack', path: '/b' }] });
        // machines.remove refuses while a project names the machine; a row gone by other means (or an old kind change) is what this covers
        conn.prepare('DELETE FROM machines WHERE id = ?').run(ids['Dev Box']);
        conn.prepare("UPDATE machines SET kind = 'other' WHERE id = ?").run(ids['Lab Rack']);
        const p = projects.get(conn, 'frobnicator-lab');
        expect(p.locations).toEqual([
            { host: 'Dev Box', host_id: null, unlinked: true, path: '/a', note: null },
            { host: 'Lab Rack', host_id: null, unlinked: true, path: '/b', note: null }]);
        expect(projects.hostCheck(conn).count).toBe(2);
    });
});

describe('old free-text rows stay readable and are flagged', () => {
    test('get flags unlinked, the list counts them, hostCheck and the briefing name them; no text content in the briefing', () => {
        const ids = seedMachines(conn, ['Dev Box']);
        fileLegacy('legacy', [{ host: 'voltex-ubuntu', path: '/srv/x', note: null }], [{ host: 'docker host', url: null, port: null, container: 'c', note: null }]);
        mk({ title: 'Clean', slug: 'clean', locations: [{ host: 'Dev Box', path: '/p' }] });
        const p = projects.get(conn, 'legacy');
        expect(p.locations[0]).toEqual({ host: 'voltex-ubuntu', host_id: null, unlinked: true, path: '/srv/x', note: null });
        expect(p.deployments[0]).toMatchObject({ host: 'docker host', host_id: null, unlinked: true });
        const rows = Object.fromEntries(projects.list(conn).projects.map((r) => [r.slug, r.unlinked_hosts]));
        expect(rows).toEqual({ legacy: 2, clean: 0 });
        expect(projects.hostCheck(conn)).toEqual({ count: 2, unlinked: [
            { slug: 'legacy', title: 'legacy', where: 'locations', host: 'voltex-ubuntu' },
            { slug: 'legacy', title: 'legacy', where: 'deployments', host: 'docker host' }] });
        const items = briefingHooks.projects(conn, { now: new Date() }).upcoming.filter((i) => i.id.endsWith(':hosts'));
        expect(items).toEqual([{ id: 'projects:legacy:hosts', severity: 'info', text: 'legacy has 2 machine names that are not in the device registry', ref: { domain: 'projects', id: 'legacy' } }]);
        expect(ids['Dev Box']).toBeGreaterThan(0);
    });

    test('a save of other fields leaves a legacy row alone; resending its unknown host is refused; fixing it links it', () => {
        seedMachines(conn, ['Dev Box'], { 'Dev Box': { aliases: ['voltex-ubuntu'] } });
        fileLegacy('legacy', [{ host: 'voltex-ubuntu', path: '/srv/x', note: null }]);
        projects.update(conn, 'legacy', { next_step: 'do it' }, 't');
        expect(projects.get(conn, 'legacy').locations[0].unlinked).toBe(true);
        expect(err(() => projects.update(conn, 'legacy', { locations: [{ host: 'old-typo', path: '/srv/x' }] }, 't')).code).toBe('unknown_host');
        // the same text now names a machine through its alias: the save links it
        projects.update(conn, 'legacy', { locations: [{ host: 'voltex-ubuntu', path: '/srv/x' }] }, 't');
        expect(projects.get(conn, 'legacy').locations[0]).toMatchObject({ host: 'Dev Box' });
        expect(projects.get(conn, 'legacy').locations[0].unlinked).toBeUndefined();
        expect(projects.hostCheck(conn).count).toBe(0);
    });

    test('restoring a revision that holds free-text hosts works and keeps them unlinked; the import-style build keeps text too', () => {
        seedMachines(conn, ['Dev Box']);
        fileLegacy('legacy', [{ host: 'old-box', path: '/srv/x', note: null }]);
        projects.update(conn, 'legacy', { next_step: 'one' }, 't'); // revision snapshot now holds the legacy host
        projects.update(conn, 'legacy', { locations: [{ host: 'Dev Box', path: '/srv/x' }] }, 't');
        const revs = projects.history(conn, 'legacy');
        const target = revs.find((r) => r.source === 'edit' && r.rev === 2).rev;
        const r = projects.restore(conn, 'legacy', target, 't');
        expect(r.status).toBe('updated');
        expect(projects.get(conn, 'legacy').locations[0]).toMatchObject({ host: 'old-box', host_id: null, unlinked: true });
        expect(projects.build({ locations: [{ host: 'whatever', path: '/p' }] }, undefined, { verbatim: true, db: conn }).locations[0]).toEqual({ host_id: null, host: 'whatever', path: '/p', note: null });
    });
});

describe('locate finds a project by a machine name or alias', () => {
    test('exact name or alias ranks above a path hit; a fragment of a name still finds it', () => {
        seedMachines(conn, ['Orange Pi 4 Pro', 'ATIT-PC'], { 'Orange Pi 4 Pro': { aliases: ['orangepizero3w'] } });
        mk({ title: 'On The Pi', slug: 'on-the-pi', locations: [{ host: 'orange pi 4 pro', path: '/home/a/pi' }] });
        mk({ title: 'Voice Bench', slug: 'voice-bench', deployments: [{ host: 'orangepizero3w', container: 'bench' }] });
        mk({ title: 'On The PC', slug: 'on-the-pc', locations: [{ host: 'atit-pc', path: '/c/x' }] });
        const slugs = (q) => projects.locate(conn, q).projects.map((p) => p.slug).sort();
        expect(slugs('orangepizero3w')).toEqual(['on-the-pi', 'voice-bench']);
        expect(slugs('Orange Pi 4 Pro')).toEqual(['on-the-pi', 'voice-bench']);
        expect(slugs('atit-pc')).toEqual(['on-the-pc']);
        expect(slugs('orange pi')).toEqual(['on-the-pi', 'voice-bench']);
        expect(slugs('nonexistent-host')).toEqual([]);
        const hit = projects.locate(conn, 'orangepizero3w').projects.find((p) => p.slug === 'on-the-pi');
        expect(hit.locations[0]).toMatchObject({ host: 'Orange Pi 4 Pro', host_aliases: ['orangepizero3w'] });
    });

    test('an old free-text host is still found by its text', () => {
        fileLegacy('legacy', [{ host: 'mystery-box', path: '/srv/x', note: null }]);
        expect(projects.locate(conn, 'mystery-box').projects.map((p) => p.slug)).toEqual(['legacy']);
    });
});

describe('migration 028', () => {
    const DIR = path.join(__dirname, '..', 'db', 'migrations');
    const FILES = fs.readdirSync(DIR).filter((n) => n.endsWith('.sql')).sort();
    const SQL = fs.readFileSync(path.join(DIR, '028_entity_machines.sql'), 'utf8');
    const NOTES = {
        'ATIT-PC': 'Device. Laptop. On the tailnet as atit-pc.', 'Bizon GPU box': 'Device. Shared GPU server.', 'MacBook Air M2': 'Device. On the tailnet as atits-macbook-air.',
        'Meta Quest 3': 'Device. Quest 3 headset, on the tailnet as quest-3.', 'Orange Pi 4 Pro': 'Device. Armbian, hostname orangepizero3w.', TrueNAS: 'Device. NAS.',
        'voltex-ubuntu': 'Device. Docker host.', 'vortex-ubuntu': 'Device. GPU node.', 'Cloudflare tunnel': 'Network. Public access.', 'Tailscale mesh': 'Network. Private mesh.',
    };
    const ALIASES = { 'Bizon GPU box': ['Bizon'], 'Meta Quest 3': ['Quest 3'], 'Orange Pi 4 Pro': ['orangepizero3w'], 'Tailscale mesh': ['tailnet'] };

    // A database at migration 027 with the ten machines (kind other), two bystanders, revisions and links.
    function before() {
        const c = new Database(':memory:');
        c.pragma('foreign_keys = ON');
        for (const f of FILES) if (f < '028') c.exec(fs.readFileSync(path.join(DIR, f), 'utf8'));
        const add = c.prepare("INSERT INTO entities (kind, name, aliases, notes, current_rev, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, 'c', 'u', 'seed')");
        const rev = c.prepare("INSERT INTO entity_revisions (entity_id, rev, snapshot, source, actor, at) VALUES (?, 1, ?, 'create', 'seed', 'c')");
        const ids = {};
        const file = (kind, name, notes, aliases = []) => {
            ids[name] = Number(add.run(kind, name, JSON.stringify(aliases), notes).lastInsertRowid);
            rev.run(ids[name], JSON.stringify({ kind, name, aliases, notes }));
        };
        for (const [name, notes] of Object.entries(NOTES)) file('other', name, notes, ALIASES[name] || []);
        file('other', 'Plain Thing', 'Not a machine. Device. in the middle');   // prefix decides, not a mention
        file('other', 'Lowercase', 'device. lowercase prefix');                  // the prefix is exact
        file('person', 'Mira', 'Device. but a person');                          // only kind other is recolored
        file('organization', 'Lab', null);
        c.prepare("INSERT INTO links (from_domain, from_id, to_domain, to_id, rel, created_at, actor) VALUES ('entities', ?, 'entities', ?, 'related', 'c', 'seed')").run(String(ids['voltex-ubuntu']), String(ids['TrueNAS']));
        c.prepare("INSERT INTO links (from_domain, from_id, to_domain, to_id, rel, created_at, actor) VALUES ('trips', '1', 'entities', ?, 'about', 'c', 'seed')").run(String(ids.Mira));
        return { c, ids };
    }
    const snapshot = (c) => ({
        entities: c.prepare('SELECT id, kind, name, aliases, notes, current_rev, created_at FROM entities ORDER BY id').all(),
        links: c.prepare('SELECT * FROM links ORDER BY id').all(),
        revs: c.prepare('SELECT entity_id, rev, source FROM entity_revisions ORDER BY entity_id, rev').all(),
    });

    test('the ten machines become device (8) and network (2); only the note prefix decides; notes, names and links are untouched', () => {
        const { c, ids } = before();
        const was = snapshot(c);
        c.exec(SQL);
        const now = snapshot(c);
        const kindOf = Object.fromEntries(now.entities.map((e) => [e.name, e.kind]));
        expect(Object.entries(NOTES).map(([n]) => kindOf[n])).toEqual(['device', 'device', 'device', 'device', 'device', 'device', 'device', 'device', 'network', 'network']);
        expect(kindOf['Plain Thing']).toBe('other');
        expect(kindOf.Lowercase).toBe('other');
        expect(kindOf.Mira).toBe('person');
        expect(kindOf.Lab).toBe('organization');
        // ids, names, notes, created_at and every link exactly as before
        expect(now.entities.map(({ id, name, notes, created_at }) => ({ id, name, notes, created_at }))).toEqual(was.entities.map(({ id, name, notes, created_at }) => ({ id, name, notes, created_at })));
        expect(now.links).toEqual(was.links);
        expect(c.prepare('SELECT COUNT(*) AS n FROM entity_revisions').get().n).toBeGreaterThanOrEqual(was.revs.length);
        // the AUTOINCREMENT counter and the trigger survive the rebuild
        const next = Number(c.prepare("INSERT INTO entities (kind, name, created_at, updated_at, updated_by) VALUES ('device', 'New Box', 'c', 'u', 'x')").run().lastInsertRowid);
        expect(next).toBeGreaterThan(Math.max(...Object.values(ids)));
        c.prepare('DELETE FROM entities WHERE id = ?').run(ids['voltex-ubuntu']);
        expect(c.prepare("SELECT COUNT(*) AS n FROM links WHERE from_domain = 'entities'").get().n).toBe(0);
        expect(c.prepare("SELECT COUNT(*) AS n FROM links").get().n).toBe(1);
        c.close();
    });

    test('hostname aliases are added where the notes name them and missing; existing aliases stay', () => {
        const { c } = before();
        c.exec(SQL);
        const alias = Object.fromEntries(c.prepare('SELECT name, aliases FROM entities').all().map((e) => [e.name, JSON.parse(e.aliases)]));
        expect(alias['MacBook Air M2']).toEqual(['atits-macbook-air']);
        expect(alias['Meta Quest 3']).toEqual(['Quest 3', 'quest-3']);
        expect(alias['Orange Pi 4 Pro']).toEqual(['orangepizero3w']);
        expect(alias['ATIT-PC']).toEqual([]); // atit-pc is its name, which already matches in any case
        expect(alias['Bizon GPU box']).toEqual(['Bizon']);
        c.close();
    });

    test('each changed entity gets exactly one new revision (source migration) and its snapshot has the new kind and aliases', () => {
        const { c, ids } = before();
        c.exec(SQL);
        const revs = c.prepare("SELECT entity_id, rev, source, snapshot FROM entity_revisions WHERE source = 'migration'").all();
        expect(revs.map((r) => r.entity_id).sort((a, b) => a - b)).toEqual(Object.keys(NOTES).map((n) => ids[n]).sort((a, b) => a - b));
        const quest = revs.find((r) => r.entity_id === ids['Meta Quest 3']);
        expect(quest.rev).toBe(2);
        expect(JSON.parse(quest.snapshot)).toEqual({ kind: 'device', name: 'Meta Quest 3', aliases: ['Quest 3', 'quest-3'], notes: NOTES['Meta Quest 3'] });
        expect(c.prepare('SELECT current_rev FROM entities WHERE name = ?').get('Meta Quest 3').current_rev).toBe(2);
        expect(c.prepare('SELECT current_rev FROM entities WHERE name = ?').get('Plain Thing').current_rev).toBe(1);
        c.close();
    });

    test('idempotent: running the file again changes nothing (no rows, no revisions)', () => {
        const { c } = before();
        c.exec(SQL);
        const once = snapshot(c);
        const updated = c.prepare('SELECT id, updated_at, updated_by FROM entities ORDER BY id').all();
        c.exec(SQL);
        expect(snapshot(c)).toEqual(once);
        expect(c.prepare('SELECT id, updated_at, updated_by FROM entities ORDER BY id').all()).toEqual(updated);
        c.close();
    });

    test('through the real migrator on a file: revisions and links survive (foreign keys off during the rebuild), and a second open is a no-op', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-028-'));
        const file = path.join(dir, 'hub.db');
        let c = db.open(file);
        const a = entities.create(c, { kind: 'other', name: 'Old Machine', notes: 'Device. kept' }, 't').id;
        const b = entities.create(c, { kind: 'person', name: 'Mira' }, 't').id;
        c.prepare("INSERT INTO links (from_domain, from_id, to_domain, to_id, rel, created_at, actor) VALUES ('entities', ?, 'entities', ?, 'related', 'c', 't')").run(String(a), String(b));
        entities.update(c, a, { notes: 'Device. kept, edited' }, 't');
        // pretend 028 never ran on this file (the schema is already new, which is what a re-run must survive)
        c.prepare("DELETE FROM schema_migrations WHERE name = '028_entity_machines.sql'").run();
        c.close();
        c = db.open(file);
        expect(c.pragma('foreign_keys', { simple: true })).toBe(1);
        expect(c.prepare('SELECT kind FROM entities WHERE id = ?').get(a).kind).toBe('device');
        expect(c.prepare('SELECT rev, source FROM entity_revisions WHERE entity_id = ? ORDER BY rev').all(a)).toEqual([
            { rev: 1, source: 'create' }, { rev: 2, source: 'edit' }, { rev: 3, source: 'migration' }]);
        expect(c.prepare('SELECT COUNT(*) AS n FROM links').get().n).toBe(1);
        expect(c.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get('028_entity_machines.sql').n).toBe(1);
        expect(c.pragma('foreign_key_check')).toEqual([]);
        c.close();
        c = db.open(file);
        expect(c.prepare('SELECT COUNT(*) AS n FROM entity_revisions WHERE entity_id = ?').get(a).n).toBe(3);
        c.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('entities accept the new kinds through the service and refuse others', () => {
        // since migration 040 the kinds stay in the table for old rows but are machines: the service refuses them
        expect(err(() => entities.create(conn, { kind: 'device', name: 'Box' }, 't')).code).toBe('machine_kind');
        expect(err(() => entities.create(conn, { kind: 'network', name: 'Mesh' }, 't')).code).toBe('machine_kind');
        expect(err(() => entities.create(conn, { kind: 'gadget', name: 'x' }, 't')).code).toBe('bad_kind');
        expect(entities.KINDS).toEqual(['person', 'project', 'organization', 'topic', 'device', 'network', 'service', 'paper', 'other']);
    });
});
