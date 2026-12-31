// Which zone he is in: where the phone says he stays, else the running trip, else home. decide() works it out, check() stores a change in time_zones
// (migration 084), and hubTz (services/lib/tz.js) only reads those rows.
//
// FROM THE LOCATION: the visits of services/locationDays.js, never single points. Another zone counts after STAY_MS in it (stays there and the way
//   between them), or TRIP_STAY_MS when it is where the trip says he is, and it began with the first of those stays. Time before a flight of a trip
//   that leaves within a day does not count: he is passing through. A stay on the old clock begins the count again.
// It says nothing any more SILENT_MS after the last stay it knows (an open stay lasts until the last point), and once a trip landed somewhere else since.
// Zones with the same clock at that time are one zone, under the name of home when home is one of them.
//
// Visits must not depend on the zone: they are read from the table here, and locationDays works them out without asking for it.
// PRIVACY: nothing here logs or returns a position.
const tzlookup = require('@photostructure/tz-lookup');
const settings = require('./settings');
const { homeTz, planned, LAYOVER_MS } = require('./lib/tz');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const STAY_MS = 6 * HOUR;
const TRIP_STAY_MS = HOUR;
const SILENT_MS = 48 * HOUR;
const LOOK_BACK_MS = 14 * DAY;
const LATE_MS = DAY;          // a trip changed days later does not change the zone of the days since
const CHECK_MS = 5 * 60000;

const clocks = new Map();
function clockAt(tz, at) {
    if (!clocks.has(tz)) clocks.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }));
    return clocks.get(tz).format(at);
}
const sameClock = (a, b, ...times) => a === b || times.every((t) => clockAt(a, t) === clockAt(b, t));

// The stays of the last days with their zone, in time order: { tz, start, until }.
function staysOf(conn, now) {
    const last = conn.prepare('SELECT MAX(at) AS at FROM location_points WHERE at <= ?').get(now).at ?? 0;
    return conn.prepare(`SELECT lat, lon, start_at AS start, end_at FROM location_visits
        WHERE start_at <= @now AND COALESCE(end_at, @now) >= @from AND lat IS NOT NULL AND lon IS NOT NULL ORDER BY start_at, id`).all({ now, from: now - LOOK_BACK_MS })
        .map((v) => ({ tz: tzlookup(v.lat, v.lon), start: v.start, until: Math.max(v.start, Math.min(now, v.end_at ?? last)) }))
        .filter((s) => settings.validTz(s.tz));
}

// { tz, since, until } as the stays have it, or null.
function fromLocation(conn, now) {
    const forgotten = conn.prepare('SELECT from_at AS lo, to_at AS hi FROM location_forgotten WHERE to_at >= ?').all(now - LOOK_BACK_MS);
    const leaves = conn.prepare(`SELECT COALESCE(f.actual_dep, f.est_dep, f.sched_dep) AS dep FROM flights f JOIN trips t ON t.id = f.trip_id
        WHERE f.status != 'cancelled' AND COALESCE(t.status_override, '') != 'cancelled' AND f.sched_dep >= ? AND f.sched_dep <= ?`)
        .all(new Date(now - LOOK_BACK_MS - DAY).toISOString(), new Date(now + 2 * DAY).toISOString()).map((f) => Date.parse(f.dep)).filter(Number.isFinite).sort((a, b) => a - b);
    // From when on a stay that began at `start` counts
    const counts = (start) => leaves.reduce((t, dep) => (dep > t && dep - t < LAYOVER_MS ? dep : t), start);
    let here = null;
    let maybe = null; // another zone, not long enough yet
    let before = null;
    for (const s of staysOf(conn, now)) {
        if (before !== null && s.start - before >= SILENT_MS) here = maybe = null;
        if (before !== null && forgotten.some((f) => f.lo < s.start && f.hi >= before)) maybe = null;
        before = Math.max(before ?? 0, s.until);
        if (here && sameClock(s.tz, here.tz, s.start, s.until)) {
            here.until = Math.max(here.until, s.until);
            maybe = null;
            continue;
        }
        if (!maybe || !sameClock(s.tz, maybe.tz, s.start, s.until)) maybe = { tz: s.tz, since: s.start };
        maybe.until = Math.max(maybe.until ?? 0, s.until);
        const from = counts(maybe.since);
        const stayed = maybe.until - from;
        if (stayed < TRIP_STAY_MS) continue;
        const plan = planned(conn, maybe.until);
        if (stayed < STAY_MS && !(plan.why === 'trip' && sameClock(plan.tz, maybe.tz, maybe.until))) continue;
        here = { ...maybe, since: from };
        maybe = null;
    }
    return here && now - here.until < SILENT_MS ? here : (here && { ...here, over: true });
}

// { tz, why, trip_id, since }: since is null when nothing says when it began.
function decide(conn, now = Date.now()) {
    const home = homeTz(conn);
    const plan = planned(conn, now);
    const seen = settings.get(conn, 'timezone.follow_location') ? fromLocation(conn, now) : null;
    const named = (tz) => (sameClock(tz, home, now) ? home : tz);
    const landed = seen && plan.since !== null && plan.since > seen.until && !sameClock(plan.tz, seen.tz, now);
    if (seen && !seen.over && !landed) return { tz: named(seen.tz), why: 'location', trip_id: null, since: seen.since };
    const silent = seen && seen.over && !landed ? seen.until + SILENT_MS : null;
    return { tz: named(plan.tz), why: plan.why, trip_id: plan.trip ? plan.trip.id : null, since: silent === null ? plan.since : Math.max(silent, plan.since ?? 0) };
}

// Stores the zone when it is another one than the last row has, or for another reason. notBefore: a changed setting counts from then on.
// Answers with the new row, or null.
function check(conn, now = Date.now(), { notBefore = 0 } = {}) {
    return conn.transaction(() => {
        const last = conn.prepare('SELECT * FROM time_zones ORDER BY from_at DESC LIMIT 1').get();
        const d = decide(conn, now);
        if (last && d.tz !== homeTz(conn) && sameClock(d.tz, last.tz, now)) d.tz = last.tz;
        if (last && last.tz === d.tz && last.why === d.why && last.trip_id === d.trip_id) return null;
        let from = d.since ?? now;
        if (d.why !== 'location' && now - from > LATE_MS) from = now;
        if (!last) {
            // The days before the first row stay as the trips have them
            const plan = planned(conn, now);
            from = plan.tz === d.tz && plan.since !== null ? Math.max(plan.since, d.since ?? 0) : now;
        }
        const row = { from_at: Math.min(now, Math.max(from, notBefore)), tz: d.tz, why: d.why, trip_id: d.trip_id };
        if (last) row.from_at = Math.max(row.from_at, last.from_at + 1);
        conn.prepare('INSERT INTO time_zones (from_at, tz, why, trip_id) VALUES (@from_at, @tz, @why, @trip_id)').run(row);
        return row;
    })();
}

// Forgets the changes that were seen in a time range: a change was seen in the first hours after it.
function forgetRange(conn, lo, hi) {
    return conn.prepare("DELETE FROM time_zones WHERE why = 'location' AND from_at <= ? AND from_at >= ?").run(hi, lo - STAY_MS).changes;
}

function start(getDb) {
    const run = () => { try { check(getDb()); } catch (err) { console.error('time zone check failed:', err.code || err.name); } };
    run();
    setInterval(run, CHECK_MS).unref();
}

module.exports = { decide, check, forgetRange, start, STAY_MS, TRIP_STAY_MS, SILENT_MS };
