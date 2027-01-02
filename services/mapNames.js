// Names of real places around a position, from our own world map file (layer pois, zoom 15): "Is this X?" for a new spot, and the search
// inside the map shown. A name is only a guess until Atit confirms it: it goes to the admin pages and nowhere else.
//
// PRIVACY: nothing here leaves the hub, and errors and logs carry no position.
const { PMTiles, EtagMismatch } = require('pmtiles');
const { VectorTile } = require('@mapbox/vector-tile');
const Pbf = require('pbf');
const places = require('./places');
const { mapFile, limited, readRange, etagOf } = require('./mapFile');

const ZOOM = 15;
const TILES = 2 ** ZOOM;
const MAX_LAT = 85.05;                  // where the map ends
const M_PER_DEGREE = 111195;
const DEFAULT_RADIUS_M = 150;
const MAX_RADIUS_M = 2000;              // the largest spot there is (locationSpots)
const MAX_NAMES = 12;
const SEARCH_TILES = 7;                 // 7 x 7 at most
const TIMEOUT_MS = 4000;
const MAX_CACHED = 200;
const LIKELY_M = 20;                    // how much nearer a likely place counts
const SAME_M = 60;                      // the same name this close is one place, drawn twice

const words = (s) => new Set(s.trim().split(/\s+/));
// Nobody stays there, or it says nothing
const LEFT_OUT = words(`bus_stop stop platform stop_position subway_entrance train_station_entrance parking_entrance parking_space parking bicycle_parking motorcycle_parking
    traffic_signals crossing crossover motorway_junction junction switch buffer_stop signal_box milestone railway railway_crossing level_crossing ticket_validator
    bench picnic_table shelter toilets shower drinking_water water_point water_tap fountain waste_basket waste_disposal recycling vending_machine ticket atm telephone police_telephone
    post_box parcel_locker luggage_locker charging_station bicycle_rental kick-scooter_rental bicycle_repair_station car_sharing taxi photo_booth public_bookcase
    artwork information clock tree frame elevator gate city_gate street_lamp smoking_area outdoor_seating stadium_seating hunting_stand
    residential commercial industrial retail construction brownfield proposed building yes vacant fixme other unclassified blocknumber apartment_entrance entrance
    administrative district place locality neighbourhood pedestrian footway water wood forest grass meadow farmland spring peak`);
const CAMPUS = words('school college university kindergarten prep_school language_school music_school driving_school dancing_school research_institute');
const TRANSIT = words('station bus_station train_station subway_station ferry_terminal aerodrome airport airfield heliport helipad tram_stop halt');
const STORE = words(`supermarket convenience clothes shoes books gift jewelry jeweller bakery confectionery pastry deli butcher greengrocer grocery seafood cheese dairy chocolate tea coffee
    spices spicies health_food nutrition_supplements beverages alcohol wine tobacco e-cigarette cannabis newsagent kiosk stationery copyshop electronics mobile_phone computer camera photo hifi
    video video_games games toys hobby music musical_instrument sports outdoor bicycle motorcycle car car_parts tyres hardware doityourself paint houseware kitchen furniture bed carpet lighting
    interior_decoration bathroom_furnishing tiles curtain fabric sewing leather bag boutique fashion_accessories accessories watches perfumery cosmetics beauty chemist pharmacy optician
    medical_supply hearing_aids herbalist florist garden_centre pet variety_store department_store mall marketplace general antiques second_hand charity collector anime art craft handicraft
    frame wholesale trade agrarian farm appliance baby_goods shop food rice erotic hairdresser_supply power_tools fuel ice_cream_shop pottery knives candles model`);
const LIKELY = new Set([...STORE, ...CAMPUS, ...words('cafe restaurant fast_food bar pub ice_cream food_court biergarten library fitness_centre sports_centre sports_hall swimming_pool gym park garden hotel hostel guest_house cinema place_of_worship community_centre')]);

