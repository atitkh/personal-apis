process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'location-wifi-hand-key-0123456789abcdef';

// Two saved places 80 m apart, told apart by the Wi-Fi. Every position is invented, in the middle of an ocean.
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const days = require('../services/locationDays');
const places = require('../services/places');

const conn = () => db.get();
const MIN = 60000;
const [HOME, HOUSE] = [1, 2];
const ms = (t) => Date.parse(`2026-11-10T${t}:00Z`);
const hm = (v) => (v === null ? null : new Date(v).toISOString().slice(11, 16));
const at = (x) => ({ lat: -40, lon: -120 + x / (111195 * Math.cos((40 * Math.PI) / 180)) });
const point = (t, x, more = {}) => ({ source: 'overland', at: typeof t === 'number' ? t : ms(t), ...at(x), accuracy: 10, speed: 0, motion: 'stationary', wifi: null, bssid: null, visit: 0, ...more });
const net = (n, name, ap = 1) => ({ wifi: name, bssid: `3c:02:fb:1a:0${n}:0${ap}` });
const [MOSS, FERN, CEDAR] = [net(1, 'Moss Net'), net(2, 'Fern Net'), net(3, 'Cedar Net')];
const rough = (t, wifi, x = 60) => point(t, x, { source: 'home-assistant', accuracy: 1000, speed: null, motion: null, ...wifi });
const each = (from, to, step, make) => { const out = []; for (let t = ms(from); t <= ms(to); t += step * MIN) out.push(make(t)); return out; };
const circle = (id, x, radius_m = 30) => ({ id, place_id: id, ...at(x), radius_m, exclude: 0, priority: 0 });
const rules = [circle(HOME, 0), circle(HOUSE, 80)];
const learned = [1, 2].map((visit_id) => ({ bssid: MOSS.bssid, place_id: HOME, visit_id }));
const byHand = [{ place_id: HOUSE, network: FERN.wifi }];
const work = (points, more = {}) => days.fromPoints({ points, rules, sightings: learned, byHand, now: ms('23:00'), ...more });
const stays = (r) => r.visits.map((v) => [hm(v.start_at), hm(v.end_at), v.place_id]);

describe('two places 80 m apart', () => {
    const night = each('00:00', '05:00', 30, (t) => rough(t, MOSS));
    test('rough positions only: one ends where the other begins, there and back, and no way between them', () => {
        const r = work([...night, rough('05:40', FERN), rough('06:30', net(2, 'Fern Net', 2)), rough('07:10', MOSS), rough('08:10', MOSS)]);
        expect(stays(r)).toEqual([['00:00', '05:40', HOME], ['05:40', '07:10', HOUSE], ['07:10', '08:10', HOME]]);
        expect(r.trips).toEqual([]);
    });
    test('the last report says it at once', () => {
        expect(stays(work([...night, rough('05:40', FERN)], { now: ms('05:41') }))).toEqual([['00:00', '05:40', HOME], ['05:40', null, HOUSE]]);
    });
    test('one good position at the house does not rename the night, with nothing set by hand', () => {
        const morning = (first) => stays(work([...night, rough('05:40', first), point('06:30', 85, FERN)], { byHand: [], now: ms('06:31') }));
        expect(morning(net(2, 'Fern Net', 2))).toEqual([['00:00', '05:00', HOME]]);
        expect(morning(FERN)).toEqual([['00:00', '05:40', HOME], ['05:40', null, HOUSE]]); // the same access point as at the good position
    });
    test('good positions at home and the Wi-Fi of the house: the Wi-Fi wins so near', () => {
        expect(stays(work(each('08:00', '09:00', 5, (t) => point(t, 10, FERN))))).toEqual([['08:00', '09:00', HOUSE]]);
    });
    test('GPS that wanders to the house and back leaves home whole', () => {
        const pts = [...each('00:00', '03:00', 10, (t) => point(t, 5, MOSS)), point('03:10', 80), point('03:20', 82), ...each('03:30', '06:00', 10, (t) => point(t, 5, MOSS))];
        expect(stays(work(pts))).toEqual([['00:00', '06:00', HOME]]);
    });
    test('a part of a bigger place is not another place, unless set by hand', () => {
        const campus = [circle(HOME, 0, 500), circle(HOUSE, 80)];
        const both = [...learned, ...[3, 4].map((visit_id) => ({ bssid: FERN.bssid, place_id: HOUSE, visit_id }))];
        const pts = [...each('08:00', '09:00', 10, (t) => point(t, 20, MOSS)), ...each('09:10', '10:00', 10, (t) => point(t, 80, FERN))];
        expect(work(pts, { rules: campus, sightings: both, byHand: [] }).visits).toHaveLength(1);
        expect(stays(work(pts, { rules: campus })).map((s) => s[2])).toEqual([HOME, HOUSE]);
    });
});

