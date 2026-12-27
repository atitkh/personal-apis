process.env.HUB_DB_FILE = ':memory:';

// An invented trip: Chicago to Kathmandu with a stop in Hong Kong, and back.
const db = require('../db');
const settings = require('../services/settings');
const { hubTz, homeTz, tripZone } = require('../services/lib/tz');

const HOME = 'America/Chicago';
const AWAY = 'Asia/Kathmandu';
let conn;
const insert = (table, row) => {
    const need = conn.prepare(`PRAGMA table_info(${table})`).all().filter((c) => c.notnull && c.dflt_value === null && !c.pk && !(c.name in row));
    const full = { ...row, ...Object.fromEntries(need.map((c) => [c.name, /INT|REAL/.test(c.type) ? 1 : c.name.endsWith('_at') ? '2027-02-01T00:00:00.000Z' : 'x'])) };
    const keys = Object.keys(full);
    return conn.prepare(`INSERT INTO ${table} (${keys.join()}) VALUES (${keys.map((k) => `@${k}`).join()})`).run(full).lastInsertRowid;
};
const flight = (trip, n, from, to, dep, arr, over = {}) => insert('flights', {
    trip_id: trip, airline_iata: 'ZZ', flight_number: String(n), origin_iata: 'ORD', dest_iata: 'HKG', dep_tz: from, arr_tz: to, sched_dep: dep, sched_arr: arr,
    dep_local_date: dep.slice(0, 10), status: 'scheduled', source: 'manual', source_key: `k${n}`, ...over,
});
const at = (iso) => hubTz(conn, new Date(iso));
let trip;

beforeEach(() => {
    process.env.DIGEST_TZ = HOME;
    conn = db.open(':memory:');
    trip = insert('trips', { title: 'Away', start_date: '2027-03-01', end_date: '2027-03-20', kind: 'family' });
    flight(trip, 1, HOME, 'Asia/Hong_Kong', '2027-03-01T12:00:00.000Z', '2027-03-02T04:00:00.000Z');
    flight(trip, 2, 'Asia/Hong_Kong', AWAY, '2027-03-02T10:00:00.000Z', '2027-03-02T15:00:00.000Z');
    flight(trip, 3, AWAY, 'Asia/Hong_Kong', '2027-03-19T17:00:00.000Z', '2027-03-19T21:00:00.000Z');
    flight(trip, 4, 'Asia/Hong_Kong', HOME, '2027-03-20T05:00:00.000Z', '2027-03-20T20:00:00.000Z');
});
afterEach(() => { conn.close(); delete process.env.DIGEST_TZ; });

test('home until the first real landing, away until the landing back home', () => {
    expect(at('2027-02-20T12:00:00Z')).toBe(HOME);
    expect(at('2027-03-02T06:00:00Z')).toBe(HOME); // a stop on the way
    expect(at('2027-03-02T15:01:00Z')).toBe(AWAY);
    expect(tripZone(conn, new Date('2027-03-10T12:00:00Z'))).toEqual({ tz: AWAY, trip: { id: trip, title: 'Away' } });
    expect(at('2027-03-20T01:00:00Z')).toBe(AWAY); // the stop on the way back
    expect(at('2027-03-20T20:01:00Z')).toBe(HOME);
    expect(at('2027-03-25T12:00:00Z')).toBe(HOME);
});

test('filed days keep the home zone, and the setting turns following off', () => {
    expect(homeTz(conn)).toBe(HOME);
    settings.set(conn, 'timezone.follow_trips', false);
    expect(at('2027-03-10T12:00:00Z')).toBe(HOME);
});

test('a cancelled trip is not followed, and without a flight back it ends with its last day', () => {
    conn.prepare("DELETE FROM flights WHERE flight_number IN ('3', '4')").run();
    expect(at('2027-03-20T12:00:00Z')).toBe(AWAY);
    expect(at('2027-03-20T18:20:00Z')).toBe(HOME); // already the 21st there
    conn.prepare("UPDATE trips SET status_override = 'cancelled'").run();
    expect(at('2027-03-10T12:00:00Z')).toBe(HOME);
});
