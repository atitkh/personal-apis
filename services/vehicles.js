// Vehicles: the owner's cars with odometer readings, fill-ups and service records (migration 047).
//
// MODEL
//   vehicles           profile, shop specs (JSON) and status (active | retired), with revisions. `vin` is private: it is
//                      returned only with { reference: true }; everything else says has_vin.
//   vehicle_odometer   a plain mileage reading.
//   vehicle_fuel       one fill-up. full_tank and missed_previous drive the MPG figure.
//   vehicle_service    one job done, optionally with when the next one is due (miles and/or date).
// Log rows are soft-deleted. Dates are local calendar dates in the hub time zone. Mileage is in miles, fuel in US gallons.
// Renewal dates (registration, inspection, insurance) belong to Deadlines, not here.
//
// MILEAGE: backdated entries are allowed. An entry that does not fit the readings around it by date is stored, and the
// result carries `warnings`; it is never refused. The current odometer is the highest reading still active.
// MPG: measured from one full fill to the next, adding every partial fill between them. A fill marked missed_previous
// drops the running segment (and starts a new one if it is itself full).
//
// CALLER: every write takes an actor string (who did it); it is stored on the row and in the revision.
const { HubError } = require('./errors');
const { text, oneOf, toId } = require('./lib/validate');
const { needRow, commitRevision } = require('./lib/revisions');
const { hubTz, todayIn } = require('./lib/tz');

class VehicleError extends HubError {
    constructor(status, code, message, extra) {
        super(status, code, message);
        if (extra) this.extra = extra;
    }
}

const bad = (code, message, status = 400, extra) => new VehicleError(status, code, message, extra);
const notFound = (what, id) => bad('not_found', `There is no ${what} ${String(id).slice(0, 20)}.`, 404);
const REVISIONS = { table: 'vehicles', revTable: 'vehicle_revisions', fk: 'vehicle_id' };
const PROFILE = ['name', 'make', 'model', 'year', 'trim', 'plate', 'color', 'purchase_date', 'purchase_price', 'vin', 'notes'];
const SPECS = ['oil_weight', 'oil_capacity', 'tire_size', 'tire_psi', 'wiper_blades', 'battery_group', 'oil_filter', 'air_filter', 'cabin_filter'];
const CATEGORIES = ['oil', 'tires', 'brakes', 'alignment', 'battery', 'fluids', 'filters', 'inspection', 'registration', 'repair', 'wash', 'other'];
const STATUSES = ['active', 'retired'];
const TABLES = { odometer: 'vehicle_odometer', fuel: 'vehicle_fuel', service: 'vehicle_service' };
const WHAT = { odometer: 'odometer reading', fuel: 'fill-up', service: 'service record' };

const stamp = (now) => (now ? new Date(now) : new Date()).toISOString();
const who = (actor) => String(actor || 'unknown');
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const line = (v, name, max = 120) => text(bad, v, name, max, { collapse: true, field: true });

/* ---------- cleaners ---------- */

function cleanDate(v, name) {
    if (v == null || v === '') return null;
    const s = String(v);
    const d = /^\d{4}-\d\d-\d\d$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw bad('bad_date', `${name} must be a date like 2026-12-16.`, 400, { field: name });
    return s;
}

// The day something happened: today when left out, never in the future.
function pastDate(db, v, now) {
    const today = todayIn(hubTz(db, now), now ? new Date(now) : new Date());
    const d = cleanDate(v, 'date') || today;
    if (d > today) throw bad('bad_date', 'date cannot be in the future.', 400, { field: 'date' });
    return d;
}

function number(v, name, { min = 0, max = 1e9, integer = false, required = false, decimals = 2 } = {}) {
    if (v == null || v === '') {
        if (required) throw bad('bad_number', `${name} is required.`, 400, { field: name });
        return null;
    }
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
        throw bad('bad_number', `${name} must be a ${integer ? 'whole number' : 'number'} from ${min} to ${max}.`, 400, { field: name });
    }
    return integer ? n : round(n, decimals);
}

function flag(v, name, fallback) {
    if (v == null) return fallback;
    if (v === true || v === 1) return 1;
    if (v === false || v === 0) return 0;
    throw bad('bad_request', `${name} must be true or false.`, 400, { field: name });
}

function cleanSpecs(v, base = {}) {
    if (v === undefined) return base;
    if (v == null) return {};
    if (typeof v !== 'object' || Array.isArray(v)) throw bad('bad_specs', 'specs must be an object.', 400, { field: 'specs' });
    const out = { ...base };
    for (const [k, raw] of Object.entries(v)) {
        if (!SPECS.includes(k)) throw bad('bad_specs', `specs takes: ${SPECS.join(', ')}.`, 400, { field: 'specs' });
        const s = line(raw, k, 80);
        if (s) out[k] = s; else delete out[k];
    }
    return out;
}

