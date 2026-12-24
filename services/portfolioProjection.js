// The public portfolio, generated: the base keys come from atit.json, press, talks and events from their own records
// (services/portfolioEntries.js, read and served exactly like projects; "project" below means either), the
// projects come from the projects domain, and only the PUBLISHED ones, in the legacy entry shape the site reads.
//
//   - A file entry whose id is the public_id of ANY project (published or not) is that project's stale copy and is never
//     served: the db is the source of truth. The other file entries are highlights (none once
//     scripts/portfolio-entries-import.js has filed them) and are served as they are. The id of a deleted record stays taken.
//   - Projects are written out by an allowlist serializer (public fields + extras); a db row is never serialized.
//     extras._legacy (key order, int date) only shapes the output and is never written out.
//   - PAPERS (services/papers.js) add publication cards: those the dashboard shows on the website, through the allowlist in
//     cardOf. A paper that a published project stands for (the same DOI, or shown and linked to it) gets no second card: the
//     project's card carries its citation count. /atit has no paper cards; full() adds them.
//   - AWARDS (services/awards.js) that are shown come as `awards` in full(), through the allowlist in awardsOf. A shown award with a place
//     puts the winner badge (`win`) on the card it is linked to; it replaces a `win` kept in the record's own extras.
//   - FEATURED: full() carries `featured`, the ids picked on the Portfolio page in their order, those on the website only.
//   - Nothing is cached here (the file is cached by mtime in freshJson): a publish, unpublish or edit shows on the next request.
//   - main_categories (the site's filter bar) is generated: 'All' first, then the catalog's categories (services/projectCategories.js,
//     in catalog order) that at least one PUBLISHED project or one highlight uses. A category only unpublished projects use is not
//     in it. Only written when the file has the key.
//   - If the db cannot be read, or anything here throws, the file is served exactly as it is (logged), so the site stays up.
const fs = require('fs');
const path = require('path');
const { readJson } = require('../routes/portfolio/freshJson');

const ATIT_DIR = path.join(__dirname, '..', 'routes', 'portfolio', 'atit');
const ATIT_JSON = path.join(ATIT_DIR, 'atit.json');
const MD_DIR = path.join(ATIT_DIR, 'md');

// The columns the projection may read. Private fields are not even selected.
const COLUMNS = 'public_id, published, title, summary, page_md, tech, categories, date_text, image, video, links, doi, extras';
// Entry keys built from the public fields; extras may add keys, never replace these.
const CORE = ['id', 'title', 'description', 'image', 'video', 'projectLink', 'categories', 'mainCategory', 'date', 'doi', 'more'];
// Key order for a project that was not imported from the file (the file's most common shape).
const DEFAULT_ORDER = ['id', 'doi', 'image', 'video', 'title', 'description', 'more', 'projectLink', 'categories', 'date', 'mainCategory'];

const parse = (v, fallback) => { try { const x = JSON.parse(v); return x == null ? fallback : x; } catch (e) { return fallback; } };
const plainObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const hasPage = (row) => typeof row.page_md === 'string' && row.page_md !== '';

let conn = () => require('../db').get();
// Tests point the projection at a broken db to check the fallback.
const useDb = (fn) => { conn = fn; };

/* ---------- papers ---------- */

