process.env.HUB_DB_FILE = ':memory:';

// Machines domain (stage 9): the service, the auto-created records, the computed hosts view. Every machine here is invented.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const db = require('../db');
const machines = require('../services/machines');
const entities = require('../services/entities');
const projects = require('../services/projects');
const { seedMachines } = require('./fixtures/machines');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const err = (fn) => { try { fn(); } catch (e) { return e; } return null; };
const count = (sql, ...a) => conn.prepare(sql).get(...a).n;

describe('machines are records of their own (migration 040)', () => {
    test('made by create, not by entities; a new machine starts at revision 1 with empty fields', () => {
        seedMachines(conn, ['Zed Box', 'Lan:network']);
        entities.create(conn, { kind: 'person', name: 'Somebody' }, 't');
        entities.create(conn, { kind: 'service', name: 'Some Service' }, 't');
        expect(machines.list(conn).machines.map((m) => [m.name, m.kind])).toEqual([['Zed Box', 'device'], ['Lan', 'network']]);
        const m = machines.get(conn, 'Zed Box');
        expect(m).toMatchObject({ role: null, os: null, cpu: null, ram: null, gpu: null, storage: null, site: null, owner: null, access_notes: null, vault_ref: null, rev: 1, online: null });
        expect(machines.history(conn, m.id)).toEqual([expect.objectContaining({ rev: 1, source: 'create', current: true })]);
        expect(count("SELECT COUNT(*) AS n FROM entities WHERE kind IN ('device', 'network')")).toBe(0);
        expect(err(() => entities.create(conn, { kind: 'device', name: 'Old Style' }, 't')).code).toBe('machine_kind');
    });

    test('name and kind are checked; one name or alias belongs to one machine, any kind, any case', () => {
        seedMachines(conn, ['Dock Host'], { 'Dock Host': { aliases: ['dock'] } });
        expect(err(() => machines.create(conn, { kind: 'device' }, 't')).code).toBe('bad_name');
        expect(err(() => machines.create(conn, { name: 'X', kind: 'phone' }, 't')).code).toBe('bad_kind');
        expect(err(() => machines.create(conn, { name: 'X', colour: 'red' }, 't')).code).toBe('bad_field');
        for (const input of [{ name: 'dock host', kind: 'network' }, { name: 'DOCK' }, { name: 'Other', aliases: ['Dock Host'] }]) {
            const e = err(() => machines.create(conn, input, 't'));
            expect([e.status, e.code]).toEqual([409, 'exists']);
        }
        const o = machines.create(conn, { name: 'Other', aliases: ['other.lan'], description: 'A spare.', role: 'Spare' }, 't');
        expect(machines.get(conn, o.id)).toMatchObject({ name: 'Other', kind: 'device', aliases: ['other.lan'], description: 'A spare.', role: 'Spare', rev: 1 });
        expect(err(() => machines.update(conn, o.id, { name: 'Dock' }, 't')).code).toBe('exists');
    });

    test('rename, aliases, kind and description are one revision each and restore brings them back', () => {
        seedMachines(conn, ['Shifty']);
        const r = machines.update(conn, 'Shifty', { name: 'Shifty Two', aliases: ['s2'], kind: 'network', description: 'Moved.', role: 'Rig' }, 't');
        expect(r).toMatchObject({ status: 'updated', rev: 2, fields: ['name', 'aliases', 'kind', 'description', 'role'] });
        expect(machines.get(conn, 's2')).toMatchObject({ name: 'Shifty Two', slug: 'shifty-two', kind: 'network', description: 'Moved.' });
        expect(machines.get(conn, 's2', { rev: 1 })).toMatchObject({ role: null, rev: 1 });
        const back = machines.restore(conn, 's2', 2, 't');
        expect(back.status).toBe('unchanged');
        expect(machines.update(conn, 's2', { name: 'Shifty Three' }, 't').fields).toEqual(['name']);
        expect(machines.restore(conn, 'Shifty Three', 2, 't').fields).toEqual(['name']);
        expect(machines.get(conn, 's2').name).toBe('Shifty Two');
    });

    test('delete: refused while a project names it; links, status and revisions go with it', () => {
        const ids = seedMachines(conn, ['Gone Box', 'Busy Box']);
        machines.update(conn, 'Gone Box', { role: 'x' }, 't');
        const p = entities.create(conn, { kind: 'person', name: 'Somebody' }, 't').id;
        require('../services/links').add(conn, { from: { domain: 'entities', id: String(p) }, to: { domain: 'machines', id: String(ids['Gone Box']) }, rel: 'owner' }, 't');
        projects.create(conn, { title: 'Busy', locations: [{ host: 'Busy Box', path: '/srv' }] }, 't', { admin: true });
        expect(err(() => machines.remove(conn, 'Gone Box', {})).code).toBe('confirm_required');
        expect(machines.removalPreview(conn, 'Gone Box').counts).toEqual({ links: 1, revisions: 2, hosts: 0 });
        expect(machines.remove(conn, 'Gone Box', { confirm: true }).status).toBe('deleted');
        expect(count('SELECT COUNT(*) AS n FROM machine_revisions WHERE machine_id = ?', ids['Gone Box'])).toBe(0);
        expect(count("SELECT COUNT(*) AS n FROM links WHERE to_domain = 'machines'")).toBe(0);
        expect([err(() => machines.remove(conn, 'Busy Box', { confirm: true })).status, err(() => machines.remove(conn, 'Busy Box', { confirm: true })).code]).toEqual([409, 'in_use']);
    });

    test('the migration backfills existing entities and is safe to run on a database that has some', () => {
        const file = path.join(require('os').tmpdir(), `pa9-${process.pid}-${Date.now()}.db`);
        const raw = new Database(file);
        const dir = path.join(__dirname, '..', 'db', 'migrations');
        raw.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
        const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
        for (const f of files.filter((x) => x < '034')) {
            const sql = fs.readFileSync(path.join(dir, f), 'utf8');
            if (/^PRAGMA\s+foreign_keys\s*=\s*OFF\s*;/im.test(sql)) raw.pragma('foreign_keys = OFF');
            raw.transaction(() => { raw.exec(sql); raw.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(f, 'x'); })();
            raw.pragma('foreign_keys = ON');
        }
        const ins = raw.prepare("INSERT INTO entities (kind, name, aliases, notes, current_rev, created_at, updated_at, updated_by) VALUES (?, ?, '[]', ?, 0, 'x', 'x', 'x')");
        ins.run('device', 'Old Box', 'Device. Some note'); ins.run('network', 'Old Net', null); ins.run('person', 'Old Person', null);
        raw.exec(fs.readFileSync(path.join(dir, files.find((f) => f.startsWith('034_'))), 'utf8'));
        expect(raw.prepare('SELECT COUNT(*) AS n FROM machines').get().n).toBe(2);
        expect(raw.prepare('SELECT COUNT(*) AS n FROM machine_revisions WHERE rev = 1').get().n).toBe(2);
        expect(raw.prepare('SELECT notes FROM entities WHERE name = ?').get('Old Box').notes).toBe('Device. Some note');
        raw.close();
        fs.unlinkSync(file);
    });
});

