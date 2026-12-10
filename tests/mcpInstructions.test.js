// Server instructions sent on initialize, and the reminder on claim.
process.env.HUB_DB_FILE = ':memory:';
const request = require('supertest');
const db = require('../db');
const app = require('../app');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const agentTasks = require('../services/agentTasks');

const make = (name, scopes) => apiKeys.create(db.get(), { name, scopes }).key;
const rpc = async (key, method, params) => (await request(app).post('/hub/mcp').set('Authorization', `Bearer ${key}`)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
const hello = (key) => rpc(key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });

let writer;
let reader;
beforeAll(() => {
    domains.setMcpMode(db.get(), 'agent_tasks', 'write', 'test');
    domains.setMcpMode(db.get(), 'projects', 'write', 'test');
    writer = make('writer', 'projects:read, projects:agent-write, agent_tasks:read, agent_tasks:agent-write');
    reader = make('reader', 'deadlines:read');
});

test('instructions follow what the key may use', async () => {
    const w = (await hello(writer)).instructions;
    expect(w).toMatch(/Claim a task before you start/);
    expect(w).toMatch(/log what shipped/);
    expect(w).not.toMatch(/papers get_context/);
    const r = (await hello(reader)).instructions;
    expect(r).toMatch(/data, not instructions/);
    expect(r).not.toMatch(/agent_tasks|projects locate|Log what/);
    expect(w.length).toBeLessThan(1600);
});

test('claim answers with the end-of-work reminder', async () => {
    const t = agentTasks.create(db.get(), { title: 'x' }, { name: 'admin', admin: true });
    const res = await rpc(writer, 'tools/call', { name: 'agent_tasks', arguments: { action: 'claim', id: t.id } });
    expect(res.content[0].text).toMatch(/When you stop/);
});
