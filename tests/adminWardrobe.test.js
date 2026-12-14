// The admin wardrobe API: the dashboard's reads and writes. Every item, outfit and photo here is invented; the photo is
// generated in the test. The database is a temp file so that photos have a folder next to it.
const KEY = 'w'.repeat(40);
process.env.ADMIN_KEY = KEY;
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-wardrobe-'));
process.env.HUB_DB_FILE = path.join(tmp, 'global', 'hub.db');

const request = require('supertest');
const sharp = require('sharp');
const db = require('../db');
const app = require('../app');
const wardrobeBg = require('../services/wardrobeBg');
const { HubError } = require('../services/errors');

const H = { 'X-Requested-With': 'hub-admin' };
const png = () => sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 40, g: 90, b: 160, alpha: 1 } } }).png().toBuffer();
const ids = {};
let agent;

beforeAll(async () => {
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
});

const make = async (body) => (await agent.post('/admin/api/wardrobe/items').set(H).send(body).expect(201)).body;

describe('admin wardrobe: access', () => {
    test('every route refuses without a session, and writes without the header', async () => {
        await request(app).get('/admin/api/wardrobe/items').expect(401);
        await request(app).get('/admin/api/wardrobe/facets').expect(401);
        await request(app).post('/admin/api/wardrobe/items').set(H).send({ name: 'x' }).expect(401);
        await request(app).put('/admin/api/wardrobe/items/1/photo').set(H).set('Content-Type', 'image/png').send(await png()).expect(401);
        await request(app).delete('/admin/api/wardrobe/items/1/photo').set(H).expect(401);
        await agent.post('/admin/api/wardrobe/items').send({ name: 'x' }).expect(403);
        expect((await agent.get('/admin/api/wardrobe/items').expect(200)).body.total).toBe(0);
    });
});

describe('admin wardrobe: create, list and get', () => {
    test('creates items, filters the list, and leaves notes out of it', async () => {
        const shirt = await make({ name: 'Navy linen shirt', category: 'Shirt', colours: ['Navy'], occasions: ['work'], tags: ['summer'], notes: 'private note' });
        const jeans = await make({ name: 'Black jeans', category: 'trousers', colours: ['black'], occasions: ['casual'] });
        const hoodie = await make({ name: 'Old grey hoodie', category: 'top', colours: ['grey'] });
        ids.shirt = shirt.id;
        ids.jeans = jeans.id;
        ids.hoodie = hoodie.id;
        expect(shirt).toMatchObject({ name: 'Navy linen shirt', colours: ['navy'], status: 'active', worn_count: 0 });

        const all = (await agent.get('/admin/api/wardrobe/items').expect(200)).body;
        expect(all.total).toBe(3);
        expect(all.items[0]).not.toHaveProperty('notes');
        expect(all.items[0]).toMatchObject({ name: 'Black jeans', has_photo: false, photo: null });
        expect((await agent.get('/admin/api/wardrobe/items?colour=navy').expect(200)).body.total).toBe(1);
        expect((await agent.get('/admin/api/wardrobe/items?occasion=casual&never_worn=true').expect(200)).body.total).toBe(1);
        expect((await agent.get('/admin/api/wardrobe/items?q=private').expect(200)).body.total).toBe(1);
        expect((await agent.get('/admin/api/wardrobe/items?status=all').expect(200)).body.total).toBe(3);
        expect((await agent.get('/admin/api/wardrobe/items?category=trousers&limit=1&offset=0').expect(200)).body)
            .toMatchObject({ total: 1, items: [expect.objectContaining({ name: 'Black jeans' })] });
        await agent.get('/admin/api/wardrobe/items?status=bogus').expect(400);
    });

    test('gets one item with its outfits and wear log', async () => {
        const one = (await agent.get(`/admin/api/wardrobe/items/${ids.shirt}`).expect(200)).body;
        expect(one).toMatchObject({ id: ids.shirt, notes: 'private note', outfits: [], wear_log: [], has_photo: false });
        await agent.get('/admin/api/wardrobe/items/9999').expect(404);
    });
});

