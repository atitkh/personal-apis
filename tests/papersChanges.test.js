// Change views (services/papersChanges.js): files that differ from the Overleaf mirror or a commit, one-file diff, commit list.
process.env.HUB_DB_FILE = ':memory:';

const fs = require('fs');
const path = require('path');
const pg = require('../services/papersGit');
const pc = require('../services/papersChanges');
const { makeHub } = require('./fixtures/papersRepo');

let hub;
let cfg;
let linked;
const db = { prepare: () => ({ get: () => (linked ? { overleaf: JSON.stringify({ project_id: 'abc123def456' }) } : { overleaf: null }) }) };
const P = 'papers/demo';
const put = (rel, text) => { const abs = path.join(hub.repo, rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, text); };
const commit = (msg) => { hub.git('add', '-A'); hub.git('-c', 'user.name=Alice', '-c', 'user.email=a@example.invalid', 'commit', '-q', '-m', msg); };
const sha = () => hub.git('rev-parse', 'HEAD').trim();
const errCode = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

beforeEach(() => {
    pg.resetForTests();
    hub = makeHub();
    cfg = pg.config(null, { dir: hub.dir, remote: hub.remote, push: false, fetchMinutes: 5, env: {} });
    linked = true;
    hub.git('branch', 'overleaf-pull/demo'); // the mirror, as pulled
});
afterEach(async () => { await pg.idle(cfg); hub.cleanup(); });

test('unpublished lists a hub edit as modified with line counts and the last author', async () => {
    put(`${P}/paper/main.tex`, `${fs.readFileSync(path.join(hub.repo, P, 'paper/main.tex'), 'utf8')}extra line\n`);
    commit('hub edit');
    const r = await pc.changes(cfg, db, 'demo', { against: 'unpublished' });
    expect(r.against).toMatchObject({ kind: 'unpublished', ref: 'overleaf-pull/demo' });
    expect(r.files).toHaveLength(1);
    expect(r.files[0]).toMatchObject({ path: 'paper/main.tex', status: 'modified', binary: false, additions: 1, deletions: 0 });
    expect(r.files[0].last_author).toBeTruthy();
    expect(r.files[0].last_at).toMatch(/^\d{4}-/);
    const d = await pc.diff(cfg, db, 'demo', { against: 'unpublished', path: 'paper/main.tex' });
    expect(d).toMatchObject({ path: 'paper/main.tex', status: 'modified', truncated: false });
    expect(d.diff).toContain('+extra line');
});

test('added, deleted and binary files; context files are not in the unpublished view', async () => {
    put(`${P}/paper/new.tex`, 'new\n');
    put(`${P}/paper/pic.png`, Buffer.from([0x89, 0x50, 0, 1, 2, 3]));
    put(`${P}/context/notes.md`, 'x\n');
    fs.rmSync(path.join(hub.repo, P, 'paper/refs.bib'));
    commit('mixed');
    const r = await pc.changes(cfg, db, 'demo', { against: 'unpublished' });
    const by = Object.fromEntries(r.files.map((f) => [f.path, f]));
    expect(Object.keys(by).sort()).toEqual(['paper/new.tex', 'paper/pic.png', 'paper/refs.bib']);
    expect(by['paper/new.tex']).toMatchObject({ status: 'added', additions: 1 });
    expect(by['paper/refs.bib'].status).toBe('deleted');
    expect(by['paper/refs.bib'].deletions).toBeGreaterThan(0);
    expect(by['paper/pic.png']).toMatchObject({ status: 'added', binary: true, size: 6 });
    expect(await pc.diff(cfg, db, 'demo', { against: 'unpublished', path: 'paper/pic.png' })).toMatchObject({ binary: true, size: 6 });
});

test('commit: compares the working tree with a commit, whole paper folder', async () => {
    const base = sha();
    put(`${P}/context/outline.md`, '# Outline\n\n1. Intro\n2. More\n');
    commit('outline');
    const r = await pc.changes(cfg, db, 'demo', { against: `commit:${base.slice(0, 10)}` });
    expect(r.files.map((f) => f.path)).toEqual(['context/outline.md']);
    expect(r.against.kind).toBe('commit');
    const d = await pc.diff(cfg, db, 'demo', { against: `commit:${base}`, path: 'context/outline.md' });
    expect(d.diff).toContain('+2. More');
    const list = await pc.commits(cfg, 'demo', { limit: 5 });
    expect(list.commits[0]).toMatchObject({ sha: sha(), subject: 'outline' });
    expect(list.commits[0].short).toBeTruthy();
});

test('last compares the paper\'s latest commit with its parent', async () => {
    put(`${P}/paper/refs.bib`, '@article{a,\n  title={A}\n}\n');
    commit('refs');
    put(`other-file.txt`, 'not this paper\n');
    commit('elsewhere');
    const r = await pc.changes(cfg, db, 'demo', {});
    expect(r.against.kind).toBe('last');
    expect(r.files.map((f) => f.path)).toEqual(['paper/refs.bib']);
    expect((await pc.diff(cfg, db, 'demo', { against: 'last', path: 'paper/refs.bib' })).status).toBe('modified');
});

test('bad refs are rejected and no_mirror is explained', async () => {
    expect(await errCode(pc.changes(cfg, db, 'demo', { against: 'commit:--output=/tmp/x' }))).toBe('bad_commit');
    expect(await errCode(pc.changes(cfg, db, 'demo', { against: 'commit:deadbeefdead' }))).toBe('no_commit');
    expect(await errCode(pc.changes(cfg, db, 'demo', { against: 'HEAD~1' }))).toBe('bad_against');
    const other = hub.git('log', '-1', '--format=%H', '--', 'papers/other').trim();
    expect(await errCode(pc.changes(cfg, db, 'demo', { against: `commit:${other}` }))).toBeNull(); // the seed commit touched both papers, so it is accepted
    put(`${P}/paper/z.tex`, 'z\n'); commit('z');
    expect(await errCode(pc.diff(cfg, db, 'demo', { against: 'last', path: '../other/paper/main.tex' }))).toBe('bad_path');
    linked = false;
    expect(await errCode(pc.changes(cfg, db, 'demo', { against: 'unpublished' }))).toBe('no_mirror');
    linked = true;
    hub.git('branch', '-D', 'overleaf-pull/demo');
    expect(await errCode(pc.changes(cfg, db, 'demo', { against: 'unpublished' }))).toBe('no_mirror');
});
