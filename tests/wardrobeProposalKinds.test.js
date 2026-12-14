process.env.HUB_DB_FILE = ':memory:';

// More kinds of suggestion: new item, outfit change, retire or restore, delete, and a wear. Everything here is invented.
const db = require('../db');
const wardrobe = require('../services/wardrobe');
const proposals = require('../services/wardrobeProposals');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const AGENT = { name: 'helper', admin: false };
const OWNER = { name: 'owner', admin: true };
const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const item = (name = 'Linen shirt', extra = {}) => wardrobe.createItem(conn, { name, ...extra }, 'seed').id;
const outfit = (name, items) => wardrobe.createOutfit(conn, { name, items }, 'seed');

describe('a new item', () => {
    test('is filed pending, creates nothing, and approving adds it', () => {
        const before = conn.prepare('SELECT COUNT(*) n FROM wardrobe_items').get().n;
        const p = proposals.proposeNewItem(conn, { fields: { name: 'Rain jacket', category: 'jacket', colours: ['yellow'] }, reason: 'gap for rain' }, AGENT);
        expect(p).toMatchObject({ kind: 'new_item', status: 'pending', payload: { fields: { name: 'Rain jacket' } } });
        expect(conn.prepare('SELECT COUNT(*) n FROM wardrobe_items').get().n).toBe(before);
        const done = proposals.approve(conn, p.id, OWNER);
        expect(done.result.item).toMatchObject({ name: 'Rain jacket', category: 'jacket' });
        expect(conn.prepare('SELECT COUNT(*) n FROM wardrobe_items').get().n).toBe(before + 1);
    });

    test('is refused with no name, unknown fields or an identical pending one', () => {
        expect(code(() => proposals.proposeNewItem(conn, { fields: { category: 'hat' } }, AGENT))).toBe('bad_name');
        expect(code(() => proposals.proposeNewItem(conn, { fields: { name: 'X', owner: 'me' } }, AGENT))).toBe('bad_fields');
        proposals.proposeNewItem(conn, { fields: { name: 'Hat' } }, AGENT);
        expect(code(() => proposals.proposeNewItem(conn, { fields: { name: 'Hat' } }, AGENT))).toBe('duplicate');
    });
});

describe('an outfit change', () => {
    test('records before and after, changes nothing until approved, then renames and swaps items', () => {
        const a = item('Coat'); const b = item('Boots'); const c = item('Scarf');
        const o = outfit('Winter', [a, b]);
        const p = proposals.proposeOutfitChange(conn, { outfit_id: o.id, changes: { name: 'Cold days', notes: 'with a scarf', items: [a, b, c] }, reason: 'better name' }, AGENT);
        expect(p).toMatchObject({ kind: 'outfit_change', outfit_id: o.id, payload: { before: { name: 'Winter', items: [a, b] }, changes: { name: 'Cold days' } } });
        expect(wardrobe.getOutfit(conn, o.id).name).toBe('Winter');
        const done = proposals.approve(conn, p.id, OWNER);
        const after = wardrobe.getOutfit(conn, o.id);
        expect(after.name).toBe('Cold days');
        expect(after.notes).toBe('with a scarf');
        expect(after.items.map((i) => i.id).sort()).toEqual([a, b, c].sort());
        expect(done.proposal.status).toBe('approved');
    });

    test('is refused when it changes nothing, names unknown fields, or an unknown outfit', () => {
        const a = item('Coat');
        const o = outfit('Winter', [a]);
        expect(code(() => proposals.proposeOutfitChange(conn, { outfit_id: o.id, changes: { name: 'Winter' } }, AGENT))).toBe('no_change');
        expect(code(() => proposals.proposeOutfitChange(conn, { outfit_id: o.id, changes: { colour: 'red' } }, AGENT))).toBe('bad_changes');
        expect(code(() => proposals.proposeOutfitChange(conn, { outfit_id: 9999, changes: { name: 'x' } }, AGENT))).toBe('not_found');
    });

    test('goes stale when the outfit changes first, and needs force', () => {
        const a = item('Coat'); const b = item('Boots');
        const o = outfit('Winter', [a]);
        const p = proposals.proposeOutfitChange(conn, { outfit_id: o.id, changes: { items: [a, b] } }, AGENT);
        const sleep = Date.now() + 5; while (Date.now() < sleep) { /* make the stamp differ */ }
        wardrobe.editOutfit(conn, o.id, { name: 'Renamed by owner' });
        expect(proposals.staleReason(conn, conn.prepare('SELECT * FROM wardrobe_proposals WHERE id = ?').get(p.id))).toMatch(/outfit changed/);
        expect(code(() => proposals.approve(conn, p.id, OWNER))).toBe('stale');
        proposals.approve(conn, p.id, OWNER, { force: true });
        expect(wardrobe.getOutfit(conn, o.id).items).toHaveLength(2);
    });
});

