process.env.HUB_DB_FILE = ':memory:';
process.env.HUB_SECRET_KEY = 'k'.repeat(40);

// Invented connector; the upstream is the fake server.
const request = require('supertest');
const db = require('../db');
const app = require('../app');
const upstream = require('../services/connectorClient');
const { start } = require('./fixtures/fakeMcpServer');

const H = { 'X-Requested-With': 'hub-admin' };
const KEY = 'c'.repeat(40);
process.env.ADMIN_KEY = KEY;
let agent;
let fake;
beforeAll(async () => {
    fake = await start();
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => fake.close());

test('add, discover, approve, switch, change and remove through the dashboard API; the credential and url stay out of answers and audit', async () => {
    await request(app).get('/admin/api/connectors').expect(401);
    upstream.resetBreaker();
    const c = (await agent.post('/admin/api/connectors').set(H).send({ name: 'fake', url: fake.url, secret: fake.token }).expect(201)).body;
    expect(c).toMatchObject({ name: 'fake', mode: 'off', has_secret: true });
    await agent.post('/admin/api/connectors').set(H).send({ name: 'fake', url: fake.url, secret: fake.token }).expect(409);
    expect((await agent.post(`/admin/api/connectors/${c.id}/test`).set(H).expect(200)).body).toMatchObject({ ok: true });
    const found = (await agent.post(`/admin/api/connectors/${c.id}/discover`).set(H).expect(200)).body;
    expect(found.added.length).toBeGreaterThan(0);
    const one = (await agent.get(`/admin/api/connectors/${c.id}`).expect(200)).body;
    const echo = one.tool_list.find((t) => t.name === 'echo');
    expect(echo).toMatchObject({ approved: false, exposed: false });
    await agent.post(`/admin/api/connectors/tools/${echo.id}/approve`).set(H).send({ access: 'read' }).expect(200);
    await agent.post(`/admin/api/connectors/tools/${echo.id}/approve`).set(H).send({ access: 'nope' }).expect(400);
    await agent.post(`/admin/api/connectors/${c.id}/mode`).set(H).send({ mode: 'read' }).expect(200);
    expect((await agent.get('/admin/api/connectors').expect(200)).body.connectors[0]).toMatchObject({ exposed: 1, mode: 'read' });
    fake.state.description = 'Changed text.';
    await agent.post(`/admin/api/connectors/${c.id}/discover`).set(H).expect(200);
    const after = (await agent.get(`/admin/api/connectors/${c.id}`).expect(200)).body.tool_list.find((t) => t.name === 'echo');
    expect(after).toMatchObject({ changed: true, exposed: false });
    expect(after.approved_def.description).not.toBe('Changed text.');
    await agent.post(`/admin/api/connectors/tools/${echo.id}/disable`).set(H).expect(200);
    await agent.delete(`/admin/api/connectors/${c.id}`).set(H).expect(200);
    await agent.get(`/admin/api/connectors/${c.id}`).expect(404);
    const everything = JSON.stringify(db.get().prepare("SELECT * FROM audit_log WHERE action LIKE 'connector%'").all());
    expect(everything).toContain('connector_added');
    expect(everything).not.toContain(fake.token);
    expect(everything).not.toContain(fake.url);
    expect(everything).not.toContain('Changed text');
});

test('approve all: new tools only, each with the suggested access; changed ones are left for review', async () => {
    upstream.resetBreaker();
    fake.state.description = 'Repeat some text back.';
    const c = (await agent.post('/admin/api/connectors').set(H).send({ name: 'bulk', url: fake.url, secret: fake.token }).expect(201)).body;
    await agent.post(`/admin/api/connectors/${c.id}/discover`).set(H).expect(200);
    await agent.post(`/admin/api/connectors/${c.id}/approve-new`).set(H).send({ which: 'nope' }).expect(400);
    const out = (await agent.post(`/admin/api/connectors/${c.id}/approve-new`).set(H).send({ which: 'all' }).expect(200)).body;
    expect(out.approved.length).toBeGreaterThan(1);
    expect(out.read + out.write).toBe(out.approved.length);
    const tools = (await agent.get(`/admin/api/connectors/${c.id}`).expect(200)).body.tool_list;
    expect(tools.every((t) => t.approved && t.access === t.suggested_access)).toBe(true);
    expect((await agent.post(`/admin/api/connectors/${c.id}/approve-new`).set(H).send({}).expect(200)).body.approved).toEqual([]);
    fake.state.description = 'Changed again.';
    await agent.post(`/admin/api/connectors/${c.id}/discover`).set(H).expect(200);
    const again = (await agent.post(`/admin/api/connectors/${c.id}/approve-new`).set(H).send({ which: 'all' }).expect(200)).body;
    expect(again.approved).toEqual([]);
    expect(again.skipped_changed).toBeGreaterThan(0);
    await agent.delete(`/admin/api/connectors/${c.id}`).set(H).expect(200);
});
