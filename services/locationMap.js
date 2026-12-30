// One day or one week for the map: what locationDays says, plus where it was. Read only, but for the way of moving Atit answers.
//
// PRIVACY: positions here are for the admin pages only, never /hub or MCP, errors or logs.
const health = require('./health');
const places = require('./places');
const locationDays = require('./locationDays');
const locationSpots = require('./locationSpots');
const tz = require('./lib/tz');
const { HubError } = require('./errors');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const AROUND_MS = 3 * 60 * MIN;         // points around a trip, to know which source counts
const DETAIL_M = 4;                     // a point is dropped when the line passes this near to it at its time
const MAX_POINTS = 300;                 // per trip
const JUMP = { ms: 2 * MIN, metres: 300 }; // between two points further apart than both the way is a guess
const MAX_JUMPS = 0.3;                  // of the length, for a line that still is the route
const MIN_RADIUS_M = 75;
const MAX_RADIUS_M = 400;
const NEAR_M = 2000;                    // a new spot is described by the saved place this near
const ANSWERS = ['walk', 'run', 'bike', 'drive', 'train', 'bus'];

const dist = (a, b) => places.haversine(a.lat, a.lon, b.lat, b.lon);

/* ---------- lines ---------- */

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
        return v ? [{ ...v, at }] : [];
    };
    if (!points.length || points[0].at > trip.start_at) points.unshift(...centre(trip.from_visit_id, trip.start_at));
    if (trip.end_at !== null && points.length && points[points.length - 1].at < end) points.push(...centre(trip.to_visit_id, end));
    return { points, exact: isRoute(points) };
}

function lineOf(db, trip, now) {
    const { points, exact } = pathOf(db, trip, now);
    return { line: thin(points).map((p) => [Number(p.lon.toFixed(5)), Number(p.lat.toFixed(5)), p.at]), exact };
}

function airportsOf(db, flightId) {
    const f = flightId && db.prepare('SELECT origin_iata, dest_iata FROM flights WHERE id = ?').get(flightId);
    if (!f) return null;
    const one = db.prepare('SELECT iata, name, lat, lon FROM airports WHERE iata = ? AND lat IS NOT NULL AND lon IS NOT NULL');
    const [from, to] = [one.get(f.origin_iata), one.get(f.dest_iata)];
    return from && to ? { from, to } : null;
}

/* ---------- where the stays were ---------- */

// visits get lat and lon, and unnamed ones `spot`: the circle to save, `ask` when the hub would ask for its name, with `near` and `time_of_day`.
function placed(db, visits, lo, hi, now) {
    const rows = new Map(db.prepare('SELECT id, lat, lon, spread FROM location_visits WHERE start_at < ? AND COALESCE(end_at, ?) > ?').all(hi, hi, lo).map((r) => [r.id, r]));
    let [spots, rules] = [null, null];
    return visits.map((v) => {
        const { lat, lon, spread } = rows.get(v.id);
        const out = { ...v, lat, lon, spot: null };
        if (v.name || lat === null || lon === null) return out;
        // A place saved a moment ago: the day itself is worked out a little later
        rules ??= db.prepare(`SELECT r.id, r.place_id, r.lat, r.lon, r.radius_m, r.exclude, r.priority, p.label, p.kind FROM place_rules r JOIN places p ON p.id = r.place_id
            WHERE r.type = 'radius' AND r.lat IS NOT NULL AND r.lon IS NOT NULL`).all();
        const id = locationDays.placeAt(out, rules);
        const place = id !== null && rules.find((r) => r.place_id === id);
        if (place) return { ...out, place_id: id, place: place.label, place_kind: place.kind, name: place.label };
        spots ??= locationSpots.newSpots(db, new Date(now));
        const spot = spots.find((s) => dist(s, out) <= s.radius_m);
        out.spot = spot
            ? { lat: spot.lat, lon: spot.lon, radius_m: spot.radius_m, ask: true, near: spot.nearest?.distance_m <= NEAR_M ? spot.nearest.label : null, time_of_day: spot.time_of_day }
            : { lat, lon, radius_m: Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, spread ?? 0)), ask: false };
        return out;
    });
}

/* ---------- the day ---------- */

// trips get `line` [[lon, lat, ms]] and `exact` (false = straight lines between far points), or `airports` { from, to } for a flight.
function dayOnMap(db, date, now = Date.now()) {
    const today = tz.todayIn(tz.hubTz(db, new Date(now)), new Date(now));
    const day = locationDays.dayOf(db, date ?? today, now);
    const visits = placed(db, day.visits, day.start_at, day.end_at, now);
    const trips = day.trips.map((t) => {
        const airports = airportsOf(db, t.flight_id);
        return airports ? { ...t, airports, line: [], exact: true } : { ...t, airports: null, ...lineOf(db, t, now) };
    });
    return { ...day, visits, trips, today, now };
}

/* ---------- the week ---------- */

