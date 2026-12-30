// Calendar events that are over as lifelog episodes, filed as derived ones (services/connections/calendar.js reads them). The setting
// lifelog_from_calendar turns it off. Until 2026-12-30 the nightly job filed meetings: those stay, and nothing is filed over one of them.
const lifelog = require('./lifelog');
const settings = require('./settings');

const DAY = 24 * 60 * 60 * 1000;
const BACK = 14 * DAY;
const SAME_START = 5 * 60 * 1000;
const SAME_FLIGHT = 30 * 60 * 1000;
const ACTOR = 'calendar';
const MARK = 'Auto: calendar (';    // then the key
const AUTO = 'Auto: ';              // how the nightly job starts the detail of its own
const UNTITLED = 'Meeting without a title';
const iso = (ms) => new Date(ms).toISOString();

// Links to video calls are left out: they can hold a password, and agents with lifelog access read the place
const placeOf = (v) => String(v || '').replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '').replace(/\s+/g, ' ').replace(/^[\s,;|()-]+|[\s,;|(-]+$/g, '').slice(0, 120) || null;
const titleOf = (v) => String(v || '').normalize('NFKC').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120).trim() || UNTITLED;
const wordsOf = (title) => titleOf(titleOf(title).replace(/\u2708\ufe0f?/g, '')).toLowerCase(); // the nightly job left the aeroplane out

// Somebody else has a revision on it: it is theirs now.
const touched = (db, id) => db.prepare('SELECT 1 FROM lifelog_episode_revisions WHERE episode_id = ? AND actor != ?').get(id, ACTOR) !== undefined;

// Files the events of one calendar { id, title, notBefore }: `events` as ics.js gives them. `complete` and `unsure` say whether an event that is not
// there is really gone. Counts: { created, changed, cancelled }.
function write(db, calendar, events, { complete = false, unsure = [], now = Date.now() } = {}) {
    const out = { created: 0, changed: 0, cancelled: 0 };
    if (settings.get(db, 'lifelog_from_calendar') !== 'write') return out;
    const at = { now: new Date(now) };
    const floor = now - BACK;
    return db.transaction(() => {
        const rowOf = db.prepare('SELECT episode_id AS id FROM calendar_episodes WHERE key = ?');
        const episode = db.prepare('SELECT id, start_at, status FROM lifelog_episodes WHERE id = ?');
        const others = db.prepare(`SELECT f.key, f.episode_id AS id, c.id AS connection FROM calendar_episodes f LEFT JOIN connections c ON c.id = f.connection_id
            WHERE f.event = ? AND f.connection_id != ?`);
        const put = db.prepare('INSERT INTO calendar_episodes (key, connection_id, event, episode_id) VALUES (?, ?, ?, ?)');
        const near = db.prepare(`SELECT title FROM lifelog_episodes WHERE kind IN ('meeting', 'class', 'flight') AND status = 'active' AND start_at BETWEEN ? AND ?
            AND substr(detail, 1, ${AUTO.length}) = '${AUTO}' AND substr(detail, 1, ${MARK.length}) != '${MARK}'`);
        // A flight the hub knows is no meeting: the flights and the trips of the day have it, and mails put it in the calendar once or twice
        const flight = db.prepare("SELECT 1 FROM flights WHERE CAST(strftime('%s', sched_dep) AS INTEGER) * 1000 BETWEEN ? AND ?");
        const keys = new Set();
        for (const e of events) {
            if (e.end > now || flight.get(e.start - SAME_FLIGHT, e.start + SAME_FLIGHT)) continue;
            const key = `${calendar.id} ${e.event}`;
            keys.add(key);
            const title = titleOf(e.title);
            const input = {
                kind: 'meeting', title, start_at: iso(e.start), end_at: iso(e.end), place: placeOf(e.place),
                detail: `${MARK}${key}). From the calendar ${calendar.title}.`, source: 'derived', confidence: 0.9, status: 'active', note: 'calendar',
            };
            let row = rowOf.get(key);
            const elsewhere = others.all(e.event, calendar.id);
            // The calendar was removed and added again: its episodes are this one's now, also those that were deleted
            const left = !row && elsewhere.find((o) => o.connection === null);
            if (left) {
                db.prepare('DELETE FROM calendar_episodes WHERE key = ?').run(left.key);
                put.run(key, calendar.id, e.event, left.id);
                row = { id: left.id };
            }
            const there = row && episode.get(row.id);
            if (row && !there) continue; // deleted for good
            if (there?.status !== 'active' && elsewhere.some((o) => { // another calendar has it already, or had it and it was deleted
                if (o === left) return false;
                const other = episode.get(o.id);
                return !other || other.status === 'active' || touched(db, other.id);
            })) continue;
            if (!row) {
                if (e.start < floor || e.end < calendar.notBefore) continue;
                if (near.all(iso(e.start - SAME_START), iso(e.start + SAME_START)).some((o) => wordsOf(o.title) === wordsOf(title))) continue;
                put.run(key, calendar.id, e.event, lifelog.createEpisode(db, input, ACTOR, at).id);
                out.created += 1;
            } else if ((e.start >= floor || Date.parse(there.start_at) >= floor) && !touched(db, row.id)
                && lifelog.updateEpisode(db, row.id, input, ACTOR, at).status === 'updated') {
                out.changed += 1;
            }
        }
        if (!complete) return out;
        // What the calendar no longer has, or has at a time that is still to come
        const doubt = new Set(unsure);
        const mine = db.prepare(`SELECT e.id, f.key, f.event FROM calendar_episodes f JOIN lifelog_episodes e ON e.id = f.episode_id
            WHERE f.connection_id = ? AND e.status = 'active' AND e.start_at >= ?`).all(calendar.id, iso(floor));
        for (const e of mine) {
            if (keys.has(e.key) || doubt.has(e.event.split(' ')[0]) || touched(db, e.id)) continue;
            lifelog.updateEpisode(db, e.id, { status: 'cancelled', note: 'calendar' }, ACTOR, at);
            out.cancelled += 1;
        }
        return out;
    })();
}

// For the page: active episodes of a connection by local date since `since`, and when the last one ended (UTC ms).
function counted(db, id, since = '9999-12-31') {
    const from = "FROM calendar_episodes f JOIN lifelog_episodes e ON e.id = f.episode_id WHERE f.connection_id = ? AND e.status = 'active'";
    const last = db.prepare(`SELECT MAX(e.end_at) AS at ${from}`).get(id).at;
    return { days: new Map(db.prepare(`SELECT e.local_date AS date, COUNT(*) AS n ${from} AND e.local_date >= ? GROUP BY 1`).all(id, since).map((r) => [r.date, r.n])), last: last ? Date.parse(last) : null };
}

module.exports = { write, counted };
