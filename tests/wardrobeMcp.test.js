// The wardrobe tool over /hub/mcp. Every item, outfit and picture here is invented and generated in the test. The database and
// photo folder live in a temp folder (photos need a file-backed database), so the live database is never touched.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wardrobe-mcp-'));
process.env.HUB_DB_FILE = path.join(tmp, 'global', 'hub.db');

const request = require('supertest');
const sharp = require('sharp');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const wardrobe = require('../services/wardrobe');
const wardrobePhotos = require('../services/wardrobePhotos');
const { DATA_NOTE } = require('../services/mcp/util');
const app = require('../app');
const wardrobeBg = require('../services/wardrobeBg');
const { HubError } = require('../services/errors');

const keys = {};
const make = (name, scopes) => { keys[name] = apiKeys.create(db.get(), { name, scopes: `${scopes}, overview:read, search:read` }).key; };
let photoItem;

beforeAll(async () => {
    make('reader', 'wardrobe:read');
    make('worker', 'wardrobe:read, wardrobe:agent-write');
    make('no-scope', 'flights:read');
    const conn = db.get();
    wardrobe.createItem(conn, { name: 'Navy blazer', category: 'jacket', colours: ['navy'], occasions: ['work'], tags: ['wool'], notes: 'Bought for the spring interview' }, 'seed');
    wardrobe.createItem(conn, { name: 'White tee', category: 'top', colours: ['white'], occasions: ['casual'] }, 'seed');
    const worn = wardrobe.createItem(conn, { name: 'Grey chinos', category: 'trousers', colours: ['grey'] }, 'seed');
    wardrobe.logWear(conn, { item_id: worn.id, worn_on: '2026-11-02' }, 'seed');
    photoItem = wardrobe.createItem(conn, { name: 'Linen shirt', category: 'top' }, 'seed').id;
    const png = await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 90, g: 120, b: 200, alpha: 1 } } }).png().toBuffer();
    await wardrobePhotos.store(conn, photoItem, png, 'seed');
});
afterAll(() => db.close());
afterEach(() => domains.setMcpMode(db.get(), 'wardrobe', 'read', 'test'));

const rpc = (key, method, params = {}) => request(app).post('/hub/mcp')
    .set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
    .set('Authorization', `Bearer ${keys[key]}`).send({ jsonrpc: '2.0', id: 1, method, params });
const toolsOf = async (key) => (await rpc(key, 'tools/list').expect(200)).body.result.tools;
const actionsOf = async (key) => {
    const t = (await toolsOf(key)).find((x) => x.name === 'wardrobe');
    return t ? [...t.inputSchema.properties.action.enum].sort() : null;
};
const call = async (key, args) => (await rpc(key, 'tools/call', { name: 'wardrobe', arguments: args }).expect(200)).body.result;
const jsonOf = (r) => JSON.parse(r.content[0].text.replace(`${DATA_NOTE}\n`, ''));
const errOf = (r) => { expect(r.isError).toBe(true); return JSON.parse(r.content[0].text); };

