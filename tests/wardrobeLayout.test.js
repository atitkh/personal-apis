process.env.HUB_DB_FILE = ':memory:';

// Every item and outfit in this file is invented.
const db = require('../db');
const wardrobe = require('../services/wardrobe');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const ME = 'tester';
const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const item = (name) => wardrobe.createItem(conn, { name }, ME).id;
const outfit = (items) => wardrobe.createOutfit(conn, { name: 'Look', items }, ME).id;
const place = (o, id) => wardrobe.getOutfit(conn, o).items.find((i) => i.id === id);

describe('outfit layout', () => {
    test('a new outfit has no places and no canvas ratio', () => {
        const a = item('Coat');
        const o = wardrobe.getOutfit(conn, outfit([a]));
        expect(o.canvas_ratio).toBeNull();
        expect(o.items[0]).toMatchObject({ id: a, x: null, y: null, w: null, angle: null, z: null });
    });

    test('setOutfitLayout saves places and the canvas ratio', () => {
        const a = item('Coat'); const b = item('Boots');
        const o = outfit([a, b]);
        const out = wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0.1, y: 0.2, w: 0.5, angle: 0.1, z: 1 }, { item_id: b, x: 0.3, y: 0.7, w: 0.3 }], { canvas_ratio: 0.62 });
        expect(out.canvas_ratio).toBe(0.62);
        expect(place(o, a)).toMatchObject({ x: 0.1, y: 0.2, w: 0.5, angle: 0.1, z: 1 });
        expect(place(o, b)).toMatchObject({ x: 0.3, y: 0.7, w: 0.3, angle: null, z: null });
    });

    test('an entry with x null puts the item back on the automatic stack', () => {
        const a = item('Coat');
        const o = outfit([a]);
        wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0.1, y: 0.2, w: 0.5, z: 2 }]);
        wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: null }]);
        expect(place(o, a)).toMatchObject({ x: null, y: null, w: null, z: null });
    });

    test('bad input changes nothing and names the field', () => {
        const a = item('Coat'); const b = item('Boots'); const stray = item('Hat');
        const o = outfit([a, b]);
        wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0.1, y: 0.1, w: 0.4 }]);
        expect(code(() => wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0.5, y: 0.5, w: 0.4 }, { item_id: stray, x: 0, y: 0, w: 0.3 }]))).toBe('not_in_outfit');
        expect(code(() => wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 'left', y: 0, w: 0.3 }]))).toBe('bad_layout');
        expect(code(() => wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0, y: 0, w: 0 }]))).toBe('bad_layout');
        expect(code(() => wardrobe.setOutfitLayout(conn, o, 'nope'))).toBe('bad_layout');
        expect(code(() => wardrobe.setOutfitLayout(conn, o, [], { canvas_ratio: 50 }))).toBe('bad_layout');
        expect(place(o, a)).toMatchObject({ x: 0.1, w: 0.4 });
    });

    test('changing the members keeps the places of the items that stay', () => {
        const a = item('Coat'); const b = item('Boots'); const c = item('Hat');
        const o = outfit([a, b]);
        wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0.1, y: 0.2, w: 0.5, z: 3 }]);
        wardrobe.setOutfitItems(conn, o, [a, c]);
        expect(place(o, a)).toMatchObject({ x: 0.1, y: 0.2, w: 0.5, z: 3 });
        expect(place(o, c)).toMatchObject({ x: null });
    });

    test('an item can have copies (a pair of shoes) that survive a membership change', () => {
        const a = item('Boots'); const b = item('Coat');
        const o = outfit([a, b]);
        const pair = [{ x: 0.5, y: 0.8, w: 0.3, flip: true }];
        wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0.1, y: 0.8, w: 0.3, copies: pair }]);
        expect(place(o, a).copies).toEqual([{ x: 0.5, y: 0.8, w: 0.3, angle: 0, z: 0, flip: true }]);
        wardrobe.setOutfitItems(conn, o, [a]);
        expect(place(o, a).copies).toHaveLength(1);
        wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: null }]);
        expect(place(o, a).copies).toEqual([]);
    });

    test('bad copies are refused', () => {
        const a = item('Boots');
        const o = outfit([a]);
        expect(code(() => wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0, y: 0, w: 0.3, copies: [{ x: 'a', y: 0, w: 0.3 }] }]))).toBe('bad_layout');
        expect(code(() => wardrobe.setOutfitLayout(conn, o, [{ item_id: a, x: 0, y: 0, w: 0.3, copies: Array(6).fill({ x: 0, y: 0, w: 0.3 }) }]))).toBe('bad_layout');
    });
});