describe('admin wardrobe: edit, retire and restore', () => {
    test('edits change fields, a blank name is refused, retire and restore flip the status', async () => {
        const edited = (await agent.patch(`/admin/api/wardrobe/items/${ids.shirt}`).set(H).send({ colours: ['blue'], note: 'recoloured' }).expect(200)).body;
        expect(edited.colours).toEqual(['blue']);
        expect(edited.current_rev).toBeGreaterThan(1);
        await agent.patch(`/admin/api/wardrobe/items/${ids.shirt}`).set(H).send({ name: '   ' }).expect(400);

        await agent.post(`/admin/api/wardrobe/items/${ids.hoodie}/retire`).set(H).send({}).expect(200);
        expect((await agent.get('/admin/api/wardrobe/items').expect(200)).body.total).toBe(2);
        await agent.post(`/admin/api/wardrobe/items/${ids.hoodie}/retire`).set(H).send({}).expect(409);
        const back = (await agent.post(`/admin/api/wardrobe/items/${ids.hoodie}/restore`).set(H).send({}).expect(200)).body;
        expect(back.status).toBe('active');
    });
});

describe('admin wardrobe: outfits and wear', () => {
    test('an outfit wear bumps the outfit and each of its items once', async () => {
        const outfit = (await agent.post('/admin/api/wardrobe/outfits').set(H).send({ name: 'Work day', items: [ids.shirt, ids.jeans] }).expect(201)).body;
        expect(outfit.items).toHaveLength(2);
        const renamed = (await agent.patch(`/admin/api/wardrobe/outfits/${outfit.id}`).set(H).send({ name: 'Work Friday' }).expect(200)).body;
        expect(renamed.name).toBe('Work Friday');
        await agent.patch(`/admin/api/wardrobe/outfits/${outfit.id}`).set(H).send({ items: [999] }).expect(404);
        expect((await agent.get(`/admin/api/wardrobe/outfits/${outfit.id}`).expect(200)).body.items).toHaveLength(2);
        expect((await agent.get('/admin/api/wardrobe/outfits').expect(200)).body.outfits).toHaveLength(1);

        const wear = (await agent.post('/admin/api/wardrobe/wear').set(H).send({ outfit_id: outfit.id, date: '2026-12-01' }).expect(201)).body;
        expect(wear).toMatchObject({ outfit_id: outfit.id, items_worn: 2, worn_on: '2026-12-01' });
        const shirt = (await agent.get(`/admin/api/wardrobe/items/${ids.shirt}`).expect(200)).body;
        expect(shirt).toMatchObject({ worn_count: 1, last_worn_on: '2026-12-01' });
        expect(shirt.wear_log).toEqual([expect.objectContaining({ outfit_id: outfit.id, worn_on: '2026-12-01' })]);
        expect(shirt.outfits).toEqual([expect.objectContaining({ id: outfit.id })]);

        await agent.post('/admin/api/wardrobe/wear').set(H).send({ item_id: ids.jeans, outfit_id: outfit.id }).expect(400);
        await agent.post('/admin/api/wardrobe/wear').set(H).send({ item_id: ids.jeans }).expect(201);
        expect((await agent.get(`/admin/api/wardrobe/items/${ids.jeans}`).expect(200)).body.worn_count).toBe(2);
    });
});

describe('admin wardrobe: facets', () => {
    test('counts the active items only', async () => {
        const f = (await agent.get('/admin/api/wardrobe/facets').expect(200)).body;
        expect(f.colours).toEqual(expect.arrayContaining([{ name: 'blue', count: 1 }, { name: 'black', count: 1 }, { name: 'grey', count: 1 }]));
        expect(f.colours.find((c) => c.name === 'navy')).toBeUndefined();
        expect(f.tags).toEqual([{ name: 'summer', count: 1 }]);
        expect(f.occasions.map((o) => o.name).sort()).toEqual(['casual', 'work']);
        expect(f.categories).toEqual(expect.arrayContaining([{ name: 'trousers', count: 1 }]));
        expect(f.categories).toHaveLength(3);
    });
});

describe('admin wardrobe: photo', () => {
    test('a photo shows as has_photo, serves as an image, and removal clears it', async () => {
        const up = (await agent.put(`/admin/api/wardrobe/items/${ids.jeans}/photo`).set(H).set('Content-Type', 'image/png').send(await png()).expect(200)).body;
        expect(up).toMatchObject({ id: ids.jeans, has_photo: true });
        expect(up.photo).toMatch(/^[a-f0-9]{16}\.webp$/);
        const file = await agent.get(`/admin/api/wardrobe/photo/${up.photo}`).expect(200);
        expect(file.headers['content-type']).toMatch(/image\/webp/);
        expect((await agent.get(`/admin/api/wardrobe/items/${ids.jeans}`).expect(200)).body.has_photo).toBe(true);
        expect((await agent.get('/admin/api/wardrobe/items?q=jeans').expect(200)).body.items[0]).toMatchObject({ has_photo: true });

        const gone = (await agent.delete(`/admin/api/wardrobe/items/${ids.jeans}/photo`).set(H).expect(200)).body;
        expect(gone).toMatchObject({ has_photo: false, photo: null, removed: true });
        await agent.get(`/admin/api/wardrobe/photo/${up.photo}`).expect(404);
    });

    test('a file that is not a picture is refused and the item keeps no photo', async () => {
        const bad = await agent.put(`/admin/api/wardrobe/items/${ids.shirt}/photo`).set(H).set('Content-Type', 'image/png').send(Buffer.from('not a picture at all')).expect(400);
        expect(bad.body.error).toMatch(/PNG, JPEG or WebP/);
        expect((await agent.get(`/admin/api/wardrobe/items/${ids.shirt}`).expect(200)).body.has_photo).toBe(false);
    });
});

