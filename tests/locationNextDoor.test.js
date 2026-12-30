process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'location-next-door-admin-key-0123456789';

// Home and the spot next door, and the Wi-Fi that tells them apart. Every position and network is invented, in the middle of an ocean.
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const days = require('../services/locationDays');
const places = require('../services/places');

const conn = () => db.get();
const MIN = 60000;
const HOME = 1;
const OFFICE = 2;
const ms = (t, day = '2026-11-10') => Date.parse(`${day}T${t}:00Z`);
const hm = (v) => (v === null ? null : new Date(v).toISOString().slice(11, 16));
const LAT = -40;
const at = (x, y = 0) => ({ lat: LAT + y / 111195, lon: -120 + x / (111195 * Math.cos((LAT * Math.PI) / 180)) });
const point = (t, x, more = {}) => ({ source: 'overland', at: typeof t === 'number' ? t : ms(t), ...at(x), accuracy: 8, speed: 0, motion: 'stationary', wifi: null, bssid: null, visit: 0, arrived_at: null, left_at: null, ...more });
const every = (from, to, step, x, more) => {
    const out = [];
    for (let t = ms(from), i = 0; t <= ms(to); t += step * MIN, i += 1) out.push(point(t, typeof x === 'function' ? x(i) : x, more));
    return out;
};
const circle = (id, x, radius_m = 31) => ({ id, place_id: id, ...at(x), radius_m, exclude: 0, priority: 0 });
const rules = [circle(HOME, 0)];
const NET = { bssid: '3c:02:fb:1a:00:11', wifi: 'Moss Net' };
const seen = (...places) => places.map((place_id, i) => ({ bssid: NET.bssid, place_id, visit_id: i + 1 }));
const rough = (t, x = 70) => point(t, x, { source: 'home-assistant', accuracy: 1000, speed: null, motion: null, ...NET });
const work = (points, more = {}) => days.fromPoints({ points, rules, now: ms('12:00', '2026-11-11'), ...more });
const stays = (r) => r.visits.map((v) => [hm(v.start_at), hm(v.end_at), v.place_id]);

const arrival = point('07:04', 85, { accuracy: 30, visit: 1, arrived_at: ms('06:48'), speed: null, motion: null });
const nextDoor = [...every('06:49', '06:54', 1, (i) => 70 + i * 3), arrival];

describe('next door', () => {
    const now = ms('09:10');
    test('an arrival there, then the Wi-Fi of home: two stays, the first until the second', () => {
        const r = work([...nextDoor, rough('08:56')], { sightings: seen(HOME, HOME), now });
        expect(stays(r)).toEqual([['06:48', '08:56', null], ['08:56', null, HOME]]);
        expect(r.visits.map((v) => v.how)).toEqual(['silence', 'wifi-name']);
    });
    test('the network counts only when known from two visits of one place and not marked', () => {
        for (const sightings of [seen(HOME), seen(HOME, HOME, OFFICE)]) expect(stays(work([...nextDoor, rough('08:56')], { sightings, now }))).toEqual([]);
        // Two earlier visits among the same points teach it, unless it is marked
        const before = [...every('00:00', '01:00', 10, 5, NET), ...every('02:00', '02:30', 10, 5000), ...every('03:00', '04:00', 10, 5, NET), ...every('05:00', '05:30', 10, 5000)];
        const last = (more) => stays(work([...before, ...nextDoor, rough('08:56')], { now, ...more })).pop();
        expect(last()).toEqual(['08:56', null, HOME]);
        expect(last({ notHere: [{ place_id: HOME, network: NET.wifi }] })).toEqual(['05:00', '05:30', null]);
    });
    test('twenty minutes of accurate points, between two times at home', () => {
        const pts = [...every('08:00', '10:00', 10, 5), ...every('10:05', '10:45', 4, (i) => 80 + (i % 3) * 5), ...every('10:50', '12:00', 10, 5)];
        expect(stays(work(pts))).toEqual([['08:00', '10:05', HOME], ['10:05', '10:50', null], ['10:50', '12:00', HOME]]);
        // On the Wi-Fi of home he was at home, however good the points look
        expect(stays(work([...pts, rough('10:20'), rough('10:35')], { sightings: seen(HOME, HOME) }))).toEqual([['08:00', '12:00', HOME]]);
    });
    test('nothing known for more than 12 hours: the first stay is not drawn out', () => {
        const r = work([...every('00:00', '00:40', 4, 80), ...every('14:00', '15:00', 10, 5)]);
        expect(stays(r)).toEqual([['00:00', '00:40', null], ['14:00', '15:00', HOME]]);
    });
    test('two saved places close together are two stays, a building of a campus is not', () => {
        const pts = [...every('08:00', '09:00', 4, 0), ...every('09:04', '10:00', 4, 100)];
        expect(stays(work(pts, { rules: [...rules, circle(OFFICE, 100)] })).map((s) => s[2])).toEqual([HOME, OFFICE]);
        expect(work(pts, { rules: [...rules, circle(OFFICE, 0, 1000)] }).visits).toHaveLength(1);
    });
});

