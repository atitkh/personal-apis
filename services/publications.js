// Publications sync (hub note 26, migration 056): fills the publication facts of papers from public sources and proposes works the hub lacks.
//   ORCID             the public works list of the iD in Settings. A work no paper has (by DOI) becomes a suggestion; nothing is linked by title
//                     alone: a paper with the same title is only named as the likely match.
//   CrossRef          title, authors, official venue, publisher, pages, date, citation count.
//   OpenAlex          the abstract, and everything else when CrossRef does not know the DOI.
//   Semantic Scholar  the abstract, when neither of the others has one.
// THE HUB WINS: an empty field is filled, a filled one is never overwritten. What the sources said last is kept in paper_source_values, so a
// different value is shown beside the saved one and a person can take it (useValue). Only citation_count follows the source.
// A FAILED SOURCE changes nothing: saved data stays, its error is shown in Settings, and it is tried again at the next run. While CrossRef
// fails (as opposed to not knowing the DOI) its fields are not filled from OpenAlex, because a filled field would stay that way.
// Status, notes, brief, tags and files are never touched. Requests carry no contact details.
const papers = require('./papers');
const settings = require('./settings');
const { toId } = require('./lib/validate');

const { PaperError, PUB_FIELDS, PUB_FILES, parseDoi } = papers;
const SOURCES = ['orcid', 'crossref', 'openalex', 'semanticscholar'];
const COMPARED = ['title', ...PUB_FIELDS.filter((f) => f !== 'doi' && !PUB_FILES[f])];
const ACTOR = 'publications-sync';
const DAY = 24 * 60 * 60 * 1000;
const TICK_MS = 15 * 60 * 1000;
const SUGGESTION_STATUSES = ['pending', 'approved', 'dismissed'];

const bad = (code, message, status = 400) => new PaperError(status, code, message);
const stamp = () => new Date().toISOString();

/* ---------- requests ---------- */

const doiPath = (doi) => doi.split('/').map(encodeURIComponent).join('/');
const URLS = {
    orcid: (id) => `https://pub.orcid.org/v3.0/${id}/works`,
    crossref: (doi) => `https://api.crossref.org/works/${doiPath(doi)}`,
    openalex: (doi) => `https://api.openalex.org/works/doi:${doiPath(doi)}`,
    semanticscholar: (doi) => `https://api.semanticscholar.org/graph/v1/paper/DOI:${doiPath(doi)}?fields=title,abstract`,
};

const TIMEOUT_MS = 20000;
const MAX_BYTES = 5 * 1024 * 1024;
const failed = (code, response) => Object.assign(new Error(code), { code, response });

// The parsed JSON. An error carries response.status when the source answered with one, else a short code.
async function httpGet(url) {
    try {
        const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'personal-hub-publications/1.0' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!res.ok) {
            if (res.body) res.body.cancel().catch(() => {});
            throw failed(`HTTP_${res.status}`, { status: res.status });
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of res.body || []) {
            size += chunk.length;
            if (size > MAX_BYTES) throw failed('ERR_TOO_LARGE');
            chunks.push(chunk);
        }
        const body = Buffer.concat(chunks).toString('utf8');
        try { return JSON.parse(body); } catch (err) { return body; } // the readers refuse what is not an object
    } catch (err) {
        if (err.name === 'TimeoutError') throw failed('ECONNABORTED');
        if (err.cause && err.cause.code) throw failed(err.cause.code);
        throw err;
    }
}

// One short line without the address.
function errorText(err) {
    const status = err && err.response && err.response.status;
    if (status) return status === 429 ? 'Too many requests (HTTP 429)' : `HTTP ${status}`;
    return String((err && (err.code || err.message)) || 'failed').slice(0, 120);
}

/* ---------- reading the answers: each returns { field: value } with the empty ones left out ---------- */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
// Tags go before entities are decoded, so an escaped < in a title stays text.
const text = (v) => (typeof v !== 'string' ? null : v.replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,5})|(\w+));/gi, (m, d, h, n) => {
        const cp = d ? Number(d) : h ? parseInt(h, 16) : 0;
        if (cp) return cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
        return ENTITIES[String(n).toLowerCase()] || m;
    }).replace(/\s+/g, ' ').trim() || null);
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));
const wholeCount = (n) => (Number.isInteger(n) && n >= 0 ? n : null);
const pad = (n) => String(n).padStart(2, '0');
const dateOf = (y, m, d) => (y ? [String(y), m && pad(m), m && d && pad(d)].filter(Boolean).join('-') : null);

