// Errors that say what to do next, `since` on list actions, and the instruction lines about preferences and refusals.
process.env.HUB_DB_FILE = ':memory:';
const request = require('supertest');
const db = require('../db');
const app = require('../app');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const { instructionsFor } = require('../services/mcp/instructions');

let key;
const call = async (name, args) => (await request(app).post('/hub/mcp').set('Authorization', `Bearer ${key}`).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).expect(200)).body.result;
const body = (r) => { const t = r.content[0].text; return JSON.parse(t.slice(t.search(/^[[{]/m))); };

beforeAll(() => {
    const all = ['entities', 'notes', 'projects', 'papers', 'agent_tasks'];
    for (const d of all) domains.setMcpMode(db.get(), d, 'write', 'test');
    key = apiKeys.create(db.get(), { name: 'guide', scopes: all.map((d) => `${d}:read, ${d}:agent-write`).join(', ') }).key;
});

test('adding what exists names the record to use; a wrong name says how to search', async () => {
    const first = body(await call('entities', { action: 'add', kind: 'person', name: 'Dup Person' }));
    const again = await call('entities', { action: 'add', kind: 'person', name: 'Dup Person' });
    expect(again.isError).toBe(true);
    expect(body(again)).toMatchObject({ error: 'exists', existing_id: first.id || first.entity.id });
    expect(body(again).hint).toMatch(/Do not add it again/);
    const missing = await call('projects', { action: 'get', slug: 'nope-nope' });
    expect(body(missing).hint).toMatch(/Do not guess/);
});

test.each(['entities', 'notes', 'projects', 'papers', 'agent_tasks'])('%s list takes since', async (tool) => {
    const add = { entities: { action: 'add', kind: 'person', name: 'Since Person' }, notes: { action: 'add', title: 'Since note' }, projects: { action: 'add', title: 'Since project' }, agent_tasks: { action: 'add', title: 'Since task' } }[tool];
    if (add) expect((await call(tool, add)).isError).toBeFalsy();
    if (tool === 'papers') require('../services/papers').create(db.get(), { title: 'Since paper' }, 'seed');
    const listOf = (b) => (tool === 'agent_tasks' ? b : b[tool]);
    expect(listOf(body(await call(tool, { action: 'list', since: '2000-01-01T00:00:00Z' }))).length).toBeGreaterThan(0);
    expect(listOf(body(await call(tool, { action: 'list', since: '2999-01-01T00:00:00Z' })))).toEqual([]);
    expect(body(await call(tool, { action: 'list', since: 'yesterday' })).error).toBe('bad_since');
});

test('instructions mention preferences only for keys that see them, and stay short', () => {
    const everything = instructionsFor(new Map([['projects', ['note']], ['papers', ['note']], ['agent_tasks', ['claim']], ['preferences', ['list']]]));
    expect(everything).toMatch(/Check preferences/);
    expect(everything).toMatch(/do not retry/);
    expect(everything.length).toBeLessThan(1600);
    expect(instructionsFor(new Map())).not.toMatch(/Check preferences/);
});
