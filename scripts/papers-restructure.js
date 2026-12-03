#!/usr/bin/env node
// Moves the Papers-Hub tree into the hub layout: papers/<slug>/paper and papers/<slug>/context, shared material under _shared/.
// Dry run by default (prints the plan, writes nothing). --apply works on a branch called hub-layout (created from the current
// branch, never main/master, never pushed) and makes one commit there; review it, then merge it yourself.
//   node scripts/papers-restructure.js --repo /papers/repo            (dry run)
//   node scripts/papers-restructure.js --repo /papers/repo --apply
// Options: --repo <dir> (default /papers/repo), --apply, --json (plan as JSON), --verbose (one line per move).
// The root CLAUDE.md and .claude/ stay where they are (VS Code keeps working); the skills are also copied to _shared/skills.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BRANCH = 'hub-layout';
const PAPERS = [
    { slug: 'sentineltwin', from: 'CCI/CIE' },
    { slug: 'qterra', from: 'Quantum/QTerra' },
    { slug: 'masters-thesis', from: 'Thesis/Masters' },
    { slug: 'locxr-2026', from: 'DataEcho/LocXR 2026' },
    { slug: 'asyncvr-socialdev', from: 'AsyncVR/SocialDev' },
    { slug: 'chi-2027-dominant-hand', from: 'CHI/2027/DominantHand' },
];
const IDENTITY = ['-c', 'user.name=Papers hub', '-c', 'user.email=papers@papers.hub.invalid'];

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const value = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const repo = path.resolve(value('--repo') || '/papers/repo');

const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trimEnd();
const tracked = (dir) => (git('ls-files', '-z', '--', dir).split('\0').filter(Boolean));
const exists = (rel) => fs.existsSync(path.join(repo, rel));

// Where an entry that sits directly in an old paper folder goes.
function target(slug, entry) {
    const base = `papers/${slug}`;
    if (entry === 'paper') return `${base}/paper`;
    if (entry === 'CLAUDE.md') return `${base}/context/INSTRUCTIONS.md`;
    if (entry === 'outline.md') return `${base}/context/outline.md`;
    if (entry === 'docs') return `${base}/context/docs`;
    return `${base}/context/${entry}`;
}

function plan() {
    const out = [];
    for (const p of PAPERS) {
        const entry = { slug: p.slug, from: p.from, moves: [], files: 0, state: 'todo' };
        const files = exists(p.from) ? tracked(p.from) : [];
        if (!files.length) {
            entry.state = exists(`papers/${p.slug}`) ? 'already-done' : 'missing';
            out.push(entry);
            continue;
        }
        entry.files = files.length;
        const tops = new Map();
        for (const f of files) {
            const top = f.slice(p.from.length + 1).split('/')[0];
            tops.set(top, (tops.get(top) || 0) + 1);
        }
        for (const [top, n] of [...tops].sort()) entry.moves.push({ from: `${p.from}/${top}`, to: target(p.slug, top), files: n });
        out.push(entry);
    }
    return out;
}

const pointer = (slug) => `# ${slug}\n\nThis folder is one paper in the hub layout.\n\n- Read \`context/INSTRUCTIONS.md\` first (what the paper is, how it is written, what to avoid).\n- \`paper/\` holds the LaTeX project (the part Overleaf sees). \`context/\` stays out of Overleaf: INSTRUCTIONS.md, outline.md, claims.md, docs/ (see docs/INDEX.md), notes/.\n- Shared skills and phrase bank live in \`../../_shared/\`.\n`;
const CLAIMS = '# Claims\n\nOne line per claim the paper makes, with where the evidence is (figure, table, section, source). Empty for now.\n';
const DOCS_INDEX = '# Docs index\n\nList each file in this folder with one line on what it is. Empty for now.\n';
const SHARED_README = '# Shared across papers\n\n- `skills/` is a copy of `.claude/skills` (the originals stay there for VS Code). Edit the originals, then refresh this copy.\n- Put the phrase bank and related-work threads here when they exist.\n';

function put(rel, text) {
    const abs = path.join(repo, rel);
    if (fs.existsSync(abs)) return false;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    git('add', '--', rel);
    return true;
}