describe('scopes and modes', () => {
    test('the domain defaults to read mode, so write actions stay hidden', () => {
        expect(domains.mcpMode(db.get(), 'wardrobe')).toBe('read');
    });

    test('a reader sees the read actions only', async () => {
        expect(await actionsOf('reader')).toEqual(['collage', 'get', 'list', 'outfit', 'outfits', 'proposals', 'stats', 'view']);
    });

    test('write mode adds the write actions for a key with agent-write', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        expect(await actionsOf('worker')).toEqual(['add', 'add_outfit', 'arrange', 'collage', 'edit', 'get', 'list', 'outfit', 'outfits',
            'proposals', 'restore', 'retire', 'set_outfit_items', 'set_photo', 'stats', 'view', 'wear']);
    });

    test('a key without wardrobe:read does not see the tool at all', async () => {
        expect(await actionsOf('no-scope')).toBeNull();
    });

    test('arrange with auto works the places out and saves them; not together with a layout, and not for a reader', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        const ids = [];
        for (const [name, category] of [['Mossy tee', 'T-shirts'], ['Mossy clogs', 'Sports shoes']]) {
            ids.push(wardrobe.createItem(db.get(), { name, category }, 'test').id);
            await wardrobePhotos.store(db.get(), ids.at(-1), await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } } }).png().toBuffer(), 'test');
        }
        const { id } = wardrobe.createOutfit(db.get(), { name: 'Mossy look', items: ids }, 'test');
        const places = () => wardrobe.getOutfit(db.get(), id).items.map((i) => [i.x != null, i.copies.length]);
        for (const [key, args] of [['reader', { auto: true }], ['worker', { auto: true, layout: [] }], ['worker', {}]]) {
            expect((await call(key, { action: 'arrange', id, ...args })).isError).toBe(true);
            expect(places()).toEqual([[false, 0], [false, 0]]);
        }
        expect((await call('worker', { action: 'arrange', id, auto: true })).isError).toBeFalsy();
        expect(places().sort()).toEqual([[true, 0], [true, 1]]);
        const bare = wardrobe.createOutfit(db.get(), { name: 'Bare look', items: [wardrobe.createItem(db.get(), { name: 'Bare thing' }, 'test').id] }, 'test').id;
        const none = await call('worker', { action: 'arrange', id: bare, auto: true });
        expect([none.isError, JSON.stringify(none)]).toEqual([true, expect.stringContaining('no_photos')]);
    });

    test('a reader cannot write, even when the domain is in write mode', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        const r = await call('reader', { action: 'add', name: 'Should not exist' });
        expect(r.isError).toBe(true);
        expect(wardrobe.listItems(db.get(), { q: 'Should not exist' })).toHaveLength(0);
    });
});

describe('reading', () => {
    test('list filters by category and colour, and by never_worn', async () => {
        const byCategory = jsonOf(await call('reader', { action: 'list', category: 'jacket' }));
        expect(byCategory.map((r) => r.name)).toEqual(['Navy blazer']);
        expect(jsonOf(await call('reader', { action: 'list', colour: 'white' })).map((r) => r.name)).toEqual(['White tee']);
        const never = jsonOf(await call('reader', { action: 'list', never_worn: true }));
        expect(never.map((r) => r.name)).not.toContain('Grey chinos');
    });

    test('list q finds words in notes', async () => {
        const hits = jsonOf(await call('reader', { action: 'list', q: 'spring interview' }));
        expect(hits.map((r) => r.name)).toEqual(['Navy blazer']);
    });

    test('get returns the item with has_photo and never the photo bytes', async () => {
        const out = jsonOf(await call('reader', { action: 'get', id: photoItem }));
        expect(out.has_photo).toBe(true);
        expect(out).not.toHaveProperty('photo');
        expect(JSON.stringify(out)).not.toMatch(/base64|\.webp/);
    });

    test('view returns an image block for an item with a photo', async () => {
        const r = await call('reader', { action: 'view', id: photoItem });
        expect(r.isError).toBeFalsy();
        const image = r.content.find((c) => c.type === 'image');
        expect(image).toBeDefined();
        expect(image.mimeType).toBe('image/webp');
        expect(image.data.length).toBeGreaterThan(0);
    });

    test('view with link returns a one-time picture link that works once and nothing else', async () => {
        const r = await call('reader', { action: 'view', id: photoItem, link: true });
        expect(r.isError).toBeFalsy();
        expect(r.content.find((c) => c.type === 'image')).toBeUndefined();
        const out = jsonOf(r);
        expect(out).toMatchObject({ id: photoItem, mime: 'image/png' });
        const pathOnly = new URL(out.url).pathname;
        expect(pathOnly).toMatch(/^\/hub\/picture\/[A-Za-z0-9_-]{40,}$/);
        const first = await request(app).get(pathOnly).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
        expect(first.status).toBe(200);
        expect(first.headers['content-type']).toBe('image/png');
        expect(first.body.slice(1, 4).toString()).toBe('PNG');
        await request(app).get(pathOnly).expect(404);
        await request(app).get('/hub/picture/not-a-real-token').expect(404);
    });

    test('collage with link returns a link too', async () => {
        const o = wardrobe.createOutfit(db.get(), { name: 'Link look', items: [photoItem] }, 'seed').id;
        const out = jsonOf(await call('reader', { action: 'collage', id: o, link: true, format: 'webp' }));
        expect(out.mime).toBe('image/webp');
        expect(out.url).toContain('/hub/picture/');
    });

    test('view fails for an item without a photo', async () => {
        const blazer = jsonOf(await call('reader', { action: 'list', q: 'Navy blazer' }))[0];
        expect(errOf(await call('reader', { action: 'view', id: blazer.id })).error).toBeDefined();
    });
});

