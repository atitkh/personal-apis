// The paper activity feed (services/papersActivity.js): commits for paper/ and context/, record revisions and the log in one list.
const KEY = 'activity-test-admin-key-0123456789abcdef';
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const { makeHub } = require('./fixtures/papersRepo');
const hub = makeHub();
process.env.PAPERS_DIR = hub.dir;
process.env.PAPERS_REMOTE = hub.remote;

const db = require('../db');
const papers = require('../services/papers');
const papersGit = require('../services/papersGit');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
let agent;
const get = (p) => agent.get(`/admin/api/papers/${p}`).set(H);

beforeAll(async () => {
    papers.create(db.get(), { title: 'Demo', slug: 'demo', status: 'drafting' }, 'seed');
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(async () => { await papersGit.idle(papersGit.config(db.get())); hub.cleanup(); });

test('needs a session', async () => {
    await request(app).get('/admin/api/papers/demo/activity').expect(401);
});

test('merges file commits (paper/ and context/), record edits and log entries, newest first', async () => {
    await agent.post('/admin/api/papers/demo/docs').set(H).send({ name: 'notes.txt', data: Buffer.from('hi').toString('base64'), description: 'n' }).expect(201);
    await agent.put('/admin/api/papers/demo/file').set(H).send({ path: 'paper/main.tex', content: '\\documentclass{article}\n', create: true }).catch(() => null);
    papers.update(db.get(), 'demo', { venue: 'CHI 2027' }, 'tester');
    papers.logAdd(db.get(), 'demo', { type: 'decision', text: 'Target CHI 2027.' }, 'tester');

    const r = (await get('demo/activity').expect(200)).body;
    expect(r.slug).toBe('demo');
    const kinds = new Set(r.entries.map((e) => e.kind));
    expect([...kinds].sort()).toEqual(['files', 'log', 'record']);
    const ats = r.entries.map((e) => Date.parse(e.at));
    expect(ats).toEqual([...ats].sort((a, b) => b - a));

    const commit = r.entries.find((e) => e.kind === 'files' && e.files.includes('context/docs/notes.txt'));
    expect(commit).toMatchObject({ actor: 'admin', areas: expect.arrayContaining(['context']) });
    expect(commit.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(r.entries.find((e) => e.kind === 'log')).toMatchObject({ actor: 'tester', type: 'decision', text: 'Target CHI 2027.' });
    expect(r.entries.find((e) => e.kind === 'record' && e.actor === 'tester')).toBeTruthy();
    expect(r.counts.files).toBeGreaterThanOrEqual(1);
});

test('limit is honoured and an unknown paper is a 404', async () => {
    expect((await get('demo/activity?limit=2').expect(200)).body.entries).toHaveLength(2);
    await get('nope/activity').expect(404);
});
