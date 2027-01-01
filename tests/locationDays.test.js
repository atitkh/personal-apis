process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'location-days-admin-key-0123456789abcdef';

// Visits and trips worked out from points. Every position is invented, in the middle of an ocean.
require('../app');
const db = require('../db');
const days = require('../services/locationDays');
const locations = require('../services/locations');

const conn = () => db.get();
const DAY = '2026-11-10';
const ms = (t, day = DAY) => Date.parse(`${day}T${t}:00Z`);
const hm = (v) => (v === null ? null : new Date(v).toISOString().slice(11, 16));
const MIN = 60000;
const NOW = ms('00:00', '2026-11-20');

// East of a spot in the ocean, in metres
const LAT = -40;
const at = (x, y = 0) => ({ lat: LAT + y / 111195, lon: -120 + x / (111195 * Math.cos((LAT * Math.PI) / 180)) });
const point = (t, x, more = {}) => ({ source: 'overland', at: typeof t === 'number' ? t : ms(t), ...at(x), accuracy: 10, altitude: null, speed: null, course: null, motion: null, wifi: null, bssid: null, pressure: null, battery: null, trip_mode: null, visit: 0, arrived_at: null, left_at: null, ...more });
const other = (t, x, more) => point(t, x, { source: 'home-assistant', ...more });
const still = (from, to, x, more = {}, step = 60) => {
    const out = [];
    for (let t = ms(from); t <= ms(to); t += step * MIN) out.push(point(t, x, { motion: 'stationary', speed: 0, ...more }));
    return out;
};
// A point every 30 seconds from x0 to x1
const move = (from, to, x0, x1, motion, more = {}) => {
    const [a, b] = [ms(from), ms(to)];
    const out = [];
    for (let t = a; t <= b; t += MIN / 2) out.push(point(t, x0 + ((x1 - x0) * (t - a)) / (b - a), { motion, speed: Math.abs(x1 - x0) / ((b - a) / 1000), ...more }));
    return out;
};
const work = (points, more = {}) => days.fromPoints({ points, now: NOW, ...more });
const stays = (r) => r.visits.map((v) => [hm(v.start_at), hm(v.end_at), v.how]);
const ways = (r) => r.trips.map((t) => [hm(t.start_at), hm(t.end_at), t.mode]);
const near = (value, expected, by) => expect(Math.abs(value - expected)).toBeLessThanOrEqual(by);

const drive = [...still('08:00', '10:00', 0), ...move('10:01', '10:21', 0, 18000, 'driving'), ...still('10:22', '13:22', 18000)];

describe('a forgotten time', () => {
    const wipe = () => conn().exec('DELETE FROM location_forgotten; DELETE FROM location_trips; DELETE FROM location_visits; DELETE FROM location_points;');
    beforeEach(() => { jest.useFakeTimers(); wipe(); });
    afterEach(() => { jest.runOnlyPendingTimers(); jest.useRealTimers(); wipe(); }); // storing leaves a timer behind
    const send = (list) => locations.store(conn(), { source: 'overland', paused: false }, list.map((p) => ({ ...p, at: new Date(p.at).toISOString() })), NOW);
    const forget = (from, to, now = NOW) => locations.forgetRange(conn(), new Date(ms(from)).toISOString(), new Date(ms(to)).toISOString(), now);
    const spans = () => conn().prepare('SELECT * FROM location_visits ORDER BY start_at').all().map((v) => [hm(v.start_at), hm(v.end_at)]);
    test('no stay leads across it, and what is sent again stays out', () => {
        const home = still('08:00', '14:00', 0, {}, 15);
        send(home);
        days.workOut(conn(), ms('08:00'), ms('14:00'), NOW);
        expect(spans()).toEqual([['08:00', '14:00']]);
        forget('10:00', '11:00');
        expect(spans()).toEqual([['08:00', '10:00'], ['11:00', '14:00']]);
        const again = send(home);
        expect([again.stored, again.rejected]).toEqual([0, 5]);
        days.workOut(conn(), ms('08:00'), ms('14:00'), NOW);
        expect(spans()).toEqual([['08:00', '10:00'], ['11:00', '14:00']]);
        expect(days.dayOf(conn(), DAY, NOW).gaps.some((g) => g.start_at === ms('10:00') && g.end_at === ms('11:00'))).toBe(true);
    });
    test('no trip touches it, and a day picked before its end does not refuse the rest', () => {
        send(drive);
        days.workOut(conn(), ms('08:00'), ms('13:22'), NOW);
        forget('10:10', '10:12');
        expect(conn().prepare('SELECT COUNT(*) AS n FROM location_trips WHERE start_at < ? AND end_at > ?').get(ms('10:12'), ms('10:10')).n).toBe(0);
        forget('00:00', '23:59', ms('12:00'));
        expect(send([point('12:30', 0), point('11:30', 0)])).toMatchObject({ stored: 1, rejected: 1 });
    });
});

