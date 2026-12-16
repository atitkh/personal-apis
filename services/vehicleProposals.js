// What agents suggest for vehicles (migration 048). An agent files; only the owner approves or rejects. Approving applies
// the change through services/vehicles.js. A proposal whose target changed since it was filed is stale and cannot be approved.
const vehicles = require('./vehicles');
const { text, oneOf, toId } = require('./lib/validate');

const bad = (code, message, status = 400) => new vehicles.VehicleError(status, code, message);
const STATUSES = ['pending', 'approved', 'rejected'];
const PENDING_MAX = 50;
const LOG_KINDS = ['odometer', 'fuel', 'service'];
const stamp = () => new Date().toISOString();

const agentName = (caller) => {
    const name = caller && typeof caller.name === 'string' ? caller.name.trim().slice(0, 60) : '';
    if (!name) throw bad('no_caller', 'A caller name is required.', 403);
    return name;
};
const object = (v, what) => {
    if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.keys(v).length) throw bad('bad_request', `${what} must be an object with at least one field.`);
    // The VIN is the owner's to type.
    if (v.vin !== undefined) throw bad('bad_request', 'The VIN can only be set in the dashboard.');
    return v;
};

const shape = (row) => ({ ...row, payload: JSON.parse(row.payload) });
const need = (db, id) => {
    const row = toId(id) && db.prepare('SELECT * FROM vehicle_proposals WHERE id = ?').get(toId(id));
    if (!row) throw bad('not_found', `There is no vehicle proposal ${String(id).slice(0, 20)}.`, 404);
    return row;
};

// Runs fn in a transaction that is always rolled back: the real service checks the input, nothing is kept.
function dryRun(db, fn) {
    const undo = Symbol('undo');
    try { db.transaction(() => { fn(); throw undo; })(); } catch (err) { if (err !== undo) throw err; }
}

function entry(db, kind, id) {
    const row = toId(id) && db.prepare(`SELECT * FROM vehicle_${oneOf(bad, kind, 'kind', LOG_KINDS)} WHERE id = ? AND deleted_at IS NULL`).get(toId(id));
    if (!row) throw bad('not_found', `There is no ${kind} entry ${String(id).slice(0, 20)}.`, 404);
    return row;
}

// Why a pending proposal can no longer be applied, or null.
function staleReason(db, p) {
    try {
        if (p.kind === 'edit_vehicle' && vehicles.getVehicle(db, p.vehicle_id).updated_at !== p.base) return 'The vehicle has changed since this was suggested.';
        if ((p.kind === 'edit_log' || p.kind === 'delete_log') && entry(db, p.log_kind, p.entry_id).updated_at !== p.base) return 'The entry has changed since this was suggested.';
    } catch (e) {
        return 'What this refers to no longer exists.';
    }
    return null;
}

