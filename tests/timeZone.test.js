process.env.HUB_DB_FILE = ':memory:';

// Invented stays: home in Chicago, a drive to New York, a trip to Kathmandu by way of Hong Kong. The runner asks every ten minutes, as in the hub.
const db = require('../db');
const settings = require('../services/settings');
const timeZone = require('../services/timeZone');
const { hubTz, zoneOn, zoneInUse } = require('../services/lib/tz');

const HOME = 'America/Chicago';
const NY = 'America/New_York';
const KTM = 'Asia/Kathmandu';
const SPOT = { home: [41.88, -87.63], ny: [40.71, -74.0], hk: [22.31, 113.92], ktm: [27.7, 85.32], menominee: [45.11, -87.61] };
const ms = (iso) => Date.parse(`2026-${iso}:00Z`);
const MIN = 60000;
let conn;
let clock;

const insert = (table, row) => {
    const need = conn.prepare(`PRAGMA table_info(${table})`).all().filter((c) => c.notnull && c.dflt_value === null && !c.pk && !(c.name in row));
    const full = { ...row, ...Object.fromEntries(need.map((c) => [c.name, /INT|REAL/.test(c.type) ? 1 : c.name.endsWith('_at') ? '2026-02-01T00:00:00.000Z' : 'x'])) };
    const keys = Object.keys(full);
    return conn.prepare(`INSERT INTO ${table} (${keys.join()}) VALUES (${keys.map((k) => `@${k}`).join()})`).run(full).lastInsertRowid;
};
const stays = [];
const stay = (spot, from, to) => stays.push({ lat: SPOT[spot][0], lon: SPOT[spot][1], start: ms(from), end: ms(to) });
const flight = (trip, n, from, to, dep, arr) => insert('flights', {
    trip_id: trip, airline_iata: 'ZZ', flight_number: String(n), origin_iata: 'ORD', dest_iata: 'HKG', dep_tz: from, arr_tz: to, sched_dep: new Date(ms(dep)).toISOString(),
    sched_arr: new Date(ms(arr)).toISOString(), dep_local_date: `2026-${dep.slice(0, 5)}`, status: 'scheduled', source: 'manual', source_key: `k${n}`,
});
// What the hub knows at `now`: stays that began, the running one open
function known(now) {
    conn.exec('DELETE FROM location_visits; DELETE FROM location_points');
    const seen = stays.filter((s) => s.start <= now);
    for (const s of seen) insert('location_visits', { lat: s.lat, lon: s.lon, start_at: s.start, end_at: s.end > now ? null : s.end });
    const last = Math.max(0, ...seen.map((s) => Math.min(s.end, now)));
    if (last) insert('location_points', { at: last, source: 'overland', lat: 0, lon: 0 });
}
function until(iso) {
    for (; clock <= ms(iso); clock += 10 * MIN) { known(clock); timeZone.check(conn, clock); }
}
const at = (iso) => hubTz(conn, new Date(ms(iso)));
const rows = () => conn.prepare('SELECT tz, why, from_at FROM time_zones ORDER BY from_at').all();
const zones = () => rows().map((r) => r.tz).filter((z, i, all) => z !== all[i - 1]);

beforeEach(() => {
    process.env.DIGEST_TZ = HOME;
    conn = db.open(':memory:');
    stays.length = 0;
    clock = ms('03-01T00:00');
    stay('home', '03-01T00:00', '03-03T14:00');
});
afterEach(() => conn.close());

test('over a zone border and back on one day changes nothing', () => {
    stay('ny', '03-03T17:00', '03-03T22:30');
    stay('home', '03-04T02:00', '03-05T00:00');
    until('03-05T00:00');
    expect(zones()).toEqual([HOME]);
});

test('a drive that stays: from the first stay on, told after six hours, and past days keep it', () => {
    stay('ny', '03-03T20:00', '03-03T21:00');
    stay('ny', '03-03T22:00', '03-08T12:00');
    until('03-04T01:50');
    expect(at('03-04T01:50')).toBe(HOME);
    until('03-04T02:10');
    expect(rows().pop()).toEqual({ tz: NY, why: 'location', from_at: ms('03-03T20:00') });
    expect([at('03-03T19:59'), at('03-03T20:00')]).toEqual([HOME, NY]);
    stay('home', '03-08T16:00', '03-12T00:00');
    until('03-11T00:00');
    expect(zones()).toEqual([HOME, NY, HOME]);
    expect(zoneOn(conn, '2026-03-05')).toBe(NY);
    expect(zoneInUse(conn, new Date(ms('03-06T00:00')))).toEqual({ tz: NY, why: 'location', since: ms('03-03T20:00'), trip: null });
});

