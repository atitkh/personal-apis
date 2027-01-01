// Visits and trips (migration 073), worked out from the location points by fixed rules, no model. fromPoints() is the whole of it and knows no
// database; workOut() reads what it needs and stores the difference; later() is called when points came in; dayOf() reads one local date.
//
// A STAY is, best first (`how`): "reported" arrival and leaving from Overland; "reports" close together over 20 minutes; "silence" of Overland,
//   which only sends a point an hour while he is still; "wifi", one position and the same access point for 20 minutes; "flight", at the airport
//   until it left or since it landed. A single other report is passing through and leaves no row. "wifi-name": named by its access point.
// NEIGHBOURS: within STAY_RADIUS_M everything is one stay, unless the points say he was next door to a saved place (nextDoor): 20 minutes of
//   accurate points at one spot outside its circle, or an arrival reported there, and none of its access points seen in that time.
// An ACCESS POINT seen in WIFI_VISITS earlier visits of one place and none of another puts him there, also with a rough position (knownFrom).
// A NETWORK Atit put at a place by hand counts there from its first sight, for all its access points, and before what visits taught. A good
//   position clearly elsewhere still wins: a hotspot, a router that moved (reaches).
// TWO SAVED PLACES within STAY_RADIUS_M are two stays when the Wi-Fi knows them apart (clash): one ends where the other begins.
// A NAME is a radius rule of a place, else a place whose access point it is, else an airport, else none. Between two such neighbours the Wi-Fi decides.
// A SHORT WAY, under TRIP_M, is a trip when it leads from one stay to another one with a different name (shortWay). About one place it never is.
// A TRIP is only what the points show. Two reports with a long time between them say nothing about the way: no row, dayOf() calls it unknown.
// Moving around in one area on foot or by bike, come to and left another way, is a visit with what he did there (services/locationAreas.js).
// Nothing leads across a time Atit had the hub forget (location_forgotten).
// Rows with edited = 1 stay as they are and the others make room. A mode Atit answered (mode_by "atit") stays with its trip.
//
// PRIVACY: positions and Wi-Fi are for the admin pages only; dayOf() returns neither and nothing here logs them. All times are UTC milliseconds.
const { gather, movedOf } = require('./locationAreas');
const places = require('./places');
const tz = require('./lib/tz');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const MAIN = 'overland';               // comes first; any other source fills its gaps
const BAD_ACCURACY_M = 200;            // a cell tower or a guess: would move him streets away
const STAY_RADIUS_M = 200;             // a building and its car park, plus what GPS is off indoors
const THERE_M = 60;                    // this near to a reported stay he is at it, further off within STAY_RADIUS_M he may still be on the road
const STAY_MS = 20 * MIN;              // rule 1: longer than fuel or a long red light
const REPORTED_MS = 5 * MIN;           // the phone itself said arrived and left, so shorter counts too
const MAIN_GAP_MS = 135 * MIN;         // Overland sends one point an hour while still: one lost is fine, two are missing data
const OTHER_GAP_MS = 3 * HOUR;         // half the reports of Home Assistant are more than 75 minutes apart
const SAME_PLACE_MS = 24 * HOUR;       // at the same spot before and after a gap up to this long he was there all the time, when nothing says otherwise
const SILENT_MS = 12 * HOUR;           // and the phone was never silent for longer than this in it: a night, not a day out
const COVERED_MS = 75 * MIN;           // Overland points this close leave no gap for another source to fill
const SAME_TIME_MS = 5 * MIN;          // another source this near to an Overland point tells the same, a little late
const EXCURSION_MS = 5 * MIN;          // away and back within this is GPS, not a trip
const DENSE_MS = 2 * MIN;              // points this close follow a movement
const SILENCE_M = 2000;                // Overland wakes up within this distance of where he was still
const LEG_MS = 10 * MIN;               // points this close together show a way
const LONG_LEG_MS = 60 * MIN;          // further apart they do only when he had to keep moving to get there:
const LONG_LEG_SPEED = 5;              // m/s in a straight line
const TRIP_M = 250;                    // less is moving about the same spot
const WAY_ACCURACY_M = 25;             // a shorter way counts between two stays, when points this good show it
const WAY_POINTS = 3;                  // and this many of them on the way each get him on
const WAY_ON_M = 3;                    // by this much: indoors GPS wanders further, but does not keep going one way
const WAY_SPEED = 0.5;                 // m/s: going somewhere, when the phone has no word for it
const FLICKER_MS = 2 * MIN;            // the phone's guess changes for a moment at a light or a turn
const SWAP_MS = 3 * MIN;               // from a bike into a car he stands still or walks this long; without it the phone guessed wrong in slow traffic
const SURE_MS = 15 * MIN;              // a bike or a drive this long is no wrong guess
const FAST = 8.5;                      // m/s: a tenth of a way this fast is no bike, when the phone is not sure
const STEP_M = 20;                     // shorter steps are GPS noise and would add up to a longer way
const DRIVE_SPEED = 3;                 // m/s: faster than walking, so not a part of a stay
const MAX_SPEED = { walk: 3.5, run: 7, bike: 15 }; // m/s: faster, and the phone's word is wrong (walking in a train)
const AIRPORT_M = 2000;                // without a flight: small, or everything near an airport is one
const AIRPORT_FLIGHT_M = 6000;         // with a flight: the coordinates are the middle of the field, terminals are far from it
const AIRPORT_TIME_MS = 6 * HOUR;      // how long before leaving or after landing a flight speaks for its airport
const FLIGHT_SPEED = 80;               // m/s: in the air
const WIFI_VISITS = 2;                 // visits of one place that must have seen an access point
const HELD_MS = 5 * MIN;               // the most one step between two points counts towards 20 minutes next door: a few points an hour apart are GPS indoors
const WIFI_DAYS = 180;                 // access points get replaced, and older visits make the search slow
// A drive that may be a train. A steady motorway drive looks the same, so ask only when it is far too fast for a car, or when it is steady and
// fast, he walked to it and away from it, and neither end is a saved place, where a car would be. Slow and short trains are missed.
const ASK = { tooFast: 50, tooFastPoints: 3, distance: 15000, ms: 20 * MIN, speed: 20, points: 10, steady: 0.75, walk: 4 * MIN };

// A point at the moment one visit ends and the next begins is the next one's: where he was seen to be, not where he had been
const ONLY_THERE = 'NOT (p.at = v.end_at AND EXISTS (SELECT 1 FROM location_visits w WHERE w.start_at = v.end_at AND w.id != v.id))';
const MARGIN_MS = 12 * HOUR;           // looked at on both sides of the window, doubled while something reaches the edge
const MAX_MARGIN_MS = 512 * DAY;
const DELAY_MS = 60 * 1000;            // a phone that empties its queue sends many batches in a row
const SHOWN_GAP_MS = 5 * MIN;          // a shorter hole in a day is not worth a line

const MOTIONS = [[/driving|automotive/, 'drive'], [/cycling/, 'bike'], [/running/, 'run'], [/walking/, 'walk']]; // the first that fits: "driving,stationary" is a red light
const TRIP_MODES = {
    walk: 'walk', walking: 'walk', run: 'run', running: 'run', bicycle: 'bike', bike: 'bike', cycling: 'bike', car: 'drive', drive: 'drive', driving: 'drive', taxi: 'drive',
    train: 'train', tram: 'train', metro: 'train', subway: 'train', monorail: 'train', bus: 'bus', plane: 'flight', flight: 'flight',
};
const CONFIDENCE = { reported: 0.95, flight: 0.9, reports: 0.8, area: 0.8, silence: 0.7, wifi: 0.7, 'wifi-name': 0.6 };

/* ---------- small helpers ---------- */

