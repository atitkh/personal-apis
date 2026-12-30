process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'location-likely-admin-key-0123456789abcdef';

// The usual way for a stretch without points. Every position is invented, in the middle of an ocean.
require('../app');
const db = require('../db');
const likely = require('../services/locationLikely');
const locations = require('../services/locations');
const { dayOnMap, weekOnMap } = require('../services/locationMap');

const conn = () => db.get();
const MIN = 60000;
const LAT = -40;
const at = (x, y) => ({ lat: LAT + y / 111195, lon: -120 + x / (111195 * Math.cos((LAT * Math.PI) / 180)) });
const ms = (day, t) => Date.parse(`${day}T${t}:00Z`);
const NOW = ms('2026-11-20', '00:00');

// Along corners, a point every 50 m and 5 seconds
function along(corners) {
    const out = [];
    corners.slice(1).forEach(([x, y], i) => {
        const [x0, y0] = corners[i];
        const n = Math.round(Math.hypot(x - x0, y - y0) / 50);
        for (let k = i ? 1 : 0; k <= n; k += 1) out.push([x0 + ((x - x0) * k) / n, y0 + ((y - y0) * k) / n]);
    });
    return out;
}
// The road turns: 500 m north, then 2 km east. A late start has its first point 200 m after the corner, 539 m from the start.
const ROAD = along([[0, 0], [0, 500], [2000, 500]]);
const LATE = [[0, 0], ...ROAD.filter(([x]) => x >= 200)];
const BACK = [...ROAD].reverse();
const DETOUR = along([[0, 0], [0, -700], [200, -700], [200, 500], [2000, 500]]);
const OTHER = along([[0, 0], [200, 0], [200, 500], [2000, 500]]);

let n = 0;
function trip(day, way, mode = 'drive') {
    const start = ms(day, '12:00');
    const add = conn().prepare("INSERT INTO location_points (source, at, lat, lon, accuracy, visit) VALUES ('overland', ?, ?, ?, 10, 0)");
    let time = start;
    way.forEach(([x, y], i) => { time += i === 0 ? 0 : i === 1 ? MIN : 5000; const p = at(x, y); add.run(time, p.lat, p.lon); });
    n += 1;
    const stamp = `2026-11-19T00:00:00.${String(n).padStart(3, '0')}Z`;
    return conn().prepare('INSERT INTO location_trips (start_at, end_at, distance, mode, ask, edited, created_at, updated_at) VALUES (?, ?, 2300, ?, 0, 0, ?, ?)').run(start, time, mode, stamp, stamp).lastInsertRowid;
}
const shown = (day) => dayOnMap(conn(), day, NOW).trips[0];
const metres = ([lon, lat]) => [Math.round((lon + 120) * 111195 * Math.cos((LAT * Math.PI) / 180)), Math.round((lat - LAT) * 111195)];
const passesBy = (t, x, y) => t.parts[0].line.map(metres).some(([a, b]) => Math.hypot(a - x, b - y) < 30);

beforeEach(() => conn().exec('DELETE FROM location_forgotten; DELETE FROM location_trips; DELETE FROM location_visits; DELETE FROM location_points;'));

test('one earlier way fills the start, dashed parts and recorded ones join, and the length counts', () => {
    trip('2026-11-10', ROAD);
    trip('2026-11-11', LATE);
    const t = shown('2026-11-11');
    expect(t.parts.map((p) => p.likely)).toEqual([true, false]);
    expect(passesBy(t, 0, 500)).toBe(true);
    expect(t.parts[0].line[t.parts[0].line.length - 1]).toEqual(t.parts[1].line[0]);
    expect(t.parts[0].line[0]).toEqual(t.line[0]);
    expect(t.parts[0].line.every((p, i, all) => !i || p[2] >= all[i - 1][2])).toBe(true);
    expect(t.distance).toBe(2300);
    expect(Math.abs(t.about_m - (2300 + 700 - 539))).toBeLessThan(5);
    expect(shown('2026-11-10')).toMatchObject({ parts: null, about_m: null });
    expect(weekOnMap(conn(), '2026-11-11', NOW).totals).toMatchObject({ driven_m: 2300 + t.about_m, driven_about: true });
});

test('the opposite direction teaches too, but a way in his direction wins', () => {
    trip('2026-11-10', BACK);
    trip('2026-11-12', LATE);
    expect(passesBy(shown('2026-11-12'), 0, 500)).toBe(true);
    trip('2026-11-09', OTHER);
    expect(passesBy(shown('2026-11-12'), 0, 500)).toBe(false);
    expect(passesBy(shown('2026-11-12'), 200, 0)).toBe(true);
});

test('the most travelled way wins over the newest', () => {
    trip('2026-11-08', ROAD);
    trip('2026-11-09', ROAD);
    trip('2026-11-10', OTHER);
    trip('2026-11-12', LATE);
    expect(passesBy(shown('2026-11-12'), 0, 500)).toBe(true);
});

test('not from a detour, another kind of way, or itself and other guesses', () => {
    trip('2026-11-09', DETOUR);
    trip('2026-11-10', ROAD, 'walk');
    trip('2026-11-11', LATE);
    trip('2026-11-12', LATE);
    expect(shown('2026-11-12').parts).toBeNull();
    expect(shown('2026-11-12').line).toHaveLength(3);
});

test('new trips teach at once, and forgetting takes what a time taught', async () => {
    trip('2026-11-12', LATE);
    await likely.ready(conn(), NOW);
    expect(shown('2026-11-12').parts).toBeNull();
    trip('2026-11-10', ROAD);
    expect(shown('2026-11-12').parts).not.toBeNull();
    locations.forgetRange(conn(), '2026-11-10T12:00:30Z', '2026-11-10T12:01:00Z', NOW);
    conn().prepare("DELETE FROM location_trips WHERE start_at < ?").run(ms('2026-11-11', '00:00')); // what is left of that day may still be a trip
    expect(shown('2026-11-12').parts).toBeNull();
});