// The profile fields named in `input`, cleaned; the rest come from `base`.
function profile(input, base) {
    const given = input || {};
    const has = (k) => given[k] !== undefined;
    const out = {};
    for (const k of PROFILE) out[k] = base[k] ?? null;
    if (has('name')) out.name = line(given.name, 'name');
    for (const k of ['make', 'model', 'trim', 'color']) if (has(k)) out[k] = line(given[k], k, 60);
    if (has('plate')) out.plate = text(bad, given.plate, 'plate', 20, { upper: true, collapse: true, field: true });
    if (has('vin')) out.vin = text(bad, given.vin, 'vin', 40, { upper: true, collapse: true, field: true });
    if (has('notes')) out.notes = text(bad, given.notes, 'notes', 4000, { field: true });
    if (has('year')) out.year = number(given.year, 'year', { min: 1900, max: 2100, integer: true });
    if (has('purchase_date')) out.purchase_date = cleanDate(given.purchase_date, 'purchase_date');
    if (has('purchase_price')) out.purchase_price = number(given.purchase_price, 'purchase_price');
    if (!out.name) throw bad('name_required', 'Give the vehicle a name.', 400, { field: 'name' });
    out.specs = cleanSpecs(given.specs, base.specs || {});
    return out;
}

/* ---------- reading ---------- */

const rowSpecs = (row) => { try { return JSON.parse(row.specs) || {}; } catch (e) { return {}; } };
const fieldsOf = (row) => ({ ...Object.fromEntries(PROFILE.map((k) => [k, row[k]])), specs: rowSpecs(row), status: row.status });
const need = (db, id) => needRow(db, 'vehicles', id, () => notFound('vehicle', id));
const commit = (db, id, meta) => commitRevision(db, REVISIONS, id, meta, fieldsOf);

function currentOdometer(db, vehicleId) {
    const sql = Object.values(TABLES).map((t) => `SELECT miles FROM ${t} WHERE vehicle_id = @id AND deleted_at IS NULL`).join(' UNION ALL ');
    return db.prepare(`SELECT MAX(miles) AS n FROM (${sql})`).get({ id: vehicleId }).n;
}

function shape(db, row, { reference = false } = {}) {
    const { vin, specs, current_rev, ...rest } = row;
    return { ...rest, specs: rowSpecs(row), rev: current_rev, ...(reference ? { vin } : vin ? { has_vin: true } : {}), odometer: currentOdometer(db, row.id) };
}

const getVehicle = (db, id, opts) => shape(db, need(db, id), opts);

function listVehicles(db, { status } = {}) {
    const rows = status === 'all'
        ? db.prepare('SELECT * FROM vehicles ORDER BY status, lower(name), id').all()
        : db.prepare('SELECT * FROM vehicles WHERE status = ? ORDER BY lower(name), id').all(status ? oneOf(bad, status, 'status', STATUSES) : 'active');
    return rows.map((r) => shape(db, r));
}

function history(db, id, { reference = false } = {}) {
    need(db, id);
    return db.prepare('SELECT rev, snapshot, source, actor, note, at FROM vehicle_revisions WHERE vehicle_id = ? ORDER BY rev DESC').all(toId(id)).map((r) => {
        const snapshot = JSON.parse(r.snapshot);
        if (!reference) delete snapshot.vin;
        return { ...r, snapshot };
    });
}

/* ---------- vehicle writes ---------- */

const COLUMNS = [...PROFILE, 'specs'];
const stored = (f) => ({ ...f, specs: JSON.stringify(f.specs) });

function createVehicle(db, input, actor, { now } = {}) {
    const f = profile(input, {});
    return db.transaction(() => {
        const at = stamp(now);
        const id = Number(db.prepare(`INSERT INTO vehicles (${COLUMNS.join(', ')}, created_at, updated_at, updated_by)
            VALUES (${COLUMNS.map((k) => `@${k}`).join(', ')}, @at, @at, @by)`).run({ ...stored(f), at, by: who(actor) }).lastInsertRowid);
        commit(db, id, { source: 'create', actor });
        return getVehicle(db, id);
    })();
}

