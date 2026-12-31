// Publications sync (migration 056, services/publications.js) with recorded answers (tests/fixtures/publications.json): no live calls.
process.env.HUB_DB_FILE = ':memory:';

const db = require('../db');
const papers = require('../services/papers');
const pubs = require('../services/publications');
const settings = require('../services/settings');
const recorded = require('./fixtures/publications.json');

const ECHO = '10.1109/vrw70859.2026.00057';
const CARED = '10.1109/vrw70859.2026.00159';
const GAZE = '10.1109/vrw66409.2025.00028';
const ECHO_TITLE = 'DataEcho: Reflective Telemetry Replay for Studying Navigation Strategy Refinement in XR';
const ADMIN = { admin: true };

let conn;
let data;
let fail; // source -> HTTP status or error code
let calls;
beforeEach(() => { conn = db.open(':memory:'); data = JSON.parse(JSON.stringify(recorded)); fail = {}; calls = []; });
afterEach(() => conn.close());

const HOSTS = { 'pub.orcid.org': 'orcid', 'api.crossref.org': 'crossref', 'api.openalex.org': 'openalex', 'api.semanticscholar.org': 'semanticscholar' };
const get = async (url) => {
    const u = new URL(url);
    const source = HOSTS[u.hostname];
    calls.push(source);
    if (typeof fail[source] === 'number') throw Object.assign(new Error('http'), { response: { status: fail[source] } });
    if (fail[source]) throw Object.assign(new Error('net'), { code: fail[source] });
    if (source === 'orcid') return data.orcid;
    const doi = /10\.\d+\/.*$/.exec(decodeURIComponent(u.pathname))[0];
    if (!data[source][doi]) throw Object.assign(new Error('http'), { response: { status: 404 } });
    return data[source][doi];
};
const run = (opts = {}) => pubs.sync(conn, { get, pauseMs: 0, ...opts });
const mk = (extra = {}) => papers.create(conn, { title: ECHO_TITLE, slug: 'echo', status: 'published', ...extra }, 't', ADMIN);
const code = async (fn) => { try { await fn(); } catch (err) { return err.code; } return 'no error'; };
const count = (sql) => conn.prepare(sql).get().n;

describe('filling a paper', () => {
    test('empty fields are filled; status, venue, notes and co-authors stay', async () => {
        mk({ doi: `https://doi.org/${ECHO.toUpperCase()}`, venue: 'My workshop', next_step: 'rest', tags: ['a'] });
        const r = await run();
        expect(r.errors).toEqual({});
        expect(r.papers).toEqual([{ slug: 'echo', doi: ECHO, filled: ['pub_authors', 'abstract', 'pub_venue', 'publisher', 'pages', 'pub_date', 'pub_type', 'pub_url'], differs: [], citations: 2 }]);
        const p = papers.get(conn, 'echo');
        expect(p).toMatchObject({
            doi: ECHO, pub_authors: 'Atit Kharel, M. J. M. Sunny, Aryabrata Basu', publisher: 'IEEE', pages: '272-279', pub_date: '2026-03-21', citation_count: 2,
            pub_venue: '2026 IEEE Conference on Virtual Reality and 3D User Interfaces Abstracts and Workshops (VRW)', venue: 'My workshop', next_step: 'rest', tags: ['a'], status: 'published', co_authors: [], rev: 2,
        });
        expect(p.abstract.split(' ').length).toBeGreaterThan(10);
        expect(calls).not.toContain('semanticscholar');
    });

    test('a filled field is never overwritten; the source value is kept beside it and can be taken', async () => {
        mk({ doi: ECHO, pages: '1-8', title: 'My title' });
        const r = await run();
        expect(r.papers[0].differs).toEqual([
            { field: 'title', yours: 'My title', theirs: ECHO_TITLE, source: 'crossref' }, { field: 'pages', yours: '1-8', theirs: '272-279', source: 'crossref' },
        ]);
        expect(papers.get(conn, 'echo')).toMatchObject({ title: 'My title', pages: '1-8' });
        expect(pubs.details(conn, 'echo').differs.map((d) => d.field)).toEqual(['pages', 'title']);
        pubs.useValue(conn, 'echo', 'pages', 'admin');
        expect(papers.get(conn, 'echo').pages).toBe('272-279');
        expect(pubs.details(conn, 'echo').differs.map((d) => d.field)).toEqual(['title']);
        expect(await code(() => pubs.useValue(conn, 'echo', 'status', 'admin'))).toBe('no_source_value');
    });

    test('a second run changes nothing; the citation history grows only when the number changes', async () => {
        mk({ doi: ECHO });
        await run();
        const { rev } = papers.get(conn, 'echo');
        await run();
        expect(papers.get(conn, 'echo').rev).toBe(rev);
        expect(count('SELECT COUNT(*) AS n FROM paper_citations')).toBe(1);
        data.crossref[ECHO].message['is-referenced-by-count'] = 5;
        await run();
        expect(pubs.details(conn, 'echo').citations.map((c) => c.count)).toEqual([5, 2]);
        expect(papers.get(conn, 'echo')).toMatchObject({ citation_count: 5, rev });
    });

    test('markup and entities are cleaned; a value a field cannot hold is skipped', async () => {
        mk({ doi: ECHO });
        Object.assign(data.crossref[ECHO].message, { abstract: '<jats:title>Abstract</jats:title><jats:p>A &amp; B &lt; C</jats:p>', page: 'x'.repeat(50) });
        await run();
        expect(papers.get(conn, 'echo')).toMatchObject({ abstract: 'A & B < C', pages: null });
    });
});

