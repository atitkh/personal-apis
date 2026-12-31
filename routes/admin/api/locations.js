// Location sources (services/locationKeys.js): the write-only token of each, what each has sent, and working a day out again.
// Also the spots of places (services/locationSpots.js): only /locations/spots, /locations/day and /locations/week answer with positions, to the admin, and only /locations/wifi and /locations/places/:id/wifi with Wi-Fi names.
const locationKeys = require('../../../services/locationKeys');
const locationDays = require('../../../services/locationDays');
const locationSpots = require('../../../services/locationSpots');
const locationWifi = require('../../../services/locationWifi');
const locationLikely = require('../../../services/locationLikely');
const locationMap = require('../../../services/locationMap');
const locationQuiet = require('../../../services/locationQuiet');
const locationEpisodes = require('../../../services/locationEpisodes');
const settings = require('../../../services/settings');
const places = require('../../../services/places');
const { publicUrl } = require('../../../services/oauth');
const tz = require('../../../services/lib/tz');
const { HubError } = require('../../../services/errors');

const KNOWN = ['overland', 'home-assistant']; // always listed, set up or not
const iso = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());

function dateOf(date) {
    const at = typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
    if (Number.isNaN(at) || iso(at).slice(0, 10) !== date) throw Object.assign(new HubError(400, 'bad_request', 'Send { date } as YYYY-MM-DD.'), { field: 'date' });
    return date;
}

function overview(conn, now = new Date()) {
    const zone = tz.hubTz(conn, now);
    const today = tz.startOfDay(tz.todayIn(zone, now), zone);
    const sent = new Map(conn.prepare('SELECT source, MAX(at) AS last, COUNT(*) AS total, SUM(at >= ?) AS today FROM location_points GROUP BY source').all(today).map((r) => [r.source, r]));
    const keys = new Map(locationKeys.list(conn).filter((k) => !k.revoked_at).map((k) => [k.source, k]));
    const sources = [...new Set([...KNOWN, ...keys.keys(), ...sent.keys()])].map((source) => {
        const k = keys.get(source);
        const p = sent.get(source);
        return {
            source, key: k ? { id: k.id, paused: k.paused, last_used_at: k.last_used_at } : null,
            last_point_at: iso(p?.last), today: p?.today ?? 0, total: p?.total ?? 0,
        };
    });
    const count = (table) => conn.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    const first = conn.prepare('SELECT MIN(at) AS at FROM location_points').get().at;
    const base = publicUrl();
    return {
        timezone: zone, sources, points: count('location_points'), visits: count('location_visits'), trips: count('location_trips'),
        first_date: first === null ? null : tz.todayIn(zone, new Date(first)),
        quiet: locationQuiet.check(conn, now.getTime()), failures: locationQuiet.failures(),
        // The token travels with every request to it, so only https
        overland_url: base?.startsWith('https:') ? `${base}/hub/locations/overland` : null,
    };
}

