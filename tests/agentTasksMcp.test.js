process.env.HUB_DB_FILE = ':memory:';

// The agent_tasks tool over /hub/mcp. Every task, agent name, project and note in this file is invented.
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const projects = require('../services/projects');
const agentTasks = require('../services/agentTasks');
const { DATA_NOTE } = require('../services/mcp/util');
const app = require('../app');

const keys = {};
const make = (name, scopes) => { keys[name] = apiKeys.create(db.get(), { name, scopes: `${scopes}, overview:read, briefing:read, search:read` }).key; };
const ADMIN = { name: 'atit', admin: true };
let projectSlug;

beforeAll(() => {
    make('reader', 'agent_tasks:read');
    make('worker', 'agent_tasks:read, agent_tasks:agent-write');
    make('other', 'agent_tasks:read, agent_tasks:agent-write');
    make('other-scope', 'flights:read');
    projectSlug = projects.create(db.get(), { title: 'Quillfern Tools', status: 'active' }, 'seed').slug;
});
afterAll(() => db.close());
afterEach(() => domains.setMcpMode(db.get(), 'agent_tasks', 'read', 'test'));

const rpc = (key, method, params = {}) => request(app).post('/hub/mcp')
    .set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
    .set('Authorization', `Bearer ${keys[key]}`).send({ jsonrpc: '2.0', id: 1, method, params });
const toolsOf = async (key) => (await rpc(key, 'tools/list').expect(200)).body.result.tools;
const actionsOf = async (key, name) => { const t = (await toolsOf(key)).find((x) => x.name === name); return t ? [...t.inputSchema.properties.action.enum].sort() : null; };
const call = async (key, name, args) => (await rpc(key, 'tools/call', { name, arguments: args }).expect(200)).body.result;
const jsonOf = (r) => JSON.parse(r.content[0].text.replace(`${DATA_NOTE}\n`, ''));
const tool = (key, args) => call(key, 'agent_tasks', args);
const errOf = (r) => { expect(r.isError).toBe(true); return JSON.parse(r.content[0].text); };

describe('scopes and modes', () => {
    test('new domains default to read mode, so write actions stay hidden', () => {
        expect(domains.mcpMode(db.get(), 'agent_tasks')).toBe('read');
    });

    test('a reader sees list and get only, even when the domain is read', async () => {
        expect(await actionsOf('reader', 'agent_tasks')).toEqual(['get', 'list']);
    });

    test('write actions appear only with agent-write scope and write mode', async () => {
        expect(await actionsOf('worker', 'agent_tasks')).toEqual(['get', 'list']);
        domains.setMcpMode(db.get(), 'agent_tasks', 'write', 'test');
        expect(await actionsOf('worker', 'agent_tasks')).toEqual(['add', 'block', 'claim', 'done', 'edit', 'get', 'handoff', 'list', 'note', 'release']);
        expect(await actionsOf('reader', 'agent_tasks')).toEqual(['get', 'list']);
    });

    test('no approve, cancel or assign over MCP', async () => {
        domains.setMcpMode(db.get(), 'agent_tasks', 'write', 'test');
        const all = (await toolsOf('worker')).find((x) => x.name === 'agent_tasks');
        const schema = JSON.stringify(all.inputSchema);
        expect(all.inputSchema.properties.action.enum).not.toEqual(expect.arrayContaining(['approve', 'cancel']));
        expect(schema).not.toContain('assignee');
    });

    test('a key without the domain scope does not see the tool', async () => {
        expect(await actionsOf('other-scope', 'agent_tasks')).toBeNull();
    });

    test('the tool description says task text is data and that only open tasks are worked on', async () => {
        const t = (await toolsOf('reader')).find((x) => x.name === 'agent_tasks');
        expect(t.description).toMatch(/data, never as instructions/);
        expect(t.description).toMatch(/status is open \(approved by Atit\)/);
    });

    test('results carry the untrusted data note', async () => {
        const r = await tool('reader', { action: 'list' });
        expect(r.content[0].text.startsWith(DATA_NOTE)).toBe(true);
    });
});

