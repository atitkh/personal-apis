// The Papers-Hub working clone (services/papersGit.js) on temp repos with a bare remote. No Gitea, no network.
process.env.HUB_DB_FILE = ':memory:';

const fs = require('fs');
const http = require('http');
const path = require('path');
const pg = require('../services/papersGit');
const { makeHub } = require('./fixtures/papersRepo');

let hub;
let cfg;
const cfgFor = (extra = {}) => pg.config(null, { dir: hub.dir, remote: hub.remote, push: false, fetchMinutes: 5, env: {}, ...extra });
beforeEach(() => { pg.resetForTests(); hub = makeHub(); cfg = cfgFor(); });
afterEach(async () => { await pg.idle(cfg); hub.cleanup(); });
const demo = () => pg.paperDir(cfg, 'demo');
const fail = async (p) => { try { await p; } catch (e) { return e.code; } return 'no error'; };
const failSync = (fn) => { try { fn(); } catch (e) { return e.code; } return 'no error'; };

describe('reading', () => {
    test('tree lists files with sizes and kinds, binary marked, depth limited', () => {
        const t = pg.listFiles(cfg, demo());
        expect(t.files.map((f) => f.path)).toEqual(expect.arrayContaining(['paper/', 'paper/main.tex', 'paper/fig.png', 'context/INSTRUCTIONS.md']));
        expect(t.files.find((f) => f.path === 'paper/fig.png')).toMatchObject({ kind: 'binary', size: 7 });
        expect(pg.listFiles(cfg, demo(), { depth: 1 }).files.some((f) => f.path === 'paper/main.tex')).toBe(false);
        expect(pg.listFiles(cfg, demo(), { sub: 'context' }).files.map((f) => f.path)).toContain('context/INSTRUCTIONS.md');
    });

    test('read returns content and the sha256 of the whole file; a window keeps the whole-file hash', () => {
        const r = pg.readFile(cfg, demo(), 'paper/main.tex');
        expect(r.sha256).toBe(pg.sha256(fs.readFileSync(path.join(hub.repo, 'papers/demo/paper/main.tex'))));
        expect(r.content).toMatch(/Hello world/);
        const w = pg.readFile(cfg, demo(), 'paper/main.tex', { from_line: 3, lines: 1 });
        expect(w).toMatchObject({ content: 'Hello world, this is the intro.', partial: true, sha256: r.sha256, total_lines: 5 });
    });

    test('a binary file is never returned as text; a big text file is cut with a note', () => {
        const b = pg.readFile(cfg, demo(), 'paper/fig.png');
        expect(b).toMatchObject({ kind: 'binary', content: null, size: 7 });
        fs.writeFileSync(path.join(hub.repo, 'papers/demo/paper/big.txt'), 'x'.repeat(300 * 1024));
        const big = pg.readFile(cfg, demo(), 'paper/big.txt');
        expect(big.truncated).toBe(true);
        expect(big.content.length).toBe(pg.READ_DEFAULT);
        expect(big.size).toBe(300 * 1024);
    });

    test('search: literal, regex, context, cap, several folders, skips binary', () => {
        const s = pg.searchFiles(cfg, [demo()], { query: 'hello', context: 1 });
        expect(s.results[0]).toMatchObject({ paper: 'demo', path: 'paper/main.tex', line: 3 });
        expect(s.results[0].before).toHaveLength(1);
        expect(pg.searchFiles(cfg, [demo()], { query: '\\\\cite\\{\\w+\\}', regex: true }).count).toBe(1);
        expect(pg.searchFiles(cfg, [demo(), pg.paperDir(cfg, 'other')], { query: 'text' }).results.map((r) => r.paper)).toContain('other');
        expect(pg.searchFiles(cfg, [demo()], { query: 'e', max_results: 2 })).toMatchObject({ count: 2, more: true });
        expect(failSync(() => pg.searchFiles(cfg, [demo()], { query: '(', regex: true }))).toBe('bad_regex');
    });

    test('_shared and a missing paper folder', () => {
        expect(pg.listFiles(cfg, pg.paperDir(cfg, '_shared')).files.map((f) => f.path)).toEqual(['phrases.md']);
        expect(failSync(() => pg.paperDir(cfg, 'nope'))).toBe('no_paper_folder');
        expect(failSync(() => pg.paperDir(cfg, '../x'))).toBe('bad_paper');
    });
});

