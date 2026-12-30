// Finished visits and trips as lifelog episodes, filed as derived ones. The setting lifelog_from_locations turns it off.
// Until 2026-12-29 the nightly job filed stays and drives from addresses: those stay, and nothing is filed over one of them.
// A stay over midnight gives each local day its part, so that every day says where he was and none has an entry of days.
// Never positions or Wi-Fi: agents with lifelog access read these.
const lifelog = require('./lifelog');
const locationDays = require('./locationDays');
const settings = require('./settings');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const ACTOR = 'locations';
const MARK = 'Auto: locations (';   // then the key, `visit 12` or `trip 5`; the nightly job leaves these alone
const AUTO = 'Auto: ';              // how the nightly job starts the detail of its own
const UNNAMED_MS = 20 * MIN;
const PART_MS = 10 * MIN;                  // less of a longer stay beside midnight is left out
const MODES = { drive: 'Drive', walk: 'Walk', run: 'Run', bike: 'Bike ride', train: 'Train', bus: 'Bus', flight: 'Flight' };
const DID = { walk: 'walked', run: 'ran', bike: 'rode' }; // at a place he kept moving around in
const group = (kind) => (kind === 'stay' ? 'stay' : MODES[kind] ? 'travel' : null); // work and meetings have none
const iso = (ms) => new Date(ms).toISOString();

const nameOfVisit = (db, id) => (id ? db.prepare(`SELECT COALESCE(p.label, a.name) AS name FROM location_visits v
    LEFT JOIN places p ON p.id = v.place_id LEFT JOIN airports a ON a.iata = v.airport_iata WHERE v.id = ?`).get(id)?.name : null) || null;

// The words of the nightly job: "Drive from A to B", "Drive around A", "Drive".
// apart: he began and ended at two different stays, and one of them has no name.
function tripTitle(mode, from, to, apart = false) {
    const word = MODES[mode];
    if (from && to && from !== to) return `${word} from ${from} to ${to}`;
    if (apart && (from || to)) return from ? `${word} from ${from}` : `${word} to ${to}`;
    return to || from ? `${word} around ${to || from}` : word;
}

// "At A", and with what he did there "At A, walked 3.2 mi" or "Walked 3.2 mi around a spot without a name". Part of a stay has no distance.
function stayTitle(v, whole) {
    const did = whole && DID[v.activity] && v.distance ? `${DID[v.activity]} ${(v.distance / 1609.344).toFixed(1)} mi` : null;
    if (v.name) return did ? `At ${v.name.slice(0, 90)}, ${did}` : `At ${v.name}`;
    return did ? `${did[0].toUpperCase()}${did.slice(1)} around a spot without a name` : 'At a spot without a name';
}

const detail = (key, text) => `${MARK}${key}). ${text}`;

// The episodes the finished visits and trips of one local date would give, oldest first.
function planFor(db, date, now = Date.now()) {
    const day = locationDays.dayOf(db, date, now);
    const done = (r) => !r.ongoing && r.end_at > r.start_at && r.start_at >= day.start_at && r.start_at < day.end_at;
    const one = (key, kind, title, r, place, placeId, text) => ({
        key, kind, title: title.slice(0, 120), start_at: iso(r.start_at), end_at: iso(r.end_at),
        place: place ? place.slice(0, 120) : null, place_id: placeId, detail: detail(key, text), confidence: place || kind !== 'stay' ? 0.9 : 0.6,
    });
    const stays = day.visits.filter((v) => v.name || (v.end_at ?? now) - v.start_at > UNNAMED_MS).flatMap((v) => {
        const part = { start_at: Math.max(v.start_at, day.start_at), end_at: Math.min(v.ongoing ? Infinity : v.end_at, day.end_at) };
        const whole = part.start_at === v.start_at && part.end_at === v.end_at;
        // What is still going on is filed up to the last midnight
        if (part.end_at > now || part.end_at <= part.start_at || (!whole && part.end_at - part.start_at < PART_MS)) return [];
        return [one(`visit ${v.id}${part.start_at === v.start_at ? '' : ` ${date}`}`, 'stay', stayTitle(v, whole), part, v.name, v.place_id || null,
            `${Math.round((part.end_at - part.start_at) / MIN)} minutes.`)];
    });
    const trips = day.trips.filter((t) => done(t) && MODES[t.mode])
        .map((t) => one(`trip ${t.id}`, t.mode, tripTitle(t.mode, nameOfVisit(db, t.from_visit_id), nameOfVisit(db, t.to_visit_id), Boolean(t.from_visit_id && t.to_visit_id && t.from_visit_id !== t.to_visit_id && !(nameOfVisit(db, t.from_visit_id) && nameOfVisit(db, t.to_visit_id)))), t, null, null,
            t.distance ? `${(t.distance / 1609.344).toFixed(1)} miles.` : 'Distance unknown.'));
    return [...stays, ...trips].sort((a, b) => a.start_at.localeCompare(b.start_at));
}

