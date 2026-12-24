// Papers: one record per paper Atit is writing (status, venue, deadline, co-authors, tags, brief, next step, linked projects, a dated
// decision log). The paper's FILES are not here: they live in the Papers-Hub git clone (services/papersGit.js, files via the MCP tool
// paper_files); this record is the index card an agent reads first.
//
// MODEL (migration 035)
//   papers           slug (kebab, unique, never changes, at most 40 characters), title, status (idea | drafting | submitted | revision |
//                    accepted | published | archived), venue, deadline (a local date, never guessed), co_authors, tags, brief (at most
//                    1500 characters), next_step, overleaf (reserved; admin only), entity_id (the `paper` entity that stands for it).
//   paper_revisions  every change stores the editable fields (and the slugs of the linked projects) as a new revision (rev 1 = as first
//                    filed, never rewritten); restore puts a paper back as a new revision.
//   paper_log        append-only dated log (decision | shipped | blocker | note); nothing over /hub or MCP edits or removes an entry.
//   paper_projects   linked projects, many to many.
//   Publication facts (migration 056): doi, pub_authors, abstract, pub_venue (the official venue; `venue` stays free text), publisher, pages,
//                    pub_date. Only the dashboard and the sync (services/publications.js) write them; citation_count comes from the sources
//                    only and is not part of a revision.
//   Website (migration 057): pub_type, pub_url, pub_image, pub_pdf, and the show_on_website switch with its permanent public_id (setShown,
//                    dashboard only). What the public gets is decided by the allowlist in services/portfolioProjection.js.
//
// WHO MAY WRITE WHAT: every write takes { admin }. `overleaf` is the dashboard's. There is no delete on /hub or MCP; the dashboard deletes
// the RECORD permanently (preview with counts, confirm); the files stay in git.
// PRIVACY: titles, briefs and logs are content. Audit rows carry id, rev and field NAMES only, never values.
const { HubError } = require('./errors');
const names = require('./names');
const recordAliases = require('./lib/recordAliases');
const validate = require('./lib/validate');
const { commitRevision, findRevision } = require('./lib/revisions');
const { limitOrDefault, clampOffset } = require('./lib/listing');
const { needConfirm, count } = require('./lib/remove');
const { toId } = validate;

const STATUSES = ['idea', 'drafting', 'submitted', 'revision', 'accepted', 'published', 'archived'];
const FIELDS = ['title', 'aliases', 'status', 'venue', 'deadline', 'co_authors', 'tags', 'brief', 'next_step', 'overleaf', 'projects',
    'doi', 'pub_authors', 'abstract', 'pub_venue', 'publisher', 'pages', 'pub_date', 'pub_type', 'pub_url', 'pub_image', 'pub_pdf'];
const PUB_FIELDS = ['doi', 'pub_authors', 'abstract', 'pub_venue', 'publisher', 'pages', 'pub_date', 'pub_type', 'pub_url', 'pub_image', 'pub_pdf'];
// Files the dashboard picks from the portfolio media; the sync never sets them.
const PUB_FILES = { pub_image: 'webp', pub_pdf: 'pdf' };
// While a paper is on the website its public fields are the dashboard's: these on top of PUB_FIELDS, which always are.
const LOCKED_WHEN_SHOWN = ['title', 'projects'];
const PUB_TYPES = {
    'conference-paper': 'Conference Paper', 'journal-article': 'Journal Article', poster: 'Poster', 'book-chapter': 'Book Chapter', book: 'Book', preprint: 'Preprint',
    thesis: 'Thesis', report: 'Technical Report', dataset: 'Dataset', software: 'Software',
};
const JSON_FIELDS = ['aliases', 'co_authors', 'tags', 'overleaf'];
const BRIEF_MAX = 1500;
const SLUG_MAX = 40;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LIST_MAX = 200;
const LOG_TYPES = ['decision', 'shipped', 'blocker', 'note'];
const LOG_TEXT_MAX = 5000;
const LOG_PAGE = 20;
const LOG_PAGE_MAX = 100;
const CARD_LOG = 6;
const CARD_LOG_CHARS = 300;
const OVERLEAF_PUSH = ['approval', 'automatic'];

