// The search of the Places page: names of our own map in the area shown, and, only when Atit asks for anywhere, OpenStreetMap's Nominatim.
// Its usage policy (https://operations.osmfoundation.org/policies/nominatim/): at most one request a second for the whole hub, a User-Agent that
// names the application, no search while typing, results cached, the credit shown on the page, and a way to switch it off or to another
// server without an update (the setting places.search_url).
//
// PRIVACY: only the words typed are sent. Never the bounds, a position or a time: they would say where he is or was. Logs and audit rows get no words.
const mapNames = require('./mapNames');
const places = require('./places');
const settings = require('./settings');

const USER_AGENT = 'personal-hub (self-hosted, single user)';
const GAP_MS = 1100;                    // between two requests
const REST_MS = 5 * 60 * 1000;          // after "too many requests" or "refused"
const TIMEOUT_MS = 8000;
const MAX_WAITING = 3;
const MAX_BYTES = 256 * 1024;
const LIMIT = 8;
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_KEPT = 300;
const SAME_M = 100;
// Two decimal numbers or degrees next to each other: a position, which is never sent
const POSITION = /\d{1,3}(?:\.\d+\s*°?|\s*°[\d\s.'"′″]*)\s*[NSEW]?[\s,;/]+[NSEW]?\s*[-+]?\d{1,3}(?:\.\d+|\s*°)/i;

const kept = new Map();                 // url and words -> { at, results }
let queue = Promise.resolve();
let waiting = 0;
let lastAt = -Infinity;
let restUntil = 0;

const failed = (code) => Object.assign(new Error(code), { code });
const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

async function bodyOf(res) {
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body || []) {
        size += chunk.length;
        if (size > MAX_BYTES) throw failed('too_large');
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function shape(r) {
    const lat = Number(r?.lat ?? NaN);
    const lon = Number(r?.lon ?? NaN);
    const whole = text(r?.display_name, 300);
    if (!whole || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    const street = [text(r.address?.house_number, 20), text(r.address?.road, 90)];
    const name = text(r.name, 120) || (street.every(Boolean) ? street.join(' ') : whole.split(',')[0].slice(0, 120));
    const kind = [r.type, r.category].map((k) => text(k, 40)).find((k) => k && k !== 'yes') || 'place';
    return { name, kind, address: (whole.startsWith(`${name}, `) ? whole.slice(name.length + 2) : whole === name ? '' : whole) || null, lat, lon };
}

async function request(base, q) {
    const url = new URL(base);
    url.search = new URLSearchParams({ q, format: 'jsonv2', limit: String(LIMIT), addressdetails: '1', 'accept-language': 'en' }).toString();
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status !== 200) {
        if (res.status === 429 || res.status === 403) restUntil = Date.now() + REST_MS;
        res.body?.cancel().catch(() => {});
        throw failed(`http_${res.status}`); // a redirect too: the words go to no other host
    }
    const list = await bodyOf(res);
    if (!Array.isArray(list)) throw failed('bad_answer');
    return list.slice(0, LIMIT).map(shape).filter(Boolean);
}

function fromCache(key) {
    const hit = kept.get(key);
    if (hit && Date.now() - hit.at < KEEP_MS) return hit.results;
    kept.delete(key);
    return null;
}

// { osm, results }
async function ask(db, q) {
    const base = settings.get(db, 'places.search_url');
    if (!base) return { osm: 'off', results: [] };
    if (POSITION.test(q)) return { osm: 'not_asked', results: [] };
    const key = `${base} ${q.toLowerCase()}`;
    const known = fromCache(key);
    if (known) return { osm: 'cached', results: known };
    if (waiting >= MAX_WAITING || Date.now() < restUntil) return { osm: 'busy', results: [] };
    waiting += 1;
    const turn = queue.then(async () => {
        const again = fromCache(key); // the one before may have asked the same
        if (again) return { osm: 'cached', results: again };
        if (Date.now() < restUntil) return { osm: 'busy', results: [] };
        const wait = lastAt + GAP_MS - Date.now();
        if (wait > 0) await new Promise((resolve) => { setTimeout(resolve, Math.min(wait, GAP_MS)); });
        lastAt = Date.now();
        try {
            const results = await request(base, q);
            kept.set(key, { at: Date.now(), results });
            if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
            return { osm: 'asked', results };
        } catch (err) {
            console.error('place search failed:', err.code || err.name); // not the message: it may hold the address with the words
            return { osm: 'failed', results: [] };
        }
    }).finally(() => { waiting -= 1; });
    queue = turn.catch(() => {});
    return turn;
}

async function search(db, input) {
    const q = typeof input.q === 'string' ? input.q.replace(/\s+/g, ' ').trim() : '';
    if (q.length < 2 || q.length > 120) throw new places.PlaceError(400, 'bad_query', 'Search for 2 to 120 characters.');
    const bounds = mapNames.cleanBounds(input.bounds);
    const [own, other] = await Promise.all([mapNames.search(q, bounds), input.anywhere === true ? ask(db, q) : { osm: 'not_asked', results: [] }]);
    const middle = bounds && mapNames.middleOf(bounds);
    const same = (r) => own.some((o) => mapNames.fold(o.name) === mapNames.fold(r.name) && mapNames.distance(o, r) <= SAME_M);
    return {
        results: [
            ...own.map((n) => ({ name: n.name, kind: n.kind, address: null, lat: n.lat, lon: n.lon, distance_m: n.distance_m, from: 'map' })),
            ...other.results.filter((r) => !same(r)).map((r) => ({ ...r, distance_m: middle ? Math.round(mapNames.distance(middle, r)) : null, from: 'openstreetmap' })),
        ],
        osm: other.osm,
    };
}

// For tests
const forget = () => { kept.clear(); lastAt = -Infinity; restUntil = 0; };

module.exports = { search, forget, GAP_MS };
