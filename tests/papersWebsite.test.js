// Papers on the public website: the switch, the cards, the allowlist, files, and what must never leave the hub. Everything here is invented.
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paperweb-'));
const KEY = 'g'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = path.join(root, 'hub.db');
const request = require('supertest');
const sharp = require('sharp');
const db = require('../db');
const papers = require('../services/papers');
const projects = require('../services/projects');
const media = require('../services/portfolioMedia');
const assets = require('../services/assets');
const publications = require('../services/publications');
const apiKeys = require('../services/apiKeys');
const app = require('../app');

const conn = db.get();
const ADMIN = { admin: true };
const H = { 'X-Requested-With': 'hub-admin' };
let agent;
let img;
let pdf;
const png = (c) => sharp({ create: { width: 20, height: 20, channels: 3, background: c } }).png().toBuffer();
beforeAll(async () => {
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
    img = (await media.upload(conn, await png('#112233'))).name;
    pdf = (await media.upload(conn, Buffer.from('%PDF-1.4 invented'))).name;
    papers.create(conn, {
        title: 'Quill: An Invented Study of Feathers', slug: 'quill', status: 'drafting', venue: 'canary-venue', brief: 'canary-brief', next_step: 'canary-next', tags: ['canary-tag'],
        aliases: ['canary-alias'], co_authors: ['Canary Coauthor'], overleaf: { project_id: 'canaryoverleaf1' }, doi: '10.5555/quill', pub_authors: 'A. One, B. Two', abstract: 'word '.repeat(200),
        pub_venue: 'Feather Conf', publisher: 'IEEE', pages: '1-9', pub_date: '2026-03-01', pub_type: 'conference-paper', pub_url: 'https://ieee.example/1', pub_image: img, pub_pdf: pdf,
    }, 't', ADMIN);
    papers.logAdd(conn, 'quill', { text: 'canary-log' }, 't');
    papers.create(conn, { title: 'canary-draft title', slug: 'draft', status: 'published', doi: '10.5555/draft', abstract: 'canary-draft-abstract' }, 't', ADMIN);
});
afterAll(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

const get = (u) => request(app).get(`/portfolio/atit${u}`);
const cards = async () => (await get('/publications').expect(200)).body.publications;
const show = (slug, on) => agent.put(`/admin/api/papers/${slug}/website`).set(H).send({ show: on });
const everything = async () => (await Promise.all(['', '/full', '/publications', '/md?id=1'].map(async (u) => (await get(u)).text))).join('\n');
const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };

test('nothing of a paper is public until it is shown, its files included', async () => {
    expect(await cards()).toEqual([]);
    expect(await everything()).not.toMatch(/Quill|canary|5555/);
    await get(`/media/${pdf}`).expect(404);
    expect(assets.list(conn).find((f) => f.name === pdf)).toMatchObject({ unused: false, access: 'hidden', uses: [{ domain: 'papers', id: 'quill', published: false }] });
    papers.update(conn, 'draft', { status: 'accepted' }, 'agent'); // the status never publishes
    expect(await cards()).toEqual([]);
});

test('shown: one card from the allowlist, permanent id, files open', async () => {
    const last = Math.max(...(await get('/full')).body.portfolio.map((e) => e.id));
    const out = (await show('quill', true).expect(200)).body;
    expect(out).toMatchObject({ show_on_website: true, public_id: last + 1 });
    const [card] = await cards();
    const base = `${media.OLD}media/`;
    expect(card).toEqual({
        id: last + 1, image: base + img, video: '', title: 'Quill', description: `${'word '.repeat(200).slice(0, 497)}...`, projectLink: [base + pdf, 'https://ieee.example/1', 'https://doi.org/10.5555/quill'],
        categories: ['Conference Paper', 'IEEE'], date: 'March 01, 2026', rawDate: '2026-03-01', mainCategory: ['Research'], publicationType: 'conference-paper',
        metadata: { fullTitle: 'Quill: An Invented Study of Feathers', doi: '10.5555/quill', abstract: 'word '.repeat(200).trim(), journal: 'Feather Conf', authors: 'A. One, B. Two', citations: 0, isReferencedByCount: 0, publisher: 'IEEE', pages: '1-9' },
    });
    expect((await get('/full')).body.portfolio.at(-1)).toEqual(card);
    expect((await get('')).body.portfolio.map((e) => e.id)).not.toContain(card.id);
    expect(await everything()).not.toMatch(/canary/i);
    await get(`/media/${pdf}`).expect(200);
    await get(`/media/${img}`).expect(200);

    // the id is never given again, and comes back with the paper
    await show('quill', false).expect(200);
    await get(`/media/${pdf}`).expect(404);
    expect(projects.nextPublicId(conn)).toBe(last + 2);
    expect((await show('quill', true)).body.public_id).toBe(last + 1);
});

