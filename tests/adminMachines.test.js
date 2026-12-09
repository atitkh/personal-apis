// The dashboard's machines API: an admin session. Every machine here is invented.
const KEY = 'm'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const db = require('../db');
const projects = require('../services/projects');
const { seedMachines } = require('./fixtures/machines');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
let agent;
let ids;
beforeAll(async () => {
    const conn = db.get();
    ids = seedMachines(conn, ['Rack One', 'Mesh:network'], { 'Rack One': { aliases: ['rack1'] } });
    projects.create(conn, { title: 'Zorblax Console', locations: [{ host: 'rack1', path: '/srv/zorblax' }], deployments: [{ host: 'Rack One', url: 'http://zorblax.example', port: 8081 }] }, 'seed');
    conn.prepare("UPDATE machine_sync SET state = 'available' WHERE id = 1").run();
    conn.prepare(`INSERT INTO machine_status (machine_id, ts_node_id, ts_hostname, dns_name, os, online, last_seen, tailnet_ips, synced_at) VALUES (?, 'nodeABC', 'rack-host', 'rack-host.tail1234.ts.net', 'linux', 1, '2026-11-28T09:00:00Z', '["100.101.102.103"]', 'now')`).run(ids['Rack One']);
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => db.close());

test('needs a session for reads and the X-Requested-With header for changes', async () => {
    await request(app).get('/admin/api/machines').expect(401);
    await request(app).patch('/admin/api/machines/rack1').set(H).send({ role: 'x' }).expect(401);
    await agent.patch('/admin/api/machines/rack1').send({ role: 'x' }).expect(403);
});

test('list with totals and filters; get with hosts, history and the admin-only Tailscale block', async () => {
    const l = (await agent.get('/admin/api/machines').expect(200)).body;
    expect(l.machines.map((m) => [m.name, m.kind, m.online, m.host_count])).toEqual([['Rack One', 'device', true, 1], ['Mesh', 'network', null, 0]]);
    expect(l.totals).toMatchObject({ machines: 2, devices: 1, networks: 1, online: 1, tracked: 1 });
    expect((await agent.get('/admin/api/machines?kind=network').expect(200)).body.total).toBe(1);
    expect((await agent.get('/admin/api/machines?online=1').expect(200)).body.machines[0].name).toBe('Rack One');
    const one = (await agent.get('/admin/api/machines/rack1').expect(200)).body;
    expect(one).toMatchObject({ name: 'Rack One', revisions: 1, hosts: { count: 1 }, tailscale: { online: true, hostname: 'rack-host', ips: ['100.101.102.103'] } });
    expect(one.history).toEqual([expect.objectContaining({ rev: 1, source: 'create', current: true })]);
    expect((await agent.get('/admin/api/machines/mesh').expect(200)).body.tailscale).toBeNull();
    await agent.get('/admin/api/machines/nope').expect(404);
    expect((await agent.get('/admin/api/machines/rack1/hosts').expect(200)).body.projects[0]).toMatchObject({ slug: 'zorblax-console', uses: ['location', 'deployment'] });
});

test('patch, unchanged, refusals, restore, history; audited with field names only', async () => {
    const r = (await agent.patch('/admin/api/machines/rack1').set(H).send({ role: 'canary-role-granite', os: 'Ubuntu 24.04', site: 'home' }).expect(200)).body;
    expect(r).toMatchObject({ status: 'updated', rev: 2, fields: ['role', 'os', 'site'] });
    expect((await agent.patch('/admin/api/machines/rack1').set(H).send({ site: 'home' }).expect(200)).body.status).toBe('unchanged');
    expect((await agent.patch('/admin/api/machines/rack1').set(H).send({ entity_id: 5 }).expect(400)).body.code).toBe('bad_field');
    expect((await agent.patch('/admin/api/machines/rack1').set(H).send({ vault_ref: 'sk-live-abcdefghijkl' }).expect(400)).body.code).toBe('secret_like');
    expect((await agent.patch('/admin/api/machines/rack1').set(H).send({ site: 'moon' }).expect(400)).body.code).toBe('bad_site');
    expect((await agent.get('/admin/api/machines/rack1?rev=1').expect(200)).body).toMatchObject({ role: null, rev: 1 });
    expect((await agent.post('/admin/api/machines/rack1/restore').set(H).send({ rev: 1 }).expect(200)).body).toMatchObject({ status: 'updated', rev: 3, fields: ['role', 'os', 'site'] });
    await agent.post('/admin/api/machines/rack1/restore').set(H).send({ rev: 50 }).expect(404);
    expect((await agent.get('/admin/api/machines/rack1/history').expect(200)).body.revisions.map((h) => h.rev)).toEqual([3, 2, 1]);
    const rows = db.get().prepare("SELECT action, actor, detail FROM audit_log WHERE action LIKE 'machine_%' ORDER BY id").all();
    expect(rows.map((x) => [x.action, x.actor])).toEqual([['machine_updated', 'admin'], ['machine_restored', 'admin']]);
    expect(rows.map((x) => x.detail).join('')).not.toMatch(/canary|Ubuntu|Rack/);
});

test('create, rename, delete (refused while a project names it); no device entities', async () => {
    const made = (await agent.post('/admin/api/machines').set(H).send({ name: 'Late Box', kind: 'device', aliases: ['late'] }).expect(201)).body;
    expect(made).toMatchObject({ status: 'created', kind: 'device', rev: 1 });
    expect((await agent.post('/admin/api/machines').set(H).send({ name: 'LATE' }).expect(409)).body.code).toBe('exists');
    expect((await agent.patch(`/admin/api/machines/${made.id}`).set(H).send({ name: 'Later Box' }).expect(200)).body.fields).toEqual(['name']);
    expect((await agent.get('/admin/api/machines/later-box').expect(200)).body).toMatchObject({ id: made.id, name: 'Later Box' });
    expect(db.get().prepare("SELECT COUNT(*) AS n FROM entities WHERE kind IN ('device', 'network')").get().n).toBe(0);
    expect((await agent.delete('/admin/api/machines/rack1').set(H).send({ confirm: true }).expect(409)).body.code).toBe('in_use');
    await agent.delete(`/admin/api/machines/${made.id}`).set(H).send({}).expect(400);
    expect((await agent.get(`/admin/api/machines/${made.id}/delete-preview`).expect(200)).body.counts).toEqual({ links: 0, revisions: 2, hosts: 0 });
    expect((await agent.delete(`/admin/api/machines/${made.id}`).set(H).send({ confirm: true }).expect(200)).body.status).toBe('deleted');
    await agent.get('/admin/api/machines/later-box').expect(404);
    const rows = db.get().prepare("SELECT action, detail FROM audit_log WHERE action IN ('machine_created', 'machine_deleted') ORDER BY id").all();
    expect(rows.map((x) => x.action)).toEqual(['machine_created', 'machine_deleted']);
    expect(rows.map((x) => x.detail).join('')).not.toMatch(/Late/);
});

test('works while the domain is switched off', async () => {
    require('../services/domains').setEnabled(db.get(), 'machines', false, 'test');
    await agent.get('/admin/api/machines').expect(200);
    require('../services/domains').setEnabled(db.get(), 'machines', true, 'test');
});
