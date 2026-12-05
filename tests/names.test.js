const KEY = 'n'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const entities = require('../services/entities');
const papers = require('../services/papers');
const projects = require('../services/projects');
const deadlines = require('../services/deadlines');
const names = require('../services/names');
const app = require('../app');

const conn = () => db.get();
const ids = {};
let writer;
let admin;

afterAll(() => db.close());
beforeAll(async () => {
    const make = (kind, name, aliases) => { ids[name] = entities.create(conn(), { kind, name, aliases }, 't').id; };
    make('person', 'Mira Doe', ['MD']);
    make('person', 'Sam Lee');
    make('organization', 'Acme Insurance', ['Acme']);
    writer = apiKeys.create(conn(), { name: 'dl-writer', scopes: 'deadlines:read, deadlines:api-write' }).key;
    admin = request.agent(app);
    await admin.post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: KEY }).expect(200);
});

const linked = (domain, id, rel) => conn().prepare("SELECT to_id FROM links WHERE from_domain = ? AND from_id = ? AND to_domain = 'entities' AND rel = ? ORDER BY to_id")
    .all(domain, String(id), rel).map((r) => Number(r.to_id));
const failure = (fn) => { try { fn(); } catch (e) { return e; } return null; };

describe('entity names', () => {
    test('alias and case become the canonical name; links follow adds and removes', () => {
        const slug = papers.create(conn(), { title: 'A study', co_authors: ['md', 'Mira Doe', 'sam lee'] }, 'agent').slug;
        expect(papers.get(conn(), slug).co_authors).toEqual(['Mira Doe', 'Sam Lee']);
        expect(linked('papers', slug, 'author')).toEqual([ids['Mira Doe'], ids['Sam Lee']]);
        papers.update(conn(), slug, { co_authors: ['Sam Lee'] }, 'agent');
        expect(linked('papers', slug, 'author')).toEqual([ids['Sam Lee']]);
    });

    test('a hand-made link is never removed', () => {
        const id = deadlines.create(conn(), { title: 'Policy', kind: 'insurance', due_date: '2099-01-01', issuer: 'acme' }, 'agent').id;
        expect(deadlines.get(conn(), id).issuer).toBe('Acme Insurance');
        conn().prepare("UPDATE links SET actor = 'admin' WHERE from_domain = 'deadlines' AND from_id = ?").run(String(id));
        deadlines.update(conn(), id, { issuer: null }, 'agent');
        expect(linked('deadlines', id, 'issuer')).toEqual([ids['Acme Insurance']]);
    });

    test('an agent cannot add an unknown name, but a stored one stays; the dashboard can add one', () => {
        const err = failure(() => projects.create(conn(), { title: 'Tool', collaborators: ['Mira Do'] }, 'agent'));
        expect(err).toMatchObject({ status: 400, code: 'unknown_name', extra: { field: 'collaborators', value: 'Mira Do', matches: ['Mira Doe'] } });
        expect(err.message).toContain('ask Atit');
        const slug = projects.create(conn(), { title: 'Tool', collaborators: ['New Person'] }, 'admin', { admin: true }).slug;
        projects.update(conn(), slug, { collaborators: ['New Person', 'MD'] }, 'agent');
        expect(projects.get(conn(), slug).collaborators).toEqual(['New Person', 'Mira Doe']);
        expect(linked('projects', slug, 'collaborator')).toEqual([ids['Mira Doe']]);
        const hidden = failure(() => names.resolve(conn(), 'projects', ['Mira Do'], { visible: ['projects'] }));
        expect(hidden.extra.matches).toEqual([]);
    });

    test('a paper accepts a project by title', () => {
        projects.create(conn(), { title: 'Linked Thing' }, 'agent');
        const slug = papers.create(conn(), { title: 'Another study', projects: ['linked thing'] }, 'agent').slug;
        expect(papers.get(conn(), slug).projects.map((p) => p.slug || p)).toEqual(['linked-thing']);
    });

    test('/hub answers with the error shape', async () => {
        const res = await request(app).post('/hub/deadlines').set('Authorization', `Bearer ${writer}`)
            .send({ title: 'Bill', kind: 'bill', due_date: '2099-01-01', issuer: 'Acme Insurence' }).expect(400);
        expect(res.body).toMatchObject({ error: 'unknown_name', field: 'issuer', value: 'Acme Insurence' });
    });

    test('admin: unknown accepted, unmatched report, suggestions', async () => {
        await admin.post('/admin/api/deadlines').set('X-Requested-With', 'hub-admin')
            .send({ title: 'Water', kind: 'bill', due_date: '2099-01-01', issuer: 'City Water' }).expect(201);
        const un = (await admin.get('/admin/api/names/unmatched').expect(200)).body;
        expect(un.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ field: 'deadlines.issuer', value: 'City Water', record: expect.objectContaining({ domain: 'deadlines', title: 'Water' }) }),
            expect.objectContaining({ field: 'projects.collaborators', value: 'New Person' }),
        ]));
        expect(un.count).toBe(un.items.length);
        papers.create(conn(), { title: 'Tagged', venue: 'CHI', tags: ['hci'] }, 'agent');
        for (const [field, values] of [['paper_tags', ['hci']], ['paper_venues', ['CHI']], ['note_tags', []], ['places', []]]) {
            const res = await admin.get(`/admin/api/suggest?field=${field}`).expect(200);
            expect(res.body).toEqual({ field, values, truncated: false });
        }
        await admin.get('/admin/api/suggest?field=nope').expect(400);
        await request(app).get('/admin/api/names/unmatched').expect(401);
    });
});
