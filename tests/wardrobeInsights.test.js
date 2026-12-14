process.env.HUB_DB_FILE = ':memory:';

// Every item, brand and price in this file is invented.
const db = require('../db');
const wardrobe = require('../services/wardrobe');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const ME = 'tester';
const NOW = '2026-12-10T12:00:00.000Z';
const add = (extra) => wardrobe.createItem(conn, { name: 'Thing', ...extra }, ME, { now: NOW }).id;
const field = (r, name) => r.breakdowns.find((b) => b.field === name);

describe('insights', () => {
    test('an empty wardrobe has zero totals and no breakdowns', () => {
        const r = wardrobe.insights(conn, { now: NOW });
        expect(r.totals).toMatchObject({ active: 0, retired: 0, outfits: 0, never_worn: 0, wears: 0 });
        expect(r.breakdowns).toEqual([]);
        expect(r.spend).toMatchObject({ priced_items: 0, total: 0, average: null });
        expect(r.wears_by_month).toHaveLength(12);
    });

    test('breakdowns come from the values that exist, grouped without regard to case', () => {
        add({ name: 'A', category: 'Jacket', colours: ['Navy', 'white'], brand: 'Acme' });
        add({ name: 'B', category: 'jacket', colours: ['navy'], brand: 'acme', tags: ['wool'] });
        add({ name: 'C', category: 'Shoes', colours: ['white'] });
        const r = wardrobe.insights(conn, { now: NOW });
        expect(field(r, 'category').values).toEqual([{ name: 'Jacket', count: 2 }, { name: 'Shoes', count: 1 }]);
        expect(field(r, 'colours').values.map((v) => [v.name.toLowerCase(), v.count])).toEqual([['navy', 2], ['white', 2]]);
        expect(field(r, 'brand').values).toEqual([{ name: 'Acme', count: 2 }]);
        expect(field(r, 'tags').distinct).toBe(1);
        expect(field(r, 'fabrics')).toBeUndefined(); // nothing has a fabric, so no breakdown
        add({ name: 'D', category: 'Scarf', fabrics: ['silk'] }); // a new value and a new field show up with no code change
        const again = wardrobe.insights(conn, { now: NOW });
        expect(field(again, 'category').values.map((v) => v.name)).toContain('Scarf');
        expect(field(again, 'fabrics').values).toEqual([{ name: 'silk', count: 1 }]);
    });

    test('long lists are cut to the top values with the rest counted', () => {
        for (let i = 0; i < 15; i++) add({ name: `I${i}`, category: `cat${String(i).padStart(2, '0')}` });
        add({ name: 'extra', category: 'cat00' });
        const c = field(wardrobe.insights(conn, { now: NOW }), 'category');
        expect(c.distinct).toBe(15);
        expect(c.values).toHaveLength(12);
        expect(c.values[0]).toEqual({ name: 'cat00', count: 2 });
        expect(c.other_items).toBe(3);
    });

    test('retired items are left out of the counts, wear and months are tallied', () => {
        const a = add({ name: 'Worn', category: 'top', price: 60 });
        const b = add({ name: 'Never', category: 'top', price: 40 });
        const gone = add({ name: 'Gone', category: 'hat' });
        wardrobe.retireItem(conn, gone, ME);
        wardrobe.logWear(conn, { item_id: a, worn_on: '2026-12-01' }, ME, { now: NOW });
        wardrobe.logWear(conn, { item_id: a, worn_on: '2026-11-20' }, ME, { now: NOW });
        const r = wardrobe.insights(conn, { now: NOW });
        expect(r.totals).toMatchObject({ active: 2, retired: 1, never_worn: 1, wears: 2 });
        expect(field(r, 'category').values).toEqual([{ name: 'top', count: 2 }]);
        expect(r.most_worn.map((i) => i.id)).toEqual([a]);
        expect(r.never_worn_items.map((i) => i.id)).toEqual([b]);
        expect(r.wears_by_month.slice(-2)).toEqual([{ month: '2026-11', wears: 1 }, { month: '2026-12', wears: 1 }]);
        expect(r.spend).toMatchObject({ priced_items: 2, total: 100, average: 50 });
        expect(r.spend.best_cost_per_wear).toEqual([expect.objectContaining({ id: a, cost_per_wear: 30 })]);
        expect(r.gaps).toMatchObject({ of: 2, missing: { brand: 2, size: 2, price: 0 } });
    });
});
