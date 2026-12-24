// The Assets list: what uses each stored file, who can open it, and that a request never reaches outside the stores.
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-'));
const KEY = 'n'.repeat(40);
process.env.HUB_DB_FILE = path.join(root, 'hub.db');
process.env.ADMIN_KEY = KEY;

const request = require('supertest');
const sharp = require('sharp');
const db = require('../db');
const media = require('../services/portfolioMedia');
const vehicles = require('../services/vehicles');
const vehiclePhotos = require('../services/vehiclePhotos');
const app = require('../app');

const conn = db.get();
const agent = request.agent(app);
const png = (r) => sharp({ create: { width: 900, height: 500, channels: 3, background: { r, g: 1, b: 1 } } }).png().toBuffer();
const get = (q) => agent.get('/admin/api/assets/file').query(q);
const URL_OF = (name) => `https://api.atitkharel.com.np/portfolio/atit/media/${name}`;
beforeAll(async () => { expect((await agent.post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: KEY })).status).toBe(200); });
afterAll(() => { db.close && db.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('needs the admin session', async () => {
    expect((await request(app).get('/admin/api/assets')).status).toBe(401);
    expect((await request(app).get('/admin/api/assets/file')).status).toBe(401);
});

test('lists files with their users, access and unused state', async () => {
    const [a, b, c, d] = await Promise.all([1, 60, 120, 180].map(async (r) => media.store(conn, await png(r), { sourceUrl: `https://x.test/${r}.png`, site: r === 180 })));
    const now = new Date().toISOString();
    const add = conn.prepare("INSERT INTO projects (public_id, slug, title, status, published, image, created_at, updated_at, updated_by) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, 'test')");
    add.run(901, 'shown', 'Shown', 1, URL_OF(a.name), now, now);
    add.run(902, 'private', 'Private', 0, URL_OF(b.name), now, now);
    const car = vehicles.createVehicle(conn, { name: 'Test car' }, 'test').id;
    await vehiclePhotos.store(conn, car, await png(200), 'test');
    const { files } = (await agent.get('/admin/api/assets')).body;
    const of = (n) => files.find((f) => f.name === n.name);
    expect(of(a)).toMatchObject({ group: 'portfolio', type: 'picture', access: 'public', unused: false, source: 'x.test', url: URL_OF(a.name), uses: [{ domain: 'projects', id: 'shown', title: 'Shown' }] });
    expect(of(b)).toMatchObject({ access: 'hidden', unused: false });
    expect(of(c)).toMatchObject({ access: 'hidden', unused: true });
    expect(of(d)).toMatchObject({ access: 'public', unused: false, site: true });
    const photo = files.find((f) => f.group === 'vehicle-photos');
    expect(photo).toMatchObject({ access: 'private', uses: [{ domain: 'vehicles', id: car, title: 'Test car' }] });
    expect(photo.url).toBeUndefined();
    expect(files.filter((f) => f.group === 'portfolio-pdf').length).toBeGreaterThan(0);
    // A hidden file opens here, and only here.
    expect((await get({ group: 'portfolio', name: b.name })).status).toBe(200);
    expect((await request(app).get(`/portfolio/atit/media/${b.name}`)).status).toBe(404);
    const small = await get({ group: 'portfolio', name: b.name, thumb: 1 });
    expect((await sharp(small.body).metadata()).width).toBe(360);
});

test('a name never reaches outside its store', async () => {
    for (const q of [{ group: 'portfolio-img', name: '../atit.json' }, { group: 'portfolio-pdf', name: '../../portfolio.js' }, { group: 'portfolio', name: '../../hub.db' },
        { group: 'constructor', name: 'x' }, { group: 'portfolio-md', name: '15.md' }, {}, { group: ['portfolio-img'], name: ['a', 'b'] }]) expect((await get(q)).status).toBe(404);
});
