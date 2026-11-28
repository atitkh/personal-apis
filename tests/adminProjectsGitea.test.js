// Gitea activity over the APIs: the refresh and suggest endpoints are admin only (REST and MCP cannot refresh), `get` carries the
// cached activity, the Gitea settings, audit rows without content, no token anywhere. Fake Gitea, no network.
const KEY = 'q'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const projects = require('../services/projects');
const { DATA_NOTE } = require('../services/mcp/util');
const app = require('../app');
const { TOKEN, ENV, repo, server } = require('./fixtures/gitea');

const H = { 'X-Requested-With': 'hub-admin' };
const keys = {};
let agent;
let fake;
const realFetch = global.fetch;

beforeAll(async () => {
    process.env.GITEA_ACCESS_TOKEN = ENV.GITEA_ACCESS_TOKEN;
    fake = server({ repos: { 'atit/quartz': repo(), 'atit/broken': repo({ fail: { '': 500 } }) }, search: ['atit/quartz', 'atit/dials', 'atit/zzz'].map((f) => ({ full_name: f, updated_at: '2026-11-20T10:00:00Z' })) });
    global.fetch = (...a) => fake(...a);
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
    keys.reader = apiKeys.create(db.get(), { name: 'g-reader', scopes: 'projects:read, projects:api-write, overview:read' }).key;
    keys.agent = apiKeys.create(db.get(), { name: 'g-agent', scopes: 'projects:read, projects:agent-write' }).key;
    await agent.post('/admin/api/projects').set(H).send({ title: 'Quartz Console', status: 'active', repos: [{ url: 'http://x.test/atit/quartz', host: 'gitea', owner: 'atit', name: 'quartz' }, { url: 'http://x.test/atit/broken', host: 'gitea', owner: 'atit', name: 'broken' }] }).expect(201);
    await agent.post('/admin/api/projects').set(H).send({ title: 'Dials', status: 'idea' }).expect(201);
});
afterAll(() => { global.fetch = realFetch; delete process.env.GITEA_ACCESS_TOKEN; db.close(); });

const rpc = (key, method, params = {}) => request(app).post('/hub/mcp')
    .set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
    .set('Authorization', `Bearer ${keys[key]}`).send({ jsonrpc: '2.0', id: 1, method, params });
const auth = (key) => ({ Authorization: `Bearer ${keys[key]}` });

test('refresh, refresh-all and suggest-repos need an admin session and the X-Requested-With header', async () => {
    for (const url of ['/admin/api/projects/quartz-console/refresh', '/admin/api/projects/refresh-all', '/admin/api/projects/suggest-repos']) {
        await request(app).post(url).set(H).expect(401);
        await agent.post(url).expect(403);
    }
    expect(fake.calls).toHaveLength(0);
});

test('REST and MCP cannot refresh: no route, no action, no scope', async () => {
    for (const url of ['/hub/projects/quartz-console/refresh', '/hub/projects/refresh-all', '/hub/projects/suggest-repos']) {
        expect([404, 405]).toContain((await request(app).post(url).set(auth('reader')).expect((r) => expect(r.status).toBeGreaterThanOrEqual(400))).status);
    }
    const tool = (await rpc('agent', 'tools/list').expect(200)).body.result.tools.find((t) => t.name === 'projects');
    expect(tool.inputSchema.properties.action.enum.filter((a) => /refresh|suggest|sync|gitea/.test(a))).toEqual([]);
    const r = (await rpc('agent', 'tools/call', { name: 'projects', arguments: { action: 'refresh', slug: 'quartz-console' } }).expect(200)).body;
    expect(r.error || r.result.isError).toBeTruthy();
    expect(fake.calls).toHaveLength(0);
});

test('get before any refresh: configured, repos never fetched, in the admin API, REST and MCP', async () => {
    const admin = (await agent.get('/admin/api/projects/quartz-console').expect(200)).body;
    expect(admin.activity).toEqual({ configured: true, last_touched_at: null, repos: ['quartz', 'broken'].map((n) => ({ full_name: `atit/${n}`, fetched_at: null, error: null, url: `https://git.atitkharel.com.np/atit/${n}`, pulls_url: `https://git.atitkharel.com.np/atit/${n}/pulls`, issues_url: `https://git.atitkharel.com.np/atit/${n}/issues` })) });
    const rest = (await request(app).get('/hub/projects/quartz-console').set(auth('reader')).expect(200)).body;
    expect(rest.activity.repos).toHaveLength(2);
    expect((await agent.get('/admin/api/projects/dials').expect(200)).body.activity).toEqual({ configured: true, last_touched_at: null, repos: [] });
});

