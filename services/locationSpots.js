// Spots on the map for places. A saved place without a radius rule gets one proposed from the points whose address matched it (place_hint,
// services/locations.js); unnamed stays that come back are suggested as new places. Nothing changes until Atit answers.
//
// PRIVACY: positions here are for the admin pages only, never /hub or MCP, errors or logs.
const places = require('./places');
const locationDays = require('./locationDays');
const tz = require('./lib/tz');
const { HubError } = require('./errors');

const MIN = 60 * 1000;
const MIN_RADIUS_M = 75;
const MAX_RADIUS_M = 400;               // also how far from the rest a point may be
const RADIUS_STEP_M = 25;
const SET_RADIUS_M = [25, 2000];        // by hand
const MIN_POINTS = 2;
const GROUP_M = 150;                    // stays this close are one spot
const LONG_STAY_MS = 60 * MIN;          // one stay this long is enough to ask
const BAD_ACCURACY_M = 200;
const MAX_DOTS = 100;
const M_PER_DEGREE = 111195;
const TIMES = [[5, 'at night'], [11, 'in the morning'], [14, 'around lunch'], [17, 'in the afternoon'], [22, 'in the evening'], [24, 'at night']];

const dist = (a, b) => places.haversine(a.lat, a.lon, b.lat, b.lon);
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const centreOf = (list) => ({ lat: Number(median(list.map((p) => p.lat)).toFixed(6)), lon: Number(median(list.map((p) => p.lon)).toFixed(6)) });
const radiusFor = (spread, most = MAX_RADIUS_M) => Math.min(most, Math.max(MIN_RADIUS_M, Math.ceil(spread / RADIUS_STEP_M) * RADIUS_STEP_M));

// Metres east and north of the centre, for the small picture
function dots(centre, points) {
    const east = M_PER_DEGREE * Math.cos((centre.lat * Math.PI) / 180);
    const step = Math.max(1, Math.ceil(points.length / MAX_DOTS));
    return points.filter((p, i) => i % step === 0).map((p) => [Math.round((p.lon - centre.lon) * east), Math.round((p.lat - centre.lat) * M_PER_DEGREE)]);
}

const radiusRules = (db) => db.prepare(`SELECT r.place_id, r.lat, r.lon, r.radius_m, p.label FROM place_rules r JOIN places p ON p.id = r.place_id
    WHERE r.type = 'radius' AND r.exclude = 0 AND r.lat IS NOT NULL AND r.lon IS NOT NULL`).all();

/* ---------- saved places without a spot ---------- */

function proposal(db, placeId) {
    const all = db.prepare('SELECT source, at, lat, lon FROM location_points WHERE place_hint = ? AND (accuracy IS NULL OR accuracy <= ?) ORDER BY at').all(placeId, BAD_ACCURACY_M);
    if (all.length < MIN_POINTS) return null;
    const middle = centreOf(all);
    const used = all.filter((p) => dist(middle, p) <= MAX_RADIUS_M);
    if (used.length < MIN_POINTS) return null;
    const centre = centreOf(used);
    return { ...centre, radius_m: radiusFor(Math.max(...used.map((p) => dist(centre, p)))), used };
}

function placesWithoutSpot(db, now = new Date()) {
    const zone = tz.hubTz(db, now);
    const have = new Set(radiusRules(db).map((r) => r.place_id));
    return db.prepare('SELECT id, label, kind FROM places ORDER BY label COLLATE NOCASE').all().filter((p) => !have.has(p.id)).flatMap((p) => {
        const found = proposal(db, p.id);
        if (!found) return [];
        const { used, ...spot } = found;
        return [{ place_id: p.id, label: p.label, kind: p.kind, ...spot, points: used.length, days: new Set(used.map((u) => tz.todayIn(zone, new Date(u.at)))).size, dots: dots(spot, used) }];
    });
}

// Every saved place without a circle, whether or not one can be proposed
function unset(db) {
    const have = new Set(radiusRules(db).map((r) => r.place_id));
    return db.prepare('SELECT id AS place_id, label, kind FROM places ORDER BY label COLLATE NOCASE').all().filter((p) => !have.has(p.place_id));
}

/* ---------- new spots ---------- */

