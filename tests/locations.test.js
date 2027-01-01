process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'locations-test-admin-key-0123456789abcdef';

// Location points: who may send them, what is stored, and that forget takes them. Every position in this file is invented.
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const keyLimits = require('../middleware/keyLimits');
const lifelog = require('../services/lifelog');
const locationKeys = require('../services/locationKeys');

const conn = () => db.get();
const DAY = '2026-11-10';
const ms = (t) => Date.parse(`${DAY}T${t}Z`);
const point = (t, more = {}) => ({ at: `${DAY}T${t}Z`, lat: 12.345678, lon: -45.678912, ...more });
const feature = (properties, coordinates = [-45.678912, 12.345678]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties });
const rows = () => conn().prepare('SELECT * FROM location_points ORDER BY at').all();
let key;

const post = (body, url = '/hub/locations', token = key.token) => {
    const r = request(app).post(url);
    if (token) r.set('Authorization', `Bearer ${token}`);
    return r.send(body);
};
const overland = (locations, more = {}) => post({ locations, ...more }, '/hub/locations/overland');

beforeEach(() => {
    keyLimits.reset();
    conn().exec('DELETE FROM location_source_keys; DELETE FROM location_points; DELETE FROM location_trips; DELETE FROM location_visits; DELETE FROM location_forgotten; DELETE FROM audit_log;');
    key = locationKeys.create(conn(), { source: 'overland' });
});

describe('who may send', () => {
    test('only a location token, not an API key with everything', async () => {
        const star = apiKeys.create(conn(), { name: 'quill', scopes: ['*', 'lifelog:*'] }).key;
        for (const url of ['/hub/locations', '/hub/locations/overland']) {
            for (const t of [null, star, 'loc_wrong']) expect((await post({ points: [point('10:00:00')] }, url, t)).status).toBe(401);
        }
        expect(rows()).toHaveLength(0);
    });
    test('the token reads nothing and opens nothing else', async () => {
        await post({ points: [point('10:00:00')] }).expect(200);
        const tries = [['get', '/hub/locations'], ['get', '/hub/locations/overland'], ['get', '/hub/lifelog/observations'], ['get', '/hub/places/'], ['post', '/hub/mcp'], ['post', '/hub/signals'], ['put', '/hub/upload'], ['get', '/admin/api/lifelog/sources'], ['get', '/live/data']];
        for (const [method, url] of tries) {
            keyLimits.reset();
            const res = await request(app)[method](url).set('Authorization', `Bearer ${key.token}`).set('X-Requested-With', 'hub-admin').send(method === 'get' ? undefined : {});
            expect([url, res.status]).toEqual([url, url.startsWith('/hub/locations') ? 404 : 401]); // no such GET at all
            expect(res.text).not.toMatch(/12\.34|45\.67/);
        }
        expect(apiKeys.verify(conn(), key.token)).toBeNull();
    });
    test('one active token per source; a revoked one stops at once and locks nobody out', async () => {
        expect(() => locationKeys.create(conn(), { source: 'overland' })).toThrow('already');
        expect(() => locationKeys.create(conn(), { source: 'My Phone' })).toThrow('small letters');
        const old = key.token;
        locationKeys.revoke(conn(), key.id);
        for (let i = 0; i < 25; i += 1) await post({ points: [] }, '/hub/locations', old).expect(401);
        key = locationKeys.create(conn(), { source: 'overland' });
        await post({ points: [] }).expect(200);
        expect(JSON.stringify(locationKeys.list(conn()))).not.toContain(key.token);
    });
});

