process.env.HUB_DB_FILE = ':memory:';

// Every item, outfit and agent name here is invented.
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
const counts = () => ({
    outfits: conn.prepare('SELECT COUNT(*) AS n FROM wardrobe_outfits').get().n,
    revs: conn.prepare('SELECT COUNT(*) AS n FROM wardrobe_item_revisions').get().n,
});

describe('proposing', () => {
    test('an outfit proposal is filed pending and changes nothing', () => {
        const a = item('Coat'); const b = item('Boots');
        const before = counts();
        const p = proposals.proposeOutfit(conn, { name: 'Rainy day', items: [a, b, a], reason: 'rain tomorrow' }, AGENT);
        expect(p).toMatchObject({ kind: 'new_outfit', status: 'pending', proposed_by: 'helper', reason: 'rain tomorrow', payload: { name: 'Rainy day', items: [a, b] } });
        expect(counts()).toEqual(before);
        expect(proposals.pendingCount(conn)).toBe(1);
    });

    test('an outfit proposal is refused for an empty list, an unknown item, a retired item and a duplicate', () => {
        const a = item('Coat'); const old = item('Old hat');
        wardrobe.retireItem(conn, old, 'seed');
        expect(code(() => proposals.proposeOutfit(conn, { items: [] }, AGENT))).toBe('bad_items');
        expect(code(() => proposals.proposeOutfit(conn, { items: [a, 9999] }, AGENT))).toBe('not_found');
        expect(code(() => proposals.proposeOutfit(conn, { items: [a, old] }, AGENT))).toBe('retired_item');
        proposals.proposeOutfit(conn, { name: 'One', items: [a] }, AGENT);
        expect(code(() => proposals.proposeOutfit(conn, { name: 'One', items: [a] }, AGENT))).toBe('duplicate');
        expect(counts().outfits).toBe(0);
    });

    test('an item change records before and after for the changed fields only', () => {
        const a = item('Linen shirt', { brand: 'Acme' });
        const p = proposals.proposeChange(conn, { item_id: a, changes: { brand: 'Acme', fabrics: ['linen'] }, reason: 'label says linen' }, AGENT);
        expect(p.payload).toEqual({ changes: { fabrics: ['linen'] }, before: { fabrics: [] } });
        expect(wardrobe.getItem(conn, a).fabrics).toEqual([]);
    });

    test('an item change is refused for no change, unknown fields, bad values, a retired item and a duplicate', () => {
        const a = item('Linen shirt', { brand: 'Acme' });
        expect(code(() => proposals.proposeChange(conn, { item_id: a, changes: { brand: 'Acme' } }, AGENT))).toBe('no_change');
        expect(code(() => proposals.proposeChange(conn, { item_id: a, changes: { status: 'retired' } }, AGENT))).toBe('bad_changes');
        expect(code(() => proposals.proposeChange(conn, { item_id: a, changes: {} }, AGENT))).toBe('bad_changes');
        expect(code(() => proposals.proposeChange(conn, { item_id: a, changes: { price: 'lots' } }, AGENT))).not.toBe('no error');
        proposals.proposeChange(conn, { item_id: a, changes: { size: 'M' } }, AGENT);
        expect(code(() => proposals.proposeChange(conn, { item_id: a, changes: { size: 'M' } }, AGENT))).toBe('duplicate');
        wardrobe.retireItem(conn, a, 'seed');
        expect(code(() => proposals.proposeChange(conn, { item_id: a, changes: { size: 'L' } }, AGENT))).toBe('retired_item');
    });

    test('a proposer has a cap on waiting proposals', () => {
        const a = item('Coat');
        for (let i = 0; i < 50; i += 1) proposals.proposeOutfit(conn, { name: `Look ${i}`, items: [a] }, AGENT);
        expect(code(() => proposals.proposeOutfit(conn, { name: 'One more', items: [a] }, AGENT))).toBe('too_many_pending');
        proposals.proposeOutfit(conn, { name: 'Other agent', items: [a] }, { name: 'other', admin: false });
    });
});

