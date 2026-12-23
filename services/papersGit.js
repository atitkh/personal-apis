// The Papers-Hub working clone: the hub's copy of the repo (<PAPERS_DIR>/repo, PAPERS_DIR default /papers, a TrueNAS-backed volume) that
// agents read and edit through the MCP tool paper_files. Gitea is the remote and the backup, never a requirement: no token, no
// network or no clone yet = silent idle (a state, never a startup failure).
//
// LAYOUT: papers/<slug>/paper/ (the Overleaf-shaped files), papers/<slug>/context/ (INSTRUCTIONS.md, outline.md, claims.md, docs/),
// _shared/ (skills, phrase bank). A file is addressed by { paper: slug | '_shared', path: relative to that folder }.
//
// GIT: child_process git, one mutex per repo (every read and write of the clone queues behind it). Every edit is one commit authored by the
// caller (name = key name or OAuth client, email = <slug>@papers.hub.invalid). Fetch is fast-forward only: a diverged remote is the state
// `needs_merge`, never an automatic overwrite. Push (setting papers_push) after commits; a token that cannot push is the state
// `push_denied`, not an error.
//
// CREDENTIALS: the token (services/papersGitToken.js) is handed to git as an http.<origin>.extraheader through GIT_CONFIG_* environment variables built
// at call time. It is not in the remote URL, the repo config, an argument, the database, a log line or an API answer; every text that
// leaves this module passes redact().
//
// PATH GUARD: no empty path, no absolute path, no `..`, no `.git` part, no backslash or NUL, no symlink on the way (read or write).
// CAPS: read 200 KB by default (an explicit larger max_bytes up to 512 KB), write 2 MB, a binary file is listed with its size and hash
// but never returned as text. Writes refuse on a sha256 mismatch ("file changed, read again").
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { HubError } = require('./errors');
const settings = require('./settings');
const tokens = require('./papersGitToken');
const di = require('./papersDocsIndex');

const READ_DEFAULT = 200 * 1024;
const READ_MAX = 512 * 1024;
const WRITE_MAX = 2 * 1024 * 1024;
const HASH_MAX = 64 * 1024 * 1024;
const TREE_MAX = 3000;
const SEARCH_FILE_MAX = 1024 * 1024;
const GIT_TIMEOUT_MS = 60 * 1000;
const CLONE_TIMEOUT_MS = 10 * 60 * 1000;
const EMAIL_DOMAIN = 'papers.hub.invalid';
const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.pdf', '.eps', '.ps', '.zip', '.gz', '.tar', '.7z', '.ico', '.mp4', '.mov', '.mp3', '.wav', '.woff', '.woff2', '.ttf', '.otf', '.docx', '.pptx', '.xlsx', '.psd', '.ai', '.glb', '.fbx', '.bin']);

class PaperGitError extends HubError {
    constructor(status, code, message, extra) {
        super(status, code, message);
        if (extra) this.extra = extra;
    }
}
const bad = (code, message, status = 400, extra) => new PaperGitError(status, code, message, extra);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/* ---------- configuration ---------- */

// { dir, repo, remote (url or path, never with credentials, or null), token (or null), tokenSource, push, fetchMinutes, repoPath }
// The remote: the papers.remote_url setting, else env PAPERS_REMOTE, else gitea_base_url/papers_repo when there is a token for it.
function config(conn, opts = {}) {
    const env = opts.env || process.env;
    const dir = path.resolve(opts.dir || env.PAPERS_DIR || '/papers');
    const giteaBase = conn ? settings.get(conn, 'gitea_base_url') : null;
    const tokenFor = (remote) => tokens.resolve(conn, { env, remote, giteaBase });
    let remote = opts.remote !== undefined ? opts.remote : (conn && settings.get(conn, 'papers.remote_url')) || env.PAPERS_REMOTE || null;
    let repoPath = null;
    if (!remote && conn && opts.remote === undefined) {
        const path_ = settings.get(conn, 'papers_repo');
        const fallback = `${giteaBase}/${path_}.git`;
        if (tokenFor(fallback).token) { repoPath = path_; remote = fallback; }
    }
    const found = /^https?:\/\//i.test(remote || '') ? tokenFor(remote) : { token: '', source: 'none' };
    const only = (k, def) => (conn ? settings.get(conn, k) : def);
    return {
        dir, repo: (conn && !opts.dir && settings.get(conn, 'papers.dir')) || path.join(dir, 'repo'), remote, token: found.token || null,
        tokenSource: found.source,
        push: opts.push !== undefined ? !!opts.push : only('papers_push', false),
        fetchMinutes: opts.fetchMinutes !== undefined ? opts.fetchMinutes : only('papers_fetch_minutes', 5), repoPath,
    };
}

const basicOf = (token) => Buffer.from(`x-access-token:${token}`).toString('base64');

// Text that may carry the token (a git message, an error) with it removed, raw and as sent.
function redact(text, cfg) {
    let t = String(text == null ? '' : text);
    const secrets = [cfg && cfg.token, process.env.PAPERS_GIT_TOKEN, process.env.GITEA_ACCESS_TOKEN].map((s) => String(s || '').trim()).filter((s) => s.length >= 4);
    for (const s of secrets) t = t.split(basicOf(s)).join('***').split(s).join('***');
    return t.replace(/(https?:\/\/)[^\s/@]+@/g, '$1***@').replace(/(authorization:\s*)\S+(\s+\S+)?/gi, '$1***');
}

/* ---------- state and mutex ---------- */

const states = new Map(); // repo dir -> { lastFetchAt, lastFetchOk, lastError, push, needsMerge, ... }
const queues = new Map(); // repo dir -> promise tail
const state = (cfg) => { if (!states.has(cfg.repo)) states.set(cfg.repo, { lastFetchAt: null, lastSyncAt: null, lastError: null, push: null, needsMerge: false, pushPending: false }); return states.get(cfg.repo); };

// Runs fn after everything queued before it on this repo; a failure does not break the queue.
function locked(cfg, fn) {
    const tail = queues.get(cfg.repo) || Promise.resolve();
    const run = tail.then(fn, fn);
    queues.set(cfg.repo, run.catch(() => {}));
    return run;
}
const idle = (cfg) => queues.get(cfg.repo) || Promise.resolve();

/* ---------- git ---------- */

