// What is true about Atit at this moment, for agents that ask before they bother him (tool `now`, GET /hub/now). Worked out when asked, nothing stored.
//
//   read   his clock and zone, in a meeting or free, probably asleep or up, working with an agent or not
//   where  also the place or the way, the trip, titles of meetings, which agent and project. Never positions, addresses or Wi-Fi names
//
// Every part has `as_of` and `fresh`. What is not known is "unknown", and what the level may not see is left out. At level read nothing may tell the
// place: no `since` of the zone (it can be when he arrived), and asleep is the word only, as of now.
const apiKeys = require('./apiKeys');
const connections = require('./connections');
const domains = require('./domains');
const locationDays = require('./locationDays');
const signals = require('./signals');
const trips = require('./trips');
const work = require('./work');
const { zoneInUse, startOfDay, todayIn, hourIn } = require('./lib/tz');

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const POSITION_MS = 90 * MIN;
const QUIET_MS = 60 * MIN;
const UP_MS = 30 * MIN;
const NIGHT = { from: 23, to: 10 };
const SAME_SPOT_M = 150;
const WAYS = { drive: 'driving', walk: 'walking', run: 'running', bike: 'cycling', train: 'by train', bus: 'by bus', flight: 'flying' };
const HIGHER = 'now:where would add where he is, his trip, titles of meetings, and which agent and project he works with. If you need it, ask Atit.';

const iso = (ms) => new Date(ms).toISOString();
const ago = (ms) => (ms < HOUR ? `${Math.max(1, Math.round(ms / MIN))} min ago` : ms < 2 * DAY ? `${Math.round(ms / HOUR)} h ago` : `${Math.round(ms / DAY)} days ago`);

function clock(zone, now, where) {
    const at = new Date(now);
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
    return {
        local: `${todayIn(zone.tz, at)} ${time}`, weekday: new Intl.DateTimeFormat('en-US', { timeZone: zone.tz, weekday: 'long' }).format(at),
        timezone: zone.tz, why: zone.why, ...(where && zone.since !== null && { since: iso(zone.since) }), as_of: iso(now), fresh: true,
    };
}

// One calendar that was not read for twice its interval makes "free" unknown; a meeting that a fresh one shows still counts.
function meetings(db, now, where) {
    const all = connections.calendars(db);
    if (!all.length) return { state: 'unknown', text: 'no calendar is connected', as_of: iso(now), fresh: false };
    const isFresh = (c) => c.readAt !== null && now - c.readAt <= 2 * c.every;
    const fresh = all.filter(isFresh);
    const events = fresh.flatMap((c) => c.events).sort((a, b) => a.start - b.start);
    const on = events.filter((e) => e.start <= now && e.end > now);
    const next = events.find((e) => e.start > now && e.start <= now + DAY);
    const title = (e) => (where && e.title ? { title: e.title } : {});
    const last = on.reduce((a, b) => (a && a.end >= b.end ? a : b), null);
    const read = (last ? fresh : all).map((c) => c.readAt).filter((t) => t !== null);
    const stale = !last && fresh.length < all.length;
    return {
        state: last ? 'in a meeting' : stale ? 'unknown' : 'free',
        ...(last && { until: iso(last.end), ...title(last) }),
        ...(next && { next: { start: iso(next.start), ...title(next) } }),
        ...(stale && { text: read.length ? `a calendar was last read ${ago(now - Math.min(...read))}` : 'a calendar was not read yet' }),
        as_of: read.length ? iso(Math.min(...read)) : null, fresh: !stale,
    };
}

// The last visit or trip: { row, kind, at (the last sign), fresh }, or null.
function position(db, now) {
    const last = db.prepare('SELECT MAX(at) AS at FROM location_points WHERE at <= ?').get(now).at;
    if (last === null) return null;
    const { visits, trips: ways } = locationDays.spanOf(db, last - DAY, now + 1, now);
    const rows = [...visits.map((row) => ({ row, kind: 'visit' })), ...ways.map((row) => ({ row, kind: 'trip' }))].filter((r) => r.row.start_at <= now);
    if (!rows.length) return null;
    const { row, kind } = rows.reduce((a, b) => ((b.row.end_at ?? Infinity) > (a.row.end_at ?? Infinity) || (b.row.end_at === a.row.end_at && b.row.start_at > a.row.start_at) ? b : a));
    const at = Math.min(last, row.end_at ?? last);
    // At home on its Wi-Fi the phone is silent for hours; `ongoing` ends that after a while
    const homeWifi = kind === 'visit' && row.ongoing && row.place_kind === 'home' && String(row.how).startsWith('wifi');
    return { row, kind, at, fresh: homeWifi || now - at <= POSITION_MS };
}

function whereOf(pos, now) {
    if (!pos) return { state: 'unknown', as_of: null, fresh: false };
    const { row, kind, at, fresh } = pos;
    const state = kind === 'trip' ? ['on the way', WAYS[row.mode]].filter(Boolean).join(', ')
        : row.place_kind === 'home' ? 'at home' : row.name ? `at ${row.name}` : 'at a spot without a name';
    // The row ended and nothing says what came after
    const over = !row.ongoing && row.end_at !== null;
    return { state, since: iso(row.start_at), ...((!fresh || over) && { text: `last seen ${ago(now - at)}` }), as_of: iso(at), fresh };
}

