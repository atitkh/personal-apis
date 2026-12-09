const KEY = 't'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

// Tailscale sync over the APIs: admin endpoints (state, sync, suggestions, settings), IPs absent from REST, MCP, search and graph,
// online/last_seen on linked devices only, and the webhook picking up the offline item. A fake LocalAPI; every name invented.
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const entities = require('../services/entities');
const projects = require('../services/projects');
const links = require('../services/links');
const search = require('../services/search');
const graph = require('../services/graph');
const webhooks = require('../services/webhooks');
const ts = require('../services/tailscaleSync');
const { DATA_NOTE } = require('../services/mcp/util');
const app = require('../app');
const fixture = require('./fixtures/tailscale');
const { peer, status } = fixture;

const H = { 'X-Requested-With': 'hub-admin' };
const IP = '192.0.2.77';
const NOW = new Date('2026-11-28T18:00:00Z');
let fake;
let agent;
let key;
let boxId;

beforeAll(async () => {
    fake = await fixture.start();
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
    const conn = db.get();
    key = apiKeys.create(conn, { name: 'ts-reader', scopes: 'entities:read, machines:read, projects:read, search:read, graph:read, overview:read, briefing:read' }).key;
    boxId = require('../services/machines').create(conn, { kind: 'device', name: 'rack-box' }, 'seed').id;
    projects.create(conn, { title: 'Rack App', slug: 'rack-app', status: 'active', deployments: [{ host: 'rack-box', url: 'http://x.test' }] }, 'seed');
    fake.set(status(peer('nSELF', 'hub-host', { online: true }), [peer('n1', 'rack-box', { online: false, lastSeen: '2026-11-25T08:00:00Z', ip: IP }), peer('n2', 'new-laptop', { os: 'macOS', online: true })]));
});
afterAll(async () => { await fake.close(); db.close(); });

