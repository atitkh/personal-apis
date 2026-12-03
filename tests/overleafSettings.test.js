// Overleaf from the dashboard: the write-only encrypted token, the admin routes and the per-paper link.
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const papers = require('../services/papers');
const tokens = require('../services/overleafToken');
const ol = require('../services/papersOverleaf');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
const KEY = 'admin-key-for-overleaf-tests-0123456789';
const TOKEN = 'olp_TestTokenNeverShownAnywhere123';
const ID = 'abcdefabcdefabcdefabcdef';
const OLD_ENV = { ...process.env };
let agent;
const logged = [];
let spies;

beforeAll(async () => {
    process.env.ADMIN_KEY = KEY;
    delete process.env.OVERLEAF_GIT_KEY;
    delete process.env.OVERLEAF_ALLOWED_IDS;
    spies = ['log', 'warn', 'error', 'info'].map((m) => jest.spyOn(console, m).mockImplementation((...a) => { logged.push(a.map(String).join(' ')); }));
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
beforeEach(() => { process.env.HUB_SECRET_KEY = 'a-long-test-secret'; });
afterAll(() => { spies.forEach((s) => s.mockRestore()); process.env = OLD_ENV; });

const dump = () => {
    const conn = db.get();
    const tables = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all();
    return tables.map((t) => JSON.stringify(conn.prepare(`SELECT * FROM "${t.name}"`).all())).join('\n');
};

test('needs the admin session and the CSRF header', async () => {
    const hubKey = apiKeys.create(db.get(), { name: 'ol-test', scopes: ['*'] }).key;
    for (const [m, url] of [['get', '/admin/api/settings/overleaf'], ['put', '/admin/api/settings/overleaf'], ['delete', '/admin/api/settings/overleaf'],
        ['post', '/admin/api/settings/overleaf/test'], ['put', '/admin/api/papers/x/overleaf'], ['post', '/admin/api/papers/x/overleaf/test'], ['post', '/admin/api/papers/x/overleaf/pull']]) {
        await request(app)[m](url).set(H).send({}).expect(401);
        await request(app)[m](url).set('Authorization', `Bearer ${hubKey}`).set(H).send({}).expect(401);
        if (m !== 'get') await agent[m](url).send({}).expect(403);
    }
});

test('without HUB_SECRET_KEY saving is refused', async () => {
    delete process.env.HUB_SECRET_KEY;
    const r = await agent.put('/admin/api/settings/overleaf').set(H).send({ token: TOKEN }).expect(409);
    expect(r.body.error).toMatch(/HUB_SECRET_KEY/);
    expect((await agent.get('/admin/api/settings/overleaf').expect(200)).body).toEqual({ source: 'none', can_store: false, updated_at: null });
});

test('encrypted round trip, never returned or logged, env fallback after delete', async () => {
    await agent.put('/admin/api/settings/overleaf').set(H).send({ token: 'not-a-token' }).expect(400);
    const put = await agent.put('/admin/api/settings/overleaf').set(H).send({ token: TOKEN }).expect(200);
    expect(put.body).toMatchObject({ source: 'stored', can_store: true });
    expect(tokens.resolve(db.get())).toEqual({ token: TOKEN, source: 'stored' });
    const all = [put.text, (await agent.get('/admin/api/settings/overleaf')).text, (await agent.get('/admin/api/settings')).text, (await agent.get('/admin/api/activity')).text, dump()];
    for (const text of [...all, logged.join('\n')]) expect(text).not.toContain(TOKEN);
    expect(ol.redact(`fatal ${TOKEN}`, '')).toBe('fatal ***');

    process.env.OVERLEAF_GIT_KEY = 'olp_FromTheEnvironment123';
    expect(tokens.resolve(db.get()).source).toBe('stored');
    process.env.HUB_SECRET_KEY = 'another-secret';
    expect(tokens.resolve(db.get()).source).toBe('env');
    process.env.HUB_SECRET_KEY = 'a-long-test-secret';
    expect((await agent.delete('/admin/api/settings/overleaf').set(H).expect(200)).body).toMatchObject({ source: 'env', updated_at: null });
    delete process.env.OVERLEAF_GIT_KEY;
    expect((await agent.post('/admin/api/settings/overleaf/test').set(H).send({}).expect(200)).body).toMatchObject({ ok: false, reason: expect.stringMatching(/^no_key/) });
});

test('project URL parsing', () => {
    for (const v of [ID, ID.toUpperCase(), `https://www.overleaf.com/project/${ID}`, `https://overleaf.com/project/${ID}/`, `https://www.overleaf.com/project/${ID}?x=1`]) expect(ol.parseProjectId(v)).toBe(ID);
    for (const v of ['', null, 'abc123', `${ID}0`, `http://www.overleaf.com/project/${ID}`, `https://evil.example/project/${ID}`, `https://www.overleaf.com/read/${ID}`]) expect(ol.parseProjectId(v)).toBeNull();
});

test('the admin link allows the project; agents cannot set it; null clears', async () => {
    const conn = db.get();
    const { slug } = papers.create(conn, { title: 'Overleaf link paper' }, 'admin', { admin: true });
    const url = `/admin/api/papers/${slug}/overleaf`;
    await agent.put(url).set(H).send({ project_id: 'nope' }).expect(400);
    await agent.put(url).set(H).send({ project_id: ID, push_mode: 'always' }).expect(400);
    expect(() => papers.update(conn, slug, { overleaf: { project_id: ID } }, 'agent')).toThrow(/dashboard/);
    const r = await agent.put(url).set(H).send({ project_id: `https://www.overleaf.com/project/${ID}`, push_mode: 'auto' }).expect(200);
    expect(r.body).toEqual({ slug, overleaf: { project_id: ID, push_mode: 'auto' } });
    expect((await agent.get(url).expect(200)).body).toMatchObject({ enabled: true, reason: null });
    expect((await agent.post(`${url}/pull`).set(H).expect(200)).body).toMatchObject({ state: 'error', error: expect.stringMatching(/^no_key/) });
    expect((await agent.put(url).set(H).send({ project_id: null }).expect(200)).body.overleaf).toEqual({ project_id: null, push_mode: null });
    expect(conn.prepare("SELECT value FROM hub_settings WHERE key = 'papers.overleaf_allowed'").get().value).toBe('[]');
});
