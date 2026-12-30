// Moving around in one area is a visit, not trips: laps around a lake, out and back along a path, a market with its stops. Takes the visits and
// trips of services/locationDays.js before they get their names, and answers them with those stretches put together. Knows no database.
//
// A stretch is trips on foot, running or by bike with the short stops between them, going around inside AREA_M with a way of AROUND times its
//   width. He came another way and left again: from a stay and back to one it stays a trip, and so does a way from one stay to another.
// A stop with a name, or a long one, stays a visit, and the parts before and after are judged on their own.
// A visit of a saved place he walked around in all the time (its circle holds the laps) stays what it is and gets the activity.
// A row Atit edited or answered leaves the stretch around it as it is.
const { haversine } = require('./places');

const MIN = 60 * 1000;
const AREA_M = 3000;
const AROUND = 1.8;                     // there and back is 2; the way to somewhere, with its bends, is less than this
const LEAST_MS = 20 * MIN;              // as for any other stay
const LEAST_M = 250;                    // less is moving about the same spot
const STOP_MS = 30 * MIN;               // a stop without a name up to this long is a part of it
const REST_MS = 120 * MIN;              // a longer stay between two walks was not a stop on the way around
const HOLE_MS = 10 * MIN;               // without points, longer than this only at one spot
const HOLE_M = 200;
const LEG_MS = 2 * MIN;                 // points this close show him moving inside a stay
const TOO_FAST = 15;                    // m/s: no bike
const ON_FOOT = ['walk', 'run', 'bike'];
const ANGLES = Array.from({ length: 16 }, (_, i) => (i * Math.PI) / 16);
const M_PER_DEGREE = 111195;

const dist = (a, b) => haversine(a.lat, a.lon, b.lat, b.lon);
const took = (r) => r.end - r.start;
const sum = (list) => list.reduce((a, b) => a + b, 0);

// The middle of its extent, how far the points are from it, and the width across the widest side
function extent(points) {
    const flat = Math.cos((points[0].lat * Math.PI) / 180);
    let [south, north, west, east] = [Infinity, -Infinity, Infinity, -Infinity];
    const sides = ANGLES.map((a) => [Math.cos(a) * flat * M_PER_DEGREE, Math.sin(a) * M_PER_DEGREE, Infinity, -Infinity]);
    for (const p of points) {
        [south, north, west, east] = [Math.min(south, p.lat), Math.max(north, p.lat), Math.min(west, p.lon), Math.max(east, p.lon)];
        for (const s of sides) {
            const d = (p.lon - points[0].lon) * s[0] + (p.lat - points[0].lat) * s[1];
            if (d < s[2]) s[2] = d;
            if (d > s[3]) s[3] = d;
        }
    }
    const centre = { lat: (south + north) / 2, lon: (west + east) / 2 };
    return { ...centre, spread: Math.round(points.reduce((most, p) => Math.max(most, dist(centre, p)), 0)), width: Math.max(...sides.map((s) => s[3] - s[2])) };
}

const around = (way, width) => width >= LEAST_M && width <= AREA_M && way >= AROUND * width;

// What he did during a stay, which takes in the first and last steps of the ways around it: { activity, ms, way, width, most }, or null.
// most: he was moving most of the time. Only steps the phone called walking, running or cycling: GPS wanders while he sits.
function movedOf(points, motionOf, lengthOf) {
    const spent = new Map();
    let [way, open] = [0, []];
    const close = () => { if (open.length > 1) way += lengthOf(open); };
    points.forEach((p, i) => {
        const ms = i ? p.at - points[i - 1].at : 0;
        const mode = motionOf(p);
        if (ms <= 0 || ms > LEG_MS || !ON_FOOT.includes(mode)) { close(); open = [p]; return; }
        spent.set(mode, (spent.get(mode) || 0) + ms);
        open.push(p);
    });
    close();
    const [best] = [...spent].sort((a, b) => b[1] - a[1]);
    if (!best) return null;
    const ms = sum([...spent.values()]);
    return { activity: best[0], ms, way, width: extent(points).width, most: ms * 2 >= points[points.length - 1].at - points[0].at };
}

