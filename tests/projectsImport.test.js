process.env.HUB_DB_FILE = ':memory:';

// The portfolio import, run on a COPY of routes/portfolio/atit/atit.json and its md folder (never the originals).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const db = require('../db');
const projects = require('../services/projects');
const { importPortfolio, HIGHLIGHT_CATEGORIES } = require('../services/projectsImport');

const SRC = path.join(__dirname, '..', 'routes', 'portfolio', 'atit');
let dir;
let file;
let data;
let conn;

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-import-'));
    file = path.join(dir, 'atit.json');
    fs.copyFileSync(path.join(SRC, 'atit.json'), file);
    fs.cpSync(path.join(SRC, 'md'), path.join(dir, 'md'), { recursive: true });
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const isHighlight = (e) => (e.mainCategory || []).some((c) => HIGHLIGHT_CATEGORIES.includes(c));
const sha = (f) => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const mdFiles = () => fs.readdirSync(path.join(dir, 'md')).sort();

// An entry of the portfolio file rebuilt from a project, in the entry's own key order (what the stage 3 projection does).
function legacyOf(p) {
    const { _legacy, ...extras } = p.extras;
    const values = { id: p.public_id, title: p.title, description: p.summary, image: p.image, video: p.video, projectLink: p.links, categories: p.tech,
        mainCategory: p.categories, date: _legacy.date_number ? Number(p.date_text) : p.date_text, doi: p.doi, ...extras };
    return Object.fromEntries(_legacy.key_order.map((k) => [k, values[k]]));
}

test('imports every entry that is not In the Media / Community Engagements, published and shipped, and skips the highlights', () => {
    const projectsInFile = data.portfolio.filter((e) => !isHighlight(e));
    const highlights = data.portfolio.filter(isHighlight);
    const r = importPortfolio(conn, { file, actor: 'test' });
    expect(r).toMatchObject({ dry_run: false, entries: data.portfolio.length, imported: projectsInFile.length, skipped_highlights: highlights.length, already_present: 0, invalid: 0 });
    expect(r.imported + r.skipped_highlights).toBe(61);
    expect(highlights.map((e) => e.id)).toContain(44);
    expect(r.items.filter((i) => i.action === 'highlight').map((i) => i.public_id)).toEqual(highlights.map((e) => e.id));
    const all = projects.list(conn, { limit: 200 });
    expect(all.total).toBe(projectsInFile.length);
    expect(all.projects.every((p) => p.published === 1 && p.status === 'shipped')).toBe(true);
    const media = projects.list(conn, { q: 'Hindustan Times' });
    expect(media.total).toBe(0);
    expect(conn.prepare('SELECT COUNT(*) AS n FROM project_revisions WHERE source = ?').get('import').n).toBe(projectsInFile.length);
});

test('slugs come from the titles and the duplicate titles are de-duped (TIA Airport, Chabahil)', () => {
    const r = importPortfolio(conn, { file });
    const slugOf = (id) => r.items.find((i) => i.public_id === id).slug;
    expect(slugOf(33)).toBe('tia-airport');
    expect(slugOf(34)).toBe('tia-airport-2');
    expect(slugOf(36)).toBe('chabahil');
    expect(slugOf(37)).toBe('chabahil-2');
    expect(r.slug_dedupes).toBeGreaterThanOrEqual(2);
    expect(r.items.filter((i) => i.deduped).map((i) => i.public_id)).toEqual(expect.arrayContaining([34, 37]));
    expect(slugOf(0)).toBe('nft-viewer-vr');
    expect(new Set(r.items.filter((i) => i.slug).map((i) => i.slug)).size).toBe(r.imported);
    expect(projects.get(conn, 'tia-airport-2')).toMatchObject({ public_id: 34, title: 'TIA Airport', date_text: '2017' });
});

test('page_md comes from md/<id>.md, kind and date_sort are derived, extras keep the passthrough keys', () => {
    importPortfolio(conn, { file });
    const files = mdFiles().filter((f) => /^\d+\.md$/.test(f));
    const withMd = files.map((f) => Number(f.replace('.md', ''))).filter((id) => data.portfolio.some((e) => e.id === id && !isHighlight(e)));
    for (const id of withMd) {
        const p = projects.get(conn, conn.prepare('SELECT slug FROM projects WHERE public_id = ?').get(id).slug);
        expect(p.page_md).toBe(fs.readFileSync(path.join(dir, 'md', `${id}.md`), 'utf8'));
    }
    expect(conn.prepare("SELECT COUNT(*) AS n FROM projects WHERE page_md IS NOT NULL").get().n).toBe(withMd.length);
    expect(projects.get(conn, 'nft-viewer-vr')).toMatchObject({ kind: 'ar-vr', date_sort: '2022', tech: ['HTML', 'CSS', 'JavaScript', 'A-Frame', 'Web3.js'], categories: ['AR/VR', 'Webapp'] });
    const last = data.portfolio.find((e) => e.id === 58);
    expect(projects.get(conn, projects.slugify(last.title)).date_sort).toBe(projects.deriveDateSort(last.date));
    const doi = data.portfolio.find((e) => e.doi);
    expect(conn.prepare('SELECT doi FROM projects WHERE public_id = ?').get(doi.id).doi).toBe(doi.doi);
    const lens = data.portfolio.find((e) => e.lensID);
    expect(conn.prepare('SELECT public_id, extras FROM projects WHERE public_id = ?').get(lens.id).extras).toContain(lens.lensID);
});

