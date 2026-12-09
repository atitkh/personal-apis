process.env.HUB_DB_FILE = ':memory:';

// Machines over REST (/hub/machines) and MCP (tool `machines`), plus the search, links, graph and embeddings hooks.
// Every machine and project here is invented.
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const machines = require('../services/machines');
const entities = require('../services/entities');
const projects = require('../services/projects');
const links = require('../services/links');
const search = require('../services/search');
const graph = require('../services/graph');
const embeddings = require('../services/embeddings');
const { DATA_NOTE } = require('../services/mcp/util');
const { seedMachines } = require('./fixtures/machines');
const app = require('../app');

const keys = {};
const make = (name, scopes) => { keys[name] = apiKeys.create(db.get(), { name, scopes: `${scopes}, overview:read, briefing:read, search:read` }).key; };
let ids;

beforeAll(() => {
    make('reader', 'machines:read');
    make('editor', 'machines:read, machines:agent-write');
    make('api', 'machines:read, machines:api-write');
    make('write-only', 'machines:api-write');
    make('other', 'flights:read');
    const conn = db.get();
    ids = seedMachines(conn, ['Rack One', 'Spare Box', 'Mesh:network'], { 'Rack One': { aliases: ['rack1', 'rack1.lan'], notes: 'Device. A test rack.' } });
    machines.update(conn, 'Rack One', { role: 'Main Docker host', os: 'Ubuntu 24.04', cpu: 'i5-6500', ram: '16 GB', site: 'home', owner: 'Atit', access_notes: 'SSH as docker, key in the vault', vault_ref: 'Rack One SSH' }, 'seed', { admin: true });
    machines.update(conn, 'Spare Box', { role: 'Spare', site: 'lab' }, 'seed');
    projects.create(conn, { title: 'Zorblax Console', locations: [{ host: 'rack1', path: '/srv/zorblax' }], deployments: [{ host: 'Rack One', url: 'http://zorblax.example', port: 8081, container: 'zorblax-web' }] }, 'seed');
    conn.prepare("UPDATE machine_sync SET state = 'available' WHERE id = 1").run();
    conn.prepare(`INSERT INTO machine_status (machine_id, ts_node_id, ts_hostname, online, last_seen, tailnet_ips, synced_at) VALUES (?, 'nodeABC', 'tsname-xyz', 1, '2026-11-28T09:00:00Z', '["100.101.102.103"]', 'now')`).run(ids['Rack One']);
});
afterAll(() => db.close());
afterEach(() => domains.setMcpMode(db.get(), 'machines', 'read', 'test'));

const as = (key) => ({
    get: (u) => request(app).get(u).set('Authorization', `Bearer ${keys[key]}`),
    patch: (u, b) => request(app).patch(u).set('Authorization', `Bearer ${keys[key]}`).send(b),
    post: (u, b) => request(app).post(u).set('Authorization', `Bearer ${keys[key]}`).send(b),
    delete: (u) => request(app).delete(u).set('Authorization', `Bearer ${keys[key]}`),
});

