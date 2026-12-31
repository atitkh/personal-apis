// Location points: checked and stored as the sources send them (routes/hub/locations.js), kept for good. services/locationDays.js works
// visits and trips out of them, a little after new ones came in.
//
// A POINT { at (ISO time with a zone), lat, lon, accuracy (m), altitude (m), speed (m/s), course (degrees), motion (word or list), wifi, bssid,
//   pressure (kPa), battery (percent), trip_mode, visit (true for an arrival or a leaving), arrived_at, left_at, address (up to 300 characters) }.
//   Only at, lat and lon are needed. An address is matched with the saved places at once: only the place id is kept (place_hint), never the text.
//   Without a believable position or time it is refused; any other field that makes no sense is left empty. One point per source and time:
//   sent again it is a duplicate.
//
// PRIVACY: exact points are for the admin pages only, never /hub or MCP. Nothing here puts a coordinate, a Wi-Fi name or a time in an error or a
// log; what goes back to the source is counts.
const locationDays = require('./locationDays');
const timeZone = require('./timeZone');
const locationLikely = require('./locationLikely');
const locationViews = require('./locationViews');
const places = require('./places');

const FUTURE_MS = 60 * 60 * 1000; // a clock may be a little ahead
const OLDEST = Date.UTC(2010, 0, 1); // older than any source: a clock that was never set
const TIME_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})$/i;
const COLUMNS = ['source', 'at', 'lat', 'lon', 'accuracy', 'altitude', 'speed', 'course', 'motion', 'wifi', 'bssid', 'pressure', 'battery', 'trip_mode', 'visit', 'arrived_at', 'left_at', 'place_hint'];
const MAX_ADDRESS = 300;

/* ---------- cleaning ---------- */

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

// Milliseconds, or null. A time without a zone is no time: it could be hours off.
function instant(v) {
    const m = typeof v === 'string' && v.length <= 40 && TIME_RE.exec(v);
    if (!m) return null;
    const ms = Date.parse(m[1] + (m[2].length === 5 ? `${m[2].slice(0, 3)}:${m[2].slice(3)}` : m[2])); // Overland writes -0700
    return Number.isFinite(ms) ? ms : null;
}

function number(v, min, max, digits = 0) {
    if (typeof v !== 'number' || !(v >= min && v <= max)) return null;
    return Number(v.toFixed(digits));
}

function word(v) {
    const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
    return /^[a-z0-9][a-z0-9_ -]{0,39}$/.test(s) ? s : null;
}

const motion = (v) => [...new Set((Array.isArray(v) ? v.slice(0, 5) : [v]).map(word).filter(Boolean))].sort().join(',') || null;

function wifiName(v) {
    // eslint-disable-next-line no-control-regex
    const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
    return s && s.length <= 64 ? s : null;
}

// Access points as iOS writes them may lack leading zeros: 3c:2:fb:1a:0:11
function accessPoint(v) {
    const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
    return /^[0-9a-f]{1,2}(:[0-9a-f]{1,2}){5}$/.test(s) ? s.split(':').map((p) => p.padStart(2, '0')).join(':') : null;
}

// The row to store, or null when the point is refused.
function clean(p, now) {
    if (!isObject(p)) return null;
    const at = instant(p.at);
    if (at === null || at > now + FUTURE_MS || at < OLDEST) return null;
    const [lat, lon] = [number(p.lat, -90, 90, 6), number(p.lon, -180, 180, 6)];
    if (lat === null || lon === null || (lat === 0 && lon === 0)) return null; // 0, 0 is what a source without a position sends
    if (typeof p.accuracy === 'number' && p.accuracy < 0) return null; // iOS: this position is not valid
    const visit = p.visit === true;
    const course = number(p.course, 0, 360);
    return {
        at, lat, lon,
        accuracy: number(p.accuracy, 0, 1e7),
        altitude: number(p.altitude, -1000, 50000, 1),
        speed: number(p.speed, 0, 1000, 1), // below zero: not known
        course: course === 360 ? 0 : course,
        motion: motion(p.motion),
        wifi: wifiName(p.wifi),
        bssid: accessPoint(p.bssid),
        pressure: number(p.pressure, 1, 120, 3),
        battery: number(p.battery, 0, 100),
        trip_mode: word(p.trip_mode),
        visit: visit ? 1 : 0,
        arrived_at: visit ? instant(p.arrived_at) : null,
        left_at: visit ? instant(p.left_at) : null,
    };
}

// The saved place whose rules the address matches, or null. The address goes no further than this.
function placeOf(db, address, seen) {
    if (typeof address !== 'string' || !address.trim() || address.length > MAX_ADDRESS) return null;
    if (!seen.has(address)) seen.set(address, places.resolve(db, { geocode: address }).match?.id ?? null);
    return seen.get(address);
}

/* ---------- storing ---------- */