const MEDIA = 'https://api.atitkharel.com.np/portfolio/atit/media/';
// The columns of papers the projection may read. Brief, next step, notes, status, venue and co-authors are not even selected.
const PAPER_COLUMNS = 'id, public_id, show_on_website, title, doi, pub_authors, abstract, pub_venue, publisher, pages, pub_date, pub_type, pub_url, pub_image, pub_pdf, citation_count';
const PAPER_CATEGORY = 'Research'; // every publication card is in it
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Papers with something public: [{ row, projects: published projects standing for it }].
function publicPapers(db) {
    const byDoi = db.prepare('SELECT public_id, slug, title FROM projects WHERE published = 1 AND LOWER(doi) = ?');
    const linked = db.prepare('SELECT p.public_id, p.slug, p.title FROM paper_projects x JOIN projects p ON p.id = x.project_id WHERE x.paper_id = ? AND p.published = 1');
    const out = [];
    for (const row of db.prepare(`SELECT ${PAPER_COLUMNS} FROM papers WHERE show_on_website = 1 OR doi IS NOT NULL ORDER BY public_id`).all()) {
        const found = new Map((row.doi ? byDoi.all(row.doi) : []).map((p) => [p.slug, p]));
        if (row.show_on_website) for (const p of linked.all(row.id)) found.set(p.slug, p);
        if (row.show_on_website || found.size) out.push({ row, projects: [...found.values()] });
    }
    return out;
}

const coveredBy = (db, id) => publicPapers(db).filter((p) => p.row.id === id).flatMap((p) => p.projects.map(({ slug, title }) => ({ slug, title })));
const paperFiles = (row) => [row.pub_image, row.pub_pdf].filter(Boolean);
// Ids of the papers whose files the public may open.
const publicPaperIds = (db) => new Set(publicPapers(db).map((p) => p.row.id));

// One shown paper -> the publication card the site reads. Only the fields named here can ever reach the public site.
function cardOf(row) {
    const [y, m, d] = String(row.pub_date || '').split('-');
    const type = require('./papers').PUB_TYPES[row.pub_type] || 'Publication';
    const abstract = row.abstract ? row.abstract.replace(/\s+/g, ' ') : null;
    const text = abstract ? (abstract.length > 500 ? `${abstract.slice(0, 497)}...` : abstract) : row.pub_venue ? `Published in ${row.pub_venue}` : `Academic ${type.toLowerCase()}`;
    const citations = row.citation_count || 0;
    return {
        id: row.public_id,
        image: row.pub_image ? MEDIA + row.pub_image : '',
        video: '',
        title: row.title.split(':')[0].trim() || row.title,
        description: text,
        projectLink: [row.pub_pdf && MEDIA + row.pub_pdf, row.pub_url, row.doi && `https://doi.org/${row.doi}`].filter(Boolean),
        categories: [type, row.publisher].filter(Boolean),
        date: m ? `${MONTHS[Number(m) - 1]} ${d ? `${d}, ` : ''}${y}` : y,
        rawDate: y ? `${y}-${m || '01'}-${d || '01'}` : null,
        mainCategory: [PAPER_CATEGORY],
        publicationType: row.pub_type || 'publication',
        metadata: {
            fullTitle: row.title, doi: row.doi, abstract, journal: row.pub_venue, authors: row.pub_authors,
            citations, isReferencedByCount: citations, publisher: row.publisher, pages: row.pages,
        },
    };
}

/* ---------- awards ---------- */

// `on` is the public id of the card an award belongs to: for a paper that a published project stands for, that project's card.
function shownAwards(db, papers) {
    const through = new Map(papers.filter((p) => p.projects.length).map((p) => [p.row.id, p.projects[0].public_id]));
    return db.prepare('SELECT title, year, issuer, kind, place, description, link_kind, link_id, file FROM awards WHERE published = 1 ORDER BY year DESC, id').all()
        .map((a) => ({ ...a, on: (a.link_kind === 'paper' && through.get(a.link_id)) || (require('./awards').target(db, a.link_kind, a.link_id) || {}).public_id }));
}

// Public id -> badge. The best place wins when a card has several.
function badges(awards) {
    const out = new Map();
    for (const a of [...awards].sort((x, y) => (x.place || 9) - (y.place || 9))) {
        if (a.place && a.on != null && !out.has(a.on)) out.set(a.on, { [a.kind === 'hackathon' ? 'hackathon' : 'category']: a.kind === 'hackathon' ? `${a.title} ${a.year}` : a.title, position: a.place - 1 });
    }
    return out;
}

