// Health: steps, distance and floors per hour, and values of a whole day (heart rate, energy, sleep), as sources send them (POST /hub/health,
// routes/hub/health.js, with the write-only token of services/locationKeys.js). As private as the lifelog: a key with "*" does not reach it.
// No value ever goes into a log, an error or the activity log.
//
//   health_hours  the amount inside an hour, by its start in UTC milliseconds
//   health_days   one value of a local date, with the lowest and the highest where that says more
//
// A measure is a slug. The ones below have a name, a unit and a way to make a day of them; any other is stored too and shown by its slug.
// Two sources of the same measure are never added up: they counted the same steps.
const { HubError } = require('./errors');
const locationDays = require('./locationDays');
const { hourIn } = require('./lib/tz');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const OLDEST = Date.UTC(2010, 0, 1); // older than any source: a clock that was never set
const USUAL_DAYS = 28;
const USUAL_MIN = 7; // fewer days say nothing about what is usual
const RANGE_DAYS = 31;
const MAX_VALUE = 1e7;
const SLUG_RE = /^[a-z][a-z0-9_]{0,39}$/;
const UNIT_RE = /^[\p{L}\p{N}%°/²³.]{1,15}$/u;

// day: how the day comes out of its hours. sum: added up; last: the last one; range: lowest to highest.
const MEASURES = {
    steps: { label: 'Steps', unit: 'steps', day: 'sum' },
    distance: { label: 'Walking and running', unit: 'm', day: 'sum' },
    floors: { label: 'Floors', unit: 'floors', day: 'sum' },
    active_energy: { label: 'Active energy', unit: 'kcal', day: 'sum' },
    resting_energy: { label: 'Resting energy', unit: 'kcal', day: 'sum' },
    exercise_time: { label: 'Exercise', unit: 'min', day: 'sum' },
    heart_rate: { label: 'Heart rate', unit: 'bpm', day: 'range' },
    resting_heart_rate: { label: 'Resting heart rate', unit: 'bpm', day: 'last' },
    heart_rate_variability: { label: 'Heart rate variability', unit: 'ms', day: 'last' },
    blood_oxygen: { label: 'Blood oxygen', unit: '%', day: 'range' },
    respiratory_rate: { label: 'Breaths', unit: 'br/min', day: 'range' },
    sleep_duration: { label: 'Sleep', unit: 'min', day: 'last' },
    core_sleep: { label: 'Core sleep', unit: 'min', day: 'last' },
    deep_sleep: { label: 'Deep sleep', unit: 'min', day: 'last' },
    rem_sleep: { label: 'REM sleep', unit: 'min', day: 'last' },
    awake: { label: 'Awake in bed', unit: 'min', day: 'last' },
    in_bed: { label: 'In bed', unit: 'min', day: 'last' },
    weight: { label: 'Weight', unit: 'kg', day: 'last' },
};
const ORDER = Object.keys(MEASURES);
const known = (measure) => (Object.hasOwn(MEASURES, measure) ? MEASURES[measure] : null);
// What a source may send instead of our unit
const CONVERT = { m: { km: 1000, mi: 1609.344, ft: 0.3048, yd: 0.9144 }, min: { h: 60, s: 1 / 60 }, kcal: { kJ: 1 / 4.184 }, kg: { g: 0.001, lb: 0.45359237 } };

/* ---------- storing ---------- */

const slug = (v) => typeof v === 'string' && SLUG_RE.test(v);
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const amount = (v, min) => typeof v === 'number' && v >= min && v <= MAX_VALUE;
const round = (v) => Number(v.toFixed(3));

function realDate(v) {
    const at = typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN;
    return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === v ? at : null;
}

// { factor, unit }: how to turn the unit sent into ours. Null when it does not fit the measure.
function unitOf(measure, sent) {
    if (sent != null && !(typeof sent === 'string' && UNIT_RE.test(sent))) return null;
    const own = known(measure)?.unit;
    if (!own) return { factor: 1, unit: sent ?? null };
    const factor = sent == null || sent === own ? 1 : CONVERT[own]?.[sent];
    return factor ? { factor, unit: own } : null;
}