describe('deciding', () => {
    test('an agent cannot approve or reject, even its own', () => {
        const a = item('Coat');
        const p = proposals.proposeOutfit(conn, { items: [a] }, AGENT);
        expect(code(() => proposals.approve(conn, p.id, AGENT))).toBe('not_admin');
        expect(code(() => proposals.reject(conn, p.id, AGENT))).toBe('not_admin');
        expect(proposals.get(conn, p.id).status).toBe('pending');
    });

    test('approving an outfit creates it, with edits applied, and cannot be repeated', () => {
        const a = item('Coat'); const b = item('Boots');
        const p = proposals.proposeOutfit(conn, { name: 'Rainy day', items: [a] }, AGENT);
        const out = proposals.approve(conn, p.id, OWNER, { note: 'nice', edits: { name: 'Wet day', items: [a, b] } });
        expect(out.proposal).toMatchObject({ status: 'approved', decided_by: 'owner', decision_note: 'nice', result_ref: `outfit:${out.result.outfit.id}` });
        expect(out.result.outfit).toMatchObject({ name: 'Wet day' });
        expect(out.result.outfit.items.map((i) => i.id).sort()).toEqual([a, b].sort());
        expect(code(() => proposals.approve(conn, p.id, OWNER))).toBe('not_pending');
        expect(code(() => proposals.reject(conn, p.id, OWNER))).toBe('not_pending');
    });

    test('approving an item change applies it through the normal edit, with a revision and a note', () => {
        const a = item('Linen shirt');
        const p = proposals.proposeChange(conn, { item_id: a, changes: { fabrics: ['linen'], brand: 'Acme' }, reason: 'tag' }, AGENT);
        const out = proposals.approve(conn, p.id, OWNER);
        expect(out.result.item).toMatchObject({ fabrics: ['linen'], brand: 'Acme', updated_by: 'owner' });
        const rev = conn.prepare('SELECT note FROM wardrobe_item_revisions WHERE item_id = ? ORDER BY rev DESC LIMIT 1').get(a);
        expect(rev.note).toContain(`proposal ${p.id}`);
    });

    test('a change gone stale is refused unless forced, and edits can narrow it', () => {
        const a = item('Linen shirt');
        const p = proposals.proposeChange(conn, { item_id: a, changes: { size: 'M' } }, AGENT);
        wardrobe.updateItem(conn, a, { notes: 'changed meanwhile' }, 'me');
        expect(code(() => proposals.approve(conn, p.id, OWNER))).toBe('stale');
        expect(wardrobe.getItem(conn, a).size).toBeNull();
        expect(proposals.approve(conn, p.id, OWNER, { force: true }).result.item.size).toBe('M');
        const q = proposals.proposeChange(conn, { item_id: a, changes: { brand: 'X', size: 'L' } }, AGENT);
        const out = proposals.approve(conn, q.id, OWNER, { edits: { changes: { size: 'L' } } });
        expect(out.result.item).toMatchObject({ size: 'L', brand: null });
    });

    test('a failed approval changes nothing and the proposal stays pending', () => {
        const a = item('Coat');
        const p = proposals.proposeOutfit(conn, { name: 'Look', items: [a] }, AGENT);
        const before = counts();
        expect(code(() => proposals.approve(conn, p.id, OWNER, { edits: { items: [a, 9999] } }))).toBe('not_found');
        expect(counts()).toEqual(before);
        expect(proposals.get(conn, p.id).status).toBe('pending');
    });

    test('reject keeps the wardrobe as it was and records the note; list filters', () => {
        const a = item('Coat');
        const p = proposals.proposeOutfit(conn, { name: 'Look', items: [a] }, AGENT);
        const q = proposals.proposeChange(conn, { item_id: a, changes: { size: 'M' } }, { name: 'other', admin: false });
        proposals.reject(conn, p.id, OWNER, { note: 'not my style' });
        expect(proposals.get(conn, p.id)).toMatchObject({ status: 'rejected', decision_note: 'not my style' });
        expect(counts().outfits).toBe(0);
        expect(proposals.list(conn, { status: 'pending' }).proposals.map((x) => x.id)).toEqual([q.id]);
        expect(proposals.list(conn, { proposed_by: 'helper', status: 'all' }).total).toBe(1);
        expect(proposals.list(conn, { kind: 'item_change' }).total).toBe(1);
        expect(code(() => proposals.list(conn, { status: 'maybe' }))).toBeTruthy();
    });
});

describe('briefing', () => {
    test('waiting proposals are one attention item with a count, and none when nothing waits', () => {
        const hooks = require('../services/briefingHooks');
        expect(hooks.wardrobe(conn).attention).toEqual([]);
        const a = item('Coat');
        proposals.proposeOutfit(conn, { name: 'A', items: [a] }, AGENT);
        const p = proposals.proposeOutfit(conn, { name: 'B', items: [a] }, AGENT);
        expect(hooks.wardrobe(conn).attention).toEqual([expect.objectContaining({ id: 'wardrobe:proposals', count: 2, severity: 'attention' })]);
        proposals.reject(conn, p.id, OWNER);
        expect(hooks.wardrobe(conn).attention[0].count).toBe(1);
    });
});

