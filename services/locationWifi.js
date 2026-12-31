// The Wi-Fi networks a place is recognised by, for its page: names, with how many access points each. The rule is that of
// services/locationDays.js: an access point counts when enough visits of this place saw it and none of another did. mark() takes a network out
// or back in, put() puts one at a place by hand or takes it back; the days since it was first seen are worked out again. recent() is the list to
// choose from.
//
// PRIVACY: network names are for the admin pages only, never /hub, MCP, errors, logs, notes or audit rows.
const locationDays = require('./locationDays');
const { HubError } = require('./errors');

const DAY = 24 * 60 * 60 * 1000;
const RECENT_MS = 30 * DAY;
const RECENT = 30;
const UNKNOWN_MS = 20 * 60 * 1000; // on a network no place has for this long: worth asking

// Which visits of which place saw which access point, as load() of locationDays reads it. A row per network, access point and visit.
const seen = (db, now) => db.prepare(`SELECT DISTINCT COALESCE(p.wifi, p.bssid) AS network, p.wifi AS name, p.bssid, v.place_id, v.id AS visit_id, v.start_at FROM location_visits v
    JOIN location_points p ON p.at BETWEEN v.start_at AND COALESCE(v.end_at, @now) AND ${locationDays.ONLY_THERE}
    WHERE v.place_id IS NOT NULL AND v.start_at >= @since AND COALESCE(v.how, '') != 'wifi-name' AND v.activity IS NULL AND p.bssid IS NOT NULL`).all({ now, since: now - locationDays.WIFI_DAYS * DAY });
const marksOf = (db) => db.prepare('SELECT place_id, network FROM place_wifi_not').all();
const handOf = (db) => new Map(db.prepare('SELECT network, place_id FROM place_wifi_hand').all().map((h) => [h.network, h.place_id]));
const nameOf = (network) => (/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(network) ? null : network);
const SEEN = 'FROM location_points WHERE COALESCE(wifi, bssid) = ?';
const key = (r) => `${r.place_id} ${r.network}`;

function placeId(db, id) {
    const row = /^\d{1,15}$/.test(String(id)) && db.prepare('SELECT id FROM places WHERE id = ?').get(Number(id));
    if (!row) throw new HubError(404, 'not_found', 'No such place.');
    return row.id;
}

// { networks: [{ network, name, access_points, visits }], noticed: [{ network, name, elsewhere }], marked: [{ network, name }] }. `noticed` was seen here and
// does not count: in too few visits yet, or (`elsewhere`) at another place too. `network` is what mark() takes; name is null without one.
// by_hand: [{ network, name, access_points, first_at }], only when there are any; such a network is in none of the other lists of any place.
function ofPlace(db, id, now = Date.now()) {
    const place = placeId(db, id);
    const all = marksOf(db);
    const marks = new Set(all.map(key));
    const hand = handOf(db);
    const mine = [...hand].filter(([, at]) => at === place).map(([network]) => network).sort((a, b) => a.localeCompare(b));
    const rows = seen(db, now).filter((r) => !marks.has(key(r)) && !hand.has(r.network));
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
        marked: all.filter((m) => m.place_id === place).map((m) => ({ network: m.network, name: nameOf(m.network) })),
        ...(mine.length ? { by_hand: mine.map((network) => ({ network, name: nameOf(network), ...db.prepare(`SELECT COUNT(DISTINCT bssid) AS access_points, MIN(at) AS first_at ${SEEN}`).get(network) })) } : {}),
    };
}

function mark(db, id, { network, here } = {}, now = Date.now()) {
    const place = placeId(db, id);
    if (typeof network !== 'string' || !network || network.length > 64 || typeof here !== 'boolean') throw new HubError(400, 'bad_request', 'Send { network, here: true or false }.');
    const at = seen(db, now).filter((r) => r.place_id === place && r.network === network).map((r) => r.start_at);
    const byHand = !here && handOf(db).get(network) === place;
    if (byHand) {
        db.prepare('DELETE FROM place_wifi_hand WHERE network = ?').run(network);
        const first = db.prepare(`SELECT MIN(at) AS at ${SEEN}`).get(network).at;
        if (first !== null) at.push(first - 1); // its points can be forgotten
    }
    if (here) db.prepare('DELETE FROM place_wifi_not WHERE place_id = ? AND network = ?').run(place, network);
    else if (!at.length && !byHand) throw new HubError(404, 'not_found', 'That network was not seen at this place.');
    else db.prepare('INSERT OR IGNORE INTO place_wifi_not (place_id, network) VALUES (?, ?)').run(place, network);
    if (at.length) locationDays.later(Math.min(...at));
    return ofPlace(db, place, now);
}