describe('stays and ways', () => {
    describe('bike and drive in turns', () => {
        // Parts in a row: [minutes, km/h, what the phone says]
        const ride = (...parts) => {
            let [t, x] = [ms('10:01'), 0];
            const out = [...still('08:00', '10:00', 0)];
            for (const [min, kmh, motion] of parts) for (let i = 0; i < min * 2; i += 1) { t += MIN / 2; x += kmh / 0.12; out.push(point(t, x, { motion, speed: kmh / 3.6 })); }
            for (let i = 1; i < 30; i += 1) out.push(point(t + i * 5 * MIN, x, { motion: 'stationary', speed: 0 }));
            return work(out).trips.map((w) => w.mode);
        };
        test('slow traffic that the phone takes for a bike is one drive', () => {
            expect(ride([5, 12, 'cycling'], [15, 28, 'driving'], [8, 15, 'cycling'], [6, 24, 'driving'])).toEqual(['drive']);
            expect(ride([12, 15, 'cycling'], [8, 40, 'driving'])).toEqual(['drive']); // also when the phone said bike longer
        });
        test('a bike ride with a stretch taken for a drive stays a bike ride, a short wait does not cut it', () => {
            expect(ride([14, 16, 'cycling'], [4, 22, 'driving'], [10, 16, 'cycling'])).toEqual(['bike']);
            expect(ride([10, 25, 'driving'], [2, 0, null], [5, 12, 'cycling'])).toEqual(['drive']);
        });
        test('from the bike into a car: with a walk or a longer stop between them they are two', () => {
            expect(ride([10, 16, 'cycling'], [4, 4, 'walking'], [12, 45, 'driving'])).toEqual(['bike', 'walk', 'drive']);
            expect(ride([10, 16, 'cycling'], [5, 0, null], [12, 45, 'driving'])).toEqual(['bike', 'drive']);
            expect(ride([20, 45, 'driving'], [40, 16, 'cycling'], [20, 45, 'driving'])).toEqual(['drive', 'bike', 'drive']); // both for long
        });
        test('a mode set on the phone is never changed', () => {
            const r = work([...still('08:00', '10:00', 0), ...move('10:01', '10:11', 0, 3000, 'cycling', { trip_mode: 'bicycle' }), ...move('10:12', '10:32', 3300, 15000, 'driving'), ...still('10:40', '13:22', 15000)]);
            expect(r.trips.map((w) => w.mode)).toEqual(['bike', 'drive']);
        });
    });
    test('a drive between two stays', () => {
        const r = work(drive);
        expect(stays(r)).toEqual([['08:00', '10:01', 'reports'], ['10:21', '13:22', 'reports']].map(([a, b, c]) => [expect.stringMatching(a.slice(0, 3)), expect.stringMatching(b.slice(0, 3)), c]));
        expect(r.trips).toHaveLength(1);
        expect(r.trips[0]).toMatchObject({ mode: 'drive', mode_by: 'phone', ask: 0, top_speed: 15 });
        near(r.trips[0].distance, 18000, 300);
        near(r.trips[0].start_at, ms('10:01'), 2 * MIN);
        near(r.trips[0].end_at, ms('10:21'), 2 * MIN);
        expect([r.trips[0].from, r.trips[0].to]).toEqual(r.visits);
    });
    test('a night on the same Wi-Fi is one stay with a position only at its start; another Wi-Fi ends it', () => {
        const wifi = (t, bssid) => other(ms(t), 30, { accuracy: 1000, bssid });
        const night = ['01:00', '03:30', '06:00', '08:30'].map((t) => wifi(t, 'aa:aa:aa:aa:aa:aa'));
        const r = work([other('00:00', 0, { bssid: 'aa:aa:aa:aa:aa:aa' }), ...night, wifi('09:30', 'bb:bb:bb:bb:bb:bb')]);
        expect(stays(r)).toEqual([['00:00', '08:30', 'wifi']]);
        // Overland knows better
        expect(work([...drive, wifi('10:11', 'aa:aa:aa:aa:aa:aa')]).trips).toHaveLength(1);
    });
    test('walk, then drive: two trips; a red light and a wrong guess of a minute split nothing', () => {
        const ride = move('10:10', '10:40', 800, 24800, 'driving');
        ride[20].motion = 'driving,stationary';
        ride[30].motion = 'walking';
        ride[31].motion = 'cycling';
        const r = work([...still('08:00', '09:55', 0, {}, 5), ...move('10:00', '10:09', 0, 800, 'walking'), ...ride, ...still('10:41', '12:41', 24800, {}, 10)]);
        expect(r.trips.map((t) => t.mode)).toEqual(['walk', 'drive']);
        near(r.trips[1].start_at, ms('10:10'), 2 * MIN);
        expect([r.trips[0].from, r.trips[0].to, r.trips[1].from, r.trips[1].to]).toEqual([r.visits[0], null, null, r.visits[1]]);
    });
    test('Overland is silent while still: he left shortly before it woke up', () => {
        const r = work([...still('08:00', '10:00', 0), ...move('10:50', '11:10', 300, 18300, 'driving'), ...still('11:11', '13:11', 18300)]);
        near(r.visits[0].end_at, ms('10:50'), 2 * MIN);
        expect(r.trips).toHaveLength(1);
        near(r.trips[0].end_at - r.trips[0].start_at, 20 * MIN, 3 * MIN);
    });
    test('far apart reports with a long time between: unknown, no trip', () => {
        const r = work([other('08:00', 0), other('09:00', 0), other('11:30', 30000), other('12:30', 30000)]);
        expect(stays(r)).toEqual([['08:00', '09:00', 'reports'], ['11:30', '12:30', 'reports']]);
        expect(r.trips).toEqual([]);
    });
    test('far apart reports with no time to spare: a trip, its mode only when the phone says it', () => {
        const pts = (motion) => [other('08:00', 0), other('09:00', 0), other('09:30', 25000, { motion }), other('10:30', 25000)];
        expect(ways(work(pts('unknown')))).toEqual([['09:00', '09:30', 'unknown']]);
        expect(ways(work(pts('automotive')))).toEqual([['09:00', '09:30', 'drive']]);
        expect(ways(work(pts('walking')))).toEqual([['09:00', '09:30', 'unknown']]); // 50 km/h is no walk
    });
    test('a stay next to a time that was forgotten is not filled up to it', () => {
        const around = [...still('08:00', '10:00', 0), ...still('13:00', '15:00', 0)];
        expect(stays(work(around))).toHaveLength(1);
        expect(stays(work(around, { forgotten: [{ start: ms('11:00'), end: ms('12:00') }] }))).toEqual([['08:00', '10:00', 'reports'], ['13:00', '15:00', 'reports']]);
        expect(stays(work([...still('08:00', '10:00', 0), ...still('12:00', '14:00', 0)]))).toHaveLength(1); // one lost point
    });
    test('a single drive-by report is passing through', () => {
        const r = work([other('08:00', 0), other('09:00', 0), other('10:10', 9000), other('11:20', 30000), other('12:20', 30000)]);
        expect(r.visits).toHaveLength(2);
        expect(r.trips).toEqual([]);
    });
    test('noise: bad accuracy, one jump and a jitter neither split a stay nor make a trip', () => {
        const pts = still('08:00', '12:00', 0, {}, 2).map((p, i) => ({ ...p, ...at((i % 5) * 12, (i % 3) * 15) }));
        pts.push(point(ms('09:01'), 5000, { accuracy: 3000 }), point(ms('10:01'), 900), point(ms('10:05') + 1000, 1500));
        const r = work(pts);
        expect(stays(r)).toEqual([['08:00', '12:00', 'reports']]);
        expect(r.trips).toEqual([]);
        expect(r.visits[0].spread).toBeLessThan(60);
        const hourly = still('08:00', '12:00', 0);
        hourly[2] = { ...hourly[2], ...at(2500) };
        expect(work(hourly).visits).toHaveLength(1);
    });
    test('out and back without a stop is a trip from and to the same place', () => {
        const r = work([...still('08:00', '10:00', 0, {}, 5), ...move('10:01', '10:15', 0, 1100, 'walking'), ...move('10:16', '10:30', 1100, 0, 'walking'), ...still('10:31', '12:31', 0, {}, 5)]);
        expect(r.visits).toHaveLength(2);
        expect(r.trips.map((t) => t.mode)).toEqual(['walk']);
        near(r.trips[0].distance, 2200, 250);
    });
    test('an arrival reported while he was still on the road close by does not put him there and back', () => {
        const road = move('10:01', '10:21', 0, 6000, 'driving'); // 150 m a step
        const r = work([...still('08:00', '10:00', 0), ...road, ...still('10:22', '11:52', 6000, {}, 5), point('10:25', 6000, { visit: 1, arrived_at: ms('10:20') + 25000 })]);
        expect(ways(r)).toEqual([['10:00', '10:21', 'drive']]);
        const { points } = days.usable([...road, point('10:25', 6000, { visit: 1, arrived_at: ms('10:20') + 25000 })]);
        const xs = points.map((p) => p.lon);
        expect(xs).toEqual([...xs].sort((a, b) => a - b));
    });
    test('a visit the phone reports itself, sent late from elsewhere, may be short', () => {
        const road = [...move('10:00', '10:20', 0, 15000, 'driving'), ...move('10:32', '10:50', 15000, 30000, 'driving')];
        const r = work([...road, point('10:36', 15000, { visit: 1, arrived_at: ms('10:19'), left_at: ms('10:33') })]);
        expect(r.visits.map((v) => v.how)).toEqual(['reported']);
        near(r.visits[0].start_at, ms('10:20'), MIN);
        near(r.visits[0].end_at, ms('10:32'), MIN);
        expect(ways(r).map((w) => w[2])).toEqual(['drive', 'drive']);
    });
    test('one position and the same Wi-Fi for 20 minutes is a stay', () => {
        const ap = { bssid: '3c:02:fb:1a:00:11', wifi: 'Moss Net' };
        const r = work([other('09:00', 0, ap), other('09:30', 600, { ...ap, accuracy: 900 })]);
        expect(stays(r)).toEqual([['09:00', '09:30', 'wifi']]);
        expect(work([other('09:00', 0, ap), other('09:30', 600, { accuracy: 900 })]).visits).toEqual([]);
    });
    test('two sources at once: Overland leads, the other fills its gap', () => {
        const both = [...drive, other('08:30', 60), other('10:05', 0, { motion: 'stationary' }), other('10:12', 2000), other('12:00', 18060)];
        expect(work(both)).toEqual(work(drive));
        const gap = [...still('08:00', '10:00', 0), other('11:30', 40), other('13:00', 40), ...still('14:30', '16:30', 0)];
        expect(work(gap).visits).toHaveLength(1);
    });
    test('a long gap with the same spot before and after is one stay, unless something shows him away', () => {
        const night = (...more) => work([...still('08:00', '09:00', 0), ...more, ...still('19:00', '20:00', 30)]).visits.length;
        expect(night()).toBe(1);
        expect(night(other('12:00', 900, { accuracy: 1000 }))).toBe(1);
        expect(night(other('12:00', 4000, { accuracy: 1000 }))).toBe(2);
        expect(night(other('12:00', 4000))).toBe(2);
        expect(work([...still('00:00', '01:00', 0), ...still('14:00', '15:00', 0)]).visits).toHaveLength(2); // too long without a word
    });
    test('still there, still on the way', () => {
        const open = work(still('08:00', '10:00', 0), { now: ms('10:30') });
        expect(stays(open)).toEqual([['08:00', null, 'reports']]);
        const riding = work([...still('08:00', '10:00', 0), ...move('10:01', '10:15', 0, 12000, 'driving')], { now: ms('10:16') });
        expect([riding.visits[0].end_at === null, riding.trips[0].end_at]).toEqual([false, null]);
        expect(work(still('08:00', '10:00', 0)).visits[0].end_at).toBe(ms('10:00'));
    });
});