// CrossRef's kinds of work, in the words of papers.PUB_TYPES. One it does not name here is left for a person.
const TYPES = {
    'proceedings-article': 'conference-paper', 'journal-article': 'journal-article', 'posted-content': 'preprint', 'book-chapter': 'book-chapter', book: 'book', monograph: 'book',
    dissertation: 'thesis', report: 'report', dataset: 'dataset',
};

function readCrossref(body) {
    const m = body && body.message;
    if (!m || typeof m !== 'object') throw new Error('unexpected answer');
    const parts = ((m.published || m['published-print'] || m['published-online'] || m.issued || {})['date-parts'] || [])[0] || [];
    const authors = (Array.isArray(m.author) ? m.author : []).map((a) => text(a.name || [a.given, a.family].filter(Boolean).join(' '))).filter(Boolean);
    return {
        values: compact({
            title: text((m.title || [])[0]), pub_authors: authors.join(', '), pub_venue: text((m['container-title'] || [])[0]), publisher: text(m.publisher),
            pages: text(m.page), pub_date: dateOf(...parts), pub_type: TYPES[m.type], pub_url: ((m.resource || {}).primary || {}).URL, abstract: (text(m.abstract) || '').replace(/^abstract[:.\s]+/i, ''),
        }),
        citations: wholeCount(m['is-referenced-by-count']),
    };
}

// OpenAlex stores an abstract as { word: [positions] }.
function abstractOf(index) {
    if (!index || typeof index !== 'object') return null;
    const words = [];
    for (const [w, at] of Object.entries(index)) for (const i of Array.isArray(at) ? at : []) if (Number.isInteger(i) && i >= 0 && i < 5000) words[i] = w;
    return text(words.filter(Boolean).join(' '));
}

function readOpenalex(m) {
    if (!m || typeof m !== 'object') throw new Error('unexpected answer');
    const b = m.biblio || {};
    const authors = (Array.isArray(m.authorships) ? m.authorships : []).map((a) => text(a.author && a.author.display_name)).filter(Boolean);
    return {
        values: compact({
            title: text(m.title), pub_authors: authors.join(', '), pub_venue: text(((m.primary_location || {}).source || {}).display_name),
            pages: b.first_page ? [...new Set([b.first_page, b.last_page].filter(Boolean))].join('-') : null, pub_date: m.publication_date, abstract: abstractOf(m.abstract_inverted_index),
        }),
        citations: wholeCount(m.cited_by_count),
    };
}

// ORCID groups the same work from several places; the first summary is the preferred one.
function readOrcid(body) {
    if (!body || !Array.isArray(body.group)) throw new Error('unexpected answer');
    const works = [];
    for (const g of body.group) {
        const all = Array.isArray(g['work-summary']) ? g['work-summary'] : [];
        const w = all[0];
        const title = w && text(((w.title || {}).title || {}).value);
        if (!title) continue;
        let doi = null;
        for (const s of all) {
            for (const e of ((s['external-ids'] || {})['external-id']) || []) {
                // `part-of` is the DOI of the book or proceedings, not of this work.
                if (!doi && e['external-id-type'] === 'doi' && (e['external-id-relationship'] || 'self') === 'self') doi = parseDoi(e['external-id-value']);
            }
        }
        const d = w['publication-date'] || {};
        const n = (k) => (d[k] && d[k].value) || null;
        works.push({ key: doi ? `doi:${doi}` : `orcid:${w['put-code']}`, doi, title, venue: text((w['journal-title'] || {}).value), date: dateOf(n('year'), n('month'), n('day')), type: text(w.type) });
    }
    return works;
}

/* ---------- one DOI from the sources ---------- */

// note(source, error|null) collects the health of each source. A 404 is an answer ("not known here"), not a failure.
async function ask(get, source, arg, read, note) {
    try {
        const out = read(await get(URLS[source](arg)));
        note(source, null);
        return { ok: true, ...out };
    } catch (err) {
        if (source !== 'orcid' && err && err.response && err.response.status === 404) { note(source, null); return { ok: true, unknown: true, values: {}, citations: null }; }
        note(source, errorText(err));
        return { ok: false, values: {}, citations: null };
    }
}

