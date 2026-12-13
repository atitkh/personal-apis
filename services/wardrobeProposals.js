'use strict';
// Wardrobe proposals: an agent suggests a new outfit or changes to an item's fields; the owner approves or rejects. Nothing in the
// wardrobe changes until approval, and approval applies it through the same code as a direct edit (same checks, revisions and
// audit), so a proposal can never do more than a normal change could. Only an admin caller can decide; any caller can propose.
//   new_outfit   { name, notes, items: [ids] }       items must exist and be active
//   item_change  { changes: {field: value}, before } fields from wardrobe.EDITABLE; refused if it would change nothing
// A proposal is checked when it is filed (the real create/update runs in a transaction that is rolled back), and again on approval.
// An item_change goes stale when the item changed after the proposal (its revision moved) or was retired; approving then needs force.
const wardrobe = require('./wardrobe');
const { text, oneOf, toId } = require('./lib/validate');
const { limitOrDefault, clampOffset } = require('./lib/listing');

const KINDS = ['new_outfit', 'item_change'];
const STATUSES = ['pending', 'approved', 'rejected'];
const PENDING_PER_PROPOSER = 50;
const LIST_MAX = 100;
const bad = (code, message, status = 400, extra) => new wardrobe.WardrobeError(status, code, message, extra);
const stamp = () => new Date().toISOString();
const ROLLBACK = Symbol('rollback');

function needCaller(caller) {
    if (!caller || typeof caller.name !== 'string' || !caller.name.trim()) throw bad('no_caller', 'A caller name is required.', 403);
    return { name: caller.name.trim().slice(0, 60), admin: caller.admin === true };
}
const needAdmin = (c) => { if (!c.admin) throw bad('not_admin', 'Only the owner can approve or reject a proposal.', 403); };

// Runs fn inside a transaction that is always rolled back: the real service checks the input, nothing is kept.
function dryRun(db, fn) {
    try { db.transaction(() => { fn(); throw ROLLBACK; })(); } catch (e) { if (e !== ROLLBACK) throw e; }
}

function shape(row) {
    const payload = JSON.parse(row.payload);
    return { id: row.id, kind: row.kind, item_id: row.item_id, base_rev: row.base_rev, payload, reason: row.reason, status: row.status, proposed_by: row.proposed_by, created_at: row.created_at,
        decided_by: row.decided_by, decided_at: row.decided_at, decision_note: row.decision_note, result_ref: row.result_ref };
}
const need = (db, id) => {
    const row = db.prepare('SELECT * FROM wardrobe_proposals WHERE id = ?').get(toId(id));
    if (!row) throw bad('not_found', `There is no proposal ${String(id).slice(0, 20)}.`, 404);
    return row;
};

function guardPending(db, who) {
    const n = db.prepare("SELECT COUNT(*) AS n FROM wardrobe_proposals WHERE status = 'pending' AND proposed_by = ?").get(who).n;
    if (n >= PENDING_PER_PROPOSER) throw bad('too_many_pending', `You already have ${n} proposals waiting. Wait for a decision first.`, 429);
}
function noDuplicate(db, kind, itemId, payloadJson) {
    const dup = db.prepare("SELECT id FROM wardrobe_proposals WHERE status = 'pending' AND kind = ? AND item_id IS ? AND payload = ?").get(kind, itemId, payloadJson);
    if (dup) throw bad('duplicate', 'An identical proposal is already waiting.', 409, { id: dup.id });
}

function activeItems(db, ids) {
    for (const id of ids) {
        const it = db.prepare('SELECT status FROM wardrobe_items WHERE id = ?').get(id);
        if (!it) throw bad('not_found', `There is no wardrobe item ${id}.`, 404);
        if (it.status !== 'active') throw bad('retired_item', `Item ${id} is retired and cannot go into a new outfit.`, 400, { field: 'items' });
    }
}

// An agent suggests a new outfit. input { name, notes, items: [item ids], reason }.
function proposeOutfit(db, input, caller) {
    const c = needCaller(caller);
    const given = input || {};
    const reason = text(bad, given.reason, 'reason', 500, { field: true });
    const items = Array.isArray(given.items) ? [...new Set(given.items.map((v) => toId(v)))] : null;
    if (!items || !items.length || items.includes(null)) throw bad('bad_items', 'items must be a non-empty list of item ids.', 400, { field: 'items' });
    return db.transaction(() => {
        guardPending(db, c.name);
        activeItems(db, items);
        const payload = { name: text(bad, given.name, 'name', 120, { collapse: true, field: true }), notes: text(bad, given.notes, 'notes', 2000, { field: true }), items };
        dryRun(db, () => wardrobe.createOutfit(db, payload, c.name));
        const json = JSON.stringify(payload);
        noDuplicate(db, 'new_outfit', null, json);
        const id = Number(db.prepare(`INSERT INTO wardrobe_proposals (kind, payload, reason, proposed_by, created_at) VALUES ('new_outfit', ?, ?, ?, ?)`)
            .run(json, reason, c.name, stamp()).lastInsertRowid);
        return shape(need(db, id));
    })();
}

