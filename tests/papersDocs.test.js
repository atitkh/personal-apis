// Context document upload (services/papersDocs.js) through the admin API.
const KEY = 'docs-test-admin-key-0123456789abcdef';
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const fs = require('fs');
const path = require('path');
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
const URL = '/admin/api/papers/demo/docs';
const DOCS = 'papers/demo/context/docs';
const b64 = (s) => Buffer.from(s).toString('base64');
const read = (rel) => fs.readFileSync(path.join(hub.repo, rel), 'utf8');
let agent;
const post = (body) => agent.post(URL).set(H).send(body);

beforeAll(async () => {
    papers.create(db.get(), { title: 'Demo', slug: 'demo', status: 'drafting' }, 'seed');
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(async () => { await papersGit.idle(papersGit.config(db.get())); hub.cleanup(); });

test('needs a session and the X-Requested-With header', async () => {
    await request(app).post(URL).set(H).send({ name: 'a.txt', data: b64('a') }).expect(401);
    await agent.post(URL).send({ name: 'a.txt', data: b64('a') }).expect(403);
});

test('a text file is committed by admin with its INDEX.md line; a png is listed', async () => {
    const r = await post({ name: 'my notes.txt', data: b64('hello'), description: 'first\nnotes' }).expect(201);
    expect(r.body).toMatchObject({ status: 'created', path: 'context/docs/my-notes.txt', size: 5, kind: 'text', warnings: [] });
    expect(read(`${DOCS}/my-notes.txt`)).toBe('hello');
    expect(hub.git('log', '-1', '--format=%an').trim()).toBe('admin');
    await post({ name: 'fig.png', data: Buffer.from([0x89, 0x50, 0, 1]).toString('base64') }).expect(201);
    expect(read(`${DOCS}/INDEX.md`)).toBe('- my-notes.txt — first notes\n- fig.png — (no description)\n');
    const list = (await agent.get(URL).expect(200)).body;
    expect(list.find((f) => f.path === 'context/docs/fig.png')).toMatchObject({ size: 4, kind: 'image', added_at: expect.any(String) });
    expect(hub.git('status', '--porcelain')).toBe('');
});

test('rejects bad types and names, writing nothing outside context/docs', async () => {
    const head = hub.git('rev-parse', 'HEAD');
    for (const name of ['run.exe', 'x.svg', '../x.txt', '../../paper/main.tex', 'a/b.txt', 'a\\b.txt', '.hidden.txt', 'index.md']) {
        await post({ name, data: b64('x'), overwrite: true }).expect(400);
    }
    expect(hub.git('rev-parse', 'HEAD')).toBe(head);
    expect(hub.git('status', '--porcelain')).toBe('');
    const touched = hub.git('log', '--author=admin', '--name-only', '--format=').split('\n').filter(Boolean);
    expect(touched.every((f) => f.startsWith(`${DOCS}/`))).toBe(true);
});

test('a duplicate needs overwrite, which keeps one INDEX.md line', async () => {
    expect((await post({ name: 'my notes.txt', data: b64('new') }).expect(409)).body.code).toBe('exists');
    const r = await post({ name: 'my notes.txt', data: b64('new'), description: 'second', overwrite: true }).expect(200);
    expect(r.body.status).toBe('replaced');
    expect(read(`${DOCS}/INDEX.md`).match(/my-notes\.txt/g)).toHaveLength(1);
});

test('takes a body over the global limit and warns about participant data', async () => {
    const r = await post({ name: 'participant_data.csv', data: Buffer.alloc(11 * 1024 * 1024, 'a').toString('base64') }).expect(201);
    expect(r.body.warnings[0]).toMatch(/participant data/);
    await post({ name: 'big.txt', data: Buffer.alloc(25 * 1024 * 1024 + 1, 'a').toString('base64') }).expect(413);
});

test('a PDF is stored; a missing text tool is reported, not fatal', async () => {
    const r = await post({ name: 'paper.pdf', data: b64('%PDF-1.4 not really') }).expect(201);
    expect(['ok', 'unavailable', 'failed', 'empty']).toContain(r.body.text_status);
    expect(read(`${DOCS}/paper.pdf`)).toContain('%PDF');
});

test('raw serves images and PDFs from context/docs only, to a signed-in admin', async () => {
    await post({ name: 'dot.png', data: b64('png-bytes') }).expect(201);
    const raw = (p) => agent.get('/admin/api/papers/demo/raw').query({ path: p });
    const r = await raw('context/docs/dot.png').expect(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['content-disposition']).toMatch(/^inline/);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(r.body.toString()).toBe('png-bytes');
    await raw('context/docs/INDEX.md').expect(400);
    await raw('paper/main.tex').expect(400);
    await raw('context/docs/../../paper/main.tex').expect(400);
    await raw('context/docs/missing.png').expect(404);
    await request(app).get('/admin/api/papers/demo/raw').query({ path: 'context/docs/dot.png' }).expect(401);
});