// { values: { field: { value, source } }, citations: { count, source } | null }
async function lookup(get, doi, note) {
    const cr = await ask(get, 'crossref', doi, readCrossref, note);
    const oa = await ask(get, 'openalex', doi, readOpenalex, note);
    const values = {};
    for (const [f, value] of Object.entries(cr.values)) values[f] = { value, source: 'crossref' };
    for (const [f, value] of Object.entries(oa.values)) {
        if (!values[f] && (cr.unknown || (cr.ok && f === 'abstract'))) values[f] = { value, source: 'openalex' };
    }
    if (!values.abstract && cr.ok && oa.ok) {
        const s2 = await ask(get, 'semanticscholar', doi, (b) => ({ values: compact({ abstract: text(b && b.abstract) }), citations: null }), note);
        if (s2.values.abstract) values.abstract = { value: s2.values.abstract, source: 'semanticscholar' };
    }
    const from = cr.citations != null ? ['crossref', cr.citations] : cr.unknown && oa.citations != null ? ['openalex', oa.citations] : null;
    return { values, citations: from && { source: from[0], count: from[1] } };
}

/* ---------- writing one paper ---------- */

// What a value looks like once saved, or null when the field would refuse it (too long, not a date).
function accepted(field, value) {
    try { return papers.build({ [field]: value }, undefined, {})[field]; } catch (e) { if (e instanceof PaperError) return null; throw e; }
}

function plan(row, found) {
    const fill = {};
    const differs = [];
    for (const f of COMPARED) {
        const v = found.values[f] && accepted(f, found.values[f].value);
        if (!v) continue;
        if (row[f] == null || row[f] === '') fill[f] = v;
        else if (row[f] !== v) differs.push({ field: f, yours: row[f], theirs: v, source: found.values[f].source });
    }
    return { fill, differs };
}

// The row is read again here: it may have been edited while the sources were asked.
function save(db, id, doi, found) {
    return db.transaction(() => {
        const row = db.prepare('SELECT * FROM papers WHERE id = ? AND doi = ?').get(id, doi);
        if (!row) return null;
        const { fill, differs } = plan(row, found);
        const at = stamp();
        const put = db.prepare(`INSERT INTO paper_source_values (paper_id, field, value, source, seen_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (paper_id, field) DO UPDATE SET value = excluded.value, source = excluded.source, seen_at = excluded.seen_at`);
        for (const f of COMPARED) {
            const v = found.values[f] && accepted(f, found.values[f].value);
            if (v) put.run(id, f, v, found.values[f].source, at);
        }
        if (Object.keys(fill).length) papers.update(db, row.slug, { ...fill, note: 'Filled from the publication sources' }, ACTOR, { admin: true });
        const c = found.citations;
        if (c) {
            if (row.citation_count !== c.count) db.prepare('INSERT INTO paper_citations (paper_id, count, source, at) VALUES (?, ?, ?, ?)').run(id, c.count, c.source, at);
            db.prepare('UPDATE papers SET citation_count = ?, citations_at = ? WHERE id = ?').run(c.count, at, id);
        }
        return { fill, differs };
    })();
}

/* ---------- ORCID works the hub does not have ---------- */

