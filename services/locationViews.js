// The map over a week, a month or all time: where the time went (heat), the roads by how often he used them (habits), and the squares he has
// been in (explored). Worked out here from points, visits and trips; a page gets squares and lines, never the points.
//
// What each trip and each month of points comes to is kept in memory, so that only new ones are looked at. Forgetting a time empties all of it.
//
// PRIVACY: positions here are for the admin pages only, never /hub or MCP, errors or logs.
const places = require('./places');
const locationDays = require('./locationDays');
const locationMap = require('./locationMap');
const { WAYS } = require('./locationPath');
const tz = require('./lib/tz');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const RANGES = ['week', 'month', 'all'];
const HEAT_M = 100;
const EXPLORED_M = 250;
const NODE_M = 35;                      // roads: ways this near to each other are the same road (both sides of a wide street)
const STEP_M = 12;                      // how often a way is compared with the known roads
const GOOD_ACCURACY_M = 100;            // worse may be the next square
const DENSE_MS = 2 * MIN;               // points this close follow a movement
const IN_THE_AIR = 80;                  // m/s
const CHUNK_MS = 30 * DAY;
const CHANGE_MS = 10 * MIN;             // from one way of moving to the next on the same journey
const MIN_TRIPS = 3;                    // for a pair of places
const MIN_TRIPS_HOURS = 8;              // to say which hour is slow
const MIN_IN_HOUR = 2;
const AREA_M = 40000;                   // the first view: around the place with the most time
const EDGE = 0.04;                      // of the weight, left out on each side of it
const MAX_CELLS = 20000;                // the most time first
const MAX_LINES = 6000;                 // the most used first
const MAX_PLACES = 12;
const MAX_TAGS = 4;
const TAG_APART_M = 1000;
const MAX_ANSWERS = 12;
const WORK_MS = 20;                     // then others get their turn

const M_PER_DEGREE = 111195;
const dist = (a, b) => places.haversine(a.lat, a.lon, b.lat, b.lon);
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const round = (n, digits) => Number(n.toFixed(digits));
const add = (map, key, n) => map.set(key, (map.get(key) ?? 0) + n);

/* ---------- squares ---------- */

// Squares of `size` metres over the world, each a number. Their width in degrees is the same within one degree of latitude.
function grid(size) {
    const [ROWS, SPAN] = [2e6, 4e6]; // more than there are, so that a number is one square
    const high = size / M_PER_DEGREE;
    const wide = (row) => high / Math.max(0.01, Math.cos(((Math.floor((row + 0.5) * high) + 0.5) * Math.PI) / 180));
    const rowOf = (lat) => Math.floor(lat / high);
    const number = (row, col) => (row + ROWS) * SPAN + col + ROWS;
    return {
        at: (lat, lon) => { const row = rowOf(lat); return number(row, Math.floor(lon / wide(row))); },
        around: (lat, lon) => [-1, 0, 1].flatMap((r) => {
            const row = rowOf(lat) + r;
            const col = Math.floor(lon / wide(row));
            return [number(row, col - 1), number(row, col), number(row, col + 1)];
        }),
        box: (key) => {
            const row = Math.floor(key / SPAN) - ROWS;
            const col = (key % SPAN) - ROWS;
            return { row, west: round(Math.max(-180, col * wide(row)), 6), east: round(Math.min(180, (col + 1) * wide(row)), 6), south: round(row * high, 6), north: round((row + 1) * high, 6) };
        },
    };
}
const HEAT = grid(HEAT_M);
const EXPLORED = grid(EXPLORED_M);
const NODES = grid(NODE_M);
const middleOf = ({ west, east, south, north }) => ({ lat: (south + north) / 2, lon: (west + east) / 2 });

// Positions every `step` metres from a to b, without b
function* between(a, b, step) {
    const n = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let i = 0; i < n; i += 1) yield { lat: a.lat + ((b.lat - a.lat) * i) / n, lon: a.lon + ((b.lon - a.lon) * i) / n, share: 1 / n };
}

/* ---------- what is kept ---------- */

let kept = null;
const clear = () => { kept = null; };