describe('sources that fail or do not know the DOI', () => {
    test('all down: saved data stays and the errors are reported', async () => {
        mk({ doi: ECHO });
        await run();
        const before = papers.get(conn, 'echo');
        fail = { orcid: 503, crossref: 'ECONNABORTED', openalex: 429 };
        const r = await run();
        expect(r.errors).toEqual({ orcid: 'HTTP 503', crossref: 'ECONNABORTED', openalex: 'Too many requests (HTTP 429)' });
        expect(papers.get(conn, 'echo')).toEqual(before);
        const s = Object.fromEntries(pubs.status(conn).sources.map((x) => [x.source, x]));
        expect(s.crossref.last_error).toBe('ECONNABORTED');
        expect(s.crossref.last_ok_at).toBeTruthy();
        fail = {};
        await run();
        expect(pubs.status(conn).sources.every((x) => !x.last_error)).toBe(true);
    });

    test('CrossRef down: its fields wait for it instead of being filled from OpenAlex', async () => {
        mk({ doi: ECHO });
        fail = { crossref: 500 };
        const r = await run();
        expect(r.papers[0]).toMatchObject({ filled: [], citations: null });
        fail = {};
        expect((await run()).papers[0].filled).toContain('publisher');
    });

    test('CrossRef does not know the DOI: OpenAlex answers, and that is no error', async () => {
        mk({ doi: ECHO });
        delete data.crossref[ECHO];
        const r = await run();
        expect(r.errors).toEqual({});
        expect(papers.get(conn, 'echo')).toMatchObject({ pages: '272-279', pub_date: '2026-03-21', citation_count: 2, publisher: null });
        expect(pubs.details(conn, 'echo').citations[0].source).toBe('openalex');
    });

    test('Semantic Scholar gives the abstract only when the others have none', async () => {
        mk({ doi: ECHO });
        delete data.openalex[ECHO].abstract_inverted_index;
        data.semanticscholar[ECHO].abstract = 'From the third source.';
        await run();
        expect(papers.get(conn, 'echo').abstract).toBe('From the third source.');
    });
});

describe('suggestions', () => {
    test('a title match is only proposed: nothing is linked by itself', async () => {
        mk();
        papers.create(conn, { title: 'DataEcho: Something Else', slug: 'other', status: 'archived' }, 't');
        const dry = await run({ dryRun: true });
        expect(dry.suggestions.map((s) => [s.doi, s.match])).toEqual([[CARED, null], [ECHO, 'echo'], [GAZE, null]]);
        expect(count('SELECT COUNT(*) AS n FROM publication_suggestions')).toBe(0);
        expect(pubs.status(conn).last_run.last_try_at).toBeNull();
        await run();
        expect(papers.get(conn, 'echo').doi).toBeNull();
        expect(pubs.suggestions(conn).suggestions.find((s) => s.doi === ECHO).match).toEqual({ slug: 'echo', title: ECHO_TITLE });
    });

    test('approve links or creates, dismiss stays dismissed, a typed DOI answers its suggestion', async () => {
        mk();
        await run();
        const id = (doi) => pubs.suggestions(conn).suggestions.find((s) => s.doi === doi).id;
        expect(pubs.approve(conn, id(ECHO), { slug: 'echo' }, 'admin')).toMatchObject({ slug: 'echo', created: false });
        expect(papers.get(conn, 'echo').doi).toBe(ECHO);
        const gaze = id(GAZE);
        expect(pubs.approve(conn, gaze, {}, 'admin')).toMatchObject({ created: true });
        expect(await code(() => pubs.approve(conn, gaze, {}, 'admin'))).toBe('decided');
        pubs.dismiss(conn, id(CARED));
        await run();
        expect(pubs.suggestions(conn).count).toBe(0);
        expect(pubs.suggestions(conn, { status: 'dismissed' }).count).toBe(1);
        expect(papers.list(conn).papers).toHaveLength(2);
    });

    test('a DOI typed into the paper answers the pending suggestion', async () => {
        mk();
        await run();
        papers.update(conn, 'echo', { doi: ECHO }, 'admin', ADMIN);
        await run();
        expect(pubs.suggestions(conn, { status: 'approved' }).suggestions[0]).toMatchObject({ doi: ECHO, paper: { slug: 'echo' } });
    });

    test('a proceedings DOI (part-of) is not the DOI of the work', async () => {
        data.orcid.group = data.orcid.group.slice(0, 1);
        data.orcid.group[0]['work-summary'][0]['external-ids']['external-id'][0]['external-id-relationship'] = 'part-of';
        const r = await run();
        expect(r.suggestions).toMatchObject([{ doi: null }]);
        const [s] = pubs.suggestions(conn).suggestions;
        mk();
        expect(await code(() => pubs.approve(conn, s.id, { slug: 'echo' }, 'admin'))).toBe('no_doi');
    });
});