// git mv leaves empty folders behind; remove the old folder and its empty parents (only if truly empty).
function pruneEmpty(rel) {
    let dir = rel;
    while (dir && dir !== '.') {
        const abs = path.join(repo, dir);
        try { if (fs.readdirSync(abs).length) return; fs.rmdirSync(abs); } catch (e) { return; }
        dir = path.dirname(dir);
    }
}

function apply(steps) {
    const current = git('rev-parse', '--abbrev-ref', 'HEAD');
    if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('The working tree has uncommitted changes; commit or stash them first.');
    if (current !== BRANCH) {
        if (git('branch', '--list', BRANCH)) throw new Error(`Branch ${BRANCH} already exists; check it out (or delete it) first.`);
        git('checkout', '-q', '-b', BRANCH);
    }
    if (git('rev-parse', '--abbrev-ref', 'HEAD') !== BRANCH) throw new Error(`Not on ${BRANCH}; refusing to write.`);
    let moved = 0;
    const done = [];
    for (const s of steps) {
        if (s.state !== 'todo') continue;
        for (const m of s.moves) {
            fs.mkdirSync(path.dirname(path.join(repo, m.to)), { recursive: true });
            git('mv', '--', m.from, m.to);
            moved += m.files;
        }
        pruneEmpty(s.from);
        const b = `papers/${s.slug}`;
        put(`${b}/CLAUDE.md`, pointer(s.slug));
        put(`${b}/context/claims.md`, CLAIMS);
        put(`${b}/context/docs/INDEX.md`, DOCS_INDEX);
        put(`${b}/context/notes/.gitkeep`, '');
        done.push(s);
    }
    // Shared skills: copied, the originals stay for VS Code.
    if (exists('.claude/skills') && !exists('_shared/skills')) {
        fs.cpSync(path.join(repo, '.claude/skills'), path.join(repo, '_shared/skills'), { recursive: true });
        git('add', '--', '_shared/skills');
    }
    put('_shared/README.md', SHARED_README);
    // The Overleaf mapping: every entry's path becomes papers/<slug>/paper.
    const mapFile = path.join(repo, 'overleaf-projects.json');
    let mapped = 0;
    if (fs.existsSync(mapFile)) {
        const cfg = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
        for (const p of cfg.projects || []) {
            const hit = PAPERS.find((x) => p.path === `${x.from}/paper`);
            if (hit) { p.path = `papers/${hit.slug}/paper`; mapped++; }
        }
        const note = 'Paths moved to papers/<slug>/paper by scripts/papers-restructure.js (branch hub-layout). The sync still reads these paths; only the paper/ part is owned by Overleaf, context/ next to it is not.';
        const ordered = {};
        for (const k of Object.keys(cfg)) { ordered[k] = cfg[k]; if (k === '_comment') ordered._layout_note = note; }
        if (!ordered._layout_note) ordered._layout_note = note;
        fs.writeFileSync(mapFile, JSON.stringify(ordered, null, 2) + '\n');
        git('add', '--', 'overleaf-projects.json');
    }
    if (!git('status', '--porcelain', '--untracked-files=no')) return { moved, mapped, committed: false };
    git(...IDENTITY, 'commit', '-q', '-m', `Papers layout: papers/<slug>/paper and context, _shared skills copy, Overleaf mapping paths (${done.length} papers)`);
    return { moved, mapped, committed: true, commit: git('rev-parse', '--short', 'HEAD'), branch: BRANCH };
}

try {
    if (!fs.existsSync(path.join(repo, '.git'))) throw new Error(`${repo} is not a git working clone.`);
    const steps = plan();
    const applying = flag('--apply');
    const result = applying ? apply(steps) : null;
    if (flag('--json')) console.log(JSON.stringify({ repo, dry_run: !applying, steps, result }, null, 2));
    else {
        console.log(`${applying ? 'APPLIED' : 'DRY RUN'} in ${repo}`);
        for (const s of steps) {
            console.log(`${s.slug}\t${s.state}\t${s.from} -> papers/${s.slug}\t${s.files} files`);
            if (flag('--verbose')) for (const m of s.moves) console.log(`  ${m.from} -> ${m.to} (${m.files})`);
        }
        if (result) console.log(JSON.stringify(result));
        else console.log(`Nothing written. Run with --apply to create branch ${BRANCH} and commit there.`);
    }
} catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
}