const dist = (a, b) => places.haversine(a.lat, a.lon, b.lat, b.lon);
const motionOf = (p) => (MOTIONS.find(([re]) => re.test(p.motion || '')) || [])[1] || null; // stationary and unknown say nothing about the way
const handMode = (p) => (p.trip_mode ? TRIP_MODES[p.trip_mode] || 'unknown' : null);
const fits = (mode, speed) => !(speed > (MAX_SPEED[mode] || Infinity));
const moving = (p) => p.speed > DRIVE_SPEED || (motionOf(p) === 'drive' && !/stationary/.test(p.motion) && p.speed !== 0);
const networkOf = (p) => p.wifi || p.bssid || null;
const errorOf = (p) => (p.byWifi ? p.error : p.accuracy || 0); // a position taken over from another point has the error of that one
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const overlap = (a, b) => Math.min(a.end, b.end) - Math.max(a.start, b.start);
const byStart = (a, b) => a.start - b.start || a.end - b.end;

/* ---------- which points count ---------- */

// Good positions in time order: Overland's, the others' in its gaps, and bad ones that share the access point of a good one near in time, or of
// the one before them that did: a night on the same Wi-Fi holds together. Without one, the circle of the place that `known` (point => place id)
// has for its access point. Those of the others too only where Overland has a gap.
function usable(points, known = () => null, rules = []) {
    const sorted = [...points].sort((a, b) => a.at - b.at || (a.source === MAIN ? -1 : 1));
    const good = sorted.filter((p) => !(p.accuracy > BAD_ACCURACY_M));
    const main = good.filter((p) => p.source === MAIN && !p.visit);
    let i = 0;
    const wanted = (p) => {
        if (p.source === MAIN) return true;
        while (i < main.length && main[i].at <= p.at) i += 1;
        const [before, after] = [i ? main[i - 1].at : -Infinity, i < main.length ? main[i].at : Infinity];
        return after - before > COVERED_MS && p.at - before > SAME_TIME_MS && after - p.at > SAME_TIME_MS;
    };
    const kept = good.filter(wanted);
    i = 0;
    const plain = kept.filter((p) => !p.visit);
    const byWifi = [];
    let j = 0;
    for (const p of sorted) {
        while (j < plain.length && plain[j].at <= p.at) j += 1;
        if (!(p.accuracy > BAD_ACCURACY_M) || p.visit || !(p.bssid || p.wifi) || !wanted(p)) continue;
        const same = (g) => g && Math.abs(g.at - p.at) <= OTHER_GAP_MS && (p.bssid && g.bssid ? p.bssid === g.bssid : p.wifi && p.wifi === g.wifi) && dist(g, p) <= p.accuracy + STAY_RADIUS_M;
        const anchor = [plain[j - 1], plain[j], byWifi[byWifi.length - 1]].find(same);
        const place = anchor ? null : known(p);
        const circle = place === null ? null : rules.filter((r) => r.place_id === place && !r.exclude && dist(r, p) <= p.accuracy + r.radius_m + STAY_RADIUS_M).sort((a, b) => dist(a, p) - dist(b, p))[0];
        const spot = anchor || circle;
        if (spot) byWifi.push({ ...p, lat: spot.lat, lon: spot.lon, speed: null, motion: null, byWifi: true, error: anchor ? errorOf(anchor) : 0, put: !anchor || Boolean(anchor.put) });
    }
    const reports = kept.filter((p) => p.visit).map((p) => report(p, plain)).filter(Boolean);
    const ends = reports.flatMap((r) => [...new Set([r.start, r.end])].map((at) => ({ source: MAIN, at, lat: r.lat, lon: r.lon, accuracy: r.accuracy, speed: 0, reported: true })));
    return { points: [...plain, ...byWifi, ...ends].sort((a, b) => a.at - b.at), reports };
}

// A visit report comes late, so its own time says nothing once he has left. The phone rounds both times: where points show him elsewhere at
// an end, the end moves to the first or last point that is there. A time that is minutes early has him on the road close by: the line would jump to
// the stay and back.
function report(p, plain) {
    const sane = (t) => (t != null && t <= p.at + LEG_MS && t > p.at - 60 * DAY ? t : null);
    const [arrived, left] = [sane(p.arrived_at), sane(p.left_at)];
    let end = left ?? p.at;
    let start = Math.min(arrived ?? end, end);
    const inside = plain.filter((q) => q.at >= start && q.at <= end);
    const there = inside.filter((q) => dist(p, q) <= STAY_RADIUS_M);
    if (inside.length && !there.length) return null;
    if (inside.length && inside[0] !== there[0]) start = there[0].at;
    if (inside.length && inside[inside.length - 1] !== there[there.length - 1]) end = there[there.length - 1].at;
    const at = there.filter((q) => dist(p, q) <= THERE_M);
    if (at.length) {
        const [first, last] = [at[0], at[at.length - 1]];
        if (there[0] !== first && first.at - start <= LEG_MS) start = first.at;
        if (there[there.length - 1] !== last && end - last.at <= LEG_MS) end = last.at;
    }
    return { start, end, lat: p.lat, lon: p.lon, accuracy: p.accuracy, arrived: arrived !== null, full: arrived !== null && left !== null };
}

/* ---------- names ---------- */

// The place whose radius rule fits best, in the order of services/places.js: priority, the smaller circle, the older one.
function placeAt(p, rules) {
    const hits = rules.filter((r) => dist(p, r) <= r.radius_m);
    const out = new Set(hits.filter((r) => r.exclude).map((r) => r.place_id));
    const best = hits.filter((r) => !out.has(r.place_id)).sort((a, b) => b.priority - a.priority || a.radius_m - b.radius_m || a.place_id - b.place_id || a.id - b.id)[0];
    return best ? best.place_id : null;
}

// The airport of a flight that left or landed around that time.
function flightAirport(p, start, end, flights) {
    for (const f of flights) {
        if (dist(p, f.from) <= AIRPORT_FLIGHT_M && start <= f.end && end >= f.start - AIRPORT_TIME_MS) return f.from.iata;
        if (dist(p, f.to) <= AIRPORT_FLIGHT_M && start <= f.end + AIRPORT_TIME_MS && end >= f.start) return f.to.iata;
    }
    return null;
}

function nearestAirport(p, airports) {
    let best = null;
    for (const a of airports) {
        if (Math.abs(a.lat - p.lat) > 0.05) continue; // cheap: there are thousands
        const d = dist(p, a);
        if (d <= AIRPORT_M && (!best || d < best.d)) best = { d, iata: a.iata };
    }
    return best && best.iata;
}

const circlesOf = (rules, place) => rules.filter((r) => r.place_id === place && !r.exclude);

// Whether he can be at the place, as far as the position says
const reaches = (p, place, rules) => circlesOf(rules, place).some((r) => dist(r, p) <= r.radius_m + STAY_RADIUS_M + errorOf(p));

// One is a part of the other, like a building of a campus
const nested = (one, two, rules) => circlesOf(rules, one).some((a) => circlesOf(rules, two).some((b) => dist(a, b) <= Math.max(a.radius_m, b.radius_m)));

// The place of a stay: by its middle, or by the Wi-Fi where that knows better
function placeOfStay(s, rules) {
    const there = placeAt(s, rules);
    return s.place != null && (s.hand || (there !== null && !nested(there, s.place, rules))) ? s.place : there;
}

// Networks put at a place by hand: point => { place_id } or undefined. An access point that was seen with its name counts without it too.
function handFrom(byHand, points) {
    if (!byHand.length) return () => undefined;
    const of = new Map(byHand.map((h) => [h.network, h]));
    const names = new Map(points.filter((p) => p.bssid && p.wifi).map((p) => [p.bssid, p.wifi]));
    return (p) => of.get(p.wifi || names.get(p.bssid) || p.bssid);
}

