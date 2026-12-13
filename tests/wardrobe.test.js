process.env.HUB_DB_FILE = ':memory:';

// Every item, outfit, brand and note in this file is invented.
const db = require('../db');
const wardrobe = require('../services/wardrobe');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const ME = 'tester';
const NOW = '2026-12-10T12:00:00.000Z';
const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const add = (extra = {}) => wardrobe.createItem(conn, { name: 'Linen shirt', colours: ['blue'], occasions: ['casual'], ...extra }, ME, { now: NOW }).id;
const names = (rows) => rows.map((r) => r.name);
const wornOn = (id) => { const r = wardrobe.getItem(conn, id); return [r.worn_count, r.last_worn_on]; };

describe('items', () => {
    test('create cleans the fields, starts active and files revision 1', () => {
        const s = wardrobe.createItem(conn, { name: '  Grey coat  ', colours: [' Grey ', 'grey', 'Navy'], tags: ['Winter'], price: '120.5', brand: 'Harbour' }, ME, { now: NOW });
        expect(s).toMatchObject({ name: 'Grey coat', colours: ['grey', 'navy'], tags: ['winter'], price: 120.5, status: 'active', worn_count: 0, last_worn_on: null, current_rev: 1, updated_by: ME });
        expect(conn.prepare('SELECT COUNT(*) AS n FROM wardrobe_item_revisions WHERE item_id = ?').get(s.id).n).toBe(1);
    });

    test('create rejects bad input with a code', () => {
        expect(code(() => wardrobe.createItem(conn, { name: '   ' }, ME))).toBe('bad_name');
        expect(code(() => wardrobe.createItem(conn, { name: 'Socks', colours: 'grey' }, ME))).toBe('bad_list');
        expect(code(() => wardrobe.createItem(conn, { name: 'Socks', price: -3 }, ME))).toBe('bad_price');
        expect(code(() => wardrobe.createItem(conn, { name: 'Socks', notes: 'x'.repeat(2001) }, ME))).toBe('bad_request');
    });

    test('a source id is filed once', () => {
        wardrobe.createItem(conn, { name: 'Hat', source: 'import', source_id: 'h-1' }, ME);
        expect(code(() => wardrobe.createItem(conn, { name: 'Other hat', source: 'import', source_id: 'h-1' }, ME))).toBe('duplicate');
    });

    test('each changed update is a revision; a no-op is not', () => {
        const id = add({ name: 'Denim jacket' });
        wardrobe.updateItem(conn, id, { brand: 'Northline', notes: 'Fits small' }, ME, { note: 'Checked label' });
        expect(wardrobe.getItem(conn, id).current_rev).toBe(2);
        wardrobe.updateItem(conn, id, { brand: 'Northline' }, ME);
        expect(wardrobe.getItem(conn, id).current_rev).toBe(2);
        const first = conn.prepare('SELECT snapshot, source FROM wardrobe_item_revisions WHERE item_id = ? AND rev = 1').get(id);
        expect(first.source).toBe('create');
        expect(JSON.parse(first.snapshot).brand).toBeNull();
        const second = conn.prepare('SELECT snapshot, source, note FROM wardrobe_item_revisions WHERE item_id = ? AND rev = 2').get(id);
        expect(second).toMatchObject({ source: 'edit', note: 'Checked label' });
        expect(JSON.parse(second.snapshot).brand).toBe('Northline');
    });

    test('update refuses an empty body, a blank name and an unknown item', () => {
        const id = add();
        expect(code(() => wardrobe.updateItem(conn, id, { status: 'retired' }, ME))).toBe('bad_request');
        expect(code(() => wardrobe.updateItem(conn, id, { name: ' ' }, ME))).toBe('bad_name');
        expect(code(() => wardrobe.updateItem(conn, 999, { brand: 'x' }, ME))).toBe('not_found');
    });
});

describe('listing', () => {
    test('filters by colour, occasion, never worn and text; retired items drop out of the default list', () => {
        const jeans = add({ name: 'Black jeans', colours: ['black'], occasions: ['work'], tags: ['denim'] });
        const dress = add({ name: 'Red dress', colours: ['red'], occasions: ['party'], notes: 'Silk lining' });
        add({ name: 'Wool scarf', colours: ['black'], occasions: ['casual'] });
        wardrobe.logWear(conn, { item_id: jeans, worn_on: '2026-11-01' }, ME);

        expect(names(wardrobe.listItems(conn, { colour: 'Black' }))).toEqual(['Black jeans', 'Wool scarf']);
        expect(names(wardrobe.listItems(conn, { occasion: 'party' }))).toEqual(['Red dress']);
        expect(names(wardrobe.listItems(conn, { never_worn: true }))).toEqual(['Red dress', 'Wool scarf']);
        expect(names(wardrobe.listItems(conn, { q: 'SILK' }))).toEqual(['Red dress']);
        expect(names(wardrobe.listItems(conn, { q: 'denim' }))).toEqual(['Black jeans']);

        wardrobe.retireItem(conn, dress, ME, { note: 'Too tight now' });
        expect(names(wardrobe.listItems(conn, {}))).toEqual(['Black jeans', 'Wool scarf']);
        expect(names(wardrobe.listItems(conn, { never_worn: true }))).toEqual(['Wool scarf']);
        expect(names(wardrobe.listItems(conn, { status: 'retired' }))).toEqual(['Red dress']);
        expect(code(() => wardrobe.retireItem(conn, dress, ME))).toBe('no_change');

        wardrobe.restoreItem(conn, dress, ME);
        expect(wardrobe.listItems(conn, {})).toHaveLength(3);
        expect(conn.prepare('SELECT source FROM wardrobe_item_revisions WHERE item_id = ? ORDER BY rev').all(dress).map((r) => r.source))
            .toEqual(['create', 'retire', 'restore']);
    });
});

