// The way he usually takes, for the stretches of a trip without points: the phone wakes up a few hundred metres after he left. Worked out from
// the recorded stretches of his other trips, never from outside. A guess is drawn as one, is not stored and teaches nothing.
//
// What the trips teach is kept in memory, and only new or changed ones are read again. Forgetting a time takes what it taught.
//
// PRIVACY: positions here are for the admin pages only, never /hub or MCP, errors or logs.
const { WAYS, dist, pathOf } = require('./locationPath');

const HOLE_M = 150;                     // a longer step is a stretch without points, a shorter one follows the way and teaches it
const AWAKE_MS = 15 * 1000;             // between points this close the phone was awake: he was only fast
const NEAR_M = 100;                     // from an end of the hole to the way
const NEAR_STAY_M = 150;                // the same at a stay: its position is rough, and a trip ends where the stay begins
const LONGEST = { times: 2, more: 300 }; // against the straight line
const SAME_M = 60;                      // ways this near to each other all along are the same way
const SAMPLES = 12;                     // places along a way where that is checked
const MAX_ASKED = 120;                  // trips that say which way is the most travelled, the newest first
const CHUNK = 16;                       // steps of a stretch that share a box, to pass over what is far away
const WORK_MS = 20;                     // then others get their turn
const M_PER_DEGREE = 111195;

const KINDS = { drive: 'road', bus: 'road', walk: 'foot', run: 'foot', bike: 'bike', train: 'train' };

const guessed = (p) => Boolean(p.stay || p.reported); // no point of the phone on the way
const nearOf = (p) => (guessed(p) ? NEAR_STAY_M : NEAR_M);

/* ---------- what the trips teach ---------- */

function stretchOf(points) {
    const at = [0]; // metres from its start
    for (let i = 1; i < points.length; i += 1) at.push(at[i - 1] + dist(points[i - 1], points[i]));
    const boxes = [];
    for (let i = 0; i < points.length - 1; i += CHUNK) {
        const some = points.slice(i, i + CHUNK + 1);
        const [lats, lons] = [some.map((p) => p.lat), some.map((p) => p.lon)];
        boxes.push({ south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) });
    }
    return { points, at, boxes };
}

// The stretches of a trip with short steps. Only points of the phone: not the middle of a stay, nor what a visit report says.
function stretchesOf(points) {
    const runs = [];
    let last = null;
    for (const point of points) {
        if (guessed(point)) continue;
        const p = { lat: point.lat, lon: point.lon };
        if (last && dist(last, p) <= HOLE_M) runs[runs.length - 1].push(p); else runs.push([p]);
        last = p;
    }
    return runs.filter((r) => r.length > 1).map(stretchOf);
}

let kept = null; // { db, key, trips: id -> { state, start_at, end_at, kind, stretches }, kinds: kind -> its trips, the newest first }

function keyOf(db) {
    const one = (sql) => db.prepare(sql).pluck().get();
    return [one("SELECT COUNT(*) || ' ' || MAX(at) FROM location_points"), one("SELECT COUNT(*) || ' ' || MAX(updated_at) FROM location_trips"), one("SELECT COUNT(*) || ' ' || MAX(updated_at) FROM location_visits WHERE activity IS NOT NULL"), one('SELECT COUNT(*) FROM location_forgotten')].join('/');
}