// Access points and where visits saw them: { bssid, place_id, visit, at }, `at` when the visit ended. Answers (bssid, at) => the one place that
// visits before then know it from, or null.
function knownFrom(sightings) {
    const of = new Map();
    for (const s of sightings) {
        if (!of.has(s.bssid)) of.set(s.bssid, []);
        of.get(s.bssid).push(s);
    }
    return (bssid, at) => {
        const before = (of.get(bssid) || []).filter((s) => s.at <= at);
        const enough = new Set(before.map((s) => s.visit)).size >= WIFI_VISITS && before.every((s) => s.place_id === before[0].place_id);
        return enough ? before[0].place_id : null;
    };
}

/* ---------- flights ---------- */

// Flights that took place, with their times. A point on the ground at either airport knows better than a timetable. Left out when he was still
// around the origin after it landed: a flight in the hub counts as flown by its times alone.
function flown(flights, airports, points) {
    const at = new Map(airports.map((a) => [a.iata, a]));
    const out = [];
    for (const f of flights) {
        const [from, to] = [at.get(f.origin_iata), at.get(f.dest_iata)];
        let { start, end } = f;
        if (!from || !to || !(end > start)) continue;
        const near = (p, a) => dist(p, a) <= AIRPORT_FLIGHT_M && !(p.speed > 20);
        const inside = points.filter((p) => p.at > start && p.at < end);
        const last = inside.filter((p) => near(p, from)).pop();
        if (last) start = last.at;
        const first = inside.find((p) => p.at > start && near(p, to));
        if (first) end = first.at;
        const next = points.find((p) => p.at >= end);
        if (next && next.at - end <= OTHER_GAP_MS && dist(next, from) < dist(next, to)) continue;
        if (out.length && start < out[out.length - 1].end) continue;
        const air = points.filter((p) => p.at > start && p.at < end && p.speed != null).map((p) => p.speed);
        out.push({ id: f.id, start, end, from, to, distance: Math.round(f.distance_km ? f.distance_km * 1000 : dist(from, to)), top_speed: air.length ? Math.max(...air) : null });
    }
    return out;
}

/* ---------- stays ---------- */

// Points at a spot next to a saved place, not at it: point => its run. GPS wanders indoors, so a run counts only when it is clear of the circle by
// more than its own error, stays at one spot, and held for 20 minutes or has an arrival. A point in the circle or an access point of the place ends it.
function nextDoor(pts, { rules, reports, heard }) {
    const spots = new Map();
    const circles = rules.filter((r) => !r.exclude);
    for (const c of circles) {
        const clear = (p) => dist(p, c) > c.radius_m + (p.accuracy || 0);
        const wifi = heard.filter((p) => p.place_id === c.place_id).map((p) => p.at);
        const check = (run) => {
            const still = run.filter((p) => !moving(p) && clear(p));
            if (still.length < 2) return;
            const centre = { lat: median(still.map((p) => p.lat)), lon: median(still.map((p) => p.lon)) };
            const there = still.filter((p) => dist(p, centre) <= THERE_M);
            if (dist(centre, c) <= c.radius_m || there.length * 2 <= still.length) return;
            // A part of something bigger that is saved too, like a building of a campus
            if (circles.some((r) => r.place_id !== c.place_id && dist(r, c) <= r.radius_m && dist(r, centre) <= r.radius_m)) return;
            const held = there.reduce((sum, p, i) => sum + (i ? Math.min(p.at - there[i - 1].at, HELD_MS) : 0), 0);
            const arrived = () => reports.some((r) => r.arrived && clear(r) && r.start >= run[0].at && r.end <= run[run.length - 1].at && there.some((p) => !p.reported && dist(p, r) <= THERE_M));
            if (held >= STAY_MS || arrived()) for (const p of run) if (!spots.has(p)) spots.set(p, run);
        };
        let run = [];
        let w = 0;
        for (const p of pts) {
            const from = w;
            while (w < wifi.length && wifi[w] <= p.at) w += 1;
            const d = dist(p, c);
            const out = d > c.radius_m && d <= c.radius_m + STAY_RADIUS_M && placeAt(p, rules) !== c.place_id;
            if (run.length && (!out || w > from || p.at - run[run.length - 1].at > SILENT_MS)) { check(run); run = []; }
            if (out && wifi[w - 1] !== p.at) run.push(p);
        }
        check(run);
    }
    return spots;
}

// The way from stay a to stay b when it is too short for tripsOf: [first, last] as indexes of pts, or null. From where one ends and the other
// begins, back and on as long as the points get nearer to a and to b.
function shortWay(pts, a, b, rules) {
    const [from, to] = [placeOfStay(a, rules), placeOfStay(b, rules)];
    const apart = dist(a, b);
    if (from === to || (from !== null && to !== null && nested(from, to, rules)) || apart >= TRIP_M) return null;
    if (pts.slice(a.index[1], b.index[0] + 1).some((p) => dist(a.last, p) >= TRIP_M)) return null; // a trip like any other
    const good = pts.slice(a.index[0], b.index[1] + 1).filter((p) => p.source === MAIN && !p.byWifi && !p.reported && p.accuracy != null && p.accuracy <= WAY_ACCURACY_M);
    const seed = good.filter((p) => p.at <= a.last.at).length - 1;
    if (seed < 0) return null;
    const on = (p) => (dist(p, a) - dist(p, b)) / 2; // how far on the way, 0 in the middle
    const follow = (list, sign) => {
        const steps = [list[0]];
        for (const p of list) {
            const last = steps[steps.length - 1];
            if (Math.abs(p.at - last.at) > DENSE_MS) break;
            if ((on(p) - on(last)) * sign >= WAY_ON_M) steps.push(p);
        }
        return steps;
    };
    const steps = [...follow(good.slice(0, seed + 1).reverse(), -1).reverse(), ...follow(good.slice(seed), 1).slice(1)];
    const [first, last] = [steps[0], steps[steps.length - 1]];
    if (steps.length < WAY_POINTS + 2 || on(first) >= 0 || on(last) <= 0 || dist(first, last) * 2 < apart) return null;
    const way = good.filter((p) => p.at > first.at && p.at <= last.at);
    const goes = way.filter((p) => { const m = motionOf(p); return m ? fits(m, p.speed) : p.speed >= WAY_SPEED; });
    return goes.length * 2 > way.length ? [pts.indexOf(first), pts.indexOf(last)] : null;
}

