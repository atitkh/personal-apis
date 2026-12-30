// What Home Assistant's rows mean: points and health values out of state changes. Pure, the rules of scripts/home-assistant-source.py and
// scripts/home-assistant-health.py, which run beside this for a while under the same source name: both must give the same point the same time.
//
// A ROW is { t, s, a }: when the state was written (microseconds since 1970, as exact as Home Assistant has it), the state, its attributes.
// The first row of an item may be the state it had at the start of the window, under the time of the start: known, but not a change.
const tz = require('../lib/tz');
const { MEASURES } = require('../health');

const S = 1e6;
const HOUR = 3600 * S;
const GAP = 5 * S; // the phone sends everything at once, but Home Assistant writes the values a moment apart: one check-in
const EDGE = 1 * S;
const STILL_ACCURACY = 1000; // "still on this Wi-Fi": locationDays.usable() reads it as no more than that
const ADDRESS_ACCURACY = 100;
const MOTION = { Automotive: 'driving', Walking: 'walking', Running: 'running', Cycling: 'cycling', Stationary: 'stationary' };
const NOTHING = new Set(['unknown', 'unavailable', 'Not Connected', '']);
const HOURS = new Set(['steps', 'distance', 'floors']);
const COUNTERS = new Set(['active_energy', 'resting_energy', 'exercise_time']); // the highest of the day is the day
const RANGES = new Set(['heart_rate']); // lowest and highest

const ms = (t) => Math.floor(t / 1000); // cut, not rounded, as Python's isoformat(timespec="milliseconds") does
const iso = (t) => new Date(ms(t)).toISOString();
// Home Assistant writes seconds with a fraction, which a float holds to less than a microsecond
const micros = (seconds) => Math.round(seconds * S);

/* ---------- roles ---------- */

const ROLES = {
    'phone.position': { label: 'Phone location', domain: 'locations' },
    'phone.activity': { label: 'Activity', domain: 'locations' },
    'phone.wifi': { label: 'Wi-Fi name', domain: 'locations' },
    'phone.access_point': { label: 'Wi-Fi access point', domain: 'locations' },
    'phone.address': { label: 'Address, matched with your places and dropped', domain: 'locations' },
    // Its value is never looked at, only when it was sent. The first value of a check-in gives a "still here" point its time.
    'phone.check_in': { label: 'Sign of life from the phone', domain: 'locations', many: true },
    ...Object.fromEntries(Object.entries(MEASURES).map(([k, m]) => [k, { label: m.label, domain: 'health' }])),
};
// Steps are one of the values a check-in is seen by; distance and floors are not, as in the script
const CHECK_IN = new Set(['phone.position', 'phone.activity', 'phone.wifi', 'phone.access_point', 'phone.check_in', 'steps']);

/* ---------- positions ---------- */

// rows: Map item -> rows, sorted. roles: Map item -> Set of roles. Times in microseconds. A check-in later than `until` may not be over yet and is
// left out. A `still` point says only that the phone checked in on the same Wi-Fi.
function points(rows, roles, since, until) {
    const known = { wifi: null, access_point: null, activity: null };
    let position = null;
    const learn = (role, r) => {
        if (role === 'phone.position') { if (r.a?.latitude != null && r.a?.longitude != null) position = r.a; return; }
        const k = role.startsWith('phone.') ? role.slice(6) : '';
        if (k in known) known[k] = NOTHING.has(r.s) ? null : r.s;
    };
    const events = [];
    const addresses = [];
    for (const [item, list] of rows) {
        for (const role of roles.get(item) || []) {
            if (role === 'phone.address') addresses.push(...list);
            if (!CHECK_IN.has(role)) continue;
            for (const r of list) {
                if (r.t <= since + EDGE) learn(role, r);
                else events.push({ t: r.t, role, r });
            }
        }
    }
    events.sort((a, b) => a.t - b.t);
    const checkIns = [];
    for (const e of events) {
        if (!checkIns.length || e.t - checkIns[checkIns.length - 1].t > GAP) checkIns.push({ t: e.t, events: [] });
        checkIns[checkIns.length - 1].events.push(e);
    }
    const out = [];
    for (const { t, events: group } of checkIns) {
        if (t > until) break;
        let moved = null;
        for (const { role, r } of group) {
            learn(role, r);
            if (role === 'phone.position' && r.a === position) moved = r;
        }
        // The window may have cut a check-in in two: the one before read it whole
        if (!position || t <= since + 2 * GAP) continue;
        const p = { at: iso(moved ? moved.t : t), lat: position.latitude, lon: position.longitude, wifi: known.wifi, bssid: known.access_point };
        if (moved) out.push({ ...p, accuracy: position.gps_accuracy, altitude: position.altitude, motion: MOTION[known.activity] });
        else if (p.bssid) out.push({ ...p, accuracy: STILL_ACCURACY, still: true });
    }
    // After the positions: one of the same moment then only learns the address
    for (const r of addresses) {
        const at = r.a?.Location;
        if (r.t <= since + EDGE || r.t > until || NOTHING.has(r.s) || !Array.isArray(at) || at.length !== 2) continue;
        out.push({ at: iso(r.t), lat: at[0], lon: at[1], accuracy: ADDRESS_ACCURACY, address: r.s.slice(0, 300) });
    }
    return out;
}

/* ---------- health ---------- */

const dates = new Map(); // zone -> formatter: making one is slow
function dateIn(zone, t) {
    if (!dates.has(zone)) dates.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone }));
    return dates.get(zone).format(ms(t));
}

const numeric = (rows) => rows.filter((r) => typeof r.s === 'string' && r.s.trim() !== '' && Number.isFinite(Number(r.s))).map((r) => ({ t: r.t, v: Number(r.s) }));

