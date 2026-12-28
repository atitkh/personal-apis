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

test('back home there is no trip to follow', () => {
    expect(tripZone(conn, new Date('2027-03-20T20:01:00Z'))).toBeNull();
});

test('an ended trip inside a longer one, or a landing without a zone, does not end the longer one', () => {
    const side = insert('trips', { title: 'Side', start_date: '2027-03-10', end_date: '2027-03-14', kind: 'family' });
    flight(side, 5, 'Asia/Hong_Kong', AWAY, '2027-03-14T06:00:00.000Z', '2027-03-14T10:00:00.000Z');
    expect(at('2027-03-15T06:00:00Z')).toBe(AWAY);
    flight(trip, 6, AWAY, null, '2027-03-15T07:00:00.000Z', '2027-03-15T08:00:00.000Z', { arr_tz: 'nowhere' });
    expect(at('2027-03-16T06:00:00Z')).toBe(AWAY);
});

test('a flight back that is late keeps the trip going until it lands', () => {
    conn.prepare("UPDATE flights SET est_dep = '2027-03-22T17:00:00.000Z', est_arr = '2027-03-22T21:00:00.000Z' WHERE flight_number = '3'").run();
    conn.prepare("UPDATE flights SET est_dep = '2027-03-23T05:00:00.000Z', est_arr = '2027-03-23T20:00:00.000Z' WHERE flight_number = '4'").run();
    expect(at('2027-03-20T19:00:00Z')).toBe(AWAY);
    expect(at('2027-03-22T12:00:00Z')).toBe(AWAY);
    expect(at('2027-03-23T20:01:00Z')).toBe(HOME);
});

test('a first leg that lands after the next one was planned to leave is still a stop', () => {
    conn.prepare("UPDATE flights SET actual_arr = '2027-03-02T10:30:00.000Z' WHERE flight_number = '1'").run();
    expect(at('2027-03-02T10:35:00Z')).toBe(HOME);
});

test('the second stop on the way out is not the first one', () => {
    conn.prepare('DELETE FROM flights').run();
    flight(trip, 1, HOME, 'Europe/London', '2027-03-01T20:00:00.000Z', '2027-03-02T04:00:00.000Z');
    flight(trip, 2, 'Europe/London', 'Asia/Qatar', '2027-03-02T08:00:00.000Z', '2027-03-02T14:00:00.000Z');
    flight(trip, 3, 'Asia/Qatar', AWAY, '2027-03-02T18:00:00.000Z', '2027-03-02T22:00:00.000Z');
    expect(at('2027-03-02T15:00:00Z')).toBe(HOME);
    expect(at('2027-03-02T22:01:00Z')).toBe(AWAY);
});

test('a flight back that lands in the evening is still away until it lands', () => {
    conn.prepare("UPDATE flights SET sched_dep = '2027-03-20T12:00:00.000Z', sched_arr = '2027-03-21T02:00:00.000Z' WHERE flight_number = '4'").run();
    expect(at('2027-03-20T20:00:00Z')).toBe(AWAY);
    expect(at('2027-03-21T02:01:00Z')).toBe(HOME);
});

test('a trip without flights follows its own zone, day by day', () => {
    conn.prepare('DELETE FROM flights').run();
    expect(at('2027-03-10T12:00:00Z')).toBe(HOME);
    conn.prepare("UPDATE trips SET timezone = 'America/New_York'").run();
    expect(at('2027-03-01T04:59:00Z')).toBe(HOME); // still the evening before, there
    expect(at('2027-03-01T05:01:00Z')).toBe('America/New_York');
    expect(at('2027-03-21T03:00:00Z')).toBe('America/New_York');
    expect(at('2027-03-21T04:01:00Z')).toBe(HOME);
});

test('with flights the landings decide, whatever the zone field says', () => {
    conn.prepare("UPDATE trips SET timezone = 'America/New_York'").run();
    expect(at('2027-03-10T12:00:00Z')).toBe(AWAY);
});

