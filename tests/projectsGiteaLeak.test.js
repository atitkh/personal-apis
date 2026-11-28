// Gitea activity never reaches the public portfolio or the `portfolio` domain. A published project with repos and fetched
// activity full of canaries: /portfolio/atit, /atit/full, its md page, the portfolio MCP tool, search, links, overview and the
// embeddings source show only its public fields, and are byte-for-byte what they were before the activity was fetched.
// Everything here is invented; the file is only read.
const KEY = 'l'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const projects = require('../services/projects');
const embeddings = require('../services/embeddings');
const publicationService = require('../routes/portfolio/publicationService');
const { DATA_NOTE } = require('../services/mcp/util');
const app = require('../app');
const { TOKEN, ENV, repo, commit, server } = require('./fixtures/gitea');

const H = { 'X-Requested-With': 'hub-admin' };
const realFetch = global.fetch;
const CANARIES = ['canary-commit-msg-zircon', 'Canary Authoress', 'canaryauthoress', 'f00dfeed', 'canary-private-repo', 'canary-owner', 'canary-branch-opal', 'canary-tag-v9.9.9', '2026-11-22T10:11:12', TOKEN];
const PUBLIC = ['Zircon Relay', 'canary-public-summary-basalt'];
const keys = {};
let agent;
let slug;
let before;

const rpc = (key, method, params = {}) => request(app).post('/hub/mcp')
    .set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
    .set('Authorization', `Bearer ${keys[key]}`).send({ jsonrpc: '2.0', id: 1, method, params });
const tool = async (name, args) => {
    const r = (await rpc('portfolio-only', 'tools/call', { name, arguments: args }).expect(200)).body.result;
    return r.content.map((c) => c.text.replace(`${DATA_NOTE}\n`, '')).join('\n');
};

// Every public or portfolio-scoped surface, as { name: text }.
async function surfaces(id) {
    const out = {};
    const get = async (n, u) => { const r = await request(app).get(u); out[n] = `${r.status} ${r.text}`; };
    await get('atit', '/portfolio/atit');
    await get('full', '/portfolio/atit/full');
    await get('md', `/portfolio/atit/md?id=${id}`);
    await get('api', '/api/v1/portfolio/atit');
    out.list = await tool('portfolio', { action: 'list' });
    out.get = await tool('portfolio', { action: 'get', id });
    out.search = await tool('hub_search', { q: 'canary' });
    out.search2 = await tool('hub_search', { q: 'Zircon' });
    out.related = await tool('links', { action: 'related', domain: 'portfolio', id });
    out.neighbors = await tool('links', { action: 'neighbors', domain: 'portfolio', id, depth: 2 });
    out.source = JSON.stringify(embeddings.SOURCES.portfolio(db.get()));
    return out;
}

beforeAll(async () => {
    process.env.GITEA_ACCESS_TOKEN = ENV.GITEA_ACCESS_TOKEN;
    jest.spyOn(publicationService, 'getPublications').mockImplementation(async () => []);
    jest.spyOn(publicationService, 'getCacheStatus').mockImplementation(() => ({ cached: false }));
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
    keys['portfolio-only'] = apiKeys.create(db.get(), { name: 'portfolio-only', scopes: 'portfolio:read, links:read, search:read, overview:read' }).key;
    const made = (await agent.post('/admin/api/projects').set(H).send({
        title: 'Zircon Relay', summary: 'canary-public-summary-basalt words', page_md: '# Relay\n\nA public page.\n', categories: ['Webapp'], status: 'active', date_text: '2026',
        repos: [{ url: 'http://x.test/canary-owner/canary-private-repo', host: 'gitea', owner: 'canary-owner', name: 'canary-private-repo' }],
    }).expect(201)).body;
    slug = made.slug;
    await agent.patch(`/admin/api/projects/${slug}`).set(H).send({ published: 1 }).expect(200);
    before = await surfaces(projects.get(db.get(), slug).public_id);
});
afterAll(() => { global.fetch = realFetch; delete process.env.GITEA_ACCESS_TOKEN; jest.restoreAllMocks(); db.close(); });

test('the published project is on the public surfaces (so the checks below are not vacuous)', () => {
    for (const w of PUBLIC) expect([w, before.atit.includes(w)]).toEqual([w, true]);
    expect(before.get).toContain('Zircon Relay');
});

test('after the activity is fetched the public surfaces are unchanged and show none of it', async () => {
    const fake = server({ repos: { 'canary-owner/canary-private-repo': repo({
        commits: [commit('f00dfeed'.padEnd(40, '0'), 'canary-commit-msg-zircon\n\nbody', 'Canary Authoress', '2026-11-22T10:11:12Z')],
        branches: ['main', 'canary-branch-opal'], releases: [{ tag_name: 'canary-tag-v9.9.9', published_at: '2026-11-21T00:00:00Z' }],
    }) } });
    global.fetch = (...a) => fake(...a);
    const r = (await agent.post(`/admin/api/projects/${slug}/refresh`).set(H).expect(200)).body;
    expect(r.repos).toEqual([{ full_name: 'canary-owner/canary-private-repo', ok: true, error: null }]);
    // the private side has it
    const priv = (await agent.get(`/admin/api/projects/${slug}`).expect(200)).body;
    expect(priv.last_touched_at).toBe('2026-11-22T10:11:12.000Z');
    expect(priv.activity.repos[0].last_commit.message).toBe('canary-commit-msg-zircon');

    const id = projects.get(db.get(), slug).public_id;
    const after = await surfaces(id);
    for (const [name, text] of Object.entries(after)) {
        expect([name, text]).toEqual([name, before[name]]); // byte-for-byte what it was
        for (const c of CANARIES) expect([name, c, text.includes(c)]).toEqual([name, c, false]);
    }
    // the project entry in the public file has only its public keys
    const entry = JSON.parse(after.atit.replace(/^\d+ /, '')).portfolio.find((e) => e.id === id);
    expect(Object.keys(entry)).toEqual(['id', 'image', 'video', 'title', 'description', 'more', 'projectLink', 'categories', 'date', 'mainCategory']);
    expect(JSON.stringify(entry)).not.toMatch(/last_touched|activity|repo/i);
});

test('a key with only portfolio scopes cannot read the project or its activity', async () => {
    const auth = { Authorization: `Bearer ${keys['portfolio-only']}` };
    await request(app).get(`/hub/projects/${slug}`).set(auth).expect(403);
    await request(app).get('/hub/projects').set(auth).expect(403);
    const tools = (await rpc('portfolio-only', 'tools/list').expect(200)).body.result.tools.map((t) => t.name);
    expect(tools).not.toContain('projects');
});

test('the public site never calls the activity code: unauthenticated requests cannot reach the admin routes', async () => {
    await request(app).post(`/admin/api/projects/${slug}/refresh`).set(H).expect(401);
    await request(app).get(`/admin/api/projects/${slug}`).expect(401);
});