const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// Every stay goes to its place, its airport, or the unnamed spot within GROUP_M: [{ key, type, stays }]
function placesOf(visits) {
    const found = new Map();
    const spots = [];
    for (const v of visits) {
        let [key, type] = v.place_id !== null ? [`place-${v.place_id}`, 'place'] : v.airport_iata ? [`airport-${v.airport_iata}`, 'airport'] : [`spot-${v.id}`, 'unnamed'];
        if (type === 'unnamed' && v.lat !== null && v.lon !== null) {
            const near = spots.find((s) => dist(s.centre, v) <= locationSpots.GROUP_M);
            if (near) { key = near.key; near.stays.push(v); near.centre = locationSpots.centreOf(near.stays); } else spots.push({ key, centre: v, stays: [v] });
        }
        if (!found.has(key)) found.set(key, { key, type, stays: [] });
        found.get(key).stays.push(v);
    }
    return [...found.values()];
}

// Monday to Sunday around the date. days: `segments` cut at midnight in the zone he was in, `steps` when there are any. places: one for each
// place, airport or unnamed spot, most time first, with `key` as in the segments. A drive counts in the week it began.
function weekOnMap(db, date, now = Date.now()) {
    const today = tz.todayIn(tz.hubTz(db, new Date(now)), new Date(now));
    const asked = date ?? today;
    const from = addDays(asked, -((new Date(`${asked}T00:00:00Z`).getUTCDay() + 6) % 7));
    const bounds = Array.from({ length: 7 }, (_, i) => ({ date: addDays(from, i), ...locationDays.dayBounds(db, addDays(from, i), now) }));
    const [lo, hi] = [bounds[0].lo, bounds[6].hi];
    const span = locationDays.spanOf(db, lo, hi, now);
    const cut = (r, a, b) => ({ start_at: Math.max(a, r.start_at), end_at: Math.min(b, r.end_at ?? now) });
    const length = (r) => { const c = cut(r, lo, hi); return Math.max(0, c.end_at - c.start_at); };

    const groups = placesOf(placed(db, span.visits, lo, hi, now));
    const cities = db.prepare('SELECT city FROM airports WHERE iata = ?');
    const found = groups.map(({ key, type, stays }) => {
        const longest = stays.reduce((a, b) => (length(b) > length(a) ? b : a));
        const known = stays.filter((v) => v.lat !== null && v.lon !== null);
        const spot = type === 'unnamed' ? stays.find((v) => v.spot?.ask)?.spot ?? longest.spot : null;
        return {
            key, type, place_id: longest.place_id, name: longest.name, place_kind: longest.place_kind, city: type === 'airport' ? cities.get(longest.airport_iata)?.city ?? null : null,
            ...(known.length ? locationSpots.centreOf(known) : { lat: null, lon: null }), ms: stays.reduce((n, v) => n + length(v), 0), visits: stays.length, spot,
        };
    }).sort((a, b) => b.ms - a.ms);

    const all = [
        ...groups.flatMap(({ key, type, stays }) => stays.map((v) => ({ row: v, type, key, place_id: v.place_id, name: v.name, place_kind: v.place_kind }))),
        ...span.trips.map((t) => ({ row: t, type: 'trip', mode: t.mode })),
        ...span.gaps.map((g) => ({ row: g, type: 'unknown' })),
    ];
    const steps = new Map(health.range(db, from, bounds[6].date, now).days.map((d) => [d.date, d.values.find((v) => v.measure === 'steps')?.value ?? null]));
    const days = bounds.map((d) => ({
        date: d.date, tz: d.zone, start_at: d.lo, end_at: d.hi, steps: steps.get(d.date),
        segments: all.map(({ row, ...more }) => ({ ...cut(row, d.lo, d.hi), ...more })).filter((s) => s.end_at > s.start_at).sort((a, b) => a.start_at - b.start_at || a.end_at - b.end_at),
    }));
    const sum = (list) => (list.length ? list.reduce((a, b) => a + b, 0) : null);
    return {
        date: asked, from, to: bounds[6].date, today, now, days, places: found,
        totals: {
            steps: sum(days.map((d) => d.steps).filter((n) => n !== null)), places: found.length,
            driven_m: sum(span.trips.filter((t) => t.mode === 'drive' && t.start_at >= lo && t.distance).map((t) => t.distance)),
        },
    };
}

/* ---------- answers ---------- */

function setMode(db, tripId, mode) {
    if (!ANSWERS.includes(mode)) throw Object.assign(new HubError(400, 'bad_request', `Send { mode } as one of ${ANSWERS.join(', ')}.`), { field: 'mode' });
    const trip = db.prepare('SELECT id, flight_id FROM location_trips WHERE id = ?').get(Number(tripId));
    if (!trip) throw new HubError(404, 'not_found', 'That trip is not there any more.');
    if (trip.flight_id) throw new HubError(409, 'conflict', 'That trip is one of your flights.');
    db.prepare("UPDATE location_trips SET mode = ?, mode_by = 'atit', ask = 0, updated_at = ? WHERE id = ?").run(mode, new Date().toISOString(), trip.id);
    return { id: trip.id, mode };
}

module.exports = { JUMP, dayOnMap, weekOnMap, setMode, thin, pathOf, placed, placesOf };
