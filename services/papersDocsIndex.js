// Keeps papers/<slug>/context/docs/INDEX.md ('- <file> — <description>') and the PDF text copies (<file>.pdf.txt) in step with
// file changes. Called by papersGit inside the change's mutex and commit; only the exact '- <file> —' lines are ever touched.
const fs = require('fs');
const path = require('path');

const DOCS_RE = /^(papers\/[^/]+\/context\/docs)(?:\/(.+))?$/;
const NONE = '(no description)';
const isPdf = (n) => /\.pdf$/i.test(n);
const isCopy = (n) => /\.pdf\.txt$/i.test(n);
const prefix = (n) => `- ${n} — `;

// { dir, name } for a file under a paper's context/docs (INDEX.md itself excluded), else null.
function docOf(rel) {
    const m = DOCS_RE.exec(rel);
    return m && m[2] && m[2] !== 'INDEX.md' ? { dir: m[1], name: m[2] } : null;
}

// The files at a repo path: itself, or everything below a folder.
function filesAt(cfg, rel) {
    let st;
    try { st = fs.lstatSync(path.join(cfg.repo, rel)); } catch (e) { return []; }
    if (st.isFile()) return [rel];
    if (!st.isDirectory()) return [];
    return fs.readdirSync(path.join(cfg.repo, rel)).flatMap((n) => filesAt(cfg, `${rel}/${n}`));
}

const has = (text, n) => text.split('\n').some((l) => l.startsWith(prefix(n)));
const without = (text, n) => text.split('\n').filter((l) => !l.startsWith(prefix(n))).join('\n');
const renamed = (text, a, b) => without(text, b).split('\n').map((l) => (l.startsWith(prefix(a)) ? prefix(b) + l.slice(prefix(a).length) : l)).join('\n');
const withLine = (text, n, desc) => (has(text, n) ? text : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${prefix(n)}${desc || NONE}\n`);
const descriptionIn = (text, n) => { const l = text.split('\n').find((x) => x.startsWith(prefix(n))); return l && l.slice(prefix(n).length); };

// Edits INDEX.md of a docs folder in memory, then writes the ones that changed; returns their repo paths.
function editor(cfg) {
    const open = new Map();
    const load = (dir) => {
        if (!open.has(dir)) {
            let text = null;
            try { text = fs.readFileSync(path.join(cfg.repo, dir, 'INDEX.md'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
            open.set(dir, { was: text || '', text: text || '' });
        }
        return open.get(dir);
    };
    const change = (dir, fn) => { const f = load(dir); f.text = fn(f.text); };
    const save = (write) => [...open].filter(([, f]) => f.text !== f.was).map(([dir, f]) => {
        const rel = `${dir}/INDEX.md`;
        write(path.join(cfg.repo, rel), f.text);
        return rel;
    });
    return { change, save };
}

module.exports = { docOf, filesAt, editor, has, without, renamed, withLine, descriptionIn, isPdf, isCopy };