function gitEnv(cfg, extra = {}) {
    const entries = [['safe.directory', '*'], ['core.hooksPath', '/dev/null'], ['core.quotepath', 'false'], ['commit.gpgsign', 'false'], ['gc.auto', '0']];
    // Scoped to the remote's origin, and no redirects, so the header cannot reach another host.
    const origin = cfg.token && tokens.originOf(cfg.remote);
    if (origin) entries.push([`http.${origin}/.extraheader`, `Authorization: Basic ${basicOf(cfg.token)}`], ['http.followRedirects', 'false']);
    const env = {
        PATH: process.env.PATH, HOME: process.env.HOME || '/tmp', LANG: 'C', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_COUNT: String(entries.length), ...extra,
    };
    entries.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
    return env;
}

// Hub git commands running right now per repo, so a leftover lock can be told apart from one a live command holds.
const running = new Map();
const STALE_LOCK_MS = 30 * 1000;

// A git command killed half way (a container restart, a crash) leaves .git/index.lock behind, and every later write then fails.
// Removes it only when no git command of ours is running on this repo and the file is older than STALE_LOCK_MS. True when removed.
function clearStaleLock(cfg) {
    const lock = path.join(cfg.repo, '.git', 'index.lock');
    try {
        if ((running.get(cfg.repo) || 0) > 0) return false;
        const age = Date.now() - fs.statSync(lock).mtimeMs;
        if (age < STALE_LOCK_MS) return false;
        fs.unlinkSync(lock);
        console.warn('papers git: removed a stale index.lock');
        return true;
    } catch (e) { return false; }
}

// Runs git. Answers { code, stdout, stderr } (both redacted); never rejects for a non-zero exit.
// A write that fails on a stale index.lock clears it and runs once more.
async function git(cfg, args, opts) {
    const r = await gitOnce(cfg, args, opts);
    if (r.code !== 0 && /index\.lock/.test(r.stderr) && /exists/i.test(r.stderr) && clearStaleLock(cfg)) return gitOnce(cfg, args, opts);
    return r;
}

