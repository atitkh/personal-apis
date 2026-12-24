// Press, talks and events as records (migration 058, services/portfolioEntries.js): the public answers stay byte for byte the same, hidden
// entries leak nowhere, and the dashboard can change them. The real file is only read; the canary entry is invented.
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pentries-'));
const KEY = 'g'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = path.join(root, 'hub.db');
const request = require('supertest');
const sharp = require('sharp');
const db = require('../db');
const entries = require('../services/portfolioEntries');
const projects = require('../services/projects');
const papers = require('../services/papers');
const cats = require('../services/projectCategories');
const projection = require('../services/portfolioProjection');
const assets = require('../services/assets');
const media = require('../services/portfolioMedia');
const { importPortfolio } = require('../services/projectsImport');
const app = require('../app');

const conn = db.get();
const H = { 'X-Requested-With': 'hub-admin' };
const BASE = '/admin/api/portfolio/entries';
let agent;
beforeAll(async () => { agent = request.agent(app); await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200); });
afterAll(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
const pub = async (u) => (await request(app).get(`/portfolio/atit${u}`)).text;
const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const file = JSON.parse(fs.readFileSync(projection.ATIT_JSON, 'utf8'));
const byTitle = (t) => entries.list(conn).find((e) => e.title === t);

test('the import files what no project owns, and every public answer stays the same', async () => {
    importPortfolio(conn, { actor: 'test' });
    const before = [await pub(''), await pub('/full')];
    const dry = entries.importFile(conn, { dryRun: true });
    expect(dry.entries.length).toBeGreaterThan(10);
    expect(entries.list(conn)).toEqual([]);
    expect(entries.importFile(conn).entries).toEqual(dry.entries);
    expect([await pub(''), await pub('/full')]).toEqual(before);
    expect(before[0]).toBe(JSON.stringify(file));
    expect(projection.build(conn).highlights).toEqual([]);
    expect(entries.importFile(conn).entries).toEqual([]); // again: nothing
    expect(entries.list(conn).every((e) => e.published === 1 && e.rev === 1)).toBe(true);
});

test('categories of the entries are free to rename now, the publication one is not', () => {
    const id = (n) => cats.all(conn).find((c) => c.name === n).id;
    const n = cats.list(conn).categories.find((c) => c.name === 'In the Media');
    expect(n).toMatchObject({ file_owned: 0 });
    expect(n.highlights).toBeGreaterThan(5);
    expect(code(() => cats.remove(conn, id('In the Media')))).toBe('in_use');
    cats.rename(conn, id('In the Media'), { name: 'Press' }, 't');
    expect(projection.atit(conn).main_categories).toContain('Press');
    expect(entries.list(conn).some((e) => e.categories.includes('In the Media'))).toBe(false);
    cats.rename(conn, id('Press'), { name: 'In the Media' }, 't');
    // locked for the publication cards, whatever the file or the old flag says
    conn.prepare("UPDATE project_categories SET file_owned = 0 WHERE name = 'Research'").run();
    expect(cats.all(conn).find((c) => c.name === 'Research').file_owned).toBe(1);
    expect(() => cats.rename(conn, id('Research'), { name: 'Science' }, 't')).toThrow(/publication card/);
    expect(() => cats.remove(conn, id('Research'))).toThrow(/publication card/);
});

test('create, show, edit, restore, hide, delete; a hidden entry and its files are nowhere public', async () => {
    const { name } = await media.upload(conn, await sharp({ create: { width: 9, height: 9, channels: 3, background: '#123' } }).png().toBuffer());
    const url = `${media.OLD}media/${name}`;
    const body = { title: 'Canary talk', summary: 'canary-summary', page_md: 'canary-page', categories: ['community engagements'], date_text: 'May 2026', image: url, links: ['https://example.com/canary'] };
    const { id } = (await agent.post(BASE).set(H).send(body).expect(201)).body;
    const everything = async () => (await Promise.all(['', '/full', '/publications', '/md?id=61', '/md?id=62'].map(pub))).join('\n');
    expect(await everything()).not.toMatch(/canary/i);
    await request(app).get(`/portfolio/atit/media/${name}`).expect(404);
    expect(assets.list(conn).find((f) => f.name === name)).toMatchObject({ access: 'hidden', unused: false, uses: [{ domain: 'portfolio', published: false }] });

    const last = Math.max(...file.portfolio.map((e) => e.id));
    expect((await agent.put(`${BASE}/${id}/website`).set(H).send({ show: true }).expect(200)).body.public_id).toBe(last + 1);
    const shown = () => projection.entries(conn).find((e) => e.id === last + 1);
    expect(shown()).toEqual({ id: last + 1, image: url, video: '', title: 'Canary talk', description: 'canary-summary', more: true, projectLink: body.links, categories: [], date: 'May 2026', mainCategory: ['Community Engagements'] });
    expect(await pub(`/md?id=${last + 1}`)).toBe('canary-page');
    await request(app).get(`/portfolio/atit/media/${name}`).expect(200);

    await agent.patch(`${BASE}/${id}`).set(H).send({ title: 'Other talk' }).expect(200);
    expect(shown().title).toBe('Other talk');
    for (const bad of [{ title: '' }, { categories: ['Nope'] }, { status: 'active' }, { published: 1 }, { public_id: 3 }]) await agent.patch(`${BASE}/${id}`).set(H).send(bad).expect(400);
    await agent.post(`${BASE}/${id}/restore`).set(H).send({ rev: 1 }).expect(200);
    expect((await agent.get(`${BASE}/${id}`).expect(200)).body).toMatchObject({ title: 'Canary talk', published: 1, rev: 4 });
    expect((await agent.get(`${BASE}/${id}?rev=3`).expect(200)).body.title).toBe('Other talk');

    // a replaced file is followed here too
    const next = await media.replace(conn, name, await sharp({ create: { width: 9, height: 9, channels: 3, background: '#456' } }).png().toBuffer(), 't');
    expect(shown().image).toContain(next.name);

    await agent.put(`${BASE}/${id}/website`).set(H).send({ show: false }).expect(200);
    expect(await everything()).not.toMatch(/canary/i);
    await request(app).get(`/portfolio/atit/md?id=${last + 1}`).expect(404);
    await agent.delete(`${BASE}/${id}`).set(H).send({}).expect(400);
    await agent.delete(`${BASE}/${id}`).set(H).send({ confirm: true }).expect(200);
    await agent.get(`${BASE}/${id}`).expect(404);
    expect(projects.nextPublicId(conn)).toBe(last + 2);
    expect(JSON.stringify(conn.prepare("SELECT detail FROM audit_log WHERE action LIKE 'portfolio_entry%'").all())).not.toMatch(/canary/i);
});

test('a deleted record does not come back from the old copy in the file', async () => {
    const e = entries.list(conn).find((x) => x.public_id != null);
    entries.remove(conn, e.id, { confirm: true });
    const p = conn.prepare('SELECT slug, public_id FROM projects WHERE public_id = 3').get();
    projects.remove(conn, p.slug, { confirm: true });
    const ids = projection.entries(conn).map((x) => x.id);
    expect(ids).not.toContain(e.public_id);
    expect(ids).not.toContain(3);
    expect(entries.importFile(conn).entries).toEqual([]);
    // 3 has a page in the older md folder: it is gone with the record, on the site and for agents
    expect(fs.existsSync(path.join(projection.MD_DIR, '3.md'))).toBe(true);
    expect((await request(app).get('/portfolio/atit/md?id=3')).status).toBe(404);
    expect(projection.page(3, conn).text).toBeNull();
    const paper = papers.create(conn, { title: 'P' }, 't', { admin: true });
    papers.setShown(conn, paper.slug, true, 't');
    const was = papers.get(conn, paper.slug).public_id;
    papers.remove(conn, paper.slug, { confirm: true });
    expect(projects.nextPublicId(conn)).toBe(was + 1);
});

test('featured: ordered, only what is on the website goes out, a deleted record leaves', async () => {
    const put = (ids) => agent.put('/admin/api/portfolio/featured').set(H).send({ ids });
    const out = async () => JSON.parse(await pub('/full')).featured;
    const site = projection.entries(conn).map((e) => e.id);
    const own = entries.list(conn).find((e) => e.published).public_id;
    const [a, b] = site.filter((id) => id !== own);
    expect(await out()).toEqual([]);
    await put([b, own, a]).expect(200);
    expect(await out()).toEqual([b, own, a]);
    expect((await agent.get('/admin/api/portfolio/board')).body.items.find((x) => x.public_id === own).featured).toBe(2);
    for (const bad of [[a, a], [99999], ['1'], 'x', undefined, site.slice(0, 13)]) await put(bad).expect(400);
    const { id } = entries.list(conn).find((e) => e.public_id === own);
    entries.setShown(conn, id, false, 't');
    expect(await out()).toEqual([b, a]);
    await put([own, b, a]).expect(200); // one hidden since may stay
    expect(await out()).toEqual([b, a]);
    entries.remove(conn, id, { confirm: true });
    await put([a, b]).expect(200);
    expect(conn.prepare('SELECT COUNT(*) AS n FROM portfolio_featured').get().n).toBe(2);
    await request(app).put('/admin/api/portfolio/featured').set(H).send({ ids: [] }).expect(401);
    await put([]).expect(200);
});

test('needs an admin session', async () => {
    await request(app).get(BASE).expect(401);
    await request(app).post(BASE).set(H).send({ title: 'x' }).expect(401);
    expect(byTitle('x')).toBeUndefined();
});

test('the board lists what the website shows, and what is hidden, with what is missing', async () => {
    const { items, categories } = (await agent.get('/admin/api/portfolio/board').expect(200)).body;
    const onSite = projection.full(conn).portfolio.map((e) => e.id).sort();
    expect(items.filter((x) => x.shown).map((x) => x.public_id).sort()).toEqual(onSite);
    expect(categories.map((c) => c.name)).toContain('In the Media');
    const { id } = entries.create(conn, { title: 'Bare', date_text: 'May 2099' }, 't');
    const find = async () => (await agent.get('/admin/api/portfolio/board')).body.items.find((x) => x.kind === 'entry' && x.ref === id);
    expect(await find()).toMatchObject({ shown: false, missing: [] });
    entries.setShown(conn, id, true, 't');
    expect(await find()).toMatchObject({ shown: true, missing: ['picture', 'description', 'links'] });
    const paper = papers.create(conn, { title: 'Board paper', doi: '10.5555/board' }, 't', { admin: true });
    const all = (await agent.get('/admin/api/portfolio/board')).body.items;
    expect(all.find((x) => x.ref === paper.slug)).toMatchObject({ kind: 'paper', shown: false, links: 1, through: [] });
    await request(app).get('/admin/api/portfolio/board').expect(401);
});