describe('our own format', () => {
    test('a point sent twice is stored once, with its fields', async () => {
        const p = point('10:00:00', { accuracy: 14.2, altitude: 101.26, speed: 1.23, course: 359.8, motion: 'Walking', wifi: ' Moss Net ', bssid: '3C:2:fb:1a:0:11', pressure: 101.3251, battery: 80 });
        expect((await post({ points: [p] })).body).toEqual({ received: 1, stored: 1, duplicates: 0, rejected: 0 });
        expect((await post({ points: [p, p] })).body).toEqual({ received: 2, stored: 0, duplicates: 2, rejected: 0 });
        expect(rows()).toEqual([{ source: 'overland', at: ms('10:00:00'), lat: 12.345678, lon: -45.678912, accuracy: 14, altitude: 101.3, speed: 1.2, course: 0, motion: 'walking', wifi: 'Moss Net', bssid: '3c:02:fb:1a:00:11', pressure: 101.325, place_hint: null, battery: 80, trip_mode: null, visit: 0, arrived_at: null, left_at: null }]);
    });
    test('another source keeps its own point of the same time', async () => {
        await post({ points: [point('10:00:00')] });
        await post({ points: [point('10:00:00')] }, '/hub/locations', locationKeys.create(conn(), { source: 'home-assistant' }).token);
        expect(rows().map((r) => r.source).sort()).toEqual(['home-assistant', 'overland']);
    });
    test('bad points are counted, the others stored', async () => {
        const far = new Date(Date.now() + 2 * 3600000).toISOString();
        const bad = [null, 'x', {}, point('10:00:00', { lat: 91 }), point('10:00:01', { lon: -181 }), point('10:00:02', { lat: '12' }), point('10:00:03', { lat: 0, lon: 0 }), point('10:00:04', { accuracy: -1 }),
            { ...point('10:00:05'), at: far }, { ...point('10:00:05'), at: '1970-01-01T00:00:00Z' }, { ...point('10:00:05'), at: `${DAY}T10:00:05` }];
        const res = await post({ points: [...bad, point('11:00:00', { speed: -1, course: -1, battery: 900, wifi: '', motion: [{}] })] });
        expect(res.body).toEqual({ received: bad.length + 1, stored: 1, duplicates: 0, rejected: bad.length });
        expect(rows()[0]).toMatchObject({ speed: null, course: null, battery: null, wifi: null, motion: null });
    });
    test('a body that is no batch is refused without quoting it', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        await post({ point: 1 }).expect(400);
        const res = await post('{"points":[{"lat":12.345678,').set('Content-Type', 'application/json');
        expect([res.status, res.text.includes('12.34')]).toEqual([400, false]);
        await post({ points: ['x'.repeat(2.1 * 1024 * 1024)] }).expect(413);
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });
});

describe('Overland', () => {
    const at = (t) => `${DAY}T${t}-0700`;
    test('a batch with a trip record, a log entry, a bad point and a visit', async () => {
        const batch = [
            feature({ timestamp: at('03:00:00'), altitude: 5, vertical_accuracy: -1, speed: 4, horizontal_accuracy: 30, motion: ['stationary', 'driving'], battery_level: 0.8, wifi: '', wifi_bssid: '', trip_mode: 'train' }),
            feature({ type: 'trip', mode: 'train', timestamp: at('03:01:00'), start: at('02:00:00'), end: at('03:01:00'), distance: 900 }),
            feature({ timestamp: at('03:02:00'), action: 'will_terminate' }),
            feature({ timestamp: at('03:03:00'), horizontal_accuracy: 5 }, [-200, 12]),
            null,
            feature({ timestamp: at('03:04:00'), action: 'visit', arrival_date: at('03:01:00'), departure_date: null, horizontal_accuracy: 20 }),
        ];
        for (let i = 0; i < 2; i += 1) {
            const res = await overland(batch, { current: feature({ timestamp: at('03:09:00') }), trip: { mode: 'train', distance: 1 } });
            expect([res.status, res.text]).toEqual([200, '{"result":"ok"}']);
        }
        expect(rows()).toHaveLength(2);
        expect(rows()[0]).toMatchObject({ at: ms('10:00:00'), lat: 12.345678, lon: -45.678912, accuracy: 30, altitude: null, motion: 'driving,stationary', battery: 80, wifi: null, bssid: null, trip_mode: 'train', visit: 0 });
        expect(rows()[1]).toMatchObject({ at: ms('10:04:00'), visit: 1, arrived_at: ms('10:01:00'), left_at: null });
    });
    test('a visit in the same second as a point is not lost', async () => {
        await overland([feature({ timestamp: at('03:00:00'), speed: 4 }), feature({ timestamp: at('03:00:00'), action: 'visit', arrival_date: at('02:57:00') })]);
        expect(rows()).toHaveLength(1);
        expect(rows()[0]).toMatchObject({ speed: 4, visit: 1, arrived_at: ms('09:57:00') });
    });
    test('1000 points of full size fit', async () => {
        const batch = Array.from({ length: 1000 }, (_, i) => feature({ timestamp: new Date(ms('10:00:00') + i * 1000).toISOString(), wifi: 'Moss Net', padding: 'x'.repeat(450) }));
        expect((await overland(batch)).body).toEqual({ result: 'ok' });
        expect(rows()).toHaveLength(1000);
    });
    test('a failed write stores nothing, does not answer ok and logs nothing of the point', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        conn().exec("CREATE TRIGGER t_fail BEFORE INSERT ON location_points WHEN NEW.battery = 7 BEGIN SELECT RAISE(ABORT, 'secret 12.345678'); END");
        const res = await overland([feature({ timestamp: at('03:00:00') }), feature({ timestamp: at('03:01:00'), battery_level: 0.07 })]);
        conn().exec('DROP TRIGGER t_fail');
        expect(res.status).toBe(503);
        expect(res.body.result).toBeUndefined();
        expect(rows()).toHaveLength(0);
        expect(JSON.stringify(log.mock.calls) + res.text).not.toMatch(/12\.34|secret/);
        log.mockRestore();
    });
});