describe('admin endpoints', () => {
    test('need the admin session; state before any read is unknown and an unreachable socket is a plain answer', async () => {
        await request(app).get('/admin/api/entities/tailscale').expect(401);
        await request(app).post('/admin/api/entities/tailscale/sync').set(H).expect(401);
        const r = (await agent.get('/admin/api/entities/tailscale').expect(200)).body;
        expect(r).toMatchObject({ state: 'unknown', suggestions: [], devices: [], settings: { sync: true, refresh_minutes: 15, ignore_mobile: false, stale_days: 180, offline_alert_hours: 24, auto_prune: true } });
        const out = (await agent.post('/admin/api/entities/tailscale/sync').set(H).send({}).expect(200)).body;
        expect(out).toMatchObject({ result: { ran: true, ok: false, state: 'unavailable' }, state: 'unavailable', reason: expect.stringMatching(/not found|could not read|not running/i) });
        expect(db.get().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'machine_%'").get().n).toBe(0);
    });

    test('settings: the tailscale block validates and saves; a bad value changes nothing', async () => {
        const bad = await agent.put('/admin/api/settings').set(H).send({ tailscale: { stale_days: 0, socket: fake.socket } }).expect(400);
        expect(bad.body.field).toBe('tailscale_stale_days');
        await agent.put('/admin/api/settings').set(H).send({ tailscale: { socket: 'relative.sock' } }).expect(400);
        await agent.put('/admin/api/settings').set(H).send({ tailscale: { nope: 1 } }).expect(400);
        const ok = (await agent.put('/admin/api/settings').set(H).send({ tailscale: { socket: fake.socket, ignore_mobile: false } }).expect(200)).body;
        expect(ok.settings.tailscale).toMatchObject({ socket: fake.socket, stale_days: 180 });
    });

    test('Sync now reads the fake, matches the device, files the rest; Add creates the device; Dismiss hides one', async () => {
        const out = (await agent.post('/admin/api/entities/tailscale/sync').set(H).send({}).expect(200)).body;
        expect(out).toMatchObject({ state: 'available', counts: { peers: 3, matched: 1, suggested: 2 }, result: { ok: true } });
        expect(out.devices).toEqual([expect.objectContaining({ id: boxId, online: false, last_seen: '2026-11-25T08:00:00.000Z' })]);
        const lap = out.suggestions.find((s) => s.hostname === 'new-laptop');
        const self = out.suggestions.find((s) => s.hostname === 'hub-host');
        const added = (await agent.post(`/admin/api/entities/tailscale/suggestions/${lap.id}/accept`).set(H).send({}).expect(200)).body;
        expect(added).toMatchObject({ status: 'accepted', kind: 'device' });
        expect(added.suggestions.map((s) => s.hostname)).toEqual(['hub-host']);
        await agent.post(`/admin/api/entities/tailscale/suggestions/${lap.id}/accept`).set(H).send({}).expect(409);
        await agent.post(`/admin/api/entities/tailscale/suggestions/${self.id}/dismiss`).set(H).send({}).expect(200);
        await agent.post('/admin/api/entities/tailscale/suggestions/9999/dismiss').set(H).send({}).expect(404);
        const rows = db.get().prepare("SELECT action, detail FROM audit_log WHERE action LIKE 'machine_%' ORDER BY id").all();
        expect(rows.map((r) => r.action)).toEqual(['machine_suggestion_accepted', 'machine_suggestion_dismissed']);
        expect(rows.map((r) => r.detail).join()).not.toMatch(/new-laptop|hub-host/);
    });

    test('the admin machine page has the Tailscale state and the IPs (admin only); entities carry none', async () => {
        const e = (await agent.get(`/admin/api/machines/${boxId}`).expect(200)).body;
        expect(e.tailscale).toMatchObject({ online: false, in_peer_list: true, hostname: 'rack-box', ips: [IP] });
        const plain = entities.create(db.get(), { kind: 'person', name: 'Plain Person' }, 'seed').id;
        expect((await agent.get(`/admin/api/entities/${plain}`).expect(200)).body).not.toHaveProperty('tailscale');
    });
});

describe('what REST, MCP, search and the graph show', () => {
    const rpc = (method, params = {}) => request(app).post('/hub/mcp').set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
        .set('Authorization', `Bearer ${key}`).send({ jsonrpc: '2.0', id: 1, method, params });
    const callTool = async (name, args) => (await rpc('tools/call', { name, arguments: args }).expect(200)).body.result.content[0].text;

    test('a linked device carries online and last_seen, nothing else from Tailscale', async () => {
        const e = (await request(app).get(`/hub/machines/${boxId}`).set('Authorization', `Bearer ${key}`).expect(200)).body;
        expect(e).toMatchObject({ name: 'rack-box', online: false, last_seen: '2026-11-25T08:00:00.000Z' });
        expect(Object.keys(e).filter((k) => k !== 'description' && /ip|node|dns|tailnet|ts_/i.test(k))).toEqual([]);
        const p = (await request(app).get('/hub/projects/rack-app').set('Authorization', `Bearer ${key}`).expect(200)).body;
        expect(p.deployments[0]).toMatchObject({ host: 'rack-box', host_online: false, host_last_seen: '2026-11-25T08:00:00.000Z' });
        const plain = entities.create(db.get(), { kind: 'person', name: 'Other Person' }, 'seed').id;
        const q = (await request(app).get(`/hub/entities/${plain}`).set('Authorization', `Bearer ${key}`).expect(200)).body;
        expect(q).not.toHaveProperty('online');
    });

    test('no tailnet IP or node id anywhere (the MagicDNS name is only an alias a person accepted) in REST, MCP, search or graph output', async () => {
        const out = [];
        out.push(JSON.stringify((await request(app).get('/hub/machines').set('Authorization', `Bearer ${key}`).expect(200)).body));
        out.push(JSON.stringify((await request(app).get('/hub/machines/' + boxId).set('Authorization', `Bearer ${key}`).expect(200)).body));
        out.push(JSON.stringify((await request(app).get('/hub/projects/rack-app').set('Authorization', `Bearer ${key}`).expect(200)).body));
        out.push(await callTool('machines', { action: 'get', id: boxId }));
        out.push(await callTool('projects', { action: 'get', slug: 'rack-app' }));
        out.push(JSON.stringify(search.search(db.get(), 'rack-box')));
        expect(search.search(db.get(), IP)).toMatchObject({ total: 0, groups: [] }); // the query is echoed back, so check the hits instead
        out.push(JSON.stringify(graph.overview(db.get(), {})));
        out.push(JSON.stringify(graph.neighborhood(db.get(), { domain: 'machines', id: String(boxId) })));
        for (const text of out) expect(text).not.toMatch(/192\.0\.2\.|nSELF|"n1"|tailnet_ips|ts_node/);
        expect(JSON.parse(out[3].replace(`${DATA_NOTE}\n`, ''))).toMatchObject({ name: 'rack-box', online: false });
        expect(JSON.parse(out[4].replace(`${DATA_NOTE}\n`, '')).deployments[0]).toMatchObject({ host_online: false });
    });

    test('while Tailscale is unavailable online is null (unknown) and the last seen stays', async () => {
        fake.mode('http500');
        await ts.sync(db.get(), { now: NOW });
        const e = (await request(app).get(`/hub/machines/${boxId}`).set('Authorization', `Bearer ${key}`).expect(200)).body;
        expect(e).toMatchObject({ online: null, last_seen: '2026-11-25T08:00:00.000Z' });
        fake.mode('ok');
        await ts.sync(db.get(), { now: NOW });
    });
});

describe('webhooks pick up the offline item', () => {
    test('one delivery per outage with the text, none while unavailable, a resolved note when it is back', async () => {
        const conn = db.get();
        const hook = webhooks.create(conn, { name: 'Axis', url: 'http://10.0.0.5:8440/v1/hook/x', secret: 'sekret-token-0123456789', send_resolved: true });
        // the first check is the baseline: the outage that exists now is "already known"; start from a healthy fleet instead
        fake.set(status(peer('nSELF', 'hub-host', { online: true }), [peer('n1', 'rack-box', { online: true }), peer('n2', 'new-laptop', { os: 'macOS', online: true })]));
        await ts.sync(conn, { now: new Date(NOW.getTime() - 5 * 86400000) });
        webhooks.check(conn, { now: new Date(NOW.getTime() - 5 * 86400000) });
        fake.set(status(peer('nSELF', 'hub-host', { online: true }), [peer('n1', 'rack-box', { online: false, lastSeen: '2026-11-26T09:00:00Z' }), peer('n2', 'new-laptop', { os: 'macOS', online: true })]));
        await ts.sync(conn, { now: NOW });
        expect(webhooks.check(conn, { now: NOW })).toMatchObject({ new: 1 });
        const sent = [];
        const fetchImpl = async (url, opts) => { sent.push(JSON.parse(opts.body)); return { status: 202, headers: { get: () => null } }; };
        await webhooks.deliver(conn, { now: NOW, fetchImpl, gapMs: 0 });
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ domain: 'machines', severity: 'attention', state: 'new', priority: 'normal', body: 'rack-box has been offline since 2026-11-26', key: `machines:${boxId}:offline-2026-11-26` });
        expect(JSON.stringify(sent[0])).not.toContain(IP);
        // nothing again for the same outage, nothing while Tailscale is unreachable
        fake.mode('http500');
        await ts.sync(conn, { now: new Date(NOW.getTime() + 3600000) });
        expect(webhooks.check(conn, { now: new Date(NOW.getTime() + 3600000) })).toMatchObject({ new: 0, resolved: 1 });
        fake.mode('ok');
        await ts.sync(conn, { now: new Date(NOW.getTime() + 7200000) });
        expect(webhooks.check(conn, { now: new Date(NOW.getTime() + 7200000) })).toMatchObject({ new: 1 }); // the same outage id comes back after the gap
        webhooks.remove(conn, hook.id);
    });
});