describe('outfits', () => {
    test('membership is set as a whole and shows on each item', () => {
        const a = add({ name: 'Blue shirt' });
        const b = add({ name: 'Chinos' });
        const c = add({ name: 'Brogues' });
        const o = wardrobe.createOutfit(conn, { name: 'Friday supper', items: [a, b] }, ME);
        expect(o.items.map((i) => i.id)).toEqual([a, b]);
        expect(wardrobe.getItem(conn, a).outfits).toEqual([{ id: o.id, name: 'Friday supper' }]);

        wardrobe.setOutfitItems(conn, o.id, [c, c]);
        expect(wardrobe.getOutfit(conn, o.id).items.map((i) => i.id)).toEqual([c]);
        expect(wardrobe.getItem(conn, a).outfits).toEqual([]);

        expect(code(() => wardrobe.setOutfitItems(conn, o.id, [c, 999]))).toBe('not_found');
        expect(wardrobe.getOutfit(conn, o.id).items.map((i) => i.id)).toEqual([c]);
    });

    test('wearing an outfit bumps each of its items once, and the outfit', () => {
        const a = add({ name: 'Blue shirt' });
        const b = add({ name: 'Chinos' });
        const c = add({ name: 'Brogues' });
        const o = wardrobe.createOutfit(conn, { name: 'Office day', items: [a, b, c] }, ME);
        const w = wardrobe.logWear(conn, { outfit_id: o.id, worn_on: '2026-12-05' }, ME);
        expect(w).toMatchObject({ items_worn: 3, outfit_id: o.id, item_id: null });
        for (const id of [a, b, c]) expect(wornOn(id)).toEqual([1, '2026-12-05']);
        expect(wardrobe.getOutfit(conn, o.id)).toMatchObject({ worn_count: 1, last_worn_on: '2026-12-05' });
    });
});

describe('wear', () => {
    test('last_worn_on only moves forward', () => {
        const a = add();
        wardrobe.logWear(conn, { item_id: a, worn_on: '2026-12-09' }, ME);
        wardrobe.logWear(conn, { item_id: a, worn_on: '2026-10-01' }, ME);
        expect(wornOn(a)).toEqual([2, '2026-12-09']);
    });

    test('a wear without a date is dated in the hub time zone', () => {
        const a = add();
        wardrobe.logWear(conn, { item_id: a }, ME, { now: NOW });
        expect(wornOn(a)).toEqual([1, '2026-12-10']);
    });

    test('a wear needs exactly one target and a real date', () => {
        const a = add();
        const o = wardrobe.createOutfit(conn, { name: 'Pair', items: [a] }, ME).id;
        expect(code(() => wardrobe.logWear(conn, { worn_on: '2026-12-01' }, ME))).toBe('wear_target');
        expect(code(() => wardrobe.logWear(conn, { item_id: a, outfit_id: o, worn_on: '2026-12-01' }, ME))).toBe('wear_target');
        expect(code(() => wardrobe.logWear(conn, { item_id: 999, worn_on: '2026-12-01' }, ME))).toBe('not_found');
        expect(code(() => wardrobe.logWear(conn, { item_id: a, worn_on: '2026-02-30' }, ME))).toBe('bad_date');
        expect(() => conn.prepare("INSERT INTO wardrobe_wear (worn_on, created_at) VALUES ('2026-12-01', 'x')").run()).toThrow(/CHECK/);
        expect(wornOn(a)).toEqual([0, null]);
    });
});

describe('stats', () => {
    test('counts for the domain panel', () => {
        const a = add();
        add();
        const r = add();
        wardrobe.retireItem(conn, r, ME);
        wardrobe.createOutfit(conn, { name: 'Pair', items: [a] }, ME);
        wardrobe.logWear(conn, { item_id: a, worn_on: '2026-12-01' }, ME);
        expect(wardrobe.stats(conn)).toEqual({ items: 2, retired: 1, never_worn: 1, outfits: 1 });
    });
});