function* learn(db, now) {
    const key = keyOf(db);
    if (kept?.db !== db) kept = { db, key: null, trips: new Map(), kinds: new Map() };
    if (kept.key === key) return;
    const mem = kept;
    const rows = db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM location_points p WHERE p.at BETWEEN t.start_at AND COALESCE(t.end_at, @now)) AS inside
        FROM ${WAYS} t WHERE t.flight_id IS NULL AND t.mode IN (${Object.keys(KINDS).map((m) => `'${m}'`).join(', ')}) ORDER BY t.start_at DESC`).all({ now });
    const there = new Set(rows.map((r) => r.id));
    for (const id of mem.trips.keys()) if (!there.has(id)) mem.trips.delete(id);
    for (const t of rows) {
        const state = [t.updated_at, t.start_at, t.end_at, t.mode, t.inside].join(' ');
        if (mem.trips.get(t.id)?.state === state) continue;
        mem.trips.set(t.id, { id: t.id, state, start_at: t.start_at, end_at: t.end_at, kind: KINDS[t.mode], stretches: stretchesOf(pathOf(db, t, now).points) });
        yield;
    }
    mem.kinds.clear();
    for (const t of [...mem.trips.values()].sort((a, b) => b.start_at - a.start_at)) {
        if (!mem.kinds.has(t.kind)) mem.kinds.set(t.kind, []);
        if (t.stretches.length) mem.kinds.get(t.kind).push(t);
    }
    mem.key = key;
}

// Reads what is new with pauses. Without it the first answer after a start would hold up everything else.
let busy = Promise.resolve();
function ready(db, now = Date.now()) {
    busy = busy.catch(() => {}).then(async () => {
        let since = Date.now();
        // eslint-disable-next-line no-unused-vars
        for (const _ of learn(db, now)) {
            if (Date.now() - since < WORK_MS) continue;
            await new Promise((go) => { setImmediate(go); });
            since = Date.now();
        }
    });
    return busy;
}

// The same at once, before an answer: with `ready` first there is little left to read
// eslint-disable-next-line no-unused-vars, no-empty
function refresh(db, now = Date.now()) { for (const _ of learn(db, now)) {} }

// Everything a trip that touches this time taught
function forget(lo, hi) {
    if (!kept) return;
    const gone = (t) => t.start_at <= hi && (t.end_at ?? hi) >= lo;
    for (const t of kept.trips.values()) if (gone(t)) kept.trips.delete(t.id);
    for (const [kind, list] of kept.kinds) kept.kinds.set(kind, list.filter((t) => !gone(t)));
    kept.key = null;
}

/* ---------- finding a way ---------- */

// Where a stretch comes near p: the nearest spot of each time it passes, [{ step, at (metres from its start), lat, lon, d }]
function passes({ points, at, boxes }, p, within) {
    const wide = M_PER_DEGREE * Math.max(0.01, Math.cos((p.lat * Math.PI) / 180));
    const [dLat, dLon] = [within / M_PER_DEGREE, within / wide];
    const found = [];
    let before = -2; // the last step that was near
    for (let n = 0; n < boxes.length; n += 1) { // plain loops: this runs for every trip of years
        const box = boxes[n];
        if (p.lat < box.south - dLat || p.lat > box.north + dLat || p.lon < box.west - dLon || p.lon > box.east + dLon) continue;
        for (let i = n * CHUNK; i < Math.min(points.length - 1, (n + 1) * CHUNK); i += 1) {
            const a = points[i];
            const b = points[i + 1];
            const ax = (a.lon - p.lon) * wide;
            const ay = (a.lat - p.lat) * M_PER_DEGREE;
            const x = (b.lon - a.lon) * wide;
            const y = (b.lat - a.lat) * M_PER_DEGREE;
            const long = x * x + y * y;
            const f = long ? Math.min(1, Math.max(0, -(ax * x + ay * y) / long)) : 0;
            const d = Math.sqrt((ax + x * f) ** 2 + (ay + y * f) ** 2);
            if (d > within) continue;
            if (i !== before + 1) found.push({ d: Infinity });
            before = i;
            if (d < found[found.length - 1].d) found[found.length - 1] = { step: i, at: at[i] + (at[i + 1] - at[i]) * f, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f, d };
        }
    }
    return found;
}

// The shortest way of a trip from a to b, in the direction he drove when there is one: { same, metres, cut } or null
function wayOf(trip, a, b, straight) {
    let best = null;
    for (const s of trip.stretches) {
        const from = passes(s, a, nearOf(a));
        const to = from.length ? passes(s, b, nearOf(b)) : [];
        for (const f of from) {
            for (const t of to) {
                const taught = Math.abs(t.at - f.at);
                const metres = f.d + taught + t.d;
                if (taught < straight / 2 || metres > straight * LONGEST.times + LONGEST.more) continue; // too little of it, or a detour
                const same = t.at > f.at;
                if (best && (best.same !== same ? best.same : best.metres <= metres)) continue;
                best = { same, metres, cut: [s, f, t] };
            }
        }
    }
    return best;
}

function cutOut([{ points }, from, to]) {
    const [first, last] = from.at <= to.at ? [from, to] : [to, from];
    const all = [first, ...points.slice(first.step + 1, last.step + 1), last].map(({ lat, lon }) => ({ lat, lon }));
    return first === from ? all : all.reverse();
}

const follows = (one, other) => {
    for (let i = 1; i < SAMPLES; i += 1) {
        const p = one.points[Math.floor((i * one.points.length) / SAMPLES)];
        if (!passes(other, p, SAME_M).length) return false;
    }
    return true;
};

// The most travelled way between the two, then the newest: its positions without a and b, or null
function between(list, a, b, own) {
    const straight = dist(a, b);
    const found = { true: [], false: [] };
    for (const trip of list) { // the newest first
        if (trip.id === own) continue;
        const way = wayOf(trip, a, b, straight);
        if (way) found[way.same].push(way);
        if (found.true.length === MAX_ASKED) break;
    }
    const ways = [];
    for (const { cut } of (found.true.length ? found.true : found.false).slice(0, MAX_ASKED)) {
        const one = stretchOf(cutOut(cut));
        const known = ways.find((w) => follows(one, w) && follows(w, one));
        if (known) known.n += 1; else ways.push({ ...one, n: 1 });
    }
    return ways.length ? ways.reduce((x, y) => (y.n > x.n ? y : x)).points : null;
}

/* ---------- a trip ---------- */

// The time of a hole is shared by length along its way
function timed(way) {
    const { at } = stretchOf(way);
    const [from, to, all] = [way[0].at, way[way.length - 1].at, at[at.length - 1]];
    return way.map(({ lat, lon }, i) => ({ lat, lon, at: from + ((to - from) * at[i]) / all }));
}

// points: from pathOf, after `refresh`. Null, or { parts: [{ likely, points }], more }: the whole way, and the metres it is longer than with straight lines.
function fill(trip, points) {
    const kind = trip.flight_id ? undefined : KINDS[trip.mode];
    const isHole = (a, b) => dist(a, b) > HOLE_M && (guessed(a) || guessed(b) || b.at - a.at > AWAKE_MS);
    if (!kind || !points.some((p, i) => i && isHole(points[i - 1], p))) return null;
    const list = kept?.kinds.get(kind) ?? [];
    const parts = [];
    let [open, more] = [points.slice(0, 1), 0];
    const close = () => { if (open.length > 1) parts.push({ likely: false, points: open }); };
    for (let i = 1; i < points.length; i += 1) {
        const [a, b] = [points[i - 1], points[i]];
        const way = isHole(a, b) && between(list, a, b, trip.id);
        if (!way) { open.push(b); continue; }
        close();
        const likely = timed([a, ...way, b]);
        more += stretchOf(likely).at.pop() - dist(a, b);
        parts.push({ likely: true, points: likely });
        open = [b];
    }
    close();
    return parts.some((p) => p.likely) ? { parts, more } : null;
}

module.exports = { fill, ready, refresh, forget };