const lastWrote = (db, now) => db.prepare('SELECT MAX(at) AS at FROM work_presence WHERE at <= ?').get(now).at;

// Home, or where he was at 4 in the last night that is over
function sleepsHere(db, pos, zone, now) {
    if (pos.kind !== 'visit' || !pos.row.ongoing) return false;
    if (pos.row.place_kind === 'home') return true;
    const day = todayIn(zone, new Date(now - 16 * HOUR));
    const night = Number(startOfDay(day, zone)) + 4 * HOUR;
    const then = db.prepare('SELECT id, place_id, lat, lon FROM location_visits WHERE start_at <= @night AND COALESCE(end_at, @now) > @night ORDER BY start_at DESC LIMIT 1').get({ night, now });
    if (!then) return false;
    if (then.id === pos.row.id || (then.place_id !== null && then.place_id === pos.row.place_id)) return true;
    const here = db.prepare('SELECT place_id, lat, lon FROM location_visits WHERE id = ?').get(pos.row.id);
    return then.place_id === null && here.place_id === null && then.lat !== null && here.lat !== null && locationDays.dist(then, here) <= SAME_SPOT_M;
}

function asleep(db, pos, zone, now, where) {
    const wrote = lastWrote(db, now);
    // Steps come by the hour: the last hour with some may have had them at its start or its end
    const hour = domains.isEnabled(db, 'health')
        ? db.prepare("SELECT MAX(at) AS at FROM health_hours WHERE measure = 'steps' AND value > 0 AND at <= ?").get(now).at : null;
    const moved = pos && pos.kind === 'trip' && pos.row.ongoing ? pos.at : null;
    const sign = Math.max(wrote ?? 0, hour ?? 0, moved ?? 0);
    const h = hourIn(zone, new Date(now));
    const quiet = now - (wrote ?? 0) >= QUIET_MS && now - ((hour ?? -HOUR) + HOUR) >= QUIET_MS;
    let state = 'unknown';
    let text = 'nothing says so either way';
    if (sign && now - sign <= UP_MS) { state = 'up'; text = `a sign of him ${ago(now - sign)}`; }
    else if ((h >= NIGHT.from || h < NIGHT.to) && quiet && pos && pos.fresh && sleepsHere(db, pos, zone, now)) { state = 'probably asleep'; text = 'night, where he sleeps, and no sign of him for an hour'; }
    return { state, ...(where && { text, ...(sign && { last_sign: iso(sign) }) }), as_of: iso(now), fresh: state !== 'unknown' };
}

// He wrote to an agent in the last half hour and it did something since the last pause
function working(db, now, where) {
    const wrote = work.messages(db, now, now);
    const agents = new Map();
    for (const s of work.steps(db, now - work.PAUSE_MS, now + 1)) {
        const slug = s.slug || null;
        if (s.start_at > now || !work.withAtit(wrote, { agent: s.agent, slug }, [[s.start_at, now]]).length) continue;
        agents.set(s.agent, { agent: s.agent, title: s.title || agents.get(s.agent)?.title || null });
    }
    for (const agent of wrote.keys()) {
        const e = signals.now(agent, now);
        if (e && work.withAtit(wrote, { agent, slug: e.project?.slug || null }, [[e.at, now]]).length) agents.set(agent, { agent, title: e.project?.title || null });
    }
    const projects = domains.isEnabled(db, 'projects');
    return {
        state: agents.size ? 'yes' : 'no',
        ...(where && agents.size && { with: [...agents.values()].map(({ agent, title }) => ({ agent, ...(projects && title && { project: title }) })) }),
        as_of: iso(now), fresh: true,
    };
}

function tripOf(db, now) {
    const rows = trips.list(db, { phase: 'ongoing', now: new Date(now) }).trips;
    return { state: rows.length ? 'on a trip' : 'no trip', ...(rows.length && { titles: rows.map((t) => t.title) }), as_of: iso(now), fresh: true };
}

const levelOf = (scopes) => (apiKeys.hasScope(scopes, 'now:where') ? 'where' : 'read');

function answer(db, level, now = Date.now()) {
    const where = level === 'where';
    const zone = zoneInUse(db, new Date(now));
    const out = { level: where ? 'now:where. There is no higher level.' : `now:read. ${HIGHER}`, time: clock(zone, now, where) };
    // Positions, meetings and signs of him are lifelog data
    if (domains.isEnabled(db, 'lifelog')) {
        const pos = position(db, now);
        out.busy = meetings(db, now, where);
        out.asleep = asleep(db, pos, zone.tz, now, where);
        if (where) out.where = whereOf(pos, now);
    }
    out.working_with_agent = working(db, now, where);
    if (where && domains.isEnabled(db, 'trips')) out.trip = tripOf(db, now);
    return out;
}

module.exports = { answer, levelOf };
