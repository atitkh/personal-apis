process.env.HUB_DB_FILE = ':memory:';

// Agent writes over /hub/mcp show up in the Activity feed under their filter, by record, with no content.
// Every title, note, value and task in this file is invented.
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const projects = require('../services/projects');
const papers = require('../services/papers');
const app = require('../app');
const activity = require('../routes/admin/api/activity');

const { ACTIVITY_TYPES } = activity;
const SECRET_TEXT = 'Quillfern secret sentence xyzzy';
const rpc = (key, method, params) => request(app).post('/hub/mcp').set('Authorization', `Bearer ${key}`)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method, params });
const call = async (key, name, args) => (await rpc(key, 'tools/call', { name, arguments: args }).expect(200)).body.result;

let key;
let projectSlug;
let paperSlug;

beforeAll(() => {
    key = apiKeys.create(db.get(), {
        name: 'writer',
        scopes: 'projects:agent-write, papers:agent-write, preferences:agent-write, agent_tasks:agent-write, agent_tasks:read, digests:read, projects:read, papers:read, preferences:read, overview:read, briefing:read, search:read',
    }).key;
    domains.setEnabled(db.get(), 'projects', true);
    domains.setEnabled(db.get(), 'papers', true);
    domains.setEnabled(db.get(), 'preferences', true);
    domains.setEnabled(db.get(), 'agent_tasks', true);
    for (const d of ['projects', 'papers', 'preferences', 'agent_tasks']) domains.setMcpMode(db.get(), d, 'write', 'test');
    projectSlug = projects.create(db.get(), { title: 'Quillfern Tools', status: 'active' }, 'seed').slug;
    paperSlug = papers.create(db.get(), { title: 'Quillfern Paper' }, 'seed').slug;
});
afterAll(() => db.close());

const rowsFor = (filter) => {
    const want = ACTIVITY_TYPES[filter];
    return db.get().prepare(`SELECT action, detail FROM audit_log WHERE action IN (${want.map(() => '?').join(',')}) ORDER BY id`)
        .all(...want).map((r) => ({ action: r.action, detail: JSON.parse(r.detail) }));
};

test('an MCP project note appears under projects with its slug and no text', async () => {
    const r = await call(key, 'projects', { action: 'note', slug: projectSlug, text: SECRET_TEXT });
    expect(r.isError).toBeFalsy();
    const rows = rowsFor('projects').filter((x) => x.action === 'project_logged');
    expect(rows.length).toBe(1);
    expect(rows[0].detail).toMatchObject({ slug: projectSlug, via: 'mcp' });
    expect(JSON.stringify(rows)).not.toContain(SECRET_TEXT);
});

test('an MCP paper log note appears under papers with its slug and no text', async () => {
    await call(key, 'papers', { action: 'note', slug: paperSlug, text: SECRET_TEXT });
    const rows = rowsFor('papers').filter((x) => x.action === 'paper_logged');
    expect(rows.length).toBe(1);
    expect(rows[0].detail).toMatchObject({ slug: paperSlug, via: 'mcp' });
    expect(JSON.stringify(rows)).not.toContain(SECRET_TEXT);
});

test('an MCP preference set appears under preferences with area and key and no value', async () => {
    await call(key, 'preferences', { action: 'set', area: 'work', key: 'quillfern_mode', value: SECRET_TEXT });
    const rows = rowsFor('preferences').filter((x) => x.action === 'preference_set');
    expect(rows.length).toBe(1);
    expect(rows[0].detail).toMatchObject({ key: 'quillfern_mode', area: 'work', via: 'mcp' });
    expect(JSON.stringify(rows)).not.toContain(SECRET_TEXT);
});

test('an MCP agent task add appears under agent_tasks with its id and no title or brief text', async () => {
    const r = await call(key, 'agent_tasks', { action: 'add', title: SECRET_TEXT, brief: SECRET_TEXT });
    expect(r.isError).toBeFalsy();
    const rows = rowsFor('agent_tasks').filter((x) => x.action === 'agent_task_created');
    expect(rows.length).toBe(1);
    expect(rows[0].detail.via).toBe('mcp');
    expect(rows[0].detail.id).toBeDefined();
    expect(JSON.stringify(rows)).not.toContain(SECRET_TEXT);
});