describe('ways of moving', () => {
    const ride = (more) => work([...still('08:00', '09:59', 0, {}, 7), ...move('10:00', '10:40', 0, 60000, 'driving', more), ...still('10:41', '12:41', 60000, {}, 5)]);
    test('the mode set on the phone wins', () => {
        for (const [word, mode] of [['tram', 'train'], ['metro', 'train'], ['taxi', 'drive'], ['bus', 'bus'], ['kayak', 'unknown']]) {
            expect(ride({ trip_mode: word }).trips.map((t) => [t.mode, t.mode_by, t.ask])).toEqual([[mode, 'phone', 0]]);
        }
    });
    test('a steady drive is not asked about, one that a car cannot do is', () => {
        expect(ride().trips[0]).toMatchObject({ mode: 'drive', ask: 0 });
        expect(ride({ speed: 70 }).trips[0]).toMatchObject({ mode: 'drive', ask: 1 });
    });
    test('fast, with a walk on both sides and no saved place at either end: ask', () => {
        const pts = [...still('08:00', '09:45', 0, {}, 5), ...move('09:46', '09:59', 0, 900, 'walking'), ...move('10:00', '10:40', 900, 60900, 'driving'), ...move('10:41', '10:53', 60900, 61800, 'walking'), ...still('10:54', '12:54', 61800, {}, 5)];
        expect(work(pts).trips.map((t) => [t.mode, t.ask])).toEqual([['walk', 0], ['drive', 1], ['walk', 0]]);
        const rules = [{ id: 1, place_id: 1, ...at(900), radius_m: 300, exclude: 0, priority: 0 }];
        expect(work(pts, { rules }).trips.map((t) => t.ask)).toEqual([0, 0, 0]);
    });
});