describe('REST /hub/machines', () => {
    test('scopes: read for reads, api-write plus read for writes, nothing for other keys', async () => {
        await as('reader').get('/hub/machines').expect(200);
        await as('other').get('/hub/machines').expect(403);
        await as('reader').patch('/hub/machines/rack1', { role: 'x' }).expect(403);
        await as('editor').patch('/hub/machines/rack1', { role: 'x' }).expect(403); // agent-write is the tool's, not the API's
        await as('write-only').patch('/hub/machines/rack1', { role: 'x' }).expect(403);
        await request(app).get('/hub/machines').expect(401);
    });

    test('list, filters, get by id | name | alias, hosts, locate, history', async () => {
        const l = (await as('reader').get('/hub/machines').expect(200)).body;
        expect(l.machines.map((m) => m.name)).toEqual(['Rack One', 'Spare Box', 'Mesh']);
        expect(l.machines[0]).toMatchObject({ role: 'Main Docker host', site: 'home', online: true, host_count: 1, kind: 'device' });
        expect(l.machines[0].access_notes).toBeUndefined();
        expect((await as('reader').get('/hub/machines?site=lab').expect(200)).body.machines.map((m) => m.name)).toEqual(['Spare Box']);
        expect((await as('reader').get('/hub/machines?online=1').expect(200)).body.total).toBe(1);
        expect((await as('reader').get('/hub/machines?kind=network').expect(200)).body.total).toBe(1);
        await as('reader').get('/hub/machines?site=moon').expect(400);
        const byAlias = (await as('reader').get('/hub/machines/RACK1.lan').expect(200)).body;
        expect(byAlias).not.toHaveProperty('entity_id');
        expect(byAlias).toMatchObject({ id: ids['Rack One'], name: 'Rack One', description: 'Device. A test rack.', access_notes: 'SSH as docker, key in the vault', vault_ref: 'Rack One SSH', online: true, last_seen: '2026-11-28T09:00:00Z' });
        expect((await as('reader').get(`/hub/machines/${byAlias.id}`).expect(200)).body.name).toBe('Rack One');
        expect((await as('reader').get(`/hub/machines/${ids['Rack One']}`).expect(200)).body.name).toBe('Rack One');
        await as('reader').get('/hub/machines/nope').expect(404);
        const h = (await as('reader').get('/hub/machines/rack-one/hosts').expect(200)).body;
        expect(h).toMatchObject({ count: 1, projects: [{ slug: 'zorblax-console', locations: [{ path: '/srv/zorblax' }], deployments: [{ url: 'http://zorblax.example', port: 8081, container: 'zorblax-web' }] }] });
        expect((await as('reader').get('/hub/machines/hosts').expect(200)).body.machines.map((m) => [m.name, m.count])).toEqual([['Rack One', 1], ['Spare Box', 0], ['Mesh', 0]]);
        expect((await as('reader').get('/hub/machines/locate?q=zorblax-web').expect(200)).body.machines[0].name).toBe('Rack One');
        await as('reader').get('/hub/machines/locate?q=x').expect(400);
        expect((await as('reader').get('/hub/machines/rack1/history').expect(200)).body.revisions.map((r) => r.rev)).toEqual([2, 1]);
    });

    test('no network address anywhere in REST output', async () => {
        const out = [];
        for (const u of ['/hub/machines', '/hub/machines/rack1', '/hub/machines/rack1/hosts', '/hub/machines/hosts', '/hub/machines/locate?q=rack', '/hub/machines/rack1/history', '/hub/search?q=rack&mode=keyword']) out.push(JSON.stringify((await as('reader').get(u).expect(200)).body));
        expect(out.join('')).not.toMatch(/100\.101|nodeABC|tsname-xyz/);
    });

    test('api-write: update fields, unchanged, restore; refuses old entity fields and secrets; audited without values', async () => {
        const r = (await as('api').patch('/hub/machines/spare-box', { gpu: 'None', note: 'checked' }).expect(200)).body;
        expect(r).toMatchObject({ status: 'updated', fields: ['gpu'], rev: 3 });
        expect((await as('api').patch('/hub/machines/spare-box', { gpu: 'None' }).expect(200)).body.status).toBe('unchanged');
        await as('api').patch('/hub/machines/spare-box', { notes: 'Renamed' }).expect(400);
        await as('api').patch('/hub/machines/spare-box', { name: 'Rack One' }).expect(409);
        const sec = await as('api').patch('/hub/machines/spare-box', { vault_ref: 'pak_abcdef0123456789' }).expect(400);
        expect(sec.body.error).toBe('secret_like');
        await as('api').patch('/hub/machines/spare-box', { site: 'moon' }).expect(400);
        expect((await as('api').post('/hub/machines/spare-box/restore', { rev: 2 }).expect(200)).body).toMatchObject({ status: 'updated', fields: ['gpu'], rev: 4 });
        expect((await as('reader').get('/hub/machines/spare-box').expect(200)).body.gpu).toBeNull();
        await as('api').post('/hub/machines/spare-box/restore', { rev: 99 }).expect(404);
        const rows = db.get().prepare("SELECT action, detail FROM audit_log WHERE action LIKE 'machine_%' ORDER BY id").all();
        expect(rows.map((x) => x.action)).toEqual(['machine_updated', 'machine_restored']);
        expect(rows.map((x) => x.detail).join('')).not.toMatch(/None|checked|spare/i);
        expect(JSON.parse(rows[0].detail)).toMatchObject({ id: expect.any(Number), rev: 3, fields: ['gpu'] });
    });

    test('POST creates with api-write (a taken name is a 409); there is no DELETE', async () => {
        await as('reader').post('/hub/machines', { name: 'Fresh' }).expect(403);
        await as('api').post('/hub/machines', { name: 'rack1' }).expect(409);
        const made = (await as('api').post('/hub/machines', { name: 'Fresh Pi', kind: 'device', role: 'Sensor' }).expect(201)).body;
        expect(made).toMatchObject({ status: 'created', kind: 'device', rev: 1 });
        await as('api').delete('/hub/machines/spare-box').expect(404);
        expect((await as('reader').get('/hub/machines').expect(200)).body.total).toBe(4);
        db.get().prepare('DELETE FROM machines WHERE id = ?').run(made.id);
    });

    test('the domain switched off answers like the others', async () => {
        domains.setEnabled(db.get(), 'machines', false, 'test');
        const r = await as('reader').get('/hub/machines');
        expect([r.status, r.body.error]).not.toEqual([200, undefined]);
        domains.setEnabled(db.get(), 'machines', true, 'test');
        await as('reader').get('/hub/machines').expect(200);
    });
});