function gitOnce(cfg, args, { cwd, timeoutMs = GIT_TIMEOUT_MS, env, input, maxOut = 8 * 1024 * 1024 } = {}) {
    running.set(cfg.repo, (running.get(cfg.repo) || 0) + 1);
    return new Promise((resolve) => {
        let out = '';
        let err = '';
        let done = false;
        let child;
        const finish = (r) => { if (!done) { done = true; running.set(cfg.repo, Math.max(0, (running.get(cfg.repo) || 1) - 1)); clearTimeout(timer); resolve({ code: r.code, stdout: redact(out, cfg), stderr: redact(err, cfg) }); } };
        try {
            child = spawn('git', args, { cwd: cwd || cfg.repo, env: gitEnv(cfg, env), stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (e) { done = true; running.set(cfg.repo, Math.max(0, (running.get(cfg.repo) || 1) - 1)); resolve({ code: 127, stdout: '', stderr: 'git could not be started' }); return; }
        const timer = setTimeout(() => { err += '\ntimeout'; try { child.kill('SIGKILL'); } catch (e) { /* gone */ } finish({ code: 124 }); }, timeoutMs);
        child.stdout.on('data', (d) => { if (out.length < maxOut) out += d.toString('utf8'); });
        child.stderr.on('data', (d) => { if (err.length < 100000) err += d.toString('utf8'); });
        child.on('error', (e) => { err += e.code === 'ENOENT' ? 'git is not installed' : 'git failed to start'; finish({ code: 127 }); });
        child.on('close', (code) => finish({ code: code == null ? 1 : code }));
        if (input != null) child.stdin.end(input); else child.stdin.end();
    });
}

// What a failed network git said, as a short code (never the raw text).
function netError(r) {
    const t = `${r.stderr}`.toLowerCase();
    if (r.code === 124) return 'timeout';
    if (/401|403|authentication|denied|forbidden|could not read username|invalid credentials/.test(t)) return 'unauthorized';
    if (/non-fast-forward|rejected|fetch first|stale info/.test(t)) return 'rejected';
    if (/could not resolve|connection refused|failed to connect|unable to access|network is unreachable|timed out|no route/.test(t)) return 'unreachable';
    if (/not found|does not exist|repository .* not/.test(t)) return 'not_found';
    return 'error';
}

const hasRepo = (cfg) => fs.existsSync(path.join(cfg.repo, '.git'));

/* ---------- repo lifecycle ---------- */

// The clone's origin follows the configured remote (a plain url: the token is never written to the repo config).
async function useRemote(cfg) {
    if (!hasRepo(cfg) || !cfg.remote || /\/\/[^/]*@/.test(cfg.remote)) return;
    const now = await git(cfg, ['config', '--get', 'remote.origin.url']);
    if (now.stdout.trim() === cfg.remote) return;
    await git(cfg, ['remote', now.code === 0 ? 'set-url' : 'add', 'origin', cfg.remote]);
}

// Called after the remote or token was changed: what was known about the old one is dropped and the next tick is due at once.
function remoteChanged(cfg) {
    states.delete(cfg.repo);
    lastRun.delete(cfg.repo);
    return locked(cfg, () => useRemote(cfg));
}

// Can the remote be read and written? The push is a dry run: nothing changes on the remote.
function testRemote(cfg) {
    return locked(cfg, async () => {
        if (!cfg.remote) return { read: 'not_configured', write: 'not_configured' };
        const at = { cwd: hasRepo(cfg) ? cfg.repo : require('os').tmpdir(), timeoutMs: 30000 };
        const r = await git(cfg, ['ls-remote', '--heads', cfg.remote], at);
        const read = r.code === 0 ? 'ok' : netError(r);
        const branch = hasRepo(cfg) ? await branchOf(cfg) : null;
        if (!branch) return { read, write: hasRepo(cfg) ? 'detached' : 'no_clone' };
        const w = await git(cfg, ['push', '--dry-run', '--quiet', cfg.remote, `HEAD:refs/heads/${branch}`], at);
        const code = w.code === 0 ? 'ok' : netError(w);
        return { read, write: code === 'unauthorized' ? 'push_denied' : code };
    });
}

// Clones the repo when there is none and a remote is known. Idle (never an error) without a remote.
async function ensureRepo(cfg) {
    if (hasRepo(cfg)) { await useRemote(cfg); return { state: 'ready' }; }
    if (!cfg.remote) return { state: 'no_repo', idle: true };
    fs.mkdirSync(path.dirname(cfg.repo), { recursive: true });
    if (fs.existsSync(cfg.repo) && fs.readdirSync(cfg.repo).length) return { state: 'not_a_repo', idle: false };
    const r = await git(cfg, ['clone', '--quiet', cfg.remote, cfg.repo], { cwd: path.dirname(cfg.repo), timeoutMs: CLONE_TIMEOUT_MS });
    if (r.code !== 0) { state(cfg).lastError = netError(r); return { state: 'clone_failed', error: netError(r) }; }
    return { state: 'ready', cloned: true };
}

const rev = async (cfg, ref) => { const r = await git(cfg, ['rev-parse', '--verify', '--quiet', ref]); return r.code === 0 ? r.stdout.trim() : null; };
const branchOf = async (cfg) => { const r = await git(cfg, ['symbolic-ref', '--short', '-q', 'HEAD']); return r.code === 0 ? r.stdout.trim() : null; };

// Fast-forward fetch. Returns { ok, error?, updated, needs_merge }.
async function fetchNow(cfg) {
    const st = state(cfg);
    if (!hasRepo(cfg) || !cfg.remote) return { ok: false, idle: true };
    const r = await git(cfg, ['fetch', '--quiet', '--prune', cfg.remote, '+refs/heads/*:refs/remotes/origin/*'], { timeoutMs: 120000 });
    st.lastFetchAt = new Date().toISOString();
    if (r.code !== 0) { st.lastError = netError(r); return { ok: false, error: st.lastError }; }
    st.lastError = null;
    const branch = await branchOf(cfg);
    if (!branch) return { ok: true, updated: false };
    const remoteSha = await rev(cfg, `refs/remotes/origin/${branch}`);
    const local = await rev(cfg, 'HEAD');
    if (!remoteSha || remoteSha === local) { st.needsMerge = false; return { ok: true, updated: false }; }
    const base = (await git(cfg, ['merge-base', 'HEAD', remoteSha])).stdout.trim();
    if (base === remoteSha) { st.needsMerge = false; return { ok: true, updated: false, ahead: true }; }
    if (base === local) {
        const m = await git(cfg, ['merge', '--ff-only', '--quiet', remoteSha]);
        if (m.code !== 0) { st.lastError = 'ff_failed'; return { ok: false, error: 'ff_failed' }; }
        st.needsMerge = false;
        return { ok: true, updated: true };
    }
    st.needsMerge = true;
    return { ok: true, updated: false, needs_merge: true };
}

// Pushes HEAD when the setting is on. A refusal is a state.
async function pushNow(cfg) {
    const st = state(cfg);
    if (!cfg.push) { st.push = 'off'; return { pushed: false, state: 'off' }; }
    if (!hasRepo(cfg) || !cfg.remote) return { pushed: false, state: 'idle' };
    const branch = await branchOf(cfg);
    if (!branch) return { pushed: false, state: 'detached' };
    const r = await git(cfg, ['push', '--quiet', cfg.remote, `HEAD:refs/heads/${branch}`], { timeoutMs: 120000 });
    if (r.code === 0) { st.push = 'ok'; st.pushPending = false; return { pushed: true, state: 'ok' }; }
    const code = netError(r);
    st.push = code === 'unauthorized' ? 'push_denied' : code === 'rejected' ? 'needs_merge' : code;
    if (code === 'rejected') st.needsMerge = true;
    return { pushed: false, state: st.push };
}

// ensure + fetch + push, one queued unit; used by the scheduler and the sync buttons. Never throws.
function sync(cfg) {
    return locked(cfg, async () => {
        try {
            const e = await ensureRepo(cfg);
            if (e.state !== 'ready') return { ...e };
            const f = await fetchNow(cfg);
            const p = cfg.push && !(f && f.needs_merge) ? await pushNow(cfg) : null;
            state(cfg).lastSyncAt = new Date().toISOString();
            return { state: 'ready', fetch: f, push: p, cloned: !!e.cloned };
        } catch (err) {
            state(cfg).lastError = 'error';
            return { state: 'error' };
        }
    });
}

function afterCommit(cfg) {
    if (!cfg.push) return;
    state(cfg).pushPending = true;
    locked(cfg, () => pushNow(cfg)).catch(() => {});
}

// What an agent or the dashboard may know about the clone. Cheap (local git only).
async function status(cfg) {
    const st = state(cfg);
    const out = {
        configured: !!cfg.remote, repo_present: hasRepo(cfg), branch: null, head: null, head_subject: null, head_at: null, dirty: false, ahead: 0, behind: 0,
        needs_merge: st.needsMerge, push: cfg.push ? (st.push || 'pending') : 'off', fetch_minutes: cfg.fetchMinutes,
        last_fetch_at: st.lastFetchAt, last_error: st.lastError, state: 'idle',
    };
    if (!out.repo_present) { out.state = cfg.remote ? 'not_cloned' : 'idle'; return out; }
    return locked(cfg, async () => {
        out.branch = await branchOf(cfg);
        const head = await git(cfg, ['log', '-1', '--format=%H%x1f%s%x1f%cI']);
        if (head.code === 0 && head.stdout.trim()) { const [h, s, at] = head.stdout.trim().split('\x1f'); out.head = h.slice(0, 12); out.head_subject = s.slice(0, 200); out.head_at = at; }
        out.dirty = (await git(cfg, ['status', '--porcelain'])).stdout.trim().length > 0;
        if (out.branch) {
            const rs = await rev(cfg, `refs/remotes/origin/${out.branch}`);
            if (rs) {
                const c = await git(cfg, ['rev-list', '--left-right', '--count', `HEAD...${rs}`]);
                const [a, b] = c.stdout.trim().split(/\s+/).map(Number);
                out.ahead = a || 0; out.behind = b || 0;
                if (out.ahead && out.behind) out.needs_merge = true;
            }
        }
        out.state = out.needs_merge ? 'needs_merge' : out.dirty ? 'dirty' : 'ok';
        return out;
    });
}

// Light check before a tool call: a repo that is missing says so; a diverged remote is a warning the answer carries.
async function precheck(cfg) {
    if (!hasRepo(cfg)) {
        throw bad('no_repo', cfg.remote ? 'The Papers-Hub clone is not on the volume yet (it is cloned at the next sync).' : 'Papers files are not set up on this hub (no Papers-Hub clone and no Gitea token).', 503);
    }
    const st = state(cfg);
    const warnings = [];
    if (st.needsMerge) warnings.push('The remote (Gitea) has diverged from the hub clone: needs a merge by a person. Edits stay in the hub clone.');
    if (st.lastError && cfg.remote) warnings.push(`The last fetch from Gitea failed (${st.lastError}); the files may be behind.`);
    return warnings;
}

/* ---------- paths ---------- */

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// Folder of a paper (or _shared) inside the repo; the paper's folder must exist.
function paperDir(cfg, paper) {
    const p = String(paper == null ? '' : paper).trim().toLowerCase();
    if (p !== '_shared' && !(SLUG_RE.test(p) && p.length <= 40)) throw bad('bad_paper', 'paper is the paper slug (or _shared).');
    const rel = p === '_shared' ? '_shared' : path.posix.join('papers', p);
    const abs = path.join(cfg.repo, rel);
    let st;
    try { st = fs.lstatSync(abs); } catch (e) { st = null; }
    if (!st || !st.isDirectory() || st.isSymbolicLink()) throw bad('no_paper_folder', `There is no folder ${rel} in the Papers-Hub clone (has the repo been restructured to the papers/<slug>/ layout?).`, 404);
    return { rel, abs };
}

// A relative path inside `base` ({ rel, abs }), checked. Returns { rel (repo relative), abs, sub }. `mustExist`: lstat it, no symlinks.
function guard(cfg, base, sub, { mustExist = false } = {}) {
    if (typeof sub !== 'string' || !sub.trim()) throw bad('bad_path', 'path is required (relative to the paper folder, like paper/main.tex).');
    const s = sub.trim().replace(/\/+$/, '');
    if (s.length > 400 || s.includes('\0') || s.includes('\\') || s.startsWith('/') || /^[a-zA-Z]:/.test(s)) throw bad('bad_path', 'path must be relative, without backslashes.');
    const parts = s.split('/');
    if (parts.some((x) => x === '' || x === '.' || x === '..' || x.toLowerCase() === '.git' || x.toLowerCase() === '.gitmodules')) throw bad('bad_path', 'path may not contain "..", ".git" or empty parts.');
    const abs = path.join(base.abs, ...parts);
    if (!abs.startsWith(base.abs + path.sep)) throw bad('bad_path', 'path leaves the paper folder.');
    // no symlink anywhere on the way (the deepest existing part is checked)
    let cur = base.abs;
    for (const part of parts) {
        cur = path.join(cur, part);
        let st = null;
        try { st = fs.lstatSync(cur); } catch (e) { break; }
        if (st.isSymbolicLink()) throw bad('bad_path', 'symbolic links are not followed.');
    }
    if (mustExist && !fs.existsSync(abs)) throw bad('not_found', `There is no file ${path.posix.join(base.rel, s)}.`, 404);
    return { rel: path.posix.join(base.rel, s), abs, sub: s };
}

const isBinaryName = (p) => BINARY_EXT.has(path.extname(p).toLowerCase());
function looksBinary(buf) {
    const n = Math.min(buf.length, 8000);
    for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
    return false;
}
const lineCount = (t) => (t === '' ? 0 : t.split('\n').length - (t.endsWith('\n') ? 1 : 0));

function authorEnv(name) {
    const clean = String(name || 'hub').replace(/[<>\r\n\0]/g, '').trim().slice(0, 80) || 'hub';
    const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'hub';
    return { GIT_AUTHOR_NAME: clean, GIT_AUTHOR_EMAIL: `${slug}@${EMAIL_DOMAIN}`, GIT_COMMITTER_NAME: clean, GIT_COMMITTER_EMAIL: `${slug}@${EMAIL_DOMAIN}` };
}

const cleanMessage = (m, fallback) => {
    const t = typeof m === 'string' ? m.replace(/\0/g, '').trim() : '';
    return (t || fallback).slice(0, 500);
};

/* ---------- reading ---------- */

// Files of a paper (or _shared): [{ path (relative to the folder), size, kind: text|binary }], depth limited, sorted. Skips .git.
function listFiles(cfg, base, { depth = 0, sub } = {}) {
    const start = sub ? guard(cfg, base, sub, { mustExist: true }) : { abs: base.abs, sub: '' };
    const out = [];
    let truncated = false;
    const walk = (abs, rel, d) => {
        let names;
        try { names = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { return; }
        names.sort((a, b) => a.name.localeCompare(b.name));
        for (const e of names) {
            if (e.name === '.git' || e.isSymbolicLink()) continue;
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (out.length >= TREE_MAX) { truncated = true; return; }
            if (e.isDirectory()) {
                if (!depth || d < depth) { out.push({ path: `${r}/`, size: null, kind: 'dir' }); walk(path.join(abs, e.name), r, d + 1); } else out.push({ path: `${r}/`, size: null, kind: 'dir', collapsed: true });
            } else if (e.isFile()) {
                let size = 0;
                try { size = fs.statSync(path.join(abs, e.name)).size; } catch (er) { /* gone */ }
                out.push({ path: r, size, kind: isBinaryName(e.name) ? 'binary' : 'text' });
            }
        }
    };
    walk(start.abs, start.sub, 1);
    return { files: out, truncated };
}

// An image of the paper (png, jpg, gif, webp) for an agent to look at: base64 and mime type, checked against its first bytes.
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const IMAGE_MAX = 4 * 1024 * 1024;
const imageMagic = (b) => (b.length > 12 && ((b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) ? 'image/png'
    : (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ? 'image/jpeg'
        : b.toString('latin1', 0, 4) === 'GIF8' ? 'image/gif'
            : (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') ? 'image/webp' : null)) || null;
function viewImage(cfg, base, sub) {
    const g = guard(cfg, base, sub, { mustExist: true });
    const st = fs.lstatSync(g.abs);
    if (!st.isFile()) throw bad('not_a_file', `${g.rel} is a folder: use tree.`);
    const mime = IMAGE_MIME[path.extname(g.abs).toLowerCase()];
    if (!mime) throw bad('not_an_image', `${g.sub} is not a png, jpg, gif or webp image. Text files go through read; a PDF has a .txt copy next to it.`);
    if (st.size > IMAGE_MAX) throw bad('too_large', `${g.sub} is ${(st.size / 1024 / 1024).toFixed(1)} MB; images above ${IMAGE_MAX / 1024 / 1024} MB are not sent. Ask Atit for a smaller copy.`, 413);
    const buf = fs.readFileSync(g.abs);
    if (imageMagic(buf) !== mime) throw bad('not_an_image', `${g.sub} does not look like a real ${mime} file.`);
    return { path: g.sub, size: st.size, sha256: sha256(buf), mime, data: buf.toString('base64') };
}

// One file: text (windowed by from_line and lines, or cut at max_bytes) with the sha256 of the WHOLE file.
function readFile(cfg, base, sub, { from_line, lines, max_bytes } = {}) {
    const g = guard(cfg, base, sub, { mustExist: true });
    const st = fs.lstatSync(g.abs);
    if (!st.isFile()) throw bad('not_a_file', `${g.rel} is a folder: use tree.`);
    if (st.size > HASH_MAX) throw bad('too_large', `${g.rel} is larger than ${HASH_MAX / 1024 / 1024} MB: it is not read here.`, 413);
    const buf = fs.readFileSync(g.abs);
    const hash = sha256(buf);
    if (isBinaryName(g.abs) || looksBinary(buf)) return { path: g.sub, kind: 'binary', size: st.size, sha256: hash, content: null, note: `Binary file: listed with its size and hash, never returned as text.${/\.(png|jpe?g|gif|webp)$/i.test(g.abs) ? ' It is an image: use the view action to look at it.' : ''}` };
    const cap = Math.min(Math.max(parseInt(max_bytes, 10) || READ_DEFAULT, 1024), READ_MAX);
    let text = buf.toString('utf8');
    const total = lineCount(text);
    const out = { path: g.sub, kind: 'text', size: st.size, sha256: hash, total_lines: total };
    if (from_line != null || lines != null) {
        const from = Math.max(parseInt(from_line, 10) || 1, 1);
        const n = Math.max(parseInt(lines, 10) || 200, 1);
        const all = text.split('\n');
        let slice = all.slice(from - 1, from - 1 + n).join('\n');
        out.from_line = from;
        out.to_line = Math.min(from - 1 + n, total);
        if (Buffer.byteLength(slice) > cap) { slice = Buffer.from(slice).subarray(0, cap).toString('utf8'); out.truncated = true; }
        out.content = slice;
        out.partial = true;
        out.note = 'A window of the file; the sha256 is of the whole file. Edit with expected_sha256 = this value.';
        return out;
    }
    if (buf.length > cap) {
        text = buf.subarray(0, cap).toString('utf8');
        out.truncated = true;
        out.content = text;
        out.note = `Cut at ${cap} bytes of ${st.size}: read the rest with from_line and lines. The sha256 is of the whole file.`;
        return out;
    }
    out.content = text;
    return out;
}

// Search one folder or every paper folder: literal or regex, context lines, a cap on results. Text files only.
function searchFiles(cfg, bases, { query, regex = false, context = 0, max_results = 50, ignore_case = true, sub } = {}) {
    if (typeof query !== 'string' || !query) throw bad('bad_request', 'query is required.');
    if (query.length > 300) throw bad('bad_request', 'query is longer than 300 characters.');
    let re;
    try { re = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), ignore_case ? 'i' : ''); } catch (e) { throw bad('bad_regex', 'query is not a valid regular expression.'); }
    const ctxN = Math.min(Math.max(parseInt(context, 10) || 0, 0), 5);
    const cap = Math.min(Math.max(parseInt(max_results, 10) || 50, 1), 200);
    const results = [];
    let files = 0;
    let more = false;
    outer:
    for (const base of bases) {
        const start = sub ? guard(cfg, base, sub, { mustExist: true }) : { abs: base.abs, sub: '' };
        const { files: list } = listFiles(cfg, base, { depth: 0, sub: sub || undefined });
        const targets = fs.lstatSync(start.abs).isFile() ? [{ path: start.sub }] : list.filter((f) => f.kind === 'text').map((f) => ({ path: start.sub ? `${start.sub}/${f.path}` : f.path }));
        for (const f of targets) {
            const abs = path.join(base.abs, f.path);
            let st;
            try { st = fs.statSync(abs); } catch (e) { continue; }
            if (!st.isFile() || st.size > SEARCH_FILE_MAX) continue;
            const buf = fs.readFileSync(abs);
            if (looksBinary(buf)) continue;
            files += 1;
            const ls = buf.toString('utf8').split('\n');
            for (let i = 0; i < ls.length; i++) {
                if (!re.test(ls[i])) continue;
                if (results.length >= cap) { more = true; break outer; }
                results.push({
                    paper: base.rel === '_shared' ? '_shared' : base.rel.split('/')[1], path: f.path, line: i + 1, text: ls[i].slice(0, 300),
                    ...(ctxN ? { before: ls.slice(Math.max(0, i - ctxN), i).map((x) => x.slice(0, 300)), after: ls.slice(i + 1, i + 1 + ctxN).map((x) => x.slice(0, 300)) } : {}),
                });
            }
        }
    }
    return { query, regex: !!regex, files_searched: files, count: results.length, more, results };
}

/* ---------- writing: every change is one commit ---------- */

async function commitPaths(cfg, paths, message, author) {
    const add = await git(cfg, ['add', '-A', '--', ...paths]);
    if (add.code !== 0) throw bad('git_failed', `git add failed: ${add.stderr.trim().split('\n')[0].slice(0, 200)}`, 500);
    const c = await git(cfg, ['commit', '--quiet', '--no-verify', '-m', message, '--', ...paths], { env: authorEnv(author) });
    if (c.code !== 0) {
        if (/nothing to commit|no changes/i.test(c.stdout + c.stderr)) return null;
        throw bad('git_failed', `git commit failed: ${c.stderr.trim().split('\n')[0].slice(0, 200)}`, 500);
    }
    const h = await git(cfg, ['rev-parse', '--short=12', 'HEAD']);
    afterCommit(cfg);
    return h.stdout.trim();
}

// Puts the working file back to its committed state after a failed commit.
async function revertPaths(cfg, paths) {
    await git(cfg, ['reset', '--quiet', 'HEAD', '--', ...paths]);
    await git(cfg, ['checkout', '--quiet', '--', ...paths]);
    await git(cfg, ['clean', '-fdq', '--', ...paths]);
}

function writeAtomic(abs, content) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.hubtmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, abs);
}

function currentHash(g) {
    if (!fs.existsSync(g.abs)) return null;
    const st = fs.statSync(g.abs);
    if (!st.isFile()) throw bad('not_a_file', `${g.rel} is a folder.`);
    return sha256(fs.readFileSync(g.abs));
}

/* ---------- context/docs: INDEX.md lines and PDF text copies follow the file (see papersDocsIndex) ---------- */

const tracked = async (cfg, rel) => (await git(cfg, ['ls-files', '--error-unmatch', '--', rel])).code === 0;

// A PDF's text copy that is committed and not already part of the change.
const copyOf = async (cfg, rel, files) => {
    const copy = `${rel}.txt`;
    return di.isPdf(rel) && !files.includes(copy) && await tracked(cfg, copy) ? copy : null;
};

// Stages what the removal of docs `files` implies: their lines, and the text copies of the PDFs.
async function docsRemoved(cfg, files, copies) {
    const index = di.editor(cfg);
    for (const rel of [...files, ...copies]) {
        const d = di.docOf(rel);
        // a text copy going away by itself leaves its line alone
        if (!d || (di.isCopy(rel) && !copies.includes(rel) && !files.includes(rel.slice(0, -4)))) continue;
        index.change(d.dir, (t) => di.without(t, d.name));
    }
    for (const copy of copies) if ((await git(cfg, ['rm', '--quiet', '--', copy])).code !== 0) throw bad('git_failed', 'git rm failed.', 500);
    return index.save(writeAtomic);
}

// The same for moves: `pairs` are [from, to] of the files already moved.
async function docsMoved(cfg, pairs) {
    const index = di.editor(cfg);
    const froms = pairs.map(([x]) => x);
    for (const [x, y] of pairs) {
        const a = di.docOf(x);
        const b = di.docOf(y);
        // a text copy moved by itself changes nothing
        if (di.isCopy(x) && !froms.includes(x.slice(0, -4)) && a) continue;
        if (a && b && a.dir === b.dir) index.change(a.dir, (t) => (di.has(t, a.name) ? di.renamed(t, a.name, b.name) : di.withLine(t, b.name)));
        else {
            if (a) index.change(a.dir, (t) => di.without(t, a.name));
            if (b) index.change(b.dir, (t) => di.withLine(t, b.name));
        }
        const copy = a && await copyOf(cfg, x, froms);
        if (!copy) continue;
        const c = di.docOf(copy);
        if (b && di.isPdf(y)) {
            if (fs.existsSync(path.join(cfg.repo, `${y}.txt`))) continue; // never overwrite
            if ((await git(cfg, ['mv', '--', copy, `${y}.txt`])).code !== 0) throw bad('git_failed', 'git mv failed.', 500);
            index.change(a.dir, (t) => di.renamed(t, c.name, `${b.name}.txt`));
        } else {
            if ((await git(cfg, ['rm', '--quiet', '--', copy])).code !== 0) throw bad('git_failed', 'git rm failed.', 500);
            index.change(a.dir, (t) => di.without(t, c.name));
        }
    }
    return index.save(writeAtomic);
}

// Restored (previously missing) docs get their line back, described as in `commit`, and PDFs their text copy.
// Returns the other paths it changed.
async function docsRestored(cfg, files, commit) {
    const index = di.editor(cfg);
    const extra = [];
    const old = new Map();
    const oldIndex = async (dir) => {
        if (!old.has(dir)) { const r = await git(cfg, ['show', `${commit}:${dir}/INDEX.md`]); old.set(dir, r.code === 0 ? r.stdout : ''); }
        return old.get(dir);
    };
    for (const rel of files) {
        const d = di.docOf(rel);
        if (!d) continue;
        const desc = di.descriptionIn(await oldIndex(d.dir), d.name);
        index.change(d.dir, (t) => di.withLine(t, d.name, desc));
        const copy = `${rel}.txt`;
        if (!di.isPdf(rel) || files.includes(copy) || fs.existsSync(path.join(cfg.repo, copy))) continue;
        if ((await git(cfg, ['checkout', commit, '--', copy])).code !== 0) continue; // there was none
        extra.push(copy);
        const had = di.descriptionIn(await oldIndex(d.dir), `${d.name}.txt`);
        if (had !== undefined) index.change(d.dir, (t) => di.withLine(t, `${d.name}.txt`, had));
    }
    return [...extra, ...index.save(writeAtomic)];
}

// Stages rewritten INDEX.md files for a commit of everything staged; on failure the tree goes back to HEAD.
async function stageDocs(cfg, fn) {
    try {
        const paths = await fn();
        if (paths.length && (await git(cfg, ['add', '--', ...paths])).code !== 0) throw bad('git_failed', 'git add failed.', 500);
    } catch (err) { await git(cfg, ['reset', '--quiet', '--hard', 'HEAD']); throw err; }
}

const CHANGED = 'file changed since you read it: read it again, then redo the change on the new content.';

// The lines that look most like `old`, for a failed match: up to 3 candidates (line number + text).
function candidates(text, old) {
    const first = old.split('\n').find((l) => l.trim()) || old;
    const words = first.toLowerCase().split(/\W+/).filter((w) => w.length > 2).slice(0, 8);
    if (!words.length) return [];
    const scored = [];
    text.split('\n').forEach((l, i) => {
        const low = l.toLowerCase();
        const hit = words.filter((w) => low.includes(w)).length;
        if (hit >= Math.max(1, Math.ceil(words.length / 2))) scored.push({ line: i + 1, text: l.slice(0, 200), hit });
    });
    return scored.sort((a, b) => b.hit - a.hit || a.line - b.line).slice(0, 3).map(({ line, text }) => ({ line, text }));
}

function occurrences(text, needle) {
    const at = [];
    let i = text.indexOf(needle);
    while (i !== -1 && at.length < 50) { at.push(i); i = text.indexOf(needle, i + needle.length); }
    return at;
}

// edit: each replacement's `old` must match exactly once in the file as it is at that point; on a mismatch nothing is written.
function editFile(cfg, base, sub, { expected_sha256, replacements, message }, author) {
    return locked(cfg, async () => {
        await precheck(cfg);
        const g = guard(cfg, base, sub, { mustExist: true });
        if (!Array.isArray(replacements) || !replacements.length || replacements.length > 50) throw bad('bad_request', 'replacements is a list of 1 to 50 {old, new} pairs.');
        if (typeof expected_sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(expected_sha256)) throw bad('hash_required', 'expected_sha256 is required: the sha256 returned by read.');
        const buf = fs.readFileSync(g.abs);
        if (isBinaryName(g.abs) || looksBinary(buf)) throw bad('binary_file', 'Binary files are not edited here.');
        const have = sha256(buf);
        if (have !== expected_sha256.toLowerCase()) throw bad('file_changed', CHANGED, 409, { sha256: have });
        let text = buf.toString('utf8');
        replacements.forEach((r, i) => {
            if (!r || typeof r.old !== 'string' || typeof r.new !== 'string' || !r.old) throw bad('bad_request', `replacement ${i + 1} needs old (non-empty text) and new (text).`);
            const at = occurrences(text, r.old);
            if (at.length === 0) throw bad('no_match', `replacement ${i + 1}: old text was not found. Nothing was changed.`, 409, { replacement: i + 1, candidates: candidates(text, r.old) });
            if (at.length > 1) throw bad('ambiguous_match', `replacement ${i + 1}: old text matches ${at.length} places; add more surrounding text so it matches once. Nothing was changed.`, 409, { replacement: i + 1, lines: at.slice(0, 10).map((o) => text.slice(0, o).split('\n').length) });
            text = text.slice(0, at[0]) + r.new + text.slice(at[0] + r.old.length);
        });
        if (Buffer.byteLength(text) > WRITE_MAX) throw bad('too_large', `The file would be larger than ${WRITE_MAX / 1024 / 1024} MB.`, 413);
        if (text === buf.toString('utf8')) return { status: 'unchanged', path: g.sub, sha256: have };
        writeAtomic(g.abs, text);
        try {
            const commit = await commitPaths(cfg, [g.rel], cleanMessage(message, `Edit ${g.rel}`), author);
            return { status: commit ? 'edited' : 'unchanged', path: g.sub, sha256: sha256(Buffer.from(text)), commit, replacements: replacements.length };
        } catch (err) { await revertPaths(cfg, [g.rel]); throw err; }
    });
}

// write: a new file (create: true) or a whole replacement (expected_sha256).
function writeFile(cfg, base, sub, { content, expected_sha256, create, message }, author) {
    return locked(cfg, async () => {
        await precheck(cfg);
        const g = guard(cfg, base, sub);
        if (typeof content !== 'string') throw bad('bad_request', 'content must be text.');
        if (Buffer.byteLength(content) > WRITE_MAX) throw bad('too_large', `content is larger than ${WRITE_MAX / 1024 / 1024} MB.`, 413);
        if (content.includes('\0')) throw bad('bad_request', 'content may not contain NUL bytes (text files only).');
        if (isBinaryName(g.abs)) throw bad('binary_file', 'Binary files are not written here.');
        const have = currentHash(g);
        if (have == null) {
            if (create !== true) throw bad('not_found', `${g.rel} does not exist: send create: true to make it.`, 404);
        } else {
            if (create === true && !expected_sha256) throw bad('exists', `${g.rel} already exists: read it and send expected_sha256 to replace it.`, 409, { sha256: have });
            if (typeof expected_sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(expected_sha256)) throw bad('hash_required', 'expected_sha256 is required to replace a file: the sha256 returned by read.');
            if (have !== expected_sha256.toLowerCase()) throw bad('file_changed', CHANGED, 409, { sha256: have });
        }
        const buf = Buffer.from(content, 'utf8');
        if (have === sha256(buf)) return { status: 'unchanged', path: g.sub, sha256: have };
        writeAtomic(g.abs, buf);
        const paths = [g.rel];
        try {
            const d = have == null && di.docOf(g.rel);
            if (d) {
                const index = di.editor(cfg);
                index.change(d.dir, (t) => di.withLine(t, d.name));
                paths.push(...index.save(writeAtomic));
            }
            const commit = await commitPaths(cfg, paths, cleanMessage(message, `${have == null ? 'Add' : 'Write'} ${g.rel}`), author);
            return { status: have == null ? 'created' : 'written', path: g.sub, sha256: sha256(buf), commit };
        } catch (err) { for (const p of paths) await revertPaths(cfg, [p]); throw err; }
    });
}

function moveFile(cfg, base, from, to, message, author) {
    return locked(cfg, async () => {
        await precheck(cfg);
        const a = guard(cfg, base, from, { mustExist: true });
        const b = guard(cfg, base, to);
        if (fs.existsSync(b.abs)) throw bad('exists', `${b.rel} already exists.`, 409);
        const moved = di.filesAt(cfg, a.rel);
        fs.mkdirSync(path.dirname(b.abs), { recursive: true });
        const r = await git(cfg, ['mv', '--', a.rel, b.rel]);
        if (r.code !== 0) throw bad('git_failed', 'git mv failed (is the file tracked?).', 409);
        // moving INDEX.md itself (alone or with its folder) leaves it as it is
        if (!moved.some((f) => /\/context\/docs\/INDEX\.md$/.test(f))) await stageDocs(cfg, () => docsMoved(cfg, moved.map((f) => [f, b.rel + f.slice(a.rel.length)])));
        const c = await git(cfg, ['commit', '--quiet', '--no-verify', '-m', cleanMessage(message, `Move ${a.rel} to ${b.rel}`)], { env: authorEnv(author) });
        if (c.code !== 0) { await git(cfg, ['reset', '--quiet', '--hard', 'HEAD']); throw bad('git_failed', 'git commit failed.', 500); }
        const h = await git(cfg, ['rev-parse', '--short=12', 'HEAD']);
        afterCommit(cfg);
        return { status: 'moved', from: a.sub, to: b.sub, commit: h.stdout.trim() };
    });
}

function deleteFile(cfg, base, sub, { confirm, message }, author) {
    return locked(cfg, async () => {
        await precheck(cfg);
        if (confirm !== true) throw bad('confirm_required', 'Send confirm: true to delete. The delete is a git commit: restore brings the file back.');
        const g = guard(cfg, base, sub, { mustExist: true });
        const gone = di.filesAt(cfg, g.rel);
        const copies = [];
        for (const f of gone) { const copy = di.docOf(f) && await copyOf(cfg, f, gone); if (copy) copies.push(copy); }
        const r = await git(cfg, ['rm', '-r', '--quiet', '--', g.rel]);
        if (r.code !== 0) throw bad('git_failed', 'git rm failed (is the file tracked?).', 409);
        if (!gone.some((f) => /\/context\/docs\/INDEX\.md$/.test(f))) await stageDocs(cfg, () => docsRemoved(cfg, gone, copies));
        const c = await git(cfg, ['commit', '--quiet', '--no-verify', '-m', cleanMessage(message, `Delete ${g.rel}`)], { env: authorEnv(author) });
        if (c.code !== 0) { await git(cfg, ['reset', '--quiet', '--hard', 'HEAD']); throw bad('git_failed', 'git commit failed.', 500); }
        const h = await git(cfg, ['rev-parse', '--short=12', 'HEAD']);
        afterCommit(cfg);
        return { status: 'deleted', path: g.sub, commit: h.stdout.trim(), note: 'Recoverable: history shows the commit before this one, restore brings the file back.' };
    });
}

const COMMIT_RE = /^[0-9a-f]{7,40}$/i;
async function needCommit(cfg, c, name = 'commit') {
    if (typeof c !== 'string' || !COMMIT_RE.test(c)) throw bad('bad_commit', `${name} is a commit hash from history (7 to 40 hex digits).`);
    const r = await git(cfg, ['cat-file', '-e', `${c}^{commit}`]);
    if (r.code !== 0) throw bad('no_commit', `There is no commit ${c.slice(0, 12)}.`, 404);
    return c;
}

function history(cfg, base, sub, { limit = 20 } = {}) {
    return locked(cfg, async () => {
        await precheck(cfg);
        const g = guard(cfg, base, sub);
        const n = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
        const r = await git(cfg, ['log', `-n${n}`, '--follow', '--format=%h%x1f%an%x1f%cI%x1f%s', '--', g.rel]);
        const commits = r.stdout.split('\n').filter(Boolean).map((l) => { const [commit, author, at, subject] = l.split('\x1f'); return { commit, author, at, subject: subject.slice(0, 200) }; });
        return { path: g.sub, count: commits.length, commits };
    });
}

function diffFile(cfg, base, sub, { from, to }) {
    return locked(cfg, async () => {
        await precheck(cfg);
        const g = guard(cfg, base, sub);
        let args;
        if (from) {
            await needCommit(cfg, from, 'from');
            if (to) await needCommit(cfg, to, 'to');
            args = ['diff', '--no-color', '--no-ext-diff', '-U3', from, ...(to ? [to] : []), '--', g.rel];
        } else {
            // the last commit that touched the file, against its parent
            const last = (await git(cfg, ['log', '-1', '--format=%H', '--', g.rel])).stdout.trim();
            if (!last) throw bad('not_found', `No commit touched ${g.rel}.`, 404);
            const hasParent = (await git(cfg, ['rev-parse', '--verify', '--quiet', `${last}^`])).code === 0;
            args = hasParent ? ['diff', '--no-color', '--no-ext-diff', '-U3', `${last}^`, last, '--', g.rel] : ['show', '--format=', '--no-color', last, '--', g.rel];
            from = hasParent ? `${last.slice(0, 12)}^` : last.slice(0, 12);
            to = last.slice(0, 12);
        }
        const r = await git(cfg, args, { maxOut: 400 * 1024 });
        let diff = r.stdout;
        let truncated = false;
        if (diff.length > 60000) { diff = diff.slice(0, 60000); truncated = true; }
        return { path: g.sub, from, to: to || 'working tree', diff, truncated };
    });
}

function restoreFile(cfg, base, sub, { commit, message }, author) {
    return locked(cfg, async () => {
        await precheck(cfg);
        const g = guard(cfg, base, sub);
        await needCommit(cfg, commit);
        const before = new Set(di.filesAt(cfg, g.rel));
        const r = await git(cfg, ['checkout', commit, '--', g.rel]);
        if (r.code !== 0) throw bad('no_such_version', `${g.rel} does not exist in commit ${commit.slice(0, 12)}.`, 404);
        const paths = [g.rel];
        try {
            const back = di.filesAt(cfg, g.rel);
            // A restored PDF takes its text copy from the same version, or loses a copy that belongs to a newer one.
            for (const f of back.filter((x) => before.has(x) && di.isPdf(x) && di.docOf(x))) { // a deleted PDF is handled by docsRestored below
                const copy = `${f}.txt`;
                if ((await git(cfg, ['checkout', commit, '--', copy])).code === 0) paths.push(copy);
                else if (await tracked(cfg, copy)) { fs.rmSync(path.join(cfg.repo, copy), { force: true }); paths.push(copy); }
            }
            // a folder restore that brings INDEX.md along already has its lines
            if (!back.some((f) => /\/context\/docs\/INDEX\.md$/.test(f))) paths.push(...await docsRestored(cfg, back.filter((f) => !before.has(f)), commit));
            const c = await commitPaths(cfg, paths, cleanMessage(message, `Restore ${g.rel} from ${commit.slice(0, 12)}`), author);
            return { status: c ? 'restored' : 'unchanged', path: g.sub, from_commit: commit.slice(0, 12), commit: c, sha256: currentHash(g) };
        } catch (err) { for (const p of paths) await revertPaths(cfg, [p]); throw err; }
    });
}

/* ---------- scheduler ---------- */

const TICK_MS = 60 * 1000;
const lastRun = new Map();

// Due when papers_fetch_minutes > 0 and the last attempt is older. No token, no remote, no repo = nothing happens (silent idle).
async function tick(conn, opts = {}) {
    const cfg = config(conn, opts);
    if (!cfg.fetchMinutes) return { ran: false, skipped: 'off' };
    if (!cfg.remote) return { ran: false, skipped: 'not configured' };
    const now = (opts.now ? opts.now() : new Date()).getTime();
    if (lastRun.has(cfg.repo) && now - lastRun.get(cfg.repo) < cfg.fetchMinutes * 60 * 1000) return { ran: false, skipped: 'not due' };
    lastRun.set(cfg.repo, now);
    return { ran: true, report: await sync(cfg) };
}

function start(getDb) {
    const run = () => tick(getDb()).catch(() => {});
    // Old unflagged proposal/ branches go on startup (lazy require: papersOverleaf needs this module).
    setTimeout(() => { try { const db = getDb(); require('./papersOverleaf').pruneAll(config(db), db); } catch (e) { /* best effort */ } }, 35 * 1000).unref();
    setTimeout(run, 25 * 1000).unref();
    setInterval(run, TICK_MS).unref();
}

const resetForTests = () => { states.clear(); queues.clear(); lastRun.clear(); running.clear(); };

module.exports = {
    commitPaths, revertPaths, writeAtomic,
    PaperGitError, config, remoteChanged, testRemote, redact, git, status, sync, ensureRepo, fetchNow, pushNow, precheck, idle, tick, start, paperDir, guard, listFiles, readFile, viewImage, searchFiles,
    editFile, writeFile, moveFile, deleteFile, history, diffFile, restoreFile, authorEnv, hasRepo, isBinaryName, looksBinary, sha256, state, locked, resetForTests, afterCommit,
    READ_DEFAULT, READ_MAX, WRITE_MAX, EMAIL_DOMAIN,
};