describe('add, edit, wear', () => {
    test('add files an item, edit changes it, wear logs it', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        const added = jsonOf(await call('worker', { action: 'add', name: 'Denim jacket', category: 'jacket', colours: ['blue'] }));
        expect(added.name).toBe('Denim jacket');

        const edited = jsonOf(await call('worker', { action: 'edit', id: added.id, colours: ['blue', 'pale'], brand: 'Invented Co' }));
        expect(edited.colours).toEqual(['blue', 'pale']);
        expect(edited.brand).toBe('Invented Co');

        const worn = jsonOf(await call('worker', { action: 'wear', item_id: added.id, worn_on: '2026-11-10' }));
        expect(worn).toBeDefined();
        const after = jsonOf(await call('reader', { action: 'get', id: added.id }));
        expect(after.worn_count).toBe(1);
        expect(after.last_worn_on).toBe('2026-11-10');
    });

    test('retire takes an item off the default list and restore puts it back', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        const tee = jsonOf(await call('worker', { action: 'list', q: 'White tee' }))[0];
        jsonOf(await call('worker', { action: 'retire', id: tee.id, note: 'Too thin' }));
        expect(jsonOf(await call('reader', { action: 'list', q: 'White tee' }))).toHaveLength(0);
        jsonOf(await call('worker', { action: 'restore', id: tee.id }));
        expect(jsonOf(await call('reader', { action: 'list', q: 'White tee' }))).toHaveLength(1);
    });

    test('add_outfit and set_outfit_items build an outfit', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        const blazer = jsonOf(await call('worker', { action: 'list', q: 'Navy blazer' }))[0];
        const chinos = jsonOf(await call('worker', { action: 'list', q: 'Grey chinos' }))[0];
        const outfit = jsonOf(await call('worker', { action: 'add_outfit', name: 'Interview day', items: [blazer.id] }));
        const out = jsonOf(await call('worker', { action: 'set_outfit_items', id: outfit.id, items: [blazer.id, chinos.id] }));
        expect(out.items.map((i) => i.id).sort()).toEqual([blazer.id, chinos.id].sort());
    });
});

describe('proposals over MCP', () => {
    test('a key with agent-propose can suggest in read mode, cannot write, and sees only the propose and proposals actions it may use', async () => {
        make('suggester', 'wardrobe:read, wardrobe:agent-propose');
        expect(await actionsOf('suggester')).toEqual(['collage', 'get', 'list', 'outfit', 'outfits', 'proposals', 'propose_change', 'propose_delete', 'propose_item', 'propose_outfit', 'propose_outfit_change', 'propose_status', 'propose_wear', 'stats', 'view']);
        const first = jsonOf(await call('suggester', { action: 'propose_outfit', name: 'Idea', items: [photoItem], reason: 'looks good' }));
        expect(first).toMatchObject({ kind: 'new_outfit', status: 'pending', proposed_by: 'suggester' });
        expect(wardrobe.listOutfits(db.get(), { q: 'Idea' })).toHaveLength(0);
        const change = jsonOf(await call('suggester', { action: 'propose_change', item_id: photoItem, changes: { fabrics: ['wool'] }, reason: 'label' }));
        expect(change.payload.changes).toEqual({ fabrics: ['wool'] });
        expect(wardrobe.getItem(db.get(), photoItem).fabrics).toEqual([]);
        const listed = jsonOf(await call('suggester', { action: 'proposals' }));
        expect(listed.total).toBe(2);
        expect(jsonOf(await call('suggester', { action: 'proposals', id: first.id })).id).toBe(first.id);
        const audit = db.get().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'wardrobe_proposal_filed'").get();
        expect(audit.n).toBe(2);
    });

    test('a read-only key does not see the propose actions, and there is no approve action at all', async () => {
        expect(await actionsOf('reader')).not.toContain('propose_outfit');
        make('suggester2', 'wardrobe:read, wardrobe:agent-propose');
        const all = await actionsOf('suggester2');
        expect(all.some((a) => /approve|reject|decide/.test(a))).toBe(false);
    });

    test('a bad proposal comes back as an error and files nothing', async () => {
        make('suggester3', 'wardrobe:read, wardrobe:agent-propose');
        const count = () => db.get().prepare('SELECT COUNT(*) AS n FROM wardrobe_proposals').get().n;
        const before = count();
        const r = await call('suggester3', { action: 'propose_outfit', items: [999999] });
        expect(r.isError).toBe(true);
        expect(count()).toBe(before);
    });
});