// Stays among points without a flight between them; `before` and `after` are the flights around them.
function staysOf(pts, ctx, before, after) {
    const { rules, reports, flights, rough, forgotten, live } = ctx;
    const gapFine = (a, b) => b.at - a.at <= (a.source === MAIN && b.source === MAIN ? MAIN_GAP_MS : OTHER_GAP_MS) || reports.some((r) => r.start <= a.at && r.end >= b.at);
    // Rough positions between the two say nothing about where he was, but they can say that he was away
    const stayed = (a, b) => {
        if (b.at - a.at > SAME_PLACE_MS || moving(a) || forgotten.some((w) => w.start < b.at && w.end > a.at)) return false;
        const between = rough.filter((p) => p.at > a.at && p.at < b.at);
        return between.every((p) => dist(a, p) - p.accuracy <= STAY_RADIUS_M) && [...between, b].every((p, i) => p.at - (i ? between[i - 1] : a).at <= SILENT_MS);
    };
    const siteOf = (p) => placeAt(p, rules) ?? flightAirport(p, p.at, p.at, flights);
    const spots = nextDoor(pts, ctx);
    // Two different places: "wifi" when it knows both, "position" when a good one is in the circle of another place than the Wi-Fi says
    const clash = (a, b) => {
        if (a.wifi !== null && b.wifi !== null) return a.wifi !== b.wifi && (a.hand || b.hand || !nested(a.wifi, b.wifi, rules)) ? 'wifi' : null;
        const [heard, seen] = a.wifi !== null ? [a, b] : [b, a];
        if (heard.wifi === null || !seen.at || seen.at.place === null || seen.at.place === heard.wifi || nested(seen.at.place, heard.wifi, rules)) return null;
        return circlesOf(rules, heard.wifi).every((c) => dist(c, seen.at.p) > c.radius_m + errorOf(seen.at.p)) ? 'position' : null;
    };
    const take = (g, q) => {
        if (g.wifi === null) g.wifi = q.wifi;
        g.hand = g.hand || q.hand;
        if (g.at && q.at && g.at.place !== q.at.place) g.at = { ...g.at, place: null }; // GPS wandered: it says nothing
        else g.at = g.at || q.at;
    };
    const near = (a, b) => !clash(a, b) && (a.spot === b.spot || (a.wifi !== null && a.wifi === b.wifi)) && (dist(a, b) <= STAY_RADIUS_M || (a.site !== null && a.site === b.site)); // walking about a campus or a terminal is one stay

    // Groups of points around one spot. i0 and i1 are its first and last point
    const groups = [];
    pts.forEach((p, i) => {
        const q = { lat: p.lat, lon: p.lon, site: siteOf(p), spot: spots.get(p), ...ctx.heardAt(p), at: null };
        const place = q.wifi === null && !p.put && !moving(p) ? placeAt(p, rules) : null;
        if (place !== null) q.at = { place, p };
        const g = groups[groups.length - 1];
        if (g && near(g, q) && (gapFine(pts[i - 1], p) || stayed(pts[i - 1], p))) {
            const n = g.members.push(p);
            g.lat += (p.lat - g.lat) / n;
            g.lon += (p.lon - g.lon) / n;
            g.i1 = i;
            take(g, q);
        } else groups.push({ ...q, members: [p], i0: i, i1: i });
    });

    // Away for a moment and back is one stay. So is a lone Overland point elsewhere between two at the spot: a real way has many
    // So is a while of positions at the neighbour's, on no network and too short for a stay.
    const merged = [];
    for (const g of groups) {
        for (let k = merged.length - 1; k >= 0; k -= 1) {
            const [last, first] = [pts[merged[k].i1], pts[g.i0]];
            const lone = g.i0 - merged[k].i1 === 2 && [last, pts[g.i0 - 1], first].every((p) => p.source === MAIN) && gapFine(last, first)
                && !(clash(merged[k], merged[k + 1]) === 'wifi' && dist(merged[k], merged[k + 1]) <= STAY_RADIUS_M);
            const away = k === merged.length - 2 ? merged[k + 1] : null;
            const drift = away && !away.spot && clash(merged[k], away) === 'position' && !away.members.some((p) => p.bssid || p.wifi)
                && pts[away.i1].at - pts[away.i0].at < STAY_MS && (gapFine(last, first) || stayed(last, first));
            if (first.at - last.at > EXCURSION_MS && !lone && !drift) {
                if (k === merged.length - 1) continue; // it may be the lone one, or the drift
                break;
            }
            if (!near(merged[k], g)) continue;
            merged[k].members.push(...g.members);
            merged[k].i1 = g.i1;
            take(merged[k], g);
            merged.length = k + 1;
            g.done = true;
            break;
        }
        if (!g.done) merged.push(g);
    }

    const stayOf = (g, k) => {
        // Driving in and out belongs to the way
        while (g.i0 < g.i1 && moving(pts[g.i0]) && pts[g.i0 + 1].at - pts[g.i0].at <= DENSE_MS) g.i0 += 1;
        while (g.i1 > g.i0 && moving(pts[g.i1]) && pts[g.i1].at - pts[g.i1 - 1].at <= DENSE_MS) g.i1 -= 1;
        const [first, last, prev, next] = [pts[g.i0], pts[g.i1], pts[g.i0 - 1], pts[g.i1 + 1]];
        const members = g.members.filter((p) => p.at >= first.at && p.at <= last.at);
        const own = members.filter((p) => !p.put); // the middle of a circle says nothing about where in it he was
        const middle = own.length ? own : members;
        const centre = { lat: median(middle.map((p) => p.lat)), lon: median(middle.map((p) => p.lon)) };
        const s = { start: first.at, end: last.at, ...centre, first, last };
        const positions = members.filter((p) => !p.byWifi);
        s.how = reports.some((r) => r.full && r.end - r.start >= REPORTED_MS && r.start >= s.start && r.end <= s.end && dist(r, centre) <= STAY_RADIUS_M) ? 'reported' : 'reports';
        if (s.how === 'reports' && (!positions.length || positions[positions.length - 1].at - positions[0].at < STAY_MS)) s.how = 'wifi';

        // Overland is silent while he is still, so the time to the point where it woke up is the stay's, but for the way there
        const quiet = (a, b) => a && b && a.source === MAIN && b.source === MAIN && b.at - a.at > LEG_MS && b.at - a.at <= MAIN_GAP_MS && dist(a, b) <= SILENCE_M;
        const way = (a, b, p) => (dist(a, b) / Math.max(p.speed || 0, motionOf(p) === 'drive' ? 8 : 1.4)) * 1000;
        const short = s.end - s.start < STAY_MS;
        if (!moving(last) && quiet(last, next)) s.end = Math.round(Math.max(s.end, next.at - way(last, next, next)));
        if (!moving(first) && prev && moving(prev) && quiet(prev, first)) s.start = Math.round(Math.min(s.start, prev.at + way(prev, first, prev)));
        // From next door to the place or back, with nothing known in between: until the other begins
        const beside = g.cut ? null : merged[k + 1];
        const parted = beside && clash(g, beside);
        // On a network of neither in between, he had left: until the last sign of this one
        const strange = () => { const own = new Set(g.members.map(networkOf)); return rough.some((p) => p.at > last.at && p.at < next.at && networkOf(p) && !own.has(networkOf(p)) && ctx.known(p) !== g.wifi); };
        if (beside && (parted ? !strange() : beside.spot !== g.spot) && beside.i0 === g.i1 + 1 && dist(centre, beside) <= STAY_RADIUS_M && !moving(next) && stayed(last, next)) s.end = Math.max(s.end, next.at);
        if (short && s.how !== 'reported' && s.end - s.start >= STAY_MS) s.how = 'silence';

        // At the airport until the flight left, and from its landing on
        const reaches = (ms) => s.end - s.start < STAY_MS && ms > 0;
        if (after && k === merged.length - 1 && dist(centre, after.from) <= AIRPORT_FLIGHT_M && after.start - s.end <= OTHER_GAP_MS) {
            if (reaches(after.start - s.end)) s.how = 'flight';
            s.end = after.start;
        }
        if (before && k === 0 && dist(centre, before.to) <= AIRPORT_FLIGHT_M && s.start - before.end <= OTHER_GAP_MS) {
            if (reaches(s.start - before.end)) s.how = 'flight';
            s.start = before.end;
        }
        // An access point says it at once, as long as nothing newer says otherwise
        const now = live && last === live && members.some((p) => ctx.known(p) !== null);
        if (!now && s.end - s.start < (s.how === 'reported' ? REPORTED_MS : STAY_MS)) return null;
        if (members.every((p) => p.speed > FLIGHT_SPEED)) return null;
        s.points = members.filter((p) => !p.reported).length;
        s.spread = Math.round(Math.max(...members.map((p) => dist(p, centre))));
        s.put = !own.length;
        s.place = g.wifi;
        s.hand = Boolean(g.hand);
        s.heard = members.some((p) => ctx.known(p) !== null);
        s.moved = movedOf(pts.slice(g.i0, g.i1 + 1).filter((p) => !p.byWifi), (p) => { const m = motionOf(p); return m && fits(m, p.speed) ? m : null; }, pathLength);
        s.bssids = [...new Set(members.map((p) => p.bssid).filter(Boolean))];
        s.index = [g.i0, g.i1];
        return s;
    };
    const out = merged.map((g, k) => ({ g, k, s: stayOf(g, k) })).filter((o) => o.s);

    // A short way between two of them is no part of either, when both are stays without it too
    for (let n = 1; n < out.length; n += 1) {
        const [a, b] = [out[n - 1], out[n]];
        const way = shortWay(pts, a.s, b.s, rules);
        if (!way) continue;
        const [left, came] = [{ ...a.g, i1: way[0], cut: true }, { ...b.g, i0: Math.max(b.g.i0, way[1]) }]; // it can end before b's own points begin
        const [one, two] = [stayOf(left, a.k), stayOf(came, b.k)];
        if (!one || !two) continue;
        Object.assign(a, { g: left, s: { ...one, came: a.s.came } });
        Object.assign(b, { g: came, s: { ...two, came: pts[way[1]].at } });
    }
    return out.map((o) => o.s);
}