function updateVehicle(db, id, input, actor, { note } = {}) {
    return db.transaction(() => {
        const row = need(db, id);
        const before = fieldsOf(row);
        const f = profile(input, before);
        const status = input && input.status !== undefined ? oneOf(bad, input.status, 'status', STATUSES) : row.status;
        const same = status === row.status && COLUMNS.every((k) => JSON.stringify(f[k]) === JSON.stringify(before[k]));
        if (same) return getVehicle(db, row.id);
        db.prepare(`UPDATE vehicles SET ${COLUMNS.map((k) => `${k} = @${k}`).join(', ')}, status = @status WHERE id = @id`).run({ ...stored(f), status, id: row.id });
        commit(db, row.id, { source: 'edit', actor, note: line(note, 'note', 200) });
        return getVehicle(db, row.id);
    })();
}

/* ---------- logs ---------- */

// Each kind's own columns, cleaned from `input` on top of `base` (the stored row when editing).
const CLEAN = {
    odometer: (input, base) => ({
        miles: number(input.miles ?? base.miles, 'miles', { max: 3000000, integer: true, required: true }),
        notes: input.notes !== undefined ? text(bad, input.notes, 'notes', 2000, { field: true }) : base.notes ?? null,
    }),
    fuel: (input, base) => {
        const out = {
            miles: number(input.miles ?? base.miles, 'miles', { max: 3000000, integer: true, required: true }),
            gallons: number(input.gallons ?? base.gallons, 'gallons', { min: 0.001, max: 500, required: true, decimals: 3 }),
            unit_price: number(input.unit_price !== undefined ? input.unit_price : base.unit_price, 'unit_price', { max: 100, decimals: 3 }),
            total: number(input.total !== undefined ? input.total : base.total, 'total', { max: 100000 }),
            full_tank: flag(input.full_tank, 'full_tank', base.full_tank ?? 1),
            missed_previous: flag(input.missed_previous, 'missed_previous', base.missed_previous ?? 0),
            station: input.station !== undefined ? line(input.station, 'station') : base.station ?? null,
            notes: input.notes !== undefined ? text(bad, input.notes, 'notes', 2000, { field: true }) : base.notes ?? null,
        };
        // Either price gives the other.
        if (out.total == null && out.unit_price != null) out.total = round(out.unit_price * out.gallons);
        else if (out.unit_price == null && out.total != null) out.unit_price = round(out.total / out.gallons, 3);
        return out;
    },
    service: (input, base) => {
        const keep = (k, clean) => (input[k] !== undefined ? clean(input[k]) : base[k] ?? null);
        const category = input.category ?? base.category;
        return {
            miles: keep('miles', (v) => number(v, 'miles', { max: 3000000, integer: true })),
            category: oneOf(bad, String(category || '').toLowerCase(), 'category', CATEGORIES),
            shop: keep('shop', (v) => line(v, 'shop')),
            cost: keep('cost', (v) => number(v, 'cost', { max: 1000000 })),
            parts: keep('parts', (v) => text(bad, v, 'parts', 2000, { field: true })),
            next_due_miles: keep('next_due_miles', (v) => number(v, 'next_due_miles', { max: 3000000, integer: true })),
            next_due_date: keep('next_due_date', (v) => cleanDate(v, 'next_due_date')),
            notes: keep('notes', (v) => text(bad, v, 'notes', 4000, { field: true })),
        };
    },
};

const kindOf = (kind) => { if (!TABLES[kind]) throw bad('bad_kind', `kind must be one of: ${Object.keys(TABLES).join(', ')}.`); return kind; };
const needEntry = (db, kind, id) => {
    const row = toId(id) && db.prepare(`SELECT * FROM ${TABLES[kind]} WHERE id = ? AND deleted_at IS NULL`).get(toId(id));
    if (!row) throw notFound(WHAT[kind], id);
    return row;
};

// Readings on an earlier day with more miles, or a later day with fewer.
function mileageWarnings(db, vehicleId, date, miles, skip) {
    if (miles == null) return [];
    const sql = Object.entries(TABLES).map(([kind, t]) => `SELECT '${kind}' AS kind, id, date, miles FROM ${t}
        WHERE vehicle_id = @v AND deleted_at IS NULL AND miles IS NOT NULL AND ((date < @date AND miles > @miles) OR (date > @date AND miles < @miles))`).join(' UNION ALL ');
    return db.prepare(`${sql} ORDER BY date`).all({ v: vehicleId, date, miles })
        .filter((r) => !(skip && r.kind === skip.kind && r.id === skip.id)).slice(0, 3)
        .map((r) => `${miles} miles on ${date} does not fit ${r.miles} miles on ${r.date}.`);
}

const entryShape = (kind, row) => {
    const { deleted_at, ...rest } = row;
    return kind === 'fuel' ? { ...rest, full_tank: !!row.full_tank, missed_previous: !!row.missed_previous } : rest;
};