// The row to store, or null when it is refused. `at` is the start of an hour, as a time with its zone.
function cleanHour(h, now) {
    if (!isObject(h) || !slug(h.measure) || !amount(h.value, 0)) return null;
    const at = typeof h.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(h.at) ? Date.parse(h.at) : NaN;
    const unit = unitOf(h.measure, h.unit);
    if (!unit || !(at >= OLDEST && at <= now + HOUR) || at % HOUR) return null;
    return { at, measure: h.measure, value: round(h.value * unit.factor) };
}

function cleanDay(d, now) {
    if (!isObject(d) || !slug(d.measure) || !amount(d.value, -MAX_VALUE)) return null;
    const at = realDate(d.date);
    const unit = unitOf(d.measure, d.unit);
    if (!unit || at === null || at < OLDEST || at > now + DAY) return null;
    const row = { date: d.date, measure: d.measure, value: round(d.value * unit.factor), low: null, high: null, unit: unit.unit };
    for (const k of ['low', 'high']) {
        if (d[k] == null) continue;
        if (!amount(d[k], -MAX_VALUE)) return null;
        row[k] = round(d[k] * unit.factor);
    }
    return row.low !== null && row.high !== null && row.low > row.high ? null : row;
}

// All of a batch or, when the database fails, none of it (it throws). A bad row is counted and the others are stored; `unchanged` ones were there
// already with the same value. A paused source gets its counts too, so that it does not keep what it has to send it again.
function store(db, key, { hours = [], days = [] }, now = Date.now()) {
    const out = { received: hours.length + days.length, stored: 0, unchanged: 0, rejected: 0 };
    if (key.paused) return { ...out, paused: true };
    // An hour that a forgotten range only touches is refused too: its amount would say something about the forgotten part
    const hourForgotten = db.prepare('SELECT 1 FROM location_forgotten WHERE to_at > @at AND from_at < @at + 3600000 LIMIT 1');
    const rangeForgotten = db.prepare('SELECT 1 FROM location_forgotten WHERE from_at <= @lo AND to_at >= @hi - 1 LIMIT 1');
    const dateForgotten = db.prepare('SELECT 1 FROM health_forgotten_days WHERE date = ?');
    const putHour = db.prepare(`INSERT INTO health_hours (at, measure, value, source) VALUES (@at, @measure, @value, @source)
        ON CONFLICT (at, measure, source) DO UPDATE SET value = excluded.value WHERE value != excluded.value`);
    const putDay = db.prepare(`INSERT INTO health_days (date, measure, value, low, high, unit, source, updated_at) VALUES (@date, @measure, @value, @low, @high, @unit, @source, @updated_at)
        ON CONFLICT (date, measure, source) DO UPDATE SET value = excluded.value, low = excluded.low, high = excluded.high, unit = excluded.unit, updated_at = excluded.updated_at
        WHERE value != excluded.value OR low IS NOT excluded.low OR high IS NOT excluded.high OR unit IS NOT excluded.unit`);
    const updated_at = new Date(now).toISOString();
    const forgottenDates = new Map();
    const dayForgotten = (date) => {
        if (!forgottenDates.has(date)) {
            const { lo, hi } = locationDays.dayBounds(db, date, now);
            forgottenDates.set(date, Boolean(dateForgotten.get(date) || rangeForgotten.get({ lo, hi })));
        }
        return forgottenDates.get(date);
    };
    db.transaction(() => {
        for (const h of hours) {
            const row = cleanHour(h, now);
            if (!row || hourForgotten.get({ at: row.at })) out.rejected += 1;
            else out[putHour.run({ ...row, source: key.source }).changes ? 'stored' : 'unchanged'] += 1;
        }
        for (const d of days) {
            const row = cleanDay(d, now);
            if (!row || dayForgotten(row.date)) out.rejected += 1;
            else out[putDay.run({ ...row, source: key.source, updated_at }).changes ? 'stored' : 'unchanged'] += 1;
        }
    })();
    return out;
}