describe('retire, restore and delete', () => {
    test('a status suggestion retires, and is refused when already so', () => {
        const a = item('Old tee');
        expect(code(() => proposals.proposeItemStatus(conn, { item_id: a, to: 'restore' }, AGENT))).not.toBe('no error');
        const p = proposals.proposeItemStatus(conn, { item_id: a, to: 'retire', reason: 'worn out' }, AGENT);
        proposals.approve(conn, p.id, OWNER);
        expect(wardrobe.getItem(conn, a).status).toBe('retired');
    });

    test('a delete suggestion applies the delete rules on approval', () => {
        const a = item('Dup tee');
        const p = proposals.proposeDeleteItem(conn, { item_id: a, reason: 'duplicate' }, AGENT);
        expect(p.payload.blocked_by).toMatch(/Retire the item first/);
        expect(code(() => proposals.approve(conn, p.id, OWNER))).toBe('not_retired');
        expect(conn.prepare('SELECT status FROM wardrobe_proposals WHERE id = ?').get(p.id).status).toBe('pending');
        wardrobe.retireItem(conn, a, 'seed');
        const again = proposals.proposeDeleteItem(conn, { item_id: a }, AGENT);
        expect(again.payload.blocked_by).toBeUndefined();
        const done = proposals.approve(conn, again.id, OWNER);
        expect(done.result.deleted).toEqual({ item: a });
        expect(conn.prepare('SELECT COUNT(*) n FROM wardrobe_items WHERE id = ?').get(a).n).toBe(0);
        expect(conn.prepare('SELECT status, result_ref FROM wardrobe_proposals WHERE id = ?').get(again.id)).toMatchObject({ status: 'approved', result_ref: `deleted item:${a}` });
    });

    test('an outfit delete keeps its items', () => {
        const a = item('Coat');
        const o = outfit('Gone soon', [a]);
        const p = proposals.proposeDeleteOutfit(conn, { outfit_id: o.id, reason: 'never used' }, AGENT);
        proposals.approve(conn, p.id, OWNER);
        expect(conn.prepare('SELECT COUNT(*) n FROM wardrobe_outfits WHERE id = ?').get(o.id).n).toBe(0);
        expect(wardrobe.getItem(conn, a).name).toBe('Coat');
    });
});

describe('a wear', () => {
    test('is checked when filed and logged on approval', () => {
        const a = item('Tee');
        expect(code(() => proposals.proposeWear(conn, {}, AGENT))).toBe('wear_target');
        expect(code(() => proposals.proposeWear(conn, { item_id: a, worn_on: 'yesterday' }, AGENT))).not.toBe('no error');
        const p = proposals.proposeWear(conn, { item_id: a, worn_on: '2026-12-01', note: 'party', reason: 'seen in a photo' }, AGENT);
        expect(wardrobe.getItem(conn, a).worn_count).toBe(0);
        proposals.approve(conn, p.id, OWNER);
        expect(wardrobe.getItem(conn, a)).toMatchObject({ worn_count: 1, last_worn_on: '2026-12-01' });
    });
});

describe('outfits with the same items', () => {
    test('outfitsWithSameItems matches exact sets only, ignores the outfit itself, and getOutfit reports them', () => {
        const a = item('A'); const b = item('B'); const c = item('C');
        const first = outfit('First', [a, b]);
        const second = outfit('Second', [b, a]);
        outfit('Bigger', [a, b, c]);
        outfit('Smaller', [a]);
        expect(wardrobe.outfitsWithSameItems(conn, [a, b]).map((o) => o.id)).toEqual([first.id, second.id]);
        expect(wardrobe.outfitsWithSameItems(conn, [a, b], first.id).map((o) => o.id)).toEqual([second.id]);
        expect(wardrobe.outfitsWithSameItems(conn, [a, b, b, a]).length).toBe(2);
        expect(wardrobe.outfitsWithSameItems(conn, [])).toEqual([]);
        expect(wardrobe.getOutfit(conn, first.id).same_items_as).toEqual([{ id: second.id, name: 'Second' }]);
        expect(wardrobe.getOutfit(conn, second.id).same_items_as.map((o) => o.id)).toEqual([first.id]);
    });

    test('a suggested outfit or outfit change with identical items is filed with a notice for the agent', () => {
        const a = item('A'); const b = item('B'); const c = item('C');
        const existing = outfit('Existing', [a, b]);
        const proposed = proposals.proposeOutfit(conn, { name: 'Copy', items: [a, b] }, AGENT);
        expect(proposed.same_items_as).toEqual([{ id: existing.id, name: 'Existing' }]);
        expect(proposed.note).toMatch(/exactly the items of outfit/);
        const fresh = proposals.proposeOutfit(conn, { name: 'Different', items: [a, c] }, AGENT);
        expect(fresh.same_items_as).toBeUndefined();
        const other = outfit('Other', [a, c]);
        const change = proposals.proposeOutfitChange(conn, { outfit_id: other.id, changes: { items: [a, b] } }, AGENT);
        expect(change.same_items_as.map((o) => o.id)).toEqual([existing.id]);
    });
});