describe('set_photo: a one-time upload link', () => {
    const tokenOf = (curl) => /X-Upload-Token: ([\w-]+)'/.exec(curl)[1];
    const put = (token, body) => request(app).put('/hub/upload').set('X-Upload-Token', token).set('Content-Type', 'application/octet-stream').send(body);
    afterEach(() => jest.restoreAllMocks());

    test('only write mode offers it, and it needs an existing item', async () => {
        expect(await actionsOf('worker')).not.toContain('set_photo');
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        expect(await actionsOf('worker')).toContain('set_photo');
        expect(await actionsOf('reader')).not.toContain('set_photo');
        expect(errOf(await call('worker', { action: 'set_photo', id: 999999 })).error).toBe('not_found');
    });

    test('the link stores the cut-out once, and a second use is refused', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        const item = wardrobe.createItem(db.get(), { name: 'Photo test tee', category: 'top' }, 'seed').id;
        const cut = await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 5, g: 5, b: 5, alpha: 1 } } }).png().toBuffer();
        const spy = jest.spyOn(wardrobeBg, 'removeBackground').mockResolvedValue(cut);
        const link = jsonOf(await call('worker', { action: 'set_photo', id: item }));
        expect(link.remove_background).toBe(true);
        const token = tokenOf(link.curl);
        const photo = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#888' } }).jpeg().toBuffer();
        const done = await put(token, photo).expect(201);
        expect(done.body).toMatchObject({ item_id: item, background_removed: true });
        expect(spy).toHaveBeenCalledTimes(1);
        expect(jsonOf(await call('reader', { action: 'get', id: item })).has_photo).toBe(true);
        await put(token, photo).expect(401);
    });

    test('remove_background false keeps the original, and a down service falls back to it', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        const item = wardrobe.createItem(db.get(), { name: 'Photo test jeans', category: 'trousers' }, 'seed').id;
        const spy = jest.spyOn(wardrobeBg, 'removeBackground').mockRejectedValue(new HubError(503, 'bg_unavailable', 'down'));
        const photo = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#888' } }).jpeg().toBuffer();
        const raw = jsonOf(await call('worker', { action: 'set_photo', id: item, remove_background: false }));
        expect((await put(tokenOf(raw.curl), photo).expect(201)).body.background_removed).toBe(false);
        expect(spy).not.toHaveBeenCalled();
        const down = jsonOf(await call('worker', { action: 'set_photo', id: item }));
        expect((await put(tokenOf(down.curl), photo).expect(201)).body.background_removed).toBe(false);
        expect(spy).toHaveBeenCalledTimes(1);
    });

    test('a file that is not a picture is refused', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        const item = wardrobe.createItem(db.get(), { name: 'Photo test cap', category: 'hat' }, 'seed').id;
        const link = jsonOf(await call('worker', { action: 'set_photo', id: item, remove_background: false }));
        await put(tokenOf(link.curl), Buffer.from('not a picture')).expect(400);
    });
});