/* ---------- reading ---------- */

const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const place = (measure) => (known(measure) ? ORDER.indexOf(measure) : ORDER.length);
const byMeasure = (a, b) => place(a.measure) - place(b.measure) || (a.measure < b.measure ? -1 : 1);

function needDate(v, field) {
    if (realDate(v) === null) throw Object.assign(new HubError(400, 'bad_date', `${field} must be a date like 2027-03-01.`), { field });
    return v;
}

const make = {
    sum: (rows) => ({ value: round(rows.reduce((n, r) => n + r.value, 0)), low: null, high: null }),
    last: (rows) => ({ value: rows[rows.length - 1].value, low: null, high: null }),
    range: (rows) => ({ ...make.last(rows), low: Math.min(...rows.map((r) => r.value)), high: Math.max(...rows.map((r) => r.value)) }),
};

// One local date, in the zone he was in: its hours of one source for each measure, and a value for each measure. An hour belongs to the date its
// middle lies in, for the zones that are not whole hours away from UTC.
function read(db, date, now) {
    const { zone, lo, hi } = locationDays.dayBounds(db, date, now);
    const sources = new Map(); // measure -> source -> hours
    for (const r of db.prepare('SELECT at, measure, value, source FROM health_hours WHERE at >= ? AND at < ? ORDER BY at').all(lo - HOUR / 2, hi - HOUR / 2)) {
        if (!sources.has(r.measure)) sources.set(r.measure, new Map());
        const of = sources.get(r.measure);
        of.set(r.source, [...(of.get(r.source) || []), r]);
    }
    const values = new Map();
    const hours = [];
    for (const [measure, of] of sources) {
        const how = known(measure)?.day || 'sum';
        // The source that saw the most: a phone left on the table counts less than the watch
        const [source, rows] = [...of].sort((a, b) => (how === 'sum' ? make.sum(b[1]).value - make.sum(a[1]).value : b[1].length - a[1].length) || (a[0] < b[0] ? -1 : 1))[0];
        hours.push(...rows);
        values.set(measure, { measure, ...make[how](rows), unit: known(measure)?.unit ?? null, source, updated_at: null });
    }
    for (const r of db.prepare('SELECT measure, value, low, high, unit, source, updated_at FROM health_days WHERE date = ? ORDER BY updated_at DESC, source').all(date)) {
        if (!values.has(r.measure)) values.set(r.measure, r);
    }
    return { zone, lo, hi, hours, values: [...values.values()].sort(byMeasure) };
}

const shown = (v) => ({ ...v, label: known(v.measure)?.label ?? v.measure, known: Boolean(known(v.measure)), day: known(v.measure)?.day ?? null });

function median(list) {
    if (list.length < USUAL_MIN) return null;
    const s = [...list].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
}

// { date, tz, start_at, end_at, hours: [{ at, hour, values: { steps, ... } }], values: [{ measure, label, unit, value, low, high, usual, ... }] }.
// Every hour of the day is there, 23 or 25 on the days the clock changes; a measure is missing in an hour it has nothing for. usual, usual_low
// and usual_high are the medians of the 28 days before, of the days that have the measure, or null when fewer than 7 do.
function dayOf(db, date, now = Date.now()) {
    const d = read(db, needDate(date, 'date'), now);
    const hours = Array.from({ length: Math.round((d.hi - d.lo) / HOUR) }, (_, i) => ({ at: d.lo + i * HOUR, hour: hourIn(d.zone, new Date(d.lo + i * HOUR)), values: {} }));
    for (const r of d.hours) hours[Math.min(hours.length - 1, Math.max(0, Math.round((r.at - d.lo) / HOUR)))].values[r.measure] = r.value;
    const before = new Map();
    if (d.values.length) {
        for (let i = 1; i <= USUAL_DAYS; i += 1) {
            for (const v of read(db, addDays(date, -i), now).values) before.set(v.measure, [...(before.get(v.measure) || []), v]);
        }
    }
    const usual = (measure, field) => median((before.get(measure) || []).map((v) => v[field]).filter((n) => n !== null));
    return {
        date, tz: d.zone, start_at: d.lo, end_at: d.hi, hours,
        values: d.values.map((v) => ({ ...shown(v), usual: usual(v.measure, 'value'), usual_low: usual(v.measure, 'low'), usual_high: usual(v.measure, 'high') })),
    };
}

