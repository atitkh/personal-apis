// Points the portfolio's records at the hub's own copies of their pictures and animations (portfolio-media-import.js --copy
// stores them first), or back at the original addresses.
//   node scripts/portfolio-media-links.js                dry run: what would change
//   node scripts/portfolio-media-links.js --apply        changes the project records (one new revision each)
//   node scripts/portfolio-media-links.js --back [--apply]   the way back
// The highlights live in routes/portfolio/atit/atit.json, a git-tracked file: --file writes them too. Only the highlights'
// own lines change there: the file's old copies of projects are the fallback for a broken database and keep the outside addresses.
const fs = require('fs');
const db = require('../db');
const projects = require('../services/projects');
const projection = require('../services/portfolioProjection');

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

const pairsOf = (conn, back) => conn.prepare('SELECT source_url, name FROM portfolio_media WHERE site = 0').all()
    .map((r) => (back ? [BASE + r.name, r.source_url] : [r.source_url, BASE + r.name]));

function switchProjects(conn, { back = false, apply = false, actor = 'portfolio-media-links' } = {}) {
    const swap = replacer(pairsOf(conn, back));
    const out = [];
    conn.transaction(() => {
        for (const p of conn.prepare('SELECT id, slug, image, video, links, extras, page_md FROM projects').all()) {
            const input = {};
            for (const k of ['image', 'video', 'links', 'extras', 'page_md']) {
                if (typeof p[k] !== 'string') continue;
                const t = swap(p[k]);
                if (t !== p[k]) input[k] = k === 'links' || k === 'extras' ? JSON.parse(t) : t;
            }
            const fields = Object.keys(input);
            if (!fields.length) continue;
            if (apply) projects.update(conn, p.slug, { ...input, note: back ? 'Media links back to the original addresses' : 'Media served by the hub' }, actor, { admin: true });
            out.push({ slug: p.slug, fields });
        }
    })();
    return out;
}

// The file's text with the highlights' addresses replaced, entry by entry; everything else stays byte for byte.
function switchFile(conn, text, back = false) {
    const swap = replacer(pairsOf(conn, back));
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

module.exports = { replacer, switchProjects, switchFile, BASE };

if (require.main === module) {
    const has = (a) => process.argv.includes(a);
    const conn = db.get();
    const opts = { back: has('--back'), apply: has('--apply') };
    const done = switchProjects(conn, opts);
    for (const p of done) console.log(`${p.slug}: ${p.fields.join(', ')}`);
    const before = fs.readFileSync(projection.ATIT_JSON, 'utf8');
    const after = switchFile(conn, before, opts.back);
    console.log(`${done.length} projects; highlights file ${before === after ? 'unchanged' : 'differs'}`);
    if (opts.apply && has('--file') && before !== after) fs.writeFileSync(projection.ATIT_JSON, after);
    if (!opts.apply) console.log('Dry run: nothing was written.');
}