function addEntry(db, kind, vehicleId, input, actor, { now } = {}) {
    kindOf(kind);
    const given = input || {};
    return db.transaction(() => {
        const vehicle = need(db, vehicleId);
        const fields = { date: pastDate(db, given.date, now), ...CLEAN[kind](given, {}) };
        const warnings = mileageWarnings(db, vehicle.id, fields.date, fields.miles);
        const at = stamp(now);
        const cols = Object.keys(fields);
        const id = Number(db.prepare(`INSERT INTO ${TABLES[kind]} (vehicle_id, ${cols.join(', ')}, created_at, updated_at, actor)
            VALUES (@vehicle_id, ${cols.map((k) => `@${k}`).join(', ')}, @at, @at, @actor)`).run({ ...fields, vehicle_id: vehicle.id, at, actor: who(actor) }).lastInsertRowid);
        return { ...entryShape(kind, needEntry(db, kind, id)), ...(warnings.length ? { warnings } : {}) };
    })();
}

function updateEntry(db, kind, id, input, actor, { now } = {}) {
    kindOf(kind);
    const given = input || {};
    return db.transaction(() => {
        const row = needEntry(db, kind, id);
        // Changing gallons or one price recomputes the other price figure, unless both were sent.
        const base = { ...row };
        if (kind === 'fuel' && (given.gallons !== undefined || given.unit_price !== undefined) && given.total === undefined) base.total = null;
        if (kind === 'fuel' && given.total !== undefined && given.unit_price === undefined) base.unit_price = null;
        const fields = { date: given.date !== undefined && given.date !== '' ? pastDate(db, given.date, now) : row.date, ...CLEAN[kind](given, base) };
        const warnings = mileageWarnings(db, row.vehicle_id, fields.date, fields.miles, { kind, id: row.id });
        const cols = Object.keys(fields);
        db.prepare(`UPDATE ${TABLES[kind]} SET ${cols.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @at, actor = @actor WHERE id = @id`)
            .run({ ...fields, at: stamp(now), actor: who(actor), id: row.id });
        return { ...entryShape(kind, needEntry(db, kind, row.id)), ...(warnings.length ? { warnings } : {}) };
    })();
}

function deleteEntry(db, kind, id, actor, { now } = {}) {
    kindOf(kind);
    const row = needEntry(db, kind, id);
    db.prepare(`UPDATE ${TABLES[kind]} SET deleted_at = ?, actor = ? WHERE id = ?`).run(stamp(now), who(actor), row.id);
    return { id: row.id, vehicle_id: row.vehicle_id, deleted: true };
}

// Newest first.
function listEntries(db, kind, vehicleId, { limit = 200, offset = 0 } = {}) {
    kindOf(kind);
    const vehicle = need(db, vehicleId);
    const n = Math.min(Math.max(Number(limit) || 200, 1), 1000);
    return db.prepare(`SELECT * FROM ${TABLES[kind]} WHERE vehicle_id = ? AND deleted_at IS NULL ORDER BY date DESC, miles DESC, id DESC LIMIT ? OFFSET ?`)
        .all(vehicle.id, n, Math.max(Number(offset) || 0, 0)).map((r) => entryShape(kind, r));
}

/* ---------- figures ---------- */

// One { date, miles, gallons, distance, mpg, cost } per measured stretch, oldest first. cost is null when any fill in
// the stretch has no price.
function mpgSegments(fills) {
    const out = [];
    let from = null;
    let gallons = 0;
    let cost = 0;
    for (const f of fills) {
        if (f.missed_previous) { from = null; gallons = 0; cost = 0; }
        if (from != null) { gallons += f.gallons; cost = cost == null || f.total == null ? null : cost + f.total; }
        if (!f.full_tank) continue;
        if (from != null && f.miles > from) {
            out.push({ date: f.date, miles: f.miles, gallons: round(gallons, 3), distance: f.miles - from, mpg: round((f.miles - from) / gallons, 1), cost: cost == null ? null : round(cost) });
        }
        from = f.miles;
        gallons = 0;
        cost = 0;
    }
    return out;
}