// The values of each date, without the hours: { from, to, days: [{ date, values }] }. A day without values has an empty list.
function range(db, from, to, now = Date.now()) {
    const a = needDate(from, 'from'), b = needDate(to, 'to');
    if (a > b) throw new HubError(400, 'bad_range', 'from must not be after to.');
    if (addDays(a, RANGE_DAYS - 1) < b) throw new HubError(400, 'bad_range', `Ask for at most ${RANGE_DAYS} days.`);
    const days = [];
    for (let date = a; date <= b; date = addDays(date, 1)) days.push({ date, values: read(db, date, now).values.map(shown) });
    return { from: a, to: b, days };
}

// Counts only.
function stats(db) {
    const h = db.prepare('SELECT COUNT(*) AS n, MAX(at) AS last FROM health_hours').get();
    const d = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM health_days').get();
    const last = [h.last === null ? null : new Date(h.last).toISOString(), d.last].filter(Boolean).sort().pop() || null;
    return { records: h.n + d.n, label: h.n + d.n === 1 ? 'value' : 'values', lastChange: last };
}

/* ---------- forget a time range (services/lifelog.js) ---------- */

// The hours inside the range, and the dates that lie fully inside it, each in the zone he was in.
function inside(db, from, to, now) {
    const lo = Date.parse(from), hi = Date.parse(to);
    const whole = (date) => { const d = locationDays.dayBounds(db, date, now); return d.lo >= lo && d.hi - 1 <= hi; };
    const dates = db.prepare('SELECT DISTINCT date FROM health_days WHERE date BETWEEN ? AND ?')
        .all(...[lo - DAY, hi + DAY].map((t) => new Date(t).toISOString().slice(0, 10))).map((r) => r.date).filter(whole);
    return { lo, hi, dates, whole };
}

const HOURS_INSIDE = 'at >= @lo AND at + 3600000 - 1 <= @hi';

function countRange(db, from, to, now = Date.now()) {
    const { lo, hi, dates } = inside(db, from, to, now);
    const ofDate = db.prepare('SELECT COUNT(*) AS n FROM health_days WHERE date = ?');
    return {
        health_hours: db.prepare(`SELECT COUNT(*) AS n FROM health_hours WHERE ${HOURS_INSIDE}`).get({ lo, hi }).n,
        health_days: dates.reduce((n, date) => n + ofDate.get(date).n, 0),
    };
}

// The range itself is remembered by services/locations.js forgetRange, up to now; here only the dates that are not over yet.
function forgetRange(db, from, to, now = Date.now()) {
    const { lo, hi, dates, whole } = inside(db, from, to, now);
    db.prepare(`DELETE FROM health_hours WHERE ${HOURS_INSIDE}`).run({ lo, hi });
    for (const date of dates) db.prepare('DELETE FROM health_days WHERE date = ?').run(date);
    for (const t of [now - DAY, now, now + DAY]) {
        const date = new Date(t).toISOString().slice(0, 10);
        const d = locationDays.dayBounds(db, date, now);
        if (d.lo <= now && d.hi > now && whole(date)) db.prepare('INSERT OR IGNORE INTO health_forgotten_days (date) VALUES (?)').run(date);
    }
}

module.exports = { MEASURES, store, dayOf, range, stats, countRange, forgetRange };
