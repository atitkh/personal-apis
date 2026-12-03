// A temp Papers-Hub for tests: a bare "remote", a seed clone that pushes the papers/<slug>/ layout, and the hub's PAPERS_DIR with its own
// clone at <dir>/repo. Everything lives under one temp folder; nothing touches a real repo or Gitea.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const G = (cwd, ...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_AUTHOR_NAME: 'seed', GIT_AUTHOR_EMAIL: 'seed@example.invalid', GIT_COMMITTER_NAME: 'seed', GIT_COMMITTER_EMAIL: 'seed@example.invalid', GIT_CONFIG_NOSYSTEM: '1' },
});

const TEX = '\\documentclass{article}\n\\begin{document}\nHello world, this is the intro.\nSecond line about citations \\cite{smith2020}.\n\\end{document}\n';

function put(root, rel, content) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
}

// Returns { root, remote, seed, dir (PAPERS_DIR), repo, commit(file, text, msg) (a commit in the seed pushed to the remote), cleanup() }.
function makeHub({ clone = true } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'papers-hub-'));
    const remote = path.join(root, 'remote.git');
    const seed = path.join(root, 'seed');
    const dir = path.join(root, 'papers');
    G(root, 'init', '--bare', '--quiet', '-b', 'main', remote);
    G(root, 'clone', '--quiet', remote, seed);
    G(seed, 'checkout', '-q', '-b', 'main');
    put(seed, 'papers/demo/paper/main.tex', TEX);
    put(seed, 'papers/demo/paper/refs.bib', '@article{smith2020,\n  title={A},\n  year={2020}\n}\n@article{unused2019,\n  title={B}\n}\n');
    put(seed, 'papers/demo/context/INSTRUCTIONS.md', '# Demo paper\n\nThis paper studies demos.\n');
    put(seed, 'papers/demo/context/outline.md', '# Outline\n\n1. Intro\n');
    put(seed, 'papers/demo/context/claims.md', '# Claims\n');
    put(seed, 'papers/demo/paper/fig.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    put(seed, 'papers/other/paper/main.tex', '\\section{Other}\nOther text.\n');
    put(seed, '_shared/phrases.md', 'phrase bank\n');
    G(seed, 'add', '-A');
    G(seed, 'commit', '-q', '-m', 'seed');
    G(seed, 'push', '-q', 'origin', 'main');
    fs.mkdirSync(dir, { recursive: true });
    if (clone) G(dir, 'clone', '--quiet', remote, 'repo');
    const hub = {
        root, remote, seed, dir, repo: path.join(dir, 'repo'),
        // a commit made elsewhere (VS Code) and pushed to the remote
        commit(file, text, msg = 'elsewhere') {
            G(seed, 'pull', '-q', '--ff-only', 'origin', 'main');
            put(seed, file, text);
            G(seed, 'add', '-A');
            G(seed, 'commit', '-q', '-m', msg);
            G(seed, 'push', '-q', 'origin', 'main');
        },
        git: (...args) => G(hub.repo, ...args),
        remoteGit: (...args) => G(remote, ...args),
        cleanup() { fs.rmSync(root, { recursive: true, force: true }); },
    };
    return hub;
}

module.exports = { makeHub, TEX, G };
