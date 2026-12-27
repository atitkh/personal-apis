// The hub's time zone, in one place. todayIn(tz, now) is a zone's calendar date as YYYY-MM-DD.
//   homeTz(conn)      the zone picked in Settings (else DIGEST_TZ, else America/Chicago). For what is FILED by day: digests, lifelog, stats,
//                     backups. Their days are written by the nightly job in the home zone and must not move with a trip.
//   hubTz(conn, now)  where he is: the zone of the running trip (Settings, on by default), else home. For "today", days left and clocks.
const settings = require('../settings');

const homeTz = (conn) => (conn ? settings.get(conn, 'timezone') : (process.env.DIGEST_TZ || settings.FALLBACK_TZ));

const LAYOVER_MS = 24 * 3600000;
const DAY_MS = 86400000;

// { tz, trip } while a trip is running: the zone he last landed in, not counting a stop of less than a day. Null before the first landing,
// after the trip's last day, and for a trip without flights (its zone is not known).
function tripZone(conn, now) {
    const at = now == null ? Date.now() : new Date(now).getTime();
    const near = (days) => new Date(at + days * DAY_MS).toISOString().slice(0, 10);
    const rows = conn.prepare(`SELECT t.id, t.title, COALESCE(t.end_date, t.start_date) AS last_day, f.arr_tz,
            COALESCE(f.actual_dep, f.est_dep, f.sched_dep) AS dep, COALESCE(f.actual_arr, f.est_arr, f.sched_arr) AS arr
        FROM trips t JOIN flights f ON f.trip_id = t.id
        WHERE COALESCE(t.status_override, '') != 'cancelled' AND f.status != 'cancelled'
            AND COALESCE(t.start_date, t.end_date) <= ? AND COALESCE(t.end_date, t.start_date) >= ?`).all(near(1), near(-1))
        .map((r) => ({ ...r, dep: Date.parse(r.dep), arr: Date.parse(r.arr) }));
    const landed = rows.filter((r) => r.arr <= at).sort((a, b) => b.arr - a.arr);
    const stop = landed.find((r) => !rows.some((n) => n.id === r.id && n.dep >= r.arr && n.dep - r.arr < LAYOVER_MS));
    if (!stop || !settings.validTz(stop.arr_tz) || todayIn(stop.arr_tz, new Date(at)) > stop.last_day) return null;
    return { tz: stop.arr_tz, trip: { id: stop.id, title: stop.title } };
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

module.exports = { hubTz, homeTz, tripZone, todayIn, hourIn, stampIn };
