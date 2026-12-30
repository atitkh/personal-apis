process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'location-areas-admin-key-0123456789abcdef';

// Moving around in one place is a visit. Every position is invented, in the middle of an ocean.
require('../app');
const db = require('../db');
const days = require('../services/locationDays');
const episodes = require('../services/locationEpisodes');
const likely = require('../services/locationLikely');
const locations = require('../services/locations');
const map = require('../services/locationMap');
const spots = require('../services/locationSpots');

const conn = () => db.get();
const MIN = 60000;
const DAY = '2026-11-10';
const ms = (t) => Date.parse(`${DAY}T${t}:00Z`);
const hm = (v) => new Date(v).toISOString().slice(11, 16);
const NOW = Date.parse('2026-11-20T00:00:00Z');
const LAT = -40;
const at = (x, y = 0) => ({ lat: LAT + y / 111195, lon: -120 + x / (111195 * Math.cos((LAT * Math.PI) / 180)) });
const point = (t, [x, y], motion, speed) => ({ source: 'overland', at: t, ...at(x, y), accuracy: 10, altitude: null, speed, course: null, motion, wifi: null, bssid: null, pressure: null, battery: null, trip_mode: null, visit: 0, arrived_at: null, left_at: null });
const FAR = 20000;

// A day of steps, each a number of minutes: a point every half minute on the way, every five while still
function day(...steps) {
    let [t, xy] = [ms('08:00'), [0, 0]];
    const out = [];
    const go = (minutes, motion, way, metres) => {
        for (let k = 1; k <= minutes * 2; k += 1) out.push(point(t + (k * MIN) / 2, way(k / (minutes * 2)), motion, metres / (minutes * 60)));
        t += minutes * MIN;
        xy = way(1);
    };
    for (const [what, minutes, ...more] of steps) {
        const from = xy;
        if (what === 'stay') { for (let k = 0; k <= minutes; k += 5) out.push(point(t + k * MIN, from, 'stationary', 0)); t += minutes * MIN; }
        else if (what === 'laps') { // around a lake east of him: how many, its radius
            const [n, r, motion = 'walking'] = more;
            go(minutes, motion, (f) => [from[0] + r - r * Math.cos(2 * Math.PI * n * f), from[1] + r * Math.sin(2 * Math.PI * n * f)], 2 * Math.PI * r * n);
        } else {
            const [to] = more;
            go(minutes, what, (f) => [from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f], Math.hypot(to[0] - from[0], to[1] - from[1]));
        }
    }
    const seen = new Set();
    return out.filter((p) => !seen.has(p.at) && seen.add(p.at));
}
const HOME = ['stay', 120];
const THERE = ['driving', 20, [FAR, 0]];
const BACK = ['driving', 20, [0, 0]];
const rule = (id, [x, y], radius_m) => ({ id, place_id: id, ...at(x, y), radius_m, exclude: 0, priority: 0 });
const work = (points, more = {}) => days.fromPoints({ points, now: NOW, ...more });
const did = (r) => r.visits.map((v) => v.activity);
const ways = (r) => r.trips.map((t) => t.mode);
const LAPS = [HOME, THERE, ['laps', 50, 2, 300], BACK, HOME];

describe('one visit', () => {
    test('laps around a lake after a drive', () => {
        const r = work(day(...LAPS));
        expect([did(r), ways(r)]).toEqual([[null, 'walk', null], ['drive', 'drive']]);
        const [, v] = r.visits;
        expect(Math.abs(v.distance - 4 * Math.PI * 300)).toBeLessThan(150);
        expect(v.spread).toBeLessThan(400);
        expect(r.trips.map((t) => [t.from, t.to])).toEqual([[r.visits[0], v], [v, r.visits[2]]]);
        expect(did(work(day(HOME, THERE, ['laps', 40, 3, 400, 'running'], BACK, HOME)))[1]).toBe('run');
    });
    test('out and back along one path', () => {
        const r = work(day(HOME, THERE, ['walking', 15, [FAR, 1200]], ['walking', 15, [FAR, 0]], BACK, HOME));
        expect([did(r), ways(r)]).toEqual([[null, 'walk', null], ['drive', 'drive']]);
    });
    test('a market with stops, short ones and one that is a stay', () => {
        const r = work(day(HOME, THERE, ['walking', 8, [FAR + 500, 0]], ['stay', 10], ['walking', 8, [FAR + 500, 500]], ['stay', 25], ['walking', 8, [FAR, 500]], ['walking', 8, [FAR, 0]], BACK, HOME));
        expect([did(r), ways(r)]).toEqual([[null, 'walk', null], ['drive', 'drive']]);
    });
    test('a cafe in the park stays a visit, the parts around it are their own', () => {
        const pts = day(HOME, THERE, ['laps', 25, 1, 300], ['walking', 5, [FAR, 300]], ['stay', 40], ['walking', 5, [FAR, 0]], ['laps', 25, 1, 300], BACK, HOME);
        const r = work(pts, { rules: [rule(7, [FAR, 300], 150)] });
        expect(r.visits.map((v) => [v.activity, v.place_id])).toEqual([[null, null], ['walk', null], [null, 7], ['walk', null], [null, null]]);
        expect(ways(r)).toEqual(['drive', 'drive']);
    });
    test('its name: a place that holds the middle or most of it, also when all of it lies in the circle', () => {
        for (const radius of [100, 350, 900]) {
            const [, v] = work(day(...LAPS), { rules: [rule(5, [FAR + 300, 0], radius)] }).visits;
            expect([radius, v.place_id, v.activity]).toEqual([radius, 5, 'walk']);
        }
    });
});