function newSpots(db, now = new Date()) {
    const zone = tz.hubTz(db, now);
    const hour = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' });
    const last = db.prepare('SELECT MAX(at) AS at FROM location_points').get().at ?? 0;
    const stays = db.prepare('SELECT start_at, end_at, lat, lon, spread, activity FROM location_visits WHERE place_id IS NULL AND airport_iata IS NULL AND edited = 0 ORDER BY start_at').all()
        .map((v) => ({ ...v, end_at: v.end_at ?? Math.max(last, v.start_at) }));
    const groups = [];
    for (const s of stays) {
        const g = groups.find((x) => x.area === Boolean(s.activity) && dist(x.centre, s) <= GROUP_M);
        if (!g) groups.push({ area: Boolean(s.activity), centre: { lat: s.lat, lon: s.lon }, stays: [s] });
        else { g.stays.push(s); g.centre = centreOf(g.stays); }
    }
    const rules = radiusRules(db);
    const asked = placesWithoutSpot(db, now); // the same spot is not asked about twice
    const dismissed = db.prepare('SELECT lat, lon, radius_m FROM location_spots_dismissed').all();
    const during = db.prepare('SELECT lat, lon FROM location_points WHERE at >= ? AND at <= ? AND (accuracy IS NULL OR accuracy <= ?) LIMIT ?');
    return groups
        .filter((g) => g.stays.length >= 2 || g.stays.some((s) => s.end_at - s.start_at > LONG_STAY_MS))
        // A stay is worked out again a little after it got a name: its spot is gone at once
        .filter((g) => !dismissed.some((d) => dist(g.centre, d) <= d.radius_m) && ![...rules, ...asked].some((r) => dist(g.centre, r) <= r.radius_m))
        .map((g) => {
            const lengths = g.stays.map((s) => s.end_at - s.start_at);
            const points = g.stays.flatMap((s) => during.all(s.start_at, s.end_at, BAD_ACCURACY_M, MAX_DOTS)).filter((p) => dist(g.centre, p) <= MAX_RADIUS_M);
            // One he moved around in is as wide as his way
            const radius = g.area ? radiusFor(Math.max(...g.stays.map((s) => dist(g.centre, s) + (s.spread ?? 0))), SET_RADIUS_M[1]) : radiusFor(Math.max(...[...g.stays, ...points].map((p) => dist(g.centre, p))));
            const usualHour = median(g.stays.map((s) => Number(hour.format(s.start_at))));
            const near = rules.map((r) => ({ place_id: r.place_id, label: r.label, distance_m: Math.round(dist(g.centre, r)) })).sort((a, b) => a.distance_m - b.distance_m)[0] || null;
            return {
                ...g.centre, radius_m: radius, area: g.area, stays: g.stays.length, total_ms: lengths.reduce((a, b) => a + b, 0), usual_ms: median(lengths),
                last_at: new Date(Math.max(...g.stays.map((s) => s.end_at))).toISOString(), time_of_day: TIMES.find(([until]) => usualHour < until)[1],
                nearest: near, dots: dots(g.centre, points.length ? points : g.stays),
            };
        })
        .sort((a, b) => b.stays - a.stays || b.total_ms - a.total_ms);
}

/* ---------- answers ---------- */

const circle = (input) => places.cleanRule({ type: 'radius', lat: input?.lat, lon: input?.lon, radius_m: input?.radius_m });

// The days from the first point near there on are worked out again, a little later (locationDays.later)
function workOutNear(db, spot) {
    const reach = spot.radius_m + BAD_ACCURACY_M;
    const north = reach / M_PER_DEGREE;
    const east = north / Math.max(0.01, Math.cos((spot.lat * Math.PI) / 180));
    const first = db.prepare('SELECT MIN(at) AS at FROM location_points WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?')
        .get(spot.lat - north, spot.lat + north, spot.lon - east, spot.lon + east).at;
    if (first !== null) locationDays.later(first);
}

const gone = () => new HubError(404, 'not_found', 'There is nothing to confirm for that place any more.');

// A saved place gets the proposed circle
function confirm(db, placeId, actor) {
    const id = Number(placeId);
    const found = !radiusRules(db).some((r) => r.place_id === id) && proposal(db, id);
    if (!found) throw gone();
    const out = places.addRule(db, id, { type: 'radius', lat: found.lat, lon: found.lon, radius_m: found.radius_m }, actor);
    workOutNear(db, found);
    return { ...out, points: found.used.length };
}

function saveAs(db, input, actor) {
    const spot = circle(input);
    const out = places.create(db, { label: input.label, kind: input.kind, source: 'suggested', rules: [spot] }, actor);
    workOutNear(db, spot);
    return out;
}

function partOf(db, input, actor) {
    const spot = circle(input);
    const out = places.addRule(db, input.place_id, spot, actor);
    workOutNear(db, spot);
    return out;
}

// The circle set by hand on the map: the place's only one is changed, or it gets its first. Days are worked out around the old and the new one.
function setSpot(db, placeId, input, actor) {
    const spot = circle(input);
    if (spot.radius_m < SET_RADIUS_M[0] || spot.radius_m > SET_RADIUS_M[1]) throw new places.PlaceError(400, 'bad_rule', `radius_m is a number of metres from ${SET_RADIUS_M[0]} to ${SET_RADIUS_M[1]}.`);
    const { id, label, rules } = places.get(db, placeId);
    const circles = rules.filter((r) => r.type === 'radius' && !r.exclude);
    const chosen = input.rule_id === undefined || input.rule_id === null ? null : circles.find((r) => r.id === Number(input.rule_id));
    if (chosen === undefined) throw new places.PlaceError(404, 'no_rule', `${label} has no such circle.`);
    if (!chosen && circles.length > 1) throw new places.PlaceError(409, 'which', `${label} has several circles. Say which one.`);
    const old = chosen || circles[0];
    const fields = { type: 'radius', lat: spot.lat, lon: spot.lon, radius_m: spot.radius_m };
    const out = old ? places.updateRule(db, id, old.id, fields, actor) : places.addRule(db, id, fields, actor);
    if (out.status !== 'unchanged') for (const c of old ? [old, spot] : [spot]) workOutNear(db, c);
    return out;
}

// { place_id }: the proposal is not where that place is, and later points may propose again. { lat, lon, radius_m }: not a place.
function dismiss(db, input) {
    if (input?.place_id !== undefined) {
        const id = Number(input.place_id);
        const found = proposal(db, id);
        if (!found) throw gone();
        const clear = db.prepare('UPDATE location_points SET place_hint = 0 WHERE source = ? AND at = ?');
        db.transaction(() => { for (const p of found.used) clear.run(p.source, p.at); })();
        return { id, points: found.used.length };
    }
    const spot = circle(input);
    db.prepare('INSERT INTO location_spots_dismissed (lat, lon, radius_m, created_at) VALUES (?, ?, ?, ?)').run(spot.lat, spot.lon, Math.ceil(spot.radius_m), new Date().toISOString());
    return {};
}

module.exports = { GROUP_M, SET_RADIUS_M, centreOf, placesWithoutSpot, unset, newSpots, confirm, saveAs, partOf, setSpot, dismiss };
