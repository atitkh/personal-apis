// The portfolio's stored media: what may be stored, what the public may read, the backup copy, and the import script.
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmedia-'));
process.env.HUB_DB_FILE = path.join(root, 'hub.db');
process.env.ADMIN_KEY = 'm'.repeat(40);

const request = require('supertest');
const sharp = require('sharp');
const db = require('../db');
const media = require('../services/portfolioMedia');
const importer = require('../scripts/portfolio-media-import');
const app = require('../app');

const conn = db.get();
afterAll(() => { db.close && db.close(); fs.rmSync(root, { recursive: true, force: true }); });

const URL_OF = (name) => `https://api.atitkharel.com.np/portfolio/atit/media/${name}`;
const get = (name) => request(app).get(`/portfolio/atit/media/${name}`);
const png = (r) => sharp({ create: { width: 40, height: 30, channels: 3, background: { r, g: 10, b: 10 } } }).png().toBuffer();
function glb() {
    let body = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, meshes: [{ primitives: [] }] }));
    body = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4, 0x20)]);
    const head = Buffer.alloc(20);
    head.write('glTF', 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + body.length, 8);
    head.writeUInt32LE(body.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
    return Buffer.concat([head, body]);
}
// Two frames, 200 and 300 ms.
const gif = async () => Buffer.from('R0lGODlhCAAIAIEAAAAAAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAACAAIAAAIDwABCBxIsKDBgwgTKkwYEAAh+QQBHgABACwAAAAACAAIAIH///8AAAAAAAAAAAAIDwABCBxIsKDBgwgTKkwYEAA7', 'base64');
let next = 900;
function project({ published, ...f }) {
    const now = new Date().toISOString();
    const row = { public_id: next++, slug: `media-${next}`, title: `Media ${next}`, status: 'active', published, created_at: now, updated_at: now, updated_by: 'test', ...f };
    const keys = Object.keys(row);
    conn.prepare(`INSERT INTO projects (${keys.join(',')}) VALUES (${keys.map((k) => `@${k}`).join(',')})`).run(row);
    return row.public_id;
}

test('a file is public only while something published points at it', async () => {
    const { name } = await media.store(conn, await png(1), { sourceUrl: 'https://x.test/1.png' });
    expect(name).toMatch(/^[a-f0-9]{16}\.webp$/);
    const none = await get(name);
    expect(none.status).toBe(404);
    expect(none.headers['cache-control']).toBe('no-store');
    const id = project({ published: 0, image: URL_OF(name) });
    expect((await get(name)).status).toBe(404);
    conn.prepare('UPDATE projects SET published = 1 WHERE public_id = ?').run(id);
    const res = await get(name);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['cache-control']).toMatch(/max-age=31536000.*s-maxage=3600.*immutable/);
    // A page counts too; a private field does not.
    conn.prepare('UPDATE projects SET image = NULL, page_md = ? WHERE public_id = ?').run(`![x](${URL_OF(name)})`, id);
    expect((await get(name)).status).toBe(200);
    conn.prepare('UPDATE projects SET page_md = NULL, notes_md = ? WHERE public_id = ?').run(URL_OF(name), id);
    expect((await get(name)).status).toBe(404);
});

test('the website\'s own files are public, uncompressed so their size is known, and answer ranges', async () => {
    const { name } = await media.store(conn, glb(), { sourceUrl: 'https://x.test/room.glb', site: true });
    const res = await get(name).set('Accept-Encoding', 'gzip');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('model/gltf-binary');
    expect(Number(res.headers['content-length'])).toBe(glb().length);
    expect((await get(name).set('Range', 'bytes=0-3')).status).toBe(206);
});

test('names that are not stored files answer 404', async () => {
    for (const n of ['..%2f..%2fhub.db', 'hub.db', `${'a'.repeat(16)}.webp`, `${'a'.repeat(16)}.html`]) expect((await get(n)).status).toBe(404);
});