// Changes with every new or forgotten point, visit, trip and place
function signs(db) {
    const one = (sql) => db.prepare(sql).pluck().get();
    return {
        points: one('SELECT COUNT(*) FROM location_points'), newest: one('SELECT MAX(at) FROM location_points'),
        forgotten: one('SELECT COUNT(*) FROM location_forgotten'),
        rest: [one("SELECT COUNT(*) || ' ' || MAX(updated_at) FROM location_visits"), one("SELECT COUNT(*) || ' ' || MAX(updated_at) FROM location_trips"), one('SELECT MAX(id) FROM place_revisions')].join('/'),
    };
}

function current(db) {
    const now = signs(db);
    if (!kept || kept.db !== db || now.points < kept.signs.points || now.forgotten !== kept.signs.forgotten) {
        kept = { db, trips: new Map(), nodes: [], nodesIn: new Map(), chunks: new Map(), answers: new Map(), learned: '', busy: Promise.resolve() };
    }
    kept.signs = now;
    kept.key = JSON.stringify(now);
    return kept;
}

/* ---------- trips ---------- */

function nodeNear(mem, p) {
    let [best, nearest] = [-1, NODE_M];
    for (const key of NODES.around(p.lat, p.lon)) {
        for (const id of mem.nodesIn.get(key) ?? []) {
            const d = dist(mem.nodes[id], p);
            if (d < nearest) [best, nearest] = [id, d];
        }
    }
    return best;
}

function* stepsOf(points) {
    for (let i = 1; i < points.length; i += 1) {
        const [a, b] = [points[i - 1], points[i]];
        const jump = b.at - a.at > locationMap.JUMP.ms && dist(a, b) > locationMap.JUMP.metres; // nobody knows the way
        yield { a, b, jump };
    }
}

// Knots along the roads, NODE_M apart: made where a trip is the first to pass
function addNodes(mem, points) {
    for (const { a, b, jump } of stepsOf(points)) {
        if (jump) continue;
        for (const p of between(a, b, STEP_M)) {
            if (nodeNear(mem, p) >= 0) continue;
            const key = NODES.at(p.lat, p.lon);
            if (!mem.nodesIn.has(key)) mem.nodesIn.set(key, []);
            mem.nodesIn.get(key).push(mem.nodes.length);
            mem.nodes.push({ lat: p.lat, lon: p.lon });
        }
    }
}

const PAIR = 2 ** 26;
// The pieces between knots a trip used, each once
function piecesOf(mem, points) {
    const found = new Set();
    let last = -1;
    for (const { a, b, jump } of stepsOf(points)) {
        if (jump) { last = -1; continue; }
        for (const p of between(a, b, STEP_M)) {
            const id = nodeNear(mem, p);
            if (id >= 0 && last >= 0 && id !== last) found.add(Math.min(id, last) * PAIR + Math.max(id, last));
            last = id;
        }
    }
    return [...found];
}

function timeOf(points) {
    const found = new Map();
    for (const { a, b, jump } of stepsOf(points)) {
        if (!jump) for (const p of between(a, b, HEAT_M / 4)) add(found, HEAT.at(p.lat, p.lon), (b.at - a.at) * p.share);
    }
    return [...found];
}

