// Files that moved from the older portfolio folders to the media store: the old address forwards, follows a replacement and
// the publish state, and a paper's files are public while the paper is.
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oldlinks-'));
process.env.HUB_DB_FILE = path.join(root, 'hub.db');
process.env.ADMIN_KEY = 'q'.repeat(40);
const request = require('supertest');
const sharp = require('sharp');
const db = require('../db');
const media = require('../services/portfolioMedia');
const assets = require('../services/assets');
const papers = require('../services/papers');
const importer = require('../scripts/portfolio-media-import');
const links = require('../scripts/portfolio-media-links');
const app = require('../app');

const conn = db.get();
afterAll(() => { db.close && db.close(); fs.rmSync(root, { recursive: true, force: true }); });
const get = (u) => request(app).get(u);
const DOI = '10.1109/vrw70859.2026.00159';
const IMG = `${media.OLD}img?id=dataecho`;
const setPublished = (v) => conn.prepare("UPDATE projects SET published = ? WHERE slug = 'mover'").run(v);

test('import, switch, forward, unpublish and replace', async () => {
    const now = new Date().toISOString();
    conn.prepare("INSERT INTO projects (public_id, slug, title, status, published, image, page_md, created_at, updated_at, updated_by) VALUES (960, 'mover', 'Mover', 'active', 1, ?, ?, ?, ?, 'test')").run(IMG, `![x](${media.OLD}gif?id=vortex-axis-idle)`, now, now);
    const before = assets.list(conn);
    const of = (list, group, name) => list.find((f) => f.group === group && f.name === name);
    expect(of(before, 'portfolio-pdf', `${DOI}.pdf`)).toMatchObject({ access: 'public' });
    expect((await get('/portfolio/atit/img?id=dataecho')).headers['content-type']).toBe('image/png');

    const dry = await importer.run(conn, { own: true });
    expect(dry.filter((r) => r.error)).toEqual([]);
    expect(media.oldLinks(conn).size).toBe(0);
    await importer.run(conn, { own: true, copy: true });
    expect(importer.collectOwn(conn).size).toBe(0);
    links.switchProjects(conn, { apply: true });
    const p = conn.prepare("SELECT image, page_md FROM projects WHERE slug = 'mover'").get();
    expect(`${p.image} ${p.page_md}`).not.toMatch(/\?id=/);

    const name = p.image.split('/').pop();
    const fwd = await get('/portfolio/atit/img?id=dataecho');
    expect(fwd.status).toBe(302);
    expect(fwd.headers.location).toBe(`/portfolio/atit/media/${name}`);
    expect(fwd.headers['access-control-allow-origin']).toBe('*');
    expect((await get(fwd.headers.location)).status).toBe(200);
    const after = assets.list(conn);
    expect(of(after, 'portfolio-img', 'dataecho.png')).toMatchObject({ kept: name, unused: false, access: 'public' });

    // The paper's old address opens its PDF, byte for byte the same, once the paper is on the website.
    const pdfName = media.oldLinks(conn).get(`pdf:${DOI}`);
    papers.create(conn, { title: 'A paper', slug: 'a-paper', doi: DOI, pub_pdf: pdfName }, 'test', { admin: true });
    expect((await get(`/portfolio/atit/pdf?id=${DOI}`)).status).toBe(404);
    papers.setShown(conn, 'a-paper', true, 'test');
    const pdf = await get(`/portfolio/atit/pdf?id=${DOI}`).redirects(1).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.equals(fs.readFileSync(path.join(__dirname, `../routes/portfolio/atit/pdf/${DOI}.pdf`)))).toBe(true);

    // Unpublishing closes the old address as well.
    setPublished(0);
    expect((await get('/portfolio/atit/img?id=dataecho')).status).toBe(404);
    setPublished(1);

    // A replaced file is what the old address shows, and the one before it can be deleted.
    const next = await media.replace(conn, name, await sharp({ create: { width: 30, height: 30, channels: 3, background: '#123456' } }).png().toBuffer(), 'test');
    expect((await get('/portfolio/atit/img?id=dataecho')).headers.location).toBe(`/portfolio/atit/media/${next.name}`);
    expect(of(assets.list(conn), 'portfolio', name)).toMatchObject({ unused: true });
    expect(assets.remove(conn, 'portfolio', name, 'test')).toEqual({ deleted: true });
    // A file that never moved answers as before.
    expect((await get('/portfolio/atit/img?id=vortex-axis')).status).toBe(200);
}, 180000);
