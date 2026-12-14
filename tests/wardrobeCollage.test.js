// Outfit collages: placed items land where they are saved, unplaced ones are stacked, copies are drawn, and the picture
// follows the current photos. Every item and picture is invented and generated here; a temp database file holds the photos.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wardrobe-collage-'));
process.env.HUB_DB_FILE = path.join(tmp, 'hub.db');

const sharp = require('sharp');
const db = require('../db');
const wardrobe = require('../services/wardrobe');
const photos = require('../services/wardrobePhotos');
const collage = require('../services/wardrobeCollage');

const ME = 'tester';
let conn;
beforeEach(() => { conn = db.open(path.join(fs.mkdtempSync(path.join(tmp, 'case-')), 'hub.db')); });
afterEach(() => conn.close());
afterAll(() => db.close());

const block = (r, g, b, w = 200, h = 200) => sharp({ create: { width: w, height: h, channels: 4, background: { r, g, b, alpha: 1 } } }).png().toBuffer();
const item = async (name, category, rgb) => {
    const id = wardrobe.createItem(conn, { name, category }, ME).id;
    await photos.store(conn, id, await block(...rgb), ME);
    return id;
};
const pixel = async (buffer, x, y) => {
    const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
    const o = (y * info.width + x) * info.channels;
    return [data[o], data[o + 1], data[o + 2]];
};
const near = (got, want) => got.every((v, i) => Math.abs(v - want[i]) < 12);