// visits and trips: those made from the points, each { start, end } and more; `named` of a visit when it will get a name, `moved` from movedOf.
// held: rows that stay as they are, and forgotten times. points: usable ones in time order. placeAt: position => place id or null.
// Answers { visits, trips }; a visit made here has `activity`, `distance` and its `place_id`.
function gather({ visits, trips, held, points, placeAt }) {
    const line = [...visits, ...trips, ...held].sort((a, b) => a.start - b.start || a.end - b.end);
    const theirs = (x) => Boolean(x.kept || x.id);
    const modeOf = (x) => x.mode || (x.row && x.row.mode) || null; // null = no trip
    const foot = (x) => ON_FOOT.includes(modeOf(x));
    const where = (at) => points.reduce((found, p) => (p.at <= at ? p : found), points[0]);
    const joined = (a, b) => {
        const ms = b.start - a.end;
        if (ms <= HOLE_MS) return true;
        return ms <= LEAST_MS && dist(where(a.end), points.find((p) => p.at >= b.start) || where(b.start)) <= HOLE_M;
    };
    const roams = (x) => Boolean(x.moved && x.moved.most);
    const still = (x) => took(x) - (x.moved ? x.moved.ms : 0);
    const part = (x) => !theirs(x) && !x.open && (modeOf(x) ? foot(x) : roams(x) || (!x.named && still(x) <= STOP_MS));
    const next = (i, by) => {
        const [x, y] = [line[i], line[i + by]];
        return y && (by > 0 ? joined(x, y) : joined(y, x)) ? y : null;
    };

    // Whether he came to line[i] (by = -1) or left it (by = 1) another way than from a stay: past stops, and what he walked between them
    const another = (i, by, area) => {
        for (let k = i; ; k += by) {
            const y = next(k, by);
            if (!y || (theirs(y) && !(modeOf(y) && !foot(y)))) return false;
            if (modeOf(y)) {
                if (!foot(y)) return modeOf(y) !== 'unknown';
                if (k === i && area && dist(where(by < 0 ? y.start : y.end), area) > area.spread) return true; // on foot from outside
                continue;
            }
            const beyond = next(k + by, by);
            const stop = beyond && ((took(y) <= REST_MS && foot(beyond)) || (!y.named && still(y) <= STOP_MS));
            if (!stop) return false;
        }
    };

    const areaOf = (i0, i1) => {
        const items = line.slice(i0, i1 + 1);
        const [start, end] = [items[0].start, items[items.length - 1].end];
        const going = items.filter((x) => modeOf(x) || x.moved).map((x) => x.moved || { activity: x.mode, ms: took(x), way: x.distance });
        if (end - start < LEAST_MS || sum(going.map((g) => g.ms)) * 2 < end - start) return null;
        const inside = points.filter((p) => p.at >= start && p.at <= end && !p.byWifi);
        if (!inside.length || inside.some((p) => p.at > start && p.at < end && p.speed > TOO_FAST)) return null;
        const { width, ...area } = extent(inside);
        const distance = sum(going.map((g) => g.way));
        if (!around(distance, width)) return null;
        const counts = new Map();
        for (const p of inside) { const id = placeAt(p); if (id !== null) counts.set(id, (counts.get(id) || 0) + 1); }
        const most = [...counts].find(([, n]) => n * 2 > inside.length);
        const spent = new Map();
        for (const g of going) spent.set(g.activity, (spent.get(g.activity) || 0) + g.ms);
        return {
            start, end, ...area, points: inside.filter((p) => !p.reported).length, how: 'area', activity: [...spent].sort((a, b) => b[1] - a[1])[0][0], distance,
            place_id: placeAt(area) ?? (most ? most[0] : null), open: false,
        };
    };

    const made = [];
    const gone = new Set();
    // One stretch: whole, or without the walk that led to it or away from it
    const judge = (from, to) => {
        let [i0, i1] = [from, to];
        const stop = (x) => !modeOf(x) && !roams(x);
        while (i0 <= i1 && stop(line[i0])) i0 += 1; // what is before the first way and after the last is a stay
        while (i1 >= i0 && stop(line[i1])) i1 -= 1;
        if (i0 > i1) return false;
        const [before, after] = [next(i0, -1), next(i1, 1)];
        if (!before || !after || (!modeOf(before) && !modeOf(after))) return false; // from one stay to another, or back to it
        const [came, left] = [another(i0, -1, null), another(i1, 1, null)];
        if (!came && !left) return false;
        for (let k = 0; i0 + k <= i1; k += 1) {
            const [a, b] = [came ? i0 : i0 + k, left ? i1 : i1 - k];
            if (!stop(line[a]) && !stop(line[b])) {
                const area = areaOf(a, b);
                const fits = area && line.slice(a, b + 1).every((x) => modeOf(x) || !x.named || x.place_id === area.place_id);
                if (fits && (came || (k && another(a, -1, area))) && (left || (k && another(b, 1, area)))) {
                    made.push(area);
                    for (const x of line.slice(a, b + 1)) gone.add(x);
                    return true;
                }
            }
            if (came && left) return false;
        }
        return false;
    };
    // A saved place he walked around in, when it is no part of something bigger
    const alone = (i) => {
        const [v, before, after] = [line[i], next(i, -1), next(i, 1)];
        if (took(v) < LEAST_MS || !around(v.moved.way, v.moved.width) || !before || !after || !modeOf(before) || !modeOf(after)) return;
        Object.assign(v, { activity: v.moved.activity, distance: v.moved.way });
    };

    for (let i = 0; i < line.length; i += 1) {
        if (!part(line[i])) continue;
        const from = i;
        while (i + 1 < line.length && part(line[i + 1]) && next(i, 1)) i += 1;
        if (judge(from, i)) continue;
        let first = from;
        for (let k = from; k <= i; k += 1) {
            if (!line[k].named) continue;
            if (k > first) judge(first, k - 1);
            if (roams(line[k])) alone(k);
            first = k + 1;
        }
        if (first > from && first <= i) judge(first, i);
    }
    return { visits: [...visits.filter((v) => !gone.has(v)), ...made], trips: trips.filter((t) => !gone.has(t)) };
}

module.exports = { gather, movedOf };
