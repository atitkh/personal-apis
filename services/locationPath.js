// The way of one trip out of the points, for the map (locationMap), the views (locationViews) and the likely ways (locationLikely).
//
// PRIVACY: positions here are for the admin pages only, never /hub or MCP, errors or logs.
const locationDays = require('./locationDays');
const places = require('./places');

const MIN = 60 * 1000;
const AROUND_MS = 3 * 60 * MIN;         // points around a trip, to know which source counts
const DETAIL_M = 4;                     // a point is dropped when the line passes this near to it at its time
const MAX_POINTS = 300;                 // per trip
const JUMP = { ms: 2 * MIN, metres: 300 }; // between two points further apart than both the way is a guess
const MAX_JUMPS = 0.3;                  // of the length, for a line that still is the route

// Everything with a way of its own, as rows of a trip: the trips, and the visits he moved around in (`visit-12`)
const WAYS = `(SELECT id, start_at, end_at, mode, flight_id, from_visit_id, to_visit_id, updated_at FROM location_trips
    UNION ALL SELECT 'visit-' || id, start_at, end_at, activity, NULL, NULL, NULL, updated_at FROM location_visits WHERE activity IS NOT NULL)`;
const wayOf = (v) => ({ id: `visit-${v.id}`, start_at: v.start_at, end_at: v.end_at, mode: v.activity, distance: v.distance, flight_id: null, from_visit_id: null, to_visit_id: null });

const dist = (a, b) => places.haversine(a.lat, a.lon, b.lat, b.lon);

// Douglas-Peucker in time: how far a point is from where he would have been going evenly from end to end. Keeps the shape and the stops.
function thin(points) {
    if (points.length < 3) return points;
    const off = (p, a, b) => {
        const f = b.at > a.at ? (p.at - a.at) / (b.at - a.at) : 0;
        return dist(p, { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
    };
    const found = []; // [index, how much it matters]
    const todo = [[0, points.length - 1, Infinity]];
    while (todo.length) {
        const [i0, i1, above] = todo.pop();
        let [most, at] = [DETAIL_M, 0];
        for (let i = i0 + 1; i < i1; i += 1) {
            const d = off(points[i], points[i0], points[i1]);
            if (d > most) [most, at] = [d, i];
        }
        if (!at) continue;
        const weight = Math.min(most, above); // never more than the one it was split from
        found.push([at, weight]);
        todo.push([i0, at, weight], [at, i1, weight]);
    }
    const keep = new Set([0, points.length - 1, ...found.sort((a, b) => b[1] - a[1]).slice(0, MAX_POINTS - 2).map(([i]) => i)]);
    return points.filter((p, i) => keep.has(i));
}

function isRoute(points) {
    let [all, jumps] = [0, 0];
    points.forEach((p, i) => {
        if (!i) return;
        const d = dist(points[i - 1], p);
        all += d;
        if (d > JUMP.metres && p.at - points[i - 1].at > JUMP.ms) jumps += d;
    });
    return points.length > 1 && jumps <= all * MAX_JUMPS;
}

// The points of a trip from its start to its end, and whether they are the route he took
function pathOf(db, trip, now) {
    const end = trip.end_at ?? now;
    const near = db.prepare('SELECT * FROM location_points WHERE at >= ? AND at <= ? ORDER BY at').all(trip.start_at - AROUND_MS, end + AROUND_MS);
    const inside = locationDays.usable(near).points.filter((p) => p.at >= trip.start_at && p.at <= end);
    // Where a reported stay begins or ends at the time of a point, the point is the one on the way
    const times = new Set(inside.filter((p) => !p.reported).map((p) => p.at));
    const points = inside.filter((p) => !p.reported || !times.has(p.at));
    // It starts and ends at its stays, also when the phone was silent there
    const centre = (id, at) => {
        const v = id && db.prepare('SELECT lat, lon FROM location_visits WHERE id = ? AND lat IS NOT NULL AND lon IS NOT NULL').get(id);
        return v ? [{ ...v, at, stay: true }] : []; // no point of the phone
    };
    if (!points.length || points[0].at > trip.start_at) points.unshift(...centre(trip.from_visit_id, trip.start_at));
    if (trip.end_at !== null && points.length && points[points.length - 1].at < end) points.push(...centre(trip.to_visit_id, end));
    return { points, exact: isRoute(points) };
}

module.exports = { JUMP, WAYS, wayOf, dist, thin, pathOf };
