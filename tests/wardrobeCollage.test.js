// Outfit collages: placed items land where they are saved, unplaced ones go where they are worn, copies are drawn, and the picture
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

    test('items without a place: shoes below the trousers, both inside the canvas', async () => {
        const pants = await item('Blue trousers', 'Trousers', [0, 0, 255]);
        const shoes = await item('Green flats', 'Flats', [0, 255, 0]);
        const o = wardrobe.createOutfit(conn, { items: [pants, shoes] }, ME).id;
        const { buffer } = await collage.render(conn, o, { width: 400 });
        const meta = await sharp(buffer).metadata();
        const rows = { blue: null, green: null };
        for (let y = 0; y < meta.height; y += 8) {
            const p = await pixel(buffer, 230, y);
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

    test('layoutOf gives saved places, works out the rest, and auto replaces all of them', async () => {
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
        expect(shoes.y).toBeGreaterThan(0.5);
        const all = await collage.layoutOf(conn, o, { auto: true });
        expect(all.items.every((i) => i.auto)).toBe(true);
        expect(all.items.find((i) => i.id === a).x).not.toBe(0.4);
    });

    test('renderItems draws a list of items as they are worn without saving anything', async () => {
        const a = await item('Red top', 'Shirts', [255, 0, 0]);
        const b = await item('Green flats', 'Flats', [0, 255, 0]);
        const before = conn.prepare('SELECT COUNT(*) AS n FROM wardrobe_outfits').get().n;
        const { buffer, key } = await collage.renderItems(conn, [a, b], { width: 300 });
        const meta = await sharp(buffer).metadata();
        expect([meta.width, meta.format]).toEqual([300, 'webp']);
        expect(key).toMatch(/^[a-f0-9]{16}$/);
        expect(conn.prepare('SELECT COUNT(*) AS n FROM wardrobe_outfits').get().n).toBe(before);
    });

    test('an item without a place goes where it belongs among the others, with its pair', async () => {
        const top = await item('Red top', 'Shirts', [255, 0, 0]);
        const shoe = await item('Green flats', 'Flats', [0, 255, 0]);
        const o = wardrobe.createOutfit(conn, { items: [top, shoe] }, ME).id;
        const all = (await collage.layoutOf(conn, o, { auto: true })).items.find((i) => i.id === shoe);
        wardrobe.setOutfitLayout(conn, o, [{ item_id: top, x: 0.3, y: 0.1, w: 0.4 }]);
        const one = (await collage.layoutOf(conn, o)).items.find((i) => i.id === shoe);
        expect([one.x, one.y, one.copies]).toEqual([all.x, all.y, all.copies]);
        expect(one.copies).toMatchObject([{ flip: true }]);
        const { buffer } = await collage.render(conn, o, { width: 400 });
        for (const p of [one, one.copies[0]]) expect(near(await pixel(buffer, Math.round((p.x + p.w / 2) * 400), Math.round(p.y * 640 + p.w * 200)), [0, 255, 0])).toBe(true);
    });

    test('empty margins of a picture do not count; arrange saves the places', async () => {
        const top = await item('Red top', 'Shirts', [255, 0, 0]);
        const jeans = wardrobe.createItem(conn, { name: 'Blue jeans', category: 'Jeans' }, ME).id;
        const file = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: await block(0, 0, 255, 60, 120), left: 70, top: 60 }]).png().toBuffer();
        await photos.store(conn, jeans, file, ME);
        const o = wardrobe.createOutfit(conn, { items: [top, jeans] }, ME).id;
        const saved = await collage.arrange(conn, o);
        const place = (id) => saved.items.find((i) => i.id === id);
        const hem = place(top).y + place(top).w * 0.625;
        const waist = place(jeans).y + place(jeans).w * 0.3 * 0.625;
        expect(waist - hem).toBeGreaterThan(0);
        expect(waist - hem).toBeLessThan(0.015);
        const { buffer } = await collage.render(conn, o, { width: 400 });
        expect(near(await pixel(buffer, 200, Math.round((waist + 0.02) * 640)), [0, 0, 255])).toBe(true);
        const bare = wardrobe.createOutfit(conn, { items: [wardrobe.createItem(conn, { name: 'No photo' }, ME).id] }, ME).id;
        await expect(collage.arrange(conn, bare)).rejects.toMatchObject({ code: 'no_photos' });
    });
});
