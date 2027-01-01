process.env.HUB_DB_FILE = ':memory:';

// A short walk between two places near each other is a trip, moving about one of them is not. Every position is invented, in the middle of an ocean.
const db = require('../db');
const days = require('../services/locationDays');
const episodes = require('../services/locationEpisodes');
const map = require('../services/locationMap');
const places = require('../services/places');
const settings = require('../services/settings');

const MIN = 60000;
const DATE = '2026-11-10';
const [HOME, FRIEND] = [1, 2];
const ms = (t) => Date.parse(`${DATE}T${t}Z`);
const hms = (v) => (v === null ? null : new Date(v).toISOString().slice(11, 19));
const LAT = -40;
const at = (x, y = 0) => ({ lat: LAT + y / 111195, lon: -120 + x / (111195 * Math.cos((LAT * Math.PI) / 180)) });
const point = (t, x, more = {}) => ({ source: 'overland', at: typeof t === 'number' ? t : ms(t), ...at(x), accuracy: 6, speed: 0, motion: 'stationary', wifi: null, bssid: null, visit: 0, arrived_at: null, left_at: null, ...more });
const every = (from, to, seconds, x, more) => {
    const out = [];
    for (let t = ms(from), i = 0; t <= ms(to); t += seconds * 1000, i += 1) out.push(point(t, typeof x === 'function' ? x(i) : x, more));
    return out;
};
const circle = (id, x) => ({ id, place_id: id, ...at(x), radius_m: 28, exclude: 0, priority: 0 });
const rules = [circle(HOME, 0), circle(FRIEND, 85)];
const WALKING = { motion: 'walking', speed: 0.9 };
const work = (points, more = {}) => days.fromPoints({ points, rules, now: ms('23:00:00'), ...more });
const stays = (r) => r.visits.map((v) => [hms(v.start_at), hms(v.end_at), v.place_id]);
const trips = (r) => r.trips.map((t) => [hms(t.start_at), hms(t.end_at), t.mode, t.from && t.from.place_id, t.to && t.to.place_id]);

const friend = every('08:00:00', '09:00:00', 240, 85);
const home = every('09:02:00', '10:02:00', 240, 0);
const way = (more = WALKING) => every('09:00:10', '09:01:30', 10, (i) => 80 - i * 10, more);
const walk = [...friend, ...way(), ...home];

test('a walk to the house next door: one trip, and the stays end and begin with it', () => {
    const r = work(walk);
    expect(trips(r)).toEqual([['09:00:00', '09:01:30', 'walk', FRIEND, HOME]]);
    expect(stays(r)).toEqual([['08:00:00', '09:00:00', FRIEND], ['09:01:30', '10:02:00', HOME]]);
    expect(r.trips[0].distance).toBeGreaterThan(70);
    expect(r.trips[0].distance).toBeLessThan(95);
    // To a spot next door that is not saved too, and with nothing but the speed to go by
    expect(trips(work(walk, { rules: [circle(HOME, 0)] }))).toEqual([['09:00:00', '09:01:30', 'walk', null, HOME]]);
    expect(trips(work([...friend, ...way({ motion: null, speed: 0.9 }), ...home]))).toEqual([['09:00:00', '09:01:30', 'unknown', FRIEND, HOME]]);
});

test('walking about at home before and after stays a part of the stay', () => {
    const drift = [0, 9, -6, 12, 3, -11, 7, -4, 14, 2];
    const about = (from, to) => every(from, to, 30, (i) => drift[i % drift.length], { motion: 'walking', speed: 0.7, accuracy: 14 });
    const r = work([...friend, ...way(), ...about('09:04:00', '09:16:00'), ...every('09:20:00', '11:00:00', 240, 0)]);
    expect(trips(r)).toHaveLength(1);
    expect(stays(r)[1]).toEqual(['09:01:30', '11:00:00', HOME]);
    const alone = work(about('08:00:00', '10:00:00'));
    expect([trips(alone), stays(alone)]).toEqual([[], [['08:00:00', '10:00:00', HOME]]]);
});