test('POST /admin/api/projects/:slug/refresh: reads Gitea, stores a failed repo as an error, answers with the activity, audits counts only', async () => {
    const r = (await agent.post('/admin/api/projects/quartz-console/refresh').set(H).expect(200)).body;
    expect(r).toMatchObject({ slug: 'quartz-console', configured: true });
    expect(r.repos).toEqual([{ full_name: 'atit/quartz', ok: true, error: null }, { full_name: 'atit/broken', ok: false, error: 'http_500' }]);
    expect(r.activity.last_touched_at).toBe('2026-11-20T10:00:00.000Z');
    expect(r.activity.repos[0]).toMatchObject({ full_name: 'atit/quartz', open_prs: 2, latest_tag: 'v1.4.0', last_commit: { message: 'Wire the quartz dials', author: 'Quill Marrow' } });
    expect(r.activity.repos[1]).toMatchObject({ full_name: 'atit/broken', error: 'http_500', last_commit: null });
    await agent.post('/admin/api/projects/ghost/refresh').set(H).expect(404);
    const audit = db.get().prepare("SELECT action, detail FROM audit_log WHERE action LIKE 'project%refreshed'").all();
    expect(audit.map((a) => a.action)).toEqual(['project_refreshed']);
    expect(JSON.parse(audit[0].detail)).toEqual({ id: 1, repos: 2, failed: 1 });
});

test('get carries a compact activity per repo over REST and MCP; include_activity=true brings the full lists (private domain)', async () => {
    const rest = (await request(app).get('/hub/projects/quartz-console').set(auth('reader')).expect(200)).body;
    expect(rest.last_touched_at).toBe('2026-11-20T10:00:00.000Z');
    expect(rest.activity.repos[0]).toEqual({ full_name: 'atit/quartz', default_branch: 'main', last_commit: { at: '2026-11-20T10:00:00.000Z', message: 'Wire the quartz dials' }, open_prs: 2, open_issues: 3, commit_count_30d: expect.any(Number) });
    expect(rest.activity.repos[1]).toMatchObject({ full_name: 'atit/broken', error: 'http_500' });
    expect(JSON.stringify(rest.activity)).not.toContain('recent_commits');
    const full = (await request(app).get('/hub/projects/quartz-console?include_activity=true').set(auth('reader')).expect(200)).body;
    expect(full.activity.repos[0].recent_commits[0]).toEqual({ sha: 'aaaaaaa', message: 'Wire the quartz dials', author: 'Quill Marrow', at: '2026-11-20T10:00:00.000Z', url: 'https://git.atitkharel.com.np/atit/quartz/commit/aaaaaaa' });
    const mcp = (await rpc('agent', 'tools/call', { name: 'projects', arguments: { action: 'get', slug: 'quartz-console' } }).expect(200)).body.result;
    const body = JSON.parse(mcp.content[0].text.replace(`${DATA_NOTE}\n`, ''));
    expect(body.activity.repos[0]).toMatchObject({ full_name: 'atit/quartz', open_issues: 3, default_branch: 'main' });
    expect(body.activity.repos[0].recent_commits).toBeUndefined();
    const mcpFull = (await rpc('agent', 'tools/call', { name: 'projects', arguments: { action: 'get', slug: 'quartz-console', include_activity: true } }).expect(200)).body.result;
    expect(JSON.parse(mcpFull.content[0].text.replace(`${DATA_NOTE}\n`, '')).activity.repos[0].recent_commits.length).toBeGreaterThan(1);
    const list = (await request(app).get('/hub/projects').set(auth('reader')).expect(200)).body;
    expect(JSON.stringify(list)).not.toContain('Quill Marrow'); // lists stay light: no activity
    expect(list.projects.find((p) => p.slug === 'quartz-console')).toMatchObject({ last_touched_at: '2026-11-20T10:00:00.000Z' });
});

test('the admin list carries open PR and issue badges; the REST list does not', async () => {
    const admin = (await agent.get('/admin/api/projects').expect(200)).body.projects;
    expect(admin.find((p) => p.slug === 'quartz-console')).toMatchObject({ open_prs: 2, open_issues: 3 });
    expect(admin.find((p) => p.slug === 'dials').open_prs).toBeUndefined();
    const rest = (await request(app).get('/hub/projects').set(auth('reader')).expect(200)).body.projects;
    expect(rest.find((p) => p.slug === 'quartz-console').open_prs).toBeUndefined();
});

test('refresh-all and suggest-repos', async () => {
    fake.calls.length = 0;
    const r = (await agent.post('/admin/api/projects/refresh-all').set(H).expect(200)).body;
    expect(r).toEqual({ configured: true, projects: 1, repos: 2, ok: 1, failed: 1, errors: [{ slug: 'quartz-console', full_name: 'atit/broken', error: 'http_500' }] });
    const s = (await agent.post('/admin/api/projects/suggest-repos').set(H).expect(200)).body;
    expect(s).toMatchObject({ configured: true, ok: true, total: 3, unlinked: 2 });
    expect(s.repos.map((x) => [x.full_name, x.suggestions.map((m) => m.slug)])).toEqual([['atit/dials', ['dials']], ['atit/zzz', []]]);
    expect(fake.calls.every((c) => c.headers.Authorization === `token ${TOKEN}`)).toBe(true);
    const audit = db.get().prepare("SELECT detail FROM audit_log WHERE action = 'projects_refreshed'").all();
    expect(audit.map((a) => JSON.parse(a.detail))).toEqual([{ projects: 1, repos: 2, failed: 1 }]);
});

