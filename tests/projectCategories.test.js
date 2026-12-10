// The shared category catalog (migration 029): service rules, the admin API, the validation on projects, the public filter bar.
// Every project in this file is invented; the real portfolio file is only read.
const KEY = 'c'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const db = require('../db');
const projects = require('../services/projects');
const cats = require('../services/projectCategories');
const { importPortfolio } = require('../services/projectsImport');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
const FILE = path.join(__dirname, '..', 'routes', 'portfolio', 'atit', 'atit.json');
const TODAY = JSON.parse(fs.readFileSync(FILE, 'utf8'));
let agent;
beforeAll(async () => {
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => db.close());
const conn = () => db.get();
const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const mk = (title, extra = {}) => projects.create(conn(), { title, ...extra }, 'tester');
const idOf = (name) => conn().prepare('SELECT id FROM project_categories WHERE name = ?').get(name).id;
const publish = (slug, on) => agent.patch(`/admin/api/projects/${slug}`).set(H).send({ published: on ? 1 : 0, confirm: true }).expect(200);
const bar = async () => (await request(app).get('/portfolio/atit').expect(200)).body.main_categories;

describe('the seeded catalog (migration 029)', () => {
    test('is the file main_categories without All, in order; the three file-kept ones are file_owned', () => {
        expect(cats.names(conn())).toEqual(TODAY.main_categories.filter((n) => n !== 'All'));
        expect(cats.all(conn()).filter((c) => c.file_owned).map((c) => c.name)).toEqual(['Research', 'In the Media', 'Community Engagements']);
    });

    test('the column na exists, empty by default, and kind is never written', () => {
        const { slug } = mk('Seed Check');
        expect(projects.get(conn(), slug)).toMatchObject({ na: [], categories: [] });
        expect(projects.get(conn(), slug)).not.toHaveProperty('kind');
        expect(conn().prepare('SELECT kind FROM projects WHERE slug = ?').get(slug).kind).toBeNull();
    });
});

describe('projects hold catalog names only', () => {
    test('unknown name -> 400 unknown_category with the valid list; spelling and repeats are tidied; multi-select', () => {
        expect(code(() => mk('Bad Cat', { categories: ['Nope'] }))).toBe('unknown_category');
        let err;
        try { mk('Bad Cat', { categories: ['AR/VR', 'Nope'] }); } catch (e) { err = e; }
        expect(err.status).toBe(400);
        expect(err.extra.valid).toEqual(cats.names(conn()));
        expect(err.message).toMatch(/AR\/VR, ML, Game/);
        const { slug } = mk('Multi', { categories: ['ar/vr', 'ML', 'AR/VR', 'webapp'] });
        expect(projects.get(conn(), slug).categories).toEqual(['AR/VR', 'ML', 'Webapp']);
        expect(code(() => projects.update(conn(), slug, { categories: ['All'] }, 't'))).toBe('unknown_category');
        expect(projects.update(conn(), slug, { categories: [] }, 't').status).toBe('updated');
    });

    test('kind writes are refused with a hint to use categories; the list filter too', () => {
        let err;
        try { mk('Kinded', { kind: 'tool' }); } catch (e) { err = e; }
        expect(err).toMatchObject({ status: 400, code: 'kind_retired' });
        expect(err.message).toMatch(/categories/);
        const { slug } = mk('Kinded');
        expect(code(() => projects.update(conn(), slug, { kind: null }, 't'))).toBe('kind_retired');
        expect(code(() => projects.list(conn(), { kind: 'tool' }))).toBe('kind_retired');
    });

    test('restore never brings back a name the catalog no longer has', () => {
        const added = cats.create(conn(), { name: 'Temp Cat' }, 'a');
        const { slug } = mk('Restorer', { categories: ['Temp Cat', 'Game'] });
        cats.rename(conn(), added.id, { name: 'Temp Cat 2' }, 'a'); // cascades
        expect(projects.get(conn(), slug).categories).toEqual(['Temp Cat 2', 'Game']);
        projects.update(conn(), slug, { categories: ['Game', 'ML'] }, 't');
        expect(cats.remove(conn(), added.id).status).toBe('deleted');
        expect(projects.restore(conn(), slug, 1, 'a', { admin: true }).status).toBe('updated');
        expect(projects.get(conn(), slug).categories).toEqual(['Game']);
    });
});

describe('catalog CRUD (service)', () => {
    test('create: trimmed, unique without case, never All, capped', () => {
        const r = cats.create(conn(), { name: '  Hardware   Hacks ' }, 'a');
        expect(r).toMatchObject({ status: 'created', name: 'Hardware Hacks' });
        expect(code(() => cats.create(conn(), { name: 'hardware hacks' }, 'a'))).toBe('exists');
        expect(code(() => cats.create(conn(), { name: 'All' }, 'a'))).toBe('bad_name');
        expect(code(() => cats.create(conn(), { name: ' ' }, 'a'))).toBe('bad_name');
        expect(code(() => cats.create(conn(), { name: 'x'.repeat(41) }, 'a'))).toBe('bad_name');
        expect(cats.names(conn()).slice(-1)).toEqual(['Hardware Hacks']);
        cats.remove(conn(), r.id);
    });

    test('rename cascades to every project (a new revision each), keeps the spelling elsewhere, refuses a clash', () => {
        const a = mk('Ren A', { categories: ['Design', 'ML'] });
        const b = mk('Ren B', { categories: ['Design'] });
        mk('Ren C', { categories: ['Game'] });
        const r = cats.rename(conn(), idOf('Design'), { name: 'Art & Design' }, 'admin');
        expect(r).toMatchObject({ status: 'updated', name: 'Art & Design', from: 'Design' });
        expect(r.projects).toBeGreaterThanOrEqual(2);
        expect(projects.get(conn(), a.slug).categories).toEqual(['Art & Design', 'ML']);
        expect(projects.get(conn(), b.slug)).toMatchObject({ categories: ['Art & Design'], rev: 2 });
        expect(projects.history(conn(), b.slug)[0]).toMatchObject({ rev: 2, source: 'edit', note: 'Category Design renamed to Art & Design' });
        expect(code(() => cats.rename(conn(), idOf('Game'), { name: 'ml' }, 'a'))).toBe('exists');
        expect(cats.rename(conn(), idOf('Art & Design'), { name: 'Art & Design' }, 'a').status).toBe('unchanged');
        // a case-only change of its own name is allowed
        expect(cats.rename(conn(), idOf('Art & Design'), { name: 'art & design' }, 'a').status).toBe('updated');
        cats.rename(conn(), idOf('art & design'), { name: 'Design' }, 'a');
        expect(projects.get(conn(), a.slug).categories).toEqual(['Design', 'ML']);
    });

    test('file_owned categories cannot be renamed or deleted; the answer lists the highlights', () => {
        let err;
        try { cats.rename(conn(), idOf('In the Media'), { name: 'Press' }, 'a'); } catch (e) { err = e; }
        expect(err).toMatchObject({ status: 409, code: 'file_owned' });
        expect(err.extra.highlights.length).toBe(TODAY.portfolio.filter((e) => e.mainCategory.includes('In the Media')).length);
        expect(code(() => cats.remove(conn(), idOf('Community Engagements')))).toBe('file_owned');
        expect(code(() => cats.remove(conn(), idOf('Research')))).toBe('file_owned');
    });

    test('delete is refused while a project uses it (the users are listed), then works', () => {
        const made = cats.create(conn(), { name: 'Doomed' }, 'a');
        const { slug } = mk('Uses Doomed', { categories: ['Doomed'], summary: 'x' });
        let err;
        try { cats.remove(conn(), made.id); } catch (e) { err = e; }
        expect(err).toMatchObject({ status: 409, code: 'in_use' });
        expect(err.extra.projects).toEqual([{ slug, title: 'Uses Doomed', published: 0 }]);
        projects.update(conn(), slug, { categories: [] }, 't');
        expect(cats.remove(conn(), made.id)).toMatchObject({ status: 'deleted', name: 'Doomed' });
        expect(code(() => cats.remove(conn(), made.id))).toBe('not_found');
    });

    test('reorder needs every category once; the order is what list and the public bar follow', () => {
        const before = cats.all(conn());
        expect(code(() => cats.reorder(conn(), { order: [before[0].id] }))).toBe('bad_request');
        expect(code(() => cats.reorder(conn(), { order: [...before.map((c) => c.id), before[0].id] }))).toBe('bad_request');
        expect(cats.reorder(conn(), { order: before.map((c) => c.id) }).status).toBe('unchanged');
        const swapped = [...before];
        [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
        expect(cats.reorder(conn(), { order: swapped.map((c) => c.name) }).status).toBe('updated');
        expect(cats.names(conn()).slice(0, 2)).toEqual([before[1].name, before[0].name]);
        cats.reorder(conn(), { order: before.map((c) => c.id) });
        expect(cats.names(conn())).toEqual(before.map((c) => c.name));
    });

    test('list carries counts: projects, published, file highlights', () => {
        const by = Object.fromEntries(cats.list(conn()).categories.map((c) => [c.name, c]));
        expect(by['In the Media']).toMatchObject({ file_owned: 1, projects: 0, published: 0 });
        expect(by['In the Media'].highlights).toBeGreaterThan(0);
        expect(by.Game.highlights).toBe(TODAY.portfolio.filter((e) => e.mainCategory.includes('Game')).length); // no project owns them yet
    });
});

describe('admin API', () => {
    test('needs a session and the header; list, create, rename, reorder, delete with audit', async () => {
        await request(app).get('/admin/api/projects/categories').expect(401);
        await agent.post('/admin/api/projects/categories').send({ name: 'X' }).expect(403);
        const list = (await agent.get('/admin/api/projects/categories').expect(200)).body;
        expect(list.synthetic).toBe('All');
        expect(list.categories.map((c) => c.name)).toEqual(cats.names(conn()));
        const made = (await agent.post('/admin/api/projects/categories').set(H).send({ name: 'Wearables' }).expect(201)).body;
        expect(made).toMatchObject({ status: 'created', name: 'Wearables' });
        await agent.post('/admin/api/projects/categories').set(H).send({ name: 'wearables' }).expect(409);
        await agent.post('/admin/api/projects/categories').set(H).send({}).expect(400);
        const { slug } = mk('Api User', { categories: ['Wearables'] });
        const users = (await agent.get(`/admin/api/projects/categories/${made.id}/projects`).expect(200)).body;
        expect(users).toEqual({ name: 'Wearables', projects: [{ slug, title: 'Api User', published: 0 }] });
        const del = await agent.delete(`/admin/api/projects/categories/${made.id}`).set(H).expect(409);
        expect(del.body).toMatchObject({ code: 'in_use', projects: [{ slug }] });
        const ren = (await agent.patch(`/admin/api/projects/categories/${made.id}`).set(H).send({ name: 'Wearable Tech' }).expect(200)).body;
        expect(ren).toMatchObject({ status: 'updated', from: 'Wearables', name: 'Wearable Tech', projects: 1 });
        expect((await agent.get(`/admin/api/projects/${slug}`).expect(200)).body.categories).toEqual(['Wearable Tech']);
        await agent.patch(`/admin/api/projects/categories/${idOf('Research')}`).set(H).send({ name: 'R' }).expect(409);
        const all = cats.all(conn());
        await agent.post('/admin/api/projects/categories/reorder').set(H).send({ order: all.map((c) => c.id).reverse() }).expect(200);
        await agent.post('/admin/api/projects/categories/reorder').set(H).send({ order: all.map((c) => c.id) }).expect(200);
        await agent.post('/admin/api/projects/categories/reorder').set(H).send({ order: [1] }).expect(400);
        projects.update(conn(), slug, { categories: [] }, 't');
        await agent.delete(`/admin/api/projects/categories/${made.id}`).set(H).expect(200);
        await agent.delete(`/admin/api/projects/categories/${made.id}`).set(H).expect(404);
        const kinds = conn().prepare("SELECT action FROM audit_log WHERE action LIKE 'project_category_%' ORDER BY id").all().map((r) => r.action);
        expect(kinds).toEqual(['project_category_created', 'project_category_renamed', 'project_category_reordered', 'project_category_reordered', 'project_category_deleted']);
    });

    test('a project write with an unknown category is a 400 with the valid list; kind is refused', async () => {
        const r = await agent.post('/admin/api/projects').set(H).send({ title: 'Api Bad', categories: ['Zip'] }).expect(400);
        expect(r.body).toMatchObject({ code: 'unknown_category', valid: cats.names(conn()) });
        const k = await agent.post('/admin/api/projects').set(H).send({ title: 'Api Kind', kind: 'tool' }).expect(400);
        expect(k.body.code).toBe('kind_retired');
        const ok = await agent.post('/admin/api/projects').set(H).send({ title: 'Api Good', categories: ['Game', 'ML'] }).expect(201);
        expect((await agent.get('/admin/api/projects?category=ml').expect(200)).body.projects.map((p) => p.slug)).toContain(ok.body.slug);
        expect((await agent.get('/admin/api/projects?category=Zip').expect(400)).body.code).toBe('unknown_category');
    });
});

describe('the public filter bar (main_categories)', () => {
    test('golden: with the imported data it is exactly the file\'s list, in the same order, and /atit is byte-identical', async () => {
        const res = importPortfolio(conn(), { file: FILE, actor: 'test' });
        expect(res.imported).toBeGreaterThan(40);
        const r = await request(app).get('/portfolio/atit').expect(200);
        expect(r.body.main_categories).toEqual(TODAY.main_categories);
        expect(r.text).toBe(JSON.stringify(TODAY));
    });

    test('leak: a category only unpublished projects use is not in the bar; publishing adds it, unpublishing removes it', async () => {
        const made = cats.create(conn(), { name: 'Zeta Canary' }, 'a');
        const { slug } = mk('Zeta Project', { categories: ['Zeta Canary'], summary: 'canary-zeta-summary' });
        expect(await bar()).toEqual(TODAY.main_categories);
        expect(JSON.stringify((await request(app).get('/portfolio/atit/full').expect(200)).body)).not.toContain('Zeta Canary');
        await publish(slug, true);
        expect(await bar()).toEqual([...TODAY.main_categories, 'Zeta Canary']);
        await agent.post('/admin/api/projects/categories/reorder').set(H).send({ order: [made.id, ...cats.all(conn()).filter((c) => c.id !== made.id).map((c) => c.id)] }).expect(200);
        expect(await bar()).toEqual(['All', 'Zeta Canary', ...TODAY.main_categories.slice(1)]);
        await agent.patch(`/admin/api/projects/categories/${made.id}`).set(H).send({ name: 'Zeta Renamed' }).expect(200);
        const atit = (await request(app).get('/portfolio/atit').expect(200)).body;
        expect(atit.main_categories[1]).toBe('Zeta Renamed');
        expect(atit.portfolio.find((e) => e.title === 'Zeta Project').mainCategory).toEqual(['Zeta Renamed']);
        await publish(slug, false);
        expect(await bar()).toEqual(TODAY.main_categories);
        expect(JSON.stringify((await request(app).get('/portfolio/atit').expect(200)).body)).not.toContain('Zeta');
    });

    test('a category a file highlight uses stays in the bar even with no project; one nobody uses is absent', async () => {
        expect(await bar()).toContain('In the Media'); // only used by highlights kept in the file
        cats.create(conn(), { name: 'Empty One' }, 'a');
        expect(await bar()).not.toContain('Empty One');
    });
});

describe('REST and MCP read the catalog', () => {
    test('MCP projects: categories action lists with counts; agents set categories from the catalog only', () => {
        const mcp = require('../services/mcp/domains/projects');
        const ctx = { db: conn(), key: { name: 'k', scopes: ['projects:read', 'projects:agent-write'] } };
        const out = mcp.run('categories', {}, ctx);
        expect(out.categories.map((c) => c.name)).toEqual(cats.names(conn()));
        const added = mcp.run('add', { title: 'Agent Cats', categories: ['Game'] }, ctx);
        expect(added.status).toBe('created');
        expect(() => mcp.run('edit', { slug: added.slug, categories: ['Made Up'] }, ctx)).toThrow(/not a category/);
        expect(mcp.run('list', { category: 'Game' }, ctx).projects.map((p) => p.slug)).toContain(added.slug);
        const schema = mcp.input(require('zod'), ['list', 'add', 'edit']);
        expect(Object.keys(schema)).not.toContain('kind');
        expect(Object.keys(schema)).toContain('categories');
    });
});
