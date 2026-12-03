// Overleaf PULL only (stage 2a). Nothing here ever pushes to Overleaf or Gitea, and only the test project is enabled.
// The project of a paper comes from overleaf-projects.json at the root of the Papers-Hub clone (read only) and must equal the paper row's
// overleaf.project_id. A pull commits the project's files under papers/<slug>/paper on the branch overleaf-pull/<slug> (never main, and the
// working tree is not touched). CLAUDE.md files and everything outside paper/ are left alone.
// THE KEY (OVERLEAF_GIT_KEY) is read at call time and handed to git through the environment only: never in a URL, a config file, a log,
// an error or an answer. State is one hub_settings row per paper (papers.overleaf.<slug>).

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const pg = require('./papersGit');

const TEST_PROJECT_ID = '6b11e378e45b82f6876298a4';
const ENABLED = new Set([TEST_PROJECT_ID]);
const BASE_URL = 'https://git.overleaf.com/';
const MAP_FILE = 'overleaf-projects.json';
const AUTHOR_NAME = 'Overleaf';
const AUTHOR_EMAIL = `overleaf@${pg.EMAIL_DOMAIN}`;
const FILE_MAX = 64 * 1024 * 1024; // binary files; text files keep the hub's write limit
const FILES_MAX = 3000;
const CLONE_TIMEOUT_MS = 5 * 60 * 1000;

const branchName = (slug) => `overleaf-pull/${slug}`;
const basicOf = (key) => Buffer.from(`git:${key}`).toString('base64');

// Text with the key, its Basic form and any credential syntax removed.
function redact(text, key = process.env.OVERLEAF_GIT_KEY) {
    let t = String(text == null ? '' : text);
    const k = String(key || '').trim();
    if (k) for (const s of [basicOf(k), k]) t = t.split(s).join('***');
    return t.replace(/(https?:\/\/)[^\s/@]+@/g, '$1***@').replace(/(authorization:\s*)\S+(\s+\S+)?/gi, '$1***');
}

class PullError extends Error {
    constructor(code, message) { super(message); this.code = code; }
}

/* ---------- which paper may be pulled ---------- */

function rowProject(db, slug) {
    const row = db.prepare('SELECT overleaf FROM papers WHERE slug = ?').get(slug);
    if (!row) return { found: false, id: null };
    try { return { found: true, id: (JSON.parse(row.overleaf) || {}).project_id || null }; } catch (e) { return { found: true, id: null }; }
}

function mappedProject(cfg, slug) {
    const abs = path.join(cfg.repo, MAP_FILE);
    try {
        if (!fs.lstatSync(abs).isFile()) return null;
        const entry = JSON.parse(fs.readFileSync(abs, 'utf8')).projects.find((p) => p && p.path === `papers/${slug}/paper`);
        return entry ? String(entry.id) : null;
    } catch (e) { return null; }
}

// { id } when this paper may be pulled, else { skip: reason }.
function target(db, cfg, slug) {
    const row = rowProject(db, slug);
    if (!row.found) return { skip: 'no_paper' };
    if (!row.id) return { skip: 'no_overleaf_link' };
    const mapped = mappedProject(cfg, slug);
    if (!mapped) return { skip: 'not_mapped' };
    if (mapped !== row.id) return { skip: 'mapping_mismatch' };
    if (!ENABLED.has(mapped)) return { skip: 'not_enabled' };
    return { id: mapped };
}

/* ---------- state ---------- */

const stateKey = (slug) => `papers.overleaf.${slug}`;
const EMPTY = { last_pull_at: null, last_overleaf_commit: null, status: null, last_error: null };

function saved(db, slug) {
    const row = db.prepare('SELECT value FROM hub_settings WHERE key = ?').get(stateKey(slug));
    try { return { ...EMPTY, ...(row ? JSON.parse(row.value) : {}) }; } catch (e) { return { ...EMPTY }; }
}