test('a paused source is answered as usual and nothing is stored', async () => {
    locationKeys.setPaused(conn(), key.id, true);
    expect((await overland([feature({ timestamp: `${DAY}T10:00:00Z` })])).text).toBe('{"result":"ok"}');
    expect((await post({ points: [point('10:00:00')] })).body).toEqual({ received: 1, stored: 0, duplicates: 0, rejected: 0, paused: true });
    expect(rows()).toHaveLength(0);
    locationKeys.setPaused(conn(), key.id, false);
    expect((await post({ points: [point('10:00:00')] })).body.stored).toBe(1);
});

test('nothing of it reaches the activity log', async () => {
    await post({ points: [point('10:00:00', { wifi: 'Moss Net' })] });
    expect(JSON.stringify(conn().prepare('SELECT * FROM audit_log').all())).not.toMatch(/12\.34|Moss/);
});

test('forget takes the points of the range and the visits and trips that touch it, but not when limited to a lifelog source', async () => {
    const visit = (start, end) => Number(conn().prepare("INSERT INTO location_visits (start_at, end_at, lat, lon, created_at, updated_at) VALUES (?, ?, 1, 1, 'x', 'x')").run(ms(start), end && ms(end)).lastInsertRowid);
    await post({ points: [point('09:00:00'), point('10:30:00'), point('13:00:00')] });
    const early = visit('08:00:00', '09:30:00');
    const over = visit('09:45:00', '10:30:00');
    const late = visit('12:30:00', null);
    const trip = conn().prepare("INSERT INTO location_trips (from_visit_id, to_visit_id, start_at, end_at, mode, mode_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'walk', 'phone', 'x', 'x')");
    trip.run(early, over, ms('09:30:00'), ms('09:45:00'));
    trip.run(over, late, ms('11:00:00'), ms('12:30:00'));
    const range = { from: `${DAY}T10:00:00Z`, to: `${DAY}T12:00:00Z` };
    const left = () => ['points', 'visits', 'trips'].map((t) => conn().prepare(`SELECT COUNT(*) AS n FROM location_${t}`).get().n);

    expect(lifelog.forget(conn(), { ...range, source: 'overland', confirm: true }).counts).toMatchObject({ location_points: 0, location_visits: 0, location_trips: 0 });
    expect(left()).toEqual([3, 3, 2]);
    const counts = { location_points: 1, location_visits: 1, location_trips: 1 };
    expect(lifelog.forgetPreview(conn(), range).counts).toMatchObject(counts);
    expect(left()).toEqual([3, 3, 2]);
    const done = lifelog.forget(conn(), { ...range, confirm: true });
    expect(done.counts).toMatchObject(counts);
    expect(lifelog.forgetAuditDetail(done)).toMatchObject(counts);
    expect(left()).toEqual([2, 2, 1]);
    expect(conn().prepare('SELECT to_visit_id FROM location_trips').get().to_visit_id).toBeNull();
});

