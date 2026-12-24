// BibTeX export (services/bibtex.js) and the publication lines of the briefing. Every paper here is invented.
process.env.HUB_DB_FILE = ':memory:';
const db = require('../db');
const papers = require('../services/papers');
const { authors, exportOf } = require('../services/bibtex');
const hooks = require('../services/briefingHooks');
const { dismiss } = require('../services/publications');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());
const mk = (slug, f = {}) => papers.create(conn, { title: 'T', slug, status: 'published', ...f }, 't', { admin: true });

test('a conference paper: key from the slug, months, page ranges, protected capitals, escaping', () => {
    mk('quill-xr', {
        title: 'DataQuill: 50% of Feathers & Ink_Pots in XR {draft}', pub_authors: 'Zoë One, B. van der Two', pub_venue: 'Proc. of Q&A #1', publisher: 'IEEE', pages: '10-19', pub_date: '2026-03-01',
        pub_type: 'conference-paper', doi: '10.5555/a_b(1)', pub_url: 'https://x.example/1',
    });
    expect(exportOf(conn, 'quill-xr')).toEqual({ count: 1, missing: [], bibtex: [
        '@inproceedings{quill-xr,', '  title = {{DataQuill:} 50\\% of Feathers \\& Ink\\_Pots in {XR} \\{draft\\}},'.replace('Ink\\_Pots', '{Ink\\_Pots}'), '  author = {Zoë One and B. van der Two},',
        '  booktitle = {Proc. of Q\\&A \\#1},', '  year = {2026},', '  month = mar,', '  pages = {10--19},', '  publisher = {IEEE},', '  doi = {10.5555/a_b(1)}', '}', '',
    ].join('\n') });
});

test('capitals after a digit are kept too; plain words and numbers are not braced', () => {
    mk('three', { title: 'A 3D and 2D study of 50 Feathers' });
    expect(exportOf(conn, 'three').bibtex).toContain('title = {A {3D} and {2D} study of 50 Feathers}');
});

test('author names: suffixes, "Last, First" lists, a name with "and", special characters', () => {
    expect(authors('Ann One, Bo Q. Two, Jr., Cy Three')).toBe('Ann One and Two, Jr., Bo Q. and Cy Three');
    expect(authors('One, Ann; van Two, Bo')).toBe('One, Ann and van Two, Bo');
    expect(authors('Ann One, and Bo Two')).toBe('Ann One and Bo Two');
    expect(authors('Quill and Ink Lab, Ann One')).toBe('{Quill and Ink Lab} and Ann One');
    expect(authors('A~B {x} \\y')).toBe('A\\textasciitilde{}B \\{x\\} \\textbackslash{}y');
});

test('other kinds, missing fields, and only published papers in the full export', () => {
    mk('thesis', { pub_type: 'thesis', venue: 'Somewhere MS thesis', pub_authors: 'A One', pub_date: '2026' });
    mk('bare', { pub_url: 'https://x.example/{a}' });
    mk('newest', { pub_type: 'journal-article', pub_venue: 'J', pub_authors: 'A One', pub_date: '2026-05' });
    papers.create(conn, { title: 'Hidden draft', slug: 'draft', status: 'drafting' }, 't');
    const all = exportOf(conn);
    expect(all.bibtex.match(/^@\w+\{[\w-]+/gm)).toEqual(['@article{newest', '@mastersthesis{thesis', '@misc{bare']);
    expect(all.missing).toEqual([{ slug: 'bare', fields: ['authors', 'date', 'venue'] }]);
    expect(all.bibtex).toContain('  school = {Somewhere MS thesis}');
    expect(all.bibtex).toContain('url = {https://x.example/%7Ba%7D}');
    // the key and the rest stay the same when the title changes
    papers.update(conn, 'newest', { title: 'Another' }, 't', { admin: true });
    expect(exportOf(conn, 'newest').bibtex).toMatch(/^@article\{newest,/);
    expect(() => exportOf(conn, 'nope')).toThrow(/no paper/);
});

test('briefing: citations gained in the last 3 days, and waiting suggestions', () => {
    mk('a');
    const { id } = conn.prepare("SELECT id FROM papers WHERE slug = 'a'").get();
    const add = (count, at) => { conn.prepare("INSERT INTO paper_citations (paper_id, count, source, at) VALUES (?, ?, 'crossref', ?)").run(id, count, at); conn.prepare('UPDATE papers SET citation_count = ? WHERE id = ?').run(count, id); };
    const on = (d) => hooks.papers(conn, { now: new Date(`2026-12-${d}T12:00:00Z`) });
    add(2, '2026-12-10T08:00:00.000Z');
    expect(on(10)).toEqual({ attention: [], upcoming: [] }); // the first count is no gain
    add(3, '2026-12-20T08:00:00.000Z');
    add(5, '2026-12-21T08:00:00.000Z');
    expect(on(21).upcoming).toEqual([{ id: 'papers:a:citations-5', severity: 'info', text: 'T: 3 new citations, 5 in all', ref: { domain: 'papers', id: 'a' } }]);
    expect(on(23).upcoming).toHaveLength(1);
    expect(on(28).upcoming).toEqual([]);
    conn.prepare("INSERT INTO publication_suggestions (work_key, data, created_at, updated_at) VALUES ('orcid:1', '{\"title\":\"X\"}', 'x', 'x')").run();
    expect(on(28).attention).toEqual([{ id: 'papers:suggestions-1', severity: 'attention', count: 1, text: '1 work on your ORCID is not in the hub: approve or dismiss on the Papers page' }]);
    dismiss(conn, 1);
    expect(on(28).attention).toEqual([]);
});