const norm = (s) => String(s || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// The one paper without a DOI that has exactly this title (punctuation and case aside); two of them is no match.
function titleMatch(db, title) {
    const n = norm(title);
    const hits = n ? db.prepare('SELECT slug, title FROM papers WHERE doi IS NULL').all().filter((p) => norm(p.title) === n) : [];
    return hits.length === 1 ? hits[0] : null;
}

function fileWorks(db, works, { dryRun }) {
    const out = [];
    const at = stamp();
    db.transaction(() => {
        for (const w of works) {
            const had = db.prepare('SELECT * FROM publication_suggestions WHERE work_key = ?').get(w.key);
            const owner = w.doi && db.prepare('SELECT id FROM papers WHERE doi = ?').get(w.doi);
            if (owner) {
                // Someone typed the DOI into the paper: the suggestion is answered.
                if (had && had.status === 'pending' && !dryRun) db.prepare("UPDATE publication_suggestions SET status = 'approved', paper_id = ?, updated_at = ?, decided_at = ? WHERE id = ?").run(owner.id, at, at, had.id);
                continue;
            }
            if (had && had.status !== 'pending') continue;
            const match = titleMatch(db, w.title);
            out.push({ doi: w.doi, title: w.title, match: match && match.slug, new: !had });
            if (dryRun) continue;
            const data = JSON.stringify({ title: w.title, venue: w.venue, date: w.date, type: w.type });
            if (had) db.prepare('UPDATE publication_suggestions SET data = ?, updated_at = ? WHERE id = ? AND data <> ?').run(data, at, had.id, data);
            else db.prepare('INSERT INTO publication_suggestions (work_key, doi, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(w.key, w.doi, data, at, at);
        }
    })();
    return out;
}

/* ---------- the run ---------- */

let running = false;

function noteState(db, source, error) {
    const at = stamp();
    db.prepare(`INSERT INTO publication_sync (source, last_try_at, last_ok_at, last_error) VALUES (@source, @at, @ok, @error)
        ON CONFLICT (source) DO UPDATE SET last_try_at = @at, last_ok_at = COALESCE(@ok, last_ok_at), last_error = @error`).run({ source, at, ok: error ? null : at, error: error || null });
}

// { dryRun } asks the sources and says what would happen, saving nothing. { slug } refreshes one paper and leaves ORCID alone.
async function sync(db, { dryRun = false, slug = null, get = httpGet, pauseMs = 300 } = {}) {
    if (running) throw bad('sync_running', 'A publications sync is already running.', 409);
    const only = slug == null ? null : papers.need(db, slug);
    if (only && !only.doi) throw bad('no_doi', 'This paper has no DOI.');
    running = true;
    try {
        const health = {};
        const note = (source, error) => { health[source] = health[source] || error; };
        let suggestions = [];
        if (!only) {
            const r = await ask(get, 'orcid', settings.get(db, 'publications.orcid'), (b) => ({ works: readOrcid(b) }), note);
            if (r.ok) suggestions = fileWorks(db, r.works, { dryRun });
        }
        const done = [];
        const rows = only ? [only] : db.prepare('SELECT * FROM papers WHERE doi IS NOT NULL ORDER BY id').all();
        for (const [i, row] of rows.entries()) {
            if (i && pauseMs) await new Promise((res) => { setTimeout(res, pauseMs); });
            const found = await lookup(get, row.doi, note);
            const r = dryRun ? plan(row, found) : save(db, row.id, row.doi, found);
            if (r) done.push({ slug: row.slug, doi: row.doi, filled: Object.keys(r.fill), differs: r.differs, citations: found.citations ? found.citations.count : null });
        }
        const errors = Object.fromEntries(Object.entries(health).filter(([, e]) => e));
        if (!dryRun) {
            for (const [s, e] of Object.entries(health)) noteState(db, s, e);
            if (!only) noteState(db, 'run', Object.keys(errors).length ? 'Some sources failed' : null);
        }
        return { status: dryRun ? 'dry_run' : 'synced', papers: done, suggestions, errors };
    } finally { running = false; }
}

/* ---------- reads for the dashboard ---------- */

// Source values that differ from the saved ones, and the citation history (newest first).
function details(db, ref) {
    const row = papers.need(db, ref);
    const values = db.prepare('SELECT field, value, source, seen_at FROM paper_source_values WHERE paper_id = ? ORDER BY field').all(row.id);
    return {
        differs: values.filter((v) => row[v.field] !== v.value).map((v) => ({ ...v, yours: row[v.field] == null ? null : row[v.field] })),
        // Published projects whose card already stands for this paper on the website.
        shown_through: require('./portfolioProjection').coveredBy(db, row.id),
        citations: db.prepare('SELECT count, source, at FROM paper_citations WHERE paper_id = ? ORDER BY id DESC LIMIT 100').all(row.id),
    };
}

function useValue(db, ref, field, actor) {
    const row = papers.need(db, ref);
    const v = COMPARED.includes(field) && db.prepare('SELECT value, source FROM paper_source_values WHERE paper_id = ? AND field = ?').get(row.id, field);
    if (!v) throw bad('no_source_value', 'The sources have no value for that field.', 404);
    return papers.update(db, row.slug, { [field]: v.value, note: `Taken from ${v.source}` }, actor, { admin: true });
}

function shapeSuggestion(db, r) {
    const d = JSON.parse(r.data);
    const paper = r.paper_id && db.prepare('SELECT slug, title FROM papers WHERE id = ?').get(r.paper_id);
    return { id: r.id, status: r.status, doi: r.doi, ...d, match: r.status === 'pending' ? titleMatch(db, d.title) : null, paper: paper || null, created_at: r.created_at, decided_at: r.decided_at };
}

function suggestions(db, { status = 'pending' } = {}) {
    if (status !== 'all' && !SUGGESTION_STATUSES.includes(status)) throw bad('bad_status', `status must be one of: ${SUGGESTION_STATUSES.join(', ')}, all.`);
    const rows = db.prepare(`SELECT * FROM publication_suggestions ${status === 'all' ? '' : 'WHERE status = ?'} ORDER BY id DESC LIMIT 200`).all(...(status === 'all' ? [] : [status]));
    return { count: rows.length, suggestions: rows.map((r) => shapeSuggestion(db, r)) };
}

function needPending(db, id) {
    const r = toId(id) && db.prepare('SELECT * FROM publication_suggestions WHERE id = ?').get(toId(id));
    if (!r) throw bad('not_found', 'There is no such suggestion.', 404);
    if (r.status !== 'pending') throw bad('decided', `This suggestion was already ${r.status}.`, 409);
    return r;
}

const decide = (db, id, status, paperId) => { const at = stamp(); db.prepare('UPDATE publication_suggestions SET status = ?, paper_id = ?, updated_at = ?, decided_at = ? WHERE id = ?').run(status, paperId, at, at, id); };

// With a slug the work is linked to that paper (its DOI is set); without one a new paper is made. Which one is always the caller's choice.
function approve(db, id, { slug, show = false } = {}, actor) {
    return db.transaction(() => {
        const s = needPending(db, id);
        const d = JSON.parse(s.data);
        let r;
        if (slug != null && slug !== '') {
            const row = papers.need(db, slug);
            if (!s.doi) throw bad('no_doi', 'This work has no DOI, so it cannot be linked to a paper.');
            if (row.doi && row.doi !== s.doi) throw bad('has_doi', 'That paper already has another DOI.', 409);
            r = papers.update(db, row.slug, { doi: s.doi, note: 'Linked to its ORCID work' }, actor, { admin: true });
        } else {
            const title = d.title.length > 160 ? `${d.title.slice(0, 159)}…` : d.title;
            r = papers.create(db, { title, status: 'published', doi: s.doi, pub_venue: s.doi ? null : accepted('pub_venue', d.venue), pub_date: s.doi ? null : accepted('pub_date', d.date) }, actor, { admin: true });
        }
        if (show) papers.setShown(db, r.slug, true, actor);
        decide(db, s.id, 'approved', r.id);
        return { status: 'approved', suggestion_id: s.id, id: r.id, slug: r.slug, rev: r.rev, created: r.status === 'created' };
    })();
}

function dismiss(db, id) {
    const s = needPending(db, id);
    decide(db, s.id, 'dismissed', null);
    return { status: 'dismissed', suggestion_id: s.id };
}

function status(db) {
    const rows = new Map(db.prepare('SELECT * FROM publication_sync').all().map((r) => [r.source, r]));
    const of = (s) => { const r = rows.get(s) || {}; return { last_try_at: r.last_try_at || null, last_ok_at: r.last_ok_at || null, last_error: r.last_error || null }; };
    const due = dueAt(db);
    return {
        orcid: settings.get(db, 'publications.orcid'), auto: settings.get(db, 'publications.auto'), every: settings.get(db, 'publications.every'), running,
        last_run: of('run'), next_run_at: due == null ? null : new Date(Math.max(due, Date.now())).toISOString(), sources: SOURCES.map((s) => ({ source: s, ...of(s) })),
        pending: db.prepare("SELECT COUNT(*) AS n FROM publication_suggestions WHERE status = 'pending'").get().n,
    };
}

/* ---------- the timer ---------- */

// Milliseconds of the next automatic run, or null when it is off.
function dueAt(db) {
    if (!settings.get(db, 'publications.auto')) return null;
    const r = db.prepare("SELECT last_try_at FROM publication_sync WHERE source = 'run'").get();
    return r && r.last_try_at ? Date.parse(r.last_try_at) + (settings.get(db, 'publications.every') === 'weekly' ? 7 : 1) * DAY : 0;
}

async function tick(db, opts = {}) {
    const due = dueAt(db);
    if (running || due == null || (opts.now || Date.now)() < due) return null;
    return sync(db, opts);
}

let started = false;
function start(getDb) {
    if (started) return;
    started = true;
    setInterval(() => { try { tick(getDb()).catch((e) => console.error('publications sync error:', e.code || e.name)); } catch (e) { console.error('publications sync error:', e.code || e.name); } }, TICK_MS).unref();
}

module.exports = { sync, tick, start, status, details, useValue, suggestions, approve, dismiss, SOURCES };
