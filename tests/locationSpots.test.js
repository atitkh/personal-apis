process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'location-spots-admin-key-0123456789abcdef';

// A spot for each place, and new spots. Every position is invented, in the middle of an ocean.
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const places = require('../services/places');
const days = require('../services/locationDays');
const locations = require('../services/locations');

const conn = () => db.get();
const DAY = '2026-11-10';
const NOW = Date.parse('2026-11-20T00:00:00Z');
const ms = (t, day = DAY) => Date.parse(`${day}T${t}:00Z`);
const LAT = -40;
const at = (x, y = 0) => ({ lat: LAT + y / 111195, lon: -120 + x / (111195 * Math.cos((LAT * Math.PI) / 180)) });
const point = (t, x, more = {}, day = DAY) => ({ at: new Date(ms(t, day)).toISOString(), ...at(x), accuracy: 10, ...more });
const send = (list) => locations.store(conn(), { source: 'home-assistant', paused: false }, list, NOW);
const still = (from, to, x, day = DAY) => {
    const out = [];
    for (let t = ms(from, day); t <= ms(to, day); t += 10 * 60000) out.push({ at: new Date(t).toISOString(), ...at(x), accuracy: 10, motion: 'stationary', speed: 0 });
    return out;
};
const workOut = () => days.workOut(conn(), ms('00:00'), ms('23:00', '2026-11-12'), NOW);
const visits = () => conn().prepare('SELECT place_id FROM location_visits ORDER BY start_at').all().map((v) => v.place_id);
const ADDRESS = '12 Invented Reef Road, Nowhere';

let admin;
beforeAll(async () => {
    const login = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
    const cookie = login.headers['set-cookie'];
    admin = (method, url) => request(app)[method](`/admin/api/locations${url}`).set('Cookie', cookie).set('X-Requested-With', 'hub-admin');
});
beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    conn().exec('DELETE FROM location_spots_dismissed; DELETE FROM location_trips; DELETE FROM location_visits; DELETE FROM location_points; DELETE FROM place_rules; DELETE FROM places; DELETE FROM audit_log;');
});
afterEach(() => { jest.runOnlyPendingTimers(); jest.useRealTimers(); });

const reef = () => places.create(conn(), { label: 'Reef', kind: 'home', rules: [{ type: 'street', value: 'Invented Reef Road' }] }, 'admin').id;
const spots = async () => (await admin('get', '/spots')).body;

test('the address leaves only a place id behind, also on a point sent again', () => {
    const id = reef();
    send([point('08:00', 0, { address: ADDRESS }), point('09:00', 0)]);
    send([point('09:00', 0, { address: ADDRESS }), point('10:00', 0, { address: 'Somewhere else' })]);
    expect(conn().prepare('SELECT place_hint FROM location_points ORDER BY at').all().map((r) => r.place_hint)).toEqual([id, id, null]);
    for (const { name } of conn().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
        expect(JSON.stringify(conn().prepare(`SELECT * FROM "${name}"`).all())).not.toContain('Nowhere');
    }
});

test('a proposal is confirmed, and the stay gets the name', async () => {
    const id = reef();
    send([...still('08:00', '10:00', 0), point('10:05', 30, { address: ADDRESS }), point('10:15', 0, { address: ADDRESS }), point('10:25', 5000, { address: ADDRESS })]);
    workOut();
    const [p] = (await spots()).places;
    expect(p).toMatchObject({ place_id: id, label: 'Reef', radius_m: 75, points: 2, days: 1 });
    expect((await admin('post', '/spots/confirm').send({ place_id: id })).status).toBe(200);
    expect((await spots()).places).toEqual([]);
    jest.advanceTimersByTime(days.DELAY_MS);
    expect(visits()[0]).toBe(id);
    expect((await admin('post', '/spots/confirm').send({ place_id: id })).status).toBe(404);
    const audit = conn().prepare("SELECT detail FROM audit_log WHERE action = 'location_spot_confirmed'").get();
    expect(JSON.parse(audit.detail)).toEqual({ id, points: 2 });
});

test('not here: the hints are cleared and not learned again, later ones propose again', async () => {
    const id = reef();
    const two = [point('10:05', 0, { address: ADDRESS }), point('10:15', 0, { address: ADDRESS })];
    send(two);
    expect((await admin('post', '/spots/dismiss').send({ place_id: id })).status).toBe(200);
    send(two);
    expect((await spots()).places).toEqual([]);
    send([point('11:05', 900, { address: ADDRESS }), point('11:15', 900, { address: ADDRESS })]);
    expect((await spots()).places).toHaveLength(1);
});

test('one short stay suggests nothing, two do; a dismissed spot stays quiet', async () => {
    send(still('08:00', '08:30', 0));
    workOut();
    expect((await spots()).spots).toEqual([]);
    send(still('08:00', '08:30', 40, '2026-11-11'));
    workOut();
    const [s] = (await spots()).spots;
    expect(s).toMatchObject({ stays: 2, time_of_day: 'at night', nearest: null });
    expect((await admin('post', '/spots/dismiss').send({ lat: s.lat, lon: s.lon, radius_m: s.radius_m })).status).toBe(200);
    expect((await spots()).spots).toEqual([]);
});

test('one long stay is saved as a place, another spot is part of it', async () => {
    send([...still('08:00', '10:00', 0), ...still('12:00', '14:00', 3000, '2026-11-11')]);
    workOut();
    const [a, b] = (await spots()).spots;
    const body = (s) => ({ lat: s.lat, lon: s.lon, radius_m: s.radius_m });
    expect((await admin('post', '/spots/save').send({ ...body(a), label: '', kind: 'other' })).status).toBe(400);
    const made = await admin('post', '/spots/save').send({ ...body(a), label: 'Atoll', kind: 'other' });
    expect(made.status).toBe(201);
    expect((await spots()).spots[0].nearest).toMatchObject({ label: 'Atoll' });
    expect((await admin('post', '/spots/part-of').send({ ...body(b), place_id: made.body.id })).status).toBe(200);
    expect((await spots()).spots).toEqual([]);
    jest.advanceTimersByTime(days.DELAY_MS);
    expect(visits()).toEqual([made.body.id, made.body.id]);
});
