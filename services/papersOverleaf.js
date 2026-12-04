// Overleaf PULL only. Nothing here ever pushes to Overleaf, and only allowed ids are pulled: OVERLEAF_ALLOWED_IDS (default: the test project) plus ids an admin saved with setLink.
// The project of a paper is the paper row's overleaf.project_id (admin writes only), nothing else.
// overleaf-pull/<slug> MIRRORS Overleaf: its commits hold only papers/<slug>/paper and each is parented on the previous mirror commit.
// After a pull the mirror is merged into main with a merge commit (parents: main, mirror), so git's merge-base is the last merged mirror:
// hub edits that do not clash are kept; where they clash Overleaf wins, the pre-merge main is kept as proposal/<slug>/<stamp> and the paper
// is flagged. The first merge of a paper takes Overleaf's paper/ whole. CLAUDE.md files and everything outside paper/ are left alone.
// THE KEY (saved from the dashboard, else OVERLEAF_GIT_KEY; see overleafToken.js) is read at call time and handed to git through the environment only: never in a URL, a config file, a log,
// an error or an answer. State is one hub_settings row per paper (papers.overleaf.<slug>).

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const pg = require('./papersGit');
const audit = require('./audit');
const tokens = require('./overleafToken');
const paperFolder = require('./papersScaffold');

const DEFAULT_ALLOWED_IDS = '6b11e378e45b82f6876298a4';
const BASE_URL = 'https://git.overleaf.com/';
const MIRROR_PREFIX = 'Overleaf mirror:';
const AUTHOR_NAME = 'Overleaf';
const AUTHOR_EMAIL = `overleaf@${pg.EMAIL_DOMAIN}`;
const FILE_MAX = 64 * 1024 * 1024; // binary files; text files keep the hub's write limit
const FILES_MAX = 3000;
const CLONE_TIMEOUT_MS = 5 * 60 * 1000;
const TEST_TIMEOUT_MS = 30 * 1000;