describe('names and flights', () => {
    const rule = (id, place_id, x, radius_m, more) => ({ id, place_id, ...at(x), radius_m, exclude: 0, priority: 0, ...more });
    const airports = [{ iata: 'QQA', ...at(0) }, { iata: 'QQB', ...at(900000) }];
    test('the smaller circle, an exclude rule, an airport only when near', () => {
        const pts = still('08:00', '10:00', 1500);
        const name = (rules) => { const v = work(pts, { rules, airports }).visits[0]; return [v.place_id, v.airport_iata]; };
        expect(name([rule(1, 1, 1500, 900), rule(2, 2, 1500, 100)])).toEqual([2, null]);
        expect(name([rule(1, 1, 1500, 900), rule(2, 2, 1500, 100), rule(3, 2, 1500, 50, { exclude: 1 })])).toEqual([1, null]);
        expect(name([])).toEqual([null, 'QQA']);
        expect(work(still('08:00', '10:00', 4000), { airports }).visits[0].airport_iata).toBeNull();
    });
    test('an access point names a stay after two visits of one place', () => {
        const bssid = '3c:02:fb:1a:00:11';
        const pts = still('08:00', '10:00', 700, { bssid });
        const seen = (...list) => list.map(([visit_id, place_id]) => ({ bssid, visit_id, place_id }));
        const name = (sightings) => work(pts, { sightings }).visits[0].place_id;
        expect(name(seen([1, 5]))).toBeNull();
        expect(name(seen([1, 5], [2, 5]))).toBe(5);
        expect(name(seen([1, 5], [2, 5], [3, 6], [4, 6]))).toBeNull();
    });
    test('airport, flight, airport: the air is no stay, the terminal is one stay', () => {
        const flights = [{ id: 9, origin_iata: 'QQA', dest_iata: 'QQB', start: ms('12:00'), end: ms('14:00'), distance_km: 900 }];
        const pts = [...still('10:00', '10:30', 3000, {}, 10), ...still('10:45', '11:45', 3900, {}, 10), ...move('12:20', '12:50', 200000, 400000, 'driving'), ...still('12:55', '13:25', 450000, {}, 10), ...still('14:05', '14:35', 902500, {}, 10)];
        const r = work(pts, { airports, flights });
        expect(r.visits.map((v) => [hm(v.start_at), hm(v.end_at), v.airport_iata])).toEqual([['10:00', '12:00', 'QQA'], ['14:00', '14:35', 'QQB']]);
        expect(r.trips).toEqual([expect.objectContaining({ mode: 'flight', mode_by: 'flight', flight_id: 9, start_at: ms('12:00'), end_at: ms('14:00'), distance: 900000, from: r.visits[0], to: r.visits[1] })]);
        // One report at the airport is enough with a flight; still there after it landed means he did not take it
        expect(work([other('11:00', 2500)], { airports, flights }).visits).toMatchObject([{ airport_iata: 'QQA', how: 'flight' }]);
        expect(work(still('11:00', '15:00', 2500), { airports, flights }).trips).toEqual([]);
    });
});

