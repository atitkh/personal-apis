// One-time upload links: paper_files upload_url + PUT /hub/upload.
process.env.ADMIN_KEY = 'upload-test-admin-key-0123456789abcdef';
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
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const app = require('../app');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const keys = {};
const make = (name, scopes) => { const k = apiKeys.create(db.get(), { name, scopes }); keys[name] = k; };
const call = async (name, args) => (await request(app).post('/hub/mcp').set('Accept', 'application/json, text/event-stream')
    .set('Authorization', `Bearer ${keys[name].key}`).send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'paper_files', arguments: { action: 'upload_url', paper: 'demo', ...args } } }).expect(200)).body.result;
const link = async (args, name = 'editor') => {
    const r = await call(name, args);
    if (r.isError) throw new Error(r.content[0].text);
    return /X-Upload-Token: ([\w-]+)/.exec(r.content[0].text)[1];
};
const send = (token, buf) => request(app).put('/hub/upload').set('X-Upload-Token', token).set('Content-Type', 'application/octet-stream').send(buf);
const repo = (rel) => path.join(hub.repo, 'papers/demo', rel);

beforeAll(() => {
    make('editor', 'papers:read, papers:agent-write');
    make('reader', 'papers:read');
    papers.create(db.get(), { title: 'Demo', slug: 'demo', status: 'drafting' }, 'seed');
    domains.setMcpMode(db.get(), 'papers', 'write', 'test');
});
afterAll(async () => { await papersGit.idle(papersGit.config(db.get())); hub.cleanup(); });

test('a figure into paper/ and a doc into context/docs, each one commit under the key name', async () => {
    const r = await send(await link({ path: 'paper/figs/new/a.png' }), PNG).expect(201);
    expect(r.body).toMatchObject({ paper: 'demo', status: 'created', path: 'paper/figs/new/a.png' });
    expect(fs.readFileSync(repo('paper/figs/new/a.png'))).toEqual(PNG);
    expect(hub.git('log', '-1', '--format=%an').trim()).toBe('editor');
    const d = await send(await link({ path: 'context/docs/b.png', description: 'a chart' }), PNG).expect(201);
    expect(d.body.path).toBe('context/docs/b.png');
    expect(fs.readFileSync(repo('context/docs/INDEX.md'), 'utf8')).toContain('- b.png — a chart');
    expect(hub.git('status', '--porcelain')).toBe('');
});

test('a link works once; no token or a made-up one is refused', async () => {
    const t = await link({ path: 'paper/once.png' });
    await send(t, PNG).expect(201);
    await send(t, PNG).expect(401);
    await send('nope', PNG).expect(401);
    await request(app).put('/hub/upload').send(PNG).expect(401);
});

test('existing files need overwrite; fake content, bad paths and bad types are refused', async () => {
    await send(await link({ path: 'paper/once.png' }), PNG).expect(409);
    await send(await link({ path: 'paper/once.png', overwrite: true }), PNG).expect(201);
    await send(await link({ path: 'paper/fake.png' }), Buffer.from('not a png')).expect(400);
    expect(fs.existsSync(repo('paper/fake.png'))).toBe(false);
    for (const p of ['paper/../x.png', 'paper/.git/x.png', 'context/x.png', '../x.png', 'context/docs/a/b.png', 'paper/main.tex', 'context/docs/INDEX.md', 'context/docs/run.sh']) {
        expect((await call('editor', { path: p })).isError).toBe(true);
    }
    expect(hub.git('status', '--porcelain')).toBe('');
});

test('too large is refused', async () => {
    await send(await link({ path: 'paper/big.png' }), Buffer.alloc(25 * 1024 * 1024 + 1)).expect(413);
    expect(fs.existsSync(repo('paper/big.png'))).toBe(false);
});

test('read keys get no link; read mode and a revoked key stop a pending link', async () => {
    expect((await call('reader', { path: 'paper/c.png' })).isError).toBe(true);
    const a = await link({ path: 'paper/c.png' });
    domains.setMcpMode(db.get(), 'papers', 'read', 'test');
    await send(a, PNG).expect(403);
    domains.setMcpMode(db.get(), 'papers', 'write', 'test');
    const b = await link({ path: 'paper/c.png' });
    apiKeys.revoke(db.get(), keys.editor.id);
    await send(b, PNG).expect(403);
    expect(fs.existsSync(repo('paper/c.png'))).toBe(false);
});