describe('admin wardrobe: background removal', () => {
    afterEach(() => jest.restoreAllMocks());

    test('the preview returns a PNG, stores nothing, and refuses without a session', async () => {
        const cut = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } } }).png().toBuffer();
        const spy = jest.spyOn(wardrobeBg, 'removeBackground').mockResolvedValue(cut);
        await request(app).post('/admin/api/wardrobe/photo/cutout').set(H).set('Content-Type', 'image/png').send(await png()).expect(401);
        const res = await agent.post('/admin/api/wardrobe/photo/cutout').set(H).set('Content-Type', 'image/png').send(await png()).expect(200);
        expect(res.headers['content-type']).toMatch(/image\/png/);
        expect(spy).toHaveBeenCalledTimes(1);
        expect((await agent.get(`/admin/api/wardrobe/items/${ids.shirt}`).expect(200)).body.has_photo).toBe(false);
    });

    test('the preview says 503 when the service is down', async () => {
        jest.spyOn(wardrobeBg, 'removeBackground').mockRejectedValue(new HubError(503, 'bg_unavailable', 'Background removal is not available right now.'));
        const res = await agent.post('/admin/api/wardrobe/photo/cutout').set(H).set('Content-Type', 'image/png').send(await png()).expect(503);
        expect(res.body.error).toMatch(/not available/);
    });

    test('an upload with remove_background stores the cut-out, or the original when the service is down', async () => {
        const cut = await sharp({ create: { width: 30, height: 30, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } } }).png().toBuffer();
        jest.spyOn(wardrobeBg, 'removeBackground').mockResolvedValueOnce(cut);
        const ok = (await agent.put(`/admin/api/wardrobe/items/${ids.shirt}/photo?remove_background=1`).set(H).set('Content-Type', 'image/png').send(await png()).expect(200)).body;
        expect(ok).toMatchObject({ has_photo: true, background_removed: true });

        jest.spyOn(wardrobeBg, 'removeBackground').mockRejectedValueOnce(new HubError(503, 'bg_unavailable', 'down'));
        const fallback = (await agent.put(`/admin/api/wardrobe/items/${ids.shirt}/photo?remove_background=1`).set(H).set('Content-Type', 'image/png').send(await png()).expect(200)).body;
        expect(fallback).toMatchObject({ has_photo: true, background_removed: false });
        await agent.delete(`/admin/api/wardrobe/items/${ids.shirt}/photo`).set(H).expect(200);
    });
});