/* ---------- trips ---------- */

function pathLength(path) {
    let [from, sum] = [path[0], 0];
    path.forEach((p, i) => {
        const d = dist(from, p);
        if (d >= STEP_M || i === path.length - 1) { sum += d; from = p; }
    });
    return Math.round(sum);
}

// Bike and drive in turns without a stop between them are one way, unless both went on for long. What it was: the one the phone said longer, but a drive when it was too fast.
function sameVehicle(runs) {
    const VEHICLES = ['bike', 'drive'];
    const took = (legs) => legs.reduce((n, l) => n + l.ms, 0);
    const stoodAt = (a, b) => { // how long he stood where one ends and the other begins
        const slow = (legs) => { const i = legs.findIndex((l) => l.d / l.ms >= 1 / 1000); return took(i < 0 ? legs : legs.slice(0, i)); };
        return slow([...a.legs].reverse()) + slow(b.legs);
    };
    const groups = [];
    for (const r of runs) {
        const g = groups[groups.length - 1];
        const last = g && g[g.length - 1];
        const sure = (x) => took(x.legs) >= SURE_MS;
        const joins = last && !(sure(r) && g.some((x) => sure(x) && x.mode !== r.mode)) && [last, r].every((x) => !x.hand && VEHICLES.includes(x.mode)) && stoodAt(last, r) < SWAP_MS;
        if (joins) g.push(r); else groups.push([r]);
    }
    return groups.map((g) => {
        if (g.length < 2) return g[0];
        const legs = g.flatMap((r) => r.legs);
        const time = (mode) => took(g.filter((r) => r.mode === mode).flatMap((r) => r.legs));
        const fast = took(legs.filter((l) => l.speed > FAST)) * 10 >= took(legs);
        return { mode: fast || time('drive') >= time('bike') ? 'drive' : 'bike', hand: false, legs };
    });
}

// Legs in a row that went the same way: [{ mode, hand, legs }]. `hand` = the mode was set on the phone.
function runsOf(legs) {
    let runs = [];
    const join = () => {
        runs = runs.reduce((out, r) => {
            const last = out[out.length - 1];
            if (last && last.mode === r.mode && last.hand === r.hand) last.legs.push(...r.legs);
            else out.push({ ...r, legs: [...r.legs] });
            return out;
        }, []);
    };
    const took = (r) => r.legs[r.legs.length - 1].b.at - r.legs[0].a.at;
    const speed = (r) => (r.legs.reduce((n, l) => n + l.d, 0) / Math.max(took(r), 1)) * 1000;
    for (const l of legs) {
        const hand = handMode(l.b);
        const mode = hand || [motionOf(l.b), motionOf(l.a)].find((m) => m && fits(m, l.speed)) || null;
        runs.push({ mode, hand: Boolean(hand), legs: [l] });
    }
    join();
    runs.forEach((r, i) => { // no information: as before, or as after, when the speed allows it
        if (r.mode) return;
        const from = [runs[i - 1], runs[i + 1]].find((n) => n && n.mode && !n.hand && fits(n.mode, speed(r)));
        if (from) r.mode = from.mode;
    });
    join();
    for (;;) {
        const brief = runs.filter((r) => !r.hand && took(r) < FLICKER_MS).sort((a, b) => took(a) - took(b))[0];
        if (!brief || runs.length < 2) return runs;
        const i = runs.indexOf(brief);
        const into = [runs[i - 1], runs[i + 1]].filter(Boolean).sort((a, b) => a.hand - b.hand || took(b) - took(a))[0];
        Object.assign(brief, { mode: into.mode, hand: into.hand });
        join();
    }
}

function maybeTrain(t, run, runs, i, rules) {
    const speeds = run.legs.map((l) => l.b.speed).filter((s) => s != null);
    if (speeds.filter((s) => s > ASK.tooFast).length >= ASK.tooFastPoints) return true;
    const walked = (r) => r && r.mode === 'walk' && r.legs[r.legs.length - 1].b.at - r.legs[0].a.at >= ASK.walk;
    return t.distance >= ASK.distance && t.end - t.start >= ASK.ms && speeds.length >= ASK.points
        && speeds.filter((s) => s >= ASK.speed).length >= ASK.steady * speeds.length
        && walked(runs[i - 1]) && walked(runs[i + 1])
        && placeAt(run.legs[0].a, rules) === null && placeAt(run.legs[run.legs.length - 1].b, rules) === null;
}

// The ways along `path`, cut where the points do not show what happened. toStay.came: until when a short way goes that
// shortWay found, so its length does not matter.
function tripsOf(path, rules, fromStay, toStay) {
    const chains = [];
    path.forEach((b, i) => {
        const a = path[i - 1];
        const leg = a && { a, b, d: dist(a, b), ms: b.at - a.at };
        if (leg && leg.ms <= 0) return;
        if (leg) leg.speed = b.speed || (leg.d / leg.ms) * 1000;
        const shown = leg && (leg.ms <= LEG_MS || (leg.ms <= LONG_LEG_MS && leg.d / (leg.ms / 1000) >= LONG_LEG_SPEED));
        if (shown && chains.length) chains[chains.length - 1].push(leg);
        else chains.push([]);
    });
    const out = [];
    chains.forEach((legs, k) => {
        const short = k === 0 && toStay && toStay.came;
        const still = (l) => l.d < STEP_M && !handMode(l.b);
        if (!(fromStay && k === 0)) while (legs.length && still(legs[0])) legs.shift();
        if (!(toStay && k === chains.length - 1)) while (legs.length && still(legs[legs.length - 1]) && !(short && legs[legs.length - 1].b.at <= short)) legs.pop();
        if (!legs.length) return;
        const away = legs.map((l) => dist(legs[0].a, l.b));
        if (!short && Math.max(...away) < TRIP_M) return;
        if (!short && away[away.length - 1] < TRIP_M && away.filter((d) => d >= TRIP_M).length < 2) return; // one report elsewhere and back
        const runs = sameVehicle(runsOf(legs));
        runs.forEach((run, i) => {
            const nodes = [run.legs[0].a, ...run.legs.map((l) => l.b)];
            const mode = run.mode || 'unknown';
            const speeds = run.legs.map((l) => (l.b.speed != null ? l.b.speed : (l.ms >= 30000 ? l.d / (l.ms / 1000) : 0))).filter((s) => run.hand || fits(mode, s));
            const t = { start: nodes[0].at, end: nodes[nodes.length - 1].at, distance: pathLength(nodes), top_speed: speeds.length ? Number(Math.max(...speeds).toFixed(1)) : null, mode, mode_by: run.mode ? 'phone' : null, ask: 0, flight_id: null };
            if (mode === 'drive' && !run.hand && maybeTrain(t, run, runs, i, rules)) t.ask = 1;
            out.push(t);
        });
    });
    return out;
}

