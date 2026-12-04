// The dashboard's papers API: an admin session, on a temp Papers-Hub clone. Every paper here is invented.
const KEY = 'p'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const { makeHub } = require('./fixtures/papersRepo');
const hub = makeHub();
process.env.PAPERS_DIR = hub.dir;
process.env.PAPERS_REMOTE = hub.remote;

const db = require('../db');
const papers = require('../services/papers');
const projects = require('../services/projects');
const papersGit = require('../services/papersGit');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
let agent;
beforeAll(async () => {
    projects.create(db.get(), { title: 'DataEcho', status: 'active' }, 'seed');
    papers.create(db.get(), { title: 'Demo Paper', slug: 'demo', status: 'drafting', brief: 'brief text' }, 'seed');
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(async () => { await papersGit.idle(papersGit.config(db.get())); db.close(); hub.cleanup(); });

test('needs a session for reads and the X-Requested-With header for changes', async () => {
    await request(app).get('/admin/api/papers').expect(401);
    await request(app).patch('/admin/api/papers/demo').set(H).send({ venue: 'x' }).expect(401);
    await agent.patch('/admin/api/papers/demo').send({ venue: 'x' }).expect(403);
});

test('list with totals; create, get with history, patch (incl. overleaf and linked projects), restore, audit has no content', async () => {
    const l = (await agent.get('/admin/api/papers').expect(200)).body;
    expect(l.papers.map((p) => p.slug)).toEqual(['demo']);
    expect(l.totals).toMatchObject({ papers: 1, by_status: { drafting: 1 } });
    const c = (await agent.post('/admin/api/papers').set(H).send({ title: 'Second Paper', status: 'idea', tags: ['chi'] }).expect(201)).body;
    expect(c.slug).toBe('second-paper');
    const one = (await agent.get('/admin/api/papers/second-paper').expect(200)).body;
    expect(one).toMatchObject({ title: 'Second Paper', revisions: 1, log_total: 0, tags: ['chi'] });
    expect(one.history).toEqual([expect.objectContaining({ rev: 1, source: 'create', current: true })]);
    const p = (await agent.patch('/admin/api/papers/second-paper').set(H).send({ venue: 'Secret Venue', projects: ['dataecho'], overleaf: { project_id: 'abcdef123456', push_mode: 'automatic' } }).expect(200)).body;
    expect(p).toMatchObject({ status: 'updated', fields: ['venue', 'overleaf', 'projects'] });
    expect((await agent.get('/admin/api/papers/second-paper').expect(200)).body).toMatchObject({ projects: [{ slug: 'dataecho' }], overleaf: { project_id: 'abcdef123456' } });
    await agent.patch('/admin/api/papers/second-paper').set(H).send({ projects: ['nope'] }).expect(400);
    const r = (await agent.post('/admin/api/papers/second-paper/restore').set(H).send({ rev: 1 }).expect(200)).body;
    expect(r).toMatchObject({ status: 'updated' });
    expect((await agent.get('/admin/api/papers/second-paper').expect(200)).body.venue).toBeNull();
    const rows = db.get().prepare("SELECT detail FROM audit_log WHERE action LIKE 'paper_%'").all().map((x) => x.detail).join('\n');
    expect(rows).not.toMatch(/Secret Venue|abcdef123456|Second Paper/);
    expect(rows).toMatch(/paper_created|"fields"/);
});

test('log: add and page; the entry is stamped by admin', async () => {
    await agent.post('/admin/api/papers/demo/log').set(H).send({ text: 'Decided on X', type: 'decision' }).expect(201);
    const log = (await agent.get('/admin/api/papers/demo/log').expect(200)).body;
    expect(log.entries[0]).toMatchObject({ text: 'Decided on X', type: 'decision', actor: 'admin' });
    await agent.post('/admin/api/papers/demo/log').set(H).send({ text: '' }).expect(400);
});

test('files: the tree and a read-only viewer; bad paths, binary and the repo state', async () => {
    const t = (await agent.get('/admin/api/papers/demo/files').expect(200)).body;
    expect(t.files.map((f) => f.path)).toContain('paper/main.tex');
    const f = (await agent.get('/admin/api/papers/demo/file?path=paper/main.tex').expect(200)).body;
    expect(f.content).toMatch(/Hello world/);
    expect((await agent.get('/admin/api/papers/demo/file?path=paper/fig.png').expect(200)).body).toMatchObject({ kind: 'binary', content: null });
    await agent.get('/admin/api/papers/demo/file?path=../other/paper/main.tex').expect(400);
    await agent.get('/admin/api/papers/demo/file?path=paper/none.tex').expect(404);
    const repo = (await agent.get('/admin/api/papers/repo').expect(200)).body;
    expect(repo).toMatchObject({ repo_present: true, branch: 'main', state: 'ok' });
    expect(JSON.stringify(repo)).not.toMatch(/token/i);
    await agent.put('/admin/api/papers/demo/file').set(H).send({ path: 'paper/main.tex', content: 'x' }).expect(400); // a replace needs expected_sha256 (tests/papersFileEdit.test.js)
});

test('repo sync: fetches and audits counts only', async () => {
    // The paper created above left a local folder commit (push is off here): publish it so the fetch can fast-forward.
    require('child_process').execFileSync('git', ['-C', hub.repo, 'push', '-q', hub.remote, 'main']);
    hub.commit('papers/demo/context/docs/new.md', 'from vscode\n');
    const r = (await agent.post('/admin/api/papers/repo/sync').set(H).send({}).expect(200)).body;
    expect(r.state).toBe('ready');
    expect(r.fetch).toMatchObject({ ok: true, updated: true });
    const t = (await agent.get('/admin/api/papers/demo/files').expect(200)).body;
    expect(t.files.map((x) => x.path)).toContain('context/docs/new.md');
    expect(db.get().prepare("SELECT detail FROM audit_log WHERE action = 'papers_synced'").get().detail).toBe(JSON.stringify({ state: 'ready', updated: true }));
});

test('delete: preview with counts, confirm needed, the record goes and the files stay', async () => {
    const pre = (await agent.get('/admin/api/papers/second-paper/delete-preview').expect(200)).body;
    expect(pre.counts).toMatchObject({ log: 0 });
    await agent.delete('/admin/api/papers/second-paper').set(H).send({}).expect(400);
    await agent.delete('/admin/api/papers/second-paper').set(H).send({ confirm: true }).expect(200);
    await agent.get('/admin/api/papers/second-paper').expect(404);
    const row = db.get().prepare("SELECT detail FROM audit_log WHERE action = 'paper_deleted'").get();
    expect(row.detail).not.toMatch(/Second/);
});
