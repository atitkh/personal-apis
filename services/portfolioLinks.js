// Rewrites the addresses of portfolio media in the records that use them: the projects, the portfolio entries, and the highlights in atit.json
// (only the highlights' own lines: the file's old copies of projects are the fallback for a broken database).
const fs = require('fs');
const projects = require('./projects');
const entries = require('./portfolioEntries');
const projection = require('./portfolioProjection');
const { writeAtomic } = require('./assetStore');

const BASE = 'https://api.atitkharel.com.np/portfolio/atit/media/';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// text -> text with every known address replaced. An address only matches whole, never as the start of a longer one.
function replacer(pairs) {
    const to = new Map(pairs);
    if (!to.size) return (t) => t;
    const any = [...to.keys()].sort((a, b) => b.length - a.length).map(esc).join('|');
    const re = new RegExp(`(?:${any})(?![\\w/?&=%.#-]*[\\w/=%-])`, 'g');
    return (t) => t.replace(re, (m) => to.get(m));
}

const pairsOf = (conn, back) => conn.prepare('SELECT source_url, name FROM portfolio_media WHERE site = 0 AND source_url LIKE \'http%\'').all()
    .map((r) => (back ? [BASE + r.name, r.source_url] : [r.source_url, BASE + r.name]));

// pairs: [from, to] addresses. Answers the projects and portfolio entries that hold one of them, changed only with apply (one new revision each).
function rewriteProjects(conn, pairs, { apply = false, actor, note } = {}) {
    const swap = replacer(pairs);
    const out = [];
    conn.transaction(() => {
        for (const p of conn.prepare('SELECT id, slug, image, video, links, extras, page_md FROM projects UNION ALL SELECT id, NULL, image, video, links, extras, page_md FROM portfolio_entries').all()) {
            const input = {};
            for (const k of ['image', 'video', 'links', 'extras', 'page_md']) {
                if (typeof p[k] !== 'string') continue;
                const t = swap(p[k]);
                if (t !== p[k]) input[k] = k === 'links' || k === 'extras' ? JSON.parse(t) : t;
            }
            const fields = Object.keys(input);
            if (!fields.length) continue;
            if (apply && p.slug) projects.update(conn, p.slug, { ...input, note }, actor, { admin: true });
            else if (apply) entries.update(conn, p.id, { ...input, note }, actor);
            out.push(p.slug ? { slug: p.slug, fields } : { entry: p.id, fields });
        }
    })();
    return out;
}

// The file's text with the highlights' addresses replaced, entry by entry; everything else stays byte for byte.
function rewriteFile(conn, text, pairs) {
    const swap = replacer(pairs);
    const ids = new Set(projection.build(conn).highlights.map((e) => String(e.id)));
    const starts = [...text.matchAll(/"id"\s*:\s*(\d+)/g)];
    let out = text.slice(0, starts.length ? starts[0].index : text.length);
    starts.forEach((m, i) => {
        const part = text.slice(m.index, i + 1 < starts.length ? starts[i + 1].index : text.length);
        out += ids.has(m[1]) ? swap(part) : part;
    });
    JSON.parse(out);
    return out;
}

// Projects and highlights in one go: { projects, highlights } counts of what changed.
function rewriteAll(conn, pairs, { actor, note }) {
    const before = fs.readFileSync(projection.ATIT_JSON, 'utf8');
    const after = rewriteFile(conn, before, pairs);
    const done = rewriteProjects(conn, pairs, { apply: true, actor, note });
    if (after !== before) writeAtomic(projection.ATIT_JSON, after);
    return { projects: done.length, highlights: after !== before };
}

module.exports = { BASE, pairsOf, replacer, rewriteProjects, rewriteFile, rewriteAll };