test('without GITEA_ACCESS_TOKEN: "not configured" everywhere, nothing called, nothing crashes', async () => {
    delete process.env.GITEA_ACCESS_TOKEN;
    fake.calls.length = 0;
    try {
        expect((await agent.post('/admin/api/projects/quartz-console/refresh').set(H).expect(200)).body).toMatchObject({ configured: false, repos: [], activity: { configured: false } });
        expect((await agent.post('/admin/api/projects/refresh-all').set(H).expect(200)).body).toMatchObject({ configured: false, projects: 0 });
        expect((await agent.post('/admin/api/projects/suggest-repos').set(H).expect(200)).body).toMatchObject({ configured: false, ok: false, error: 'not_configured' });
        expect((await agent.get('/admin/api/projects/quartz-console').expect(200)).body.activity.configured).toBe(false);
        expect((await agent.get('/admin/api/settings').expect(200)).body.gitea_token_set).toBe(false);
        expect(fake.calls).toHaveLength(0);
    } finally { process.env.GITEA_ACCESS_TOKEN = TOKEN; }
});

describe('settings API', () => {
    test('shape, edit, validation, audit; the token is not a setting and never shown', async () => {
        const g = (await agent.get('/admin/api/settings').expect(200)).body;
        expect(g.settings.gitea).toEqual({ base_url: 'http://host.docker.internal:9999', public_url: 'https://git.atitkharel.com.np', refresh_hours: 6 });
        expect(g.defaults.gitea).toEqual({ base_url: 'http://host.docker.internal:9999', public_url: 'https://git.atitkharel.com.np', refresh_hours: 6 });
        expect(g.gitea_token_set).toBe(true);
        expect(JSON.stringify(g)).not.toContain(TOKEN);
        const put = (gitea) => agent.put('/admin/api/settings').set(H).send({ gitea });
        const ok = (await put({ base_url: 'http://172.23.0.1:9999/', refresh_hours: 12 }).expect(200)).body;
        expect(ok.changed.sort()).toEqual(['gitea_base_url', 'gitea_refresh_hours']);
        expect(ok.settings.gitea).toEqual({ base_url: 'http://172.23.0.1:9999', public_url: 'https://git.atitkharel.com.np', refresh_hours: 12 });
        expect((await put({ base_url: 'ftp://nope' }).expect(400)).body.field).toBe('gitea_base_url');
        expect((await put({ refresh_hours: 500 }).expect(400)).body.field).toBe('gitea_refresh_hours');
        expect((await put({ token: TOKEN }).expect(400)).body.field).toBe('gitea_token');
        expect((await agent.put('/admin/api/settings').set(H).send({ gitea_access_token: TOKEN }).expect(400)).body.error).toMatch(/Unknown setting/);
        expect((await agent.get('/admin/api/settings').expect(200)).body.settings.gitea.base_url).toBe('http://172.23.0.1:9999');
        // a refresh now uses the new address
        fake.calls.length = 0;
        await agent.post('/admin/api/projects/quartz-console/refresh').set(H).expect(200);
        expect(fake.calls[0].url.startsWith('http://172.23.0.1:9999/api/v1/')).toBe(true);
        await put({ base_url: null, refresh_hours: null }).expect(200);
        expect((await agent.get('/admin/api/settings').expect(200)).body.settings.gitea.base_url).toBe('http://host.docker.internal:9999');
        const audit = db.get().prepare("SELECT detail FROM audit_log WHERE action = 'setting_changed' ORDER BY id").all().map((a) => JSON.parse(a.detail));
        expect(audit[0]).toEqual({ key: 'gitea_base_url', from: 'http://host.docker.internal:9999', to: 'http://172.23.0.1:9999' });
    });
});

test('the token is nowhere in the database, the audit log or any answer seen above', async () => {
    const conn = db.get();
    const dump = JSON.stringify({
        audit: conn.prepare('SELECT * FROM audit_log').all(),
        settings: conn.prepare('SELECT * FROM hub_settings').all(),
        activity: conn.prepare('SELECT * FROM project_repo_activity').all(),
        projects: conn.prepare('SELECT * FROM projects').all(),
        revisions: conn.prepare('SELECT * FROM project_revisions').all(),
    });
    expect(dump).not.toContain(TOKEN);
    expect((await agent.get('/admin/api/activity').expect(200)).text).not.toContain(TOKEN);
});

test('the projects domain switched off does not stop the admin refresh, and the stored activity survives a project delete only as a cascade', async () => {
    domains.setEnabled(db.get(), 'projects', false, 'test');
    try {
        expect((await agent.post('/admin/api/projects/quartz-console/refresh').set(H).expect(200)).body.configured).toBe(true);
    } finally { domains.setEnabled(db.get(), 'projects', true, 'test'); }
    expect(db.get().prepare('SELECT COUNT(*) AS n FROM project_repo_activity').get().n).toBe(2);
    await agent.delete('/admin/api/projects/quartz-console').set(H).send({ confirm: true }).expect(200);
    expect(db.get().prepare('SELECT COUNT(*) AS n FROM project_repo_activity').get().n).toBe(0);
    expect(projects.list(db.get(), {}).total).toBe(1);
});