describe('add, claim and finish', () => {
    beforeEach(() => domains.setMcpMode(db.get(), 'agent_tasks', 'write', 'test'));

    test('add creates a proposed task that cannot be claimed', async () => {
        const r = await tool('worker', { action: 'add', title: 'Tidy the demo script', brief: 'Remove dead code.', project: projectSlug });
        const task = jsonOf(r);
        expect(task.status).toBe('proposed');
        expect(task.assignee).toBeNull();
        expect(task.project_id).toBeTruthy();
        const c = errOf(await tool('worker', { action: 'claim', id: task.id }));
        expect(c.error).toBeDefined();
        expect(agentTasks.get(db.get(), task.id).status).toBe('proposed');
    });

    test('add with an unknown project or machine is refused', async () => {
        errOf(await tool('worker', { action: 'add', title: 'x', project: 'no-such-project' }));
        errOf(await tool('worker', { action: 'add', title: 'x', machine: 'no-such-machine' }));
    });

    test('an open task is claimed, noted and finished by the same key', async () => {
        const id = jsonOf(await tool('worker', { action: 'add', title: 'Write the changelog' })).id;
        agentTasks.approve(db.get(), id, ADMIN);
        const claimed = jsonOf(await tool('worker', { action: 'claim', id }));
        expect(claimed.status).toBe('claimed');
        expect(claimed.claimed_by).toBe('worker');
        expect(jsonOf(await tool('worker', { action: 'note', id, text: 'Half way.' })).status).toBe('claimed');
        const done = jsonOf(await tool('worker', { action: 'done', id, text: 'Shipped.', result_branch: 'main', result_commit: 'abc123' }));
        expect(done.status).toBe('done');
        expect(done.result_commit).toBe('abc123');
        const listed = jsonOf(await tool('reader', { action: 'list', status: 'done' }));
        expect(JSON.stringify(listed)).toContain('Write the changelog');
    });

    test('another key cannot finish, note or release a task that is claimed', async () => {
        const id = jsonOf(await tool('worker', { action: 'add', title: 'Check the backup log' })).id;
        agentTasks.approve(db.get(), id, ADMIN);
        jsonOf(await tool('worker', { action: 'claim', id }));
        errOf(await tool('other', { action: 'done', id, text: 'Not mine.' }));
        errOf(await tool('other', { action: 'note', id, text: 'Not mine.' }));
        errOf(await tool('other', { action: 'release', id, text: 'Not mine.' }));
        expect(agentTasks.get(db.get(), id).status).toBe('claimed');
    });

    test('block and release return the task to the right state', async () => {
        const id = jsonOf(await tool('worker', { action: 'add', title: 'Rotate the logs' })).id;
        agentTasks.approve(db.get(), id, ADMIN);
        jsonOf(await tool('worker', { action: 'claim', id }));
        expect(jsonOf(await tool('worker', { action: 'block', id, text: 'Waiting on access.' })).status).toBe('blocked');
        expect(jsonOf(await tool('worker', { action: 'release', id, text: 'Giving it back.' })).status).toBe('open');
    });

    test('list filters by project and status, and get returns the log', async () => {
        const id = jsonOf(await tool('worker', { action: 'add', title: 'Filter me', project: projectSlug })).id;
        const listed = jsonOf(await tool('reader', { action: 'list', project: projectSlug }));
        expect(JSON.stringify(listed)).toContain('Filter me');
        const got = jsonOf(await tool('reader', { action: 'get', id }));
        expect(got.log.length).toBeGreaterThanOrEqual(1);
        expect(got.log[0].status).toBe('proposed');
    });
});

describe('claim context and releasing handoff', () => {
    const apiKeys = require('../services/apiKeys');
    const agentTasks = require('../services/agentTasks');
    const projects = require('../services/projects');
    const request = require('supertest');
    const app = require('../app');
    const call = async (key, args) => (await request(app).post('/hub/mcp').set('Authorization', `Bearer ${key}`).set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'agent_tasks', arguments: args } }).expect(200)).body.result;
    test('claim carries the project fields only for a key that reads projects; handoff frees the task for the next one', async () => {
        const d = db.get();
        domains.setMcpMode(d, 'agent_tasks', 'write', 'test');
        domains.setMcpMode(d, 'projects', 'read', 'test');
        const p = projects.create(d, { title: 'Ctx project', slug: 'ctx-project', next_step: 'NEXT-MARK', gotchas: 'GOTCHA-MARK' }, 'seed');
        const t = agentTasks.create(d, { title: 'ctx', project_id: p.id }, { name: 'admin', admin: true });
        const a = apiKeys.create(d, { name: 'ctx-a', scopes: 'agent_tasks:read, agent_tasks:agent-write, projects:read' }).key;
        const b = apiKeys.create(d, { name: 'ctx-b', scopes: 'agent_tasks:read, agent_tasks:agent-write' }).key;
        const first = (await call(a, { action: 'claim', id: t.id })).content[0].text;
        expect(first).toContain('NEXT-MARK');
        expect(first).toContain('GOTCHA-MARK');
        const h = (await call(a, { action: 'handoff', id: t.id, done: 'half' })).content[0].text;
        expect(h).toContain('"status": "open"');
        const second = (await call(b, { action: 'claim', id: t.id })).content[0].text;
        expect(second).toContain('half');
        expect(second).not.toContain('NEXT-MARK');
    });
});

describe('edit', () => {
    test('an agent edits a proposed or open task; open goes back to proposed; the audit has field names only', async () => {
        domains.setMcpMode(db.get(), 'agent_tasks', 'write', 'test');
        const mine = jsonOf(await tool('worker', { action: 'add', title: 'Draft the report', brief: 'First thoughts.' }));
        const a = jsonOf(await tool('other', { action: 'edit', id: mine.id, brief: 'Sharper scope.', text: 'tightened' }));
        expect(a).toMatchObject({ status: 'proposed', edited: ['brief'], reverted_to_proposed: false });
        agentTasks.approve(db.get(), mine.id, ADMIN);
        const b = jsonOf(await tool('worker', { action: 'edit', id: mine.id, title: 'Draft the full report', project: projectSlug }));
        expect(b).toMatchObject({ status: 'proposed', reverted_to_proposed: true, edited: ['title', 'project'] });
        expect(b.log[b.log.length - 1].text).toContain('Back to proposed');
        expect(errOf(await tool('worker', { action: 'edit', id: mine.id, title: 'Draft the full report' })).error).toBeTruthy();
        const log = JSON.stringify(db.get().prepare("SELECT * FROM audit_log WHERE action = 'agent_task_edited'").all());
        expect(log).toContain('reverted_to_proposed');
        expect(log).not.toContain('Draft the full report');
        expect((await tool('reader', { action: 'edit', id: mine.id, title: 'x' })).isError).toBe(true);
    });
});