module.exports = (api, ctx) => {
    const { db, audit } = ctx;
    const handle = (fn) => async (req, res, next) => {
        try { await fn(req, res, db.get()); } catch (err) {
            if (err instanceof HubError || err instanceof places.PlaceError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.field ? { field: err.field } : {}) });
            next(err);
        }
    };
    api.get('/locations/sources', handle((req, res, conn) => res.json(overview(conn))));
    api.post('/locations/work-out', handle((req, res, conn) => {
        const date = dateOf(req.body?.date);
        const now = Date.now();
        const { lo, hi } = locationDays.dayBounds(conn, date, now);
        if (lo > now) throw Object.assign(new HubError(400, 'bad_request', 'That day has not started yet.'), { field: 'date' });
        const counts = locationDays.workOut(conn, lo, Math.min(hi, now), now);
        audit.record(conn, 'admin', 'location_day_worked_out', { date }, req.ip);
        res.json({ date, ...counts });
    }));
    // Without a date: today, where Atit is
    api.get('/locations/day', handle(async (req, res, conn) => {
        await locationLikely.ready(conn);
        res.set('Cache-Control', 'no-store').json(locationMap.dayOnMap(conn, req.query.date === undefined ? undefined : dateOf(req.query.date)));
    }));
    // The week that holds the date, Monday to Sunday
    api.get('/locations/week', handle(async (req, res, conn) => {
        await locationLikely.ready(conn);
        res.set('Cache-Control', 'no-store').json(locationMap.weekOnMap(conn, req.query.date === undefined ? undefined : dateOf(req.query.date)));
    }));
    api.post('/locations/trips/:id/mode', handle((req, res, conn) => {
        const out = locationMap.setMode(conn, req.params.id, req.body?.mode);
        audit.record(conn, 'admin', 'location_trip_answered', out, req.ip);
        res.json(out);
    }));
    api.get('/locations/spots', handle((req, res, conn) => {
        res.set('Cache-Control', 'no-store').json({ places: locationSpots.placesWithoutSpot(conn), spots: locationSpots.newSpots(conn), unset: locationSpots.unset(conn) });
    }));
    // The audit rows: a place id and counts, never a position
    api.post('/locations/spots/confirm', handle((req, res, conn) => {
        const out = locationSpots.confirm(conn, req.body?.place_id, 'admin');
        audit.record(conn, 'admin', 'location_spot_confirmed', { id: out.id, points: out.points }, req.ip);
        res.json({ id: out.id, label: out.label });
    }));
    api.post('/locations/spots/save', handle((req, res, conn) => {
        const out = locationSpots.saveAs(conn, req.body || {}, 'admin');
        audit.record(conn, 'admin', 'location_spot_saved', { id: out.id }, req.ip);
        res.status(201).json({ id: out.id, label: out.label });
    }));
    api.post('/locations/spots/part-of', handle((req, res, conn) => {
        const out = locationSpots.partOf(conn, req.body || {}, 'admin');
        audit.record(conn, 'admin', 'location_spot_added', { id: out.id }, req.ip);
        res.json({ id: out.id, label: out.label });
    }));
    api.post('/locations/spots/dismiss', handle((req, res, conn) => {
        const out = locationSpots.dismiss(conn, req.body || {});
        audit.record(conn, 'admin', 'location_spot_dismissed', out, req.ip);
        res.json({ status: 'dismissed' });
    }));
    // The network is in the body, not in the address: addresses are logged. The audit row has the place only
    api.get('/locations/wifi', handle((req, res, conn) => {
        res.set('Cache-Control', 'no-store').json(locationWifi.recent(conn));
    }));
    api.get('/locations/places/:id/wifi', handle((req, res, conn) => {
        res.set('Cache-Control', 'no-store').json(locationWifi.ofPlace(conn, req.params.id));
    }));
    api.post('/locations/places/:id/wifi', handle((req, res, conn) => {
        const body = req.body || {};
        if ('by_hand' in body) {
            const added = locationWifi.put(conn, req.params.id, body);
            audit.record(conn, 'admin', body.by_hand ? 'location_wifi_added' : 'location_wifi_removed', { id: Number(req.params.id) }, req.ip);
            return res.set('Cache-Control', 'no-store').json(added);
        }
        const out = locationWifi.mark(conn, req.params.id, body);
        audit.record(conn, 'admin', body.here ? 'location_wifi_restored' : 'location_wifi_marked', { id: Number(req.params.id) }, req.ip);
        return res.set('Cache-Control', 'no-store').json(out);
    }));
    // Whether visits and trips, and work with agents, are filed in the lifelog
    for (const [path, name] of [['/locations/lifelog', 'lifelog_from_locations'], ['/locations/lifelog/work', 'lifelog_from_work']]) {
        api.get(path, handle((req, res, conn) => res.json({ mode: settings.get(conn, name) })));
        api.put(path, handle((req, res, conn) => {
            const mode = req.body?.mode;
            if (mode !== 'off' && mode !== 'write') throw Object.assign(new HubError(400, 'bad_request', 'Send { mode: "off" or "write" }.'), { field: 'mode' });
            settings.set(conn, name, mode);
            audit.record(conn, 'admin', `${name}_changed`, {}, req.ip);
            res.json({ mode });
        }));
    }
    api.get('/location-keys', handle((req, res, conn) => res.json({ keys: locationKeys.list(conn) })));
    // The token is in this answer and never again. The actions start with key_ like those of API keys: the live screens leave these out.
    api.post('/location-keys', handle((req, res, conn) => {
        const made = locationKeys.create(conn, req.body || {});
        audit.record(conn, 'admin', 'key_location_created', { id: made.id, source: made.source }, req.ip);
        res.status(201).json(made);
    }));
    api.patch('/location-keys/:id', handle((req, res, conn) => {
        if (!req.body || typeof req.body.paused !== 'boolean') throw new HubError(400, 'bad_request', 'Send { paused: true } or { paused: false }.');
        const now = locationKeys.setPaused(conn, req.params.id, req.body.paused);
        audit.record(conn, 'admin', now.paused ? 'key_location_paused' : 'key_location_resumed', { id: now.id, source: now.source }, req.ip);
        res.json(now);
    }));
    api.delete('/location-keys/:id', handle((req, res, conn) => {
        const gone = locationKeys.revoke(conn, req.params.id);
        audit.record(conn, 'admin', 'key_location_revoked', { id: gone.id, source: gone.source }, req.ip);
        res.json({ status: 'revoked', ...gone });
    }));
};