/* ---------- all of it ---------- */

// points: rows of location_points. rules: radius rules { id, place_id, lat, lon, radius_m, exclude, priority }. airports: { iata, lat, lon }.
// flights: { id, origin_iata, dest_iata, start, end, distance_km }, completed ones only. kept: { visits, trips } rows that stay: edited ones, and
// trips whose mode Atit answered. sightings: { bssid, place_id, visit_id } of visits before these points.
// forgotten: { start, end } of times nothing may be said about.
// Answers { visits, trips, closed }: rows in the columns of their tables, end_at null = still going on. from and to of a trip are visits of the
// answer or kept ones. notHere: { place_id, network } of networks Atit marked as not of a place, by name or else by access point; byHand: those he
// put at one. A trip with an id is the answered row it belongs to. closed: { table, id, end_at } for kept rows that were still open.
// Worked out twice when there are access points: the visits of the first time say where those are.
function fromPoints(input) {
    const before = (input.sightings || []).map((s) => ({ bssid: s.bssid, place_id: s.place_id, visit: s.visit_id, at: -Infinity }));
    const first = once(input, before);
    const { taught, ...made } = first.taught.length > before.length ? once(input, first.taught, before) : first;
    return made;
}

function once({ points, rules = [], airports = [], flights = [], kept = {}, notHere = [], byHand = [], forgotten = [], now = Date.now() }, sightings, before = sightings) {
    const placeOf = knownFrom(sightings);
    const handOf = handFrom(byHand, points);
    const known = (p) => {
        const hand = handOf(p);
        if (hand) return reaches(p, hand.place_id, rules) ? hand.place_id : null;
        return p.bssid ? placeOf(p.bssid, p.at) : null;
    };
    const heardAt = (p) => {
        const place = known(p);
        return place !== null && reaches(p, place, rules) ? { wifi: place, hand: Boolean(handOf(p)) } : { wifi: null, hand: false };
    };
    const use = usable(points, known, rules);
    const newest = use.points.length ? use.points[use.points.length - 1] : null;
    const flew = flown([...flights].sort(byStart), airports, use.points);
    const ctx = { rules, reports: use.reports, flights: flew, forgotten, known, heardAt, live: newest && now - newest.at <= OTHER_GAP_MS ? newest : null,
        heard: points.map((p) => ({ at: p.at, place_id: known(p) })).filter((p) => p.place_id !== null).sort((a, b) => a.at - b.at), rough: points.filter((p) => p.accuracy > BAD_ACCURACY_M).sort((a, b) => a.at - b.at) };
    let visits = [];
    let trips = flew.map((f) => ({ start: f.start, end: f.end, distance: f.distance, top_speed: f.top_speed, mode: 'flight', mode_by: 'flight', ask: 0, flight_id: f.id }));
    for (let i = 0; i <= flew.length; i += 1) {
        const [before, after] = [flew[i - 1], flew[i]];
        const pts = use.points.filter((p) => (!before || p.at >= before.end) && (!after || p.at <= after.start));
        const stays = staysOf(pts, ctx, before, after);
        for (let k = 0; k <= stays.length; k += 1) {
            const [a, b] = [stays[k - 1], stays[k]];
            const between = pts.slice(a ? a.index[1] + 1 : 0, b ? b.index[0] : pts.length);
            const node = (p, at) => ({ lat: p.lat, lon: p.lon, at });
            trips.push(...tripsOf([...(a ? [node(a.last, a.end)] : []), ...between, ...(b ? [{ ...b.first, at: b.start }] : [])], rules, a, b));
        }
        visits.push(...stays);
    }

    // What is still going on
    const last = newest && newest.at;
    for (const v of visits) v.open = v.last.at === last && v.end === last && now - last <= OTHER_GAP_MS;
    for (const t of trips) t.open = !t.flight_id && t.end === last && now - last <= LEG_MS && !visits.some((v) => v.start === t.end);

    // Rows that stay: an open one ends where the points say so
    const closed = [];
    const hold = (table, rows, made) => (rows || []).map((r) => {
        const h = { id: r.id, start: r.start_at, end: r.end_at, place_id: r.place_id, row: r, kept: true };
        if (h.end !== null) return h;
        const same = made.find((m) => m.start < h.start + LEG_MS && m.end > h.start);
        const next = [...visits, ...trips].filter((m) => m.start > h.start).sort(byStart)[0];
        const end = same ? (same.open ? null : same.end) : (next ? next.start : null);
        if (end !== null) closed.push({ table, id: h.id, end_at: end });
        return { ...h, end: end ?? Math.max(now, h.start), open: end === null };
    });
    const heldVisits = hold('location_visits', kept.visits, visits);
    const allTrips = hold('location_trips', kept.trips, trips);
    const heldTrips = allTrips.filter((t) => t.row.edited);
    for (const h of allTrips.filter((t) => !t.row.edited)) {
        const best = trips.filter((t) => !t.id && !t.flight_id && overlap(t, h) * 2 >= h.end - h.start && overlap(t, h) > 0).sort((a, b) => overlap(b, h) - overlap(a, h))[0];
        if (best) Object.assign(best, { id: h.id, mode: h.row.mode, mode_by: 'atit', ask: 0 });
        else heldTrips.push(h); // nothing of it is left in the points, but he answered it
    }
    const walls = forgotten.map((w) => ({ start: w.start, end: w.end, kept: true }));
    const held = [...heldVisits, ...heldTrips, ...walls].sort(byStart);
    const answered = (id) => closed.findIndex((c) => c.table === 'location_trips' && c.id === id);
    for (const t of trips) if (t.id && answered(t.id) >= 0) closed.splice(answered(t.id), 1); // written with its trip

    // The others make room for them
    visits = visits.flatMap((v) => held.reduce((parts, h) => parts.flatMap((p) => {
        if (overlap(p, h) <= 0) return [p];
        return [{ ...p, end: Math.min(p.end, h.start), open: false }, { ...p, start: Math.max(p.start, h.end) }].filter((x) => x.end - x.start >= STAY_MS);
    }), [v]));
    trips = trips.filter((t) => !walls.some((w) => t.start < w.end && t.end > w.start) && !held.some((h) => overlap(t, h) * 2 > t.end - t.start)).map((t) => {
        const cut = { ...t };
        for (const h of held) {
            if (overlap(cut, h) <= 0) continue;
            if (h.start <= cut.start) cut.start = h.end; else { cut.end = h.start; cut.open = false; }
        }
        return cut;
    }).filter((t) => t.end > t.start);

    // Going around in one area: before the names, which say where he stopped on the way
    for (const v of visits) {
        v.place_id = placeOfStay(v, rules);
        v.named = v.place_id !== null || v.heard || Boolean(flightAirport(v, v.start, v.end, flew) || nearestAirport(v, airports));
    }
    ({ visits, trips } = gather({ visits, trips, held, points: use.points, placeAt: (p) => placeAt(p, rules) }));

    // Names, in time order: a visit teaches its access points to later ones, unless one of them named it
    const taught = [...before];
    const marked = new Set(notHere.map((m) => `${m.place_id} ${m.network}`));
    const networks = new Map(points.filter((p) => p.bssid).map((p) => [p.bssid, p.wifi || p.bssid]));
    const learn = (bssid, place, visit) => {
        if (!marked.has(`${place} ${networks.get(bssid)}`) && !handOf({ bssid })) taught.push({ bssid, place_id: place, visit, at: visit.end });
    };
    for (const v of [...visits, ...heldVisits].sort(byStart)) {
        if (v.kept) {
            if (v.place_id && !v.row.activity) for (const p of points) if (p.bssid && p.at >= v.start && (p.at < v.end || (p.at === v.end && ![...visits, ...heldVisits].some((o) => o !== v && o.start === v.end)))) learn(p.bssid, v.place_id, v);
            continue;
        }
        v.confidence = CONFIDENCE[v.how];
        v.airport_iata = null;
        if (v.activity) continue; // the networks he walked past are not those of a place
        if (v.place_id !== null && !v.put) { for (const b of v.bssids) learn(b, v.place_id, v); continue; }
        if (v.place_id === null) {
            const placeThen = knownFrom(taught);
            const found = new Set(v.bssids.map((b) => placeThen(b, v.start)).filter((id) => id !== null));
            v.place_id = found.size === 1 ? [...found][0] : null;
        }
        if (v.place_id !== null) { v.how = 'wifi-name'; v.confidence = CONFIDENCE['wifi-name']; continue; }
        v.airport_iata = flightAirport(v, v.start, v.end, flew);
        if (v.airport_iata) continue;
        v.airport_iata = nearestAirport(v, airports);
        if (v.airport_iata) v.confidence = 0.5;
    }

    // A trip leads from the visit right before it to the one right after it
    const shape = (r) => ({ start_at: r.start, end_at: r.open ? null : r.end });
    const done = new Map(visits.map((v) => [v, {
        ...shape(v), place_id: v.place_id, airport_iata: v.airport_iata, lat: Number(v.lat.toFixed(6)), lon: Number(v.lon.toFixed(6)), spread: v.spread, points: v.points, how: v.how, confidence: v.confidence, activity: v.activity ?? null, distance: v.distance ?? null,
    }]));
    for (const h of heldVisits) done.set(h, h.row);
    const line = [...visits, ...trips, ...held].sort(byStart);
    const rows = line.map((t, i) => {
        if (t.kept || !t.mode) return null;
        const reach = t.flight_id ? OTHER_GAP_MS : LEG_MS;
        const [a, b] = [line[i - 1], line[i + 1]];
        return {
            ...(t.id ? { id: t.id } : {}), ...shape(t), distance: t.distance, top_speed: t.top_speed, mode: t.mode, mode_by: t.mode_by, ask: t.ask, flight_id: t.flight_id,
            from: a && done.has(a) && t.start - a.end <= reach ? done.get(a) : null, to: b && done.has(b) && b.start - t.end <= reach ? done.get(b) : null,
        };
    });
    return { visits: visits.sort(byStart).map((v) => done.get(v)), trips: rows.filter(Boolean), closed, taught };
}

