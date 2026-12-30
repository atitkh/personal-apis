// Whether location points should have come and did not. Worked out from what is stored each time it is asked, so points that arrive late clear it.
//   overland  another source shows he moved, and Overland sent nothing about that time: its points wait on the phone, or tracking is off
//   all       no source sent a point for locations.quiet_hours (0 = off)
// Overland being silent alone means nothing: it is silent all night at home. A paused or revoked source is not waited for.
// Also counts the calls of the sources that were refused or failed, in memory: they start at zero with the hub.
//
// PRIVACY: what leaves this file has no position and no place, and of a failed call only its status and time.
const { dist, BAD_ACCURACY_M } = require('./locationDays');
const settings = require('./settings');

const MIN = 60 * 1000;
const MAIN = 'overland';
const usable = (p) => !(p.accuracy > BAD_ACCURACY_M);
const AWAY_M = 500;
const SILENT_MS = 30 * MIN; // before and after the point that shows him away: it may have waited for a connection

// Home Assistant comes in with a token of its own or over a connection (services/connections), which needs none.
function activeSources(db) {
    const keys = db.prepare('SELECT source, paused, created_at FROM location_source_keys WHERE revoked_at IS NULL').all();
    const out = new Map(keys.filter((k) => !k.paused).map((k) => [k.source, Date.parse(k.created_at)]));
    const { sourceOf } = require('./connections');
    const links = db.prepare(`SELECT type, not_before, created_at FROM connections c WHERE paused = 0
        AND EXISTS (SELECT 1 FROM connection_feeds f WHERE f.connection_id = c.id AND f.enabled = 1 AND f.domain = 'locations')`).all();
    for (const c of links) {
        const source = sourceOf(c.type);
        if (!source || keys.some((k) => k.source === source && k.paused)) continue;
        out.set(source, Math.max(out.get(source) ?? 0, c.not_before ?? 0, Date.parse(c.created_at)));
    }
    return out; // source => since when it can have sent
}

// The end of the last pause of these sources, or of a time that was forgotten: nothing from before it is missing.
function excusedUntil(db, sources) {
    const resumed = db.prepare("SELECT MAX(at) AS at FROM audit_log WHERE action = 'key_location_resumed' AND json_extract(detail, '$.source') = ?");
    const forgotten = db.prepare('SELECT MAX(to_at) AS at FROM location_forgotten').get().at ?? 0;
    return Math.max(forgotten, ...sources.map((s) => Date.parse(resumed.get(s).at ?? '') || 0));
}

function overlandQuiet(db, active, now) {
    const others = [...active.keys()].filter((s) => s !== MAIN);
    if (!active.has(MAIN) || !others.length) return null;
    const last = db.prepare('SELECT MAX(at) AS at FROM location_points WHERE source = ?').get(MAIN).at;
    if (last === null || now - last < 2 * SILENT_MS) return null;
    const spot = db.prepare('SELECT lat, lon, accuracy FROM location_points WHERE source = ? ORDER BY at DESC LIMIT 50').all(MAIN).find(usable);
    if (!spot) return null;
    const from = Math.max(last, excusedUntil(db, [MAIN])) + SILENT_MS;
    const later = db.prepare(`SELECT lat, lon, accuracy FROM location_points WHERE at BETWEEN ? AND ? AND source IN (${others.map(() => '?').join(', ')}) ORDER BY at`);
    for (const p of later.iterate(from, now - SILENT_MS, ...others)) if (usable(p) && dist(spot, p) > AWAY_M) return { since: new Date(last).toISOString() };
    return null;
}

function allQuiet(db, active, now) {
    const hours = settings.get(db, 'locations.quiet_hours');
    if (!hours || !active.size) return null;
    const names = [...active.keys()];
    const last = db.prepare(`SELECT MAX(at) AS at FROM location_points WHERE source IN (${names.map(() => '?').join(', ')})`).get(...names).at;
    const over = (at) => now - at >= hours * 60 * MIN;
    if (last === null || !over(Math.max(last, ...active.values())) || !over(excusedUntil(db, names))) return null;
    return { since: new Date(last).toISOString(), hours };
}

// { overland: { since } | null, all: { since, hours } | null }
function check(db, now = Date.now()) {
    const active = activeSources(db);
    return { overland: overlandQuiet(db, active, now), all: allQuiet(db, active, now) };
}

/* ---------- refused and failed calls ---------- */

const failed = new Map(); // "source status" => { source, status, count, last_at }

// Before the token check. A call without a live token belongs to no source: it is counted under source null, by the route it came to.
const watch = (route) => (req, res, next) => {
    res.on('finish', () => {
        if (res.statusCode < 400) return;
        const source = req.locationKey?.source ?? null;
        const key = `${source ?? `? ${route}`} ${res.statusCode}`;
        const f = failed.get(key) ?? { source, route, status: res.statusCode, count: 0 };
        failed.set(key, { ...f, route, count: f.count + 1, last_at: new Date().toISOString() });
    });
    next();
};

// Newest first.
const failures = () => [...failed.values()].sort((a, b) => b.last_at.localeCompare(a.last_at));

module.exports = { check, watch, failures, clearFailures: () => failed.clear() };
