// Overleaf pull (services/papersOverleaf.js): redaction and the test-project-only guard. A local bare repo stands in for Overleaf.
process.env.HUB_DB_FILE = ':memory:';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const pg = require('../services/papersGit');
const ol = require('../services/papersOverleaf');
const { makeHub } = require('./fixtures/papersRepo');

const KEY = 'olp_secretKEY1234567890';
const BASIC = Buffer.from(`git:${KEY}`).toString('base64');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let hub;
let cfg;
let remote;
let projectId;
// Only the two statements the module uses on the hub db.
const rows = new Map();
const db = {
    prepare: (sql) => ({
        get: (arg) => {
            if (sql.includes('FROM papers')) return projectId === undefined ? undefined : { overleaf: JSON.stringify({ project_id: projectId }) };
            return rows.has(arg) ? { value: rows.get(arg) } : undefined;
        },
        run: (k, v) => { rows.set(k, v); },
    }),
};
const pull = (url = remote) => ol.pull(cfg, 'demo', { db, remoteUrl: url });

beforeEach(() => {
    pg.resetForTests();
    rows.clear();
    process.env.OVERLEAF_GIT_KEY = KEY;
    hub = makeHub();
    cfg = pg.config(null, { dir: hub.dir, remote: hub.remote, push: false, fetchMinutes: 5, env: {} });
    const work = path.join(hub.root, 'ol-work');
    remote = path.join(hub.root, 'overleaf.git');
    fs.mkdirSync(work);
    git(work, 'init', '-q');
    fs.writeFileSync(path.join(work, 'main.tex'), 'from overleaf\n');
    fs.writeFileSync(path.join(work, 'CLAUDE.md'), 'not taken\n');
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', 'ol');
    git(hub.root, 'clone', '-q', '--bare', work, remote);
    projectId = ol.DEFAULT_ALLOWED_IDS;
    delete process.env.OVERLEAF_ALLOWED_IDS;
});
afterEach(async () => { await pg.idle(cfg); delete process.env.OVERLEAF_GIT_KEY; hub.cleanup(); });

test('redaction removes the key, its Basic form, headers and URL credentials', () => {
    const t = ol.redact(`a ${KEY} b ${BASIC} Authorization: Basic ${BASIC} https://git:${KEY}@git.overleaf.com/x`);
    expect(t).not.toContain(KEY);
    expect(t).not.toContain(BASIC);
});

test('a failed clone leaves no key in the answer or the stored state', async () => {
    const r = await pull(path.join(hub.root, `missing-${KEY}-${BASIC}`));
    expect(r.state).toBe('error');
    const all = JSON.stringify([r, [...rows.values()], await ol.state(cfg, 'demo', { db })]);
    expect(all).not.toContain(KEY);
    expect(all).not.toContain(BASIC);
});