describe('stored', () => {
    const put = (points) => { for (const p of points) conn().prepare(`INSERT INTO location_points (${Object.keys(p).join(', ')}) VALUES (${Object.keys(p).map((k) => `@${k}`).join(', ')})`).run(p); };
    const all = (table) => conn().prepare(`SELECT * FROM location_${table} ORDER BY start_at`).all();
    const run = (from = '00:00', to = '23:59', now = NOW) => days.workOut(conn(), ms(from), ms(to), now);
    const newPlace = (x) => {
        const id = Number(conn().prepare("INSERT INTO places (label, kind, created_at, updated_at, updated_by) VALUES ('Fern house', 'home', 'x', 'x', 'seed')").run().lastInsertRowid);
        conn().prepare("INSERT INTO place_rules (place_id, type, lat, lon, radius_m, exclude, priority, created_at) VALUES (?, 'radius', ?, ?, 150, 0, 0, 'x')").run(id, at(x).lat, at(x).lon);
        return id;
    };
    beforeEach(() => conn().exec('DELETE FROM location_trips; DELETE FROM location_visits; DELETE FROM location_points; DELETE FROM flights; DELETE FROM trips; DELETE FROM place_rules; DELETE FROM places;'));

    test('worked out twice: nothing is written; a new name or a longer stay keeps the ids', () => {
        put(drive);
        expect(run()).toEqual({ visits: 2, trips: 1, removed: 0 });
        const before = [all('visits'), all('trips')];
        expect([before[1][0].from_visit_id, before[1][0].to_visit_id]).toEqual(before[0].map((v) => v.id));
        for (const [from, to] of [['00:00', '23:59'], ['10:05', '10:06'], ['12:00', '13:00']]) expect(run(from, to, NOW + MIN)).toEqual({ visits: 0, trips: 0, removed: 0 });
        expect([all('visits'), all('trips')]).toEqual(before);
        const place = newPlace(0);
        put(still('14:22', '16:22', 18000));
        run();
        expect(all('visits').map((v) => [v.id, v.place_id, hm(v.end_at)])).toEqual([[before[0][0].id, place, hm(before[0][0].end_at)], [before[0][1].id, null, '16:22']]);
        expect(all('trips').map((t) => t.id)).toEqual([before[1][0].id]);
    });
    test('a small window does not cut a stay of days', () => {
        put(still('00:00', '23:00', 0).flatMap((p) => [0, 1, 2, 3].map((d) => ({ ...p, at: p.at + d * 24 * 60 * MIN }))));
        run('05:00', '06:00');
        expect(all('visits').map((v) => [v.start_at, v.end_at])).toEqual([[ms('00:00'), ms('23:00', '2026-11-13')]]);
    });
    test('an open stay is closed when he leaves', () => {
        put(still('08:00', '10:00', 0));
        run('00:00', '10:30', ms('10:30'));
        const [open] = all('visits');
        expect(open.end_at).toBeNull();
        put([...move('10:31', '10:51', 0, 18000, 'driving'), ...still('10:52', '12:52', 18000)]);
        run('10:31', '13:00', ms('13:00'));
        expect(all('visits')[0].id).toBe(open.id);
        near(all('visits')[0].end_at, ms('10:31'), 2 * MIN);
        expect(all('trips')).toHaveLength(1);
    });
    test('the same points a batch at a time or all at once give the same rows, and ids stay', () => {
        const pts = [...drive, ...move('13:24', '13:40', 18000, 19200, 'walking'), ...still('13:41', '16:41', 19200)];
        const firstIds = new Map();
        for (let i = 0; i < pts.length; i += 7) {
            const batch = pts.slice(i, i + 7);
            const last = batch[batch.length - 1].at;
            put(batch);
            days.workOut(conn(), batch[0].at, last, last + MIN);
            for (const v of all('visits')) if (!firstIds.has(v.start_at)) firstIds.set(v.start_at, v.id);
        }
        const plain = (table) => all(table).map(({ id, from_visit_id: a, to_visit_id: b, created_at: c, updated_at: d, ...row }) => row);
        days.workOut(conn(), pts[0].at, NOW, NOW);
        const grown = [plain('visits'), plain('trips')];
        expect(all('visits').map((v) => v.id)).toEqual(all('visits').map((v) => firstIds.get(v.start_at)));
        conn().exec('DELETE FROM location_trips; DELETE FROM location_visits;');
        run();
        expect([plain('visits'), plain('trips')]).toEqual(grown);
        expect([grown[0].length, grown[1].map((t) => t.mode)]).toEqual([3, ['drive', 'walk']]);
    });
    test('an edited visit is kept and the others make room; an open one gets its end', () => {
        put(drive);
        run();
        const [a, b] = all('visits');
        conn().prepare('UPDATE location_visits SET edited = 1, start_at = ?, end_at = ? WHERE id = ?').run(ms('08:30'), ms('10:10'), a.id);
        const edited = all('visits')[0];
        run();
        expect(all('visits').find((v) => v.id === a.id)).toEqual(edited);
        expect(all('visits').map((v) => [hm(v.start_at), v.edited])).toEqual([['08:00', 0], ['08:30', 1], [hm(b.start_at), 0]]);
        expect(all('trips')[0]).toMatchObject({ start_at: ms('10:10'), from_visit_id: a.id, to_visit_id: b.id });
        conn().prepare('UPDATE location_visits SET start_at = ?, end_at = NULL WHERE id = ?').run(ms('08:00'), a.id);
        run();
        near(all('visits').find((v) => v.id === a.id).end_at, ms('10:01'), 2 * MIN);
        expect(all('visits')).toHaveLength(2);
    });
    test('an answer stays with its trip, also when the points no longer show it', () => {
        put(drive);
        run();
        const [t] = all('trips');
        conn().prepare("UPDATE location_trips SET mode = 'train', mode_by = 'atit' WHERE id = ?").run(t.id);
        expect(run().trips).toBe(0);
        conn().prepare('DELETE FROM location_points WHERE at > ? AND at < ?').run(ms('10:02'), ms('10:08'));
        run();
        expect(all('trips')).toEqual([expect.objectContaining({ id: t.id, mode: 'train', mode_by: 'atit', ask: 0 })]);
        conn().exec('DELETE FROM location_points');
        run();
        expect([all('visits').length, all('trips').map((x) => [x.id, x.mode])]).toEqual([0, [[t.id, 'train']]]);
    });
    test('a flight of the hub, and a day cut in the zone he was in', () => {
        const [from, to] = ['ORD', 'LHR'].map((iata) => conn().prepare('SELECT * FROM airports WHERE iata = ?').get(iata));
        const trip = Number(conn().prepare("INSERT INTO trips (title, start_date, end_date, created_at, updated_at, updated_by) VALUES ('Moss coast', '2026-11-10', '2026-11-14', 'x', 'x', 'seed')").run().lastInsertRowid);
        const flight = Number(conn().prepare(`INSERT INTO flights (trip_id, airline_iata, flight_number, origin_iata, dest_iata, sched_dep, sched_arr, actual_dep, actual_arr, dep_tz, arr_tz, dep_local_date, distance_km, created_at, updated_at, updated_by)
            VALUES (?, 'QQ', '1', 'ORD', 'LHR', '2026-11-10T22:00:00.000Z', '2026-11-11T06:00:00.000Z', '2026-11-10T22:30:00.000Z', '2026-11-11T06:20:00.000Z', ?, ?, '2026-11-10', 6350, 'x', 'x', 'seed')`).run(trip, from.tz, to.tz).lastInsertRowid);
        const spot = (t, day, a) => ({ ...other(ms(t, day), 0), lat: a.lat, lon: a.lon });
        put([spot('20:00', DAY, from), spot('21:00', DAY, from), spot('06:40', '2026-11-11', to), spot('08:00', '2026-11-11', to)]);
        days.workOut(conn(), ms('00:00'), ms('23:59', '2026-11-11'), NOW);
        expect(all('trips')).toEqual([expect.objectContaining({ mode: 'flight', flight_id: flight, start_at: ms('22:30'), end_at: ms('06:20', '2026-11-11'), distance: 6350000 })]);
        const day = days.dayOf(conn(), '2026-11-12', NOW);
        expect([day.tz, day.start_at]).toEqual(['Europe/London', ms('00:00', '2026-11-12')]);
        const left = days.dayOf(conn(), DAY, NOW);
        expect([left.tz, left.start_at]).toEqual(['America/Chicago', ms('06:00')]);
        expect(left.visits.map((v) => v.name)).toEqual([from.name]);
        expect(left.trips).toHaveLength(1);
        expect(days.dayOf(conn(), '2026-11-11', NOW).trips.map((t) => t.id)).toEqual([left.trips[0].id]); // over midnight: on both days
    });
    test('a day has names, unknown gaps up to now, and no position', () => {
        newPlace(0);
        put([...still('14:00', '16:00', 0), ...still('19:00', '20:00', 30000)]);
        run('00:00', '20:30', ms('20:30'));
        const day = days.dayOf(conn(), DAY, ms('20:30'));
        expect(day.visits.map((v) => [v.name, v.ongoing])).toEqual([['Fern house', false], [null, true]]);
        expect(day.gaps.map((g) => [hm(g.start_at), hm(g.end_at)])).toEqual([['06:00', '14:00'], ['16:00', '19:00']]);
        expect(JSON.stringify(day)).not.toMatch(/"lat"|"lon"|bssid|wifi"/);
        // Nothing came in since: until the last point, then unknown
        const later = days.dayOf(conn(), DAY, NOW);
        expect(later.visits[1]).toMatchObject({ end_at: ms('20:00'), ongoing: false });
        expect(hm(later.gaps[2].start_at)).toBe('20:00');
        expect(days.dayOf(conn(), '2027-01-01', NOW)).toMatchObject({ visits: [], trips: [], gaps: [] });
    });

    describe('after points came in', () => {
        const send = (points, key = { source: 'overland' }) => locations.store(conn(), key, points.map((p) => ({ ...p, at: new Date(p.at).toISOString(), visit: false })), NOW);
        beforeEach(() => jest.useFakeTimers({ now: NOW }));
        afterEach(() => { jest.runOnlyPendingTimers(); jest.useRealTimers(); });
        test('batches are worked out together, later; paused or known points start nothing', () => {
            send(drive, { source: 'overland', paused: 1 });
            expect(jest.getTimerCount()).toBe(0);
            send(drive.slice(20));
            send(drive.slice(0, 20));
            expect([jest.getTimerCount(), all('visits').length]).toEqual([1, 0]);
            jest.advanceTimersByTime(days.DELAY_MS);
            expect([all('visits').length, all('trips').length]).toEqual([2, 1]);
            send(drive);
            expect(jest.getTimerCount()).toBe(0);
        });
        test('a failure is logged without what it was about, and made up for with the next points', () => {
            const log = jest.spyOn(console, 'error').mockImplementation(() => {});
            conn().exec("CREATE TRIGGER t_days BEFORE INSERT ON location_visits BEGIN SELECT RAISE(ABORT, 'secret'); END");
            send(drive);
            jest.advanceTimersByTime(days.DELAY_MS);
            conn().exec('DROP TRIGGER t_days');
            expect(log).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret/);
            log.mockRestore();
            send(still('14:22', '15:22', 18000));
            jest.advanceTimersByTime(days.DELAY_MS);
            expect(all('visits')).toHaveLength(2);
        });
    });
});
