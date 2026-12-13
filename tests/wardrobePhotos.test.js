// Wardrobe photos: storing, naming, serving and the backup copy. Every item and picture here is invented and generated
// in the test. Files live in a temp folder; the live database is never touched.
const KEY = 'c'.repeat(40);
process.env.ADMIN_KEY = KEY;
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wardrobe-photos-'));
process.env.HUB_DB_FILE = path.join(tmp, 'global', 'hub.db');

const request = require('supertest');
const sharp = require('sharp');
const db = require('../db');
const wardrobe = require('../services/wardrobe');
const photos = require('../services/wardrobePhotos');
const backup = require('../services/backup');
const app = require('../app');

const ME = 'tester';
const H = { 'X-Requested-With': 'hub-admin' };
const png = (width = 1200, height = 600) => sharp({
    create: { width, height, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 0.5 } },
}).png().toBuffer();
const photoFiles = (conn) => fs.readdirSync(photos.photoDir(conn)).filter((f) => f.endsWith('.webp'));

let dir;
let conn;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(tmp, 'case-'));
    conn = db.open(path.join(dir, 'hub.db'));
});
afterEach(() => conn.close());
afterAll(() => db.close());

const item = (c = conn) => wardrobe.createItem(c, { name: 'Linen shirt' }, ME).id;

describe('storing', () => {
    test('stores a WebP no bigger than 800px, keeps alpha, and points the item at it', async () => {
        const id = item();
        const out = await photos.store(conn, id, await png(), ME);
        expect(out.name).toMatch(/^[a-f0-9]{16}\.webp$/);
        const file = path.join(photos.photoDir(conn), out.name);
        const meta = await sharp(file).metadata();
        expect(meta.format).toBe('webp');
        expect(meta.width).toBe(800);
        expect(meta.height).toBeLessThanOrEqual(800);
        expect(meta.hasAlpha).toBe(true);
        expect(out.bytes).toBe(fs.statSync(file).size);
        expect(wardrobe.getItem(conn, id).photo).toBe(out.name);
    });

    test('never enlarges a small picture', async () => {
        const out = await photos.store(conn, item(), await png(100, 50), ME);
        const meta = await sharp(path.join(photos.photoDir(conn), out.name)).metadata();
        expect([meta.width, meta.height]).toEqual([100, 50]);
    });

    test('the same image stored twice gives one file and the same name', async () => {
        const id = item();
        const buf = await png();
        const a = await photos.store(conn, id, buf, ME);
        const b = await photos.store(conn, id, buf, ME);
        expect(b.name).toBe(a.name);
        expect(photoFiles(conn)).toHaveLength(1);
    });

    test('bad input is refused and nothing is stored', async () => {
        const id = item();
        await expect(photos.store(conn, id, Buffer.from('just some text, not a picture'), ME)).rejects.toMatchObject({ code: 'bad_image', status: 400 });
        await expect(photos.store(conn, id, Buffer.alloc(0), ME)).rejects.toMatchObject({ code: 'bad_image' });
        await expect(photos.store(conn, id, Buffer.alloc(photos.MAX_BYTES + 1), ME)).rejects.toMatchObject({ code: 'too_large', status: 413 });
        await expect(photos.store(conn, 9999, await png(), ME)).rejects.toMatchObject({ code: 'not_found', status: 404 });
        expect(wardrobe.getItem(conn, id).photo).toBeNull();
        expect(photoFiles(conn)).toHaveLength(0);
    });
});

describe('paths', () => {
    test('pathFor returns the file for an exact name and null for anything else', async () => {
        const { name } = await photos.store(conn, item(), await png(), ME);
        expect(photos.pathFor(conn, name)).toBe(path.join(photos.photoDir(conn), name));
        const refused = ['../x', `../${name}`, `${name}/..`, '../../hub.db', 'ABCDEF0123456789.webp',
            'abcdef0123456789.png', '0123456789abcdef.webp', '', null, undefined];
        for (const bad of refused) expect(photos.pathFor(conn, bad)).toBeNull();
    });

    test('an in-memory database has no photo folder', () => {
        const mem = db.open(':memory:');
        try {
            expect(() => photos.photoDir(mem)).toThrow(/in-memory/);
            expect(photos.pathFor(mem, '0123456789abcdef.webp')).toBeNull();
        } finally {
            mem.close();
        }
    });
});

describe('mirrorTo', () => {
    test('copies only the missing photos, never overwrites and never deletes', async () => {
        const id = item();
        const a = await photos.store(conn, id, await png(1200, 600), ME);
        const b = await photos.store(conn, id, await png(300, 300), ME);
        const dest = path.join(dir, 'backups');
        const mirror = path.join(dest, 'wardrobe-photos');
        fs.mkdirSync(mirror, { recursive: true });
        fs.writeFileSync(path.join(mirror, a.name), 'old copy');

        expect(photos.mirrorTo(conn, dest)).toEqual({ copied: 1, total: 2 });
        expect(fs.readFileSync(path.join(mirror, a.name), 'utf8')).toBe('old copy');
        expect(fs.existsSync(path.join(mirror, b.name))).toBe(true);
        expect(photos.mirrorTo(conn, dest)).toEqual({ copied: 0, total: 2 });

        fs.unlinkSync(path.join(photos.photoDir(conn), b.name));
        expect(photos.mirrorTo(conn, dest)).toEqual({ copied: 0, total: 1 });
        expect(fs.existsSync(path.join(mirror, b.name))).toBe(true);
    });
});

describe('the database backup', () => {
    test('a scheduled backup also copies the photos next to it', async () => {
        await photos.store(conn, item(), await png(), ME);
        const bdir = path.join(dir, 'backups');
        fs.mkdirSync(bdir, { recursive: true });
        const file = await backup.runOnce(conn, { dir: bdir, force: true });
        expect(fs.existsSync(file)).toBe(true);
        expect(fs.readdirSync(path.join(bdir, 'wardrobe-photos'))).toEqual(photoFiles(conn));
        expect(backup.lastError(conn)).toBeNull();
    });

    test('a photo copy failure is recorded and does not fail the database backup', async () => {
        await photos.store(conn, item(), await png(), ME);
        const bdir = path.join(dir, 'backups');
        fs.mkdirSync(bdir, { recursive: true });
        fs.writeFileSync(path.join(bdir, 'wardrobe-photos'), 'a file where the folder should be');
        const file = await backup.runOnce(conn, { dir: bdir, force: true });
        expect(fs.existsSync(file)).toBe(true);
        expect(backup.lastError(conn).message).toMatch(/^wardrobe photos: /);
    });
});

describe('the photo route', () => {
    test('refuses a request without a session', async () => {
        await request(app).get('/admin/api/wardrobe/photo/0123456789abcdef.webp').expect(401);
    });

    test('serves a stored photo to a signed-in admin with the right headers, and 404s unknown names', async () => {
        const g = db.get();
        const { name } = await photos.store(g, wardrobe.createItem(g, { name: 'Wool scarf' }, ME).id, await png(), ME);
        const agent = request.agent(app);
        await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);

        const res = await agent.get(`/admin/api/wardrobe/photo/${name}`).expect(200);
        expect(res.headers['content-type']).toMatch(/^image\/webp/);
        expect(res.headers['cache-control']).toBe('private, max-age=31536000, immutable');
        expect(Number(res.headers['content-length'])).toBe(fs.statSync(photos.pathFor(g, name)).size);

        await agent.get('/admin/api/wardrobe/photo/0123456789abcdef.webp').expect(404);
        await agent.get('/admin/api/wardrobe/photo/not-a-name.webp').expect(404);
    });
});