test('the kind comes from the bytes; animations keep their frames and timing', async () => {
    const a = await media.prepare(await gif());
    expect(a).toMatchObject({ ext: 'webp', animated: true });
    expect(await sharp(a.data, { animated: true }).metadata()).toMatchObject({ pages: 2, delay: [200, 300] });
    expect((await media.prepare(Buffer.from('86168796f6d6963600', 'hex'))).ext).toBe('env');
    for (const junk of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('<html></html>'), Buffer.alloc(0)]) {
        await expect(media.prepare(junk)).rejects.toMatchObject({ code: 'bad_media' });
    }
});

test('storing the same address again drops the old file; the backup copy follows', async () => {
    const one = await media.store(conn, await png(50), { sourceUrl: 'https://x.test/again.png' });
    const two = await media.store(conn, await png(90), { sourceUrl: 'https://x.test/again.png' });
    expect(media.pathFor(conn, one.name)).toBeNull();
    const dest = path.join(root, 'backup');
    expect(media.mirrorTo(conn, dest).copied).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(dest, 'portfolio-media', two.name))).toBe(true);
});

test('the import finds outside media, writes nothing in a dry run, and only copies with copy', async () => {
    const id = project({
        published: 1, image: 'https://i.test/a.png', video: 'https://i.test/dead.gif',
        links: JSON.stringify(['https://i.test/b.png', 'https://i.test/page']),
        page_md: '![b](https://img.shields.io/x) <img width="3" src="https://i.test/c.gif"> ![own](https://api.atitkharel.com.np/portfolio/atit/img?id=1)',
    });
    const all = importer.collect(conn, ['https://i.test/room.glb']);
    const mine = [...all.keys()].filter((u) => u.startsWith('https://i.test/'));
    expect(mine.sort()).toEqual(['a.png', 'b.png', 'c.gif', 'dead.gif', 'room.glb'].map((f) => `https://i.test/${f}`));
    expect([...all.keys()].some((u) => /shields|api\.atit/.test(u))).toBe(false);
    const files = { 'https://i.test/c.gif': await gif(), 'https://i.test/room.glb': glb() };
    const plain = await png(200);
    const fetchFile = async (u) => { if (u.includes('dead')) throw new Error('HTTP 404'); return files[u] || plain; };
    const count = () => conn.prepare('SELECT COUNT(*) n FROM portfolio_media').get().n;
    const before = count();
    const dry = await importer.run(conn, { siteUrls: ['https://i.test/room.glb'], fetchFile, pause: 0 });
    expect(count()).toBe(before);
    expect(dry.filter((r) => r.error).map((r) => r.url)).toEqual(['https://i.test/dead.gif']);
    await importer.run(conn, { siteUrls: ['https://i.test/room.glb'], fetchFile, pause: 0, copy: true });
    expect(count()).toBe(before + dry.length - 1);
    expect(conn.prepare("SELECT site FROM portfolio_media WHERE source_url = 'https://i.test/room.glb'").get().site).toBe(1);
    expect(conn.prepare('SELECT image FROM projects WHERE public_id = ?').get(id).image).toBe('https://i.test/a.png');
});

test('switching the links changes whole addresses only, shows on the public site, and goes back exactly', async () => {
    const links = require('../scripts/portfolio-media-links');
    const src = 'https://i.test/swap.gif?cid=1&ct=g';
    const { name } = await media.store(conn, await gif(), { sourceUrl: src });
    await media.store(conn, await png(7), { sourceUrl: 'https://i.test/swap.gif' });
    const page = `<img src="${src}"> ![x](${src}) see https://i.test/swap.gif.bak`;
    const id = project({ published: 1, video: src, links: JSON.stringify([src]), page_md: page });
    const read = () => conn.prepare('SELECT video, links, page_md FROM projects WHERE public_id = ?').get(id);
    const was = read();
    links.switchProjects(conn, {});
    expect(read()).toEqual(was);
    links.switchProjects(conn, { apply: true });
    const url = links.BASE + name;
    expect(read()).toMatchObject({ video: url, page_md: `<img src="${url}"> ![x](${url}) see https://i.test/swap.gif.bak` });
    expect(JSON.parse(read().links)).toEqual([url]);
    expect((await get(name)).status).toBe(200);
    links.switchProjects(conn, { back: true, apply: true });
    expect(read()).toEqual(was);
});