describe('MCP tool machines', () => {
    const rpc = (key, method, params = {}) => request(app).post('/hub/mcp')
        .set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
        .set('Authorization', `Bearer ${keys[key]}`).send({ jsonrpc: '2.0', id: 1, method, params });
    const toolOf = async (key) => (await rpc(key, 'tools/list').expect(200)).body.result.tools.find((x) => x.name === 'machines');
    const actionsOf = async (key) => { const t = await toolOf(key); return t ? [...t.inputSchema.properties.action.enum].sort() : null; };
    const call = async (key, args) => (await rpc(key, 'tools/call', { name: 'machines', arguments: args }).expect(200)).body.result;
    const jsonOf = (r) => JSON.parse(r.content[0].text.replace(`${DATA_NOTE}\n`, ''));
    const errOf = (r) => { expect(r.isError).toBe(true); return JSON.parse(r.content[0].text).error; };

    test('read mode lists the four reads; write mode adds add and edit only with agent-write', async () => {
        expect(await actionsOf('reader')).toEqual(['get', 'hosts', 'list', 'locate']);
        expect(await actionsOf('write-only')).toBeNull();
        expect(await actionsOf('other')).toBeNull();
        expect(await actionsOf('editor')).toEqual(['get', 'hosts', 'list', 'locate']);
        domains.setMcpMode(db.get(), 'machines', 'write', 'test');
        expect(await actionsOf('editor')).toEqual(['add', 'edit', 'get', 'hosts', 'list', 'locate']);
        expect(await actionsOf('api')).toEqual(['get', 'hosts', 'list', 'locate']); // api-write is not the tool's scope
        const t = await toolOf('editor');
        expect(t.inputSchema.properties.action.enum.join(' ')).not.toMatch(/delete|remove|restore/);
        expect(Object.keys(t.inputSchema.properties)).toEqual(expect.arrayContaining(['kind', 'aliases', 'new_name', 'description', 'id']));
        const r = await rpc('editor', 'tools/call', { name: 'machines', arguments: { action: 'delete', name: 'Rack One' } }).expect(200);
        expect(r.body.result.isError || r.body.error).toBeTruthy();
        domains.setMcpMode(db.get(), 'machines', 'off', 'test');
        expect(await actionsOf('reader')).toBeNull();
    });

    test('results carry the data note; list, get by name | alias | id | old entity_id, hosts, locate', async () => {
        const l = await call('reader', { action: 'list', site: 'home' });
        expect(l.content[0].text.startsWith(DATA_NOTE)).toBe(true);
        expect(jsonOf(l)).toMatchObject({ count: 1, total: 1, machines: [{ name: 'Rack One', online: true }] });
        expect(jsonOf(await call('reader', { action: 'list', online: 0 })).total).toBe(0);
        const g = jsonOf(await call('reader', { action: 'get', name: 'RACK1' }));
        expect(g).toMatchObject({ name: 'Rack One', role: 'Main Docker host', vault_ref: 'Rack One SSH', online: true, host_count: 1 });
        expect(jsonOf(await call('reader', { action: 'get', entity_id: ids['Rack One'] })).name).toBe('Rack One');
        expect(jsonOf(await call('reader', { action: 'get', id: ids['Rack One'] })).name).toBe('Rack One');
        expect(errOf(await call('reader', { action: 'get', name: 'nope' }))).toBe('not_found');
        expect(errOf(await call('reader', { action: 'get' }))).toBe('bad_request');
        expect(jsonOf(await call('reader', { action: 'hosts', name: 'rack1' })).projects[0]).toMatchObject({ slug: 'zorblax-console', deployments: [{ port: 8081 }] });
        expect(jsonOf(await call('reader', { action: 'hosts' })).machines.map((m) => m.count)).toEqual([1, 0, 0]);
        expect(jsonOf(await call('reader', { action: 'locate', q: '/srv/zorblax' })).machines[0]).toMatchObject({ name: 'Rack One', matched: ['path'] });
        expect(errOf(await call('reader', { action: 'locate' }))).toBe('bad_request');
        expect(JSON.stringify(await call('reader', { action: 'get', name: 'rack1' }))).not.toMatch(/100\.101|nodeABC/);
    });

    test('add and edit in write mode (rename, aliases, kind); secrets refused; audit has no values', async () => {
        domains.setMcpMode(db.get(), 'machines', 'write', 'test');
        expect(jsonOf(await call('editor', { action: 'edit', name: 'Mesh', role: 'LAN', site: 'home', note: 'why' }))).toMatchObject({ status: 'updated', fields: ['role', 'site'] });
        expect(jsonOf(await call('editor', { action: 'edit', entity_id: ids.Mesh, site: null })).fields).toEqual(['site']);
        expect(machines.get(db.get(), 'Mesh')).toMatchObject({ role: 'LAN', site: null, updated_by: 'editor' });
        expect(errOf(await call('editor', { action: 'edit', name: 'Mesh', vault_ref: 'sk-live-abcdefghijklmnop' }))).toBe('secret_like');
        expect(errOf(await call('editor', { action: 'edit', name: 'Mesh' }))).toBe('bad_request');
        expect(jsonOf(await call('editor', { action: 'edit', name: 'Mesh', new_name: 'Mesh Net', aliases: ['meshy'] })).fields).toEqual(['name', 'aliases']);
        expect(machines.get(db.get(), 'meshy')).toMatchObject({ name: 'Mesh Net', kind: 'network' });
        expect(jsonOf(await call('editor', { action: 'edit', name: 'meshy', new_name: 'Mesh' })).fields).toEqual(['name']);
        expect(errOf(await call('editor', { action: 'add', name: 'rack1' }))).toBe('exists');
        const added = jsonOf(await call('editor', { action: 'add', name: 'Agent Box', kind: 'device', aliases: ['abox'], role: 'Test' }));
        expect(added).toMatchObject({ status: 'created', kind: 'device' });
        expect(machines.get(db.get(), 'abox')).toMatchObject({ name: 'Agent Box', role: 'Test', updated_by: 'editor' });
        db.get().prepare('DELETE FROM machines WHERE id = ?').run(added.id);
        const a = db.get().prepare("SELECT detail FROM audit_log WHERE action = 'mcp_call' ORDER BY id DESC LIMIT 1").get();
        expect(a.detail).not.toMatch(/LAN|sk-live/);
    });

    test('a read-only key cannot edit even in write mode', async () => {
        domains.setMcpMode(db.get(), 'machines', 'write', 'test');
        const r = await rpc('reader', 'tools/call', { name: 'machines', arguments: { action: 'edit', name: 'Mesh', role: 'nope' } }).expect(200);
        expect(r.body.result.isError || r.body.error).toBeTruthy();
        expect(machines.get(db.get(), 'Mesh').role).not.toBe('nope');
    });
});

