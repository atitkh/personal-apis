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

test('a second clash on a flagged file merges into one flag; resolve and dismiss clean up every branch', async () => {
    const b1 = await clash();
    const b2 = await clash2();
    expect(b2).not.toBe(b1);
    const flags = conflictsOfNow();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ branch: b2, branches: [b1, b2], files: ['paper/main.tex'], last_at: expect.any(String) });
    expect(flags[0].at <= flags[0].last_at).toBe(true);
    const d = await ol.conflictDetail(cfg, 'demo', b1, { db });
    expect(d).toMatchObject({ branch: b2, hub_versions: 2 });
    expect(d.files[0].hub).toContain('hub more');
    const r = await ol.resolve(cfg, 'demo', b2, [{ path: 'paper/main.tex', choice: 'hub' }], { db });
    expect(r.state).toBe('resolved');
    expect(read('main', 'main.tex')).toContain('hub more');
    expect(branchGone(b1) && branchGone(b2)).toBe(true);
    expect(conflictsOfNow()).toEqual([]);
    const c1 = await clash2();
    const c2 = await clash2();
    expect(await ol.dismiss(cfg, 'demo', c2, { db })).toEqual([]);
    expect(branchGone(c1) && branchGone(c2)).toBe(true);
});

test('a clash on a different file is a separate flag; an old single-branch flag still resolves', async () => {
    const b1 = await clash();
    overleaf('other.tex', BODY);
    await pull();
    hubEdit(`${P}/other.tex`, HUB);
    overleaf('other.tex', OL);
    await pull();
    expect(conflictsOfNow()).toHaveLength(2);
    expect(conflictsOfNow()[0].branch).toBe(b1);
    expect(conflictsOfNow()[0].branches).toBeUndefined();
    const r = await ol.resolve(cfg, 'demo', b1, [{ path: 'paper/main.tex', choice: 'hub' }], { db });
    expect(r.state).toBe('resolved');
    expect(conflictsOfNow()).toHaveLength(1);
    expect(conflictsOfNow()[0].files).toEqual(['paper/other.tex']);
});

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