describe('addressing', () => {
    test('by id, name, alias and slug, any case; a name two old rows share is a 409', () => {
        const ids = seedMachines(conn, ['Dock Host', 'Twin'], { 'Dock Host': { aliases: ['dock', 'dock.lan'] } });
        const m = machines.get(conn, 'dock');
        expect(m.id).toBe(ids['Dock Host']);
        expect(machines.get(conn, String(m.id)).id).toBe(m.id);
        expect(machines.get(conn, 'DOCK HOST').id).toBe(m.id);
        expect(machines.get(conn, 'dock-host').id).toBe(m.id);
        expect(machines.get(conn, 'DOCK.LAN').id).toBe(m.id);
        // data from before the unique-name rule can still hold a shared name: reads refuse to guess
        conn.prepare("INSERT INTO machines (name, aliases, kind, current_rev, created_at, updated_at, updated_by) VALUES ('Twin', '[]', 'network', 1, 'x', 'x', 'x')").run();
        const e = err(() => machines.get(conn, 'twin'));
        expect([e.status, e.code]).toEqual([409, 'ambiguous']);
        expect(err(() => machines.get(conn, 'nope')).status).toBe(404);
    });
});

describe('fields', () => {
    test('update, unchanged, clear and a blank field; the description stays untouched', () => {
        seedMachines(conn, ['Box'], { Box: { notes: 'Device. Plain description.' } });
        const r = machines.update(conn, 'Box', { role: '  Docker   host ', os: 'Ubuntu 24.04', cpu: 'i5-6500', ram: '16 GB', site: 'HOME', owner: 'Atit', note: 'first fill' }, 'tester', { admin: true });
        expect(r).toMatchObject({ status: 'updated', rev: 2, fields: ['role', 'os', 'cpu', 'ram', 'site', 'owner'] });
        expect(machines.get(conn, 'Box')).toMatchObject({ role: 'Docker host', site: 'home', description: 'Device. Plain description.', updated_by: 'tester' });
        expect(machines.update(conn, 'Box', { role: 'Docker host' }, 'tester').status).toBe('unchanged');
        expect(machines.update(conn, 'Box', { cpu: null, ram: '' }, 'tester').fields).toEqual(['cpu', 'ram']);
        expect(machines.get(conn, 'Box')).toMatchObject({ cpu: null, ram: null, os: 'Ubuntu 24.04' });
        expect(machines.get(conn, 'Box').description).toBe('Device. Plain description.');
    });

    test('bad input: site, empty body, old entity fields, long text', () => {
        seedMachines(conn, ['Box']);
        expect(err(() => machines.update(conn, 'Box', { site: 'moon' }, 't')).code).toBe('bad_site');
        expect(err(() => machines.update(conn, 'Box', {}, 't')).code).toBe('bad_request');
        expect(err(() => machines.update(conn, 'Box', { notes: 'X' }, 't')).code).toBe('bad_field');
        expect(err(() => machines.update(conn, 'Box', { entity_id: 3 }, 't')).code).toBe('bad_field');
        expect(err(() => machines.update(conn, 'Box', { role: 'x'.repeat(201) }, 't')).code).toBe('bad_request');
        expect(err(() => machines.update(conn, 'Box', { cpu: ['x'] }, 't')).code).toBe('bad_request');
    });

    test('access_notes and vault_ref refuse secret-looking text', () => {
        seedMachines(conn, ['Box']);
        for (const [k, v] of [['vault_ref', 'pak_abcdef123456'], ['vault_ref', 'sk-live-abc'], ['access_notes', 'login with 12345678 as pin'], ['access_notes', 'token abcdef0123456789abcdef0123'], ['access_notes', 'AKIAABCDEFGH']]) {
            const e = err(() => machines.update(conn, 'Box', { [k]: v }, 't'));
            expect([e.code, e.extra.field]).toEqual(['secret_like', k]);
        }
        expect(machines.update(conn, 'Box', { access_notes: 'SSH as the docker user, key in the vault', vault_ref: 'Docker host SSH' }, 't').status).toBe('updated');
    });

    test('history and restore as a new revision', () => {
        seedMachines(conn, ['Box']);
        machines.update(conn, 'Box', { role: 'One', gpu: 'None' }, 't');
        machines.update(conn, 'Box', { role: 'Two' }, 't');
        expect(machines.get(conn, 'Box', { rev: 2 })).toMatchObject({ role: 'One', gpu: 'None', rev: 2, revisions: 3 });
        const r = machines.restore(conn, 'Box', 2, 'tester');
        expect(r).toMatchObject({ status: 'updated', rev: 4, fields: ['role'] });
        expect(machines.get(conn, 'Box').role).toBe('One');
        expect(machines.history(conn, 'Box').map((h) => [h.rev, h.source])).toEqual([[4, 'restore'], [3, 'edit'], [2, 'edit'], [1, 'create']]);
        expect(machines.restore(conn, 'Box', 4, 'tester').status).toBe('unchanged');
        expect(machines.restore(conn, 'Box', 1, 'tester').fields).toEqual(['role', 'gpu']);
        expect(err(() => machines.restore(conn, 'Box', 99, 't')).status).toBe(404);
    });
});