class PaperError extends HubError {
    constructor(status, code, message, extra) {
        super(status, code, message);
        if (extra) this.extra = extra;
    }
}
const bad = (code, message, status = 400, extra) => new PaperError(status, code, message, extra);
const fieldErr = (code, message, field) => bad(code, message, 400, { field });
const REVISIONS = { table: 'papers', revTable: 'paper_revisions', fk: 'paper_id' };
const stamp = () => new Date().toISOString();
const who = (actor) => String(actor || 'unknown');
const parse = (v, fallback) => { try { const x = JSON.parse(v); return x == null ? fallback : x; } catch (e) { return fallback; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ---------- cleaning ---------- */

const line = (v, name, max) => validate.text(bad, v, name, max, { field: true, collapse: true });

function block(v, name, max) {
    if (v == null) return null;
    if (typeof v !== 'string') throw fieldErr('bad_request', `${name} must be text.`, name);
    if (v.length > max) throw fieldErr('bad_request', `${name} is longer than ${max} characters.`, name);
    const s = v.trim();
    return s || null;
}

function strings(v, name, max, len, lower) {
    const arr = v == null || v === '' ? [] : typeof v === 'string' ? parse(v, v) : v;
    if (!Array.isArray(arr)) throw fieldErr('bad_request', `${name} must be a list.`, name);
    if (arr.length > max) throw fieldErr('bad_request', `${name} has more than ${max} entries.`, name);
    const out = [];
    for (const item of arr) {
        let s = line(item, `each of ${name}`, len);
        if (s && lower) s = s.toLowerCase();
        if (s && !out.includes(s)) out.push(s);
    }
    return out;
}

function cleanSlug(v) {
    const raw = line(v, 'slug', SLUG_MAX);
    const s = raw && raw.toLowerCase();
    if (!s || !SLUG_RE.test(s)) throw fieldErr('bad_slug', `slug is lowercase letters, numbers and single dashes, up to ${SLUG_MAX} characters (like asyncvr-socialdev).`, 'slug');
    return s;
}

function slugify(title) {
    let s = String(title == null ? '' : title).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (s.length > SLUG_MAX) s = s.slice(0, SLUG_MAX).replace(/-+$/g, '');
    return s || 'paper';
}

function freeSlug(db, base) {
    const taken = (s) => !!db.prepare('SELECT 1 FROM papers WHERE slug = ? COLLATE NOCASE').get(s);
    if (!taken(base)) return base;
    for (let n = 2; n < 10000; n++) {
        const suffix = `-${n}`;
        const cand = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/g, '')}${suffix}`;
        if (!taken(cand)) return cand;
    }
    throw bad('exists', 'Could not find a free slug.', 409);
}

function cleanDeadline(v) {
    if (v == null || v === '') return null;
    const s = String(v).trim();
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
    const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (!d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) throw fieldErr('bad_deadline', 'deadline is a date like 2027-03-01 (or empty).', 'deadline');
    return s;
}

function cleanOverleaf(v) {
    if (v == null || v === '') return null;
    const o = typeof v === 'string' ? parse(v, null) : v;
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw fieldErr('bad_overleaf', 'overleaf is null or {type, project_id, push_mode}.', 'overleaf');
    const projectId = typeof o.project_id === 'string' ? o.project_id.trim() : '';
    if (!/^[A-Za-z0-9]{6,60}$/.test(projectId)) throw fieldErr('bad_overleaf', 'overleaf.project_id is the Overleaf project id (letters and digits).', 'overleaf');
    const pushMode = o.push_mode == null ? 'approval' : o.push_mode;
    if (!OVERLEAF_PUSH.includes(pushMode)) throw fieldErr('bad_overleaf', `overleaf.push_mode is one of: ${OVERLEAF_PUSH.join(', ')}.`, 'overleaf');
    return { type: 'overleaf', project_id: projectId, push_mode: pushMode };
}

// Project slugs that exist; an unknown slug is refused with the list of unknown ones.
function cleanProjects(v, ctx) {
    const slugs = strings(v, 'projects', 30, 120, false);
    if (!ctx || !ctx.db) return slugs;
    const out = [];
    const unknown = [];
    for (const s of slugs) {
        let p = ctx.db.prepare('SELECT slug FROM projects WHERE slug = ? COLLATE NOCASE').get(s);
        if (!p) {
            // A title that only one project has means that project.
            const titled = ctx.db.prepare('SELECT slug FROM projects WHERE title = ? COLLATE NOCASE LIMIT 2').all(s);
            if (titled.length === 1) [p] = titled;
        }
        if (p) { if (!out.includes(p.slug)) out.push(p.slug); } else unknown.push(s);
    }
    if (unknown.length) throw fieldErr('unknown_project', `No project with the slug ${unknown.join(', ')}. Link a project by its slug or exact title (projects list).`, 'projects');
    return out;
}

// 10.1109/abc in lower case; a doi.org address is accepted. Null when it is not a DOI.
function parseDoi(v) {
    const s = String(v == null ? '' : v).trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, '').toLowerCase();
    return s.length <= 200 && /^10\.\d{4,9}\/[^\s"<>?#\\]+$/.test(s) && !s.split('/').some((p) => p === '.' || p === '..') ? s : null;
}

function cleanDoi(v) {
    if (v == null || v === '') return null;
    const doi = parseDoi(v);
    if (!doi) throw fieldErr('bad_doi', 'doi looks like 10.1109/vr.2026.00012 (a doi.org address works too).', 'doi');
    return doi;
}

function cleanPubDate(v) {
    if (v == null || v === '') return null;
    const s = String(v).trim();
    const m = /^(\d{4})(?:-(\d\d)(?:-(\d\d))?)?$/.exec(s);
    const d = m && new Date(Date.UTC(+m[1], (m[2] || 1) - 1, +(m[3] || 1)));
    if (!d || d.toISOString().slice(0, s.length) !== s) throw fieldErr('bad_pub_date', 'pub_date is a date like 2026-03-21, 2026-03 or 2026.', 'pub_date');
    return s;
}

function cleanUrl(v) {
    if (v == null || v === '') return null;
    let u = null;
    try { u = new URL(String(v).trim()); } catch (e) { /* refused below */ }
    if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || u.href.length > 500) throw fieldErr('bad_url', 'pub_url is an http or https address.', 'pub_url');
    return u.href;
}

function cleanFile(v, field, ctx) {
    if (v == null || v === '') return null;
    const s = String(v);
    const ok = new RegExp(`^[a-f0-9]{16}\\.${PUB_FILES[field]}$`).test(s) && (!ctx || !ctx.db || ctx.db.prepare('SELECT 1 FROM portfolio_media WHERE name = ? LIMIT 1').get(s));
    if (!ok) throw fieldErr('bad_file', `${field} is the name of a stored portfolio ${field === 'pub_pdf' ? 'PDF' : 'picture'} (Assets page).`, field);
    return s;
}

const CLEAN = {
    pub_type: (v) => { if (v == null || v === '') return null; if (!Object.hasOwn(PUB_TYPES, v)) throw fieldErr('bad_pub_type', `pub_type must be one of: ${Object.keys(PUB_TYPES).join(', ')}.`, 'pub_type'); return v; },
    pub_url: (v) => cleanUrl(v),
    pub_image: (v, ctx) => cleanFile(v, 'pub_image', ctx),
    pub_pdf: (v, ctx) => cleanFile(v, 'pub_pdf', ctx),
    doi: (v) => cleanDoi(v),
    pub_authors: (v) => line(v, 'pub_authors', 2000),
    abstract: (v) => block(v, 'abstract', 10000),
    pub_venue: (v) => line(v, 'pub_venue', 300),
    publisher: (v) => line(v, 'publisher', 200),
    pages: (v) => line(v, 'pages', 40),
    pub_date: (v) => cleanPubDate(v),
    title: (v) => { const t = line(v, 'title', 160); if (!t || !t.trim()) throw fieldErr('bad_title', 'title is required (1 to 160 characters).', 'title'); return t; },
    status: (v) => { if (!STATUSES.includes(v)) throw fieldErr('bad_status', `status must be one of: ${STATUSES.join(', ')}.`, 'status'); return v; },
    venue: (v) => line(v, 'venue', 120),
    deadline: (v) => cleanDeadline(v),
    aliases: (v) => recordAliases.clean(v),
    co_authors: (v) => strings(v, 'co_authors', 30, 80, false),
    tags: (v) => strings(v, 'tags', 20, 30, true),
    brief: (v) => {
        if (typeof v === 'string' && v.length > BRIEF_MAX) throw fieldErr('brief_too_long', `brief is longer than ${BRIEF_MAX} characters (it has ${v.length}): keep it short, the details live in the context files and the log.`, 'brief');
        return block(v, 'brief', BRIEF_MAX);
    },
    next_step: (v) => line(v, 'next_step', 500),
    overleaf: (v) => cleanOverleaf(v),
    projects: (v, ctx) => cleanProjects(v, ctx),
};

const DEFAULTS = { title: null, aliases: [], status: 'idea', venue: null, deadline: null, co_authors: [], tags: [], brief: null, next_step: null, overleaf: null, projects: [], ...Object.fromEntries(PUB_FIELDS.map((k) => [k, null])) };

function build(input, current = DEFAULTS, { db, allow = [] } = {}) {
    const given = input || {};
    for (const k of Object.keys(given)) {
        if (!FIELDS.includes(k) && k !== 'note' && !allow.includes(k)) throw bad('bad_field', `Unknown field ${k.slice(0, 40)}.`);
    }
    const f = {};
    const ctx = { db };
    for (const k of FIELDS) f[k] = given[k] === undefined ? current[k] : CLEAN[k](given[k], ctx);
    return f;
}

/* ---------- rows ---------- */

const linkedSlugs = (db, id) => db.prepare('SELECT p.slug FROM paper_projects pp JOIN projects p ON p.id = pp.project_id WHERE pp.paper_id = ? ORDER BY p.slug').all(id).map((r) => r.slug);

function editable(row, db) {
    return {
        title: row.title, status: row.status, venue: row.venue == null ? null : row.venue, deadline: row.deadline == null ? null : row.deadline,
        aliases: parse(row.aliases, []), co_authors: parse(row.co_authors, []), tags: parse(row.tags, []), brief: row.brief == null ? null : row.brief,
        next_step: row.next_step == null ? null : row.next_step, overleaf: parse(row.overleaf, null), projects: db ? linkedSlugs(db, row.id) : [],
        ...Object.fromEntries(PUB_FIELDS.map((k) => [k, row[k] == null ? null : row[k]])),
    };
}

const snapshotter = (db) => (row) => editable(row, db);
const commit = (db, id, meta) => commitRevision(db, REVISIONS, id, meta, snapshotter(db));

const need = (db, ref) => {
    const s = typeof ref === 'string' || typeof ref === 'number' ? String(ref).trim() : '';
    const row = s && s.length <= SLUG_MAX ? db.prepare('SELECT * FROM papers WHERE slug = ? COLLATE NOCASE').get(s) : null;
    if (!row) throw bad('not_found', `There is no paper ${String(ref).slice(0, 40)}.`, 404);
    return row;
};

function write(db, id, f) {
    const sets = FIELDS.filter((k) => k !== 'projects').map((k) => `${k} = @${k}`).join(', ');
    const args = { id };
    for (const k of FIELDS) if (k !== 'projects') args[k] = JSON_FIELDS.includes(k) ? (k === 'overleaf' && f[k] == null ? null : JSON.stringify(f[k])) : f[k];
    db.prepare(`UPDATE papers SET ${sets} WHERE id = @id`).run(args);
    setProjects(db, id, f.projects);
}

function setProjects(db, id, slugs) {
    db.prepare('DELETE FROM paper_projects WHERE paper_id = ?').run(id);
    const ins = db.prepare('INSERT OR IGNORE INTO paper_projects (paper_id, project_id) SELECT ?, id FROM projects WHERE slug = ? COLLATE NOCASE');
    for (const s of slugs) ins.run(id, s);
}

const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function entityOf(db, row) {
    const e = row.entity_id == null ? null : db.prepare('SELECT name FROM entities WHERE id = ?').get(row.entity_id);
    return { entity_id: e ? row.entity_id : null, entity_name: e ? e.name : null };
}

function daysLeft(deadline, now = new Date()) {
    if (!deadline) return null;
    const [y, m, d] = deadline.split('-').map(Number);
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return Math.round((Date.UTC(y, m - 1, d) - today) / 86400000);
}

function shape(db, row) {
    const f = editable(row, db);
    const proj = f.projects.map((s) => { const p = db.prepare('SELECT slug, title FROM projects WHERE slug = ? COLLATE NOCASE').get(s); return p ? { slug: p.slug, title: p.title } : { slug: s, title: null }; });
    return {
        slug: row.slug, id: row.id, title: f.title, status: f.status, venue: f.venue, deadline: f.deadline, days_left: daysLeft(f.deadline),
        aliases: f.aliases, co_authors: f.co_authors, tags: f.tags, brief: f.brief, next_step: f.next_step, overleaf: f.overleaf, projects: proj,
        ...Object.fromEntries(PUB_FIELDS.map((k) => [k, f[k]])), citation_count: row.citation_count == null ? null : row.citation_count, citations_at: row.citations_at || null,
        show_on_website: row.show_on_website === 1, public_id: row.public_id == null ? null : row.public_id,
        ...entityOf(db, row), rev: row.current_rev, created_at: row.created_at, updated_at: row.updated_at, updated_by: row.updated_by,
    };
}

function brief(db, row) {
    const f = editable(row, db);
    return {
        slug: row.slug, title: f.title, aliases: f.aliases, status: f.status, venue: f.venue, deadline: f.deadline, days_left: daysLeft(f.deadline), tags: f.tags,
        co_authors: f.co_authors.length, projects: f.projects, next_step: f.next_step, doi: f.doi, citation_count: row.citation_count == null ? null : row.citation_count, show_on_website: row.show_on_website === 1, updated_at: row.updated_at,
    };
}

/* ---------- reads ---------- */

const STATUS_ORDER = `CASE status ${['drafting', 'revision', 'submitted', 'idea', 'accepted', 'published', 'archived'].map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')} END`;

// Filters: status, tag, project (a slug), q (title, slug, venue, brief, next step, tags). Drafting first, archived last; nearest deadline first within a status.
function list(db, { status, tag, project, q, limit, offset } = {}) {
    const where = [];
    const args = {};
    if (status != null && status !== '') {
        if (!STATUSES.includes(status)) throw fieldErr('bad_status', `status must be one of: ${STATUSES.join(', ')}.`, 'status');
        where.push('status = @status');
        args.status = status;
    }
    if (tag != null && tag !== '') {
        where.push('EXISTS (SELECT 1 FROM json_each(papers.tags) je WHERE je.value = @tag)');
        args.tag = String(tag).trim().toLowerCase().slice(0, 30);
    }
    if (project != null && project !== '') {
        where.push('EXISTS (SELECT 1 FROM paper_projects pp JOIN projects p ON p.id = pp.project_id WHERE pp.paper_id = papers.id AND p.slug = @project COLLATE NOCASE)');
        args.project = String(project).trim().slice(0, SLUG_MAX);
    }
    if (typeof q === 'string' && q.trim()) {
        args.q = `%${q.trim().slice(0, 80).toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        where.push(`LOWER(title || ' ' || slug || ' ' || COALESCE(venue, '') || ' ' || COALESCE(brief, '') || ' ' || COALESCE(next_step, '') || ' ' || tags) LIKE @q ESCAPE '\\'`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM papers ${clause}`).get(args).n;
    const off = clampOffset(offset);
    const lim = limitOrDefault(limit, LIST_MAX, LIST_MAX);
    const rows = db.prepare(`SELECT * FROM papers ${clause} ORDER BY ${STATUS_ORDER}, deadline IS NULL, deadline, title COLLATE NOCASE, id LIMIT @lim OFFSET @off`).all({ ...args, lim, off });
    return { total, offset: off, limit: lim, papers: rows.map((r) => brief(db, r)) };
}

function get(db, ref, { rev } = {}) {
    const row = need(db, ref);
    if (rev == null || rev === '' || Number(rev) === row.current_rev) return { ...shape(db, row), revisions: row.current_rev };
    const r = findRevision(db, REVISIONS, row.id, rev);
    if (!r) throw bad('no_revision', `Revision ${String(rev).slice(0, 10)} does not exist.`, 404);
    const snap = JSON.parse(r.snapshot);
    const old = { ...row, ...Object.fromEntries(Object.keys(snap).filter((k) => !['projects'].includes(k)).map((k) => [k, JSON_FIELDS.includes(k) ? JSON.stringify(snap[k]) : snap[k]])), current_rev: r.rev, updated_at: r.at, updated_by: r.actor };
    const out = shape(db, old);
    out.projects = (snap.projects || []).map((s) => { const p = db.prepare('SELECT slug, title FROM projects WHERE slug = ? COLLATE NOCASE').get(s); return p ? { slug: p.slug, title: p.title } : { slug: s, title: null }; });
    return { ...out, revisions: row.current_rev };
}

// Where is it: a title, slug, venue, tag or a piece of the brief -> matching papers, best first.
function locate(db, q, { limit = 10 } = {}) {
    const raw = line(q, 'q', 200);
    if (!raw) throw fieldErr('bad_request', 'q is required.', 'q');
    const n = raw.toLowerCase();
    const scored = [];
    for (const r of db.prepare('SELECT * FROM papers').all()) {
        const f = editable(r, db);
        let score = 0;
        let why = null;
        const hit = (s, pts, w) => { if (s && String(s).toLowerCase().includes(n) && pts > score) { score = pts; why = w; } };
        if (r.slug === n || r.title.toLowerCase() === n) { score = 100; why = 'name'; }
        hit(r.slug, 80, 'slug'); hit(r.title, 70, 'title'); hit(f.venue, 50, 'venue'); hit(f.tags.join(' '), 40, 'tag');
        hit(f.co_authors.join(' '), 35, 'co-author'); hit(f.brief, 20, 'brief'); hit(f.next_step, 20, 'next step');
        if (score) scored.push({ score, row: r, why });
    }
    scored.sort((a, b) => b.score - a.score || a.row.title.localeCompare(b.row.title));
    return { q: raw, matches: scored.slice(0, limitOrDefault(limit, 10, 50)).map((s) => ({ ...brief(db, s.row), matched: s.why })) };
}

function history(db, ref) {
    const row = need(db, ref);
    return db.prepare('SELECT rev, source, actor, note, at FROM paper_revisions WHERE paper_id = ? ORDER BY rev DESC').all(row.id)
        .map((r) => ({ ...r, current: r.rev === row.current_rev }));
}

function stats(db) {
    const r = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM papers').get();
    return { records: r.n, label: r.n === 1 ? 'paper' : 'papers', lastChange: r.last || null };
}

// Papers page: totals by status and the papers per status, with the nearest deadline. No briefs or logs.
function boardStats(db) {
    const by = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM papers GROUP BY status').all()) by[r.status] = r.n;
    const total = Object.values(by).reduce((a, b) => a + b, 0);
    return { totals: { papers: total, by_status: by } };
}

/* ---------- writes ---------- */

const auditDetail = (r) => ({ id: r.id, ...(r.rev != null ? { rev: r.rev } : {}), ...(r.entry_id != null ? { entry_id: r.entry_id, type: r.type } : {}), ...(r.fields ? { fields: r.fields } : {}) });

function guardAdminOnly(given, admin) {
    if (admin) return;
    if (given.overleaf !== undefined) throw bad('admin_only', 'Only the dashboard changes the Overleaf link.', 403);
    if (PUB_FIELDS.some((k) => given[k] !== undefined)) throw bad('admin_only', 'Only the dashboard and the publications sync change the publication details.', 403);
}

const SHOWN_LOCKED = 'This paper is shown on the website: only the dashboard changes its title and linked projects.';
const guardShown = (row, changed, admin) => { if (!admin && row.show_on_website && changed.some((k) => LOCKED_WHEN_SHOWN.includes(k))) throw bad('published_locked', SHOWN_LOCKED, 403); };

// Two papers cannot share a DOI.
function guardDoi(db, doi, id = 0) {
    const other = doi && db.prepare('SELECT slug FROM papers WHERE doi = ? AND id <> ?').get(doi, id);
    if (other) throw bad('doi_taken', `The paper ${other.slug} already has that DOI.`, 409, { field: 'doi', slug: other.slug });
}

function insert(db, f, { slug, source, actor }) {
    const at = stamp();
    let id;
    try {
        id = Number(db.prepare(`INSERT INTO papers (slug, title, aliases, status, venue, deadline, co_authors, tags, brief, next_step, overleaf, ${PUB_FIELDS.join(', ')}, current_rev, created_at, updated_at, updated_by)
            VALUES (@slug, @title, @aliases, @status, @venue, @deadline, @co_authors, @tags, @brief, @next_step, @overleaf, ${PUB_FIELDS.map((k) => `@${k}`).join(', ')}, 0, @at, @at, @actor)`).run({
            slug, title: f.title, aliases: JSON.stringify(f.aliases), status: f.status, venue: f.venue, deadline: f.deadline, co_authors: JSON.stringify(f.co_authors), tags: JSON.stringify(f.tags),
            brief: f.brief, next_step: f.next_step, overleaf: f.overleaf == null ? null : JSON.stringify(f.overleaf), at, actor: who(actor),
            ...Object.fromEntries(PUB_FIELDS.map((k) => [k, f[k]])),
        }).lastInsertRowid);
    } catch (err) {
        if (!/UNIQUE/.test(String(err.message))) throw err;
        throw bad('exists', 'There is already a paper with that slug.', 409, { slug });
    }
    setProjects(db, id, f.projects);
    return { id, rev: commit(db, id, { source, actor }) };
}

function create(db, input, actor, { admin = false, source = 'create', visible = null } = {}) {
    const given = input || {};
    guardAdminOnly(given, admin);
    const f = build(given, DEFAULTS, { allow: ['slug'], db });
    f.co_authors = names.resolve(db, 'papers', f.co_authors, { anyName: admin, visible });
    if (!f.title) throw fieldErr('bad_title', 'title is required (1 to 160 characters).', 'title');
    return db.transaction(() => {
        guardDoi(db, f.doi);
        let slug;
        if (given.slug != null && given.slug !== '') {
            slug = cleanSlug(given.slug);
            if (db.prepare('SELECT 1 FROM papers WHERE slug = ? COLLATE NOCASE').get(slug)) throw bad('exists', 'There is already a paper with that slug.', 409, { slug });
        } else slug = freeSlug(db, slugify(f.title));
        const r = insert(db, f, { slug, source, actor });
        names.sync(db, 'papers', slug, f.co_authors, { visible });
        return { status: 'created', id: r.id, slug, rev: r.rev };
    })();
}

function update(db, ref, input, actor, { admin = false, visible = null } = {}) {
    const given = input || {};
    guardAdminOnly(given, admin);
    if (!Object.keys(given).some((k) => FIELDS.includes(k))) throw bad('bad_request', `Send at least one of: ${FIELDS.join(', ')}.`);
    return db.transaction(() => {
        const row = need(db, ref);
        const was = editable(row, db);
        const f = build(given, was, { db });
        const named = 'co_authors' in given;
        if (named) f.co_authors = names.resolve(db, 'papers', f.co_authors, { stored: was.co_authors, anyName: admin, visible });
        const changed = FIELDS.filter((k) => !same(f[k], was[k]));
        if (named) names.sync(db, 'papers', row.slug, f.co_authors, { visible });
        if (!changed.length) return { status: 'unchanged', id: row.id, slug: row.slug, rev: row.current_rev };
        guardShown(row, changed, admin);
        if (changed.includes('doi')) guardDoi(db, f.doi, row.id);
        write(db, row.id, f);
        recordAliases.syncMirror(db, row.entity_id, was.aliases, f.aliases, actor);
        const rev = commit(db, row.id, { source: 'edit', actor, note: given.note ? String(given.note).slice(0, 200) : null });
        return { status: 'updated', id: row.id, slug: row.slug, rev, fields: changed };
    })();
}

// The dashboard's "Show on website" switch. The first showing gives the public id, which stays with the paper from then on.
function setShown(db, ref, want, actor) {
    if (typeof want !== 'boolean') throw fieldErr('bad_request', 'show is true or false.', 'show');
    return db.transaction(() => {
        const row = need(db, ref);
        if ((row.show_on_website === 1) === want) return { status: 'unchanged', id: row.id, slug: row.slug, rev: row.current_rev };
        const publicId = row.public_id != null || !want ? row.public_id : require('./projects').nextPublicId(db);
        db.prepare('UPDATE papers SET show_on_website = ?, public_id = ? WHERE id = ?').run(want ? 1 : 0, publicId, row.id);
        const rev = commit(db, row.id, { source: 'edit', actor, note: want ? 'Shown on the website' : 'Taken off the website' });
        return { status: 'updated', id: row.id, slug: row.slug, rev, fields: ['show_on_website'], show_on_website: want, public_id: publicId };
    })();
}

function restore(db, ref, rev, actor, { admin = false, visible = null } = {}) {
    return db.transaction(() => {
        const row = need(db, ref);
        const target = rev == null || rev === '' ? row.current_rev : toId(rev);
        const old = target && findRevision(db, REVISIONS, row.id, target);
        if (!old) throw bad('no_revision', `Revision ${String(rev).slice(0, 10)} does not exist.`, 404);
        const snap = JSON.parse(old.snapshot);
        const now = editable(row, db);
        const input = Object.fromEntries(FIELDS.filter((k) => k in snap).map((k) => [k, snap[k]]));
        // A project deleted since is not brought back.
        if (input.projects) input.projects = input.projects.filter((s) => db.prepare('SELECT 1 FROM projects WHERE slug = ? COLLATE NOCASE').get(s));
        // Nor is a file deleted since: the current one stays.
        for (const k of Object.keys(PUB_FILES)) if (input[k] && !db.prepare('SELECT 1 FROM portfolio_media WHERE name = ? LIMIT 1').get(input[k])) delete input[k];
        const was = build(input, now, { db });
        const changed = FIELDS.filter((k) => !same(was[k], now[k]));
        if (!changed.length) return { status: 'unchanged', id: row.id, slug: row.slug, rev: row.current_rev };
        if (!admin && changed.includes('overleaf')) throw bad('admin_only', 'Only the dashboard changes the Overleaf link.', 403);
        if (!admin && changed.some((k) => PUB_FIELDS.includes(k))) throw bad('admin_only', 'Only the dashboard changes the publication details.', 403);
        guardShown(row, changed, admin);
        if (changed.includes('doi')) guardDoi(db, was.doi, row.id);
        write(db, row.id, was);
        recordAliases.syncMirror(db, row.entity_id, now.aliases, was.aliases, actor);
        if (changed.includes('co_authors')) names.sync(db, 'papers', row.slug, was.co_authors, { visible });
        return { status: 'updated', id: row.id, slug: row.slug, rev: commit(db, row.id, { source: 'restore', actor, note: `Restored revision ${old.rev}` }), fields: changed };
    })();
}

/* ---------- log: append-only ---------- */

const logRow = (r) => ({ id: r.id, at: r.at, type: r.type, text: r.text, actor: r.actor });
const logType = (v) => {
    if (v == null || v === '') return null;
    if (!LOG_TYPES.includes(v)) throw fieldErr('bad_type', `type must be one of: ${LOG_TYPES.join(', ')}.`, 'type');
    return v;
};

function logList(db, ref, { before, limit, type } = {}) {
    const row = need(db, ref);
    const t = logType(type);
    const lim = limitOrDefault(limit, LOG_PAGE, LOG_PAGE_MAX);
    const where = ['paper_id = @pid'];
    const args = { pid: row.id, lim: lim + 1 };
    if (t) { where.push('type = @type'); args.type = t; }
    const total = db.prepare(`SELECT COUNT(*) AS n FROM paper_log WHERE ${where.join(' AND ')}`).get(args).n;
    if (before != null && before !== '') {
        const b = toId(before) && db.prepare('SELECT at, id FROM paper_log WHERE id = ? AND paper_id = ?').get(toId(before), row.id);
        if (!b) throw fieldErr('bad_before', 'before is the id of an entry of this paper (next_before from the previous page).', 'before');
        where.push('(at < @bat OR (at = @bat AND id < @bid))');
        args.bat = b.at;
        args.bid = b.id;
    }
    const rows = db.prepare(`SELECT * FROM paper_log WHERE ${where.join(' AND ')} ORDER BY at DESC, id DESC LIMIT @lim`).all(args);
    const more = rows.length > lim;
    const page = rows.slice(0, lim);
    return { slug: row.slug, total, entries: page.map(logRow), next_before: more ? page[page.length - 1].id : null };
}

function logAdd(db, ref, input, actor) {
    const given = input || {};
    const text = block(given.text, 'text', LOG_TEXT_MAX);
    if (!text) throw fieldErr('bad_request', 'text is required.', 'text');
    const type = logType(given.type) || 'note';
    return db.transaction(() => {
        const row = need(db, ref);
        const at = stamp();
        const r = db.prepare('INSERT INTO paper_log (paper_id, at, type, text, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, at, type, text, who(actor), at);
        return { status: 'logged', id: row.id, slug: row.slug, entry_id: Number(r.lastInsertRowid), type, at };
    })();
}

// The tiered read an agent starts from: brief, facts, next step, linked projects, the last 6 log entries cut to 300 characters.
function getCard(db, ref) {
    const row = need(db, ref);
    const { brief: b, slug, title, status, next_step: nextStep, overleaf: _o, ...rest } = get(db, row.slug);
    const log = logList(db, row.slug, { limit: CARD_LOG });
    const cut = (e) => (e.text.length > CARD_LOG_CHARS ? { ...e, text: `${e.text.slice(0, CARD_LOG_CHARS)}…(+${e.text.length - CARD_LOG_CHARS} more chars; use the log action)` } : e);
    return { brief: b, slug, title, status, next_step: nextStep, ...rest, log_total: log.total, log: log.entries.map(cut), log_more: log.next_before != null };
}

/* ---------- permanent delete of the RECORD (admin only: never on /hub or MCP; files stay in git) ---------- */

const linkCount = (db, slug) => count(db, `SELECT COUNT(*) AS n FROM links WHERE (from_domain = 'papers' AND from_id = ?) OR (to_domain = 'papers' AND to_id = ?)`, slug, slug);

function removalPreview(db, ref) {
    const p = need(db, ref);
    return {
        id: p.id, label: p.title,
        counts: { links: linkCount(db, p.slug), revisions: count(db, 'SELECT COUNT(*) AS n FROM paper_revisions WHERE paper_id = ?', p.id), log: count(db, 'SELECT COUNT(*) AS n FROM paper_log WHERE paper_id = ?', p.id) },
    };
}

function remove(db, ref, input) {
    needConfirm(bad, input);
    return db.transaction(() => {
        const pre = removalPreview(db, ref);
        db.prepare('DELETE FROM papers WHERE id = ?').run(pre.id);
        return { status: 'deleted', ...pre };
    })();
}

const removedAuditDetail = (r) => ({ id: r.id, ...r.counts });

module.exports = {
    PaperError, STATUSES, FIELDS, PUB_FIELDS, PUB_FILES, PUB_TYPES, parseDoi, setShown, LIST_MAX, SLUG_MAX, BRIEF_MAX, LOG_TYPES, LOG_TEXT_MAX, CARD_LOG, CARD_LOG_CHARS, OVERLEAF_PUSH,
    build, editable, need, slugify, freeSlug, list, get, getCard, locate, history, stats, boardStats, create, update, restore, auditDetail,
    logList, logAdd, removalPreview, remove, removedAuditDetail, daysLeft, clip,
};