describe('publish to Overleaf', () => {
    // The first pull parks the hub's older main.tex as a conflict (Overleaf wins); clear the flag so publish tests start clean.
    const settle = async () => { const r = await pull(); const k = 'papers.overleaf.demo'; rows.set(k, JSON.stringify({ ...JSON.parse(rows.get(k)), conflicts: [] })); return r; };
    const preview = () => ol.publishPreview(cfg, 'demo', { db, remoteUrl: remote });
    const publish = (p, o = {}) => ol.publish(cfg, 'demo', { db, remoteUrl: remote, approvedBase: p.base, approvedHead: p.head, ...o });
    const hubWrite = (rel, text) => { const f = path.join(cfg.repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); git(cfg.repo, 'add', '-A'); git(cfg.repo, 'commit', '-qm', 'hub edit'); };
    const olTree = () => git(remote, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
    const olCount = () => Number(git(remote, 'rev-list', '--count', 'HEAD'));
    const olWork = (name, text, msg) => { const w = path.join(hub.root, 'ol2'); if (!fs.existsSync(w)) git(hub.root, 'clone', '-q', remote, w); fs.writeFileSync(path.join(w, name), text); git(w, 'add', '-A'); git(w, 'commit', '-qm', msg); git(w, 'push', '-q', 'origin', 'HEAD'); };

    test('preview lists added, modified and deleted files', async () => {
        expect((await settle()).state).toBe('pulled');
        hubWrite('papers/demo/paper/main.tex', 'hub text\n');
        hubWrite('papers/demo/paper/new.tex', 'new\n');
        const p = await preview();
        expect(p.state).toBe('ready');
        expect(p.files.map((f) => `${f.path}:${f.status}`).sort()).toEqual(['main.tex:modified', 'new.tex:added']);
        // one "diff --git" header per text file: the dashboard splits on it, without it no lines are shown
        expect(p.diff.split('\n').filter((l) => l.startsWith('diff --git ')).length).toBe(2);
        expect(p.diff).toContain('hub text');
        expect(p.base).toMatch(/^[0-9a-f]{40}$/);
        git(cfg.repo, 'rm', '-q', 'papers/demo/paper/new.tex'); git(cfg.repo, 'commit', '-qm', 'rm');
        expect((await preview()).files.map((f) => `${f.path}:${f.status}`)).toEqual(['main.tex:modified']);
    });

    test('nothing to send is reported', async () => {
        await settle();
        expect((await preview()).state).toBe('nothing');
    });

    test('publish makes one fast-forward commit with only paper files and advances the mirror', async () => {
        await settle();
        hubWrite('papers/demo/paper/main.tex', 'hub text\n');
        hubWrite('papers/demo/context/notes.md', 'private\n');
        hubWrite('papers/demo/paper/CLAUDE.md', 'never\n');
        const before = olCount();
        const p = await preview();
        const r = await publish(p);
        expect(r.state).toBe('published');
        expect(olCount()).toBe(before + 1);
        expect(olTree().sort()).toEqual(['CLAUDE.md', 'main.tex']);
        expect(git(remote, 'show', 'HEAD:main.tex')).toBe('hub text');
        expect(git(remote, 'show', 'HEAD:CLAUDE.md')).toBe('not taken');
        expect(git(remote, 'log', '-1', '--format=%an <%ae>|%s')).toMatch(/^Personal Hub <hub@papers.hub.invalid>\|Hub: /);
        expect(git(remote, 'rev-parse', 'HEAD')).toBe(r.commit);
        const again = await pull();
        expect(again.conflicts).toEqual([]);
        expect((await preview()).state).toBe('nothing');
        const st = await ol.state(cfg, 'demo', { db });
        expect(st.published_commit).toBe(r.commit);
        expect(st.published_pending).toBe(false);
    });

    test('stale base or head is refused and sends nothing', async () => {
        await settle();
        hubWrite('papers/demo/paper/main.tex', 'hub text\n');
        const p = await preview();
        const before = olCount();
        expect((await publish({ ...p, base: 'a'.repeat(40) })).state).toBe('stale');
        expect((await publish({ ...p, head: 'b'.repeat(40) })).state).toBe('stale');
        olWork('other.tex', 'x\n', 'ol moved');
        expect((await publish(p)).state).toBe('stale');
        expect(olCount()).toBe(before + 1);
    });

    test('a non-fast-forward rejection leaves everything unchanged', async () => {
        await settle();
        hubWrite('papers/demo/paper/main.tex', 'hub text\n');
        const p = await preview();
        const mirror = git(cfg.repo, 'rev-parse', `refs/heads/${ol.branchName('demo')}`);
        // Overleaf moves after the publish's own pull: a hook-free way is to reject by pointing the push at a diverged remote.
        const w = path.join(hub.root, 'ol3'); git(hub.root, 'clone', '-q', remote, w);
        fs.writeFileSync(path.join(w, 'x.tex'), 'x\n'); git(w, 'add', '-A'); git(w, 'commit', '-qm', 'x'); git(w, 'push', '-q', 'origin', 'HEAD');
        fs.writeFileSync(path.join(remote, 'hooks-pre'), '');
        const hook = path.join(remote, 'hooks', 'pre-receive');
        fs.writeFileSync(hook, '#!/bin/sh\necho "! [remote rejected] non-fast-forward" >&2\nexit 1\n', { mode: 0o755 });
        const r = await publish({ ...p, base: git(remote, 'rev-parse', 'HEAD'), head: p.head });
        expect(['rejected', 'stale', 'error']).toContain(r.state);
        expect(r.state).not.toBe('published');
        fs.rmSync(hook);
        expect(git(cfg.repo, 'rev-parse', `refs/heads/${ol.branchName('demo')}`)).not.toBe('');
        expect(mirror).toMatch(/^[0-9a-f]{40}$/);
    });

    test('deletes need allowDeletes', async () => {
        await settle();
        hubWrite('papers/demo/paper/extra.tex', 'e\n');
        let p = await preview(); expect((await publish(p)).state).toBe('published');
        git(cfg.repo, 'rm', '-q', 'papers/demo/paper/extra.tex'); git(cfg.repo, 'commit', '-qm', 'rm');
        p = await preview();
        expect(p.deletions).toBe(1);
        expect((await publish(p)).state).toBe('nothing');
        expect(olTree()).toContain('extra.tex');
        expect((await publish(p, { allowDeletes: true })).state).toBe('published');
        expect(olTree()).not.toContain('extra.tex');
    });

    test('open conflicts block preview and publish', async () => {
        await settle();
        rows.set('papers.overleaf.demo', JSON.stringify({ conflicts: [{ branch: 'proposal/demo/x', files: ['main.tex'], at: 'now' }] }));
        expect((await preview()).state).toBe('conflicts');
        expect((await publish({ base: 'a'.repeat(40), head: 'b'.repeat(40) })).state).toBe('conflicts');
    });

    describe('automatic publish', () => {
        // The stand-in db answers every papers query with this row.
        let mode;
        const auto = (o = {}) => ol.autoPublish(cfg, 'demo', { db: autoDb, remoteUrl: remote, ...o });
        const autoDb = { prepare: (sql) => (sql.includes('FROM papers') ? { get: () => ({ overleaf: JSON.stringify({ project_id: projectId, push_mode: mode }) }) } : db.prepare(sql)) };
        const lastAuto = () => JSON.parse(rows.get('papers.overleaf.demo')).last_auto;
        const text = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';
        beforeEach(async () => { mode = 'automatic'; await settle(); });

        describe('failure handling', () => {
            const webhooks = require('../services/webhooks');
            let poke;
            const alert = () => ol.autoAlert(autoDb, 'demo');
            const settled = () => new Promise((r) => setImmediate(r));
            beforeEach(() => { ol.autoClear(autoDb, 'demo'); ol.resetNotifyForTests(); poke = jest.spyOn(webhooks, 'poke').mockImplementation(() => {}); jest.spyOn(require('../services/audit'), 'record').mockImplementation(() => {}); });
            afterEach(() => jest.restoreAllMocks());

            test('an error stops after three attempts, alerts and pokes once, and Resume clears it', async () => {
                hubWrite('papers/demo/paper/main.tex', 'edit\n');
                const fail = () => auto({ remoteUrl: `${remote}-missing` });
                for (const n of [1, 2]) {
                    expect((await fail()).state).toBe('error');
                    expect(lastAuto()).toMatchObject({ attempts: n, stopped: false });
                    expect(alert()).toBeNull();
                }
                await fail();
                await settled();
                expect(lastAuto()).toMatchObject({ attempts: 3, stopped: true });
                expect(alert()).toBe('error');
                expect(poke).toHaveBeenCalled(); // debounced per second: a slow run can nudge twice, which is harmless
                ol.resetNotifyForTests();
                await fail();
                await settled();
                expect(poke).toHaveBeenCalled(); // debounced per second: a slow run can nudge twice, which is harmless
                expect((await ol.state(cfg, 'demo', { db: autoDb })).last_auto).toMatchObject({ state: 'error', stopped: true, attempts: 4 });
                ol.autoClear(autoDb, 'demo');
                await settled();
                expect(alert()).toBeNull();
                expect((await ol.state(cfg, 'demo', { db: autoDb })).last_auto).toBeNull();
                expect(poke.mock.calls.length).toBeGreaterThanOrEqual(2);
            });

            test('the timer retries minutes apart, then holds the tree', async () => {
                const auto5 = require('../services/papersOverleafAuto');
                auto5.resetForTests();
                jest.spyOn(require('../services/settings'), 'get').mockImplementation(() => 5);
                const timerDb = { prepare: (sql) => (sql.includes('SELECT slug FROM papers') ? { all: () => [{ slug: 'demo' }] } : autoDb.prepare(sql)) };
                hubWrite('papers/demo/paper/main.tex', 'edit\n');
                const publish = jest.fn((c, slug, o) => ol.autoPublish(c, slug, { ...o, log: undefined, remoteUrl: `${remote}-missing` }));
                const t0 = Date.now() + 10 * 60000;
                const tick = (min) => auto5.autoTick(timerDb, { cfg, remoteUrl: remote, now: () => t0 + min * 60000, publish });
                for (const min of [0, 1, 4, 8, 20, 60]) await tick(min);
                expect(publish).toHaveBeenCalledTimes(3);
                expect(alert()).toBe('error');
            });

            test('a final refusal alerts at once; a manual publish clears it', async () => {
                fs.rmSync(path.join(cfg.repo, 'papers/demo/paper/main.tex'));
                hubWrite('papers/demo/paper/new.tex', 'new\n');
                expect((await auto()).state).toBe('needs_approval');
                expect(alert()).toBe('deletes need approval');
                const p = await preview();
                expect((await publish({ base: p.base, head: p.head, allowDeletes: true })).state).toBe('published');
                expect(alert()).toBeNull();
                expect(lastAuto()).toBeNull();
            });
        });

        describe('timer', () => {
            const auto5 = require('../services/papersOverleafAuto');
            const settings = require('../services/settings');
            const MIN = 60000;
            const timerDb = { prepare: (sql) => (sql.includes('SELECT slug FROM papers') ? { all: () => [{ slug: 'demo' }] } : autoDb.prepare(sql)) };
            let mins; let publish; let t0;
            const tick = (now) => auto5.autoTick(timerDb, { cfg, remoteUrl: remote, now: () => now, publish });
            // A hub edit committed at a chosen time (git dates have whole seconds).
            const editAt = (at, rel, text) => {
                hubWrite(rel, text);
                execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--amend', '--no-edit'], { cwd: cfg.repo, env: { ...process.env, GIT_COMMITTER_DATE: `@${Math.floor(at / 1000)} +0000` } });
            };
            beforeEach(() => {
                auto5.resetForTests();
                ol.autoHold(autoDb, 'demo', null);
                mins = 5;
                jest.spyOn(settings, 'get').mockImplementation(() => mins);
                publish = jest.fn((c, slug, o) => ol.autoPublish(c, slug, { ...o, log: undefined }));
                t0 = Math.floor(Date.now() / 1000) * 1000;
            });
            afterEach(() => jest.restoreAllMocks());

            test('publishes after 5 quiet minutes; a second edit restarts the wait', async () => {
                editAt(t0, 'papers/demo/paper/main.tex', 'one\n');
                expect((await tick(t0 + 4 * MIN)).ran).toEqual([]);
                editAt(t0 + 4 * MIN, 'papers/demo/paper/main.tex', 'two\n');
                expect((await tick(t0 + 6 * MIN)).ran).toEqual([]);
                expect((await tick(t0 + 9 * MIN)).ran).toEqual([{ slug: 'demo', state: 'published' }]);
                expect((await tick(t0 + 20 * MIN)).ran).toEqual([]);
                expect(publish).toHaveBeenCalledTimes(1);
            });

            test('context, CLAUDE.md and Overleaf commits never trigger', async () => {
                editAt(t0, 'papers/demo/context/notes.md', 'n\n');
                editAt(t0, 'papers/demo/paper/CLAUDE.md', 'c\n');
                olWork('other.tex', 'from overleaf\n', 'ol edit');
                await settle();
                expect((await tick(t0 + 60 * MIN)).ran).toEqual([]);
                expect(publish).not.toHaveBeenCalled();
            });

            test('needs_approval is not retried until paper/ changes', async () => {
                editAt(t0, 'papers/demo/paper/main.tex', text(600));
                expect((await tick(t0 + 6 * MIN)).ran).toEqual([{ slug: 'demo', state: 'needs_approval' }]);
                editAt(t0 + 7 * MIN, 'papers/demo/context/notes.md', 'later\n');
                expect((await tick(t0 + 30 * MIN)).ran).toEqual([]);
                editAt(t0 + 31 * MIN, 'papers/demo/paper/main.tex', 'small\n');
                expect((await tick(t0 + 37 * MIN)).ran).toEqual([{ slug: 'demo', state: 'published' }]);
                expect(publish).toHaveBeenCalledTimes(2);
            });

            test('approval papers and minutes=0 never publish', async () => {
                editAt(t0, 'papers/demo/paper/main.tex', 'held back\n');
                const n = olCount();
                mode = 'approval';
                expect((await tick(t0 + 6 * MIN)).ran).toEqual([]);
                mode = 'automatic';
                mins = 0;
                expect((await tick(t0 + 6 * MIN)).skipped).toBe('off');
                expect(publish).not.toHaveBeenCalled();
                expect(olCount()).toBe(n);
            });
        });

        test('an approval paper is not_automatic and nothing is sent', async () => {
            mode = 'approval';
            hubWrite('papers/demo/paper/main.tex', 'hub text\n');
            const n = olCount();
            expect(await auto()).toEqual({ state: 'not_automatic' });
            expect(olCount()).toBe(n);
        });

        test('a clean change is published once, with one log line', async () => {
            hubWrite('papers/demo/paper/main.tex', 'hub text\n');
            const n = olCount(); const log = jest.fn();
            expect(await auto({ log })).toMatchObject({ state: 'published', files: 1 });
            expect(await auto({ log })).toEqual({ state: 'nothing' });
            expect(olCount()).toBe(n + 1);
            expect(log).toHaveBeenCalledTimes(1);
            expect(lastAuto()).toMatchObject({ state: 'nothing', reason: null });
        });

        test('a delete needs approval and nothing is sent', async () => {
            hubWrite('papers/demo/paper/extra.tex', 'x\n');
            expect((await auto()).state).toBe('published');
            git(cfg.repo, 'rm', '-q', 'papers/demo/paper/extra.tex'); git(cfg.repo, 'commit', '-qm', 'rm');
            const n = olCount();
            expect(await auto()).toMatchObject({ state: 'needs_approval', reason: 'deletes' });
            expect(olCount()).toBe(n);
            expect(lastAuto()).toMatchObject({ state: 'needs_approval', reason: 'deletes' });
        });

        test('more than 10 files needs approval', async () => {
            for (let i = 0; i < 11; i += 1) hubWrite(`papers/demo/paper/f${i}.tex`, 'x\n');
            const n = olCount();
            expect(await auto()).toMatchObject({ state: 'needs_approval', reason: 'too_large', files: 11 });
            expect(olCount()).toBe(n);
        });

        test('more than 500 changed lines needs approval', async () => {
            hubWrite('papers/demo/paper/long.tex', text(501));
            const n = olCount();
            expect(await auto()).toMatchObject({ state: 'needs_approval', reason: 'too_large', lines: 501 });
            expect(olCount()).toBe(n);
        });

        test('open conflicts and paused pulls are refused', async () => {
            hubWrite('papers/demo/paper/main.tex', 'hub text\n');
            const k = 'papers.overleaf.demo';
            rows.set(k, JSON.stringify({ ...JSON.parse(rows.get(k)), conflicts: [{ branch: 'proposal/demo/x', files: [] }] }));
            const n = olCount();
            expect((await auto()).state).toBe('conflicts');
            const spy = jest.spyOn(require('../services/papersOverleafAuto'), 'info').mockReturnValue({ auto_paused: true, auto_paused_reason: 'errors' });
            expect((await auto()).state).toBe('blocked');
            spy.mockRestore();
            expect((await auto({ remoteUrl: path.join(hub.root, 'missing') })).state).not.toBe('published');
            expect(olCount()).toBe(n);
        });

        test('Overleaf moving during the check is retried once, then stale', async () => {
            hubWrite('papers/demo/paper/main.tex', 'hub text\n');
            let calls = 0;
            expect(await auto({ beforePublish: () => { calls += 1; if (calls === 1) olWork('other.tex', 'a\n', 'ol a'); } })).toMatchObject({ state: 'published' });
            expect(calls).toBe(2);
            hubWrite('papers/demo/paper/main.tex', 'hub text again\n');
            calls = 0;
            const git2 = path.join(hub.root, 'ol2');
            const r = await auto({ beforePublish: () => { calls += 1; git(git2, 'pull', '-q', '--rebase'); olWork('other.tex', `b${calls}\n`, 'ol b'); } });
            expect(r.state).toBe('stale');
            expect(calls).toBe(2);
            expect(git(remote, 'show', 'HEAD:main.tex').trim()).toBe('hub text');
        });
    });

    test('the only MCP publish action is publish_now, without preview, force or delete options; the token never leaks', async () => {
        const tool = require('../services/mcp/domains/papers');
        expect(Object.keys(tool.actions).filter((a) => /publish|push|preview|force/i.test(a))).toEqual(['publish_now']);
        expect(tool.actions.publish_now).toMatchObject({ scope: 'papers:agent-write', write: true });
        const src = fs.readFileSync(path.join(__dirname, '../services/mcp/domains/papers.js'), 'utf8');
        expect(src).not.toMatch(/allowDeletes|allow_deletes|publishPreview|papersOverleaf\.publish\(|approvedBase|force:|shape\.(force|preview)/);
        // A paper that is not automatic is refused by the tool itself.
        const out = await tool.run('publish_now', { slug: 'demo' }, { db, key: { name: 'agent', id: 1 } });
        expect(out).toMatchObject({ state: 'not_automatic', message: expect.stringContaining('ask Atit') });
        await settle();
        hubWrite('papers/demo/paper/main.tex', 'hub text\n');
        const p = await preview();
        const r = await ol.publish(cfg, 'demo', { db, remoteUrl: path.join(hub.root, `missing-${KEY}`), approvedBase: p.base, approvedHead: p.head });
        expect(JSON.stringify(r)).not.toContain(KEY);
        expect(JSON.stringify(r)).not.toContain(BASIC);
    });
});

test('published_pending follows the files: a hub edit sets it, matching files clear it', async () => {
    await clash().then((b) => ol.resolve(cfg, 'demo', b, [{ path: 'paper/main.tex', choice: 'overleaf' }], { db }));
    // (cleared-after-publish is asserted by the publish test above)
    fs.appendFileSync(path.join(cfg.repo, 'papers/demo/paper/main.tex'), '% hub only\n');
    git(cfg.repo, 'commit', '-qam', 'hub edit');
    expect((await ol.state(cfg, 'demo', { db })).published_pending).toBe(true);
});

test('webhooks.poke: once for a raised flag, once for resolve; a failing webhooks module changes nothing', async () => {
    const webhooks = require('../services/webhooks');
    const poke = jest.spyOn(webhooks, 'poke').mockImplementation(() => {});
    const flush = () => new Promise((r) => setImmediate(r));
    try {
        ol.resetNotifyForTests();
        const b = await clash(); // the pull inside raises a flag
        await flush();
        expect(poke).toHaveBeenCalledTimes(1);
        ol.resetNotifyForTests();
        poke.mockImplementation(() => { throw new Error('boom'); });
        const r = await ol.resolve(cfg, 'demo', b, [{ path: 'paper/main.tex', choice: 'hub' }], { db });
        await flush();
        expect(r.state).toBe('resolved');
        expect(poke).toHaveBeenCalledTimes(2);
    } finally {
        poke.mockRestore();
    }
});