test('there and back within a day is a visit', () => {
    conn.prepare('DELETE FROM flights').run();
    flight(trip, 1, HOME, 'America/New_York', '2027-03-05T14:00:00.000Z', '2027-03-05T17:00:00.000Z', { origin_iata: 'ORD', dest_iata: 'JFK' });
    flight(trip, 2, 'America/New_York', HOME, '2027-03-06T12:00:00.000Z', '2027-03-06T15:00:00.000Z', { origin_iata: 'JFK', dest_iata: 'ORD' });
    expect(at('2027-03-05T20:00:00Z')).toBe('America/New_York');
    expect(at('2027-03-06T15:01:00Z')).toBe(HOME);
});

test('a short visit with connections, or back to another airport of the city, is still a visit', () => {
    conn.prepare('DELETE FROM flights').run();
    const leg = (n, a, b, tz, dep, arr) => flight(trip, n, HOME, tz, dep, arr, { origin_iata: a, dest_iata: b });
    leg(1, 'DFW', 'ORD', HOME, '2027-03-05T12:00:00.000Z', '2027-03-05T14:00:00.000Z');
    leg(2, 'ORD', 'BOS', 'America/New_York', '2027-03-05T15:00:00.000Z', '2027-03-05T18:00:00.000Z');
    leg(3, 'BOS', 'CLT', 'America/New_York', '2027-03-06T12:00:00.000Z', '2027-03-06T14:00:00.000Z');
    leg(4, 'CLT', 'DAL', HOME, '2027-03-06T15:00:00.000Z', '2027-03-06T18:00:00.000Z');
    expect(at('2027-03-05T14:30:00Z')).toBe(HOME);
    expect(at('2027-03-06T02:00:00Z')).toBe('America/New_York');
    expect(at('2027-03-06T18:01:00Z')).toBe(HOME);
});

test('a drive that starts the day after a late landing is the newer trip', () => {
    conn.prepare('DELETE FROM flights').run();
    flight(trip, 1, HOME, AWAY, '2027-03-09T20:00:00.000Z', '2027-03-10T06:30:00.000Z');
    insert('trips', { title: 'Drive', start_date: '2027-03-10', end_date: '2027-03-12', kind: 'leisure', timezone: 'America/Los_Angeles' });
    expect(at('2027-03-10T20:00:00Z')).toBe('America/Los_Angeles');
});

test('zones are offered from the city, and a soon trip without flights or a zone waits for him', () => {
    const trips = require('../services/trips');
    expect(trips.zonesFor(conn, 'Atlanta, USA').map((z) => z.timezone)).toEqual(['America/New_York']);
    expect(trips.zonesFor(conn, 'Las Vegas').map((z) => z.timezone)).toEqual(['America/Los_Angeles', 'America/Denver']);
    expect(trips.zonesFor(conn, 'Florida')).toEqual([]);
    expect(() => trips.create(conn, { title: 'x', timezone: 'Mars/Base' }, 'admin')).toThrow('time zone name');
    const waiting = () => require('../services/briefing').collect(conn, { now: new Date('2027-02-25T12:00:00Z') }).attention.map((i) => i.id);
    expect(waiting()).not.toContain(`trips:${trip}:no-zone`);
    conn.prepare('DELETE FROM flights').run();
    expect(waiting()).toContain(`trips:${trip}:no-zone`);
    trips.update(conn, trip, { timezone: 'America/New_York' }, 'admin');
    expect(waiting()).not.toContain(`trips:${trip}:no-zone`);
});

test('the lifelog files a line under the day where he was', () => {
    const lifelog = require('../services/lifelog');
    const add = (start) => lifelog.createEpisode(conn, { kind: 'work', title: 'x', start_at: start }, 'test', { now: new Date(start) });
    add('2027-03-09T19:00:00Z'); // 00:45 on the 10th there, still the 9th at home
    expect(lifelog.day(conn, '2027-03-10')).toMatchObject({ timezone: AWAY, episodes: [{ start_at: '2027-03-09T19:00:00.000Z' }] });
    expect(lifelog.listEpisodes(conn, { from: '2027-03-10', to: '2027-03-10' }).episodes).toHaveLength(1);
});

test('the hub\'s own zone does not follow, and the setting turns following off', () => {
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