describe('stats', () => {
    test('a reader gets the summary, built from the items that exist', async () => {
        const r = jsonOf(await call('reader', { action: 'stats' }));
        expect(r.totals.active).toBeGreaterThan(0);
        expect(r.breakdowns.map((b) => b.field)).toEqual(expect.arrayContaining(['category', 'colours']));
        expect(r.wears_by_month).toHaveLength(12);
        expect(r.gaps.of).toBe(r.totals.active);
        expect(await actionsOf('reader')).toContain('stats');
    });
});

describe('suggestions of every kind over MCP', () => {
    test('a suggest-only agent can file each kind, and none of them change the wardrobe', async () => {
        const counts = () => ({ items: db.get().prepare('SELECT COUNT(*) n FROM wardrobe_items').get().n, outfits: db.get().prepare('SELECT COUNT(*) n FROM wardrobe_outfits').get().n });
        const before = counts();
        const tee = wardrobe.createItem(db.get(), { name: 'Suggested tee', category: 'top' }, 'seed').id;
        const outfitId = wardrobe.createOutfit(db.get(), { name: 'Base look', items: [tee] }, 'seed').id;
        const kinds = [];
        const file = async (args) => { const p = jsonOf(await call('suggester', args)); kinds.push(p.kind); return p; };
        await file({ action: 'propose_item', fields: { name: 'Scarf', colours: ['red'] }, reason: 'cold week' });
        await file({ action: 'propose_outfit_change', outfit_id: outfitId, outfit_changes: { name: 'Better look' }, reason: 'clearer' });
        await file({ action: 'propose_status', item_id: tee, to: 'retire', reason: 'worn out' });
        await file({ action: 'propose_delete', outfit_id: outfitId, reason: 'unused' });
        await file({ action: 'propose_wear', item_id: tee, worn_on: '2026-12-01', reason: 'seen in a photo' });
        expect(kinds).toEqual(['new_item', 'outfit_change', 'item_status', 'delete_outfit', 'log_wear']);
        expect(counts()).toEqual({ items: before.items + 1, outfits: before.outfits + 1 }); // only the two seeded rows
        expect(errOf(await call('suggester', { action: 'propose_delete' })).error).toBe('bad_request');
        expect(wardrobe.getOutfit(db.get(), outfitId).name).toBe('Base look');
    });
});

describe('duplicate outfits over MCP', () => {
    test('add_outfit and set_outfit_items refuse an exact copy unless allow_duplicate is true', async () => {
        domains.setMcpMode(db.get(), 'wardrobe', 'write', 'test');
        const a = wardrobe.createItem(db.get(), { name: 'Dup shirt' }, 'seed').id;
        const b = wardrobe.createItem(db.get(), { name: 'Dup coat' }, 'seed').id;
        const first = jsonOf(await call('worker', { action: 'add_outfit', name: 'Original', items: [a, b] }));
        const refused = errOf(await call('worker', { action: 'add_outfit', name: 'Copy', items: [b, a] }));
        expect(refused.error).toBe('duplicate_outfit');
        expect(refused.message || JSON.stringify(refused)).toMatch(/Original|allow_duplicate/);
        const allowed = jsonOf(await call('worker', { action: 'add_outfit', name: 'Copy', items: [b, a], allow_duplicate: true }));
        expect(allowed.name).toBe('Copy');
        const c = wardrobe.createItem(db.get(), { name: 'Dup hat' }, 'seed').id;
        const third = jsonOf(await call('worker', { action: 'add_outfit', name: 'Third', items: [a, c] }));
        expect(errOf(await call('worker', { action: 'set_outfit_items', id: third.id, items: [a, b] })).error).toBe('duplicate_outfit');
        const ok = jsonOf(await call('worker', { action: 'set_outfit_items', id: third.id, items: [a, c, b] }));
        expect(ok.items).toHaveLength(3);
        expect(first.id).toBeGreaterThan(0);
    });
});