test('no way is made up from too few points, rough ones, none, or a phone that lies still', () => {
    const none = work([...friend, ...home]);
    expect([trips(none), stays(none).map((s) => s[2])]).toEqual([[], [FRIEND, HOME]]);
    for (const between of [[point('09:00:40', 45, WALKING)], way({ ...WALKING, accuracy: 60 }), way({ motion: 'stationary', speed: 0 })]) {
        const r = work([...friend, ...between, ...home]);
        expect([trips(r), stays(r).map((s) => s[2])]).toEqual([[], [FRIEND, HOME]]);
    }
});

test('the second stay begins with its own points, not with a way that ended long before them', () => {
    const later = every('13:00:00', '14:00:00', 240, 0);
    const r = work([...friend, ...way(), ...later], { forgotten: [{ start: ms('10:00:00'), end: ms('11:00:00') }] });
    expect(stays(r)).toEqual([['08:00:00', '09:00:00', FRIEND], ['13:00:00', '14:00:00', HOME]]);
    expect(trips(r)).toEqual([['09:00:00', '09:01:30', 'walk', FRIEND, null]]);
    // Only quiet in between: he was there from his arrival on
    expect(stays(work([...friend, ...way(), ...later]))[1]).toEqual(['09:01:30', '14:00:00', HOME]);
});

test('there and back within minutes is no trip', () => {
    const back = every('09:03:00', '09:04:20', 10, (i) => i * 10, WALKING);
    const r = work([...friend, ...way(), point('09:02:00', 0), ...back, ...every('09:05:00', '10:00:00', 240, 85)]);
    expect(trips(r)).toEqual([]);
    expect(stays(r).every((s) => s[2] === FRIEND)).toBe(true);
});

test('on the map and in the lifelog like any other trip', () => {
    const conn = db.get();
    ['Mossy home', 'Fern house'].forEach((label, i) => expect(places.create(conn, { label, kind: 'other' }, 'admin').id).toBe(i + 1));
    const rule = conn.prepare("INSERT INTO place_rules (place_id, type, lat, lon, radius_m, created_at) VALUES (?, 'radius', ?, ?, ?, '')");
    for (const c of rules) rule.run(c.place_id, c.lat, c.lon, c.radius_m);
    settings.set(conn, 'lifelog_from_locations', 'write', 'admin');
    const put = conn.prepare('INSERT INTO location_points (source, at, lat, lon, accuracy, speed, motion) VALUES (@source, @at, @lat, @lon, @accuracy, @speed, @motion)');
    for (const p of walk) put.run({ source: p.source, at: p.at, lat: p.lat, lon: p.lon, accuracy: p.accuracy, speed: p.speed, motion: p.motion });
    days.workOut(conn, ms('08:00:00'), ms('10:02:00'), ms('23:00:00'));
    const { trips: [trip, ...more] } = map.dayOnMap(conn, DATE, ms('23:00:00'));
    expect([more, trip.exact, trip.line.length > 1]).toEqual([[], true, true]);
    expect(episodes.planFor(conn, DATE, ms('23:00:00')).map((e) => e.title)).toEqual(['At Fern house', 'Walk from Fern house to Mossy home', 'At Mossy home']);
    // Another answer how he went reaches the lifelog at once, and so does taking it back
    const filed = () => conn.prepare("SELECT title FROM lifelog_episodes WHERE status = 'active' AND kind != 'stay'").all().map((e) => e.title);
    map.setMode(conn, trip.id, 'run', ms('23:00:00'));
    expect(filed()).toEqual(['Run from Fern house to Mossy home']);
    map.setMode(conn, trip.id, 'auto', ms('23:00:00'));
    expect(filed()).toEqual(['Walk from Fern house to Mossy home']);
});