// Kind of the point on the map -> kind of a saved place (services/places.js); the first that has it. Not work: an office there is mostly not his
const PLACE_KIND = [
    ['fuel', words('fuel')], ['health', words('hospital clinic doctors doctor dentist pharmacy chemist veterinary')], ['cafe', words('cafe coffee ice_cream ice_cream_shop')],
    ['restaurant', words('restaurant fast_food food_court')], ['bar', words('bar pub biergarten nightclub')],
    ['gym', words('gym fitness_centre sports_centre sports_hall swimming_pool stadium pitch')], ['park', words('park garden playground nature_reserve zoo dog_park')],
    ['leisure', words('cinema theatre museum gallery arts_centre bowling_alley amusement_arcade theme_park attraction')], ['worship', words('place_of_worship temple church mosque monastery shrine')],
    ['hotel', words('hotel motel hostel guest_house')], ['store', STORE], ['campus', CAMPUS], ['transit', TRANSIT],
];
const placeKind = (kind) => PLACE_KIND.find(([, kinds]) => kinds.has(kind))?.[0] ?? 'other';
const bad = (code, message) => new places.PlaceError(400, code, message);
const distance = (a, b) => places.haversine(a.lat, a.lon, b.lat, b.lon);
const lonOf = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
const fold = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’'.]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/* ---------- tiles ---------- */

const xOf = (lon) => Math.floor(((lon + 180) / 360) * TILES);
function yOf(lat) {
    const s = Math.sin((Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180);
    return Math.max(0, Math.min(TILES - 1, Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILES)));
}
const latOf = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / TILES))) * 180) / Math.PI;

let archive = null;
let cached = new Map(); // "x/y" -> names

function openArchive() {
    const file = mapFile();
    if (archive?.file === file) return archive;
    cached = new Map();
    archive = {
        file,
        tiles: new PMTiles({
            getKey: () => file,
            getBytes: async (offset, length, signal, etag) => {
                const { st, buf } = await limited(() => readRange(file, { start: offset, end: offset + length - 1 }));
                if (!buf) throw new Error('bad range');
                const now = etagOf(st);
                if (etag && etag !== now) { cached = new Map(); throw new EtagMismatch('another map file'); }
                return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), etag: now };
            },
        }),
    };
    return archive;
}

// The named points of one tile: [{ properties, lat, lon }]. Tests put their own here.
const reader = {
    async tile(x, y) {
        const from = openArchive();
        try {
            const tile = await from.tiles.getZxy(ZOOM, x, y);
            const layer = tile && new VectorTile(new Pbf(new Uint8Array(tile.data))).layers.pois;
            const out = [];
            for (let i = 0; layer && i < layer.length; i++) {
                const f = layer.feature(i);
                if (!f.properties.name) continue;
                const p = f.loadGeometry()[0]?.[0];
                // The edge of a tile repeats points of the next one
                if (!p || p.x < 0 || p.y < 0 || p.x >= f.extent || p.y >= f.extent) continue;
                out.push({ properties: f.properties, lat: latOf(y + p.y / f.extent), lon: ((x + p.x / f.extent) / TILES) * 360 - 180 });
            }
            return out;
        } catch (err) {
            if (archive === from) archive = null; // it remembers a failed read for good
            throw err;
        }
    },
};

const count = (s, re) => (s.match(re) || []).length;
function nameOf(p) {
    const name = String(p.name).trim().slice(0, 120);
    const english = typeof p['name:en'] === 'string' ? p['name:en'].trim().slice(0, 120) : '';
    const latin = count(name, /\p{Script=Latin}/gu);
    return english && english !== name && count(name, /\p{L}/gu) > 2 * latin ? `${english} (${name})` : name;
}

async function namesOf(x, y) {
    const key = `${x}/${y}`;
    let names = cached.get(key);
    if (names) cached.delete(key); // back to the end: the oldest goes first
    else {
        names = (await reader.tile(x, y)).filter((f) => f.properties.name && !LEFT_OUT.has(f.properties.kind)).map((f) => ({
            name: nameOf(f.properties), kind: String(f.properties.kind || 'other').slice(0, 40), lat: Number(f.lat.toFixed(6)), lon: Number(f.lon.toFixed(6)),
        }));
    }
    cached.set(key, names);
    if (cached.size > MAX_CACHED) cached.delete(cached.keys().next().value);
    return names;
}

// Names of the tiles from [x1, y1] to [x2, y2], x may run over the edge of the map. { names, whole }: whole is false when a tile was missing or slow.
async function read([x1, y1], [x2, y2]) {
    const found = [];
    let whole = true;
    const jobs = [];
    for (let x = x1; x <= x2; x++) {
        for (let y = y1; y <= y2; y++) {
            jobs.push(namesOf(((x % TILES) + TILES) % TILES, y).then((n) => found.push(...n), () => { whole = false; }));
        }
    }
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => { whole = false; resolve(); }, TIMEOUT_MS); });
    await Promise.race([Promise.all(jobs), late]);
    clearTimeout(timer);
    return { names: [...found], whole };
}