test('a shown paper: agents cannot change its title or projects, nor the switch', async () => {
    const { key } = apiKeys.create(conn, { name: 'w', scopes: 'papers:read, papers:write' });
    const patch = (body) => request(app).patch('/hub/papers/quill').set('Authorization', `Bearer ${key}`).send(body);
    expect((await patch({ title: 'Other' })).body.error).toBe('published_locked');
    for (const body of [{ pub_image: null }, { abstract: 'x' }]) expect((await patch(body)).body.error).toBe('admin_only');
    for (const body of [{ show_on_website: true }, { public_id: 1 }]) expect((await patch(body)).status).toBe(400);
    expect((await patch({ next_step: 'canary-next' })).status).toBe(200);
    await agent.put('/admin/api/papers/quill/website').set(H).send({ show: 'yes' }).expect(400);
    expect((await patch({ projects: [] })).status).toBe(200); // unchanged
});

test('files and links are checked', () => {
    const up = (f) => code(() => papers.update(conn, 'draft', f, 'admin', ADMIN));
    expect(up({ pub_pdf: img })).toBe('bad_file');
    expect(up({ pub_image: `${'0'.repeat(16)}.webp` })).toBe('bad_file');
    for (const u of ['javascript:alert(1)', 'ftp://x/y', 'nope']) expect(up({ pub_url: u })).toBe('bad_url');
    expect(up({ pub_type: 'toString' })).toBe('bad_pub_type');
});

test('a paper a published project stands for gets no second card; the project carries the citations', async () => {
    const { slug } = projects.create(conn, { title: 'Feather project', published: 1 }, 'admin', ADMIN);
    const entry = async () => (await get('/full')).body.portfolio.find((e) => e.title === 'Feather project');
    conn.prepare("UPDATE papers SET citation_count = 7 WHERE slug = 'quill'").run();
    expect((await cards())[0].metadata.citations).toBe(7);
    papers.update(conn, 'quill', { projects: [slug] }, 'admin', ADMIN);
    expect(await cards()).toEqual([]);
    expect((await entry()).metadata).toEqual({ citations: 7 });
    expect(publications.details(conn, 'quill').shown_through).toEqual([{ slug, title: 'Feather project' }]);
    await get(`/media/${pdf}`).expect(200);
    projects.update(conn, slug, { published: 0 }, 'admin', ADMIN);
    expect(await cards()).toHaveLength(1);

    // by DOI, without the switch: the number and the files, nothing else
    papers.update(conn, 'quill', { projects: [] }, 'admin', ADMIN);
    await show('quill', false);
    projects.update(conn, slug, { published: 1, doi: '10.5555/QUILL' }, 'admin', ADMIN);
    expect((await entry()).metadata).toEqual({ citations: 7 });
    await get(`/media/${pdf}`).expect(200);
    expect(await everything()).not.toMatch(/canary|An Invented Study/i);
    projects.update(conn, slug, { published: 0 }, 'admin', ADMIN);
    await show('quill', true);
});

test('a card with only a year still has a date to sort by', () => {
    papers.update(conn, 'quill', { pub_date: '2026' }, 'admin', ADMIN);
    expect(require('../services/portfolioProjection').publications(conn)[0]).toMatchObject({ date: '2026', rawDate: '2026-01-01' });
    papers.update(conn, 'quill', { pub_date: '2026-03-01' }, 'admin', ADMIN);
});

test('replacing a file moves the paper to the new one; another kind is refused', async () => {
    const before = assets.list(conn).length;
    await expect(media.replace(conn, pdf, await png('#445566'), 't')).rejects.toMatchObject({ code: 'other_kind' });
    expect(assets.list(conn)).toHaveLength(before); // the refused file was not kept
    const next = await media.replace(conn, img, await png('#778899'), 't');
    expect((await cards())[0].image).toContain(next.name);
    expect(assets.list(conn).find((f) => f.name === img)).toMatchObject({ unused: true });
    expect(code(() => assets.remove(conn, 'portfolio', next.name, 't'))).toBe('in_use');
    // an older revision whose file is gone keeps the current file
    assets.remove(conn, 'portfolio', img, 't');
    papers.restore(conn, 'quill', 1, 'admin', ADMIN);
    expect(papers.get(conn, 'quill').pub_image).toBe(next.name);
});
