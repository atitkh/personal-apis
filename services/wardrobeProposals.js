'use strict';
// Wardrobe proposals: an agent suggests a change to the wardrobe; the owner approves or rejects. Nothing in the
// wardrobe changes until approval, and approval applies it through the same code as a direct edit (same checks, revisions and
// audit), so a proposal can never do more than a normal change could. Only an admin caller can decide; any caller can propose.
//   new_outfit   { name, notes, items: [ids] }       items must exist and be active
//   item_change  { changes: {field: value}, before } fields from wardrobe.EDITABLE; refused if it would change nothing
//   new_item     { fields }                          a new item, checked like a direct add
//   outfit_change { changes: { name, notes, items, layout }, before }   an existing outfit
//   item_status  { to: 'retire' | 'restore' }
//   delete_item  { name }    delete_outfit { name }   applied with the same rules as the dashboard delete, so a refusal is reported
//   log_wear     { worn_on, note }                   one item or one outfit worn
// A proposal is checked when it is filed (the real create/update runs in a transaction that is rolled back), and again on approval.
// An item_change goes stale when the item changed after the proposal (its revision moved) or was retired; approving then needs force.
const wardrobe = require('./wardrobe');
const { text, oneOf, toId } = require('./lib/validate');
const { limitOrDefault, clampOffset } = require('./lib/listing');