// `entry` is the card an award belongs to, only when that card is on the website: a hidden record is not hinted at.
const awardsOf = (awards, onSite) => awards.map((a) => ({
    title: a.title, year: a.year, issuer: a.issuer, kind: a.kind, place: a.place, description: a.description, file: a.file ? MEDIA + a.file : null, entry: onSite.has(a.on) ? a.on : null,
}));

function rows(db) {
    return db.prepare(`SELECT ${COLUMNS} FROM projects WHERE public_id IS NOT NULL UNION ALL SELECT ${COLUMNS} FROM portfolio_entries WHERE public_id IS NOT NULL`).all();
}

// One published project -> the legacy entry. Only the fields named here can ever reach the public site.
function entryOf(row, win) {
    const all = plainObject(parse(row.extras, {}));
    const legacy = plainObject(all._legacy);
    const extras = {};
    for (const [k, v] of Object.entries(all)) if (!k.startsWith('_') && !CORE.includes(k)) extras[k] = v;
    const text = row.date_text == null ? '' : String(row.date_text);
    const values = {
        id: row.public_id,
        title: row.title == null ? '' : row.title,
        description: row.summary == null ? '' : row.summary,
        image: row.image == null ? '' : row.image,
        video: row.video == null ? '' : row.video,
        projectLink: parse(row.links, []),
        categories: parse(row.tech, []),
        mainCategory: parse(row.categories, []),
        date: legacy.date_number && /^-?\d+$/.test(text) ? Number(text) : text,
    };
    if (row.doi != null && row.doi !== '') values.doi = row.doi;
    // `more` tells the site there is a detail page. An imported project keeps the value it had; every other project
    // with a page gets true, including an imported one whose page was written later. No page, no `more`.
    if (hasPage(row)) values.more = 'more' in all ? all.more : true;
    Object.assign(values, extras);
    if (win) values.win = win;
    const order = Array.isArray(legacy.key_order) ? legacy.key_order.map(String) : DEFAULT_ORDER;
    const out = {};
    for (const k of order) if (values[k] !== undefined && !(k in out)) out[k] = values[k];
    for (const k of Object.keys(values)) if (!(k in out)) out[k] = values[k];
    return out;
}

// The public filter bar: 'All' + catalog order, those with at least one published project or one highlight.
function publicCategories(db, highlights, list) {
    const used = new Set();
    for (const e of highlights) for (const c of Array.isArray(e && e.mainCategory) ? e.mainCategory : []) used.add(c);
    for (const r of list) if (r.published === 1) for (const c of parse(r.categories, [])) used.add(c);
    return ['All', ...require('./projectCategories').names(db).filter((n) => used.has(n))];
}

// The file entries no project owns, as { id, title, categories } (what the catalog counts and the file_owned guard names).
function highlightsOf(db) {
    return build(db).highlights.map((e) => ({ id: e.id, title: typeof e.title === 'string' ? e.title : String(e.id), categories: Array.isArray(e.mainCategory) ? e.mainCategory : [] }));
}

