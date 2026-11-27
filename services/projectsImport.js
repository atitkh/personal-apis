// Import of the portfolio file into the projects domain (plan decision 6). Idempotent, keyed by public_id: an entry whose
// id already is a project's public_id is left alone (nothing is overwritten, so edits made later survive a second run).
//   - every entry that is NOT In the Media / Community Engagements becomes a project: published = 1, status shipped,
//     kind from the first main category, page_md from md/<id>.md (none = null), slug from the title (de-duped:
//     tia-airport, tia-airport-2), image, video, links and the rest copied verbatim;
//   - press, talks and events (those two main categories) stay in the file as highlights and are only counted;
//   - atit.json and the md files are only READ. Never edited or deleted.
// extras keeps every key that is not a public field (more, lensID, win, anything else) and extras._legacy keeps what a
// faithful copy of the file needs: the entry's key order and whether `date` was a number.
const fs = require('fs');
const path = require('path');
const projects = require('./projects');

const HIGHLIGHT_CATEGORIES = ['In the Media', 'Community Engagements'];
const KNOWN_KEYS = ['id', 'title', 'description', 'image', 'video', 'projectLink', 'categories', 'mainCategory', 'date', 'doi'];

class DryRun extends Error {
    constructor(report) { super('dry run'); this.report = report; }
}

function readMd(dir, id) {
    const file = path.join(dir, `${id}.md`);
    try { return fs.readFileSync(file, 'utf8'); } catch (err) { return null; }
}

// Fields of one portfolio entry in the projects shape (verbatim: strings are kept exactly as they are in the file).
function fieldsOf(entry, md) {
    const extras = {};
    for (const [k, v] of Object.entries(entry)) if (!KNOWN_KEYS.includes(k)) extras[k] = v;
    extras._legacy = { key_order: Object.keys(entry), ...(typeof entry.date === 'number' ? { date_number: true } : {}) };
    const main = Array.isArray(entry.mainCategory) ? entry.mainCategory : [];
    const str = (v) => (v == null ? null : String(v));
    return {
        title: entry.title, summary: str(entry.description), page_md: md, tech: Array.isArray(entry.categories) ? entry.categories : [],
        categories: main, date_text: str(entry.date), image: str(entry.image), video: str(entry.video),
        links: Array.isArray(entry.projectLink) ? entry.projectLink : [], doi: str(entry.doi), extras,
        status: 'shipped', kind: main.length ? main[0] : null,
    };
}

// options: file (default routes/portfolio/atit/atit.json), mdDir (default <file dir>/md), dryRun, actor.
// Returns the counts and one line per entry. A dry run does everything inside a transaction and rolls it back.
function importPortfolio(db, { file = projects.ATIT_JSON, mdDir, dryRun = false, actor = 'import' } = {}) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = Array.isArray(data.portfolio) ? data.portfolio : [];
    const dir = mdDir || path.join(path.dirname(file), 'md');
    const run = db.transaction(() => {
        const report = { dry_run: !!dryRun, entries: entries.length, imported: 0, skipped_highlights: 0, already_present: 0, invalid: 0, with_page: 0, slug_dedupes: 0, items: [] };
        for (const entry of entries) {
            const line = { public_id: Number.isInteger(entry && entry.id) ? entry.id : null, title: entry && typeof entry.title === 'string' ? entry.title : null };
            if (!entry || typeof entry !== 'object' || line.public_id == null || !line.title) {
                report.invalid += 1;
                report.items.push({ ...line, action: 'invalid' });
                continue;
            }
            const cats = Array.isArray(entry.mainCategory) ? entry.mainCategory : [];
            if (cats.some((c) => HIGHLIGHT_CATEGORIES.includes(c))) {
                report.skipped_highlights += 1;
                report.items.push({ ...line, action: 'highlight' });
                continue;
            }
            if (db.prepare('SELECT 1 FROM projects WHERE public_id = ?').get(line.public_id)) {
                report.already_present += 1;
                report.items.push({ ...line, action: 'exists' });
                continue;
            }
            const md = readMd(dir, line.public_id);
            const f = projects.build(fieldsOf(entry, md), undefined, { verbatim: true, db });
            const base = projects.slugify(entry.title);
            const slug = projects.freeSlug(db, base);
            if (slug !== base) report.slug_dedupes += 1;
            const r = projects.insert(db, f, { slug, public_id: line.public_id, published: 1, source: 'import', actor });
            report.imported += 1;
            if (md) report.with_page += 1;
            report.items.push({ ...line, slug, rev: r.rev, action: 'imported', ...(slug !== base ? { deduped: true } : {}) });
        }
        if (dryRun) throw new DryRun(report);
        return report;
    });
    try {
        return run();
    } catch (err) {
        if (err instanceof DryRun) return err.report;
        throw err;
    }
}

// What an audit row may say about an import: counts only.
const auditDetail = (r) => ({ dry_run: r.dry_run, entries: r.entries, imported: r.imported, skipped_highlights: r.skipped_highlights,
    already_present: r.already_present, invalid: r.invalid, slug_dedupes: r.slug_dedupes });

module.exports = { importPortfolio, auditDetail, HIGHLIGHT_CATEGORIES };
