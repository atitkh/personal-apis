process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'location-views-admin-key-0123456789abcdef';

// The map over a longer time. Every position is invented, in the middle of an ocean.
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const days = require('../services/locationDays');
const locations = require('../services/locations');
const places = require('../services/places');
const views = require('../services/locationViews');

const conn = () => db.get();
const MIN = 60000;
const ms = (day, t) => Date.parse(`2026-11-${String(day).padStart(2, '0')}T${t}:00Z`);
const NOW = Date.parse('2026-11-28T00:00:00Z');
const LAT = -40;
const at = (x, y = 0) => ({ lat: LAT + y / 111195, lon: -120 + x / (111195 * Math.cos((LAT * Math.PI) / 180)) });
const sum = (list) => list.reduce((a, b) => a + b, 0);

const point = (time, x, y, more) => ({ source: 'overland', at: new Date(time).toISOString(), ...at(x, y), accuracy: 10, ...more });
const still = (from, to, x, y = 0) => {
    const out = [];
    for (let t = from; t <= to; t += 10 * MIN) out.push(point(t, x, y, { motion: 'stationary', speed: 0 }));
    return out;
};
// Two hours at the start, a drive east of 9 km `long` minutes from noon, two hours there. `off`: how far the GPS is to the side.
const FAR = 9000;
const outing = (day, { long = 15, off = 0, every = 5000, noon = '18:00' } = {}) => {
    const start = ms(day, noon);
    const out = still(start - 120 * MIN, start, 0);
    for (let t = every; t < long * MIN; t += every) out.push(point(start + t, (FAR * t) / (long * MIN), off + Math.sin(t) * 3, { motion: 'driving', speed: FAR / (long * 60) }));
    return [...out, ...still(start + long * MIN, start + long * MIN + 120 * MIN, FAR)];
};
const send = (points) => {
    locations.store(conn(), { source: 'overland', paused: false }, points, NOW);
    days.workOut(conn(), Math.min(...points.map((p) => Date.parse(p.at))), Math.max(...points.map((p) => Date.parse(p.at))), NOW);
};
const see = (view, range = 'month', date = '2026-11-10') => views[view](conn(), range, date, NOW);

beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    conn().exec('DELETE FROM location_forgotten; DELETE FROM location_trips; DELETE FROM location_visits; DELETE FROM location_points; DELETE FROM place_rules; DELETE FROM places;');
    views.clear();
    places.create(conn(), { label: 'Reef', kind: 'home', rules: [{ type: 'radius', ...at(0), radius_m: 150 }] }, 'admin');
    places.create(conn(), { label: 'Buoy', kind: 'campus', rules: [{ type: 'radius', ...at(FAR), radius_m: 150 }] }, 'admin');
});
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

test('heat: the time adds up, stays and ways', async () => {
    send(outing(10));
    const out = await see('heat');
    const { all } = conn().prepare('SELECT SUM(end_at - start_at) AS "all" FROM (SELECT start_at, end_at FROM location_visits UNION ALL SELECT start_at, end_at FROM location_trips)').get();
    const minutes = sum(out.cells.map((c) => c[2]));
    expect(all / MIN).toBeGreaterThan(200);
    expect(Math.abs(minutes - all / MIN)).toBeLessThan(2);
    expect(out.cells.length).toBeGreaterThan(80);
    expect(out.places.map((p) => p.name).sort()).toEqual(['Buoy', 'Reef']);
    expect(Math.abs(out.places[0].ms / MIN - 120)).toBeLessThan(6);
    expect(out).toMatchObject({ range: 'month', from: '2026-11-01', to: '2026-11-30', trips: { all: 1, exact: 1 } });
    expect((await see('heat', 'week', '2026-11-20')).cells).toEqual([]);
});

test('habits: one road driven twice, a few metres apart, counts two', async () => {
    send(outing(10));
    send(outing(11, { off: 9, long: 17 }));
    const { roads, tags } = await see('habits');
    const length = (n) => sum(roads.filter((r) => r.n === n).map(({ line }) => sum(line.slice(1).map((p, i) => places.haversine(p[1], p[0], line[i][1], line[i][0])))));
    expect(length(2)).toBeGreaterThan(FAR * 0.95);
    expect(length(2)).toBeLessThan(FAR * 1.05);
    expect(length(1)).toBeLessThan(FAR * 0.03);
    expect(tags).toEqual([]);
    expect(sum(roads.map((r) => r.line.length))).toBeLessThan(80); // thinned
    // A trip that comes later finds the same road
    send(outing(12, { off: -8 }));
    const later = await see('habits');
    expect(Math.max(...later.roads.map((r) => r.n))).toBe(3);
    expect(later.tags).toEqual([expect.objectContaining({ n: 3 })]);
});