test('a hotspot: a good position elsewhere wins', () => {
    const r = work([...each('08:00', '09:00', 10, (t) => point(t, 5000, FERN)), rough('10:00', FERN, 5000)]);
    expect(stays(r)).toEqual([['08:00', '10:00', null]]);
});

describe('added on the page', () => {
    let send;
    const start = Date.now() - 26 * 60 * MIN;
    const visits = () => conn().prepare('SELECT start_at, place_id FROM location_visits ORDER BY start_at').all().map((v) => [Math.round((v.start_at - start) / MIN), v.place_id]);
    const again = () => days.workOut(conn(), start, Date.now());
    const post = (id, body) => send('post', `places/${id}/wifi`).send(body);
    beforeAll(async () => {
        const login = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
        send = (method, path) => request(app)[method](`/admin/api/locations/${path}`).set('Cookie', login.headers['set-cookie']).set('X-Requested-With', 'hub-admin');
        for (const label of ['Mossy home', 'Fern house', 'No circle']) places.create(conn(), { label, kind: 'other' }, 'admin');
        for (const r of rules) conn().prepare("INSERT INTO place_rules (place_id, type, lat, lon, radius_m, created_at) VALUES (?, 'radius', ?, ?, ?, '')").run(r.place_id, r.lat, r.lon, r.radius_m);
        const add = conn().prepare("INSERT INTO location_points (source, at, lat, lon, accuracy, wifi, bssid) VALUES ('home-assistant', @at, @lat, @lon, @accuracy, @wifi, @bssid)");
        const some = (from, to, wifi) => { for (let m = from; m <= to; m += 30) add.run(rough(start + m * MIN, wifi)); };
        some(0, 600, MOSS);
        some(630, 1530, FERN);
    });
    test('the list, the one he is on now first; and nobody else gets it', async () => {
        const { body } = await send('get', 'wifi');
        expect(body.networks.map((n) => [n.network, n.now, n.place, n.by_hand])).toEqual([['Fern Net', true, null, false], ['Moss Net', false, null, false]]);
        expect(body.unknown).toEqual({ network: 'Fern Net', name: 'Fern Net', since: start + 630 * MIN });
        expect((await request(app).get('/admin/api/locations/wifi')).status).toBe(401);
    });
    test('counts from its first sight; moved only when asked; undone', async () => {
        expect((await post(HOME, { network: 'Moss Net', by_hand: true })).body.by_hand).toEqual([{ network: 'Moss Net', name: 'Moss Net', access_points: 1, first_at: start }]);
        await post(HOUSE, { network: 'Fern Net', by_hand: true });
        again();
        expect(visits()).toEqual([[0, HOME], [630, HOUSE]]);
        expect(conn().prepare('SELECT end_at FROM location_visits ORDER BY start_at').all()).toEqual([{ end_at: start + 630 * MIN }, { end_at: null }]);
        expect((await send('get', 'wifi')).body).toMatchObject({ unknown: null, networks: [{ place: { id: HOUSE, label: 'Fern house' }, by_hand: true }, { place: { id: HOME } }] });
        expect((await post(HOME, { network: 'Fern Net', by_hand: true })).status).toBe(409);
        expect((await post(HOME, { network: 'Fern Net', by_hand: true, move: true })).body.by_hand).toHaveLength(2);
        expect((await send('get', `places/${HOUSE}/wifi`)).body.by_hand).toBeUndefined();
        again();
        expect(visits()).toEqual([[0, HOME]]);
        expect((await post(HOME, { network: 'Fern Net', by_hand: false })).body.by_hand).toHaveLength(1);
        expect((await post(HOME, { network: 'Fern Net', by_hand: false })).status).toBe(404);
        again();
        expect(conn().prepare('SELECT end_at FROM location_visits').all()).toEqual([{ end_at: start + 600 * MIN }]);
    });
    test('added later, the stay before it is drawn out to its first sight', async () => {
        const later = jest.spyOn(days, 'later').mockImplementation(() => {});
        await post(HOUSE, { network: 'Fern Net', by_hand: true });
        days.workOut(conn(), later.mock.calls[0][0], Date.now());
        later.mockRestore();
        expect(conn().prepare('SELECT end_at FROM location_visits ORDER BY start_at').all()).toEqual([{ end_at: start + 630 * MIN }, { end_at: null }]);
    });
    test('"not this place" and "by hand" exclude each other', async () => {
        const marked = (await post(HOME, { network: 'Moss Net', here: false })).body;
        expect([marked.by_hand, marked.marked]).toEqual([undefined, [{ network: 'Moss Net', name: 'Moss Net' }]]);
        const added = (await post(HOME, { network: 'Moss Net', by_hand: true })).body;
        expect([added.by_hand.length, added.marked]).toEqual([1, []]);
    });
    test('refused: never seen, no circle, no such place, half a body; no name in the audit rows', async () => {
        for (const [id, body, status] of [[HOME, { network: CEDAR.wifi, by_hand: true }, 404], [3, { network: 'Fern Net', by_hand: true }, 409], [99, { network: 'Fern Net', by_hand: true }, 404], [HOME, { network: 'Fern Net', by_hand: 1 }, 400]]) {
            expect((await post(id, body)).status).toBe(status);
        }
        const rows = JSON.stringify(conn().prepare('SELECT * FROM audit_log').all());
        expect(rows).toMatch(/location_wifi_added/);
        expect(rows).not.toMatch(/Moss Net|Fern Net|Cedar Net/);
    });
    test('on an unknown network since the last long silence, not since the day before; points forgotten: nothing is worked out again', async () => {
        const add = conn().prepare("INSERT INTO location_points (source, at, lat, lon, accuracy, wifi, bssid) VALUES ('home-assistant', @at, @lat, @lon, 1000, @wifi, @bssid)");
        const now = Date.now();
        const see = (...ago) => { conn().prepare("DELETE FROM location_points WHERE wifi = 'Cedar Net'").run(); for (const m of ago) add.run({ ...at(60), ...CEDAR, at: now - m * MIN }); };
        conn().prepare('DELETE FROM location_points').run();
        see(1000, 970, 2);
        expect((await send('get', 'wifi')).body.unknown).toBeNull();
        see(1000, 970, 40, 2);
        expect((await send('get', 'wifi')).body.unknown.since).toBe(now - 40 * MIN);
        await post(HOUSE, { network: 'Cedar Net', by_hand: true });
        see();
        const later = jest.spyOn(days, 'later').mockImplementation(() => {});
        expect((await post(HOUSE, { network: 'Cedar Net', here: false })).body).toMatchObject({ by_hand: [{ network: 'Fern Net' }], marked: [{ network: 'Cedar Net' }] });
        expect(later).not.toHaveBeenCalled();
        later.mockRestore();
    });
});