test('what the stage 3 projection needs is kept: every imported entry rebuilds to the original, key order and types included', () => {
    importPortfolio(conn, { file });
    let checked = 0;
    for (const entry of data.portfolio.filter((e) => !isHighlight(e))) {
        const row = conn.prepare('SELECT slug FROM projects WHERE public_id = ?').get(entry.id);
        const rebuilt = legacyOf(projects.get(conn, row.slug));
        expect(JSON.stringify(rebuilt)).toBe(JSON.stringify(entry));
        expect(rebuilt).toEqual(entry);
        checked += 1;
    }
    expect(checked).toBeGreaterThan(40);
});

test('idempotent: a second run imports nothing and overwrites nothing', () => {
    const first = importPortfolio(conn, { file });
    projects.update(conn, 'nft-viewer-vr', { next_step: 'keep me', summary: 'edited later' }, 'admin', { admin: true });
    projects.update(conn, 'nft-viewer-vr', { published: 0 }, 'admin', { admin: true });
    const again = importPortfolio(conn, { file });
    expect(again).toMatchObject({ imported: 0, already_present: first.imported, skipped_highlights: first.skipped_highlights, slug_dedupes: 0 });
    expect(projects.get(conn, 'nft-viewer-vr')).toMatchObject({ next_step: 'keep me', summary: 'edited later', published: 0 });
    expect(projects.list(conn, { limit: 200 }).total).toBe(first.imported);
});

test('dry run reports the same counts and writes nothing', () => {
    const dry = importPortfolio(conn, { file, dryRun: true });
    expect(dry.dry_run).toBe(true);
    expect(projects.list(conn).total).toBe(0);
    expect(conn.prepare('SELECT COUNT(*) AS n FROM project_revisions').get().n).toBe(0);
    const real = importPortfolio(conn, { file });
    const { dry_run: _a, ...d } = dry;
    const { dry_run: _b, ...r } = real;
    expect(r).toEqual(d);
});

test('the import only reads: atit.json and the md files are byte for byte the same afterwards', () => {
    const before = { json: sha(file), md: mdFiles().map((f) => sha(path.join(dir, 'md', f))), names: mdFiles() };
    importPortfolio(conn, { file });
    importPortfolio(conn, { file });
    expect({ json: sha(file), md: mdFiles().map((f) => sha(path.join(dir, 'md', f))), names: mdFiles() }).toEqual(before);
});

test('the public id of a new project after the import never collides with the file', () => {
    importPortfolio(conn, { file });
    const max = Math.max(...data.portfolio.map((e) => e.id));
    const slug = projects.create(conn, { title: 'Brand new' }, 't').slug;
    projects.update(conn, slug, { published: 1 }, 'admin', { admin: true, file });
    expect(projects.get(conn, slug).public_id).toBe(max + 1);
});

test('a broken entry is counted, not fatal; a missing md file means no page', () => {
    const tmp = path.join(dir, 'broken.json');
    fs.writeFileSync(tmp, JSON.stringify({ portfolio: [{ id: 900, title: 'No page', description: 'd', projectLink: [], categories: [], mainCategory: ['Webapp'], date: 2021 }, { title: 'No id' }, { id: 'x', title: 'Bad id' }, null] }));
    const r = importPortfolio(conn, { file: tmp, mdDir: path.join(dir, 'nomd') });
    expect(r).toMatchObject({ entries: 4, imported: 1, invalid: 3 });
    expect(projects.get(conn, 'no-page')).toMatchObject({ page_md: null, public_id: 900, date_text: '2021', date_sort: '2021', video: null });
    expect(projects.get(conn, 'no-page').extras._legacy).toEqual({ key_order: ['id', 'title', 'description', 'projectLink', 'categories', 'mainCategory', 'date'], date_number: true });
});

test('the script runs against a database file and a copy of the portfolio (dry run, then real, then again)', () => {
    const dbFile = path.join(dir, 'hub-test.db');
    const run = (...extra) => JSON.parse(execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'import-projects.js'), '--db', dbFile, '--file', file, ...extra],
        { env: { ...process.env, HUB_DB_FILE: dbFile }, encoding: 'utf8' }));
    const dry = run('--dry-run');
    expect(dry).toMatchObject({ dry_run: true });
    const real = run();
    expect(real).toMatchObject({ dry_run: false, imported: dry.imported, already_present: 0 });
    expect(run()).toMatchObject({ imported: 0, already_present: dry.imported });
});