// The latest record of each category that says when it is next due, with what is left.
function upcoming(db, vehicleId, { now } = {}) {
    const vehicle = need(db, vehicleId);
    const today = todayIn(hubTz(db, now), now ? new Date(now) : new Date());
    const odometer = currentOdometer(db, vehicle.id);
    const latest = new Map();
    for (const r of db.prepare('SELECT * FROM vehicle_service WHERE vehicle_id = ? AND deleted_at IS NULL ORDER BY date DESC, id DESC').all(vehicle.id)) {
        if (!latest.has(r.category)) latest.set(r.category, r);
    }
    return [...latest.values()].filter((r) => r.next_due_miles != null || r.next_due_date).map((r) => {
        const miles_left = r.next_due_miles != null && odometer != null ? r.next_due_miles - odometer : null;
        const days_left = r.next_due_date ? Math.round((Date.parse(r.next_due_date) - Date.parse(today)) / 86400000) : null;
        return { service_id: r.id, category: r.category, from_miles: r.miles, from_date: r.date, next_due_miles: r.next_due_miles, next_due_date: r.next_due_date, miles_left, days_left };
    });
}

function summary(db, vehicleId, opts = {}) {
    const vehicle = need(db, vehicleId);
    const fills = db.prepare('SELECT * FROM vehicle_fuel WHERE vehicle_id = ? AND deleted_at IS NULL ORDER BY date, miles, id').all(vehicle.id);
    const jobs = db.prepare('SELECT date, category, cost FROM vehicle_service WHERE vehicle_id = ? AND deleted_at IS NULL').all(vehicle.id);
    const segments = mpgSegments(fills);
    const sum = (list, k) => list.reduce((n, x) => n + (x[k] || 0), 0);
    const priced = segments.filter((s) => s.cost != null);
    const fuel = round(sum(fills, 'total'));
    const service = round(sum(jobs, 'cost'));
    const months = new Map();
    const month = (date) => { const m = date.slice(0, 7); if (!months.has(m)) months.set(m, { month: m, fuel: 0, service: 0 }); return months.get(m); };
    for (const f of fills) month(f.date).fuel = round(month(f.date).fuel + (f.total || 0));
    for (const j of jobs) month(j.date).service = round(month(j.date).service + (j.cost || 0));
    const categories = new Map();
    for (const j of jobs) categories.set(j.category, round((categories.get(j.category) || 0) + (j.cost || 0)));
    const readings = Object.values(TABLES).map((t) => `SELECT miles FROM ${t} WHERE vehicle_id = @id AND deleted_at IS NULL`).join(' UNION ALL ');
    const range = db.prepare(`SELECT MIN(miles) AS lo, MAX(miles) AS hi FROM (${readings})`).get({ id: vehicle.id });
    const driven = range.hi != null ? range.hi - range.lo : 0;
    // The newest mileage reading by date: when it was taken and who logged it.
    const last = db.prepare(`${Object.entries(TABLES).map(([kind, t]) => `SELECT '${kind}' AS kind, date, miles, actor, created_at FROM ${t} WHERE vehicle_id = @id AND deleted_at IS NULL AND miles IS NOT NULL`).join(' UNION ALL ')}
        ORDER BY date DESC, created_at DESC LIMIT 1`).get({ id: vehicle.id });
    return {
        last_reading: last ? { kind: last.kind, date: last.date, actor: last.actor } : null,
        odometer: range.hi,
        miles_tracked: driven,
        mpg: segments.length ? round(sum(segments, 'distance') / sum(segments, 'gallons'), 1) : null,
        mpg_segments: segments,
        fuel_cost_per_mile: priced.length ? round(sum(priced, 'cost') / sum(priced, 'distance'), 3) : null,
        cost_per_mile: driven > 0 ? round((fuel + service) / driven, 3) : null,
        spend: { fuel, service, total: round(fuel + service) },
        by_month: [...months.values()].sort((a, b) => (a.month < b.month ? -1 : 1)),
        by_category: [...categories].map(([category, cost]) => ({ category, cost })).sort((a, b) => b.cost - a.cost),
        upcoming: upcoming(db, vehicle.id, opts),
    };
}

// For the dashboard's domain cards.
function stats(db) {
    const n = db.prepare("SELECT COUNT(*) AS n FROM vehicles WHERE status = 'active'").get().n;
    const last = db.prepare(`SELECT MAX(at) AS at FROM (SELECT MAX(updated_at) AS at FROM vehicles
        UNION ALL SELECT MAX(updated_at) FROM vehicle_odometer UNION ALL SELECT MAX(updated_at) FROM vehicle_fuel
        UNION ALL SELECT MAX(updated_at) FROM vehicle_service)`).get().at;
    return { records: n, label: n === 1 ? 'vehicle' : 'vehicles', lastChange: last };
}

module.exports = {
    stats,
    VehicleError, CATEGORIES, SPECS, STATUSES,
    createVehicle, updateVehicle, getVehicle, listVehicles, history,
    addEntry, updateEntry, deleteEntry, listEntries,
    currentOdometer, mpgSegments, upcoming, summary,
};
