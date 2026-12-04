'use strict';
// Read-only change views of a paper folder: which files differ from the Overleaf mirror (overleaf-pull/<slug>) or from a commit, and the
// unified diff of one text file. Refs are validated (hex sha that touches the paper, or a branch built from a checked slug) so no
// user text reaches git as an option.

const fs = require('fs');
const path = require('path');
const pg = require('./papersGit');
const ol = require('./papersOverleaf');

const FILES_MAX = 300;
const DIFF_MAX = 200 * 1024;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbd53f9';
const HEX = /^[0-9a-f]{7,40}$/i;
const bad = (code, message, status = 400) => new pg.PaperGitError(status, code, message);

const branchOf = (slug) => ol.branchName(slug);
async function branchExists(cfg, slug) {
    return (await pg.git(cfg, ['rev-parse', '--verify', '--quiet', `refs/heads/${branchOf(slug)}^{commit}`])).code === 0;
}

// Turns `against` into { kind, label, ref, a, b, pathspec }: git compares a with b (b null = the working tree), limited to pathspec.
async function resolveAgainst(cfg, db, slug, base, against) {
    const spec = String(against == null || against === '' ? 'last' : against);
    if (spec === 'unpublished') {
        if (!db || !ol.rowProject(db, slug).id || !(await branchExists(cfg, slug))) throw bad('no_mirror', 'This paper has no Overleaf mirror to compare with (it is not linked, or nothing has been pulled yet).');
        const head = (await pg.git(cfg, ['rev-parse', '--short=12', branchOf(slug)])).stdout.trim();
        return { kind: 'unpublished', label: 'Not yet published to Overleaf', ref: branchOf(slug), refShort: head, a: branchOf(slug), b: 'HEAD', pathspec: `${base.rel}/paper` };
    }
    if (spec.startsWith('commit:')) {
        const sha = spec.slice(7);
        if (!HEX.test(sha)) throw bad('bad_commit', 'against=commit:<sha> needs a commit hash from the commits list (7 to 40 hex digits).');
        const full = (await pg.git(cfg, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`])).stdout.trim();
        if (!full) throw bad('no_commit', `There is no commit ${sha.slice(0, 12)}.`, 404);
        const touched = (await pg.git(cfg, ['diff-tree', '--no-commit-id', '--root', '-r', '--name-only', full, '--', base.rel])).stdout.trim();
        if (!touched) throw bad('bad_commit', `Commit ${sha.slice(0, 12)} did not change this paper.`);
        const info = (await pg.git(cfg, ['log', '-1', '--format=%an\x1f%s', full])).stdout.trim().split('\x1f');
        return { kind: 'commit', label: `Since ${full.slice(0, 7)} (${info[0] || 'unknown'}): ${(info[1] || '').slice(0, 80)}`, ref: full.slice(0, 12), a: full, b: null, pathspec: base.rel };
    }
    if (spec === 'last') {
        const last = (await pg.git(cfg, ['log', '-1', '--format=%H', '--', base.rel])).stdout.trim();
        if (!last) throw bad('not_found', 'No commit has touched this paper yet.', 404);
        const hasParent = (await pg.git(cfg, ['rev-parse', '--verify', '--quiet', `${last}^`])).code === 0;
        return { kind: 'last', label: 'Last change', ref: last.slice(0, 12), a: hasParent ? `${last}^` : EMPTY_TREE, b: last, pathspec: base.rel };
    }
    throw bad('bad_against', 'against is unpublished, commit:<sha> or last.');
}

const diffArgs = (s, flags, pathspec) => ['diff', '--no-color', '--no-ext-diff', '--no-renames', ...flags, s.a, ...(s.b ? [s.b] : []), '--', pathspec];
const rel = (base, p) => (p.startsWith(`${base.rel}/`) ? p.slice(base.rel.length + 1) : p);
const STATUS = { A: 'added', M: 'modified', D: 'deleted', T: 'modified' };

async function sizeOf(cfg, s, repoPath, status) {
    try {
        if (status === 'deleted') return parseInt((await pg.git(cfg, ['cat-file', '-s', `${s.a}:${repoPath}`])).stdout, 10) || 0;
        if (!s.b) return fs.statSync(path.join(cfg.repo, repoPath)).size;
        return parseInt((await pg.git(cfg, ['cat-file', '-s', `${s.b}:${repoPath}`])).stdout, 10) || 0;
    } catch (e) { return 0; }
}

function changes(cfg, db, slug, { against } = {}) {
    return pg.locked(cfg, async () => {
        await pg.precheck(cfg);
        const base = pg.paperDir(cfg, slug);
        const s = await resolveAgainst(cfg, db, slug, base, against);
        const ns = await pg.git(cfg, diffArgs(s, ['--name-status'], s.pathspec));
        const nu = await pg.git(cfg, diffArgs(s, ['--numstat'], s.pathspec));
        if (ns.code !== 0) throw bad('diff_failed', 'git could not compare these versions.', 500);
        const counts = new Map();
        for (const l of nu.stdout.split('\n').filter(Boolean)) { const [a, d, ...p] = l.split('\t'); counts.set(p.join('\t'), { a, d }); }
        const rows = ns.stdout.split('\n').filter(Boolean).map((l) => { const [st, ...p] = l.split('\t'); return { st: st[0], p: p.join('\t') }; });
        const truncated = rows.length > FILES_MAX;
        const files = [];
        for (const r of rows.slice(0, FILES_MAX)) {
            const status = STATUS[r.st] || 'modified';
            const c = counts.get(r.p) || { a: '0', d: '0' };
            const binary = c.a === '-' || pg.isBinaryName(r.p);
            const log = (await pg.git(cfg, ['log', '-1', '--format=%an\x1f%aI', '--', r.p])).stdout.trim().split('\x1f');
            files.push({
                path: rel(base, r.p), status, binary, size: await sizeOf(cfg, s, r.p, status),
                additions: binary ? 0 : parseInt(c.a, 10) || 0, deletions: binary ? 0 : parseInt(c.d, 10) || 0,
                last_author: log[0] || null, last_at: log[1] || null,
            });
        }
        files.sort((x, y) => x.path.localeCompare(y.path));
        return { against: { kind: s.kind, label: s.label, ref: s.ref }, files, truncated };
    });
}

function diff(cfg, db, slug, { against, path: sub } = {}) {
    return pg.locked(cfg, async () => {
        await pg.precheck(cfg);
        const base = pg.paperDir(cfg, slug);
        const g = pg.guard(cfg, base, sub);
        const s = await resolveAgainst(cfg, db, slug, base, against);
        const ns = await pg.git(cfg, diffArgs(s, ['--name-status'], g.rel));
        const line = ns.stdout.split('\n').filter(Boolean)[0];
        if (!line) return { path: g.sub, status: 'unchanged', diff: '', truncated: false };
        const status = STATUS[line[0]] || 'modified';
        const nu = (await pg.git(cfg, diffArgs(s, ['--numstat'], g.rel))).stdout.split('\n')[0] || '';
        if (nu.startsWith('-\t-\t') || pg.isBinaryName(g.rel)) return { path: g.sub, status, binary: true, size: await sizeOf(cfg, s, g.rel, status) };
        const r = await pg.git(cfg, diffArgs(s, ['-U3'], g.rel), { maxOut: DIFF_MAX * 2 });
        let text = r.stdout;
        const truncated = text.length > DIFF_MAX;
        if (truncated) text = text.slice(0, DIFF_MAX);
        return { path: g.sub, status, diff: text, truncated };
    });
}

function commits(cfg, slug, { limit = 30 } = {}) {
    return pg.locked(cfg, async () => {
        await pg.precheck(cfg);
        const base = pg.paperDir(cfg, slug);
        const n = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
        const r = await pg.git(cfg, ['log', `-n${n}`, '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s', '--', base.rel]);
        return { commits: r.stdout.split('\n').filter(Boolean).map((l) => { const [sha, short, author, at, subject] = l.split('\x1f'); return { sha, short, author, at, subject: (subject || '').slice(0, 200) }; }) };
    });
}

module.exports = { changes, diff, commits, FILES_MAX, DIFF_MAX };