test('the admin makes, pauses and revokes a token; it is shown once and never logged', async () => {
    const login = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const admin = (method, url) => request(app)[method](`/admin/api${url}`).set('Cookie', cookie).set('X-Requested-With', 'hub-admin');
    expect((await admin('post', '/location-keys').send({ source: 'overland' })).status).toBe(409);
    const made = (await admin('post', '/location-keys').send({ source: 'home-assistant' })).body;
    expect((await post({ points: [point('10:00:00')] }, '/hub/locations', made.token)).body.stored).toBe(1);
    expect((await admin('patch', `/location-keys/${made.id}`).send({ paused: 'yes' })).status).toBe(400);
    expect((await admin('patch', `/location-keys/${made.id}`).send({ paused: true })).body.paused).toBe(true);
    const list = await admin('get', '/location-keys');
    expect(list.body.keys.map((k) => [k.source, k.paused])).toEqual([['overland', false], ['home-assistant', true]]);
    expect(JSON.stringify(list.body)).not.toMatch(/token|key_hash/);
    expect((await admin('delete', `/location-keys/${made.id}`)).status).toBe(200);
    expect((await post({ points: [point('11:00:00')] }, '/hub/locations', made.token)).status).toBe(401);
    expect(JSON.stringify(conn().prepare('SELECT * FROM audit_log').all())).not.toContain(made.token);
});

describe('the personal data settings', () => {
    const signedIn = async () => {
        const login = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
        const cookie = login.headers['set-cookie'];
        return (method, url) => request(app)[method](`/admin/api${url}`).set('Cookie', cookie).set('X-Requested-With', 'hub-admin');
    };
    afterEach(() => { delete process.env.HUB_PUBLIC_URL; });

    test('needs a sign-in', async () => {
        const get = await request(app).get('/admin/api/locations/sources');
        const run = await request(app).post('/admin/api/locations/work-out').set('X-Requested-With', 'hub-admin').send({ date: DAY });
        expect([get.status, run.status]).toEqual([401, 401]);
    });

    test('says what each source sent, without positions or Wi-Fi', async () => {
        await post({ points: [point('10:00:00', { wifi: 'Invented Net', bssid: '02:00:00:00:00:01' }), point('10:30:00')] }).expect(200);
        const admin = await signedIn();
        const res = await admin('get', '/locations/sources').expect(200);
        const [over, ha] = res.body.sources;
        expect(over).toMatchObject({ source: 'overland', key: { id: key.id, paused: false }, last_point_at: `${DAY}T10:30:00.000Z`, total: 2 });
        expect(ha).toMatchObject({ source: 'home-assistant', key: null, last_point_at: null, today: 0, total: 0 });
        expect(res.body).toMatchObject({ points: 2, first_date: DAY, overland_url: null });
        expect(res.text).not.toMatch(/12\.34|45\.67|Invented Net|02:00:00|key_hash|loc_/);
        process.env.HUB_PUBLIC_URL = 'https://hub.example.test/';
        expect((await admin('get', '/locations/sources')).body.overland_url).toBe('https://hub.example.test/hub/locations/overland');
        process.env.HUB_PUBLIC_URL = 'http://hub.example.test';
        expect((await admin('get', '/locations/sources')).body.overland_url).toBeNull();
    });

    test('works a day out again and notes only the date', async () => {
        await post({ points: [point('10:00:00', { wifi: 'Invented Net' }), point('10:30:00', { wifi: 'Invented Net' })] }).expect(200);
        const admin = await signedIn();
        const res = await admin('post', '/locations/work-out').send({ date: DAY }).expect(200);
        expect(Object.keys(res.body).sort()).toEqual(['date', 'removed', 'trips', 'visits']);
        expect(res.text).not.toMatch(/12\.34|45\.67|Invented Net/);
        const row = conn().prepare("SELECT detail FROM audit_log WHERE action = 'location_day_worked_out'").get();
        expect(JSON.parse(row.detail)).toEqual({ date: DAY });
        for (const date of [undefined, 'today', '2026-02-31', '2999-01-01']) expect((await admin('post', '/locations/work-out').send({ date })).status).toBe(400);
    });
});