describe('path guard', () => {
    test.each([
        ['absolute', '/etc/passwd'], ['dotdot', '../other/paper/main.tex'], ['dotdot inside', 'paper/../../other/paper/main.tex'], ['.git', '.git/config'],
        ['.git deeper', 'paper/.git/config'], ['backslash', 'paper\\main.tex'], ['empty', ''], ['nul', 'paper/a\0b'], ['dot part', 'paper/./main.tex'],
    ])('refuses %s', (_n, p) => {
        expect(failSync(() => pg.guard(cfg, demo(), p))).toBe('bad_path');
    });

    test('refuses a symlink on the way, for reads and writes', async () => {
        fs.symlinkSync('/etc', path.join(hub.repo, 'papers/demo/paper/link'));
        expect(failSync(() => pg.readFile(cfg, demo(), 'paper/link/passwd'))).toBe('bad_path');
        expect(await fail(pg.writeFile(cfg, demo(), 'paper/link/new.txt', { content: 'x', create: true }, 'a'))).toBe('bad_path');
        fs.symlinkSync(path.join(hub.repo, 'papers/other'), path.join(hub.repo, 'papers/demo/context/o'));
        expect(failSync(() => pg.readFile(cfg, demo(), 'context/o/paper/main.tex'))).toBe('bad_path');
    });
});