/* ---------- storing ---------- */

const VISIT = ['start_at', 'end_at', 'place_id', 'airport_iata', 'lat', 'lon', 'spread', 'points', 'how', 'confidence', 'activity', 'distance'];
const TRIP = ['from_visit_id', 'to_visit_id', 'start_at', 'end_at', 'distance', 'top_speed', 'mode', 'mode_by', 'ask', 'flight_id'];
const TOUCHES = 'start_at < @hi AND COALESCE(end_at, @hi) > @lo';
const OWN = { location_visits: 'edited = 0', location_trips: "edited = 0 AND COALESCE(mode_by, '') != 'atit'" };
const span = (r) => ({ start: r.start_at, end: r.end_at ?? Infinity });

function load(db, lo, hi, now) {
    const all = (sql, args = {}) => db.prepare(sql).all(args);
    const rows = (table, where) => all(`SELECT * FROM ${table} WHERE ${where} AND ${TOUCHES} ORDER BY start_at, id`, { lo, hi });
    const points = all('SELECT * FROM location_points WHERE at >= @lo AND at <= @hi', { lo, hi });
    const wifis = JSON.stringify([...new Set(points.map((p) => p.bssid).filter(Boolean))]);
    return {
        points,
        rules: all("SELECT id, place_id, lat, lon, radius_m, exclude, priority FROM place_rules WHERE type = 'radius' AND lat IS NOT NULL AND lon IS NOT NULL"),
        airports: all('SELECT iata, lat, lon FROM airports'),
        flights: all(`SELECT id, origin_iata, dest_iata, distance_km, COALESCE(actual_dep, est_dep, sched_dep) AS dep, COALESCE(actual_arr, est_arr, sched_arr) AS arr FROM flights
            WHERE status != 'cancelled' AND (status = 'completed' OR COALESCE(actual_arr, est_arr, sched_arr, sched_dep) < @now) AND sched_dep >= @from AND sched_dep <= @to`,
        { now: new Date(now).toISOString(), from: new Date(lo - 2 * DAY).toISOString(), to: new Date(hi + DAY).toISOString() })
            .map((f) => ({ ...f, start: Date.parse(f.dep), end: Date.parse(f.arr) })).filter((f) => f.end > lo && f.start < hi),
        kept: { visits: rows('location_visits', 'edited = 1'), trips: rows('location_trips', "(edited = 1 OR mode_by = 'atit')") },
        sightings: wifis === '[]' ? [] : all(`SELECT DISTINCT p.bssid, v.place_id, v.id AS visit_id FROM location_visits v JOIN location_points p ON p.at BETWEEN v.start_at AND v.end_at
                AND ${ONLY_THERE}
            WHERE v.place_id IS NOT NULL AND v.end_at <= @lo AND v.start_at >= @since AND COALESCE(v.how, '') != 'wifi-name' AND v.activity IS NULL AND p.bssid IN (SELECT value FROM json_each(@wifis))
                AND NOT EXISTS (SELECT 1 FROM place_wifi_not n WHERE n.place_id = v.place_id AND n.network = COALESCE(p.wifi, p.bssid))`, { lo, since: lo - WIFI_DAYS * DAY, wifis }),
        notHere: all('SELECT place_id, network FROM place_wifi_not'),
        byHand: all('SELECT place_id, network FROM place_wifi_hand'),
        forgotten: all('SELECT from_at AS start, to_at AS "end" FROM location_forgotten WHERE to_at >= @lo AND from_at <= @hi', { lo, hi }),
        now,
    };
}

// Which old row a new one is: the one it shares most time with, when that is at least half of the shorter. Another place or flight is another row.
// An old row without an end is the first one from its start on, not the longest since.
function match(made, old, same) {
    const pairs = [];
    const first = (o) => made.filter((m) => same(m, o) && m.start_at <= o.start_at + HOUR && span(m).end > o.start_at).sort((a, b) => a.start_at - b.start_at)[0];
    for (const m of made) {
        for (const o of old) {
            if (o.end_at === null) {
                if (!m.id && first(o) === m) pairs.push({ m, o, shared: Infinity });
                continue;
            }
            const [a, b] = [span(m), span(o)];
            const shared = overlap(a, b);
            if (!m.id && same(m, o) && shared > 0 && shared * 2 >= Math.min(a.end - a.start, b.end - b.start)) pairs.push({ m, o, shared });
        }
    }
    const ids = new Map(made.filter((m) => m.id).map((m) => [m, m.id]));
    const used = new Set(ids.values());
    for (const { m, o } of pairs.sort((a, b) => (a.shared === b.shared ? 0 : b.shared - a.shared) || a.o.id - b.o.id)) {
        if (ids.has(m) || used.has(o.id)) continue;
        ids.set(m, o.id);
        used.add(o.id);
    }
    return ids;
}