const branchName = (slug) => `overleaf-pull/${slug}`;
const envIds = () => String(process.env.OVERLEAF_ALLOWED_IDS || DEFAULT_ALLOWED_IDS).split(',').map((x) => x.trim()).filter(Boolean);
// Ids an admin saved through the dashboard (setLink); nothing else writes this row.
const ALLOWED_KEY = 'papers.overleaf_allowed';
function savedIds(db) {
    const row = db.prepare('SELECT value FROM hub_settings WHERE key = ?').get(ALLOWED_KEY);
    try { const v = row ? JSON.parse(row.value) : []; return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
const allowedIds = (db) => new Set([...savedIds(db), ...envIds()]);
const basicOf = (key) => Buffer.from(`git:${key}`).toString('base64');

// Text with the key, its Basic form and any credential syntax removed.
function redact(text, key = process.env.OVERLEAF_GIT_KEY) {
    let t = String(text == null ? '' : text);
    const k = String(key || '').trim();
    if (k) for (const s of [basicOf(k), k]) t = t.split(s).join('***');
    return t.replace(/olp_[A-Za-z0-9]+/g, '***').replace(/(https?:\/\/)[^\s/@]+@/g, '$1***@').replace(/(authorization:\s*)\S+(\s+\S+)?/gi, '$1***');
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

// { id } when this paper may be pulled, else { skip: reason }.
function target(db, slug) {
    const row = rowProject(db, slug);
    if (!row.found) return { skip: 'no_paper' };
    if (!row.id) return { skip: 'no_overleaf_link' };
    if (!allowedIds(db).has(row.id)) return { skip: 'not_enabled' };
    return { id: row.id };
}

/* ---------- state ---------- */

const stateKey = (slug) => `papers.overleaf.${slug}`;
const EMPTY = { last_pull_at: null, last_overleaf_commit: null, status: null, last_error: null, conflicts: [], published_pending: false, published_at: null, published_commit: null, remote_branch: null };

function saved(db, slug) {
    const row = db.prepare('SELECT value FROM hub_settings WHERE key = ?').get(stateKey(slug));
    try { return { ...EMPTY, ...(row ? JSON.parse(row.value) : {}) }; } catch (e) { return { ...EMPTY }; }
}

function save(db, slug, patch) {
    const value = { ...saved(db, slug), ...patch };
    db.prepare('INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .run(stateKey(slug), JSON.stringify(value), new Date().toISOString());
}

const conflictsOf = (db, slug) => { const c = saved(db, slug).conflicts; return Array.isArray(c) ? c : []; };

// ---------- conflict resolution ----------
// A proposal branch holds the pre-merge main (the hub side) while a conflict is open. It is deleted on resolve, dismiss, or by prune.
const DETAIL_MAX = 200 * 1024;
const PRUNE_DAYS = 30;
const branchOk = (slug, branch) => typeof branch === 'string' && branch.startsWith(`proposal/${slug}/`) && !/[\s\0~^:?*\[\\]|\.\./.test(branch);
const flagOf = (db, slug, branch) => conflictsOf(db, slug).find((c) => c.branch === branch || (Array.isArray(c.branches) && c.branches.includes(branch))) || null;
const branchesOf = (flag) => [...new Set([...(Array.isArray(flag.branches) ? flag.branches : []), flag.branch])];
// A merged flag keeps, per file, the newest proposal branch that holds the hub text of that file (src); older flags use the one branch.
const srcOf = (flag, f) => (flag.src && flag.src[f]) || flag.branch;
const blobRev = async (cfg, ref, rel) => { const r = await pg.git({ ...cfg, token: null }, ['rev-parse', '--verify', '--quiet', `${ref}:${rel}`]); return r.code === 0 ? r.stdout.trim() : null; };
const delBranch = (cfg, branch) => pg.git({ ...cfg, token: null }, ['update-ref', '-d', `refs/heads/${branch}`]);

async function sideOf(cfg, ref, rel) {
    const sha = await blobRev(cfg, ref, rel);
    if (!sha) return { sha: null, text: '', binary: false, too_large: false };
    const size = Number((await local(cfg, ['cat-file', '-s', sha])).trim()) || 0;
    if (pg.isBinaryName(rel)) return { sha, text: '', binary: true, too_large: false };
    if (size > DETAIL_MAX) return { sha, text: '', binary: false, too_large: true };
    const text = await local(cfg, ['cat-file', 'blob', sha]);
    return text.includes('\0') ? { sha, text: '', binary: true, too_large: false } : { sha, text, binary: false, too_large: false };
}

// Read only. null when no such open conflict.
async function conflictDetail(cfg, slug, branch, { db }) {
    const flag = branchOk(slug, branch) && flagOf(db, slug, branch);
    if (!flag || !(await revOf(cfg, `refs/heads/${branch}`))) return null;
    const base = pg.paperDir(cfg, slug);
    const files = [];
    for (const f of flag.files) {
        const rel = pg.guard(cfg, base, f).rel;
        const o = await sideOf(cfg, 'refs/heads/main', rel);
        const h = await sideOf(cfg, `refs/heads/${srcOf(flag, f)}`, rel);
        files.push({ path: f, overleaf: o.text, hub: h.text, binary: o.binary || h.binary, too_large: o.too_large || h.too_large, overleaf_missing: !o.sha, hub_missing: !h.sha });
    }
    return { branch: flag.branch, branches: branchesOf(flag), hub_versions: branchesOf(flag).length, at: flag.at, last_at: flag.last_at || flag.at, files };
}

// Best effort nudge to the webhooks so an attention change goes out soon instead of at the next timer. Never throws, never waits
// (setImmediate: runs after the git lock is released), and many calls within a second make one poke. The webhooks module is
// required lazily (no import cycle) and its failure is swallowed.
let notifyAt = 0;
function notify() {
    const now = Date.now();
    if (now - notifyAt < 1000) return;
    notifyAt = now;
    setImmediate(() => { try { require('./webhooks').poke(); } catch (e) { /* alerts are best effort */ } });
}
function resetNotifyForTests() { notifyAt = 0; }

function resolve(cfg, slug, branch, decisions, { db, log } = {}) {
    return pg.locked(cfg, async () => {
        const flag = branchOk(slug, branch) && flagOf(db, slug, branch);
        if (!flag) return { state: 'not_found' };
        const bad = (error) => ({ state: 'invalid', error });
        if (!Array.isArray(decisions)) return bad('decisions must be a list.');
        const want = new Set(flag.files);
        const by = new Map();
        for (const d of decisions) {
            if (!d || !want.has(d.path) || by.has(d.path)) return bad('decisions must cover each clashing file exactly once.');
            if (!['overleaf', 'hub', 'custom'].includes(d.choice)) return bad('choice is overleaf, hub or custom.');
            if (d.choice === 'custom' && (typeof d.text !== 'string' || Buffer.byteLength(d.text) > Math.min(DETAIL_MAX, pg.WRITE_MAX))) return bad('custom needs text of at most 200 KB.');
            by.set(d.path, d);
        }
        if (by.size !== want.size) return bad('decisions must cover each clashing file exactly once.');
        const why = await blocker(cfg);
        if (why) return { state: 'blocked', error: why };
        if (!(await revOf(cfg, `refs/heads/${flag.branch}`))) return { state: 'not_found' };
        const base = pg.paperDir(cfg, slug);
        const touched = [];
        try {
            for (const d of by.values()) {
                if (d.choice === 'overleaf') continue;
                const g = pg.guard(cfg, base, d.path);
                const side = await sideOf(cfg, `refs/heads/${srcOf(flag, d.path)}`, g.rel);
                if (d.choice === 'custom' && (side.binary || (await sideOf(cfg, 'refs/heads/main', g.rel)).binary)) return bad('A binary file can only keep Overleaf or take the hub version.');
                touched.push(g.rel);
                if (d.choice === 'custom') { fs.mkdirSync(path.dirname(g.abs), { recursive: true }); fs.writeFileSync(g.abs, d.text); continue; }
                if (!side.sha) { fs.rmSync(g.abs, { force: true }); continue; }
                fs.mkdirSync(path.dirname(g.abs), { recursive: true });
                await blobToFile(cfg, side.sha, g.abs);
            }
            let commit = null;
            if (touched.length) {
                try { commit = await pg.commitPaths(cfg, touched, `Resolve Overleaf conflict: ${slug}`, 'admin'); } catch (e) { await pg.revertPaths(cfg, touched); throw e; }
            }
            for (const b of branchesOf(flag)) if (branchOk(slug, b)) await delBranch(cfg, b);
            const applied = [...by.values()].filter((d) => d.choice !== 'overleaf').length;
            save(db, slug, { conflicts: conflictsOf(db, slug).filter((c) => c !== flag && c.branch !== flag.branch), ...(applied ? { published_pending: true } : {}) });
            if (log) safeLog(log, `Resolved Overleaf conflict: ${[...by.values()].map((d) => `${d.path} -> ${d.choice}`).join(', ')}${applied ? ' (hub text not yet published to Overleaf)' : ''}`);
            notify();
            return { state: 'resolved', commit, applied, published_pending: !!saved(db, slug).published_pending };
        } catch (e) {
            if (e && e.status) throw e;
            return { state: 'error', error: redact(e.message || 'resolve failed').slice(0, 300) };
        }
    });
}

// Takes one flag off the paper (admin API only) and deletes its proposal branch, after logging the files. Queued so it cannot race a merge.
// A failed paper-log line must never turn a change that is already committed into an error.
function safeLog(log, text) { try { log(text); } catch (e) { /* the change stands; the log line is best effort */ } }

function dismiss(cfg, slug, branch, { db, log } = {}) {
    return pg.locked(cfg, async () => {
        const all = conflictsOf(db, slug);
        const hit = flagOf(db, slug, branch);
        if (!hit) return null;
        const left = all.filter((c) => c.branch !== hit.branch);
        if (log) safeLog(log, `Discarded hub version of Overleaf conflict (${hit.files.join(', ')}); Overleaf text kept.`);
        save(db, slug, { conflicts: left });
        for (const b of branchesOf(hit)) if (branchOk(slug, b)) await delBranch(cfg, b);
        notify();
        return left;
    });
}

// Deletes proposal/* branches that have no open flag and are older than 30 days (age from the stamp in the name). Returns the deleted names.
async function prune(cfg, { db, now = Date.now() } = {}) {
    if (!pg.hasRepo(cfg)) return [];
    const out = await local(cfg, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/proposal/']);
    const gone = [];
    for (const b of out.split('\n').filter(Boolean)) {
        const [, slug, stamp] = b.split('/');
        const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(stamp || '');
        if (!slug || !m || flagOf(db, slug, b)) continue;
        if (now - Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) < PRUNE_DAYS * 86400000) continue;
        await delBranch(cfg, b);
        gone.push(b);
    }
    return gone;
}
const pruneAll = (cfg, db) => pg.locked(cfg, () => prune(cfg, { db })).catch(() => []);

/* ---------- git ---------- */

// Local git on the hub clone, without the Gitea token.
async function local(cfg, args, opts) {
    const r = await pg.git({ ...cfg, token: null }, args, opts);
    if (r.code !== 0) throw new PullError('git_failed', redact(`git ${args[0]} failed: ${r.stderr.slice(0, 200)}`));
    return r.stdout;
}

const revOf = async (cfg, ref) => { const r = await pg.git({ ...cfg, token: null }, ['rev-parse', '--verify', '--quiet', ref]); return r.code === 0 ? r.stdout.trim() : null; };

// The network calls (clone, ls-remote). The header travels in the environment, so it is not in argv, the remote URL or the clone's config.
function remoteGit(args, key, timeout, code_, cwd) {
    const entries = [['safe.directory', '*'], ['core.hooksPath', '/dev/null'], ['http.followRedirects', 'false'],
        ['http.extraheader', `Authorization: Basic ${basicOf(key)}`]];
    const env = { PATH: process.env.PATH, HOME: process.env.HOME || '/tmp', LANG: 'C', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: String(entries.length) };
    entries.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
    return new Promise((resolve, reject) => {
        let err = '';
        const child = spawn('git', args, { env, cwd: cwd || undefined, stdio: ['ignore', 'ignore', 'pipe'], timeout, killSignal: 'SIGKILL' });
        child.stderr.on('data', (d) => { if (err.length < 4000) err += d.toString('utf8'); });
        child.on('error', () => reject(new PullError('git_failed', 'git could not be started')));
        child.on('close', (code) => (code === 0 ? resolve() : reject(new PullError(code_, redact(err.trim() || 'timeout', key).slice(0, 300)))));
    });
}

const clone = (url, dest, key) => remoteGit(['clone', '--quiet', '--no-checkout', url, dest], key, CLONE_TIMEOUT_MS, 'clone_failed');

// Can the current token read this project? { ok: true } or { ok: false, reason } (redacted). `remoteUrl` is for tests only.
async function testAccess(db, id, { remoteUrl } = {}) {
    const key = tokens.resolve(db).token;
    if (!key) return { ok: false, reason: 'no_key: No Overleaf token is saved and OVERLEAF_GIT_KEY is not set.' };
    const project = id || savedIds(db)[0] || envIds()[0];
    try {
        await remoteGit(['ls-remote', '--quiet', remoteUrl || `${BASE_URL}${project}`, 'HEAD'], key, TEST_TIMEOUT_MS, 'access_failed');
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: redact(`${e.code || 'error'}: ${e.message}`, key).slice(0, 300) };
    }
}

// A full project URL or a bare 24-hex id -> the id, else null.
function parseProjectId(v) {
    const s = typeof v === 'string' ? v.trim() : '';
    const m = /^(?:https:\/\/(?:www\.)?overleaf\.com\/project\/)?([a-f0-9]{24})(?:\/?(?:[?#]\S*)?)?$/i.exec(s);
    return m ? m[1].toLowerCase() : null;
}

// Keeps the saved allow list in step after an admin changed one paper's link from `was` to `id` (either may be null).
function setLink(db, was, id) {
    const ids = new Set(savedIds(db));
    if (was && was !== id) {
        const used = db.prepare('SELECT overleaf FROM papers WHERE overleaf IS NOT NULL').all().some((r) => String(r.overleaf).includes(`"${was}"`));
        if (!used) ids.delete(was);
    }
    if (id) ids.add(id);
    db.prepare('INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .run(ALLOWED_KEY, JSON.stringify([...ids]), new Date().toISOString());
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
    let remoteBranch = 'master';
    // A paper added in the hub has no folder yet: its first pull makes it (the slug is a validated paper record here).
    const fresh = !fs.existsSync(path.join(cfg.repo, 'papers', slug));
    if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) fs.mkdirSync(path.join(cfg.repo, 'papers', slug), { recursive: true });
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
        const br = await pg.git({ ...cfg, token: null }, ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: src });
        remoteBranch = br.code === 0 && /^[A-Za-z0-9._\/-]+$/.test(br.stdout.trim()) ? br.stdout.trim() : 'master';
        if (head.code !== 0 || !commit) throw new PullError('empty_project', 'The Overleaf project has no commit.');
        const files = checkIncoming(cfg, base, await listTree(cfg, commit));
        const mirror = await updateMirror(cfg, slug, tmp, commit, files);
        const before = await revOf(cfg, 'refs/heads/main');
        const merged = await mergeIntoMain(db, cfg, slug, base, tmp, mirror.tip);
        const changed = merged ? (await local(cfg, ['diff', '--name-only', '--no-renames', '-z', before, 'refs/heads/main', '--', `${base.rel}/paper`])).split('\0').filter(Boolean).length : 0;
        // A folder this pull made also gets the stubs (a paper added before there was a clone); after the merge, from a clean tree.
        if (fresh) await paperFolder.write(cfg, slug, db.prepare('SELECT title FROM papers WHERE slug = ?').get(slug).title);
        return { state: mirror.moved || merged ? 'pulled' : 'up to date', commit, branch: remoteBranch, merge: merged, changed_files: changed };
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

const hubIdentity = { GIT_AUTHOR_NAME: AUTHOR_NAME, GIT_AUTHOR_EMAIL: AUTHOR_EMAIL, GIT_COMMITTER_NAME: AUTHOR_NAME, GIT_COMMITTER_EMAIL: AUTHOR_EMAIL };

// A tree made in a private index (the real index and the working tree are not touched): `from` (or nothing) with the index-info lines applied.
async function makeTree(cfg, tmp, from, lines) {
    const env = { GIT_INDEX_FILE: path.join(tmp, `index-${from ? 'main' : 'mirror'}`) };
    await local(cfg, ['read-tree', from || '--empty'], { env });
    if (lines.length) await local(cfg, ['update-index', '-z', '--index-info'], { env, input: lines.map((l) => `${l}\0`).join('') });
    return (await local(cfg, ['write-tree'], { env })).trim();
}

const commitTree = async (cfg, tree, parents, message) => (await local(cfg, ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message], { env: hubIdentity })).trim();

// Moves the mirror branch to what Overleaf holds now. A branch tip that is not a mirror commit (an older layout) is not built upon.
async function updateMirror(cfg, slug, tmp, commit, files) {
    const branch = `refs/heads/${branchName(slug)}`;
    const old = await revOf(cfg, branch);
    const isMirror = old && (await local(cfg, ['log', '-1', '--format=%s', old])).startsWith(MIRROR_PREFIX);
    const parent = isMirror ? old : null;
    const tree = await makeTree(cfg, tmp, null, files.map((f) => `${f.mode} ${f.sha}\t${f.rel}`));
    if (parent && tree === (await revOf(cfg, `${parent}^{tree}`))) return { tip: parent, moved: false };
    const made = await commitTree(cfg, tree, parent ? [parent] : [], `${MIRROR_PREFIX} ${slug} at ${commit}`);
    // The old value makes this fail rather than overwrite a branch that moved meanwhile.
    await local(cfg, ['update-ref', branch, made, old || '0'.repeat(commit.length)]);
    return { tip: made, moved: true };
}

// Writes a blob's exact bytes to a file (local() decodes and redacts text, so it cannot carry file content).
function blobToFile(cfg, sha, dest) {
    const fd = fs.openSync(dest, 'w');
    return new Promise((resolve, reject) => {
        const child = spawn('git', ['-c', `safe.directory=${cfg.repo}`, 'cat-file', 'blob', sha], { cwd: cfg.repo, stdio: ['ignore', fd, 'ignore'], timeout: CLONE_TIMEOUT_MS });
        let failed = false;
        child.on('error', () => { failed = true; });
        // 'close' always follows, also after a spawn error.
        child.once('close', (code) => {
            fs.closeSync(fd);
            if (!failed && code === 0) resolve(); else reject(new PullError('git_failed', 'git cat-file failed'));
        });
    });
}

// Three-way merge of one text file. { clash, sha }: where hunks clash, theirs wins. null when it cannot be merged as text.
async function mergeText(cfg, tmp, p, b, o, t) {
    if (pg.isBinaryName(p) || [b, o, t].some((f) => f.mode !== '100644' && f.mode !== '100755')) return null;
    const [fb, fo, ft] = ['base', 'ours', 'theirs'].map((n) => path.join(tmp, `merge-${n}`));
    await blobToFile(cfg, b.sha, fb);
    await blobToFile(cfg, o.sha, fo);
    await blobToFile(cfg, t.sha, ft);
    const git = { ...cfg, token: null };
    // The exit code is the number of clashes; 255 means it could not merge (binary content).
    const plain = await pg.git(git, ['merge-file', '-p', '-q', fo, fb, ft]);
    if (plain.code > 127) return null;
    const r = await pg.git(git, ['merge-file', '-q', '--theirs', fo, fb, ft]);
    if (r.code !== 0) return null;
    const sha = (await local(cfg, ['hash-object', '-w', '--no-filters', fo])).trim();
    return { clash: plain.code !== 0, sha };
}

const same = (a, b) => (!a && !b) || (!!a && !!b && a.sha === b.sha && a.mode === b.mode);

// The paper/ files main should hold: { want: Map path -> {mode, sha}, clashes: [path] }.
async function threeWay(cfg, tmp, base, ours, theirs) {
    const want = new Map();
    const clashes = new Set();
    for (const p of new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])) {
        const [b, o, t] = [base.get(p), ours.get(p), theirs.get(p)];
        let pick;
        if (same(o, t) || same(b, t)) pick = o;
        else if (same(b, o)) pick = t;
        else {
            const m = b && o && t ? await mergeText(cfg, tmp, p, b, o, t) : null;
            pick = m ? { mode: t.mode === b.mode ? o.mode : t.mode, sha: m.sha } : t;
            if (!m || m.clash) clashes.add(p);
        }
        if (pick) want.set(p, pick);
    }
    // A hub file where Overleaf has a folder (or the other way round): the hub's side gives way.
    for (const p of [...want.keys()]) {
        const parts = p.split('/');
        for (let i = 1; i < parts.length; i += 1) {
            const dir = parts.slice(0, i).join('/');
            if (!want.has(dir)) continue;
            const loser = theirs.has(p) ? dir : p;
            want.delete(loser);
            clashes.add(loser);
        }
    }
    return { want, clashes: [...clashes].sort() };
}

const paperFiles = async (cfg, ref, base) => new Map((await listTree(cfg, ref, `${base.rel}/paper`)).filter((f) => !isClaude(f.path)).map((f) => [f.path, f]));

// Merges the mirror into main (the checkout is clean and on main). null when main already has it, else 'merged' or 'conflicts'.
async function mergeIntoMain(db, cfg, slug, base, tmp, tip) {
    const main = await revOf(cfg, 'refs/heads/main');
    const git = { ...cfg, token: null };
    if ((await pg.git(git, ['merge-base', '--is-ancestor', tip, main])).code === 0) return null;
    const found = await pg.git(git, ['merge-base', main, tip]);
    const ancestor = found.code === 0 ? found.stdout.trim() : null;
    const ours = await paperFiles(cfg, main, base);
    const theirs = await paperFiles(cfg, tip, base);
    let result;
    if (ancestor) {
        result = await threeWay(cfg, tmp, await paperFiles(cfg, ancestor, base), ours, theirs);
    } else {
        // First merge: Overleaf wins whole; what main had is parked when it differs.
        const differs = [...new Set([...ours.keys(), ...theirs.keys()])].filter((p) => !same(ours.get(p), theirs.get(p))).sort();
        result = { want: theirs, clashes: ours.size ? differs : [] };
    }
    const { want, clashes } = result;
    const zero = '0'.repeat(tip.length);
    const lines = [
        ...[...ours.keys()].filter((p) => !want.has(p)).map((p) => `0 ${zero}\t${p}`),
        ...[...want].filter(([p, f]) => !same(ours.get(p), f)).map(([p, f]) => `${f.mode} ${f.sha}\t${p}`),
    ];
    const tree = await makeTree(cfg, tmp, main, lines);
    const made = await commitTree(cfg, tree, [main, tip], `Overleaf merge: ${slug}${clashes.length ? ` (${clashes.length} clash(es), Overleaf wins)` : ''}`);
    if (clashes.length) {
        // Parked and flagged before main moves, so a clash can never go unrecorded.
        const at = new Date().toISOString();
        const branch = `proposal/${slug}/${at.replace(/[-:.]/g, '')}`;
        await local(cfg, ['update-ref', `refs/heads/${branch}`, main, zero]);
        const files = clashes.map((p) => p.slice(base.rel.length + 1));
        const all = conflictsOf(db, slug);
        const open = all.find((c) => c.files.some((f) => files.includes(f)));
        if (open) {
            // Same file already flagged: one flag, every hub-side branch listed, newest branch first-class, oldest 'at' kept.
            const src = { ...(open.src || {}) };
            for (const f of open.files) if (!src[f]) src[f] = open.branch;
            for (const f of files) src[f] = branch;
            const merged = { ...open, branch, branches: [...branchesOf(open), branch], files: [...new Set([...open.files, ...files])], src, at: open.at, last_at: at };
            save(db, slug, { conflicts: all.map((c) => (c === open ? merged : c)) });
        } else save(db, slug, { conflicts: [...all, { branch, files, at }] });
    }
    // Moves main, the index and the working tree together; refuses rather than overwrite anything uncommitted.
    await local(cfg, ['merge', '--ff-only', '--quiet', made]);
    pg.afterCommit(cfg);
    return clashes.length ? 'conflicts' : 'merged';
}

// Why main cannot be merged into right now, or null.
async function blocker(cfg) {
    const git = { ...cfg, token: null };
    const head = await pg.git(git, ['symbolic-ref', '--short', '-q', 'HEAD']);
    if (head.stdout.trim() !== 'main') return 'The hub clone is not on the main branch.';
    if ((await local(cfg, ['status', '--porcelain'])).trim()) return 'The hub clone has uncommitted changes.';
    return null;
}

// Never rejects: answers { state, ... }. `remoteUrl` is for tests only; callers in the app do not pass it.
function pull(cfg, slug, { db, remoteUrl } = {}) {
    return pg.locked(cfg, async () => {
        const t = target(db, slug);
        if (t.skip) return { state: 'skipped', reason: t.skip };
        const key = tokens.resolve(db).token;
        try {
            if (!key) throw new PullError('no_key', 'No Overleaf token is saved and OVERLEAF_GIT_KEY is not set.');
            if (!pg.hasRepo(cfg)) throw new PullError('no_repo', 'There is no Papers-Hub clone yet.');
            const why = await blocker(cfg);
            if (why) {
                save(db, slug, { status: 'blocked', last_error: why });
                return { state: 'blocked', error: why };
            }
            const r = await run(db, cfg, slug, t.id, key, remoteUrl);
            save(db, slug, { last_pull_at: new Date().toISOString(), last_overleaf_commit: r.commit, remote_branch: r.branch, status: r.state, last_error: null });
            await prune(cfg, { db }).catch(() => {});
            if (r.merge === 'conflicts') notify();
            return { state: r.state, overleaf_commit: r.commit, branch: branchName(slug), merge: r.merge, changed_files: r.changed_files, conflicts: conflictsOf(db, slug) };
        } catch (e) {
            const error = redact(`${e.code || 'error'}: ${e.message}`, key).slice(0, 300);
            save(db, slug, { status: 'error', last_error: error });
            return { state: 'error', error };
        }
    });
}

/* ---------- publish (hub -> Overleaf) ---------- */
// Manual publish is admin only. The one other way in is autoPublish (push_mode 'automatic' papers, with limits), which the MCP
// publish_now action uses; no MCP action calls publish or publishPreview directly. A publish is ONE fast-forward commit on top of the Overleaf commit just pulled; never forced.
const DIFF_TOTAL_MAX = 200 * 1024;
const DIFF_FILE_MAX = 20 * 1024;
const HUB_NAME = 'Personal Hub';
const HUB_EMAIL = `hub@${pg.EMAIL_DOMAIN}`;
const publishIdentity = { GIT_AUTHOR_NAME: HUB_NAME, GIT_AUTHOR_EMAIL: HUB_EMAIL, GIT_COMMITTER_NAME: HUB_NAME, GIT_COMMITTER_EMAIL: HUB_EMAIL };

// Why a paper cannot be published right now ({state, error}) or null; runs a pull first so the mirror is current.
async function freshen(cfg, slug, db, remoteUrl) {
    if (target(db, slug).skip) return { state: 'blocked', error: `Not linked to an allowed Overleaf project (${target(db, slug).skip}).` };
    const paused = require('./papersOverleafAuto').info(db, slug);
    if (paused.auto_paused) return { state: 'blocked', error: `Automatic pulls are paused after errors: ${redact(paused.auto_paused_reason || '')}` };
    if (conflictsOf(db, slug).length) return { state: 'conflicts', error: 'Resolve the open conflicts first.' };
    const r = await pull(cfg, slug, { db, remoteUrl });
    if (r.state === 'blocked' || r.state === 'skipped') return { state: 'blocked', error: r.error || r.reason };
    if (r.state === 'error') return { state: 'error', error: r.error };
    if (conflictsOf(db, slug).length) return { state: 'conflicts', error: 'The pull left conflicts; resolve them first.' };
    return { pulled: r };
}

// Changes of main's paper folder against the mirror: [{ path, status, binary, size, from, to }].
async function changesOf(cfg, slug) {
    const base = pg.paperDir(cfg, slug);
    const mirror = await revOf(cfg, `refs/heads/${branchName(slug)}`);
    const main = await revOf(cfg, 'refs/heads/main');
    if (!mirror || !main) throw new PullError('no_mirror', 'There is no Overleaf mirror yet; pull first.');
    const cut = (f) => f.path.slice(`${base.rel}/paper/`.length);
    const a = await paperFiles(cfg, mirror, base);
    const b = await paperFiles(cfg, main, base);
    const out = [];
    for (const [p, f] of b) {
        const o = a.get(p);
        if (!o) out.push({ path: cut(f), status: 'added', binary: pg.isBinaryName(p), size: f.size, from: null, to: f });
        else if (!same(o, f)) out.push({ path: cut(f), status: 'modified', binary: pg.isBinaryName(p), size: f.size, from: o, to: f });
    }
    for (const [p, o] of a) if (!b.has(p)) out.push({ path: cut(o), status: 'deleted', binary: pg.isBinaryName(p), size: o.size, from: o, to: null });
    out.sort((x, y) => (x.path < y.path ? -1 : 1));
    return { base, mirror, main, changes: out };
}

async function textDiff(cfg, c) {
    const old = c.from ? await local(cfg, ['cat-file', 'blob', c.from.sha]) : '';
    const now = c.to ? await local(cfg, ['cat-file', 'blob', c.to.sha]) : '';
    const dir = fs.mkdtempSync(path.join(cfg.dir, 'diff-'));
    try {
        fs.writeFileSync(path.join(dir, 'a'), old); fs.writeFileSync(path.join(dir, 'b'), now);
        const r = await pg.git({ ...cfg, token: null }, ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U3', '--', path.join(dir, 'a'), path.join(dir, 'b')]);
        const body = r.stdout.split('\n').slice(4).join('\n'); // drop the temp-path header lines
        // The "diff --git" line is what the dashboard splits the files on.
        return `diff --git a/${c.path} b/${c.path}\n--- ${c.from ? 'a/' + c.path : '/dev/null'}\n+++ ${c.to ? 'b/' + c.path : '/dev/null'}\n${body}`;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function publishPreview(cfg, slug, { db, remoteUrl } = {}) {
    return (async () => {
        try {
            if (!pg.hasRepo(cfg)) return { state: 'error', error: 'There is no Papers-Hub clone yet.' };
            const why = await freshen(cfg, slug, db, remoteUrl);
            if (!why.pulled) return why;
            return await pg.locked(cfg, async () => {
                const blocked = await blocker(cfg);
                if (blocked) return { state: 'blocked', error: blocked };
                const { main, changes } = await changesOf(cfg, slug);
                const base = saved(db, slug).last_overleaf_commit;
                const files = []; let diff = ''; let total = 0;
                for (const c of changes) {
                    const f = { path: c.path, status: c.status, binary: c.binary, size: c.size };
                    if (!c.binary) {
                        let d = (c.size > pg.WRITE_MAX) ? '' : await textDiff(cfg, c);
                        if (d.length > DIFF_FILE_MAX) { d = d.slice(0, DIFF_FILE_MAX); f.truncated = true; }
                        if (total + d.length > DIFF_TOTAL_MAX) { d = d.slice(0, Math.max(0, DIFF_TOTAL_MAX - total)); f.truncated = true; }
                        total += d.length; diff += d && !d.endsWith('\n') ? `${d}\n` : d;
                    }
                    files.push(f);
                }
                const deletions = changes.filter((c) => c.status === 'deleted').length;
                return { state: files.length ? 'ready' : 'nothing', files, diff, base, head: main, deletions };
            });
        } catch (e) {
            return { state: 'error', error: redact(`${e.code || 'error'}: ${e.message}`).slice(0, 300) };
        }
    })();
}

function publish(cfg, slug, { db, approvedBase, approvedHead, allowDeletes = false, log, remoteUrl } = {}) {
    return (async () => {
        const key = tokens.resolve(db).token;
        try {
            if (!approvedBase || !approvedHead) return { state: 'invalid', error: 'approved_base and approved_head are required.' };
            if (!key) throw new PullError('no_key', 'No Overleaf token is saved and OVERLEAF_GIT_KEY is not set.');
            if (!pg.hasRepo(cfg)) return { state: 'error', error: 'There is no Papers-Hub clone yet.' };
            const why = await freshen(cfg, slug, db, remoteUrl);
            if (!why.pulled) return why;
            return await pg.locked(cfg, async () => {
                const blocked = await blocker(cfg);
                if (blocked) return { state: 'blocked', error: blocked };
                const st = saved(db, slug);
                const ctx = await changesOf(cfg, slug);
                if (st.last_overleaf_commit !== approvedBase || ctx.main !== approvedHead) {
                    return { state: 'stale', error: 'Overleaf or the hub changed since the preview; nothing was sent.' };
                }
                const picked = ctx.changes.filter((c) => c.status !== 'deleted' || allowDeletes);
                if (!picked.length) return { state: 'nothing', files: 0 };
                if (picked.length > FILES_MAX) throw new PullError('too_large', `More than ${FILES_MAX} files.`);
                for (const c of picked) {
                    if (c.to) {
                        try { pg.guard(cfg, ctx.base, `paper/${c.path}`); } catch (e) { throw new PullError('bad_path', 'A path is not allowed.'); }
                        if (c.to.size > (c.binary ? FILE_MAX : pg.WRITE_MAX)) throw new PullError('too_large', 'A file is over the size limit.');
                    }
                }
                const zero = '0'.repeat(approvedBase.length);
                const tmpRoot = path.join(cfg.dir, 'overleaf-tmp');
                fs.mkdirSync(tmpRoot, { recursive: true });
                const tmp = fs.mkdtempSync(path.join(tmpRoot, `${slug}-pub-`));
                try {
                    const line = (c, prefix) => (c.to ? `${c.to.mode} ${c.to.sha}\t${prefix}${c.path}` : `0 ${zero}\t${prefix}${c.path}`);
                    const tree = await makeTree(cfg, tmp, approvedBase, picked.map((c) => line(c, '')));
                    const counts = ['added', 'modified', 'deleted'].map((k) => [k, picked.filter((c) => c.status === k).length]).filter(([, n]) => n);
                    const summary = `${counts.map(([k, n]) => `${n} ${k}`).join(', ')}`;
                    const commit = (await local(cfg, ['commit-tree', tree, '-p', approvedBase, '-m', `Hub: ${summary}`], { env: publishIdentity })).trim();
                    const branch = st.remote_branch || 'master';
                    try {
                        await remoteGit(['push', '--quiet', remoteUrl || `${BASE_URL}${target(db, slug).id}`, `${commit}:refs/heads/${branch}`], key, CLONE_TIMEOUT_MS, 'push_failed', cfg.repo);
                    } catch (e) {
                        if (/rejected|non-fast-forward|fetch first/i.test(e.message)) return { state: 'rejected', error: 'Overleaf has newer changes; pull and preview again. Nothing was changed.' };
                        throw e;
                    }
                    // Advance the mirror to the commit Overleaf now holds (same tree it would get from the next pull).
                    const mref = `refs/heads/${branchName(slug)}`;
                    const old = await revOf(cfg, mref);
                    const mtree = await makeTree(cfg, tmp, old, picked.map((c) => line(c, `${ctx.base.rel}/paper/`)));
                    const made = await commitTree(cfg, mtree, [old], `${MIRROR_PREFIX} ${slug} at ${commit}`);
                    await local(cfg, ['update-ref', mref, made, old]);
                    // Main takes the new mirror commit as a parent (same tree), so later hub edits and deletions are measured from it, not undone by the next pull.
                    const join = (await local(cfg, ['commit-tree', `${ctx.main}^{tree}`, '-p', ctx.main, '-p', made, '-m', `Hub published to Overleaf: ${slug}`], { env: publishIdentity })).trim();
                    await local(cfg, ['merge', '--ff-only', '--quiet', join]);
                    pg.afterCommit(cfg);
                    autoClear(db, slug); // any publish, manual or automatic, ends a stopped automatic one
                    save(db, slug, { published_at: new Date().toISOString(), published_commit: commit, published_pending: false, last_overleaf_commit: commit });
                    safeLog(log, `Published to Overleaf (${slug}): ${summary}.`);
                    return { state: 'published', commit, files: picked.length, summary };
                } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
            });
        } catch (e) {
            return { state: 'error', error: redact(`${e.code || 'error'}: ${e.message}`, key).slice(0, 300) };
        }
    })();
}

/* ---------- automatic publish ---------- */

const AUTO_FILES_MAX = 10;
const AUTO_LINES_MAX = 500;
const AUTO_ATTEMPTS = 3; // transient errors only; every other failure stops at once
const AUTO_RETRY_MS = 3 * 60 * 1000;

// The plain words for a stopped automatic publish. Never error text.
function autoReason(a) {
    if (a.state === 'needs_approval') return a.reason === 'deletes' ? 'deletes need approval' : 'change too large';
    if (a.state === 'conflicts') return 'conflicts';
    if (a.state === 'rejected' || a.state === 'stale') return 'Overleaf rejected or changed';
    return 'error';
}

const autoAlert = (db, slug) => (pushMode(db, slug) === 'automatic' && saved(db, slug).auto_alert) || null;

// Forgets the last automatic result, its hold and its alert (a publish, or Resume).
function autoClear(db, slug) {
    if (!rowProject(db, slug).found) return;
    const had = saved(db, slug).auto_alert;
    save(db, slug, { last_auto: null, auto_hold: null, auto_alert: null });
    if (had) notify();
}

// Saves one automatic result. An error is retried until the third attempt on the same paper/ tree; any other failure is final.
// The alert stays until something succeeds or is resumed, and webhooks are poked only when it appears or clears.
function autoRecord(db, slug, out, tree, now) {
    const before = saved(db, slug);
    const prev = before.last_auto;
    const attempts = out.state === 'error' && prev && prev.state === 'error' && prev.tree === tree ? (prev.attempts || 1) + 1 : 1;
    const quiet = ['published', 'nothing', 'not_automatic'].includes(out.state);
    const stopped = !quiet && (out.state !== 'error' || attempts >= AUTO_ATTEMPTS);
    const last = { state: out.state, reason: out.reason || null, at: new Date(now).toISOString(), attempts, stopped, tree };
    let alert = before.auto_alert || null;
    if (stopped) alert = autoReason(last);
    else if (out.state === 'published' || out.state === 'nothing') alert = null;
    save(db, slug, { last_auto: last, auto_alert: alert });
    if (!!alert !== !!before.auto_alert) notify();
}

function pushMode(db, slug) {
    const row = db.prepare('SELECT overleaf FROM papers WHERE slug = ?').get(slug);
    try { return (row && JSON.parse(row.overleaf).push_mode) || null; } catch (e) { return null; }
}

// Added plus removed lines of the text files that differ between the mirror and the previewed head.
async function changedLines(cfg, slug, head, files) {
    const rel = `${pg.paperDir(cfg, slug).rel}/paper/`;
    const text = new Set(files.filter((f) => !f.binary).map((f) => `${rel}${f.path}`));
    // --text: a .gitattributes entry must not hide lines from the limit.
    const out = await local(cfg, ['diff', '--numstat', '-z', '--text', '--no-renames', '--no-textconv', '--no-ext-diff', `refs/heads/${branchName(slug)}`, head, '--', rel]);
    return out.split('\0').reduce((sum, row) => {
        const [added, removed, ...name] = row.split('\t');
        return text.has(name.join('\t')) ? sum + (Number(added) || 0) + (Number(removed) || 0) : sum;
    }, 0);
}

// One preview, the limits, then publish exactly what was previewed. Never allows deletes.
async function autoAttempt(cfg, slug, { db, log, remoteUrl, beforePublish }) {
    const p = await publishPreview(cfg, slug, { db, remoteUrl });
    if (p.state === 'nothing') return { state: 'nothing' };
    if (p.state !== 'ready') return { state: p.state, reason: p.error };
    const files = p.files.length;
    if (p.deletions) return { state: 'needs_approval', reason: 'deletes', files };
    if (files > AUTO_FILES_MAX) return { state: 'needs_approval', reason: 'too_large', files };
    const lines = await changedLines(cfg, slug, p.head, p.files);
    if (lines > AUTO_LINES_MAX) return { state: 'needs_approval', reason: 'too_large', files, lines };
    if (beforePublish) await beforePublish();
    const r = await publish(cfg, slug, { db, remoteUrl, log, approvedBase: p.base, approvedHead: p.head });
    if (r.state === 'published') return { state: 'published', commit: r.commit, files: r.files, lines };
    if (r.state === 'nothing') return { state: 'nothing' };
    return { state: r.state, reason: r.error };
}

// The shared checks of every publish nobody previewed (MCP publish_now, the timer). beforePublish is for tests.
async function autoPublish(cfg, slug, { db, actor = 'system', log, now = Date.now(), remoteUrl, beforePublish } = {}) {
    let out;
    try {
        if (pushMode(db, slug) !== 'automatic') {
            out = { state: 'not_automatic' };
        } else {
            const opts = { db, log, remoteUrl, beforePublish };
            out = await autoAttempt(cfg, slug, opts);
            if (out.state === 'stale') out = await autoAttempt(cfg, slug, opts); // Overleaf moved: once more, then give up
        }
    } catch (e) {
        out = { state: 'error', reason: redact(`${e.code || 'error'}: ${e.message}`).slice(0, 300) };
    }
    if (rowProject(db, slug).found) {
        let tree = null;
        try { tree = await revOf(cfg, `refs/heads/main:papers/${slug}/paper`); } catch (e) { /* no clone */ }
        autoRecord(db, slug, out, tree, now);
        safeLog(() => audit.record(db, actor, 'papers_overleaf_auto_publish', { slug, state: out.state, files: out.files || 0 }));
    }
    return out;
}

// For the auto-publish timer. editedAt (ms) and head describe the newest commit on main that touches paper/ and is neither an
// Overleaf pull/merge nor a publish; tree is main's paper/ as it is now. hold is the tree the timer last gave up on.
async function autoStatus(cfg, slug, { db } = {}) {
    if (pushMode(db, slug) !== 'automatic' || target(db, slug).skip) return null;
    const s = await state(cfg, slug, { db });
    if (!s.branch || !s.published_pending) return null;
    const rel = `papers/${slug}/paper`;
    const log = await local(cfg, ['log', '--format=%H%x09%ct%x09%an <%ae>', 'refs/heads/main', '--', rel, `:(exclude,glob)${rel}/**/CLAUDE.md`]);
    const ours = [`${AUTHOR_NAME} <${AUTHOR_EMAIL}>`, `${HUB_NAME} <${HUB_EMAIL}>`];
    const row = log.split('\n').map((l) => l.split('\t')).find((r) => r[2] && !ours.includes(r[2]));
    if (!row) return null;
    const tree = await revOf(cfg, `refs/heads/main:${rel}`);
    const { auto_hold: hold, last_auto: last } = saved(db, slug);
    // retryAt: when an unfinished error on this very tree may be tried again.
    const retryAt = last && last.state === 'error' && !last.stopped && last.tree === tree ? Date.parse(last.at) + AUTO_RETRY_MS : null;
    return { head: row[0], editedAt: Number(row[1]) * 1000, tree, hold: hold || null, retryAt };
}

const autoHold = (db, slug, tree) => { if (rowProject(db, slug).found) save(db, slug, { auto_hold: tree || null }); };

async function state(cfg, slug, { db } = {}) {
    const t = target(db, slug);
    const s = saved(db, slug);
    const out = { slug, enabled: !t.skip, reason: t.skip || null, status: s.status, last_pull_at: s.last_pull_at, last_overleaf_commit: s.last_overleaf_commit, branch: null, ahead: null, behind: null, last_error: s.last_error && redact(s.last_error), conflicts: conflictsOf(db, slug), published_pending: !!s.published_pending, published_at: s.published_at || null, published_commit: s.published_commit || null };
    if (!t.skip) Object.assign(out, require('./papersOverleafAuto').info(db, slug));
    const a = s.last_auto;
    out.last_auto = a ? { state: a.state, reason: a.reason && redact(a.reason), at: a.at, attempts: a.attempts || 1, stopped: !!a.stopped } : null;
    // No git for a slug that is not a paper.
    if (t.skip === 'no_paper' || !pg.hasRepo(cfg) || !(await revOf(cfg, `refs/heads/${branchName(slug)}`))) return out;
    out.branch = branchName(slug);
    const r = await pg.git({ ...cfg, token: null }, ['rev-list', '--left-right', '--count', `refs/heads/main...refs/heads/${out.branch}`]);
    if (r.code === 0) [out.behind, out.ahead] = r.stdout.trim().split(/\s+/).map(Number);
    // "Not yet published" is what the files say, not a flag: main's paper/ differs from what Overleaf last had (the mirror).
    // CLAUDE.md is never sent, so it never counts.
    const d = await pg.git({ ...cfg, token: null }, ['diff', '--name-only', '--no-renames', `refs/heads/${out.branch}`, 'refs/heads/main', '--', `papers/${slug}/paper`]);
    if (d.code === 0) out.published_pending = d.stdout.split('\n').some((f) => f && f.split('/').pop() !== 'CLAUDE.md');
    return out;
}

module.exports = { autoAlert, autoClear, autoStatus, autoHold, autoPublish, notify, resetNotifyForTests, publishPreview, publish, DEFAULT_ALLOWED_IDS, target, pull, state, dismiss, conflictDetail, resolve, prune, pruneAll, DETAIL_MAX, conflictsOf, redact, branchName, rowProject, testAccess, parseProjectId, setLink };