describe('collage', () => {
    test('a placed item is drawn at its saved place on a canvas of the saved ratio', async () => {
        const a = await item('Red top', 'Shirts', [255, 0, 0]);
        const o = wardrobe.createOutfit(conn, { name: 'Look', items: [a] }, ME).id;
        wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0.5, y: 0.5, w: 0.25 }], { canvas_ratio: 0.5 });
        const { buffer } = await collage.render(conn, o, { width: 400 });
        const meta = await sharp(buffer).metadata();
        expect([meta.width, meta.height, meta.format]).toEqual([400, 800, 'webp']);
        expect(near(await pixel(buffer, 250, 450), [255, 0, 0])).toBe(true); // inside the item
        expect(near(await pixel(buffer, 50, 50), [255, 255, 255])).toBe(true); // background
    });

    test('items without a place are stacked: shoes below the trousers, both inside the canvas', async () => {
        const pants = await item('Blue trousers', 'Trousers', [0, 0, 255]);
        const shoes = await item('Green flats', 'Flats', [0, 255, 0]);
        const o = wardrobe.createOutfit(conn, { items: [pants, shoes] }, ME).id;
        const { buffer } = await collage.render(conn, o, { width: 400 });
        const meta = await sharp(buffer).metadata();
        const rows = { blue: null, green: null };
        for (let y = 0; y < meta.height; y += 8) {
            const p = await pixel(buffer, 200 - 20 > 0 ? 200 : 0, y);
            if (near(p, [0, 0, 255]) && rows.blue == null) rows.blue = y;
            if (near(p, [0, 255, 0]) && rows.green == null) rows.green = y;
        }
        expect(rows.blue).not.toBeNull();
        expect(rows.green).not.toBeNull();
        expect(rows.green).toBeGreaterThan(rows.blue);
    });

    test('a copy is drawn as well, and a higher layer sits in front', async () => {
        const red = await item('Red top', 'Shirts', [255, 0, 0]);
        const blue = await item('Blue top', 'Shirts', [0, 0, 255]);
        const o = wardrobe.createOutfit(conn, { items: [red, blue] }, ME).id;
        wardrobe.setOutfitLayout(conn, o, [
            { item_id: red, x: 0.1, y: 0.1, w: 0.3, z: 5, copies: [{ x: 0.6, y: 0.6, w: 0.3 }] },
            { item_id: blue, x: 0.1, y: 0.1, w: 0.3, z: 1 },
        ], { canvas_ratio: 1 });
        const { buffer } = await collage.render(conn, o, { width: 400 });
        expect(near(await pixel(buffer, 80, 80), [255, 0, 0])).toBe(true); // red over blue
        expect(near(await pixel(buffer, 280, 280), [255, 0, 0])).toBe(true); // the copy
    });

    test('items without a photo are skipped, an empty outfit is a blank canvas, and the key follows the photos and places', async () => {
        const bare = wardrobe.createItem(conn, { name: 'No photo', category: 'Hats' }, ME).id;
        const o = wardrobe.createOutfit(conn, { items: [bare] }, ME).id;
        const first = await collage.render(conn, o);
        expect(first.buffer.length).toBeGreaterThan(0);
        const withPhoto = await item('Red top', 'Shirts', [255, 0, 0]);
        wardrobe.setOutfitItems(conn, o, [bare, withPhoto]);
        const second = await collage.render(conn, o);
        expect(second.key).not.toBe(first.key);
        wardrobe.setOutfitLayout(conn, o, [{ item_id: withPhoto, x: 0.2, y: 0.2, w: 0.3 }]);
        expect((await collage.render(conn, o)).key).not.toBe(second.key);
        expect((await collage.render(conn, o)).key).toBe((await collage.render(conn, o)).key);
    });

    test('layoutOf gives saved places, stacks the rest, and auto replaces all of them', async () => {
        const a = await item('Red top', 'Shirts', [255, 0, 0]);
        const b = await item('Green flats', 'Flats', [0, 255, 0]);
        const bare = wardrobe.createItem(conn, { name: 'No photo' }, ME).id;
        const o = wardrobe.createOutfit(conn, { items: [a, b, bare] }, ME).id;
        wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0.4, y: 0.1, w: 0.3, z: 7 }]);
        const lay = await collage.layoutOf(conn, o);
        expect(lay.items.map((i) => i.id).sort()).toEqual([a, b].sort());
        const top = lay.items.find((i) => i.id === a);
        const shoes = lay.items.find((i) => i.id === b);
        expect(top).toMatchObject({ x: 0.4, y: 0.1, w: 0.3, z: 7, auto: false });
        expect(shoes.auto).toBe(true);
        expect(shoes.y).toBeGreaterThan(0.7);
        const all = await collage.layoutOf(conn, o, { auto: true });
        expect(all.items.every((i) => i.auto)).toBe(true);
        expect(all.items.find((i) => i.id === a).x).not.toBe(0.4);
    });

    test('renderItems draws a list of items on the automatic stack without saving anything', async () => {
        const a = await item('Red top', 'Shirts', [255, 0, 0]);
        const b = await item('Green flats', 'Flats', [0, 255, 0]);
        const before = conn.prepare('SELECT COUNT(*) AS n FROM wardrobe_outfits').get().n;
        const { buffer, key } = await collage.renderItems(conn, [a, b], { width: 300 });
        const meta = await sharp(buffer).metadata();
        expect([meta.width, meta.format]).toEqual([300, 'webp']);
        expect(key).toMatch(/^[a-f0-9]{16}$/);
        expect(conn.prepare('SELECT COUNT(*) AS n FROM wardrobe_outfits').get().n).toBe(before);
    });

    test('groupOf reads categories', () => {
        expect(['Sports shoes', 'Jeans', 'Hats', 'Dresses', 'Jackets', 'T-shirts', 'Flats'].map(collage.groupOf))
            .toEqual(['shoes', 'bottom', 'accessory', 'full', 'outer', 'top', 'shoes']);
    });
    test('a jacket and a top are offset so both stay visible', () => {
        const place = collage.autoPlaces([{ id: 1, group: 'outer', aspect: 1 }, { id: 2, group: 'top', aspect: 1 }], 1);
        const jacket = place.get(1);
        const top = place.get(2);
        expect(jacket.z).toBeLessThan(top.z);
        expect(top.x).toBeGreaterThan(jacket.x + 0.1);
        expect(top.y).toBeGreaterThan(jacket.y);
        const overlapW = Math.max(0, Math.min(jacket.x + jacket.w, top.x + top.w) - Math.max(jacket.x, top.x));
        expect(overlapW).toBeLessThan(Math.min(jacket.w, top.w) * 0.6);
    });

    test('a lone jacket keeps its normal place', () => {
        const place = collage.autoPlaces([{ id: 1, group: 'outer', aspect: 1 }], 1);
        const jacket = place.get(1);
        expect(Math.abs(jacket.x + jacket.w / 2 - 0.5)).toBeLessThan(0.01); // centred, as before
        expect(jacket.y).toBeLessThan(0.1);
    });
});