describe('admin wardrobe: delete', () => {
    test('routes refuse without a session or the header', async () => {
        await request(app).delete('/admin/api/wardrobe/items/1').set(H).expect(401);
        await request(app).delete('/admin/api/wardrobe/outfits/1').set(H).expect(401);
        await agent.delete('/admin/api/wardrobe/items/1').expect(403);
    });

    test('an item is deleted only when retired, never worn and in no outfit', async () => {
        const item = (await make({ name: 'Delete me', category: 'top' })).id;
        let r = await agent.delete(`/admin/api/wardrobe/items/${item}`).set(H).expect(409);
        expect(r.body.code || r.body.error).toMatch(/not_retired|Retire the item first/);
        await agent.post(`/admin/api/wardrobe/items/${item}/retire`).set(H).send({}).expect(200);

        const outfit = (await agent.post('/admin/api/wardrobe/outfits').set(H).send({ name: 'Keeps it', items: [item] }).expect(201)).body.id;
        r = await agent.delete(`/admin/api/wardrobe/items/${item}`).set(H).expect(409);
        expect(JSON.stringify(r.body)).toMatch(/in_outfits|outfit/);
        await agent.patch(`/admin/api/wardrobe/outfits/${outfit}`).set(H).send({ items: [] }).expect(200);

        const del = (await agent.delete(`/admin/api/wardrobe/items/${item}`).set(H).expect(200)).body;
        expect(del).toMatchObject({ deleted: true, id: item });
        await agent.get(`/admin/api/wardrobe/items/${item}`).expect(404);
    });

    test('a worn item stays, and an outfit delete keeps its items', async () => {
        const worn = (await make({ name: 'Worn once', category: 'top' })).id;
        await agent.post('/admin/api/wardrobe/wear').set(H).send({ item_id: worn }).expect(201);
        await agent.post(`/admin/api/wardrobe/items/${worn}/retire`).set(H).send({}).expect(200);
        const r = await agent.delete(`/admin/api/wardrobe/items/${worn}`).set(H).expect(409);
        expect(JSON.stringify(r.body)).toMatch(/has_history|worn/);

        const keep = (await make({ name: 'Stays', category: 'top' })).id;
        const outfit = (await agent.post('/admin/api/wardrobe/outfits').set(H).send({ name: 'Goes', items: [keep] }).expect(201)).body.id;
        await agent.delete(`/admin/api/wardrobe/outfits/${outfit}`).set(H).expect(200);
        await agent.get(`/admin/api/wardrobe/outfits/${outfit}`).expect(404);
        await agent.get(`/admin/api/wardrobe/items/${keep}`).expect(200);
    });

    test('deleting an item removes its photo file', async () => {
        const item = (await make({ name: 'With photo', category: 'top' })).id;
        const up = (await agent.put(`/admin/api/wardrobe/items/${item}/photo`).set(H).set('Content-Type', 'image/png').send(await png()).expect(200)).body;
        await agent.post(`/admin/api/wardrobe/items/${item}/retire`).set(H).send({}).expect(200);
        await agent.delete(`/admin/api/wardrobe/items/${item}`).set(H).expect(200);
        await agent.get(`/admin/api/wardrobe/photo/${up.photo}`).expect(404);
    });
});

describe('admin wardrobe: insights', () => {
    test('needs a session and returns the summary', async () => {
        await request(app).get('/admin/api/wardrobe/insights').expect(401);
        const r = (await agent.get('/admin/api/wardrobe/insights').expect(200)).body;
        expect(r.totals.active).toBeGreaterThan(0);
        expect(Array.isArray(r.breakdowns)).toBe(true);
        expect(r.wears_by_month).toHaveLength(12);
    });
});

describe('admin wardrobe: duplicate outfits', () => {
    const proposals = require('../services/wardrobeProposals');
    const AGENT = { name: 'helper', admin: false };

    test('an outfit with the same items as another says so, and so does a suggested copy', async () => {
        const a = (await make({ name: 'Twin shirt' })).id;
        const b = (await make({ name: 'Twin coat' })).id;
        const one = (await agent.post('/admin/api/wardrobe/outfits').set(H).send({ name: 'Twin one', items: [a, b] }).expect(201)).body.id;
        const two = (await agent.post('/admin/api/wardrobe/outfits').set(H).send({ name: 'Twin two', items: [b, a] }).expect(201)).body.id;
        expect((await agent.get(`/admin/api/wardrobe/outfits/${two}`).expect(200)).body.same_items_as).toEqual([{ id: one, name: 'Twin one' }]);
        const lone = (await agent.post('/admin/api/wardrobe/outfits').set(H).send({ name: 'Not a twin', items: [a] }).expect(201)).body.id;
        expect((await agent.get(`/admin/api/wardrobe/outfits/${lone}`).expect(200)).body.same_items_as).toEqual([]);
        const copy = proposals.proposeOutfit(db.get(), { name: 'Twin copy', items: [a, b] }, AGENT);
        const list = (await agent.get('/admin/api/wardrobe/proposals?status=pending').expect(200)).body.proposals;
        expect(list.find((x) => x.id === copy.id).same_items_as.map((o) => o.id)).toEqual([one, two]);
    });
});