function file(db, by, { kind, vehicleId = null, logKind = null, entryId = null, base = null, payload, reason }) {
    const why = text(bad, reason, 'reason', 500, { field: true });
    const json = JSON.stringify(payload);
    if (db.prepare("SELECT COUNT(*) AS n FROM vehicle_proposals WHERE status = 'pending' AND proposed_by = ?").get(by).n >= PENDING_MAX) {
        throw bad('too_many', 'Too many suggestions are waiting. Ask the owner to decide on some first.', 409);
    }
    if (db.prepare("SELECT 1 FROM vehicle_proposals WHERE status = 'pending' AND kind = ? AND vehicle_id IS ? AND log_kind IS ? AND entry_id IS ? AND payload = ?").get(kind, vehicleId, logKind, entryId, json)) {
        throw bad('duplicate_proposal', 'The same suggestion is already waiting.', 409);
    }
    const id = Number(db.prepare(`INSERT INTO vehicle_proposals (kind, vehicle_id, log_kind, entry_id, base, payload, reason, proposed_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(kind, vehicleId, logKind, entryId, base, json, why, by, stamp()).lastInsertRowid);
    return shape(need(db, id));
}

function proposeVehicle(db, { fields, reason } = {}, caller) {
    const by = agentName(caller);
    const f = object(fields, 'fields');
    dryRun(db, () => vehicles.createVehicle(db, f, by));
    return file(db, by, { kind: 'add_vehicle', payload: { fields: f }, reason });
}

function proposeVehicleChange(db, { vehicle_id, changes, reason } = {}, caller) {
    const by = agentName(caller);
    const c = object(changes, 'changes');
    const v = vehicles.getVehicle(db, vehicle_id);
    dryRun(db, () => vehicles.updateVehicle(db, v.id, c, by));
    const before = Object.fromEntries(Object.keys(c).map((k) => [k, v[k] ?? null]));
    return file(db, by, { kind: 'edit_vehicle', vehicleId: v.id, base: v.updated_at, payload: { changes: c, before, name: v.name }, reason });
}

function proposeLogChange(db, { kind, entry_id, changes, reason } = {}, caller) {
    const by = agentName(caller);
    const c = object(changes, 'changes');
    const row = entry(db, kind, entry_id);
    dryRun(db, () => vehicles.updateEntry(db, kind, row.id, c, by));
    const before = Object.fromEntries(Object.keys(c).map((k) => [k, row[k] ?? null]));
    return file(db, by, { kind: 'edit_log', vehicleId: row.vehicle_id, logKind: kind, entryId: row.id, base: row.updated_at, payload: { changes: c, before, date: row.date }, reason });
}

function proposeLogDelete(db, { kind, entry_id, reason } = {}, caller) {
    const by = agentName(caller);
    const row = entry(db, kind, entry_id);
    return file(db, by, { kind: 'delete_log', vehicleId: row.vehicle_id, logKind: kind, entryId: row.id, base: row.updated_at, payload: { date: row.date, miles: row.miles }, reason });
}

const get = (db, id) => shape(need(db, id));

function list(db, { status, limit } = {}) {
    const n = Math.min(Math.max(Number(limit) || 100, 1), 200);
    const rows = status && status !== 'all'
        ? db.prepare('SELECT * FROM vehicle_proposals WHERE status = ? ORDER BY id DESC LIMIT ?').all(oneOf(bad, status, 'status', STATUSES), n)
        : db.prepare('SELECT * FROM vehicle_proposals ORDER BY id DESC LIMIT ?').all(n);
    return rows.map((row) => ({ ...shape(row), ...(row.status === 'pending' ? { stale: staleReason(db, row) } : {}) }));
}

const pendingCount = (db) => db.prepare("SELECT COUNT(*) AS n FROM vehicle_proposals WHERE status = 'pending'").get().n;

function decide(db, id, status, actor, note, ref = null) {
    db.prepare('UPDATE vehicle_proposals SET status = ?, decided_by = ?, decided_at = ?, decision_note = ?, result_ref = ? WHERE id = ?')
        .run(status, String(actor), stamp(), text(bad, note, 'note', 500, { field: true }), ref, id);
    return get(db, id);
}

const needPending = (db, id) => {
    const row = need(db, id);
    if (row.status !== 'pending') throw bad('decided', 'That suggestion was already decided.', 409);
    return row;
};

// Admin only: the routes that call these sit behind the owner's session.
function approve(db, id, actor, { note } = {}) {
    return db.transaction(() => {
        const row = needPending(db, id);
        const stale = staleReason(db, row);
        if (stale) throw bad('stale', stale, 409);
        const p = JSON.parse(row.payload);
        let ref = null;
        if (row.kind === 'add_vehicle') ref = `vehicles:${vehicles.createVehicle(db, p.fields, actor).id}`;
        else if (row.kind === 'edit_vehicle') ref = `vehicles:${vehicles.updateVehicle(db, row.vehicle_id, p.changes, actor).id}`;
        else if (row.kind === 'edit_log') ref = `${row.log_kind}:${vehicles.updateEntry(db, row.log_kind, row.entry_id, p.changes, actor).id}`;
        else ref = `${row.log_kind}:${vehicles.deleteEntry(db, row.log_kind, row.entry_id, actor).id}`;
        return decide(db, row.id, 'approved', actor, note, ref);
    })();
}

const reject = (db, id, actor, { note } = {}) => db.transaction(() => decide(db, needPending(db, id).id, 'rejected', actor, note))();

module.exports = { STATUSES, proposeVehicle, proposeVehicleChange, proposeLogChange, proposeLogDelete, get, list, pendingCount, staleReason, approve, reject };
