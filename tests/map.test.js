const KEY = 'k'.repeat(40);
process.env.ADMIN_KEY = KEY;

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const db = require('../db');
const { createAdminRouter } = require('../routes/admin/admin');

const H = { 'X-Requested-With': 'hub-admin' };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-'));
const file = path.join(dir, 'world.pmtiles');
const bytes = Buffer.alloc(6 * 1024 * 1024, 7); // a made-up file, just over the largest range
bytes.write('PMTiles', 0);

const app = express();
app.use('/admin', createAdminRouter());
const agent = request.agent(app);
const URL = '/admin/api/map/world.pmtiles';
const binary = (res, done) => {
    const parts = [];
    res.on('data', (c) => parts.push(c));
    res.on('end', () => done(null, Buffer.concat(parts)));
};

beforeAll(async () => {
    fs.writeFileSync(file, bytes);
    process.env.MAP_FILE = file;
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('nothing without a login', async () => {
    await request(app).get(URL).set('Range', 'bytes=0-6').expect(401);
    await request(app).get('/admin/api/map/status').expect(401);
});

test('a range is answered with 206, private and cacheable', async () => {
    const res = await agent.get(URL).set('Range', 'bytes=0-6').buffer(true).parse(binary).expect(206);
    expect(res.body.toString()).toBe('PMTiles');
    expect(res.headers['content-range']).toBe(`bytes 0-6/${bytes.length}`);
    expect(res.headers['cache-control']).toMatch(/^private/);
});

test('no range, a suffix or a too large one is refused', async () => {
    expect((await agent.get(URL).expect(400)).body.code).toBe('range_required');
    await agent.get(URL).set('Range', 'bytes=-10').expect(400);
    await agent.get(URL).set('Range', `bytes=0-${5 * 1024 * 1024}`).expect(413);
    await agent.get(URL).set('Range', 'bytes=0-').expect(413);
    await agent.get(URL).set('Range', `bytes=${bytes.length}-${bytes.length + 5}`).expect(416);
});

test('status, and a missing file', async () => {
    const there = (await agent.get('/admin/api/map/status').expect(200)).body;
    expect(there).toMatchObject({ present: true, size: bytes.length });
    process.env.MAP_FILE = path.join(dir, 'gone.pmtiles');
    expect((await agent.get('/admin/api/map/status').expect(200)).body).toEqual({ present: false });
    expect((await agent.get(URL).set('Range', 'bytes=0-6').expect(404)).body.code).toBe('map_missing');
    process.env.MAP_FILE = file;
});

test('fonts and sprites come from our files', async () => {
    const font = await agent.get('/admin/api/map/fonts/Noto%20Sans%20Regular/0-255.pbf').expect(200);
    expect(Number(font.headers['content-length'])).toBeGreaterThan(1000);
    const none = await agent.get('/admin/api/map/fonts/Noto%20Sans%20Regular/19968-20223.pbf').expect(200);
    expect(none.headers['content-length'] || '0').toBe('0');
    await agent.get('/admin/api/map/sprites/dark.json').expect(200);
    await agent.get('/admin/api/map/sprites/other.json').expect(404);
});
