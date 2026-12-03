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
const map = (id) => fs.writeFileSync(path.join(hub.repo, 'overleaf-projects.json'), JSON.stringify({ projects: [{ id, path: 'papers/demo/paper' }] }));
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
    projectId = ol.TEST_PROJECT_ID;
    map(ol.TEST_PROJECT_ID);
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

test('only the test project, and only when row and mapping agree', async () => {
    const other = '6a5fa53812f5e9354b362376';
    projectId = other;
    map(other);
    expect(await pull()).toEqual({ state: 'skipped', reason: 'not_enabled' });
    map(ol.TEST_PROJECT_ID);
    expect(await pull()).toEqual({ state: 'skipped', reason: 'mapping_mismatch' });
    projectId = null;
    expect(await pull()).toEqual({ state: 'skipped', reason: 'no_overleaf_link' });
    projectId = ol.TEST_PROJECT_ID;
    fs.rmSync(path.join(hub.repo, 'overleaf-projects.json'));
    expect(await pull()).toEqual({ state: 'skipped', reason: 'not_mapped' });
    expect(git(hub.repo, 'branch', '--list', 'overleaf-pull/*')).toBe('');
});

test('pull commits paper/ on its own branch, leaves main alone, then is up to date', async () => {
    const main = git(hub.repo, 'rev-parse', 'main');
    expect((await pull()).state).toBe('pulled');
    const branch = ol.branchName('demo');
    const changed = git(hub.repo, 'diff', '--name-only', 'main', branch).split('\n');
    expect(changed.every((p) => p.startsWith('papers/demo/paper/'))).toBe(true);
    expect(git(hub.repo, 'show', `${branch}:papers/demo/paper/main.tex`)).toBe('from overleaf');
    expect(changed).not.toContain('papers/demo/paper/CLAUDE.md');
    expect(git(hub.repo, 'log', '-1', '--format=%an <%ae>', branch)).toBe('Overleaf <overleaf@papers.hub.invalid>');
    expect(git(hub.repo, 'rev-parse', 'main')).toBe(main);
    expect(git(hub.repo, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    expect((await pull()).state).toBe('up to date');
    expect(await ol.state(cfg, 'demo', { db })).toMatchObject({ branch, ahead: 1, behind: 0, last_error: null });
});