function save(db, slug, patch) {
    const value = { ...saved(db, slug), ...patch };
    db.prepare('INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .run(stateKey(slug), JSON.stringify(value), new Date().toISOString());
}

/* ---------- git ---------- */

// Local git on the hub clone, without the Gitea token.
async function local(cfg, args, opts) {
    const r = await pg.git({ ...cfg, token: null }, args, opts);
    if (r.code !== 0) throw new PullError('git_failed', redact(`git ${args[0]} failed: ${r.stderr.slice(0, 200)}`));
    return r.stdout;
}

const revOf = async (cfg, ref) => { const r = await pg.git({ ...cfg, token: null }, ['rev-parse', '--verify', '--quiet', ref]); return r.code === 0 ? r.stdout.trim() : null; };

// The one network call. The header travels in the environment, so it is not in argv, the remote URL or the clone's config.
function clone(url, dest, key) {
    const entries = [['safe.directory', '*'], ['core.hooksPath', '/dev/null'], ['http.followRedirects', 'false'],
        ['http.extraheader', `Authorization: Basic ${basicOf(key)}`]];
    const env = { PATH: process.env.PATH, HOME: process.env.HOME || '/tmp', LANG: 'C', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: String(entries.length) };
    entries.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
    return new Promise((resolve, reject) => {
        let err = '';
        const child = spawn('git', ['clone', '--quiet', '--no-checkout', url, dest], { env, stdio: ['ignore', 'ignore', 'pipe'], timeout: CLONE_TIMEOUT_MS, killSignal: 'SIGKILL' });
        child.stderr.on('data', (d) => { if (err.length < 4000) err += d.toString('utf8'); });
        child.on('error', () => reject(new PullError('git_failed', 'git could not be started')));
        child.on('close', (code) => (code === 0 ? resolve() : reject(new PullError('clone_failed', redact(err.trim() || 'timeout', key).slice(0, 300)))));
    });
}

// ls-tree -r -z -l as [{ mode, type, sha, size, path }].
async function listTree(cfg, ref, sub) {
    const out = await local(cfg, ['ls-tree', '-r', '-z', '-l', '--full-tree', ref, ...(sub ? ['--', sub] : [])]);
    return out.split('\0').filter(Boolean).map((line) => {
        const tab = line.indexOf('\t');
        const [mode, type, sha, size] = line.slice(0, tab).split(/\s+/);
        return { mode, type, sha, size: Number(size) || 0, path: line.slice(tab + 1) };
    });
}

const isClaude = (p) => path.posix.basename(p).toLowerCase() === 'claude.md';

// Every incoming file checked with the hub's path guard and size limits; one bad entry refuses the whole pull.
function checkIncoming(cfg, base, files) {
    if (!files.length) throw new PullError('empty_project', 'The Overleaf project has no files; nothing was changed.');
    if (files.length > FILES_MAX) throw new PullError('too_large', `The project has more than ${FILES_MAX} files.`);
    return files.filter((f) => !isClaude(f.path)).map((f) => {
        if (f.type !== 'blob' || (f.mode !== '100644' && f.mode !== '100755')) throw new PullError('bad_path', 'The project holds a symbolic link or submodule.');
        let rel;
        try { rel = pg.guard(cfg, base, `paper/${f.path}`).rel; } catch (e) { throw new PullError('bad_path', 'The project holds a path that is not allowed.'); }
        if (f.size > (pg.isBinaryName(f.path) ? FILE_MAX : pg.WRITE_MAX)) throw new PullError('too_large', 'A file in the project is over the size limit.');
        return { ...f, rel };
    });
}

/* ---------- pull ---------- */

async function run(db, cfg, slug, id, key, url) {
    const base = pg.paperDir(cfg, slug);
    const tmpRoot = path.join(cfg.dir, 'overleaf-tmp');
    fs.mkdirSync(tmpRoot, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(tmpRoot, `${slug}-`));
    try {
        const src = path.join(tmp, 'clone');
        await clone(url || `${BASE_URL}${id}`, src, key);
        await local(cfg, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', src, 'HEAD']);
        const head = await pg.git({ ...cfg, token: null }, ['rev-parse', '--verify', 'HEAD'], { cwd: src });
        const commit = head.stdout.trim();
        if (head.code !== 0 || !commit) throw new PullError('empty_project', 'The Overleaf project has no commit.');
        const files = checkIncoming(cfg, base, await listTree(cfg, commit));

        const branch = `refs/heads/${branchName(slug)}`;
        const tip = await revOf(cfg, branch);
        const parent = tip || await revOf(cfg, 'refs/heads/main');
        if (!parent) throw new PullError('no_main', 'The hub clone has no main branch.');
        // A private index: the real index and the working tree are not touched.
        const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
        await local(cfg, ['read-tree', parent], { env });
        const old = (await listTree(cfg, parent, `${base.rel}/paper`)).filter((f) => !isClaude(f.path));
        const zero = '0'.repeat(commit.length);
        const lines = [...old.map((f) => `0 ${zero}\t${f.path}`), ...files.map((f) => `${f.mode} ${f.sha}\t${f.rel}`)];
        await local(cfg, ['update-index', '-z', '--index-info'], { env, input: lines.map((l) => `${l}\0`).join('') });
        const tree = (await local(cfg, ['write-tree'], { env })).trim();
        if (tree === (await revOf(cfg, `${parent}^{tree}`))) return { state: 'up to date', commit };

        const who = { GIT_AUTHOR_NAME: AUTHOR_NAME, GIT_AUTHOR_EMAIL: AUTHOR_EMAIL, GIT_COMMITTER_NAME: AUTHOR_NAME, GIT_COMMITTER_EMAIL: AUTHOR_EMAIL };
        const made = (await local(cfg, ['commit-tree', tree, '-p', parent, '-m', `Overleaf pull: ${slug} at ${commit}`], { env: who })).trim();
        // The old value makes this fail rather than overwrite a branch that moved meanwhile.
        await local(cfg, ['update-ref', branch, made, tip || zero]);
        return { state: 'pulled', commit };
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

// Never rejects: answers { state, ... }. `remoteUrl` is for tests only; callers in the app do not pass it.
function pull(cfg, slug, { db, remoteUrl } = {}) {
    return pg.locked(cfg, async () => {
        const t = target(db, cfg, slug);
        if (t.skip) return { state: 'skipped', reason: t.skip };
        const key = String(process.env.OVERLEAF_GIT_KEY || '').trim();
        try {
            if (!key) throw new PullError('no_key', 'OVERLEAF_GIT_KEY is not set.');
            if (!pg.hasRepo(cfg)) throw new PullError('no_repo', 'There is no Papers-Hub clone yet.');
            const r = await run(db, cfg, slug, t.id, key, remoteUrl);
            save(db, slug, { last_pull_at: new Date().toISOString(), last_overleaf_commit: r.commit, status: r.state, last_error: null });
            return { state: r.state, overleaf_commit: r.commit, branch: branchName(slug) };
        } catch (e) {
            const error = redact(`${e.code || 'error'}: ${e.message}`, key).slice(0, 300);
            save(db, slug, { status: 'error', last_error: error });
            return { state: 'error', error };
        }
    });
}

async function state(cfg, slug, { db } = {}) {
    const t = target(db, cfg, slug);
    const s = saved(db, slug);
    const out = { slug, enabled: !t.skip, reason: t.skip || null, status: s.status, last_pull_at: s.last_pull_at, last_overleaf_commit: s.last_overleaf_commit, branch: null, ahead: null, behind: null, last_error: s.last_error && redact(s.last_error) };
    // No git for a slug that is not a paper.
    if (t.skip === 'no_paper' || !pg.hasRepo(cfg) || !(await revOf(cfg, `refs/heads/${branchName(slug)}`))) return out;
    out.branch = branchName(slug);
    const r = await pg.git({ ...cfg, token: null }, ['rev-list', '--left-right', '--count', `refs/heads/main...refs/heads/${out.branch}`]);
    if (r.code === 0) [out.behind, out.ahead] = r.stdout.trim().split(/\s+/).map(Number);
    return out;
}

module.exports = { TEST_PROJECT_ID, pull, state, redact, branchName, rowProject };