// Knots of all new trips first, then their pieces: so all of them see the same knots
async function learn(mem, now) {
    const { db, key } = mem;
    if (mem.learned === key) return;
    let since = Date.now();
    const rest = async () => {
        if (Date.now() - since < WORK_MS) return;
        await new Promise((go) => { setImmediate(go); });
        since = Date.now();
    };
    const rows = db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM location_points p WHERE p.at BETWEEN t.start_at AND COALESCE(t.end_at, @now)) AS inside
        FROM ${WAYS} t WHERE t.mode != 'flight' AND t.flight_id IS NULL ORDER BY t.start_at`).all({ now });
    const there = new Set(rows.map((r) => r.id));
    for (const id of mem.trips.keys()) if (!there.has(id)) mem.trips.delete(id);
    const made = [];
    for (const t of rows) {
        const state = `${t.updated_at} ${t.inside}`;
        if (mem.trips.get(t.id)?.state === state) continue;
        const { points, exact } = locationMap.pathOf(db, t, now);
        const trip = { state, start_at: t.start_at, exact, time: exact ? timeOf(points) : [], pieces: [] };
        if (exact) addNodes(mem, points);
        made.push([t.id, trip, exact ? points.map(({ lat, lon, at }) => ({ lat, lon, at })) : []]);
        await rest();
    }
    for (const [id, trip, points] of made) {
        trip.pieces = piecesOf(mem, points);
        mem.trips.set(id, trip);
        await rest();
    }
    mem.learned = key;
}

/* ---------- squares he has been in ---------- */

// [square, first time] of each month of points. Not from the air, and nothing between two points with a forgotten time between them.
function firstTimes(mem) {
    const { db, chunks } = mem;
    const flights = db.prepare("SELECT start_at AS a, COALESCE(end_at, start_at) AS b FROM location_trips WHERE mode = 'flight' OR flight_id IS NOT NULL ORDER BY start_at").all();
    const forgotten = db.prepare('SELECT from_at AS a, to_at AS b FROM location_forgotten ORDER BY from_at').all();
    const read = db.prepare('SELECT at, lat, lon, speed FROM location_points WHERE at >= ? AND at < ? AND (accuracy IS NULL OR accuracy <= ?) ORDER BY at');
    const all = new Map();
    for (const c of db.prepare(`SELECT at / ${CHUNK_MS} AS n, COUNT(*) AS points, MAX(at) AS newest FROM location_points GROUP BY 1 ORDER BY 1`).all()) {
        const [lo, hi] = [c.n * CHUNK_MS, (c.n + 1) * CHUNK_MS];
        const flown = flights.filter((f) => f.a < hi && f.b > lo);
        const walls = forgotten.filter((f) => f.a < hi && f.b >= lo);
        const state = JSON.stringify([c, flown, walls]);
        if (chunks.get(c.n)?.state !== state) {
            const first = new Map();
            const seen = (p, at) => { const key = EXPLORED.at(p.lat, p.lon); if (!first.has(key)) first.set(key, at); };
            let last = null;
            for (const p of read.iterate(lo, hi, GOOD_ACCURACY_M)) {
                if (p.speed > IN_THE_AIR || flown.some((f) => p.at > f.a && p.at < f.b)) { last = null; continue; }
                if (last && walls.some((w) => w.a < p.at && w.b > last.at)) last = null;
                if (last && p.at - last.at <= DENSE_MS && dist(last, p) <= IN_THE_AIR * Math.max(1, (p.at - last.at) / 1000)) for (const q of between(last, p, EXPLORED_M / 4)) seen(q, p.at);
                seen(p, p.at);
                last = p;
            }
            chunks.set(c.n, { state, first });
        }
        for (const [key, at] of chunks.get(c.n).first) if (!all.has(key)) all.set(key, at);
    }
    return all;
}

/* ---------- the time asked for ---------- */

const plus = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

function rangeOf(db, range, date, now) {
    const zone = tz.hubTz(db, new Date(now));
    const today = tz.todayIn(zone, new Date(now));
    const oldest = db.prepare('SELECT MIN(at) AS at FROM (SELECT MIN(at) AS at FROM location_points UNION ALL SELECT MIN(start_at) FROM location_visits)').get().at;
    const first = oldest === null ? null : tz.todayIn(zone, new Date(oldest));
    const asked = date ?? today;
    let [from, to] = [first ?? today, today];
    if (range === 'week') { from = plus(asked, -((new Date(`${asked}T00:00:00Z`).getUTCDay() + 6) % 7)); to = plus(from, 6); }
    if (range === 'month') { from = `${asked.slice(0, 7)}-01`; to = plus(`${plus(from, 31).slice(0, 7)}-01`, -1); }
    const lo = range === 'all' ? oldest ?? now : locationDays.dayBounds(db, from, now).lo;
    const hi = range === 'all' ? now : locationDays.dayBounds(db, to, now).hi;
    return { lo, hi, words: { range, date: asked, from, to, today, first } };
}

// Places, airports and unnamed spots of that time, the most time first
function placesIn(db, lo, hi, now) {
    const time = (v) => Math.max(0, Math.min(hi, v.end_at ?? now) - Math.max(lo, v.start_at));
    const visits = locationMap.placed(db, locationDays.spanOf(db, lo, hi, now).visits, lo, hi, now);
    const found = locationMap.placesOf(visits).map(({ key, type, stays }) => {
        const v = stays.filter((s) => s.lat !== null && s.lon !== null).reduce((a, b) => (a && time(a) >= time(b) ? a : b), null);
        return { key, type, name: stays[0].name, place_kind: stays[0].place_kind, lat: v?.lat ?? null, lon: v?.lon ?? null, ms: stays.reduce((n, s) => n + time(s), 0) };
    });
    return { visits, time, places: found.filter((p) => p.lat !== null && p.ms > 0).sort((a, b) => b.ms - a.ms).slice(0, MAX_PLACES) };
}

// [west, south, east, north] of what lies around the place with the most time, without a few far ends. spots: [{ lat, lon, weight }]
function areaOf(spots, around) {
    const centre = around[0] ?? spots.reduce((a, b) => (a && a.weight >= b.weight ? a : b), null);
    if (!centre) return null;
    const near = spots.filter((s) => dist(s, centre) <= AREA_M);
    const ends = (field) => {
        const list = near.map((s) => [s[field], s.weight]).sort((a, b) => a[0] - b[0]);
        const cut = list.reduce((n, [, w]) => n + w, 0) * EDGE;
        const from = (l) => { let n = 0; return (l.find(([, w]) => { n += w; return n >= cut; }) ?? [centre[field]])[0]; };
        const all = [from(list), from([...list].reverse()), ...[centre, ...around.slice(0, 4).filter((p) => dist(p, centre) <= AREA_M)].map((p) => p[field])];
        return [Math.min(...all), Math.max(...all)];
    };
    const [[south, north], [west, east]] = [ends('lat'), ends('lon')];
    return [west, south, east, north].map((n) => round(n, 5));
}

// Reads the trips, answers from memory while nothing has changed, and starts again when a time was forgotten meanwhile
async function answer(view, make, db, range = 'month', date, now = Date.now()) {
    for (;;) {
        const mem = current(db);
        const time = rangeOf(db, range, date, now);
        const name = [view, ...Object.values(time.words)].join(' ');
        const old = mem.answers.get(name);
        if (old?.key === mem.key) return old.out;
        const { key } = mem;
        mem.busy = mem.busy.catch(() => {}).then(() => learn(mem, now));
        await mem.busy;
        if (current(db) !== mem || mem.key !== key) continue;
        const within = [...mem.trips.values()].filter((t) => t.start_at < time.hi && (view === 'explored' || t.start_at >= time.lo));
        const out = { ...time.words, trips: { all: within.length, exact: within.filter((t) => t.exact).length }, ...make(mem, time, within, now) };
        mem.answers.delete(name);
        mem.answers.set(name, { key, out });
        if (mem.answers.size > MAX_ANSWERS) mem.answers.delete(mem.answers.keys().next().value);
        return out;
    }
}

/* ---------- heat ---------- */

// cells: [lon, lat, minutes] of each square of 100 m. A trip counts in the range it began.
function heatOf({ db, trips: known }, { lo, hi }, trips, now) {
    const { visits, time, places: found } = placesIn(db, lo, hi, now);
    const cells = new Map();
    // Where he moved around, his way has the time
    for (const v of visits) if (!known.get(`visit-${v.id}`)?.exact && v.lat !== null && v.lon !== null && time(v)) add(cells, HEAT.at(v.lat, v.lon), time(v));
    for (const t of trips) for (const [key, ms] of t.time) add(cells, key, ms);
    const list = [...cells].sort((a, b) => b[1] - a[1]).slice(0, MAX_CELLS).map(([key, ms]) => ({ ...middleOf(HEAT.box(key)), ms }));
    return {
        cells: list.map((c) => [round(c.lon, 5), round(c.lat, 5), round(c.ms / MIN, 2)]), places: found,
        bounds: areaOf(list.map((c) => ({ ...c, weight: Math.log1p(c.ms / MIN) })), found),
    };
}

/* ---------- habits ---------- */

// Pieces with the same number, one after the other, become one line: [{ n, line: [[lon, lat]] }], the most used last so that it is drawn on top
function roadsOf(nodes, trips) {
    const count = new Map();
    for (const t of trips) for (const piece of t.pieces) add(count, piece, 1);
    const at = new Map();
    const ends = (piece) => [Math.floor(piece / PAIR), piece % PAIR];
    for (const piece of count.keys()) for (const id of ends(piece)) { if (!at.has(id)) at.set(id, []); at.get(id).push(piece); }
    const used = new Set();
    const follow = (piece, from) => {
        const out = [];
        for (let [p, id] = [piece, from]; ;) {
            const next = at.get(id).length === 2 && at.get(id).find((q) => q !== p && !used.has(q) && count.get(q) === count.get(p));
            if (!next) return out;
            used.add(next);
            const [a, b] = ends(next);
            [p, id] = [next, a === id ? b : a];
            out.push(id);
        }
    };
    const lines = [];
    for (const [piece, n] of count) {
        if (used.has(piece)) continue;
        used.add(piece);
        const [a, b] = ends(piece);
        const after = follow(piece, b);
        let metres = 0;
        const path = [...follow(piece, a).reverse(), a, b, ...after].map((id, i, all) => {
            if (i) metres += dist(nodes[all[i - 1]], nodes[id]);
            return { ...nodes[id], at: metres };
        });
        lines.push({ n, metres, path: locationMap.thin(path) });
    }
    return lines.sort((a, b) => b.n - a.n || b.metres - a.metres).slice(0, MAX_LINES).reverse();
}

function tagsOf(lines) {
    const tags = [];
    for (const { n, metres, path } of [...lines].reverse()) {
        if (n < MIN_TRIPS || tags.length === MAX_TAGS) break;
        const i = path.findIndex((p) => p.at >= metres / 2);
        const [a, b] = [path[Math.max(0, i - 1)], path[i]];
        const f = b.at > a.at ? (metres / 2 - a.at) / (b.at - a.at) : 0;
        const tag = { lat: round(a.lat + (b.lat - a.lat) * f, 5), lon: round(a.lon + (b.lon - a.lon) * f, 5), n };
        // The number changes by one or two along the same road: that is not worth another tag
        if (!tags.some((t) => dist(t, tag) < TAG_APART_M || (t.n - n <= t.n * 0.1 && dist(t, tag) < TAG_APART_M * 5))) tags.push(tag);
    }
    return tags;
}

// From one stay to the next, also when he changed from driving to walking: the trips between them are one journey
function journeysOf(trips) {
    const found = [];
    let open = null;
    for (const t of trips) {
        if (t.from_visit_id) open = { from: t.from_visit_id, start_at: t.start_at, parts: [] };
        else if (open && t.start_at - open.parts[open.parts.length - 1].end_at > CHANGE_MS) open = null;
        if (!open) continue;
        open.parts.push(t);
        if (t.end_at === null || t.flight_id || t.mode === 'flight') open = null;
        else if (t.to_visit_id) { found.push({ ...open, to: t.to_visit_id, ms: t.end_at - open.start_at }); open = null; }
    }
    return found.map((j) => ({ ...j, mode: j.parts.reduce((a, b) => (b.end_at - b.start_at > a.end_at - a.start_at ? b : a)).mode }));
}

function pairsOf(db, lo, hi, now) {
    const span = locationDays.spanOf(db, lo - DAY, hi + DAY, now);
    const placeOf = new Map(locationMap.placesOf(locationMap.placed(db, span.visits, lo - DAY, hi + DAY, now)).flatMap(({ key, stays }) => stays.map((v) => [v.id, { key, name: stays[0].name, place_kind: stays[0].place_kind }])));
    const pairs = new Map();
    for (const j of journeysOf(span.trips).filter((x) => x.start_at >= lo && x.start_at < hi)) {
        const [from, to] = [placeOf.get(j.from), placeOf.get(j.to)];
        if (!from || !to || from.key === to.key) continue;
        const key = `${from.key} ${to.key}`;
        if (!pairs.has(key)) pairs.set(key, { key, from, to, all: [] });
        pairs.get(key).all.push(j);
    }
    const zones = new Map();
    const hourOf = (at) => {
        const day = Math.floor(at / DAY);
        if (!zones.has(day)) zones.set(day, tz.hubTz(db, new Date(at)));
        return tz.hourIn(zones.get(day), new Date(at));
    };
    return [...pairs.values()].filter((p) => p.all.length >= MIN_TRIPS).map(({ all, ...pair }) => {
        const modes = new Map();
        for (const j of all) add(modes, j.mode, 1);
        const byHour = new Map();
        if (all.length >= MIN_TRIPS_HOURS) for (const j of all) { const h = hourOf(j.start_at); byHour.set(h, [...(byHour.get(h) ?? []), j.ms]); }
        const hours = [...byHour].filter(([, list]) => list.length >= MIN_IN_HOUR).map(([hour, list]) => ({ hour, n: list.length, ms: median(list) })).sort((a, b) => a.hour - b.hour);
        return {
            ...pair, n: all.length, ms: median(all.map((j) => j.ms)), mode: [...modes].sort((a, b) => b[1] - a[1])[0][0],
            hours: hours.length > 1 ? hours : [], slowest: hours.length > 1 ? hours.reduce((a, b) => (b.ms > a.ms ? b : a)).hour : null,
        };
    }).sort((a, b) => b.n - a.n);
}

function habitsOf({ db, nodes }, { lo, hi }, trips, now) {
    const { places: found } = placesIn(db, lo, hi, now);
    const lines = roadsOf(nodes, trips);
    return {
        roads: lines.map(({ n, path }) => ({ n, line: path.map((p) => [round(p.lon, 5), round(p.lat, 5)]) })), tags: tagsOf(lines), pairs: pairsOf(db, lo, hi, now), places: found,
        bounds: areaOf(lines.flatMap(({ n, path }) => path.map((p) => ({ lat: p.lat, lon: p.lon, weight: n }))), found),
    };
}

/* ---------- explored ---------- */

// Every square he had been in by the end of the range. rows: [south, north, [[west, east], ...]] from south to north, squares side by side put
// together. fresh: [west, south, east, north] of the ones he was in for the first time in the range; over all time that says nothing.
function exploredOf(mem, { lo, hi, words }, trips, now) {
    const { db } = mem;
    const { places: found } = placesIn(db, lo, hi, now);
    const rows = new Map();
    const fresh = [];
    const spots = [];
    for (const [key, at] of firstTimes(mem)) {
        if (at >= hi) continue;
        const box = EXPLORED.box(key);
        spots.push({ ...middleOf(box), weight: 1 });
        if (!rows.has(box.row)) rows.set(box.row, []);
        rows.get(box.row).push(box);
        if (at >= lo && words.range !== 'all') fresh.push([box.west, box.south, box.east, box.north]);
    }
    const joined = [...rows].sort((a, b) => a[0] - b[0]).map(([, boxes]) => {
        const runs = [];
        for (const { west, east } of boxes.sort((a, b) => a.west - b.west)) {
            if (runs.length && runs[runs.length - 1][1] === west) runs[runs.length - 1][1] = east;
            else runs.push([west, east]);
        }
        return [boxes[0].south, boxes[0].north, runs];
    });
    return { rows: joined, fresh, counts: { squares: spots.length, fresh: fresh.length }, places: found, bounds: areaOf(spots, found) };
}

module.exports = {
    RANGES, clear,
    heat: (...ask) => answer('heat', heatOf, ...ask),
    habits: (...ask) => answer('habits', habitsOf, ...ask),
    explored: (...ask) => answer('explored', exploredOf, ...ask),
    kept: () => kept, // for the tests
};