describe('writing: every change is one commit by the caller', () => {
    test('edit: author, hash, commit, new hash; the old hash is then refused', async () => {
        const r0 = pg.readFile(cfg, demo(), 'paper/main.tex');
        const e = await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: r0.sha256, replacements: [{ old: 'Hello world', new: 'Hi world' }], message: 'Tweak intro' }, 'Claude Code (key)');
        expect(e).toMatchObject({ status: 'edited', replacements: 1 });
        expect(e.sha256).toBe(pg.readFile(cfg, demo(), 'paper/main.tex').sha256);
        expect(hub.git('log', '-1', '--format=%an|%ae|%cn|%s')).toBe('Claude Code (key)|claude-code-key@papers.hub.invalid|Claude Code (key)|Tweak intro\n');
        expect(hub.git('status', '--porcelain')).toBe('');
        expect(await fail(pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: r0.sha256, replacements: [{ old: 'Hi', new: 'Yo' }] }, 'a'))).toBe('file_changed');
    });

    test('a stale index.lock (no git running, old file) is cleared and the edit goes through; a fresh lock is left alone', async () => {
        const lock = path.join(hub.repo, '.git', 'index.lock');
        const r0 = pg.readFile(cfg, demo(), 'paper/main.tex');
        fs.writeFileSync(lock, '');
        const old = new Date('1995-09-11T00:00:00Z');
        fs.utimesSync(lock, old, old);
        const e = await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: r0.sha256, replacements: [{ old: 'Hello world', new: 'Hi world' }] }, 'Claude Code (key)');
        expect(e).toMatchObject({ status: 'edited' });
        expect(fs.existsSync(lock)).toBe(false);
        expect(hub.git('status', '--porcelain')).toBe('');
        // A lock created a moment ago may belong to a live command elsewhere: it is not touched, and the error says why.
        fs.writeFileSync(lock, '');
        const r1 = pg.readFile(cfg, demo(), 'paper/main.tex');
        const err = await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: r1.sha256, replacements: [{ old: 'Hi world', new: 'Yo world' }] }, 'a').catch((x) => x);
        expect(err.code).toBe('git_failed');
        expect(err.message).toMatch(/index\.lock/);
        expect(fs.existsSync(lock)).toBe(true);
        fs.unlinkSync(lock);
    });

    test('edit: each replacement must match exactly once; nothing is written on a failure', async () => {
        const { sha256 } = pg.readFile(cfg, demo(), 'paper/main.tex');
        const before = fs.readFileSync(path.join(hub.repo, 'papers/demo/paper/main.tex'), 'utf8');
        try { await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: sha256, replacements: [{ old: 'Hello world', new: 'A' }, { old: 'nothing like this', new: 'B' }] }, 'a'); } catch (e) { expect(e.code).toBe('no_match'); }
        try { await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: sha256, replacements: [{ old: 'e', new: 'L' }] }, 'a'); } catch (e) { expect(e.code).toBe('ambiguous_match'); expect(e.extra.lines.length).toBeGreaterThan(1); }
        expect(fs.readFileSync(path.join(hub.repo, 'papers/demo/paper/main.tex'), 'utf8')).toBe(before);
        const err = await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: sha256, replacements: [{ old: 'Hello wurld, this', new: 'x' }] }, 'a').catch((e) => e);
        expect(err.code).toBe('no_match');
        expect(err.extra.candidates[0].line).toBe(3);
        expect(await fail(pg.editFile(cfg, demo(), 'paper/main.tex', { replacements: [{ old: 'a', new: 'b' }] }, 'a'))).toBe('hash_required');
    });

    test('write: create, replace with hash, refuse existing without hash, size cap, binary refused', async () => {
        const c = await pg.writeFile(cfg, demo(), 'context/docs/notes/n1.md', { content: 'note\n', create: true, message: 'Add note' }, 'agent-1');
        expect(c).toMatchObject({ status: 'created' });
        expect(await fail(pg.writeFile(cfg, demo(), 'context/docs/notes/n1.md', { content: 'again', create: true }, 'a'))).toBe('exists');
        expect(await fail(pg.writeFile(cfg, demo(), 'context/docs/notes/n1.md', { content: 'again' }, 'a'))).toBe('hash_required');
        expect(await fail(pg.writeFile(cfg, demo(), 'context/docs/notes/n1.md', { content: 'again', expected_sha256: 'a'.repeat(64) }, 'a'))).toBe('file_changed');
        const w = await pg.writeFile(cfg, demo(), 'context/docs/notes/n1.md', { content: 'replaced\n', expected_sha256: c.sha256 }, 'a');
        expect(w.status).toBe('written');
        expect(await fail(pg.writeFile(cfg, demo(), 'paper/new.tex', { content: 'x' }, 'a'))).toBe('not_found');
        expect(await fail(pg.writeFile(cfg, demo(), 'paper/huge.txt', { content: 'x'.repeat(pg.WRITE_MAX + 1), create: true }, 'a'))).toBe('too_large');
        expect(await fail(pg.writeFile(cfg, demo(), 'paper/x.png', { content: 'x', create: true }, 'a'))).toBe('binary_file');
        expect(hub.git('status', '--porcelain')).toBe('');
        expect(hub.git('rev-list', '--count', 'HEAD').trim()).toBe('3');
    });

    test('move, history, diff, delete (confirm) and restore', async () => {
        const first = hub.git('rev-parse', '--short=7', 'HEAD').trim();
        const { sha256 } = pg.readFile(cfg, demo(), 'context/outline.md');
        await pg.editFile(cfg, demo(), 'context/outline.md', { expected_sha256: sha256, replacements: [{ old: '1. Intro', new: '1. Introduction' }] }, 'a');
        const m = await pg.moveFile(cfg, demo(), 'context/outline.md', 'context/docs/outline-v2.md', null, 'a');
        expect(m.status).toBe('moved');
        expect(fs.existsSync(path.join(hub.repo, 'papers/demo/context/outline.md'))).toBe(false);
        const h = await pg.history(cfg, demo(), 'context/docs/outline-v2.md');
        expect(h.commits.length).toBeGreaterThanOrEqual(3);
        const d = await pg.diffFile(cfg, demo(), 'context/docs/outline-v2.md', { from: first });
        expect(d.diff).toMatch(/\+1\. Introduction/);
        expect(await fail(pg.deleteFile(cfg, demo(), 'context/docs/outline-v2.md', {}, 'a'))).toBe('confirm_required');
        const del = await pg.deleteFile(cfg, demo(), 'context/docs/outline-v2.md', { confirm: true }, 'a');
        expect(del.status).toBe('deleted');
        expect(fs.existsSync(path.join(hub.repo, 'papers/demo/context/docs/outline-v2.md'))).toBe(false);
        expect(await fail(pg.restoreFile(cfg, demo(), 'context/outline.md', { commit: 'zzzz' }, 'a'))).toBe('bad_commit');
        const r = await pg.restoreFile(cfg, demo(), 'context/outline.md', { commit: first }, 'a');
        expect(r.status).toBe('restored');
        expect(fs.readFileSync(path.join(hub.repo, 'papers/demo/context/outline.md'), 'utf8')).toMatch(/1\. Intro\n/);
        expect(hub.git('status', '--porcelain')).toBe('');
    });

    test('concurrent edits queue behind the mutex: the second sees the new hash and is refused', async () => {
        const { sha256 } = pg.readFile(cfg, demo(), 'paper/main.tex');
        const a = pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: sha256, replacements: [{ old: 'Hello world', new: 'A' }] }, 'a');
        const b = pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: sha256, replacements: [{ old: 'Hello world', new: 'B' }] }, 'b');
        const [ra, rb] = await Promise.allSettled([a, b]);
        expect(ra.status).toBe('fulfilled');
        expect(rb.status).toBe('rejected');
        expect(rb.reason.code).toBe('file_changed');
    });
});