describe('a trip', () => {
    let trip;
    beforeEach(() => {
        trip = insert('trips', { title: 'Away', start_date: '2026-03-03', end_date: '2026-03-12', kind: 'family' });
        flight(trip, 1, HOME, 'Asia/Hong_Kong', '03-03T16:00', '03-04T06:00');
        flight(trip, 2, 'Asia/Hong_Kong', KTM, '03-04T18:00', '03-04T23:00');
        flight(trip, 3, KTM, HOME, '03-10T06:00', '03-11T02:00');
    });

    test('a layover does not count, and one hour there is enough where the trip goes', () => {
        stay('hk', '03-04T06:20', '03-04T17:30');
        stay('ktm', '03-05T00:00', '03-09T00:00');
        until('03-05T00:50');
        expect(zoneInUse(conn, new Date(clock))).toMatchObject({ tz: KTM, why: 'trip', trip: { id: trip } });
        until('03-05T01:10');
        expect(zoneInUse(conn, new Date(clock))).toMatchObject({ tz: KTM, why: 'location', since: ms('03-04T23:00') });
        expect(zones()).toEqual([HOME, KTM]);
    });

    test('a flight home without a sign of the phone: home when it lands; still there, he missed it', () => {
        stay('ktm', '03-05T00:00', '03-10T04:00');
        until('03-11T01:50');
        expect(at('03-11T01:50')).toBe(KTM);
        until('03-11T02:10');
        expect(rows().pop()).toEqual({ tz: HOME, why: 'home', from_at: ms('03-11T02:00') });

        conn.exec('DELETE FROM time_zones');
        clock = ms('03-10T12:00');
        stays[1].end = ms('03-12T12:00');
        until('03-12T12:00');
        expect(zones()).toEqual([KTM]);
    });
});

test('a silent phone says nothing after 48 hours', () => {
    stay('ny', '03-03T20:00', '03-05T00:00');
    until('03-06T23:50');
    expect(at('03-06T23:50')).toBe(NY);
    until('03-07T00:10');
    expect(rows().pop()).toEqual({ tz: HOME, why: 'home', from_at: ms('03-07T00:00') });
});

test('two names of one clock are one zone, named as home', () => {
    stay('menominee', '03-03T18:00', '03-06T00:00');
    until('03-06T00:00');
    expect(zones()).toEqual([HOME]);
});

test('forgetting takes what was seen in that time; a switch that is off counts from then on', () => {
    stay('ny', '03-03T20:00', '03-06T00:00');
    until('03-05T12:00');
    expect(at('03-04T12:00')).toBe(NY);
    settings.set(conn, 'timezone.follow_location', false);
    timeZone.check(conn, ms('03-05T13:00'), { notBefore: ms('03-05T13:00') });
    expect([at('03-05T12:59'), at('03-05T13:00')]).toEqual([NY, HOME]);
    expect(timeZone.forgetRange(conn, ms('03-03T19:00'), ms('03-04T00:00'))).toBe(1);
    expect(at('03-04T12:00')).toBe(HOME);
});

test('the future is the zone of now, unless a trip has him elsewhere by then', () => {
    const now = Date.now();
    const DAY = 86400000;
    const day = (n) => new Date(now + n * DAY).toISOString();
    conn.prepare("INSERT INTO time_zones VALUES (?, ?, 'location', NULL)").run(now - DAY, NY);
    const trip = insert('trips', { title: 'Later', start_date: day(4).slice(0, 10), end_date: day(9).slice(0, 10), kind: 'family' });
    insert('flights', { trip_id: trip, origin_iata: 'ORD', dest_iata: 'HKG', dep_tz: HOME, arr_tz: KTM, sched_dep: day(4), sched_arr: day(5), dep_local_date: day(4).slice(0, 10), status: 'scheduled', source: 'manual' });
    expect([1, 6].map((n) => hubTz(conn, new Date(now + n * DAY)))).toEqual([NY, KTM]);
});