// Networks the phone was on lately, the newest first: [{ network, name, last_at, now, place, by_hand }]. place { id, label } is where it counts now.
// unknown: the network it is on now, for UNKNOWN_MS and at no place, or null.
function recent(db, now = Date.now()) {
    const hand = handOf(db);
    const label = db.prepare('SELECT id, label FROM places WHERE id = ?');
    const marks = new Set(marksOf(db).map(key));
    const learned = locationDays.knownFrom(seen(db, now).filter((r) => !marks.has(key(r)) && !hand.has(r.network)).map((r) => ({ bssid: r.bssid, place_id: r.place_id, visit: r.visit_id, at: r.start_at })));
    const rows = db.prepare(`SELECT COALESCE(wifi, bssid) AS network, MAX(at) AS last_at, json_group_array(DISTINCT bssid) AS bssids FROM location_points
        WHERE at BETWEEN ? AND ? AND COALESCE(wifi, bssid) IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT ${RECENT}`).all(now - RECENT_MS, now);
    const networks = rows.map((r, i) => {
        const id = hand.get(r.network) ?? JSON.parse(r.bssids).map((b) => (b ? learned(b, now) : null)).find((x) => x !== null) ?? null;
        return { network: r.network, name: nameOf(r.network), last_at: r.last_at, now: i === 0 && now - r.last_at <= locationDays.OTHER_GAP_MS, place: id === null ? null : label.get(id), by_hand: hand.has(r.network) };
    });
    const [on] = networks;
    if (!on || !on.now || on.place) return { networks, unknown: null };
    // From the last report back, until another network or too long without this one
    let since = on.last_at;
    for (const p of db.prepare(`SELECT at, COALESCE(wifi, bssid) AS network FROM location_points WHERE at < ? AND COALESCE(wifi, bssid) IS NOT NULL ORDER BY at DESC`).iterate(on.last_at)) {
        if (p.network !== on.network || since - p.at > locationDays.OTHER_GAP_MS) break;
        since = p.at;
    }
    return { networks, unknown: on.last_at - since >= UNKNOWN_MS ? { network: on.network, name: on.name, since } : null };
}

// The days are worked out from just before its first sight: the stay that ends there changes too.
// One place per network: with another one it is refused, unless `move`. Needs a circle: without one a hotspot could not be told from the place.
function put(db, id, { network, by_hand: on, move } = {}, now = Date.now()) {
    const place = placeId(db, id);
    if (typeof network !== 'string' || !network || network.length > 64 || typeof on !== 'boolean') throw new HubError(400, 'bad_request', 'Send { network, by_hand: true or false }.');
    const first = db.prepare(`SELECT MIN(at) AS at ${SEEN}`).get(network).at;
    const was = handOf(db).get(network);
    if (!on) {
        if (was !== place) throw new HubError(404, 'not_found', 'That network was not added to this place.');
        db.prepare('DELETE FROM place_wifi_hand WHERE network = ?').run(network);
    } else {
        if (first === null) throw new HubError(404, 'not_found', 'The phone was never on that network.');
        if (!db.prepare("SELECT 1 FROM place_rules WHERE place_id = ? AND type = 'radius' AND exclude = 0 AND lat IS NOT NULL AND lon IS NOT NULL").get(place)) throw new HubError(409, 'no_circle', 'Set this place on the map first.');
        if (was !== undefined && was !== place && move !== true) throw new HubError(409, 'other_place', 'That network was added to another place.');
        db.transaction(() => {
            db.prepare('INSERT INTO place_wifi_hand (network, place_id) VALUES (?, ?) ON CONFLICT (network) DO UPDATE SET place_id = excluded.place_id').run(network, place);
            db.prepare('DELETE FROM place_wifi_not WHERE place_id = ? AND network = ?').run(place, network);
        })();
    }
    if (first !== null) locationDays.later(first - 1);
    return ofPlace(db, place, now);
}

module.exports = { ofPlace, mark, recent, put };
