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

// The UTC instant at which `date` (YYYY-MM-DD) starts in time zone tz.
function startOfDay(date, tz) {
    const [y, m, d] = date.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, d);
    const offsetAt = (ms) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
            timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
        return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - ms;
    };
    let t = guess - offsetAt(guess);
    t = guess - offsetAt(t);
    return t;
}

const NEAR_KM = 150; // two airports of one city
function sameCity(a, b) {
    if (a.origin_iata === b.dest_iata) return true;
    if ([a.from_lat, a.from_lon, b.to_lat, b.to_lon].some((v) => v == null)) return false;
    const rad = Math.PI / 180;
    const x = (b.to_lon - a.from_lon) * rad * Math.cos(((a.from_lat + b.to_lat) / 2) * rad);
    return Math.hypot(x, (b.to_lat - a.from_lat) * rad) * 6371 < NEAR_KM;
}

// The landings of a trip that are somewhere he stays, from its flights in planned order. Flights less than a day apart are one journey, and
// its last landing is where it was going. A journey that ends where it began was a short visit: he was at its longest stop.
function stays(legs) {
    const journeys = [];
    for (const leg of legs) {
        const open = journeys[journeys.length - 1];
        if (open && leg.dep - open[open.length - 1].arr < LAYOVER_MS) open.push(leg);
        else journeys.push([leg]);
    }
    return journeys.flatMap((j) => {
        const end = j[j.length - 1];
        if (j.length < 2 || !sameCity(j[0], end)) return [end];
        const wait = (i) => j[i + 1].dep - j[i].arr;
        const longest = j.slice(0, -1).reduce((top, leg, i) => (wait(i) > wait(top) ? i : top), 0);
        return [j[longest], end];
    });
}

// { tz, trip } while he is away on a trip: the zone he last landed in, not counting a stop of less than a day on the way to somewhere else.
// Null before the first landing, once he is back in the home zone, and after the trip's last day (or its last landing, when a flight is late).
// A trip without flights uses its own time zone field from its first day to its last; without one it is not followed.
function tripZone(conn, now) {
    const at = now == null ? Date.now() : new Date(now).getTime();
    const near = (days) => new Date(at + days * DAY_MS).toISOString().slice(0, 10);
    const rows = conn.prepare(`SELECT t.id, t.title, COALESCE(t.end_date, t.start_date) AS last_day, f.arr_tz, f.origin_iata, f.dest_iata,
            a.lat AS from_lat, a.lon AS from_lon, b.lat AS to_lat, b.lon AS to_lon,
            COALESCE(f.actual_dep, f.est_dep, f.sched_dep) AS dep, COALESCE(f.actual_arr, f.est_arr, f.sched_arr) AS arr
        FROM trips t JOIN flights f ON f.trip_id = t.id LEFT JOIN airports a ON a.iata = f.origin_iata LEFT JOIN airports b ON b.iata = f.dest_iata
        WHERE COALESCE(t.status_override, '') != 'cancelled' AND f.status != 'cancelled'
            AND COALESCE(t.start_date, t.end_date) <= ? AND COALESCE(t.end_date, t.start_date) >= ?
        ORDER BY t.id, f.sched_dep`).all(near(1), near(-LATE_DAYS))
        .map((r) => ({ ...r, dep: Date.parse(r.dep), arr: Date.parse(r.arr) }));
    const trips = new Map();
    for (const r of rows) if (Number.isFinite(r.arr) && settings.validTz(r.arr_tz)) trips.set(r.id, [...(trips.get(r.id) || []), r]);
    let best = null;
    for (const legs of trips.values()) {
        const stop = stays(legs).filter((r) => r.arr <= at).pop();
        if (!stop) continue;
        const last = legs[legs.length - 1];
        const landing = todayIn(last.arr_tz, new Date(last.arr));
        // Not before the last landing: that date is read on another clock
        if (at > last.arr && todayIn(stop.arr_tz, new Date(at)) > (landing > stop.last_day ? landing : stop.last_day)) continue;
        if (!best || stop.arr > best.arr) best = stop;
    }
    const driven = conn.prepare(`SELECT id, title, timezone, COALESCE(start_date, end_date) AS first_day, COALESCE(end_date, start_date) AS last_day FROM trips t
        WHERE timezone IS NOT NULL AND COALESCE(status_override, '') != 'cancelled' AND COALESCE(start_date, end_date) <= ? AND COALESCE(end_date, start_date) >= ?
            AND NOT EXISTS (SELECT 1 FROM flights f WHERE f.trip_id = t.id AND f.status != 'cancelled') ORDER BY first_day, id`).all(near(1), near(-1));
    for (const t of driven) {
        if (!settings.validTz(t.timezone)) continue;
        const today = todayIn(t.timezone, new Date(at));
        const arr = startOfDay(t.first_day, t.timezone);
        // The trip that began last wins; of two that began together, the one added last
        if (today >= t.first_day && today <= t.last_day && (!best || arr >= best.arr)) best = { id: t.id, title: t.title, arr_tz: t.timezone, arr };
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

module.exports = { hubTz, homeTz, tripZone, zoneOn, todayIn, startOfDay, hourIn, stampIn };