// Works out again everything that touches the window, and stores what changed. Counts of rows written: { visits, trips, removed }.
function workOut(db, fromMs, toMs, now = Date.now()) {
    let range;
    const counts = db.transaction(() => {
        const beyond = (sql, at) => db.prepare(sql).get(at) === undefined;
        const own = (table, lo, hi) => db.prepare(`SELECT * FROM ${table} WHERE ${OWN[table]} AND ${TOUCHES}`).all({ lo, hi });
        let made;
        let [lo, hi] = [fromMs, toMs];
        for (let margin = MARGIN_MS; ; margin *= 2) {
            const [first, last] = [fromMs - margin, toMs + margin];
            made = fromPoints(load(db, first, last, now));
            // Rows reach out of the window, and rows they replace reach further
            [lo, hi] = [fromMs, toMs];
            for (let grew = true; grew;) {
                grew = false;
                for (const r of [...made.visits, ...made.trips, ...own('location_visits', lo, hi), ...own('location_trips', lo, hi)]) {
                    const s = { start: r.start_at, end: r.end_at ?? Math.max(now, r.start_at) };
                    if (overlap(s, { start: lo, end: hi }) <= 0 || (s.start >= lo && s.end <= hi)) continue;
                    [lo, hi, grew] = [Math.min(lo, s.start), Math.max(hi, s.end), true];
                }
            }
            const whole = (lo - first > SAME_PLACE_MS || beyond('SELECT 1 FROM location_points WHERE at < ? LIMIT 1', first))
                && (last - hi > SAME_PLACE_MS || beyond('SELECT 1 FROM location_points WHERE at > ? LIMIT 1', last));
            if (whole || margin >= MAX_MARGIN_MS) break;
        }

        const stamp = new Date(now).toISOString();
        const inside = (r) => overlap(span(r), { start: lo, end: hi }) > 0;
        const out = { visits: 0, trips: 0, removed: 0 };
        const put = (table, columns, rows, same, fill = (r) => r) => {
            const old = own(table, lo, hi);
            const ids = match(rows, old, same);
            for (const r of rows) {
                const row = fill(Object.fromEntries(columns.map((c) => [c, r[c] ?? null])), r);
                const id = ids.get(r);
                const was = id && db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
                if (was && columns.every((c) => was[c] === row[c])) continue;
                out[table.slice(9)] += 1;
                if (was) db.prepare(`UPDATE ${table} SET ${columns.map((c) => `${c} = @${c}`).join(', ')}, updated_at = @stamp WHERE id = @id`).run({ ...row, stamp, id });
                else ids.set(r, Number(db.prepare(`INSERT INTO ${table} (${columns.join(', ')}, created_at, updated_at) VALUES (${columns.map((c) => `@${c}`).join(', ')}, @stamp, @stamp)`).run({ ...row, stamp }).lastInsertRowid));
            }
            const stay = new Set(ids.values());
            for (const o of old) if (!stay.has(o.id)) out.removed += db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(o.id).changes;
            return ids;
        };
        const ids = put('location_visits', VISIT, made.visits.filter(inside), (m, o) => !m.place_id || !o.place_id || m.place_id === o.place_id);
        // A visit outside the window was not written, but its row is there from before
        const idOf = (v) => (v ? v.id || ids.get(v) || (db.prepare('SELECT id FROM location_visits WHERE start_at = ? AND edited = 0').get(v.start_at) || {}).id || null : null);
        put('location_trips', TRIP, made.trips.filter(inside), (m, o) => m.flight_id === o.flight_id, (row, t) => ({ ...row, from_visit_id: idOf(t.from), to_visit_id: idOf(t.to) }));
        for (const c of made.closed) db.prepare(`UPDATE ${c.table} SET end_at = ?, updated_at = ? WHERE id = ? AND end_at IS NULL`).run(c.end_at, stamp, c.id);
        range = [lo, hi];
        return out;
    })();
    require('./locationEpisodes').workedOut(db, ...range, now); // required here: it reads days through this file
    return counts;
}

/* ---------- when points come in ---------- */

let waiting = null; // the earliest new point not worked out yet
let timer = null;

function run() {
    timer = null;
    const from = waiting;
    waiting = null;
    try {
        const db = require('../db').get(); // not the one of the request: a restore replaces it
        const now = Date.now();
        // From the last visit on, or everything when there is none: a restart loses what was waiting
        const last = db.prepare('SELECT COALESCE((SELECT MAX(start_at) FROM location_visits WHERE start_at <= @now), (SELECT MIN(at) FROM location_points)) AS at').get({ now }).at;
        workOut(db, Math.min(from, last ?? from), Math.max(now, from), now);
    } catch (err) {
        waiting = Math.min(from, waiting ?? from); // with the next points
        console.error('location days failed:', err.code || err.name); // not the message: it may be about a row
    }
}

// Points from `fromMs` on are new. Batches of the next minute are worked out together.
function later(fromMs) {
    waiting = Math.min(fromMs, waiting ?? fromMs);
    if (!timer) timer = setTimeout(run, DELAY_MS).unref();
}

/* ---------- reading ---------- */

// A local date as times, in the zone Atit was in that day.
function dayBounds(db, date, now = Date.now()) {
    const zone = tz.zoneOn(db, date, new Date(now));
    const lo = tz.startOfDay(date, zone);
    const hi = tz.startOfDay(new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10), zone);
    return { zone, lo, hi };
}

// From lo to hi: visits, trips, and the time nobody knows about. Rows that reach over the edges have their real times.
// `ongoing` rows have no end yet; when the points stopped coming, the row counts until the last of them.
function spanOf(db, lo, hi, now = Date.now()) {
    const last = db.prepare('SELECT MAX(at) AS at FROM location_points').get().at ?? 0;
    const ends = (r, quiet) => {
        const ongoing = r.end_at === null && now - last <= quiet;
        return { ...r, end_at: ongoing ? null : r.end_at ?? Math.max(last, r.start_at), ongoing };
    };
    const touches = (r) => r.start_at < hi && (r.end_at ?? now) > lo;
    const visits = db.prepare(`SELECT v.id, v.start_at, v.end_at, v.place_id, p.label AS place, p.kind AS place_kind, v.airport_iata, a.name AS airport, v.how, v.confidence, v.activity, v.distance, v.edited
        FROM location_visits v LEFT JOIN places p ON p.id = v.place_id LEFT JOIN airports a ON a.iata = v.airport_iata
        WHERE v.start_at < @hi AND COALESCE(v.end_at, @hi) > @lo ORDER BY v.start_at, v.id`).all({ lo, hi })
        .map((v) => ends({ ...v, name: v.place || v.airport || null }, OTHER_GAP_MS)).filter(touches);
    const trips = db.prepare(`SELECT id, from_visit_id, to_visit_id, start_at, end_at, distance, top_speed, mode, mode_by, ask, flight_id, edited FROM location_trips
        WHERE start_at < @hi AND COALESCE(end_at, @hi) > @lo ORDER BY start_at, id`).all({ lo, hi }).map((t) => ends(t, LEG_MS)).filter(touches);
    const gaps = [];
    const until = Math.min(hi, now);
    let at = lo;
    for (const r of [...visits, ...trips, { start_at: until, end_at: until }].sort((a, b) => a.start_at - b.start_at)) {
        const start = Math.min(r.start_at, until);
        if (start - at >= SHOWN_GAP_MS) gaps.push({ start_at: at, end_at: start, unknown: true });
        at = Math.max(at, r.end_at ?? now);
    }
    return { visits, trips, gaps };
}

// One local date, in the zone he was in.
function dayOf(db, date, now = Date.now()) {
    const { zone, lo, hi } = dayBounds(db, date, now);
    return { date, tz: zone, start_at: lo, end_at: hi, ...spanOf(db, lo, hi, now) };
}

module.exports = { ONLY_THERE, knownFrom, OTHER_GAP_MS, fromPoints, workOut, later, dayOf, spanOf, dayBounds, usable, placeAt, dist, DELAY_MS, BAD_ACCURACY_M, WIFI_VISITS, WIFI_DAYS };