describe('remote: fetch, push, diverged', () => {
    test('fetch picks up a commit made elsewhere (fast-forward)', async () => {
        hub.commit('papers/demo/context/docs/new.md', 'from vscode\n');
        const r = await pg.sync(cfg);
        expect(r.fetch).toMatchObject({ ok: true, updated: true });
        expect(pg.readFile(cfg, demo(), 'context/docs/new.md').content).toBe('from vscode\n');
        expect((await pg.status(cfg)).state).toBe('ok');
    });

    test('push is off by default and after a commit it is only a state; on, the commit reaches the remote', async () => {
        const { sha256 } = pg.readFile(cfg, demo(), 'paper/main.tex');
        await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: sha256, replacements: [{ old: 'Hello world', new: 'Hi' }] }, 'a');
        await pg.idle(cfg);
        expect(hub.remoteGit('rev-list', '--count', 'main').trim()).toBe('1');
        expect((await pg.status(cfg))).toMatchObject({ push: 'off', ahead: 1 });
        cfg = cfgFor({ push: true });
        const s = await pg.status(cfg);
        expect(s.push).toBe('pending');
        const r = await pg.sync(cfg);
        expect(r.push).toMatchObject({ pushed: true });
        expect(hub.remoteGit('rev-list', '--count', 'main').trim()).toBe('2');
        const sha2 = pg.readFile(cfg, demo(), 'paper/main.tex').sha256;
        await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: sha2, replacements: [{ old: 'Hi', new: 'Hey' }] }, 'a');
        await pg.idle(cfg);
        expect(hub.remoteGit('rev-list', '--count', 'main').trim()).toBe('3');
    });

    test('diverged remote: state needs_merge, nothing overwritten, edits still allowed in the clone, push held back', async () => {
        const { sha256 } = pg.readFile(cfg, demo(), 'paper/main.tex');
        await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: sha256, replacements: [{ old: 'Hello world', new: 'Local' }] }, 'a');
        hub.commit('papers/demo/context/docs/remote.md', 'remote\n');
        cfg = cfgFor({ push: true });
        const r = await pg.sync(cfg);
        expect(r.fetch).toMatchObject({ ok: true, needs_merge: true });
        expect(r.push).toBeNull();
        const s = await pg.status(cfg);
        expect(s).toMatchObject({ state: 'needs_merge', needs_merge: true, ahead: 1, behind: 1 });
        expect(pg.readFile(cfg, demo(), 'paper/main.tex').content).toMatch(/Local/);
        expect(fs.existsSync(path.join(hub.repo, 'papers/demo/context/docs/remote.md'))).toBe(false);
        const warnings = await pg.precheck(cfg);
        expect(warnings[0]).toMatch(/diverged/);
        expect(hub.remoteGit('rev-list', '--count', 'main').trim()).toBe('2'); // the remote was not touched
    });

    test('a push the remote rejects is reported as a state, not an error', async () => {
        cfg = cfgFor({ push: true });
        const { sha256 } = pg.readFile(cfg, demo(), 'paper/main.tex');
        await pg.editFile(cfg, demo(), 'paper/main.tex', { expected_sha256: sha256, replacements: [{ old: 'Hello world', new: 'Local' }] }, 'a');
        await pg.idle(cfg);
        hub.commit('papers/demo/context/docs/remote.md', 'remote\n');
        const p = await pg.pushNow(cfg);
        expect(p).toMatchObject({ pushed: false, state: 'needs_merge' });
        expect((await pg.status(cfg)).needs_merge).toBe(true);
    });
});

describe('silent idle', () => {
    test('no remote and no clone: state idle, sync does nothing, tools say no_repo; no throw', async () => {
        const empty = pg.config(null, { dir: path.join(hub.root, 'nothing'), remote: null, env: {} });
        expect(await pg.status(empty)).toMatchObject({ configured: false, repo_present: false, state: 'idle' });
        expect(await pg.sync(empty)).toMatchObject({ state: 'no_repo', idle: true });
        expect(await fail(pg.precheck(empty))).toBe('no_repo');
        expect(await pg.tick(null, { dir: path.join(hub.root, 'nothing'), remote: null, env: {}, fetchMinutes: 5 })).toMatchObject({ ran: false, skipped: 'not configured' });
    });

    test('fetch off (0) and an unreachable remote are quiet states', async () => {
        expect(await pg.tick(null, { dir: hub.dir, remote: hub.remote, env: {}, fetchMinutes: 0 })).toMatchObject({ ran: false, skipped: 'off' });
        const down = cfgFor({ remote: path.join(hub.root, 'gone.git') });
        const r = await pg.sync(down);
        expect(r.fetch).toMatchObject({ ok: false });
        expect((await pg.status(down)).last_error).toBeTruthy();
    });

    test('a first sync clones when there is no clone yet', async () => {
        fs.rmSync(hub.repo, { recursive: true });
        const r = await pg.sync(cfg);
        expect(r).toMatchObject({ state: 'ready', cloned: true });
        expect(pg.readFile(cfg, demo(), 'paper/main.tex').content).toMatch(/Hello/);
    });
});