describe('admin wardrobe: proposals', () => {
    const proposals = require('../services/wardrobeProposals');
    const AGENT = { name: 'helper', admin: false };

    test('routes refuse without a session', async () => {
        await request(app).get('/admin/api/wardrobe/proposals').expect(401);
        await request(app).get('/admin/api/wardrobe/proposals/pending-count').expect(401);
        await request(app).post('/admin/api/wardrobe/proposals/1/approve').set(H).send({}).expect(401);
        await request(app).post('/admin/api/wardrobe/proposals/1/reject').set(H).send({}).expect(401);
    });

    test('an outfit proposal has a collage and an item change does not', async () => {
        const a = (await make({ name: 'Collage shirt' })).id;
        await agent.put(`/admin/api/wardrobe/items/${a}/photo`).set(H).set('Content-Type', 'image/png').send(await png()).expect(200);
        const o = proposals.proposeOutfit(db.get(), { name: 'Pic look', items: [a] }, AGENT);
        const c = proposals.proposeChange(db.get(), { item_id: a, changes: { size: 'S' } }, AGENT);
        const img = await agent.get(`/admin/api/wardrobe/proposals/${o.id}/collage.webp?width=300`).buffer(true).parse((r, cb) => { const d = []; r.on('data', (x) => d.push(x)); r.on('end', () => cb(null, Buffer.concat(d))); }).expect(200);
        expect(img.headers['content-type']).toBe('image/webp');
        await agent.get(`/admin/api/wardrobe/proposals/${c.id}/collage.webp`).expect(404);
        await request(app).get(`/admin/api/wardrobe/proposals/${o.id}/collage.webp`).expect(401);
    });

    test('an outfit change that swaps items has a preview, one that only renames does not', async () => {
        const a = (await make({ name: 'Preview shirt' })).id;
        const b = (await make({ name: 'Preview coat' })).id;
        for (const id of [a, b]) await agent.put(`/admin/api/wardrobe/items/${id}/photo`).set(H).set('Content-Type', 'image/png').send(await png()).expect(200);
        const outfit = (await agent.post('/admin/api/wardrobe/outfits').set(H).send({ name: 'Preview look', items: [a] }).expect(201)).body.id;
        const swap = proposals.proposeOutfitChange(db.get(), { outfit_id: outfit, changes: { items: [a, b] } }, AGENT);
        const rename = proposals.proposeOutfitChange(db.get(), { outfit_id: outfit, changes: { name: 'Another name' } }, AGENT);
        const img = await agent.get(`/admin/api/wardrobe/proposals/${swap.id}/collage.webp?width=300`).buffer(true).parse((r, cb) => { const d = []; r.on('data', (x) => d.push(x)); r.on('end', () => cb(null, Buffer.concat(d))); }).expect(200);
        expect(img.headers['content-type']).toBe('image/webp');
        await agent.get(`/admin/api/wardrobe/proposals/${rename.id}/collage.webp`).expect(404);
        const list = (await agent.get('/admin/api/wardrobe/proposals?status=pending').expect(200)).body.proposals;
        expect(list.find((x) => x.id === swap.id)).toMatchObject({ kind: 'outfit_change', outfit_id: outfit, stale: null });
    });

    test('the owner lists, approves with an edit and rejects; each decision is audited and cannot repeat', async () => {
        const a = (await make({ name: 'Proposal shirt' })).id;
        const first = proposals.proposeChange(db.get(), { item_id: a, changes: { brand: 'Acme', size: 'M' }, reason: 'label' }, AGENT);
        const second = proposals.proposeOutfit(db.get(), { name: 'Idea look', items: [a] }, AGENT);
        const pending = (await agent.get('/admin/api/wardrobe/proposals?status=pending').expect(200)).body;
        expect(pending.total).toBeGreaterThanOrEqual(2);
        expect((await agent.get('/admin/api/wardrobe/proposals/pending-count').expect(200)).body.pending).toBe(pending.total);
        const one = (await agent.get(`/admin/api/wardrobe/proposals/${first.id}`).expect(200)).body;
        expect(one).toMatchObject({ id: first.id, status: 'pending', stale: null });
        const ok = (await agent.post(`/admin/api/wardrobe/proposals/${first.id}/approve`).set(H).send({ edits: { changes: { size: 'M' } }, note: 'ok' }).expect(200)).body;
        expect(ok.result.item).toMatchObject({ size: 'M', brand: null });
        await agent.post(`/admin/api/wardrobe/proposals/${first.id}/approve`).set(H).send({}).expect(409);
        const no = (await agent.post(`/admin/api/wardrobe/proposals/${second.id}/reject`).set(H).send({ note: 'no' }).expect(200)).body;
        expect(no.status).toBe('rejected');
        const rows = db.get().prepare("SELECT action FROM audit_log WHERE action LIKE 'wardrobe_proposal_%' ORDER BY id").all().map((r) => r.action);
        expect(rows).toEqual(['wardrobe_proposal_approved', 'wardrobe_proposal_rejected']);
        await agent.get('/admin/api/wardrobe/proposals/99999').expect(404);
    });
});