describe('the paper fields', () => {
    test('DOIs and dates are checked, a DOI belongs to one paper, agents cannot write any of it', async () => {
        mk({ doi: ECHO });
        const up = (f, o = ADMIN) => code(() => papers.update(conn, 'echo', f, 'x', o));
        for (const doi of ['nope', '10.1109/../../x', '10.1109/a b', '10.1109/a?b']) expect(await up({ doi })).toBe('bad_doi');
        for (const d of ['2026-13', '2026-02-30', 'March']) expect(await up({ pub_date: d })).toBe('bad_pub_date');
        for (const d of ['2026', '2026-03', '2026-03-21']) expect(await up({ pub_date: d })).toBe('no error');
        expect(await code(() => papers.create(conn, { title: 'B', doi: ECHO }, 'x', ADMIN))).toBe('doi_taken');
        for (const k of papers.PUB_FIELDS) expect(await up({ [k]: null }, {})).toBe('admin_only');
    });

    test('another DOI drops what the sources said about the old one', async () => {
        mk({ doi: ECHO, pages: '1' });
        await run();
        papers.update(conn, 'echo', { doi: CARED }, 'admin', ADMIN);
        expect(pubs.details(conn, 'echo')).toEqual({ differs: [], citations: [], shown_through: [] });
        expect(papers.get(conn, 'echo').citation_count).toBeNull();
    });
});

describe('the timer', () => {
    test('off by default; daily or weekly from the last try; one run at a time', async () => {
        const opts = { get, pauseMs: 0 };
        expect(await pubs.tick(conn, opts)).toBeNull();
        settings.set(conn, 'publications.auto', true);
        expect(await pubs.tick(conn, opts)).toMatchObject({ status: 'synced' });
        expect(await pubs.tick(conn, opts)).toBeNull();
        const later = (days) => Date.now() + days * 86400000 + 1000;
        settings.set(conn, 'publications.every', 'weekly');
        expect(await pubs.tick(conn, { ...opts, now: () => later(1) })).toBeNull();
        expect(await pubs.tick(conn, { ...opts, now: () => later(7) })).toMatchObject({ status: 'synced' });
        const first = run();
        expect(await code(run)).toBe('sync_running');
        await first;
    });

    test('the ORCID iD is checked with its check digit', () => {
        expect(settings.set(conn, 'publications.orcid', 'https://orcid.org/0000-0002-1825-0097').new).toBe('0000-0002-1825-0097');
        expect(() => settings.set(conn, 'publications.orcid', '0000-0002-1825-0098')).toThrow(/ORCID/);
    });
});

describe('the requests themselves', () => {
    const realFetch = global.fetch;
    afterEach(() => { global.fetch = realFetch; });
    const errorsWith = async (answer) => {
        global.fetch = jest.fn(answer);
        return (await pubs.sync(conn, { dryRun: true, pauseMs: 0 })).errors.orcid;
    };

    test('JSON is asked for with no contact details, and with a time limit', async () => {
        expect(await errorsWith(async () => Response.json(data.orcid))).toBeUndefined();
        const [url, init] = global.fetch.mock.calls[0];
        expect(url).toMatch(/^https:\/\/pub\.orcid\.org\//);
        expect(init.headers).toEqual({ Accept: 'application/json', 'User-Agent': 'personal-hub-publications/1.0' });
        expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    test('each failure gives a short line', async () => {
        expect(await errorsWith(async () => new Response('no', { status: 429 }))).toBe('Too many requests (HTTP 429)');
        expect(await errorsWith(async () => new Response('no', { status: 500 }))).toBe('HTTP 500');
        expect(await errorsWith(async () => { throw new DOMException('late', 'TimeoutError'); })).toBe('ECONNABORTED');
        expect(await errorsWith(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); })).toBe('ENOTFOUND');
        expect(await errorsWith(async () => new Response('<html>'))).toBe('unexpected answer');
        expect(await errorsWith(async () => new Response(Buffer.alloc(5 * 1024 * 1024 + 1)))).toBe('ERR_TOO_LARGE');
    });
});