const P = 'papers/demo/paper';
const BODY = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';
const read = (ref, file) => git(hub.repo, 'show', `${ref}:${P}/${file}`);
// A new commit in the stand-in Overleaf project.
const overleaf = (file, text) => {
    const work = path.join(hub.root, 'ol-work');
    fs.writeFileSync(path.join(work, file), text);
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', 'edit');
    git(work, 'push', '-q', remote, 'HEAD');
};
const hubEdit = (file, text) => {
    fs.writeFileSync(path.join(hub.repo, file), text);
    git(hub.repo, 'add', '-A');
    git(hub.repo, 'commit', '-qm', 'hub edit');
};
const proposals = () => git(hub.repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/proposal');
const outside = (ref) => git(hub.repo, 'ls-tree', '-r', ref).split('\n').filter((l) => !l.includes(`\t${P}/`) || /claude\.md$/i.test(l)).join('\n');

test('only allowed ids are pulled', async () => {
    const other = '6a5fa53812f5e9354b362376';
    projectId = other;
    expect(await pull()).toEqual({ state: 'skipped', reason: 'not_enabled' });
    projectId = null;
    expect(await pull()).toEqual({ state: 'skipped', reason: 'no_overleaf_link' });
    expect(git(hub.repo, 'branch', '--list', 'overleaf-pull/*')).toBe('');
    projectId = other;
    process.env.OVERLEAF_ALLOWED_IDS = `x, ${other}`;
    expect((await pull()).state).toBe('pulled');
    projectId = ol.DEFAULT_ALLOWED_IDS;
    expect(await pull()).toEqual({ state: 'skipped', reason: 'not_enabled' });
});

test('first pull: Overleaf wins in main, the old main is parked, nothing outside paper/ changes; then a no-op', async () => {
    const before = git(hub.repo, 'rev-parse', 'main');
    const rest = outside('main');
    const r = await pull();
    expect(r).toMatchObject({ state: 'pulled', merge: 'conflicts' });
    expect(read('main', 'main.tex')).toBe('from overleaf');
    expect(outside('main')).toBe(rest);
    expect(git(hub.repo, 'status', '--porcelain')).toBe('');
    expect(proposals()).toBe(r.conflicts[0].branch);
    expect(git(hub.repo, 'rev-parse', proposals())).toBe(before);
    expect(r.conflicts[0].files).toContain('paper/main.tex');
    const branch = ol.branchName('demo');
    expect(git(hub.repo, 'ls-tree', '-r', '--name-only', branch)).toBe(`${P}/main.tex`);
    expect(git(hub.repo, 'log', '-1', '--format=%an <%ae>|%P', branch)).toBe('Overleaf <overleaf@papers.hub.invalid>|');

    const main = git(hub.repo, 'rev-parse', 'main');
    expect(await pull()).toMatchObject({ state: 'up to date', merge: null });
    expect(git(hub.repo, 'rev-parse', 'main')).toBe(main);
    expect(await ol.state(cfg, 'demo', { db })).toMatchObject({ branch, ahead: 0, last_error: null });
});

test('a clean merge keeps hub edits; the mirror is parented on the previous mirror', async () => {
    overleaf('main.tex', BODY);
    await pull();
    const first = git(hub.repo, 'rev-parse', ol.branchName('demo'));
    const parked = proposals();
    hubEdit(`${P}/main.tex`, BODY.replace('one', 'ONE hub'));
    hubEdit(`${P}/hub-only.tex`, 'mine\n');
    overleaf('main.tex', BODY.replace('seven', 'SEVEN overleaf'));
    expect(await pull()).toMatchObject({ state: 'pulled', merge: 'merged' });
    expect(read('main', 'main.tex')).toBe(BODY.replace('one', 'ONE hub').replace('seven', 'SEVEN overleaf').trim());
    expect(read('main', 'hub-only.tex')).toBe('mine');
    expect(git(hub.repo, 'rev-parse', `${ol.branchName('demo')}^`)).toBe(first);
    expect(proposals()).toBe(parked);
});

test('a clash: Overleaf wins the clashing part, main is parked and flagged, dismiss deletes the branch', async () => {
    overleaf('main.tex', BODY);
    const old = (await pull()).conflicts[0].branch;
    await ol.dismiss(cfg, 'demo', old, { db });
    hubEdit(`${P}/main.tex`, BODY.replace('one', 'ONE hub').replace('seven', 'SEVEN hub'));
    const before = git(hub.repo, 'rev-parse', 'main');
    overleaf('main.tex', BODY.replace('seven', 'SEVEN overleaf'));
    const r = await pull();
    expect(r.merge).toBe('conflicts');
    expect(read('main', 'main.tex')).toBe(BODY.replace('one', 'ONE hub').replace('seven', 'SEVEN overleaf').trim());
    expect(r.conflicts).toEqual([{ branch: expect.stringMatching(/^proposal\/demo\//), files: ['paper/main.tex'], at: expect.any(String) }]);
    expect(git(hub.repo, 'rev-parse', r.conflicts[0].branch)).toBe(before);
    expect((await ol.state(cfg, 'demo', { db })).conflicts).toHaveLength(1);
    expect(await ol.dismiss(cfg, 'demo', 'proposal/demo/none', { db })).toBeNull();
    expect(await ol.dismiss(cfg, 'demo', r.conflicts[0].branch, { db })).toEqual([]);
    expect(() => git(hub.repo, 'rev-parse', '--verify', r.conflicts[0].branch)).toThrow();
});

test('a dirty tree or another checkout blocks the pull and changes nothing', async () => {
    const main = git(hub.repo, 'rev-parse', 'main');
    fs.writeFileSync(path.join(hub.repo, 'stray.txt'), 'x');
    expect((await pull()).state).toBe('blocked');
    fs.rmSync(path.join(hub.repo, 'stray.txt'));
    git(hub.repo, 'checkout', '-qb', 'side');
    expect((await pull()).state).toBe('blocked');
    expect(git(hub.repo, 'rev-parse', 'main')).toBe(main);
    expect(git(hub.repo, 'branch', '--list', 'overleaf-pull/*', 'proposal/*')).toBe('');
    expect((await ol.state(cfg, 'demo', { db })).status).toBe('blocked');
});

test('a new paper folder gets the stubs once, never overwriting, and a pull counts changed files', async () => {
    const scaffold = require('../services/papersScaffold');
    fs.mkdirSync(path.join(hub.repo, 'papers', 'fresh', 'context'), { recursive: true });
    fs.writeFileSync(path.join(hub.repo, 'papers', 'fresh', 'context', 'claims.md'), 'mine\n');
    expect(await scaffold.scaffold(cfg, 'fresh', 'A Fresh Paper')).toMatchObject({ state: 'ok', commit: expect.any(String) });
    expect(fs.readFileSync(path.join(hub.repo, 'papers/fresh/context/claims.md'), 'utf8')).toBe('mine\n');
    expect(git(hub.repo, 'ls-files', 'papers/fresh').split('\n')).toEqual(['papers/fresh/CLAUDE.md', 'papers/fresh/context/INSTRUCTIONS.md', 'papers/fresh/context/outline.md']);
    expect(await scaffold.scaffold(cfg, 'fresh', 'A Fresh Paper')).toEqual({ state: 'ok', commit: null });
    fs.rmSync(path.join(hub.repo, 'papers/fresh/context/claims.md')); // an untracked file would block the pull
    expect((await pull()).changed_files).toBeGreaterThan(0);
    expect((await pull()).changed_files).toBe(0);
});

// One open clash: hub text on the proposal branch, Overleaf text in main.
const HUB = BODY.replace('one', 'ONE hub').replace('seven', 'SEVEN hub');
const OL = BODY.replace('seven', 'SEVEN overleaf');
async function clash() {
    overleaf('main.tex', BODY);
    const old = (await pull()).conflicts[0].branch;
    await ol.dismiss(cfg, 'demo', old, { db });
    hubEdit(`${P}/main.tex`, HUB);
    overleaf('main.tex', OL);
    return (await pull()).conflicts[0].branch;
}
const branchGone = (b) => { try { git(hub.repo, 'rev-parse', '--verify', b); return false; } catch (e) { return true; } };

test('conflictDetail gives both texts; unknown branches are null', async () => {
    const b = await clash();
    const d = await ol.conflictDetail(cfg, 'demo', b, { db });
    expect(d.files).toEqual([expect.objectContaining({ path: 'paper/main.tex', hub: HUB, binary: false, too_large: false })]);
    expect(d.files[0].overleaf).toContain('SEVEN overleaf');
    expect(await ol.conflictDetail(cfg, 'demo', 'proposal/demo/x', { db })).toBeNull();
});

test('resolve: hub, custom and overleaf choices; one commit; branch and flag gone; hub text marks published_pending', async () => {
    const logs = [];
    let b = await clash();
    const head = git(hub.repo, 'rev-parse', 'main');
    const r = await ol.resolve(cfg, 'demo', b, [{ path: 'paper/main.tex', choice: 'hub' }], { db, log: (t) => logs.push(t) });
    expect(r).toMatchObject({ state: 'resolved', applied: 1, published_pending: true });
    expect(read('main', 'main.tex')).toBe(HUB.trim());
    expect(git(hub.repo, 'rev-list', '--count', `${head}..main`)).toBe('1');
    expect(git(hub.repo, 'log', '-1', '--format=%s', 'main')).toBe('Resolve Overleaf conflict: demo');
    expect(branchGone(b)).toBe(true);
    expect(conflictsOfNow()).toEqual([]);
    expect(logs[0]).toContain('paper/main.tex -> hub');
    b = await clash2();
    const c = await ol.resolve(cfg, 'demo', b, [{ path: 'paper/main.tex', choice: 'custom', text: 'mine\n' }], { db });
    expect(c.state).toBe('resolved');
    expect(read('main', 'main.tex')).toBe('mine');
    b = await clash2();
    const o = await ol.resolve(cfg, 'demo', b, [{ path: 'paper/main.tex', choice: 'overleaf' }], { db });
    expect(o).toMatchObject({ state: 'resolved', commit: null, applied: 0 });
    expect(branchGone(b)).toBe(true);
});
const conflictsOfNow = () => ol.conflictsOf(db, 'demo');
let n = 0;
async function clash2() {
    n++;
    hubEdit(`${P}/main.tex`, `${HUB}hub more ${n}\n`);
    overleaf('main.tex', `${OL}ol more ${n}\n`);
    const r = await pull();
    return r.conflicts[0].branch;
}

test('resolve refuses incomplete decisions and a dirty tree (state blocked, nothing changed)', async () => {
    const b = await clash();
    expect((await ol.resolve(cfg, 'demo', b, [], { db })).state).toBe('invalid');
    expect((await ol.resolve(cfg, 'demo', b, [{ path: 'paper/main.tex', choice: 'nope' }], { db })).state).toBe('invalid');
    fs.writeFileSync(path.join(hub.repo, 'stray.txt'), 'x');
    const r = await ol.resolve(cfg, 'demo', b, [{ path: 'paper/main.tex', choice: 'hub' }], { db });
    expect(r.state).toBe('blocked');
    expect(branchGone(b)).toBe(false);
    expect(conflictsOfNow()).toHaveLength(1);
});

test('prune deletes only unflagged proposal branches older than 30 days', async () => {
    const b = await clash();
    const tip = git(hub.repo, 'rev-parse', 'main');
    git(hub.repo, 'branch', 'proposal/demo/20200101T000000000Z', tip);
    const fresh = `proposal/demo/${new Date().toISOString().replace(/[-:.]/g, '')}`;
    git(hub.repo, 'branch', fresh, tip);
    const gone = await ol.prune(cfg, { db });
    expect(gone).toEqual(['proposal/demo/20200101T000000000Z']);
    expect(branchGone(b)).toBe(false);
    expect(branchGone(fresh)).toBe(false);
});

test('the MCP tool exposes no resolve action', () => {
    const src = fs.readFileSync(path.join(__dirname, '../services/mcp/domains/papers.js'), 'utf8');
    expect(src).not.toMatch(/papersOverleaf\.(resolve|dismiss)/);
});

test('a failing log callback does not turn a committed resolve into an error', async () => {
    const b = await clash();
    const r = await ol.resolve(cfg, 'demo', b, [{ path: 'paper/main.tex', choice: 'overleaf' }], { db, log: () => { throw new Error('no paper 7'); } });
    expect(r.state).toBe('resolved');
});