describe('list and locate', () => {
    beforeEach(() => {
        seedMachines(conn, ['Alpha', 'Beta', 'Lan:network'], { Alpha: { aliases: ['alpha.lan'] } });
        machines.update(conn, 'Alpha', { role: 'Main Docker host', site: 'home', cpu: 'i5-6500', access_notes: 'plain note' }, 't');
        machines.update(conn, 'Beta', { role: 'GPU box', site: 'lab', gpu: 'RTX 3060' }, 't');
    });

    test('filters: kind, site, q (never the access notes), paging', () => {
        expect(machines.list(conn, { kind: 'network' }).machines.map((m) => m.name)).toEqual(['Lan']);
        expect(machines.list(conn, { site: 'lab' }).machines.map((m) => m.name)).toEqual(['Beta']);
        expect(machines.list(conn, { q: 'rtx' }).machines.map((m) => m.name)).toEqual(['Beta']);
        expect(machines.list(conn, { q: 'alpha.LAN' }).total).toBe(1);
        expect(machines.list(conn, { q: 'plain note' }).total).toBe(0);
        expect(machines.list(conn, { limit: 1, offset: 1 }).machines.map((m) => m.name)).toEqual(['Beta']);
        expect(machines.list(conn).machines[0].access_notes).toBeUndefined();
        expect(err(() => machines.list(conn, { site: 'x' })).code).toBe('bad_site');
        expect(err(() => machines.list(conn, { kind: 'person' })).code).toBe('bad_kind');
    });

    test('locate: name, alias, spec, project, path', () => {
        projects.create(conn, { title: 'Quux Service', locations: [{ host: 'Beta', path: '/srv/quux' }], deployments: [{ host: 'Beta', container: 'quux-web', port: 8080 }] }, 't');
        const first = (q) => machines.locate(conn, q).machines.map((m) => m.name);
        expect(first('alpha')).toEqual(['Alpha']);
        expect(first('alpha.lan')).toEqual(['Alpha']);
        expect(first('rtx 3060')).toEqual(['Beta']);
        expect(first('quux')).toEqual(['Beta']);
        expect(first('/srv/quux/app')).toEqual([]);
        expect(first('/srv/quux')).toEqual(['Beta']);
        expect(first('quux-web')).toEqual(['Beta']);
        expect(machines.locate(conn, 'quux').machines[0]).toMatchObject({ matched: expect.arrayContaining(['project']), projects: [{ slug: 'quux-service', title: 'Quux Service', uses: ['location', 'deployment'] }] });
        expect(err(() => machines.locate(conn, 'a')).code).toBe('bad_request');
    });
});