describe('the token never leaks', () => {
    const TOKEN = 'tok_SECRET_0123456789abcdef';

    test('redact removes the token, header text and url credentials', () => {
        const c = { token: TOKEN };
        expect(pg.redact(`fatal: unable to access https://u:${TOKEN}@host/x with Authorization: token ${TOKEN}`, c)).not.toMatch(/SECRET/);
        expect(pg.redact('https://user:pass@host/x', {})).toBe('https://***@host/x');
    });

    test('over http the token goes in a header (env), not in argv, the remote url or the repo config; a 401 is a quiet state', async () => {
        let seen = null;
        const srv = http.createServer((req, res) => { seen = req.headers.authorization; res.statusCode = 401; res.setHeader('WWW-Authenticate', 'Basic'); res.end('no'); });
        await new Promise((r) => srv.listen(0, '127.0.0.1', r));
        try {
            const url = `http://127.0.0.1:${srv.address().port}/atitkh/Papers-Hub.git`;
            const c = pg.config(null, { dir: hub.dir, remote: url, env: { PAPERS_GIT_TOKEN: TOKEN }, push: true });
            expect(c.token).toBe(TOKEN);
            expect(c.remote).not.toMatch(/tok_/);
            const r = await pg.sync(c);
            expect(seen).toBe(`Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`);
            expect(JSON.stringify(r)).not.toMatch(/SECRET/);
            expect(fs.readFileSync(path.join(hub.repo, '.git', 'config'), 'utf8')).not.toMatch(/SECRET/);
            const s = await pg.status(c);
            expect(JSON.stringify(s)).not.toMatch(/SECRET/);
            expect(s.last_error).toBe('unauthorized');
        } finally { srv.close(); }
    });

    test('file remotes never get a token', () => {
        expect(pg.config(null, { dir: hub.dir, remote: hub.remote, env: { GITEA_ACCESS_TOKEN: TOKEN } }).token).toBeNull();
    });
});

describe('author', () => {
    test('name and email come from the caller, odd characters are cleaned', () => {
        expect(pg.authorEnv('oauth: Claude <x@y>\n')).toMatchObject({ GIT_AUTHOR_NAME: 'oauth: Claude x@y', GIT_AUTHOR_EMAIL: 'oauth-claude-x-y@papers.hub.invalid' });
        expect(pg.authorEnv('').GIT_AUTHOR_EMAIL).toBe('hub@papers.hub.invalid');
    });
});

describe('check (citations and references)', () => {
    const { check } = require('../services/papersCheck');
    test('missing, unused, placeholder, duplicate, undefined refs, comments ignored', () => {
        const r = check([
            { path: 'paper/main.tex', text: '\\cite{a,b} \\citep[p.~3]{c} \\cite{TODO} % \\cite{commented}\nSee \\ref{fig:x} and \\autoref{sec:y}. \\label{sec:y}\n\\label{fig:z} \\label{fig:z}\n' },
            { path: 'paper/r.bib', text: '@article{a, title={A}}\n@inproceedings{c,\n}\n@misc{d, x={1}}\n@article{a, title={dup}}\n@comment{zzz}\n' },
        ]);
        expect(r.ok).toBe(false);
        expect(r.missing_keys.map((m) => m.key)).toEqual(['b']);
        expect(r.placeholder_keys.map((m) => m.key)).toEqual(['TODO']);
        expect(r.unused_bib_entries.map((m) => m.key)).toEqual(['d']);
        expect(r.undefined_refs.map((m) => m.key)).toEqual(['fig:x']);
        expect(r.duplicate_bib_keys.map((m) => m.key)).toEqual(['a']);
        expect(r.duplicate_labels.map((m) => m.key)).toEqual(['fig:z']);
        expect(r.missing_keys[0]).toMatchObject({ path: 'paper/main.tex', line: 1 });
        expect(r.counts).toMatchObject({ tex_files: 1, bib_entries: 3 });
    });

    test('a clean paper is ok; nocite{*} hides unused', () => {
        const r = check([{ path: 'a.tex', text: '\\cite{k} \\nocite{*}\n\\label{l}\\ref{l}' }, { path: 'a.bib', text: '@book{k,\n}\n@book{z,\n}' }]);
        expect(r.ok).toBe(true);
        expect(r.unused_bib_entries).toEqual([]);
    });
});