// An agent suggests changes to one item. input { item_id, changes: { field: value }, reason }.
function proposeChange(db, input, caller) {
    const c = needCaller(caller);
    const given = input || {};
    const itemId = toId(given.item_id);
    if (itemId == null) throw bad('bad_item', 'item_id must be an item id.', 400, { field: 'item_id' });
    const reason = text(bad, given.reason, 'reason', 500, { field: true });
    const ch = given.changes;
    if (!ch || typeof ch !== 'object' || Array.isArray(ch)) throw bad('bad_changes', 'changes must be an object of fields to change.', 400, { field: 'changes' });
    const unknown = Object.keys(ch).filter((k) => !wardrobe.EDITABLE.includes(k));
    if (unknown.length || !Object.keys(ch).length) throw bad('bad_changes', `changes may hold only: ${wardrobe.EDITABLE.join(', ')}.`, 400, { field: 'changes' });
    return db.transaction(() => {
        guardPending(db, c.name);
        const item = wardrobe.getItem(db, itemId);
        if (item.status !== 'active') throw bad('retired_item', 'This item is retired.', 400, { field: 'item_id' });
        let after;
        dryRun(db, () => { after = wardrobe.updateItem(db, itemId, ch, c.name); });
        const changes = {};
        const before = {};
        for (const k of Object.keys(ch)) {
            if (JSON.stringify(after[k]) !== JSON.stringify(item[k])) { changes[k] = after[k]; before[k] = item[k]; }
        }
        if (!Object.keys(changes).length) throw bad('no_change', 'Those values are already what the item has.', 409);
        const json = JSON.stringify({ changes, before });
        noDuplicate(db, 'item_change', itemId, json);
        const id = Number(db.prepare(`INSERT INTO wardrobe_proposals (kind, item_id, base_rev, payload, reason, proposed_by, created_at) VALUES ('item_change', ?, ?, ?, ?, ?, ?)`)
            .run(itemId, item.current_rev, json, reason, c.name, stamp()).lastInsertRowid);
        return shape(need(db, id));
    })();
}

function get(db, id) { return shape(need(db, id)); }

// Proposals, newest first. Filters: status, kind, proposed_by, item_id; paging via limit/offset.
function list(db, opts = {}) {
    const where = [];
    const args = {};
    if (opts.status != null && opts.status !== '' && opts.status !== 'all') { args.status = oneOf(bad, opts.status, 'status', STATUSES); where.push('status = @status'); }
    if (opts.kind) { args.kind = oneOf(bad, opts.kind, 'kind', KINDS); where.push('kind = @kind'); }
    if (opts.proposed_by) { args.by = String(opts.proposed_by); where.push('proposed_by = @by'); }
    if (opts.item_id != null && opts.item_id !== '') { args.item = toId(opts.item_id); where.push('item_id = @item'); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM wardrobe_proposals ${w}`).get(args).n;
    args.limit = limitOrDefault(opts.limit, 50, LIST_MAX);
    args.offset = clampOffset(opts.offset);
    const rows = db.prepare(`SELECT * FROM wardrobe_proposals ${w} ORDER BY id DESC LIMIT @limit OFFSET @offset`).all(args);
    return { proposals: rows.map(shape), total };
}

const pendingCount = (db) => db.prepare("SELECT COUNT(*) AS n FROM wardrobe_proposals WHERE status = 'pending'").get().n;

// Why an item_change cannot be applied as it was filed, or null.
function staleReason(db, row) {
    const it = db.prepare('SELECT status, current_rev FROM wardrobe_items WHERE id = ?').get(row.item_id);
    if (!it) return 'The item no longer exists.';
    if (it.status !== 'active') return 'The item is retired.';
    if (it.current_rev !== row.base_rev) return 'The item changed after this was proposed.';
    return null;
}

// The owner approves. opts: { note, edits (new_outfit: { name, notes, items }; item_change: { changes }), force }.
// -> { proposal, result: { outfit | item } }. Nothing is applied when any check fails.
function approve(db, id, caller, opts = {}) {
    const c = needCaller(caller);
    needAdmin(c);
    return db.transaction(() => {
        const row = need(db, id);
        if (row.status !== 'pending') throw bad('not_pending', `This proposal is already ${row.status}.`, 409);
        const note = text(bad, opts.note, 'note', 500, { field: true });
        const payload = JSON.parse(row.payload);
        const edits = opts.edits || {};
        let result;
        let ref;
        if (row.kind === 'new_outfit') {
            const final = { name: edits.name !== undefined ? edits.name : payload.name, notes: edits.notes !== undefined ? edits.notes : payload.notes, items: edits.items !== undefined ? edits.items : payload.items };
            if (!Array.isArray(final.items) || !final.items.length) throw bad('bad_items', 'An outfit needs at least one item.', 400, { field: 'items' });
            activeItems(db, [...new Set(final.items.map((v) => toId(v)))]);
            result = { outfit: wardrobe.createOutfit(db, final, c.name) };
            ref = `outfit:${result.outfit.id}`;
        } else {
            const stale = staleReason(db, row);
            if (stale && opts.force !== true) throw bad('stale', `${stale} Approve with force to apply it anyway, or reject it.`, 409, { reason: stale });
            const changes = edits.changes !== undefined ? edits.changes : payload.changes;
            result = { item: wardrobe.updateItem(db, row.item_id, changes, c.name, { note: `Approved proposal ${row.id} from ${row.proposed_by}` }) };
            ref = `item:${row.item_id}`;
        }
        db.prepare("UPDATE wardrobe_proposals SET status = 'approved', decided_by = ?, decided_at = ?, decision_note = ?, result_ref = ? WHERE id = ?")
            .run(c.name, stamp(), note, ref, row.id);
        return { proposal: shape(need(db, row.id)), result };
    })();
}

function reject(db, id, caller, opts = {}) {
    const c = needCaller(caller);
    needAdmin(c);
    return db.transaction(() => {
        const row = need(db, id);
        if (row.status !== 'pending') throw bad('not_pending', `This proposal is already ${row.status}.`, 409);
        const note = text(bad, opts.note, 'note', 500, { field: true });
        db.prepare("UPDATE wardrobe_proposals SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?").run(c.name, stamp(), note, row.id);
        return shape(need(db, row.id));
    })();
}

module.exports = { KINDS, STATUSES, proposeOutfit, proposeChange, get, list, pendingCount, staleReason, approve, reject };