const KINDS = ['new_outfit', 'item_change', 'new_item', 'outfit_change', 'item_status', 'delete_item', 'delete_outfit', 'log_wear'];
const OUTFIT_FIELDS = ['name', 'notes', 'items', 'layout'];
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
    return { id: row.id, kind: row.kind, item_id: row.item_id, outfit_id: row.outfit_id, base_rev: row.base_rev, base_stamp: row.base_stamp, payload, reason: row.reason, status: row.status, proposed_by: row.proposed_by, created_at: row.created_at,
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
function noDuplicate(db, kind, itemId, payloadJson, outfitId = null) {
    const dup = db.prepare("SELECT id FROM wardrobe_proposals WHERE status = 'pending' AND kind = ? AND item_id IS ? AND outfit_id IS ? AND payload = ?").get(kind, itemId, outfitId, payloadJson);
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
        return withDuplicates(db, shape(need(db, id)), items, null);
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

// A filed proposal plus, when its item list is exactly another outfit's, who that is and a note the agent can act on.
function withDuplicates(db, proposal, items, excludeId) {
    const same = wardrobe.outfitsWithSameItems(db, items, excludeId);
    if (!same.length) return proposal;
    const names = same.map((o) => `#${o.id}${o.name ? ` "${o.name}"` : ''}`).join(', ');
    return { ...proposal, same_items_as: same, note: `These are exactly the items of outfit ${names}. The suggestion is filed and the owner will see a duplicate notice on it; a different combination may be more useful.` };
}

// Files one proposal (after the caller's checks): refuses an identical pending one, returns the stored proposal.
function file(db, c, { kind, itemId = null, outfitId = null, baseRev = null, baseStamp = null, payload, reason }) {
    const json = JSON.stringify(payload);
    noDuplicate(db, kind, itemId, json, outfitId);
    const id = Number(db.prepare(`INSERT INTO wardrobe_proposals (kind, item_id, outfit_id, base_rev, base_stamp, payload, reason, proposed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(kind, itemId, outfitId, baseRev, baseStamp, json, reason, c.name, stamp()).lastInsertRowid);
    return shape(need(db, id));
}

const idOrFail = (v, field) => {
    const id = toId(v);
    if (id == null) throw bad('bad_id', `${field} must be an id.`, 400, { field });
    return id;
};
const outfitRow = (db, id) => {
    const row = db.prepare('SELECT id, name, notes, updated_at FROM wardrobe_outfits WHERE id = ?').get(id);
    if (!row) throw bad('not_found', `There is no outfit ${id}.`, 404);
    return row;
};

// An agent suggests a new item. input { fields: { name, category, colours, ... }, reason }.
function proposeNewItem(db, input, caller) {
    const c = needCaller(caller);
    const given = input || {};
    const reason = text(bad, given.reason, 'reason', 500, { field: true });
    const fields = given.fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw bad('bad_fields', 'fields must be an object with at least a name.', 400, { field: 'fields' });
    const unknown = Object.keys(fields).filter((k) => !wardrobe.EDITABLE.includes(k));
    if (unknown.length) throw bad('bad_fields', `fields may hold only: ${wardrobe.EDITABLE.join(', ')}.`, 400, { field: 'fields' });
    return db.transaction(() => {
        guardPending(db, c.name);
        dryRun(db, () => wardrobe.createItem(db, fields, c.name));
        return file(db, c, { kind: 'new_item', payload: { fields }, reason });
    })();
}

// An agent suggests changes to an existing outfit. input { outfit_id, changes: { name, notes, items, layout }, reason }.
function proposeOutfitChange(db, input, caller) {
    const c = needCaller(caller);
    const given = input || {};
    const outfitId = idOrFail(given.outfit_id, 'outfit_id');
    const reason = text(bad, given.reason, 'reason', 500, { field: true });
    const ch = given.changes;
    if (!ch || typeof ch !== 'object' || Array.isArray(ch)) throw bad('bad_changes', 'changes must be an object of what to change.', 400, { field: 'changes' });
    const unknown = Object.keys(ch).filter((k) => !OUTFIT_FIELDS.includes(k));
    if (unknown.length || !Object.keys(ch).length) throw bad('bad_changes', `changes may hold only: ${OUTFIT_FIELDS.join(', ')}.`, 400, { field: 'changes' });
    return db.transaction(() => {
        guardPending(db, c.name);
        const row = outfitRow(db, outfitId);
        const beforeShape = wardrobe.getOutfit(db, outfitId);
        const beforeItems = beforeShape.items.map((i) => i.id).sort((a, b) => a - b);
        dryRun(db, () => applyOutfitChanges(db, outfitId, ch));
        const changes = {};
        const before = {};
        if (ch.name !== undefined && (ch.name || null) !== (beforeShape.name || null)) { changes.name = ch.name; before.name = beforeShape.name; }
        if (ch.notes !== undefined && (ch.notes || null) !== (beforeShape.notes || null)) { changes.notes = ch.notes; before.notes = beforeShape.notes; }
        if (ch.items !== undefined) {
            const next = [...new Set(ch.items.map((v) => toId(v)))].sort((a, b) => a - b);
            if (JSON.stringify(next) !== JSON.stringify(beforeItems)) { changes.items = ch.items; before.items = beforeItems; }
        }
        if (ch.layout !== undefined) changes.layout = ch.layout;
        if (!Object.keys(changes).length) throw bad('no_change', 'Those values are already what the outfit has.', 409);
        const filed = file(db, c, { kind: 'outfit_change', outfitId, baseStamp: row.updated_at, payload: { changes, before, name: beforeShape.name }, reason });
        return changes.items ? withDuplicates(db, filed, changes.items, outfitId) : filed;
    })();
}

// What approving an outfit change does: name, notes and items together, then the layout (which needs the final items).
function applyOutfitChanges(db, outfitId, changes) {
    const head = {};
    for (const k of ['name', 'notes', 'items']) if (changes[k] !== undefined) head[k] = changes[k];
    if (Object.keys(head).length) wardrobe.editOutfit(db, outfitId, head);
    if (changes.layout !== undefined) wardrobe.setOutfitLayout(db, outfitId, changes.layout);
}

// An agent suggests retiring or restoring an item. input { item_id, to: 'retire' | 'restore', reason }.
function proposeItemStatus(db, input, caller) {
    const c = needCaller(caller);
    const given = input || {};
    const itemId = idOrFail(given.item_id, 'item_id');
    const to = oneOf(bad, given.to, 'to', ['retire', 'restore']);
    const reason = text(bad, given.reason, 'reason', 500, { field: true });
    return db.transaction(() => {
        guardPending(db, c.name);
        const item = wardrobe.getItem(db, itemId);
        dryRun(db, () => (to === 'retire' ? wardrobe.retireItem(db, itemId, c.name) : wardrobe.restoreItem(db, itemId, c.name)));
        return file(db, c, { kind: 'item_status', itemId, baseRev: item.current_rev, payload: { to, name: item.name }, reason });
    })();
}

// An agent suggests deleting an item. The delete rules (retired, never worn, in no outfit) apply when the owner approves; if
// they would refuse it now, the proposal still files and says why in blocked_by, so the owner can fix that first.
function proposeDeleteItem(db, input, caller) {
    const c = needCaller(caller);
    const given = input || {};
    const itemId = idOrFail(given.item_id, 'item_id');
    const reason = text(bad, given.reason, 'reason', 500, { field: true });
    return db.transaction(() => {
        guardPending(db, c.name);
        const item = wardrobe.getItem(db, itemId);
        let blockedBy = null;
        try { dryRun(db, () => wardrobe.deleteItem(db, itemId)); } catch (e) { blockedBy = e.message; }
        return file(db, c, { kind: 'delete_item', itemId, baseRev: item.current_rev, payload: { name: item.name, ...(blockedBy ? { blocked_by: blockedBy } : {}) }, reason });
    })();
}

// An agent suggests deleting an outfit (its items stay).
function proposeDeleteOutfit(db, input, caller) {
    const c = needCaller(caller);
    const given = input || {};
    const outfitId = idOrFail(given.outfit_id, 'outfit_id');
    const reason = text(bad, given.reason, 'reason', 500, { field: true });
    return db.transaction(() => {
        guardPending(db, c.name);
        const row = outfitRow(db, outfitId);
        return file(db, c, { kind: 'delete_outfit', outfitId, baseStamp: row.updated_at, payload: { name: row.name }, reason });
    })();
}

// An agent suggests logging a wear. input { item_id or outfit_id, worn_on (YYYY-MM-DD, default today), note, reason }.
function proposeWear(db, input, caller) {
    const c = needCaller(caller);
    const given = input || {};
    const reason = text(bad, given.reason, 'reason', 500, { field: true });
    return db.transaction(() => {
        guardPending(db, c.name);
        const itemId = given.item_id != null && given.item_id !== '' ? idOrFail(given.item_id, 'item_id') : null;
        const outfitId = given.outfit_id != null && given.outfit_id !== '' ? idOrFail(given.outfit_id, 'outfit_id') : null;
        let label;
        dryRun(db, () => { wardrobe.logWear(db, { item_id: itemId, outfit_id: outfitId, worn_on: given.worn_on, note: given.note }, c.name); });
        if (itemId) label = wardrobe.getItem(db, itemId).name;
        else label = outfitRow(db, outfitId).name;
        const worn_on = given.worn_on || null;
        return file(db, c, { kind: 'log_wear', itemId, outfitId, payload: { worn_on, note: given.note || null, name: label }, reason });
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

// Why a proposal cannot be applied as it was filed, or null.
function staleReason(db, row) {
    if (row.kind === 'new_outfit' || row.kind === 'new_item') return null;
    if (row.kind === 'outfit_change' || row.kind === 'delete_outfit' || (row.kind === 'log_wear' && row.outfit_id)) {
        const o = row.outfit_id == null ? null : db.prepare('SELECT updated_at FROM wardrobe_outfits WHERE id = ?').get(row.outfit_id);
        if (!o) return 'The outfit no longer exists.';
        if (row.kind !== 'log_wear' && row.base_stamp && o.updated_at !== row.base_stamp) return 'The outfit changed after this was proposed.';
        return null;
    }
    const it = row.item_id == null ? null : db.prepare('SELECT status, current_rev FROM wardrobe_items WHERE id = ?').get(row.item_id);
    if (!it) return 'The item no longer exists.';
    if (row.kind === 'log_wear') return null;
    const to = row.kind === 'item_status' ? JSON.parse(row.payload).to : null;
    if (to === 'retire' && it.status !== 'active') return 'The item is already retired.';
    if (to === 'restore' && it.status === 'active') return 'The item is already active.';
    if (row.kind === 'item_status') return null;
    if (row.kind === 'delete_item') return it.current_rev !== row.base_rev ? 'The item changed after this was proposed.' : null;
    if (it.status !== 'active') return 'The item is retired.';
    if (it.current_rev !== row.base_rev) return 'The item changed after this was proposed.';
    return null;
}

// The owner approves. opts: { note, edits (new_outfit: { name, notes, items }; item_change: { changes }), force }.
// -> { proposal, result: { outfit | item } }. Nothing is applied when any check fails.
function approve(db, id, caller, opts = {}) {
    const out = approveInTransaction(db, id, caller, opts);
    if (out.dropPhoto) require('./wardrobePhotos').dropIfUnused(db, out.dropPhoto);
    const { dropPhoto, ...rest } = out; // eslint-disable-line no-unused-vars
    return rest;
}

function approveInTransaction(db, id, caller, opts) {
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
        let dropPhoto = null;
        const stale = staleReason(db, row);
        if (stale && opts.force !== true && row.kind !== 'new_outfit') throw bad('stale', `${stale} Approve with force to apply it anyway, or reject it.`, 409, { reason: stale });
        const by = `Approved proposal ${row.id} from ${row.proposed_by}`;
        // Decided first, so a delete is not held back by its own pending proposal; it all rolls back if the change fails.
        db.prepare("UPDATE wardrobe_proposals SET status = 'approved', decided_by = ?, decided_at = ?, decision_note = ?, result_ref = NULL WHERE id = ?").run(c.name, stamp(), note, row.id);
        if (row.kind === 'new_outfit') {
            const final = { name: edits.name !== undefined ? edits.name : payload.name, notes: edits.notes !== undefined ? edits.notes : payload.notes, items: edits.items !== undefined ? edits.items : payload.items };
            if (!Array.isArray(final.items) || !final.items.length) throw bad('bad_items', 'An outfit needs at least one item.', 400, { field: 'items' });
            activeItems(db, [...new Set(final.items.map((v) => toId(v)))]);
            result = { outfit: wardrobe.createOutfit(db, final, c.name) };
            ref = `outfit:${result.outfit.id}`;
        } else if (row.kind === 'item_change') {
            const changes = edits.changes !== undefined ? edits.changes : payload.changes;
            result = { item: wardrobe.updateItem(db, row.item_id, changes, c.name, { note: by }) };
            ref = `item:${row.item_id}`;
        } else if (row.kind === 'new_item') {
            result = { item: wardrobe.createItem(db, edits.fields !== undefined ? edits.fields : payload.fields, c.name) };
            ref = `item:${result.item.id}`;
        } else if (row.kind === 'outfit_change') {
            const changes = edits.changes !== undefined ? edits.changes : payload.changes;
            applyOutfitChanges(db, row.outfit_id, changes);
            result = { outfit: wardrobe.getOutfit(db, row.outfit_id) };
            ref = `outfit:${row.outfit_id}`;
        } else if (row.kind === 'item_status') {
            result = { item: payload.to === 'retire' ? wardrobe.retireItem(db, row.item_id, c.name, { note: by }) : wardrobe.restoreItem(db, row.item_id, c.name, { note: by }) };
            ref = `item:${row.item_id}`;
        } else if (row.kind === 'delete_item') {
            const gone = wardrobe.deleteItem(db, row.item_id);
            dropPhoto = gone.photo;
            result = { deleted: { item: gone.id } };
            ref = `deleted item:${gone.id}`;
        } else if (row.kind === 'delete_outfit') {
            const gone = wardrobe.deleteOutfit(db, row.outfit_id);
            result = { deleted: { outfit: gone.id } };
            ref = `deleted outfit:${gone.id}`;
        } else if (row.kind === 'log_wear') {
            result = { wear: wardrobe.logWear(db, { item_id: row.item_id, outfit_id: row.outfit_id, worn_on: payload.worn_on, note: payload.note }, c.name) };
            ref = row.item_id ? `item:${row.item_id}` : `outfit:${row.outfit_id}`;
        } else {
            throw bad('bad_kind', `Unknown kind ${row.kind}.`);
        }
        db.prepare('UPDATE wardrobe_proposals SET result_ref = ? WHERE id = ?').run(ref, row.id);
        return { proposal: shape(need(db, row.id)), result, dropPhoto };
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

module.exports = { KINDS, STATUSES, proposeOutfit, proposeChange, proposeNewItem, proposeOutfitChange, proposeItemStatus, proposeDeleteItem, proposeDeleteOutfit, proposeWear, get, list, pendingCount, staleReason, approve, reject };