describe('the day on the map', () => {
    const locationDays = require('../services/locationDays');
    const signedIn = async () => {
        const login = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
        const cookie = login.headers['set-cookie'];
        return (method, url) => request(app)[method](`/admin/api${url}`).set('Cookie', cookie).set('X-Requested-With', 'hub-admin');
    };
    const START = ms('15:00:00');
    const MINUTE = 60 * 1000;
    // Half an hour at one spot, a drive of 20 minutes with a bend, half an hour at another
    const drive = (every = 2000) => {
        const at = (t, lat, lon, speed, motion) => ({ at: new Date(t).toISOString(), lat, lon, speed, motion });
        const out = [];
        for (let m = 0; m <= 30; m += 5) out.push(at(START + m * MINUTE, 12.3, -45.6, 0, 'stationary'));
        const way = 20 * MINUTE;
        for (let t = every; t < way; t += every) {
            const f = t / way;
            out.push(at(START + 30 * MINUTE + t, 12.3 + Math.min(f, 0.5) * 0.2, -45.6 + Math.max(0, f - 0.5) * 0.2 + Math.sin(t) * 0.00002, 18, 'driving'));
        }
        for (let m = 50; m <= 80; m += 5) out.push(at(START + m * MINUTE, 12.4, -45.5, 0, 'stationary'));
        return out;
    };
    const send = async (points) => {
        await post({ points }).expect(200);
        locationDays.workOut(conn(), START, START + 90 * MINUTE, START + 100 * MINUTE);
    };

    test('needs a sign-in, and a real date', async () => {
        const get = await request(app).get(`/admin/api/locations/day?date=${DAY}`);
        const set = await request(app).post('/admin/api/locations/trips/1/mode').set('X-Requested-With', 'hub-admin').send({ mode: 'train' });
        const week = await request(app).get(`/admin/api/locations/week?date=${DAY}`);
        expect([get.status, set.status, week.status]).toEqual([401, 401, 401]);
        const admin = await signedIn();
        for (const date of ['', 'today', '2026-02-31']) expect((await admin('get', `/locations/day?date=${date}`)).status).toBe(400);
        expect((await admin('get', '/locations/week?date=2026-02-31')).status).toBe(400);
        const today = await admin('get', '/locations/day').expect(200);
        expect(today.body).toMatchObject({ date: today.body.today, visits: [], trips: [] });
    });

    test('says where each stay was and the way between them, thinned', async () => {
        const points = drive();
        await send(points);
        const res = await (await signedIn())('get', `/locations/day?date=${DAY}`).expect(200);
        expect(res.headers['cache-control']).toBe('no-store');
        const { visits, trips: [trip, ...others] } = res.body;
        expect(others).toEqual([]);
        expect(visits.map((v) => [v.name, v.lat, v.lon, v.spot.ask])).toEqual([[null, 12.3, -45.6, false], [null, 12.4, -45.5, false]]);
        expect(trip).toMatchObject({ mode: 'drive', exact: true, airports: null });
        expect(trip.line.length).toBeGreaterThan(2);
        expect(trip.line.length).toBeLessThan(points.length / 5);
        expect(trip.line.some(([lon, lat]) => Math.abs(lat - 12.4) < 0.001 && Math.abs(lon + 45.6) < 0.001)).toBe(true); // the bend is still there
        const times = trip.line.map((p) => p[2]);
        expect(times).toEqual([...times].sort((a, b) => a - b));
        expect([times[0], times[times.length - 1]]).toEqual([trip.start_at, trip.end_at]);
    });

    test('a few far points are no route', async () => {
        await send(drive(9 * MINUTE));
        const { trips } = (await (await signedIn())('get', `/locations/day?date=${DAY}`)).body;
        expect(trips).toEqual([expect.objectContaining({ mode: 'drive', exact: false })]);
    });

    test('a name just given shows before the day is worked out again', async () => {
        await send(drive());
        const admin = await signedIn();
        const read = async () => (await admin('get', `/locations/day?date=${DAY}`)).body.visits[0];
        const { ask, ...circle } = (await read()).spot;
        const made = await admin('post', '/locations/spots/save').send({ ...circle, label: 'Moss Hall', kind: 'other' }).expect(201);
        expect(await read()).toMatchObject({ place_id: made.body.id, name: 'Moss Hall', place_kind: 'other', spot: null });
        conn().prepare('DELETE FROM places WHERE id = ?').run(made.body.id);
    });

    test('a flight has its two airports', async () => {
        const [a, b] = conn().prepare('SELECT iata, name, lat, lon FROM airports WHERE lat IS NOT NULL AND lon IS NOT NULL ORDER BY iata LIMIT 2').all();
        const now = new Date().toISOString();
        const flight = conn().prepare("SELECT name FROM pragma_table_info('flights') WHERE \"notnull\" = 1 AND dflt_value IS NULL AND pk = 0").all().map((c) => c.name);
        const values = { origin_iata: a.iata, dest_iata: b.iata, sched_dep: `${DAY}T15:00:00.000Z`, airline_iata: 'ZZ', flight_number: '1' };
        const id = Number(conn().prepare(`INSERT INTO flights (${flight.join(', ')}) VALUES (${flight.map(() => '?').join(', ')})`).run(flight.map((c) => values[c] ?? now)).lastInsertRowid);
        conn().prepare("INSERT INTO location_trips (start_at, end_at, mode, mode_by, flight_id, created_at, updated_at) VALUES (?, ?, 'flight', 'flight', ?, ?, ?)").run(START, START + 90 * MINUTE, id, now, now);
        const admin = await signedIn();
        const [trip] = (await admin('get', `/locations/day?date=${DAY}`)).body.trips;
        expect(trip).toMatchObject({ mode: 'flight', line: [], airports: { from: a, to: b } });
        await admin('post', `/locations/trips/${trip.id}/mode`).send({ mode: 'train' }).expect(409);
        conn().prepare('DELETE FROM flights WHERE id = ?').run(id);
    });

    test('the answer how he went stays when the day is worked out again, and is noted without positions', async () => {
        await send(drive());
        const admin = await signedIn();
        const { id } = conn().prepare('SELECT id FROM location_trips').get();
        conn().prepare('UPDATE location_trips SET ask = 1').run();
        for (const mode of [undefined, 'flight', 'rocket']) await admin('post', `/locations/trips/${id}/mode`).send({ mode }).expect(400);
        await admin('post', '/locations/trips/999999/mode').send({ mode: 'train' }).expect(404);
        expect((await admin('post', `/locations/trips/${id}/mode`).send({ mode: 'train' }).expect(200)).body).toEqual({ id, mode: 'train' });
        locationDays.workOut(conn(), START, START + 90 * MINUTE, START + 100 * MINUTE);
        const { trips } = (await admin('get', `/locations/day?date=${DAY}`)).body;
        expect(trips).toEqual([expect.objectContaining({ id, mode: 'train', mode_by: 'atit', ask: 0 })]);
        const noted = conn().prepare("SELECT detail FROM audit_log WHERE action = 'location_trip_answered'").all();
        expect(noted.map((r) => JSON.parse(r.detail))).toEqual([{ id, mode: 'train' }]);
        // Changed again, and taken back: the phone's word counts again
        await admin('post', `/locations/trips/${id}/mode`).send({ mode: 'bus' }).expect(200);
        for (const expected of [{ mode: 'drive' }, { mode: 'drive' }]) {
            await admin('post', `/locations/trips/${id}/mode`).send({ mode: 'auto' }).expect(200);
            const day = (await admin('get', `/locations/day?date=${DAY}`)).body;
            expect(day.trips).toEqual([expect.objectContaining({ ...expected, mode_by: 'phone' })]);
            expect(day.visits).toHaveLength(2);
        }
    });

    describe('the week', () => {
        // Chicago, UTC-6: Monday 9 to Sunday 15 November
        const at = (iso) => Date.parse(iso);
        const HOUR = 60 * MINUTE;
        const stay = (from, to, lat, lon, place = null) => {
            const now = new Date().toISOString();
            const more = conn().prepare("SELECT name, type FROM pragma_table_info('location_visits') WHERE \"notnull\" = 1 AND dflt_value IS NULL AND pk = 0").all();
            const row = { ...Object.fromEntries(more.map((c) => [c.name, c.type === 'TEXT' ? now : 0])), how: 'reports', start_at: at(from), end_at: at(to), lat, lon, place_id: place };
            conn().prepare(`INSERT INTO location_visits (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((k) => `@${k}`).join(', ')})`).run(row);
        };
        const read = async (date = DAY) => (await (await signedIn())('get', `/locations/week?date=${date}`).expect(200)).body;

        test('a stay over midnight is on both days and one visit', async () => {
            const now = new Date().toISOString();
            const id = Number(conn().prepare("INSERT INTO places (label, kind, created_at, updated_at, updated_by) VALUES ('Moss Hall', 'home', ?, ?, 'test')").run(now, now).lastInsertRowid);
            stay('2026-11-11T04:00:00Z', '2026-11-11T14:00:00Z', 12.3, -45.6, id);
            const week = await read('2026-11-15');
            expect(week).toMatchObject({ from: '2026-11-09', to: '2026-11-15', totals: { places: 1, steps: null, driven_m: null } });
            expect(week.days.map((d) => d.segments.filter((s) => s.type === 'place').map((s) => (s.end_at - s.start_at) / HOUR))).toEqual([[], [2], [8], [], [], [], []]);
            expect(week.days[1].end_at).toBe(at('2026-11-11T06:00:00Z'));
            expect(week.places).toEqual([expect.objectContaining({ place_id: id, name: 'Moss Hall', ms: 10 * HOUR, visits: 1, lat: 12.3, lon: -45.6, spot: null })]);
            conn().prepare('DELETE FROM location_visits').run();
            conn().prepare('DELETE FROM places WHERE id = ?').run(id);
        });

        test('stays close together without a name are one spot, a far one is another', async () => {
            stay('2026-11-10T18:00:00Z', '2026-11-10T19:00:00Z', 12.3, -45.6);
            stay('2026-11-12T18:00:00Z', '2026-11-12T19:00:00Z', 12.3009, -45.6); // 100 m
            stay('2026-11-13T18:00:00Z', '2026-11-13T18:30:00Z', 12.31, -45.6);
            const week = await read();
            expect(week.places.map((p) => [p.type, p.visits, p.ms / HOUR, p.spot.ask])).toEqual([['unnamed', 2, 2, true], ['unnamed', 1, 0.5, false]]);
            expect(week.days.flatMap((d) => d.segments).filter((s) => s.key === week.places[0].key)).toHaveLength(2);
        });

        test('steps of each day, and the distance driven', async () => {
            conn().prepare("INSERT INTO health_hours (at, measure, value, source) VALUES (?, 'steps', 400, 'watch'), (?, 'steps', 250, 'watch'), (?, 'steps', 90, 'watch')")
                .run(at('2026-11-10T15:00:00Z'), at('2026-11-11T05:00:00Z'), at('2026-11-11T06:00:00Z')); // 11 pm is still Tuesday
            await send(drive());
            const week = await read();
            expect(week.days.map((d) => d.steps)).toEqual([null, 650, 90, null, null, null, null]);
            expect(week.totals.steps).toBe(740);
            expect(week.totals.driven_m).toBe(conn().prepare('SELECT distance FROM location_trips').get().distance);
            expect(week.days[1].segments.filter((s) => s.type === 'trip')).toEqual([expect.objectContaining({ mode: 'drive' })]);
            conn().prepare('DELETE FROM health_hours').run();
        });
    });
});