// The stay and travel episodes the nightly job filed for that date.
const nightly = (db, date) => lifelog.listEpisodes(db, { from: date, to: date, source: 'derived', status: 'active', limit: 200, order: 'asc' }).episodes
    .filter((e) => group(e.kind) && e.detail?.startsWith(AUTO) && !e.detail.startsWith(MARK));

const times = (e) => [Date.parse(e.start_at), Date.parse(e.end_at || e.start_at)];
const shared = (a, b) => Math.min(times(a)[1], times(b)[1]) - Math.max(times(a)[0], times(b)[0]);
const shorter = (a, b) => Math.min(times(a)[1] - times(a)[0], times(b)[1] - times(b)[0]);

// Somebody else has a revision on it: it is theirs now.
const touched = (db, id) => db.prepare('SELECT 1 FROM lifelog_episode_revisions WHERE episode_id = ? AND actor != ?').get(id, ACTOR) !== undefined;

// Files the plan of one date, only when the setting says so. Counts: { created, changed, cancelled }.
function write(db, date, now = Date.now()) {
    const out = { created: 0, changed: 0, cancelled: 0 };
    if (settings.get(db, 'lifelog_from_locations') !== 'write') return out;
    const at = { now: new Date(now) };
    return db.transaction(() => {
        const plan = planFor(db, date, now);
        const old = nightly(db, date);
        const filed = db.prepare('SELECT episode_id AS id FROM location_episodes WHERE key = ?');
        const there = db.prepare('SELECT 1 FROM lifelog_episodes WHERE id = ?');
        for (const { key, place_id: placeId, ...fields } of plan) {
            const row = filed.get(key);
            if (row && !there.get(row.id)) continue; // deleted for good
            const input = { ...fields, source: 'derived', status: 'active', note: 'locations' };
            if (!row) {
                if (old.some((o) => group(o.kind) === group(fields.kind) && shared(fields, o) * 2 >= shorter(fields, o) && shared(fields, o) > 0)) continue;
                const made = lifelog.createEpisode(db, input, ACTOR, at);
                db.prepare('INSERT INTO location_episodes (key, episode_id) VALUES (?, ?)').run(key, made.id);
                out.created += 1;
            } else if (!touched(db, row.id) && lifelog.updateEpisode(db, row.id, input, ACTOR, at).status === 'updated') {
                out.changed += 1;
            }
        }
        // What the date no longer has: a visit or trip that was worked out differently
        const keys = new Set(plan.map((p) => p.key));
        const { lo, hi } = locationDays.dayBounds(db, date, now);
        const mine = db.prepare(`SELECT e.id, f.key FROM location_episodes f JOIN lifelog_episodes e ON e.id = f.episode_id
            WHERE e.status = 'active' AND e.start_at >= ? AND e.start_at < ?`).all(iso(lo), iso(hi));
        for (const e of mine) {
            if (keys.has(e.key) || touched(db, e.id)) continue;
            lifelog.updateEpisode(db, e.id, { status: 'cancelled', note: 'locations' }, ACTOR, at);
            out.cancelled += 1;
        }
        return out;
    })();
}

// After the days from lo to hi were worked out. A failure never takes the working out with it.
function workedOut(db, lo, hi, now = Date.now()) {
    try {
        if (settings.get(db, 'lifelog_from_locations') !== 'write') return;
        const end = Math.min(hi, now) + DAY;
        // Only dates that have something, not every day of a range that may be years long. A day either side: a local date is not the UTC one
        const starts = db.prepare(`SELECT start_at AS at FROM location_visits WHERE start_at BETWEEN @lo AND @hi
            UNION SELECT start_at FROM location_trips WHERE start_at BETWEEN @lo AND @hi
            UNION SELECT CAST(strftime('%s', e.start_at) AS INTEGER) * 1000 FROM location_episodes f JOIN lifelog_episodes e ON e.id = f.episode_id
                WHERE e.status = 'active' AND e.start_at BETWEEN @from AND @to`).all({ lo: lo - DAY, hi: end, from: iso(lo - DAY), to: iso(end) });
        const dates = new Set(starts.flatMap(({ at }) => [at - DAY, at, at + DAY].map((t) => iso(Math.min(t, end)).slice(0, 10))));
        // Every day a stay goes over, not only the one it began on
        for (const v of db.prepare('SELECT start_at AS a, COALESCE(end_at, @now) AS b FROM location_visits WHERE start_at <= @hi AND COALESCE(end_at, @now) >= @lo').all({ now, lo: lo - DAY, hi: end })) {
            for (let t = Math.max(v.a, lo - DAY); t < Math.min(v.b, end) + DAY; t += DAY) dates.add(iso(Math.min(t, end)).slice(0, 10));
        }
        for (const date of [...dates].sort()) write(db, date, now);
    } catch (err) {
        console.error('location episodes failed:', err.code || err.name); // not the message: it may be about a row
    }
}

module.exports = { planFor, write, workedOut };