test('a night of wandering GPS stays whole', () => {
    const drift = [0, 12, 70, 6, 0, 90, 75, 20, 5, -85, 8, 60, 0, 110, 4];
    const pts = every('00:00', '08:00', 10, (i) => drift[i % drift.length], { accuracy: 20 });
    expect(stays(work(pts))).toEqual([['00:00', '08:00', HOME]]);
    // Few points, a few of them in a row at the same wrong spot
    const hourly = every('00:00', '08:00', 60, (i) => (i > 2 && i < 6 ? 80 : 5));
    expect(stays(work(hourly))).toEqual([['00:00', '08:00', HOME]]);
});

describe('the networks of a place', () => {
    let admin;
    const DAY = 24 * 60 * MIN;
    beforeAll(async () => {
        const login = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
        admin = (method, id) => request(app)[method](`/admin/api/locations/places/${id}/wifi`).set('Cookie', login.headers['set-cookie']).set('X-Requested-With', 'hub-admin');
        for (const [id, label] of [[HOME, 'Mossy home'], [OFFICE, 'Mossy office']]) expect(places.create(conn(), { label, kind: 'other' }, 'admin').id).toBe(id);
        const put = conn().prepare('INSERT INTO location_points (source, at, lat, lon, wifi, bssid) VALUES (?, ?, 1, 1, ?, ?)');
        const visit = conn().prepare("INSERT INTO location_visits (start_at, end_at, place_id, lat, lon, how, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 'reports', '', '')");
        [HOME, HOME, OFFICE].forEach((place, i) => {
            const start = Date.now() - (5 - i) * DAY;
            visit.run(start, start + 60 * MIN, place);
            if (place === HOME) {
                put.run('overland', start + 1, 'Moss Net', '3c:02:fb:1a:00:11');
                put.run('overland', start + 2, 'Moss Net', '3c:02:fb:1a:00:12');
            }
            put.run('overland', start + 3, 'Fern Phone', '3c:02:fb:1a:00:99'); // a hotspot he carries
        });
    });
    test('the first sight of home at the moment another visit ends does not count for that one', async () => {
        const last = conn().prepare('SELECT MAX(start_at) AS at FROM location_visits WHERE place_id = ?').get(HOME).at;
        conn().prepare("INSERT INTO location_visits (start_at, end_at, place_id, lat, lon, how, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 'reports', '', '')").run(last - 60 * MIN, last + 1, OFFICE);
        conn().prepare('UPDATE location_visits SET start_at = ? WHERE place_id = ? AND start_at = ?').run(last + 1, HOME, last);
        expect((await admin('get', HOME)).body.networks[0]).toMatchObject({ access_points: 2, visits: 2 });
        conn().prepare('DELETE FROM location_visits WHERE place_id = ? AND end_at = ?').run(OFFICE, last + 1);
    });
    test('grouped by name, without the hotspot; marked and back again; no name in the audit rows', async () => {
        const phone = { network: 'Fern Phone', name: 'Fern Phone', elsewhere: true };
        const net = { network: 'Moss Net', name: 'Moss Net', access_points: 2, visits: 2 };
        expect((await admin('get', HOME)).body).toEqual({ networks: [net], noticed: [phone], marked: [] });
        expect((await admin('get', OFFICE)).body.networks).toEqual([]);
        conn().prepare("INSERT INTO location_points (source, at, lat, lon, wifi, bssid) SELECT 'overland', start_at + 9, 1, 1, 'Cedar Net', '3c:02:fb:1a:00:55' FROM location_visits WHERE place_id = ?").run(OFFICE);
        expect((await admin('get', OFFICE)).body.noticed).toEqual([{ network: 'Cedar Net', name: 'Cedar Net', elsewhere: false }, phone]);
        expect((await admin('post', HOME).send({ network: 'Moss Net', here: false })).body).toEqual({ networks: [], noticed: [phone], marked: [{ network: 'Moss Net', name: 'Moss Net' }] });
        expect((await admin('post', HOME).send({ network: 'Moss Net', here: true })).body).toEqual({ networks: [net], noticed: [phone], marked: [] });
        expect((await admin('post', HOME).send({ network: 'Unknown Net', here: false })).status).toBe(404);
        expect((await admin('post', HOME).send({ network: 'Moss Net' })).status).toBe(400);
        expect((await admin('get', 99)).status).toBe(404);
        const rows = JSON.stringify(conn().prepare('SELECT * FROM audit_log').all());
        expect(rows).toMatch(/location_wifi_marked/);
        expect(rows).not.toMatch(/Moss Net|Unknown Net/);
        expect((await request(app).get(`/admin/api/locations/places/${HOME}/wifi`)).status).toBe(401);
    });
});