// { base, highlights, projects (published entries), owned: Set of every project public_id, rows }. Throws if the db fails.
function build(db) {
    const file = readJson(ATIT_JSON);
    const list = rows(db);
    const owned = new Set([...list, ...db.prepare('SELECT public_id FROM portfolio_retired_ids').all()].map((r) => String(r.public_id)));
    const highlights = (Array.isArray(file.portfolio) ? file.portfolio : []).filter((e) => !owned.has(String(e && e.id)));
    const papers = publicPapers(db);
    const awards = shownAwards(db, papers);
    const won = badges(awards);
    const projects = list.filter((r) => r.published === 1).map((r) => entryOf(r, won.get(r.public_id)));
    const cards = papers.filter((p) => p.row.show_on_website && !p.projects.length).map((p) => ({ ...cardOf(p.row), ...(won.has(p.row.public_id) ? { win: won.get(p.row.public_id) } : {}) }));
    for (const { row, projects: by } of papers) {
        if (row.citation_count == null) continue;
        for (const p of by) {
            const e = projects.find((x) => x.id === p.public_id);
            if (e) e.metadata = { ...plainObject(e.metadata), citations: (plainObject(e.metadata).citations || 0) + row.citation_count };
        }
    }
    const base = {};
    for (const [k, v] of Object.entries(file)) if (k !== 'portfolio') base[k] = v;
    if ('main_categories' in file) base.main_categories = publicCategories(db, [...highlights, ...cards], list);
    const byId = (a, b) => Number(a.id) - Number(b.id);
    const portfolio = [...highlights, ...projects].sort(byId);
    // Keep the file's key position for `portfolio`.
    const out = {};
    for (const k of Object.keys(file)) out[k] = k === 'portfolio' ? portfolio : base[k];
    if (!('portfolio' in out)) out.portfolio = portfolio;
    const onSite = new Set([...portfolio, ...cards].map((e) => e.id));
    const featured = db.prepare('SELECT public_id FROM portfolio_featured ORDER BY position').all().map((r) => r.public_id).filter((id) => onSite.has(id));
    return { data: out, owned, rows: list, highlights, cards, awards: awardsOf(awards, onSite), featured };
}

let lastError = null;
function fallback(err) {
    const msg = err && err.message ? err.message : String(err);
    if (msg !== lastError) console.error(`Portfolio projection failed, serving atit.json as it is: ${msg}`);
    lastError = msg;
    return readJson(ATIT_JSON);
}

// The whole public portfolio object. `db` optional (default: the hub db).
function atit(db) {
    try {
        const r = build(db || conn());
        lastError = null;
        return r.data;
    } catch (err) {
        return fallback(err);
    }
}

// The portfolio with the publication cards behind the other entries (what the website reads), and the cards alone.
function full(db) {
    try {
        const r = build(db || conn());
        lastError = null;
        return { ...r.data, portfolio: [...r.data.portfolio, ...r.cards], awards: r.awards, featured: r.featured };
    } catch (err) {
        return fallback(err);
    }
}
const publications = (db = conn()) => build(db).cards;
const publicAwards = (db = conn()) => build(db).awards;

// The public entries (what /portfolio/atit lists).
const entries = (db) => {
    const d = atit(db);
    return Array.isArray(d.portfolio) ? d.portfolio : [];
};

// The project with this public id, or null if no project has it. Throws if the db cannot be read.
function projectById(db, id) {
    const s = String(id == null ? '' : id);
    // Only the canonical form (15, not 015): any other spelling is not a project id and keeps the file behaviour.
    if (!/^\d+$/.test(s) || String(Number(s)) !== s) return null;
    return db.prepare('SELECT public_id, published, page_md FROM projects WHERE public_id = @id UNION ALL SELECT public_id, published, page_md FROM portfolio_entries WHERE public_id = @id').get({ id: Number(s) }) || null;
}

const retired = (db, id) => /^\d+$/.test(String(id)) && Boolean(db.prepare('SELECT 1 FROM portfolio_retired_ids WHERE public_id = ?').get(Number(id)));

// The detail page for a public id: { owner: 'project'|'file', text } (text null = no page / not public).
// A project's page comes from the db (published only); an id no project has keeps the md file. Db failure -> the file.
function page(id, db) {
    let p = null;
    try { p = projectById(db || conn(), id); } catch (err) { fallback(err); p = null; }
    // The md file of a deleted record is as gone as the record.
    if (!p) {
        try { if (retired(db || conn(), id)) return { owner: 'project', text: null }; } catch (err) { fallback(err); }
    }
    // An empty page ('' from an empty md file) is still a page, as the file was.
    if (p) return { owner: 'project', text: p.published === 1 && typeof p.page_md === 'string' ? p.page_md : null };
    const file = path.join(MD_DIR, `${id}.md`);
    if (!file.startsWith(MD_DIR + path.sep) || !fs.existsSync(file)) return { owner: 'file', text: null };
    return { owner: 'file', text: fs.readFileSync(file, 'utf8') };
}