// The first of the same name close together
function once(list) {
    const out = [];
    for (const n of list) if (!out.some((o) => fold(o.name) === fold(n.name) && distance(o, n) <= SAME_M)) out.push(n);
    return out;
}

/* ---------- asking ---------- */

async function near(input) {
    const at = places.cleanPoint(input.lat, input.lon, 'bad_position');
    const radius = input.radius_m === undefined || input.radius_m === null ? DEFAULT_RADIUS_M : Number(input.radius_m);
    if (!(radius >= 1 && radius <= MAX_RADIUS_M)) throw bad('bad_radius', `radius_m is a number of metres from 1 to ${MAX_RADIUS_M}.`);
    const north = radius / M_PER_DEGREE;
    const east = north / Math.max(0.01, Math.cos((at.lat * Math.PI) / 180));
    const { names, whole } = await read([xOf(at.lon - east), yOf(at.lat + north)], [xOf(at.lon + east), yOf(at.lat - north)]);
    if (!whole) return { available: false, names: [] };
    const rank = (n) => n.distance_m - (LIKELY.has(n.kind) ? LIKELY_M : 0);
    const list = names.map((n) => ({ name: n.name, kind: n.kind, place_kind: placeKind(n.kind), lat: n.lat, lon: n.lon, distance_m: Math.round(distance(at, n)) }))
        .filter((n) => n.distance_m <= radius).sort((a, b) => rank(a) - rank(b) || a.distance_m - b.distance_m);
    return { available: true, names: once(list).slice(0, MAX_NAMES) };
}

// [[w, s], [e, n]] of the map shown, or null. east may be past 180 when the date line is inside.
function cleanBounds(bounds) {
    if (bounds === null || bounds === undefined) return null;
    const flat = Array.isArray(bounds) && bounds.length === 2 && bounds.every((c) => Array.isArray(c) && c.length === 2) ? bounds.flat() : [];
    if (flat.length !== 4 || !flat.every(Number.isFinite) || flat[1] > flat[3] || Math.abs(flat[1]) > 90 || Math.abs(flat[3]) > 90) {
        throw bad('bad_bounds', 'bounds is [[west, south], [east, north]] or null.');
    }
    const width = flat[2] - flat[0];
    const west = lonOf(flat[0]);
    return { west, south: flat[1], east: west + Math.min(360, width < 0 ? width + 360 : width), north: flat[3] };
}
const middleOf = (b) => ({ lat: (b.south + b.north) / 2, lon: lonOf((b.west + b.east) / 2) });

// Names inside the bounds that hold every word of q, the best first. What could not be read in time is left out.
async function search(q, bounds) {
    const wanted = fold(q);
    if (!bounds || !wanted) return [];
    const middle = middleOf(bounds);
    const reach = (SEARCH_TILES - 1) / 2;
    const [x, y] = [xOf((bounds.west + bounds.east) / 2), yOf(middle.lat)];
    const { names } = await read([Math.max(x - reach, xOf(bounds.west)), Math.max(0, y - reach, yOf(bounds.north))], [Math.min(x + reach, xOf(bounds.east)), Math.min(TILES - 1, y + reach, yOf(bounds.south))]);
    const inside = (n) => n.lat >= bounds.south && n.lat <= bounds.north && (n.lon >= bounds.west ? n.lon <= bounds.east : n.lon + 360 <= bounds.east);
    const score = (name) => {
        const text = fold(name);
        if (!wanted.split(' ').every((w) => text.includes(w))) return null;
        return text === wanted ? 0 : text.startsWith(wanted) ? 1 : ` ${text}`.includes(` ${wanted}`) ? 2 : 3;
    };
    const hits = names.filter(inside).map((n) => ({ ...n, distance_m: Math.round(distance(middle, n)), score: score(n.name) }))
        .filter((n) => n.score !== null).sort((a, b) => a.score - b.score || a.distance_m - b.distance_m);
    return once(hits).slice(0, MAX_NAMES).map(({ score: s, ...n }) => n);
}

module.exports = { near, search, cleanBounds, middleOf, distance, fold, placeKind, reader, forget: () => { archive = null; cached = new Map(); } };