describe('hosts are computed from the projects', () => {
    test('per machine: projects, paths, deployment urls, ports and containers; host_count; never stored', () => {
        const ids = seedMachines(conn, ['Builder', 'Idle']);
        projects.create(conn, { title: 'Apple App', locations: [{ host: 'builder', path: '/home/a/apple', note: 'main copy' }], deployments: [{ host: 'Builder', url: 'https://apple.example', port: 3000, container: 'apple' }] }, 't');
        projects.create(conn, { title: 'Pear Tool', locations: [{ host: 'builder', path: '/opt/pear' }] }, 't');
        projects.create(conn, { title: 'Elsewhere', locations: [{ host: 'Idle', path: '/x' }] }, 't');
        const h = machines.hosts(conn, 'Builder');
        expect(h.count).toBe(2);
        expect(h.projects.map((p) => p.slug)).toEqual(['apple-app', 'pear-tool']);
        expect(h.projects[0]).toMatchObject({ title: 'Apple App', status: expect.any(String), uses: ['location', 'deployment'], locations: [{ path: '/home/a/apple', note: 'main copy' }], deployments: [{ url: 'https://apple.example', port: 3000, container: 'apple', note: null }] });
        expect(h.machine).toMatchObject({ id: ids.Builder, name: 'Builder', online: null });
        expect(machines.get(conn, 'Builder').host_count).toBe(2);
        expect(machines.get(conn, 'Idle').host_count).toBe(1);
        const all = machines.hostsAll(conn);
        expect(all.machines.map((m) => [m.name, m.count])).toEqual([['Builder', 2], ['Idle', 1]]);
        // a rename follows; deleting a project drops it from the view at once
        machines.update(conn, ids.Builder, { name: 'Builder Two' }, 't');
        expect(machines.hosts(conn, 'Builder Two').count).toBe(2);
        projects.remove(conn, 'pear-tool', { confirm: true });
        expect(machines.hosts(conn, 'Builder Two').count).toBe(1);
        expect(conn.prepare("SELECT sql FROM sqlite_master WHERE name = 'machines'").get().sql).not.toMatch(/host/i);
    });

    test('Tailscale state is read, not copied; the IPs stay out', () => {
        const ids = seedMachines(conn, ['Tsbox']);
        conn.prepare("UPDATE machine_sync SET state = 'available' WHERE id = 1").run();
        conn.prepare(`INSERT INTO machine_status (machine_id, ts_node_id, ts_hostname, online, last_seen, tailnet_ips, synced_at) VALUES (?, 'n1', 'tsbox', 1, '2026-11-28T10:00:00Z', '["100.64.1.2","fd7a:115c::1"]', 'now')`).run(ids.Tsbox);
        const m = machines.get(conn, 'Tsbox');
        expect(m).toMatchObject({ online: true, last_seen: '2026-11-28T10:00:00Z' });
        expect(machines.list(conn, { online: '1' }).total).toBe(1);
        expect(machines.list(conn, { online: '0' }).total).toBe(0);
        const out = JSON.stringify([m, machines.list(conn), machines.hosts(conn, 'Tsbox'), machines.hostsAll(conn), machines.locate(conn, 'tsbox')]);
        expect(out).not.toMatch(/100\.64|fd7a|n1"/);
        expect(machines.totals(conn)).toMatchObject({ machines: 1, online: 1, tracked: 1 });
    });
});