/* ---------- asset ownership ---------- */

// References to served assets inside a text: /portfolio/atit/img?id=NAME, /pdf?id=NAME, /gif?id=NAME, /demo/NAME.
const REF_QUERY = /\/portfolio\/atit\/(img|pdf|gif)\?(?:[^"'\s)<>\\]*&)?id=([^&#"'\s)<>\\]+)/g;
const REF_DEMO = /\/portfolio\/atit\/demo\/([^/?#"'\s)<>\\]+)/g;
const decode = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };
// Asset names are compared normalised, the way the routes resolve them on disk (`a/./b` = `a/b`).
const norm = (s) => path.posix.normalize(String(s).replace(/\\/g, '/')).replace(/^\/+/, '');
const keyOf = (kind, name) => `${kind}:${norm(name)}`;

function refsIn(texts) {
    const out = new Set();
    for (const v of texts) {
        const t = typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v);
        if (!t) continue;
        for (const m of t.matchAll(REF_QUERY)) out.add(keyOf(m[1], decode(m[2])));
        for (const m of t.matchAll(REF_DEMO)) out.add(keyOf('demo', decode(m[1])));
    }
    return out;
}
// A project owns what its image, video, links and page point at. Highlights (file entries) count as public owners.
const projectRefs = (row) => refsIn([row.image, row.video, row.links, row.page_md, row.extras]);
const entryRefs = (e) => refsIn([JSON.stringify(e)]);

// Hidden asset keys: owned by at least one unpublished project and by no published project or highlight.
function hiddenAssets(db) {
    const { rows: list, owned } = build(db);
    const pub = new Set();
    const priv = new Set();
    for (const r of list) for (const k of projectRefs(r)) (r.published === 1 ? pub : priv).add(k);
    const file = readJson(ATIT_JSON);
    for (const e of Array.isArray(file.portfolio) ? file.portfolio : []) if (e && !owned.has(String(e.id))) for (const k of entryRefs(e)) pub.add(k);
    return new Set([...priv].filter((k) => !pub.has(k)));
}

// True when the asset (kind img|pdf|gif|demo, name relative to its folder, no extension) must answer 404.
// Db failure -> false: the site behaves as today.
function assetHidden(kind, name, db) {
    try {
        return hiddenAssets(db || conn()).has(keyOf(kind, name));
    } catch (err) {
        fallback(err);
        return false;
    }
}

// References to stored media (services/portfolioMedia.js): /portfolio/atit/media/NAME.
const REF_MEDIA = /\/portfolio\/atit\/media\/([a-f0-9]{16}\.[a-z0-9]+)/g;

// True when a published project, a public paper or a highlight (its entry or its md page) or award points at this stored file. Unlike the older
// folders, a file nothing public points at is not public. Throws if the db cannot be read: the caller decides.
function mediaIsPublic(name, db = conn()) {
    const { rows: list, highlights } = build(db);
    const points = (v) => typeof v === 'string' && [...v.matchAll(REF_MEDIA)].some((m) => m[1] === name);
    if (list.some((r) => r.published === 1 && [r.image, r.video, r.links, r.page_md, r.extras].some(points))) return true;
    if (db.prepare('SELECT 1 FROM awards WHERE published = 1 AND file = ? LIMIT 1').get(name)) return true;
    if (publicPapers(db).some((p) => paperFiles(p.row).includes(name))) return true;
    return highlights.some((e) => points(JSON.stringify(e)) || points(page(e.id, db).text));
}

module.exports = { publicAwards, MEDIA, PAPER_CATEGORY, full, publications, coveredBy, publicPaperIds, mediaIsPublic, refsIn, hiddenAssets, atit, entries, page, assetHidden, entryOf, build, highlightsOf, publicCategories, useDb, ATIT_JSON, ATIT_DIR, MD_DIR };