describe('still trips', () => {
    test.each([
        ['a walk from home and back', [HOME, ['laps', 50, 2, 300], HOME]],
        ['a commute on foot', [HOME, ['walking', 25, [2000, 0]], HOME]],
        ['a way with laps from one stay to another', [HOME, ['walking', 10, [800, 0]], ['laps', 25, 1, 300], ['walking', 10, [1600, 0]], HOME]],
        ['from the car to the office', [HOME, THERE, ['walking', 22, [FAR + 1500, 300]], HOME]],
        ['an area too wide', [HOME, THERE, ['laps', 60, 1, 2000, 'cycling'], BACK, HOME]],
        ['a round from home, then the car', [HOME, ['laps', 50, 2, 300], THERE, HOME]],
    ])('%s', (name, steps) => {
        const r = work(day(...steps));
        expect(did(r).filter(Boolean)).toEqual([]);
        expect(ways(r).some((m) => m === 'walk' || m === 'bike')).toBe(true);
    });
    test('what Atit edited or answered', () => {
        const [start, end] = [ms('10:21'), ms('11:09')];
        const row = { id: 9, start_at: start, end_at: end, mode: 'run', mode_by: 'atit', edited: 0 };
        const answered = work(day(...LAPS), { kept: { trips: [row] } });
        expect([did(answered).filter(Boolean), answered.trips.map((t) => t.id).filter(Boolean)]).toEqual([[], [9]]);
        const visit = { id: 4, start_at: ms('10:35'), end_at: ms('10:45'), place_id: null, edited: 1 };
        expect(did(work(day(...LAPS), { kept: { visits: [visit] } })).filter(Boolean)).toEqual([]);
    });
});

describe('stored', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.runOnlyPendingTimers(); jest.useRealTimers(); });
    test('the map, the lifelog, the question and what is learned from it', () => {
        locations.store(conn(), { source: 'overland', paused: false }, day(...LAPS).map((p) => ({ ...p, at: new Date(p.at).toISOString() })), NOW);
        days.workOut(conn(), ms('08:00'), ms('16:00'), NOW);
        expect(days.workOut(conn(), ms('08:00'), ms('16:00'), NOW)).toEqual({ visits: 0, trips: 0, removed: 0 }); // the same again
        const v = map.dayOnMap(conn(), DAY, NOW).visits.find((x) => x.activity);
        expect([v.exact, v.line.length > 10, v.about_m, v.name]).toEqual([true, true, null, null]);
        expect(v.spot.radius_m).toBeGreaterThanOrEqual(300);
        const title = () => episodes.planFor(conn(), DAY, NOW).find((e) => e.key === `visit ${v.id}`).title;
        expect(title()).toMatch(/^Walked 2\.[34] mi around a spot without a name$/);
        expect(spots.newSpots(conn(), new Date(NOW)).filter((s) => s.area)).toEqual([]); // once and under an hour: not asked
        const id = Number(conn().prepare("INSERT INTO places (label, kind, created_at, updated_at, updated_by) VALUES ('Moss Lake', 'other', 'x', 'x', 'test')").run().lastInsertRowid);
        conn().prepare('UPDATE location_visits SET place_id = ? WHERE id = ?').run(id, v.id);
        expect(title()).toMatch(/^At Moss Lake, walked 2\.[34] mi$/);

        // Another walk there without points in the middle follows the lap
        likely.refresh(conn(), NOW);
        const [a, b] = [{ ...at(FAR, 0), at: 1 }, { ...at(FAR + 300, 300), at: 10 * MIN }];
        const filled = likely.fill({ id: 999, mode: 'walk', flight_id: null }, [a, b]);
        expect(filled.parts.some((p) => p.likely)).toBe(true);
    });
});