test('a write that changes nothing adds no audit row', async () => {
    const before = db.get().prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
    const unchanged = { status: 'unchanged' };
    const { afterWrite } = require('../services/mcpAudit');
    const def = { tool: 'projects', actions: { note: { write: true } } };
    afterWrite({ db: db.get(), key: { id: 1, name: 'writer' }, def, action: 'note', args: { slug: projectSlug }, data: unchanged, ip: null });
    const after = db.get().prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
    expect(after).toBe(before);
});

test('reads add only the generic mcp_call row', async () => {
    const before = db.get().prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action <> ?').get('mcp_call').n;
    await call(key, 'projects', { action: 'list' });
    const after = db.get().prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action <> ?').get('mcp_call').n;
    expect(after).toBe(before);
});

test('a read records which record it looked at (ids and slugs only), never the words it searched for', async () => {
    await call(key, 'projects', { action: 'get', slug: projectSlug });
    await call(key, 'projects', { action: 'list', q: SECRET_TEXT });
    const rows = db.get().prepare("SELECT detail FROM audit_log WHERE action = 'mcp_call' ORDER BY id DESC LIMIT 2").all().map((r) => JSON.parse(r.detail));
    expect(rows[1].ref).toEqual({ slug: projectSlug });
    expect(rows[0].ref).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain('Quillfern');
});

test('a digest is recorded by its kind and period, and by nothing that is not a period', async () => {
    const refs = async (...calls) => {
        for (const c of calls) await call(key, 'digests', c);
        return db.get().prepare("SELECT detail FROM audit_log WHERE action = 'mcp_call' ORDER BY id DESC LIMIT ?").all(calls.length).map((r) => JSON.parse(r.detail).ref).reverse();
    };
    expect(await refs({ action: 'get', period: '2026-11-08' }, { action: 'get', kind: 'weekly', period: '2026-W45' }, { action: 'recent', kind: 'daily' }, { action: 'get', period: 'Quillfern' }))
        .toEqual([{ kind: 'daily', period: '2026-11-08' }, { kind: 'weekly', period: '2026-W45' }, undefined, undefined]);
});

test('every agent write action has an audit name that some filter shows', () => {
    const { TOOLS } = require('../services/mcp/registry');
    const { NAMES } = require('../services/mcpAudit');
    const shown = new Set(Object.values(ACTIVITY_TYPES).filter(Boolean).flat());
    const missing = [];
    for (const t of TOOLS) {
        const tool = t.tool || t.domain;
        for (const [a, d] of Object.entries(t.actions)) {
            if (d.write && !(tool === 'paper_files' && a === 'upload_url') && !((tool === 'wardrobe' || tool === 'vehicles') && a === 'set_photo') && !(tool === 'vehicles' && a === 'set_model') && !(tool === 'screens' && a === 'picture') && !shown.has((NAMES[tool] || {})[a])) missing.push(`${tool}.${a}`);
        }
    }
    expect(missing).toEqual([]);
});

test('a paper file edit records its paper, and a digest edit its period, never the text', () => {
    const { afterWrite } = require('../services/mcpAudit');
    const write = (tool, args, data) => afterWrite({ db: db.get(), key: { id: 1, name: 'writer' }, def: { tool, actions: { edit: { write: true } } }, action: 'edit', args, data, ip: null });
    write('paper_files', { paper: paperSlug, path: 'paper/main.tex', replacements: [{ old: SECRET_TEXT, new: 'x' }] }, { status: 'edited' });
    write('digests', { kind: 'daily', period: '2026-12-24', body: SECRET_TEXT }, { status: 'updated' });
    const last = db.get().prepare('SELECT action, detail FROM audit_log ORDER BY id DESC LIMIT 2').all();
    expect(JSON.parse(last[1].detail)).toMatchObject({ slug: paperSlug, path: 'paper/main.tex' });
    expect(JSON.parse(last[0].detail)).toMatchObject({ kind: 'daily', period: '2026-12-24' });
    expect(JSON.stringify(last)).not.toContain(SECRET_TEXT);
});
