// The Wi-Fi networks a place is recognised by, for its page: names, with how many access points each. The rule is that of
// services/locationDays.js: an access point counts when enough visits of this place saw it and none of another did. mark() takes a network out
// or back in, and the days since it was first seen there are worked out again.
//
// PRIVACY: network names are for the admin pages only, never /hub, MCP, errors, logs, notes or audit rows.
const locationDays = require('./locationDays');
const { HubError } = require('./errors');

const DAY = 24 * 60 * 60 * 1000;

// Which visits of which place saw which access point, as load() of locationDays reads it. A row per network, access point and visit.
const seen = (db, now) => db.prepare(`SELECT DISTINCT COALESCE(p.wifi, p.bssid) AS network, p.wifi AS name, p.bssid, v.place_id, v.id AS visit_id, v.start_at FROM location_visits v
    JOIN location_points p ON p.at BETWEEN v.start_at AND COALESCE(v.end_at, @now) AND ${locationDays.ONLY_THERE}
    WHERE v.place_id IS NOT NULL AND v.start_at >= @since AND COALESCE(v.how, '') != 'wifi-name' AND v.activity IS NULL AND p.bssid IS NOT NULL`).all({ now, since: now - locationDays.WIFI_DAYS * DAY });
const marksOf = (db) => db.prepare('SELECT place_id, network FROM place_wifi_not').all();
const key = (r) => `${r.place_id} ${r.network}`;

function placeId(db, id) {
    const row = /^\d{1,15}$/.test(String(id)) && db.prepare('SELECT id FROM places WHERE id = ?').get(Number(id));
    if (!row) throw new HubError(404, 'not_found', 'No such place.');
    return row.id;
}

// { networks: [{ network, name, access_points, visits }], noticed: [{ network, name, elsewhere }], marked: [{ network, name }] }. `noticed` was seen here and
// does not count: in too few visits yet, or (`elsewhere`) at another place too. `network` is what mark() takes; name is null without one.
function ofPlace(db, id, now = Date.now()) {
    const place = placeId(db, id);
    const all = marksOf(db);
    const marks = new Set(all.map(key));
    const rows = seen(db, now).filter((r) => !marks.has(key(r)));
    const elsewhere = new Set(rows.filter((r) => r.place_id !== place).map((r) => r.bssid));
    const points = new Map();
    for (const r of rows.filter((x) => x.place_id === place && !elsewhere.has(x.bssid))) points.set(r.bssid, [...(points.get(r.bssid) || []), r]);
    const networks = new Map();
    for (const list of points.values()) {
        if (new Set(list.map((r) => r.visit_id)).size < locationDays.WIFI_VISITS) continue;
        for (const r of list) {
            const n = networks.get(r.network) || { network: r.network, name: r.name, bssids: new Set(), visits: new Set() };
            n.bssids.add(r.bssid);
            n.visits.add(r.visit_id);
            networks.set(r.network, n);
        }
    }
    const noticed = new Map();
    for (const r of rows.filter((x) => x.place_id === place && !networks.has(x.network))) {
        const n = noticed.get(r.network) || { network: r.network, name: r.name, elsewhere: false };
        n.elsewhere = n.elsewhere || elsewhere.has(r.bssid);
        noticed.set(r.network, n);
    }
    return {
        noticed: [...noticed.values()].sort((a, b) => a.network.localeCompare(b.network)),
        networks: [...networks.values()].map((n) => ({ network: n.network, name: n.name, access_points: n.bssids.size, visits: n.visits.size })).sort((a, b) => b.visits - a.visits || a.network.localeCompare(b.network)),
        marked: all.filter((m) => m.place_id === place).map((m) => ({ network: m.network, name: /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(m.network) ? null : m.network })),
    };
}

function mark(db, id, { network, here } = {}, now = Date.now()) {
    const place = placeId(db, id);
    if (typeof network !== 'string' || !network || network.length > 64 || typeof here !== 'boolean') throw new HubError(400, 'bad_request', 'Send { network, here: true or false }.');
    const at = seen(db, now).filter((r) => r.place_id === place && r.network === network).map((r) => r.start_at);
    if (here) db.prepare('DELETE FROM place_wifi_not WHERE place_id = ? AND network = ?').run(place, network);
    else if (!at.length) throw new HubError(404, 'not_found', 'That network was not seen at this place.');
    else db.prepare('INSERT OR IGNORE INTO place_wifi_not (place_id, network) VALUES (?, ?)').run(place, network);
    if (at.length) locationDays.later(Math.min(...at));
    return ofPlace(db, place, now);
}

module.exports = { ofPlace, mark };
