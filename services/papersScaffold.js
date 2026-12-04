// The folder of a paper added in the hub: papers/<slug>/{CLAUDE.md, context/ stubs, paper/}. Only missing files are written
// (nothing is overwritten) and they are one commit in the Papers-Hub clone.

const fs = require('fs');
const path = require('path');
const pg = require('./papersGit');

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

const stubs = (slug, title) => ({
    'CLAUDE.md': `# ${slug}

Layout, editors, tools and sync: see the [root CLAUDE.md](../../CLAUDE.md). \`paper/\` is the Overleaf project; \`context/\` stays out of it. Read \`context/INSTRUCTIONS.md\` (if present) and \`context/outline.md\` first.

- Start: \`papers get_context\` (VS Code: \`git pull\`), check sync state and conflicts, read the recent log and \`git log -8 -- papers/${slug}\`.
- Re-read a file before editing it.
- End: \`papers note\` what changed; update next step, outline and claims.
`,
    'context/INSTRUCTIONS.md': `# ${slug}: instructions

Guidance for agents working on this paper. See [../CLAUDE.md](../CLAUDE.md) for how to work.

PAPER TITLE: ${title}
`,
    'context/claims.md': `# ${slug}: claims\n`,
    'context/outline.md': `# ${slug}: outline\n`,
});

const lstat = (p) => { try { return fs.lstatSync(p); } catch (e) { return null; } };

// Call inside pg.locked. Returns the commit hash, or null when nothing was missing.
async function write(cfg, slug, title) {
    if (!SLUG.test(slug)) return null;
    const rel = path.posix.join('papers', slug);
    for (const dir of ['papers', rel, `${rel}/context`, `${rel}/paper`]) {
        const abs = path.join(cfg.repo, dir);
        const st = lstat(abs);
        if (st && !st.isDirectory()) return null;
        if (!st) fs.mkdirSync(abs);
    }
    const made = [];
    // git keeps no empty folder: paper/ shows up in the repo with the first pulled or written file.
    for (const [name, content] of Object.entries(stubs(slug, title))) {
        try { fs.writeFileSync(path.join(cfg.repo, rel, name), content, { flag: 'wx' }); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
        made.push(`${rel}/${name}`);
    }
    if (!made.length) return null;
    try {
        return await pg.commitPaths(cfg, made, `Add paper folder: ${slug}`, 'admin');
    } catch (e) {
        await pg.revertPaths(cfg, made);
        throw e;
    }
}

// Never rejects: a paper record stays even when its folder cannot be made (the first pull tries again).
function scaffold(cfg, slug, title) {
    return pg.locked(cfg, async () => {
        if (!pg.hasRepo(cfg)) return { state: 'skipped', reason: 'no_repo' };
        try {
            return { state: 'ok', commit: await write(cfg, slug, title) };
        } catch (e) {
            return { state: 'error', error: pg.redact(String(e.message), cfg).slice(0, 200) };
        }
    });
}

module.exports = { scaffold, write };
