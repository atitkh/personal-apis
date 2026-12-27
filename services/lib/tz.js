// The hub's time zone, in one place. todayIn(tz, now) is a zone's calendar date as YYYY-MM-DD.
//   homeTz(conn)      the zone picked in Settings (else DIGEST_TZ, else America/Chicago). For the hub's own upkeep: backups, stats ranges,
//                     the check that yesterday's digest arrived.
//   hubTz(conn, now)  where he is (or was, at that moment): the zone of the running trip (Settings, on by default), else home. For "today",
//                     days left, clocks, and the day a lifelog line belongs to.
const settings = require('../settings');

const homeTz = (conn) => (conn ? settings.get(conn, 'timezone') : (process.env.DIGEST_TZ || settings.FALLBACK_TZ));

const LAYOVER_MS = 24 * 3600000;
const DAY_MS = 86400000;
const LATE_DAYS = 14; // a trip whose flight back is late is still looked at this long after its last day

// { tz, trip } while he is away on a trip: the zone he last landed in, not counting a stop of less than a day. Null before the first landing,
// once he is back in the home zone, after the trip's last day (or its last landing, when a flight is late), and for a trip without flights.
function tripZone(conn, now) {
    const at = now == null ? Date.now() : new Date(now).getTime();
    const near = (days) => new Date(at + days * DAY_MS).toISOString().slice(0, 10);
    const rows = conn.prepare(`SELECT t.id, t.title, COALESCE(t.end_date, t.start_date) AS last_day, f.arr_tz,
            COALESCE(f.actual_dep, f.est_dep, f.sched_dep) AS dep, COALESCE(f.actual_arr, f.est_arr, f.sched_arr) AS arr
        FROM trips t JOIN flights f ON f.trip_id = t.id
        WHERE COALESCE(t.status_override, '') != 'cancelled' AND f.status != 'cancelled'
            AND COALESCE(t.start_date, t.end_date) <= ? AND COALESCE(t.end_date, t.start_date) >= ?
        ORDER BY t.id, f.sched_dep`).all(near(1), near(-LATE_DAYS))
        .map((r) => ({ ...r, dep: Date.parse(r.dep), arr: Date.parse(r.arr) }));
    const trips = new Map();
    for (const r of rows) if (Number.isFinite(r.arr) && settings.validTz(r.arr_tz)) trips.set(r.id, [...(trips.get(r.id) || []), r]);
    let best = null;
    for (const legs of trips.values()) {
        // In planned order, so a late first leg still counts as going on to the next one. A stop on the way is never where he is staying.
        const stop = legs.filter((r, i) => r.arr <= at && !(legs[i + 1] && legs[i + 1].dep - r.arr < LAYOVER_MS)).pop();
        if (!stop) continue;
        const last = legs[legs.length - 1];
        const landing = todayIn(last.arr_tz, new Date(last.arr));
        // Not before the last landing: that date is read on another clock
        if (at > last.arr && todayIn(stop.arr_tz, new Date(at)) > (landing > stop.last_day ? landing : stop.last_day)) continue;
        if (!best || stop.arr > best.arr) best = stop;
    }
    return best && best.arr_tz !== homeTz(conn) ? { tz: best.arr_tz, trip: { id: best.id, title: best.title } } : null;
}

function hubTz(conn, now) {
    const home = homeTz(conn);
    if (!conn || !settings.get(conn, 'timezone.follow_trips')) return home;
    const away = tripZone(conn, now);
    return away ? away.tz : home;
}

const todayIn = (tz, now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);

// Hour of day (0-23) in tz.
const hourIn = (tz, now = new Date()) => Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(now));

// "YYYY-MM-DD HH:mm" as the clock reads in tz (names a backup file by the hub's local time).
function stampIn(tz, now = new Date()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(now).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}${p.minute}` };
}

// The zone of a calendar date: today's is where he is now, another day's is where he was at noon UTC.
const zoneOn = (conn, date, now = new Date()) => {
    const tz = hubTz(conn, now);
    return todayIn(tz, now) === date ? tz : hubTz(conn, new Date(`${date}T12:00:00Z`));
};

module.exports = { hubTz, homeTz, tripZone, zoneOn, todayIn, hourIn, stampIn };