test('habits: a pair of places with its usual time, and the slow hour once there are enough', async () => {
    [10, 11].forEach((d) => send(outing(d)));
    expect((await see('habits')).pairs).toEqual([]);
    send(outing(12, { long: 25 }));
    const [pair, ...others] = (await see('habits')).pairs;
    expect(others).toEqual([]);
    expect(pair).toMatchObject({ from: { name: 'Reef' }, to: { name: 'Buoy' }, n: 3, mode: 'drive', hours: [], slowest: null });
    expect(Math.abs(pair.ms / MIN - 15)).toBeLessThanOrEqual(2);
    [13, 14, 15, 16, 17].forEach((d) => send(outing(d, { noon: '21:00', long: 30 })));
    const [more] = (await see('habits')).pairs;
    expect(more.n).toBe(8);
    expect(more.hours).toHaveLength(2);
    expect(more.slowest).toBe(more.hours[1].hour);
    expect(more.hours[1].hour - more.hours[0].hour).toBe(3);
});

test('habits: a way of a few far points counts for the pair, never as a road', async () => {
    [10, 11, 12].forEach((d) => send(outing(d, { every: 7 * MIN })));
    const out = await see('habits');
    expect(out.trips).toEqual({ all: 3, exact: 0 });
    expect(out.roads).toEqual([]);
    expect(out.pairs).toEqual([expect.objectContaining({ n: 3 })]);
});

test('explored: squares, and the new ones of the range', async () => {
    send(outing(3));
    const north = Array.from({ length: 61 }, (_, i) => point(ms(11, '18:00') + i * 5000, 0, i * 50, { motion: 'driving', speed: 10 }));
    send([...still(ms(11, '16:00'), ms(11, '17:50'), 0), ...north, ...still(ms(11, '18:10'), ms(11, '20:00'), 0, 3000)]);
    const before = (await see('explored', 'week', '2026-11-03')).counts;
    const week = await see('explored', 'week', '2026-11-11');
    expect(before.squares).toBeGreaterThanOrEqual(36);
    expect(before.squares).toBeLessThanOrEqual(42);
    expect(before.fresh).toBe(before.squares);
    expect(week.counts.fresh).toBe(week.counts.squares - before.squares);
    expect(week.counts.fresh).toBeGreaterThanOrEqual(11);
    expect(week.fresh).toHaveLength(week.counts.fresh);
    expect((await see('explored', 'all')).counts).toEqual({ squares: week.counts.squares, fresh: 0 });
    for (const [south, up, runs] of week.rows) for (const [west, east] of runs) expect(up > south && east > west).toBe(true);
    expect(sum(week.rows.map((r) => r[2].length))).toBeLessThan(week.counts.squares);
});

test('the first view stays near home after a point far away, and bad points open nothing', async () => {
    send(outing(10));
    const { squares } = (await see('explored')).counts;
    send([point(ms(20, '10:00'), 900000, 0), point(ms(20, '12:00'), 5000, 5000, { accuracy: 180 })]);
    const out = await see('explored');
    expect(out.counts.squares).toBe(squares + 1);
    expect(out.bounds[2] - out.bounds[0]).toBeLessThan(0.2);
});

test('explored draws nothing across a forgotten minute', async () => {
    const t = ms(10, '10:00');
    send([point(t, 0, 0), point(t + 1.5 * MIN, 3000, 0)]);
    expect((await see('explored')).counts.squares).toBeGreaterThan(5);
    locations.forgetRange(conn(), new Date(t + 0.5 * MIN).toISOString(), new Date(t + MIN).toISOString(), NOW);
    expect((await see('explored')).counts.squares).toBe(2);
});

test('forgetting a time empties what is kept', async () => {
    [10, 11].forEach((d) => send(outing(d)));
    const before = await see('heat', 'all');
    expect(await see('heat', 'all')).toBe(before); // from memory
    expect(views.kept().nodes.length).toBeGreaterThan(100);
    locations.forgetRange(conn(), '2026-11-10T00:00:00Z', '2026-11-11T00:00:00Z', NOW);
    expect(views.kept()).toBeNull();
    const after = await see('heat', 'all');
    expect(after.trips.all).toBe(1);
    expect(after.first).toBe('2026-11-11');
});

test('only for the admin, with a real range and date', async () => {
    jest.useRealTimers();
    for (const view of ['heat', 'habits', 'explored']) expect((await request(app).get(`/admin/api/locations/${view}`)).status).toBe(401);
    const login = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
    const get = (url) => request(app).get(`/admin/api/locations/${url}`).set('Cookie', login.headers['set-cookie']).set('X-Requested-With', 'hub-admin');
    for (const url of ['heat?range=year', 'habits?date=2026-02-31', 'explored?date=today']) expect((await get(url)).status).toBe(400);
    for (const view of ['heat', 'habits', 'explored']) {
        const res = await get(`${view}?range=all`).expect(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toMatchObject({ range: 'all', first: null, bounds: null, places: [] });
    }
});