// The rows whose value is not the one before. The first is what was there already: a sensor keeps its last value for weeks.
const changes = (rows) => rows.filter((r, i) => i > 0 && r.v !== rows[i - 1].v);

// What a counter grew by at each change. It starts again at midnight; a little less on the same day is a correction, not a new start.
function growth(rows, zone) {
    if (!rows.length) return [];
    const out = [];
    let top = rows[0].v;
    let day = dateIn(zone, rows[0].t);
    for (const { t, v } of changes(rows)) {
        const today = dateIn(zone, t);
        if (v < top && (today !== day || v < top / 2)) {
            out.push({ t, v });
            top = v;
        } else if (v > top) {
            out.push({ t, v: v - top });
            top = v;
        }
        day = today;
    }
    return out;
}

// Hours and days of one item. `notBefore`: the end of a pause. The hour and the day it lies in would hold a part of the pause, or replace a whole
// value by a part, so they are left out. The same goes for the first day of an item whose state at the start of the window is not known.
function health(measure, unit, list, zone, since, notBefore = 0) {
    const rows = numeric(list);
    const out = { hours: [], days: [] };
    if (!rows.length) return out;
    const partial = rows[0].t > since + EDGE ? dateIn(zone, rows[0].t) : null;
    if (HOURS.has(measure)) {
        const hours = new Map();
        for (const { t, v } of growth(rows, zone)) {
            const at = t - (t % HOUR);
            if (at >= notBefore && dateIn(zone, t) !== partial) hours.set(at, (hours.get(at) || 0) + v);
        }
        for (const [at, v] of hours) out.hours.push({ at: iso(at), measure, value: Number(v.toFixed(5)), unit });
        return out;
    }
    const byDate = new Map();
    for (const { t, v } of changes(rows)) byDate.set(dateIn(zone, t), [...(byDate.get(dateIn(zone, t)) || []), v]);
    const resumed = notBefore ? dateIn(zone, notBefore) : '';
    for (const [date, values] of byDate) {
        if (date <= resumed || date === partial) continue;
        const [low, high] = [Math.min(...values), Math.max(...values)];
        out.days.push({ date, measure, value: COUNTERS.has(measure) ? high : values[values.length - 1], unit, ...(RANGES.has(measure) ? { low, high } : {}) });
    }
    return out;
}

// Midnight in the zone, `days` days before t.
function midnight(zone, t, days = 0) {
    const date = new Date(Date.parse(`${dateIn(zone, t)}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
    return tz.startOfDay(date, zone) * 1000;
}

/* ---------- suggesting a role ---------- */

const MEASURE_WORDS = Object.keys(MEASURES).filter((m) => !HOURS.has(m)).map((m) => [m, new RegExp(`\\b${m.replace(/_/g, ' ')}\\b`)]);
const TABLET = /\b(ipad|tablet)/i;

// What one item of a phone looks like, by kind, unit and name only: { role, rank }, the lowest rank is the best source. Null: no idea.
function guess({ item, kind, name, unit }) {
    const as = (role, rank = 0) => ({ role, rank });
    if (item.startsWith('device_tracker.')) return as('phone.position');
    if (!item.startsWith('sensor.')) return null;
    const words = `${name || ''} ${item.slice(7)}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    const is = (re) => re.test(words);
    // Apple Health counts the watch too, the pedometer only the phone
    if (unit === 'steps' || (!unit && is(/\bsteps\b/))) return as('steps', is(/\bhealth\b/) ? 0 : 1);
    if (['m', 'km', 'mi', 'ft', 'yd'].includes(unit) && is(/\bwalk/)) return as('distance');
    if (is(/\bflights climbed\b/)) return as('floors');
    if (is(/\bfloors (climbed|ascended)\b/)) return as('floors', 1);
    // The longest name wins: "resting heart rate" is not "heart rate"
    const measure = MEASURE_WORDS.filter(([, re]) => is(re)).sort((a, b) => b[0].length - a[0].length)[0]?.[0];
    if (measure === 'heart_rate' && is(/\b(walking|average|recovery)\b/)) return null; // a value of its own, not the heart rate
    if (measure) return as(measure);
    if (is(/\bbssid\b/)) return as('phone.access_point');
    if (is(/\bssid\b/)) return as('phone.wifi');
    if (is(/\bgeocoded\b/)) return as('phone.address');
    if (is(/\bactivity\b/) && !unit) return as('phone.activity');
    if (is(/\b(battery level|storage|last update trigger)\b/)) return as('phone.check_in');
    if (is(/\bpressure\b/) && !is(/\b(blood|systolic|diastolic)\b/)) return as('phone.check_in');
    return null;
}

// items: [{ item, kind, name, unit, owner, ownerName }], owner: the device, or the item itself without one. phones: Set of owners with a position
// of their own. Gives Map item -> role, for one phone only, the one that offers most, and one item per role unless the role takes many.
function suggest(items, phones) {
    const byPhone = new Map();
    for (const one of items) {
        if (!phones.has(one.owner) || TABLET.test(one.ownerName || one.name || '')) continue;
        const g = guess(one);
        if (!g) continue;
        if (!byPhone.has(one.owner)) byPhone.set(one.owner, { best: new Map(), many: [] });
        const { best, many } = byPhone.get(one.owner);
        if (ROLES[g.role].many) many.push([one.item, g.role]);
        else if (!best.has(g.role) || g.rank < best.get(g.role).rank) best.set(g.role, { item: one.item, rank: g.rank });
    }
    const [phone] = [...byPhone.values()].sort((a, b) => b.best.size - a.best.size);
    return new Map(phone ? [...[...phone.best].map(([role, { item }]) => [item, role]), ...phone.many] : []);
}

module.exports = { ROLES, CHECK_IN, GAP, points, health, midnight, suggest, micros, ms };
