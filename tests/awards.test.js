// Awards (migration 059, services/awards.js): the dashboard's changes, what the public gets, badges, files and leaks. Everything here is invented.
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'awards-'));
const KEY = 'g'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = path.join(root, 'hub.db');
const request = require('supertest');
const db = require('../db');
const awards = require('../services/awards');
const projects = require('../services/projects');
const papers = require('../services/papers');
const media = require('../services/portfolioMedia');
const assets = require('../services/assets');
const projection = require('../services/portfolioProjection');
const app = require('../app');

const conn = db.get();
const ADMIN = { admin: true };
const H = { 'X-Requested-With': 'hub-admin' };
const BASE = '/admin/api/portfolio/awards';
let agent;
beforeAll(async () => { agent = request.agent(app); await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200); });
afterAll(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
const full = async () => (await request(app).get('/portfolio/atit/full').expect(200)).body;
const card = async (title) => (await full()).portfolio.find((e) => e.title === title);

test('add, show, badge, link to a hidden record, delete', async () => {
    const { slug } = projects.create(conn, { title: 'Zephyrbot', published: 1, extras: { win: { hackathon: 'Old badge', position: 2 } } }, 'admin', ADMIN);
    expect((await card('Zephyrbot')).win).toEqual({ hackathon: 'Old badge', position: 2 });
    const pdf = (await media.upload(conn, Buffer.from('%PDF-1.4 certificate'))).name;
    const { id } = (await agent.post(BASE).set(H).send({ title: 'Canary Cup', year: 2020, kind: 'hackathon', place: 1, issuer: 'Club', link: `project:${slug}`, file: pdf }).expect(201)).body;
    expect((await full()).awards).toEqual([]);
    expect(JSON.stringify(await full())).not.toContain('Canary');
    await request(app).get(`/portfolio/atit/media/${pdf}`).expect(404);

    await agent.put(`${BASE}/${id}/website`).set(H).send({ show: true }).expect(200);
    const zephyr = await card('Zephyrbot');
    expect(zephyr.win).toEqual({ hackathon: 'Canary Cup 2020', position: 0 });
    expect((await full()).awards).toEqual([{ title: 'Canary Cup', year: 2020, issuer: 'Club', kind: 'hackathon', place: 1, description: null, file: projection.MEDIA + pdf, entry: zephyr.id }]);
    await request(app).get(`/portfolio/atit/media/${pdf}`).expect(200);
    expect(assets.list(conn).find((f) => f.name === pdf)).toMatchObject({ access: 'public', uses: [{ domain: 'awards', id }] });

    // the linked project goes private: the award stays, without a hint of it
    projects.update(conn, slug, { published: 0 }, 'admin', ADMIN);
    expect((await full()).awards[0].entry).toBeNull();
    expect(JSON.stringify(await full())).not.toContain('Zephyrbot');
    projects.remove(conn, slug, { confirm: true });
    expect(awards.get(conn, id)).toMatchObject({ link: null, title: 'Canary Cup' });

    await agent.delete(`${BASE}/${id}`).set(H).send({}).expect(400);
    await agent.delete(`${BASE}/${id}`).set(H).send({ confirm: true }).expect(200);
    expect((await full()).awards).toEqual([]);
});

test('the best place makes the badge; no place, no badge; papers get one too', async () => {
    const paper = papers.create(conn, { title: 'Feathers' }, 't', ADMIN);
    papers.setShown(conn, paper.slug, true, 't');
    const add = (f) => awards.setShown(conn, awards.create(conn, { year: 2025, kind: 'academic', link: `paper:${paper.slug}`, ...f }, 't').id, true, 't');
    add({ title: 'Honour' });
    expect((await card('Feathers')).win).toBeUndefined();
    add({ title: 'Third', place: 3 });
    add({ title: 'Best Poster', place: 1 });
    expect((await card('Feathers')).win).toEqual({ category: 'Best Poster', position: 0 });
    expect((await full()).awards.map((a) => a.title)).toEqual(['Honour', 'Third', 'Best Poster']);
});

test('an award of a paper shown through a project belongs to the project card', async () => {
    const { slug } = projects.create(conn, { title: 'Carrier', published: 1, doi: '10.5555/carried' }, 'admin', ADMIN);
    const paper = papers.create(conn, { title: 'Carried paper', doi: '10.5555/carried' }, 't', ADMIN);
    const { id } = awards.create(conn, { title: 'Best Paper', year: 2024, kind: 'academic', place: 1, link: `paper:${paper.slug}` }, 't');
    awards.setShown(conn, id, true, 't');
    const c = await card('Carrier');
    expect(c.win).toEqual({ category: 'Best Paper', position: 0 });
    expect((await full()).awards.find((a) => a.title === 'Best Paper').entry).toBe(c.id);
    // without the published project the paper is hidden again, and so is the connection
    projects.update(conn, slug, { published: 0 }, 'admin', ADMIN);
    expect((await full()).awards.find((a) => a.title === 'Best Paper').entry).toBeNull();
});

test('fields are checked, versions kept', async () => {
    const { id } = awards.create(conn, { title: 'V1', year: '2019' }, 't');
    const patch = (b) => agent.patch(`${BASE}/${id}`).set(H).send(b);
    for (const b of [{ title: ' ' }, { year: 19 }, { year: null }, { kind: 'x' }, { place: 4 }, { link: 'project:nope' }, { link: 'award:1' }, { file: 'x.pdf' }, { published: 1 }, { nope: 1 }]) await patch(b).expect(400);
    await patch({ title: 'V2', place: 2 }).expect(200);
    await agent.post(`${BASE}/${id}/restore`).set(H).send({ rev: 1 }).expect(200);
    const one = (await agent.get(`${BASE}/${id}`).expect(200)).body;
    expect(one).toMatchObject({ title: 'V1', year: 2019, kind: 'other', place: null, rev: 3, published: 0 });
    expect(one.history).toHaveLength(3);
    expect((await agent.get(`${BASE}/${id}?rev=2`).expect(200)).body).toMatchObject({ title: 'V2', place: 2 });
    expect(JSON.stringify(conn.prepare("SELECT detail FROM audit_log WHERE action LIKE 'award%'").all())).not.toMatch(/V1|V2|Canary/);
    await request(app).get(BASE).expect(401);
});
