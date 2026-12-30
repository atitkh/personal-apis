// Finished visits and trips as lifelog episodes. Beside the nightly job (workspace daily_hub_update.py) until that stops
// filing its own: in `compare` (the default) nothing is written, in `write` the episodes are filed as derived ones.
// Never positions or Wi-Fi: agents with lifelog access read these.
const lifelog = require('./lifelog');
const locationDays = require('./locationDays');
const settings = require('./settings');
const tz = require('./lib/tz');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const ACTOR = 'locations';
const MARK = 'Auto: locations (';   // then the key, `visit 12` or `trip 5`; the nightly job leaves these alone
const AUTO = 'Auto: ';              // how the nightly job starts the detail of its own
const UNNAMED_MS = 20 * MIN;
const MODES = { drive: 'Drive', walk: 'Walk', run: 'Run', bike: 'Bike ride', train: 'Train', bus: 'Bus', flight: 'Flight' };
const group = (kind) => (kind === 'stay' ? 'stay' : MODES[kind] ? 'travel' : null); // work and meetings have none
const iso = (ms) => new Date(ms).toISOString();

const nameOfVisit = (db, id) => (id ? db.prepare(`SELECT COALESCE(p.label, a.name) AS name FROM location_visits v
    LEFT JOIN places p ON p.id = v.place_id LEFT JOIN airports a ON a.iata = v.airport_iata WHERE v.id = ?`).get(id)?.name : null) || null;

// The words of the nightly job: "Drive from A to B", "Drive around A", "Drive".
function tripTitle(mode, from, to) {
    const word = MODES[mode];
    if (from && to && from !== to) return `${word} from ${from} to ${to}`;
    return to || from ? `${word} around ${to || from}` : word;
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
    const stays = day.visits.filter((v) => done(v) && (v.name || v.end_at - v.start_at > UNNAMED_MS))
        .map((v) => one(`visit ${v.id}`, 'stay', v.name ? `At ${v.name}` : 'At a spot without a name', v, v.name, v.place_id || null,
            `${Math.round((v.end_at - v.start_at) / MIN)} minutes.`));
    const trips = day.trips.filter((t) => done(t) && MODES[t.mode])
        .map((t) => one(`trip ${t.id}`, t.mode, tripTitle(t.mode, nameOfVisit(db, t.from_visit_id), nameOfVisit(db, t.to_visit_id)), t, null, null,
            t.distance ? `${(t.distance / 1609.344).toFixed(1)} miles.` : 'Distance unknown.'));
    return [...stays, ...trips].sort((a, b) => a.start_at.localeCompare(b.start_at));
}

// The stay and travel episodes the nightly job filed for that date.
const nightly = (db, date) => lifelog.listEpisodes(db, { from: date, to: date, source: 'derived', status: 'active', limit: 200, order: 'asc' }).episodes
    .filter((e) => group(e.kind) && e.detail?.startsWith(AUTO) && !e.detail.startsWith(MARK));

const times = (e) => [Date.parse(e.start_at), Date.parse(e.end_at || e.start_at)];
const shared = (a, b) => Math.min(times(a)[1], times(b)[1]) - Math.max(times(a)[0], times(b)[0]);
const shorter = (a, b) => Math.min(times(a)[1] - times(a)[0], times(b)[1] - times(b)[0]);
const brief = (e) => ({ kind: e.kind, title: e.title, start_at: e.start_at, end_at: e.end_at || null });

// The plan beside what the nightly job filed. Shifts are in minutes, new minus old.
function compare(db, date, now = Date.now()) {
    const plan = planFor(db, date, now);
    const old = nightly(db, date);
    const pairs = plan.flatMap((p) => old.filter((o) => group(o.kind) === group(p.kind) && shared(p, o) > 0).map((o) => ({ p, o })))
        .sort((a, b) => shared(b.p, b.o) - shared(a.p, a.o));
    const used = new Set();
    const matched = [];
    for (const { p, o } of pairs) {
        if (used.has(p) || used.has(o)) continue;
        used.add(p).add(o);
        const shift = (i) => Math.round((times(p)[i] - times(o)[i]) / MIN);
        matched.push({ new: brief(p), old: brief(o), start_shift: shift(0), end_shift: shift(1), other_name: p.title !== o.title });
    }
    return {
        date, tz: tz.zoneOn(db, date, new Date(now)), matched: matched.sort((a, b) => a.new.start_at.localeCompare(b.new.start_at)),
        only_new: plan.filter((p) => !used.has(p)).map(brief), only_old: old.filter((o) => !used.has(o)).map(brief),
    };
}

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
        // A day either side: a local date is not the UTC one
        for (let at = lo - DAY; at < end + DAY; at += DAY) write(db, iso(Math.min(at, end)).slice(0, 10), now);
    } catch (err) {
        console.error('location episodes failed:', err.code || err.name); // not the message: it may be about a row
    }
}

// The last `days` dates, newest first, with the date of the first visit: from then on there is something to compare.
function overview(db, days = 7, now = Date.now()) {
    const zone = tz.hubTz(db, new Date(now));
    const today = tz.todayIn(zone, new Date(now));
    const first = db.prepare('SELECT MIN(start_at) AS at FROM location_visits').get().at;
    const dates = Array.from({ length: days }, (_, i) => iso(Date.parse(`${today}T00:00:00Z`) - i * DAY).slice(0, 10));
    return {
        mode: settings.get(db, 'lifelog_from_locations'),
        since: first === null ? null : tz.todayIn(zone, new Date(first)),
        days: dates.map((d) => compare(db, d, now)),
    };
}

module.exports = { planFor, compare, write, workedOut, overview };
