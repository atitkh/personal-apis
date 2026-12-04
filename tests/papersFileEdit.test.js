// Admin file create, edit, move and delete in a paper (paper/ and context/ only).
const KEY = 'file-test-admin-key-0123456789abcdef';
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
const URL = '/admin/api/papers/demo/file';
const abs = (p) => path.join(hub.repo, 'papers/demo', p);
let agent;
const send = (method, body, url = URL) => agent[method](url).set(H).send(body);
const cfg = () => papersGit.config(db.get());

beforeAll(async () => {
    papers.create(db.get(), { title: 'Demo', slug: 'demo', status: 'drafting' }, 'seed');
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(async () => { await papersGit.idle(cfg()); hub.cleanup(); });

test('needs a session and the X-Requested-With header', async () => {
    const body = { path: 'paper/x.tex', content: 'x' };
    for (const m of ['post', 'put', 'delete']) await request(app)[m](URL).set(H).send(body).expect(401);
    await request(app).post(`${URL}/move`).set(H).send(body).expect(401);
    await agent.post(URL).send(body).expect(403);
    expect(fs.existsSync(abs('paper/x.tex'))).toBe(false);
});

test('create, edit, stale sha, move, delete and restore from history', async () => {
    const made = await send('post', { path: 'paper/a.tex', content: 'one' }).expect(201);
    expect(made.body).toMatchObject({ status: 'created', path: 'paper/a.tex', sha256: papersGit.sha256(Buffer.from('one')) });
    expect(hub.git('log', '-1', '--format=%an').trim()).toBe('admin');
    expect((await send('post', { path: 'paper/a.tex', content: 'again' }).expect(409)).body.code).toBe('exists');

    const edit = await send('put', { path: 'paper/a.tex', content: 'two', expected_sha256: made.body.sha256 }).expect(200);
    expect(edit.body.status).toBe('written');
    const stale = await send('put', { path: 'paper/a.tex', content: 'three', expected_sha256: made.body.sha256 }).expect(409);
    expect(stale.body).toMatchObject({ code: 'file_changed', sha256: edit.body.sha256 });

    const moved = await send('post', { path: 'paper/a.tex', to: 'context/notes/b.tex' }, `${URL}/move`).expect(200);
    expect(moved.body).toMatchObject({ status: 'moved', from: 'paper/a.tex', to: 'context/notes/b.tex' });

    const gone = await send('delete', { path: 'context/notes/b.tex' }).expect(200);
    expect(gone.body).toMatchObject({ status: 'deleted', commit: expect.any(String) });
    expect(fs.existsSync(abs('context/notes/b.tex'))).toBe(false);
    const base = papersGit.paperDir(cfg(), 'demo');
    const { commits } = await papersGit.history(cfg(), base, 'context/notes/b.tex');
    await papersGit.restoreFile(cfg(), base, 'context/notes/b.tex', { commit: commits[1].commit }, 'admin');
    expect(fs.readFileSync(abs('context/notes/b.tex'), 'utf8')).toBe('two');

    const log = JSON.stringify(db.get().prepare("SELECT * FROM audit_log WHERE action = 'papers_file_changed'").all());
    expect(log).toContain('context');
    expect(log).not.toMatch(/a\.tex|b\.tex|two/);
});

test('refuses outside paper/ and context/, traversal, CLAUDE.md, globs and folders', async () => {
    await send('post', { path: 'paper/ok.tex', content: 'ok' }).expect(201);
    for (const p of ['CLAUDE.md', 'notes.txt', 'paper', 'paper/CLAUDE.md', 'other/a.tex', 'paper/../CLAUDE.md', '../x.tex', '/etc/passwd', 'paper/*.tex']) {
        await send('post', { path: p, content: 'x' }).expect(400);
        await send('delete', { path: p }).expect(400);
        await send('post', { path: 'paper/ok.tex', to: p }, `${URL}/move`).expect(400);
    }
    expect((await send('delete', { path: 'context/notes' }).expect(400)).body.code).toBe('not_a_file');
    expect(fs.existsSync(abs('paper/ok.tex'))).toBe(true);
});

test('binaries can be moved and deleted but not written', async () => {
    fs.writeFileSync(abs('paper/fig.png'), Buffer.from([0x89, 0x50, 0, 1]));
    fs.writeFileSync(abs('paper/blob.tex'), Buffer.from([1, 0, 2]));
    hub.git('add', '-A');
    hub.git('commit', '-qm', 'binaries');
    for (const p of ['paper/fig.png', 'paper/blob.tex']) {
        const sha = papersGit.sha256(fs.readFileSync(abs(p)));
        expect((await send('put', { path: p, content: 'x', expected_sha256: sha }).expect(400)).body.code).toBe('binary_file');
    }
    await send('post', { path: 'paper/fig.png', to: 'paper/fig2.png' }, `${URL}/move`).expect(200);
    await send('delete', { path: 'paper/fig2.png' }).expect(200);
});

test('a 500 KB file saves', async () => {
    const content = 'line of text\n'.repeat(40000);
    const made = await send('post', { path: 'paper/big.tex', content }).expect(201);
    await send('put', { path: 'paper/big.tex', content: `${content}end\n`, expected_sha256: made.body.sha256 }).expect(200);
});

test('restore over HTTP brings a deleted file back, only under paper/ and context/', async () => {
    const R = `${URL}/restore`;
    await send('post', { path: 'paper/r.tex', content: 'keep' }).expect(201);
    await send('delete', { path: 'paper/r.tex' }).expect(200);
    const h = await agent.get('/admin/api/papers/demo/commits?path=paper/r.tex').expect(200);
    const commit = h.body.commits[1].commit;
    await request(app).post(R).set(H).send({ path: 'paper/r.tex', commit }).expect(401);
    for (const p of ['CLAUDE.md', 'paper/CLAUDE.md', '../x', 'paper/*']) {
        expect((await send('post', { path: p, commit }, R).expect(400)).body.code).toBe('bad_path');
    }
    expect((await send('post', { path: 'paper/r.tex', commit: 'HEAD' }, R).expect(400)).body.code).toBe('bad_commit');
    expect((await send('post', { path: 'paper/r.tex', commit }, R).expect(200)).body.status).toBe('restored');
    expect(fs.readFileSync(abs('paper/r.tex'), 'utf8')).toBe('keep');
});
