// Admin routes and settings of the publications sync, and what agents see of it. fetch is mocked with the recorded answers: no live calls.
const KEY = 'g'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const { makeHub } = require('./fixtures/papersRepo');
const hub = makeHub();
process.env.PAPERS_DIR = hub.dir;
process.env.PAPERS_REMOTE = hub.remote;

const request = require('supertest');
const db = require('../db');
const papers = require('../services/papers');
const papersGit = require('../services/papersGit');
const apiKeys = require('../services/apiKeys');
const mockRecorded = require('./fixtures/publications.json');
const app = require('../app');

const GAZE = '10.1109/vrw66409.2025.00028';
const realFetch = global.fetch;
let down = false;
let agent;
const H = { 'X-Requested-With': 'hub-admin' };
const post = (path, body = {}) => agent.post(`/admin/api${path}`).set(H).send(body);
const read = async (path) => (await agent.get(`/admin/api${path}`).expect(200)).body;
beforeAll(async () => {
    global.fetch = jest.fn(async (url) => {
        if (down) return new Response('x', { status: 503 });
        if (url.includes('orcid.org')) return Response.json(mockRecorded.orcid);
        const source = url.includes('crossref') ? 'crossref' : url.includes('openalex') ? 'openalex' : 'semanticscholar';
        const known = mockRecorded[source][/10\.\d+\/[^?]+/.exec(url)[0]];
        return known === undefined ? new Response('') : Response.json(known);
    });
    papers.create(db.get(), { title: 'Gaze Insights in XR: Real-Time Eye-Tracking Analytics with Elasticsearch', slug: 'gaze', status: 'published', venue: 'A workshop' }, 'seed');
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(async () => { global.fetch = realFetch; await papersGit.idle(papersGit.config(db.get())); db.close(); hub.cleanup(); });


test('needs an admin session', async () => {
    await request(app).get('/admin/api/publications').expect(401);
    await request(app).post('/admin/api/publications/sync').set(H).send({}).expect(401);
});

test('settings: off by default, partial, checked', async () => {
    expect((await read('/settings')).settings.publications).toMatchObject({ auto: false, every: 'daily' });
    const put = (publications) => agent.put('/admin/api/settings').set(H).send({ publications });
    expect((await put({ every: 'weekly' }).expect(200)).body.settings.publications).toMatchObject({ auto: false, every: 'weekly' });
    expect((await put({ orcid: '0000-0002-1825-0098' }).expect(400)).body.field).toBe('publications.orcid');
    await put({ nope: 1 }).expect(400);
    await put({ every: 'daily' }).expect(200);
});

test('dry run, sync, link, take a source value, create, dismiss', async () => {
    const dry = (await post('/publications/sync', { dry_run: true }).expect(200)).body;
    expect(dry).toMatchObject({ status: 'dry_run', errors: {} });
    expect((await read('/publications')).suggestions).toEqual([]);

    await post('/publications/sync').expect(200);
    const list = await read('/publications');
    expect(list).toMatchObject({ pending: 3, count: 3, auto: false, next_run_at: null, running: false });
    const gaze = list.suggestions.find((s) => s.doi === GAZE);
    expect(gaze.match.slug).toBe('gaze');
    const at = (s, what) => `/publications/suggestions/${s.id}/${what}`;
    await post(at(gaze, 'approve')).expect(400); // the choice is explicit
    await post(at(gaze, 'approve'), { slug: 'gaze', create: true }).expect(400);
    const linked = (await post(at(gaze, 'approve'), { slug: 'gaze' }).expect(200)).body;
    expect(linked).toMatchObject({ slug: 'gaze', created: false, sync: { status: 'synced' } });
    expect(await read('/papers/gaze')).toMatchObject({ doi: GAZE, pages: '97-103', citation_count: 2, venue: 'A workshop' });

    await agent.patch('/admin/api/papers/gaze').set(H).send({ pages: '1-2' }).expect(200);
    await post('/papers/gaze/publication/sync').expect(200);
    expect((await read('/papers/gaze/publication')).differs).toMatchObject([{ field: 'pages', value: '97-103', yours: '1-2', source: 'crossref' }]);
    await post('/papers/gaze/publication/use', { field: 'pages' }).expect(200);
    expect((await read('/papers/gaze/publication')).differs).toEqual([]);
    await post('/papers/gaze/publication/use', { field: 'brief' }).expect(404);

    const [a, b] = list.suggestions.filter((s) => s !== gaze);
    await post(at(b, 'dismiss')).expect(200);
    await post(at(b, 'dismiss')).expect(409);
    down = true; // the approval stands when the sources do not answer
    const made = (await post(at(a, 'approve'), { create: true }).expect(200)).body;
    down = false;
    expect(made).toMatchObject({ created: true, sync: { errors: { crossref: 'HTTP 503' } } });
    expect(await read(`/papers/${made.slug}`)).toMatchObject({ doi: a.doi, status: 'published', publisher: null });
    await post('/publications/sync').expect(200);
    expect(await read(`/papers/${made.slug}`)).toMatchObject({ publisher: 'IEEE' });

    const audit = JSON.stringify(db.get().prepare("SELECT detail FROM audit_log WHERE action LIKE 'publication%'").all());
    expect(audit).not.toMatch(/Gaze|CARED|DataEcho|10\.1109/);
});

test('an approval stands when the paper folder cannot be made', async () => {
    const conn = db.get();
    conn.prepare("INSERT INTO publication_suggestions (work_key, data, created_at, updated_at) VALUES ('orcid:9', '{\"title\":\"No folder\"}', 'x', 'x')").run();
    const { id } = conn.prepare("SELECT id FROM publication_suggestions WHERE work_key = 'orcid:9'").get();
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    const spy = jest.spyOn(require('../services/papersScaffold'), 'scaffold').mockRejectedValue(Object.assign(new Error('x'), { code: 'git_failed' }));
    const out = (await post(`/publications/suggestions/${id}/approve`, { create: true }).expect(200)).body;
    spy.mockRestore();
    quiet.mockRestore();
    expect(out).toMatchObject({ status: 'approved', created: true, folder: { status: 'failed', code: 'git_failed' } });
    expect(await read(`/papers/${out.slug}`)).toMatchObject({ title: 'No folder' });
});

test('agents read the publication details and cannot write them', async () => {
    const { key } = apiKeys.create(db.get(), { name: 'pub-agent', scopes: 'papers:read, papers:write' });
    const one = (await request(app).get('/hub/papers/gaze').set('Authorization', `Bearer ${key}`).expect(200)).body;
    expect(one).toMatchObject({ doi: GAZE, publisher: 'IEEE', citation_count: 2 });
    const r = await request(app).patch('/hub/papers/gaze').set('Authorization', `Bearer ${key}`).send({ doi: '10.1109/x' });
    expect([r.status, r.body.error]).toEqual([403, 'admin_only']);
});