// All of a batch or, when the database fails, none of it (it throws). A bad point is counted and the others are stored.
// A paused source gets its counts too, so that it does not keep the points to send them again.
function store(db, key, points, now = Date.now()) {
    const out = { received: points.length, stored: 0, duplicates: 0, rejected: 0 };
    if (key.paused) return { ...out, paused: true };
    const insert = db.prepare(`INSERT INTO location_points (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((c) => `@${c}`).join(', ')}) ON CONFLICT (source, at) DO NOTHING`);
    const forgotten = db.prepare('SELECT 1 FROM location_forgotten WHERE to_at >= @at AND from_at <= @at LIMIT 1');
    // A visit report in the same second as a plain point: the point learns of it
    const mark = db.prepare('UPDATE location_points SET visit = 1, arrived_at = @arrived_at, left_at = @left_at WHERE source = @source AND at = @at AND visit = 0');
    const learn = db.prepare('UPDATE location_points SET place_hint = @place_hint WHERE source = @source AND at = @at AND place_hint IS NULL');
    const addresses = new Map();
    let earliest = Infinity;
    db.transaction(() => {
        for (const p of points) {
            const row = clean(p, now);
            if (!row || forgotten.get({ at: row.at })) { out.rejected += 1; continue; }
            for (const k of ['arrived_at', 'left_at']) if (row[k] !== null && forgotten.get({ at: row[k] })) row[k] = null;
            row.source = key.source;
            row.place_hint = placeOf(db, p.address, addresses);
            if (insert.run(row).changes || (row.visit && mark.run({ source: row.source, at: row.at, arrived_at: row.arrived_at, left_at: row.left_at }).changes)) {
                out.stored += 1;
                earliest = Math.min(earliest, row.at, row.arrived_at ?? row.at);
            } else {
                if (row.place_hint !== null) learn.run({ source: row.source, at: row.at, place_hint: row.place_hint });
                out.duplicates += 1;
            }
        }
    })();
    if (out.stored) locationDays.later(Math.max(earliest, OLDEST)); // an arrival may be no date at all
    return out;
}

// The points of an Overland batch (https://overland.p3k.app/api) in our own format. Left out: the record of a finished trip ("type": "trip"), and
// the app's log entries ("action": "will_terminate"), which carry the last known position under the time of the entry. A visit is an action too.
function fromOverland(locations) {
    const points = [];
    for (const f of locations) {
        const props = isObject(f) && isObject(f.properties) ? f.properties : {};
        if (props.type === 'trip' || (props.action != null && props.action !== 'visit')) continue;
        const at = isObject(f) && isObject(f.geometry) && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : [];
        points.push({
            at: props.timestamp, lat: at[1], lon: at[0],
            accuracy: props.horizontal_accuracy,
            altitude: props.vertical_accuracy < 0 ? null : props.altitude,
            speed: props.speed, course: props.course, motion: props.motion, wifi: props.wifi, bssid: props.wifi_bssid, pressure: props.pressure,
            battery: typeof props.battery_level === 'number' ? props.battery_level * 100 : null,
            trip_mode: props.trip_mode,
            visit: props.action === 'visit', arrived_at: props.arrival_date, left_at: props.departure_date,
        });
    }
    return points;
}

/* ---------- forget a time range (services/lifelog.js) ---------- */

// Points inside the range, and every visit and trip that touches it: one that only overlaps would still say where he was.
const INSIDE = {
    location_points: 'at >= @lo AND at <= @hi',
    location_visits: 'start_at <= @hi AND COALESCE(end_at, @hi) >= @lo',
    location_trips: 'start_at <= @hi AND COALESCE(end_at, @hi) >= @lo',
};
const range = (from, to) => ({ lo: Date.parse(from), hi: Date.parse(to) });

function countRange(db, from, to) {
    const n = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${INSIDE[table]}`).get(range(from, to)).n;
    return { location_points: n('location_points'), location_visits: n('location_visits'), location_trips: n('location_trips') };
}

// The range is remembered up to now: a whole day picked at noon must not refuse the afternoon. What the visits and trips say about the time
// around it is worked out again.
function forgetRange(db, from, to, now = Date.now()) {
    for (const table of ['location_trips', 'location_visits', 'location_points']) db.prepare(`DELETE FROM ${table} WHERE ${INSIDE[table]}`).run(range(from, to));
    const { lo, hi } = range(from, to);
    if (lo <= now) db.prepare('INSERT INTO location_forgotten (from_at, to_at) VALUES (?, ?)').run(lo, Math.min(hi, now));
    timeZone.forgetRange(db, lo, hi);
    locationDays.workOut(db, lo - 1, hi + 1, now);
    timeZone.check(db, now);
    locationViews.clear();
    locationLikely.forget(lo, hi);
}

module.exports = { store, fromOverland, countRange, forgetRange };
