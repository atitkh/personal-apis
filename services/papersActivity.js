'use strict';
// One time-ordered feed of everything that happened to a paper: git commits (paper/ and context/, with the files they touched),
// edits to the paper record (revisions) and the paper's dated log. Read only. Git trouble leaves the other two sources working.
const pg = require('./papersGit');
const papers = require('./papers');

const LIMIT_DEFAULT = 50;
const LIMIT_MAX = 200;
const FILES_SHOWN = 8;
const areaOf = (f) => (f.startsWith('paper/') ? 'paper' : f.startsWith('context/') ? 'context' : 'other');

async function gitEntries(cfg, slug, n) {
    return pg.locked(cfg, async () => {
        await pg.precheck(cfg);
        const base = pg.paperDir(cfg, slug);
        const r = await pg.git(cfg, ['log', `-n${n}`, '--name-only', '--format=%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%s', '--', base.rel]);
        return r.stdout.split('\x1e').filter((b) => b.trim()).map((block) => {
            const [head, ...rest] = block.split('\n');
            const [sha, short, author, at, subject] = head.split('\x1f');
            const all = rest.map((f) => f.trim()).filter(Boolean).map((f) => (f.startsWith(`${base.rel}/`) ? f.slice(base.rel.length + 1) : f));
            return {
                kind: 'files', at, actor: author, text: (subject || '').slice(0, 300), sha, short,
                areas: [...new Set(all.map(areaOf))].sort(),
                file_count: all.length, files: all.slice(0, FILES_SHOWN),
            };
        });
    });
}

async function feed(db, cfg, ref, { limit } = {}) {
    const row = papers.need(db, ref);
    const n = Math.min(Math.max(parseInt(limit, 10) || LIMIT_DEFAULT, 1), LIMIT_MAX);
    const out = [];
    const warnings = [];
    try { out.push(...await gitEntries(cfg, row.slug, n)); } catch (e) { warnings.push(`File history is unavailable: ${e.message}`); }
    for (const r of papers.history(db, row.slug).slice(0, n)) {
        out.push({ kind: 'record', at: r.at, actor: r.actor, text: r.note || `Record changed (${r.source || 'edit'})`, rev: r.rev });
    }
    for (const e of papers.logList(db, row.slug, { limit: n }).entries) {
        out.push({ kind: 'log', at: e.at, actor: e.actor, text: e.text.length > 500 ? `${e.text.slice(0, 500)}…` : e.text, type: e.type, entry_id: e.id });
    }
    out.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
    const counts = out.reduce((c, e) => ({ ...c, [e.kind]: (c[e.kind] || 0) + 1 }), {});
    return { slug: row.slug, entries: out.slice(0, n), counts, ...(warnings.length ? { warnings } : {}) };
}

module.exports = { feed, LIMIT_DEFAULT, LIMIT_MAX };