describe('search, links, graph, embeddings', () => {
    const conn = () => db.get();

    test('search finds machines by name, alias, role, spec and description; never the access notes', () => {
        const hit = (q, o) => search.search(conn(), q, { domains: ['machines', 'entities'], ...o }).groups.map((g) => [g.domain, g.results.map((r) => r.id)]);
        expect(hit('docker')).toEqual([['machines', [String(ids['Rack One'])]]]);
        expect(hit('rack1.lan')).toEqual([['machines', [String(ids['Rack One'])]]]);
        expect(hit('i5-6500')).toEqual([['machines', [String(ids['Rack One'])]]]);
        expect(search.search(conn(), 'key in the vault').total).toBe(0);
        expect(search.search(conn(), 'Rack One SSH').total).toBe(0);
        // a reader without machines finds no machine (there is no entity for it any more)
        expect(hit('docker', { domains: undefined, visible: ['entities'] })).toEqual([]);
        expect(search.search(conn(), 'rack', { domains: ['machines', 'entities'] }).groups[0].results[0]).toMatchObject({ title: 'Rack One', id: String(ids['Rack One']) });
    });

    test('links describe a machine by its id; graph draws it as one node', () => {
        const id = String(ids['Rack One']);
        expect(links.DESCRIBE.machines(conn(), id)).toMatchObject({ title: 'Rack One', kind: 'device' });
        expect(links.DESCRIBE.machines(conn(), String(ids['Spare Box']) + '0')).toBeFalsy();
        links.add(conn(), { from: { domain: 'machines', id }, to: { domain: 'projects', id: 'zorblax-console' }, rel: 'related' }, 'test');
        links.add(conn(), { from: { domain: 'machines', id }, to: { domain: 'machines', id: String(ids['Spare Box']) }, rel: 'related' }, 'test');
        expect(() => links.add(conn(), { from: { domain: 'entities', id }, to: { domain: 'machines', id: String(ids['Spare Box']) }, rel: 'other' }, 'test')).toThrow(); // no such entity
        const n = graph.neighborhood(conn(), { domain: 'machines', id, depth: 1 });
        const keys2 = n.nodes.map((x) => `${x.domain}:${x.id}`).sort();
        expect(keys2).toEqual([`machines:${id}`, 'projects:zorblax-console', `machines:${ids['Spare Box']}`].sort());
        expect(n.edges).toHaveLength(2);
        const un = graph.unlinked(conn(), { domain: 'machines' });
        expect(un.counts.machines).toEqual({ total: 3, unlinked: 1 });
        expect(graph.unlinked(conn(), { domain: 'entities' }).counts.entities.total).toBe(0); // devices and networks are machines
    });

    test('embeddings source: machines without the access notes or the vault name', () => {
        const rows = embeddings.SOURCES.machines(conn());
        expect(rows.map((r) => r.title)).toEqual(expect.arrayContaining(['Rack One', 'Spare Box', 'Mesh']));
        const rack = rows.find((r) => r.title === 'Rack One');
        expect(rack.text).toMatch(/Main Docker host.*Ubuntu 24.04.*i5-6500/);
        expect(JSON.stringify(rows)).not.toMatch(/key in the vault|Rack One SSH|100\.101/);
    });

    test('domain registry: private, on by default, MCP read, stats', () => {
        const d = domains.list(conn()).find((x) => x.name === 'machines');
        expect(d).toMatchObject({ sensitivity: 'private', enabled: true, mcpMode: 'read', records: 3, recordLabel: 'machines' });
    });
});
