process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'places-map-test-admin-key-0123456789abcdef';
process.env.MAP_FILE = '/nowhere/gone.pmtiles';

// Names from the map, the search, and a circle set by hand. Every position is invented, in the middle of an ocean.
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const places = require('../services/places');
const days = require('../services/locationDays');
const locations = require('../services/locations');
const settings = require('../services/settings');
const mapNames = require('../services/mapNames');
const placeSearch = require('../services/placeSearch');

const conn = () => db.get();
const DAY = '2026-11-10';
const ms = (t) => Date.parse(`${DAY}T${t}:00Z`);
const LAT = -40;
const at = (x, y = 0) => ({ lat: LAT + y / 111195, lon: -120 + x / (111195 * Math.cos((LAT * Math.PI) / 180)) });
const poi = (name, kind, x, more = {}) => ({ properties: { name, kind, ...more }, ...at(x) });
const around = (m) => [[at(-m).lon, at(0, -m).lat], [at(m).lon, at(0, m).lat]];

let admin;
const realTile = mapNames.reader.tile;
const realFetch = global.fetch;
let tiles;
beforeAll(async () => {
    const login = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
    const cookie = login.headers['set-cookie'];
    admin = (method, url) => request(app)[method](`/admin/api${url}`).set('Cookie', cookie).set('X-Requested-With', 'hub-admin');
});
beforeEach(() => {
    conn().exec(`DELETE FROM location_trips; DELETE FROM location_visits; DELETE FROM location_points; DELETE FROM location_episodes; DELETE FROM lifelog_episodes;
        DELETE FROM place_rules; DELETE FROM places; DELETE FROM audit_log; DELETE FROM hub_settings;`);
    mapNames.forget();
    placeSearch.forget();
    // All in one tile: the others are empty
    let given = false;
    tiles = [];
    mapNames.reader.tile = async () => { if (given) return []; given = true; return tiles; };
    global.fetch = jest.fn(() => { throw new Error('no request expected'); });
});
afterEach(() => { mapNames.reader.tile = realTile; global.fetch = realFetch; jest.useRealTimers(); jest.restoreAllMocks(); });

const names = (more = {}) => admin('post', '/places/names').send({ ...at(0), ...more });
const search = (body) => admin('post', '/places/search').send({ bounds: null, anywhere: true, ...body });

describe('names', () => {
    test('nearest first, a likely place a little ahead, nothing nobody stays at', async () => {
        tiles = [poi('Wave Office', 'office', 30), poi('Reef Cafe', 'cafe', 40), poi('Stop 9', 'bus_stop', 1), poi('Old Bench', 'bench', 2), poi('Far Shop', 'books', 140),
            poi('Too Far', 'cafe', 160), poi('Reef Cafe', 'cafe', 45), poi('Tide School', 'school', 100), poi('Gull Station', 'station', 120),
            poi('海の店', 'gift', 60, { 'name:en': 'Sea Shop' }), poi('Café Été', 'cafe', 80, { 'name:en': 'Summer Cafe' })];
        const { body } = await names();
        expect(body.available).toBe(true);
        expect(body.names.map((n) => [n.name, n.place_kind, n.distance_m])).toEqual([
            ['Reef Cafe', 'other', 40], ['Wave Office', 'other', 30], ['Sea Shop (海の店)', 'store', 60], ['Café Été', 'other', 80],
            ['Tide School', 'campus', 100], ['Gull Station', 'transit', 120], ['Far Shop', 'store', 140],
        ]);
        expect(conn().prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE ?').get('place%').n).toBe(0);
    });

    test('no map file: not available; a bad position or radius is refused', async () => {
        mapNames.reader.tile = realTile;
        expect((await names()).body).toEqual({ available: false, names: [] });
        expect((await names({ radius_m: 2001 })).status).toBe(400);
        expect((await names({ lat: 'x' })).status).toBe(400);
    });
});

describe('search', () => {
    const FOUND = [{ name: 'Moss Library', display_name: 'Moss Library, 1 Reef Road, Nowhere', lat: '12.5', lon: '-45.5', type: 'library', category: 'amenity', address: {} },
        { name: '', display_name: '12, Reef Road, Nowhere', lat: '12.6', lon: '-45.6', type: 'yes', category: 'building', address: { house_number: '12', road: 'Reef Road' } }, { display_name: 'No position' }];
    const answer = (body, init) => jest.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), init));

    test('the map only, inside the bounds', async () => {
        tiles = [poi('Reef Cafe', 'cafe', 300), poi('Cafe Reef', 'cafe', 10), poi('Reef Cafe', 'cafe', 2000), poi('Wave Shop', 'gift', 5)];
        const { body } = await search({ q: 'reef cafe', bounds: around(500), anywhere: false });
        expect(body.osm).toBe('not_asked');
        expect(body.results.map((r) => [r.name, r.distance_m, r.from])).toEqual([['Reef Cafe', 300, 'map'], ['Cafe Reef', 10, 'map']]);
        expect(global.fetch).not.toHaveBeenCalled();
        expect((await search({ q: 'x' })).status).toBe(400);
        expect((await search({ q: 'reef', bounds: [[1, 2]] })).status).toBe(400);
    });

    test('exactly the words are sent, once; the second time from what was kept', async () => {
        global.fetch = answer(FOUND);
        const { body } = await search({ q: ' Moss  Library ', bounds: around(500) });
        expect(body.osm).toBe('asked');
        expect(body.results.map((r) => [r.name, r.kind, r.address, r.from])).toEqual([
            ['Moss Library', 'library', '1 Reef Road, Nowhere', 'openstreetmap'], ['12 Reef Road', 'building', '12, Reef Road, Nowhere', 'openstreetmap']]);
        const [url, init] = global.fetch.mock.calls[0];
        expect(`${url.origin}${url.pathname}`).toBe('https://nominatim.openstreetmap.org/search');
        expect(Object.fromEntries(url.searchParams)).toEqual({ q: 'Moss Library', format: 'jsonv2', limit: '8', addressdetails: '1', 'accept-language': 'en' });
        expect(init.headers).toEqual({ 'User-Agent': 'personal-hub (self-hosted, single user)', Accept: 'application/json' });
        expect(init.redirect).toBe('manual');
        expect((await search({ q: 'moss library' })).body).toMatchObject({ osm: 'cached', results: [{ distance_m: null }, {}] });
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(conn().prepare('SELECT * FROM audit_log').all())).not.toMatch(/moss/i);
    });

    test('one a second, more than a few waiting are turned away', async () => {
        const times = [];
        global.fetch = jest.fn(async () => { times.push(Date.now()); return new Response('[]'); });
        const all = await Promise.all(['one', 'two', 'three', 'four'].map((q) => placeSearch.search(conn(), { q, bounds: null, anywhere: true })));
        expect(all.map((r) => r.osm)).toEqual(['asked', 'asked', 'asked', 'busy']);
        expect(Math.min(times[1] - times[0], times[2] - times[1])).toBeGreaterThanOrEqual(1000);
    });

    test('off, and a position typed in, ask nobody', async () => {
        for (const q of ['12.345, -45.678', '12.345 N 45.678 W', "12°20'N 45°40'W"]) expect((await search({ q })).body.osm).toBe('not_asked');
        expect((await admin('put', '/settings').send({ places: { search_url: 'http://example.com/search' } })).status).toBe(400);
        const put = await admin('put', '/settings').send({ places: { search_url: '' } });
        expect(put.status).toBe(200);
        expect(settings.get(conn(), 'places.search_url')).toBe('');
        expect((await search({ q: 'reef' })).body).toEqual({ results: [], osm: 'off' });
        expect(global.fetch).not.toHaveBeenCalled();
    });

    test('a redirect, a bad and a huge answer fail without the words in the log; refused means a rest', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        const bads = [answer('', { status: 302, headers: { location: 'https://elsewhere.example/' } }), answer('<html>'), answer({ error: 'x' }), answer(`["${'x'.repeat(300000)}"]`)];
        for (const f of bads) {
            placeSearch.forget();
            global.fetch = f;
            expect((await search({ q: 'secret reef' })).body).toEqual({ results: [], osm: 'failed' });
            expect(f).toHaveBeenCalledTimes(1);
        }
        placeSearch.forget();
        global.fetch = answer('', { status: 429 });
        expect((await search({ q: 'secret reef' })).body.osm).toBe('failed');
        expect((await search({ q: 'secret reef' })).body.osm).toBe('busy');
        expect(log).toHaveBeenCalledTimes(5);
        expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret/);
    });
});

describe('a circle set by hand', () => {
    const put = (id, body) => admin('put', `/places/${id}/spot`).send(body);
    const circles = (id) => places.get(conn(), id).rules.filter((r) => r.type === 'radius');

    test('added, changed, and which one when there are several', async () => {
        const { id } = places.create(conn(), { label: 'Reef', kind: 'home', rules: [{ type: 'street', value: 'Reef Road' }] }, 'admin');
        expect((await admin('get', '/locations/spots')).body.unset).toEqual([{ place_id: id, label: 'Reef', kind: 'home' }]);
        expect((await put(id, { ...at(0), radius_m: 20 })).status).toBe(400);
        const res = await put(id, { ...at(0), radius_m: 100 });
        expect([res.status, res.body]).toEqual([200, { id, label: 'Reef' }]);
        expect((await admin('get', '/locations/spots')).body.unset).toEqual([]);
        await put(id, { ...at(50), radius_m: 200 });
        expect(circles(id)).toHaveLength(1);
        expect(circles(id)[0]).toMatchObject({ ...at(50), radius_m: 200 });
        expect(places.get(conn(), id).revisions).toBe(3);
        const second = places.addRule(conn(), id, { type: 'radius', ...at(900), radius_m: 80 }, 'admin').rule_id;
        const which = await put(id, { ...at(0), radius_m: 100 });
        expect([which.status, which.body.code]).toEqual([409, 'which']);
        expect((await put(id, { ...at(910), radius_m: 90, rule_id: second })).status).toBe(200);
        expect(circles(id).map((r) => r.radius_m)).toEqual([200, 90]);
        expect((await put(id, { ...at(0), radius_m: 90, rule_id: 99999 })).status).toBe(404);
        expect((await put(99999, { ...at(0), radius_m: 90 })).status).toBe(404);
        const audit = conn().prepare("SELECT detail FROM audit_log WHERE action = 'place_spot_set'").all();
        expect(audit).toHaveLength(3);
        expect(JSON.stringify(audit)).not.toMatch(/-40|-119|-120|lat|lon/);
    });

    test('an earlier stay and its episode get the name, follow a rename and a moved circle; a guess goes nowhere', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'], now: Date.parse('2026-11-11T12:00:00Z') });
        const titles = () => conn().prepare("SELECT title FROM lifelog_episodes WHERE status = 'active' ORDER BY start_at").all().map((e) => e.title);
        const list = [];
        for (let t = ms('15:00'); t <= ms('17:00'); t += 600000) list.push({ at: new Date(t).toISOString(), ...at(0), accuracy: 10, motion: 'stationary', speed: 0 });
        list.push({ at: new Date(ms('17:20')).toISOString(), ...at(9000), accuracy: 10 }, { at: new Date(ms('17:40')).toISOString(), ...at(9000), accuracy: 10 });
        locations.store(conn(), { source: 'home-assistant', paused: false }, list, Date.now());
        jest.advanceTimersByTime(days.DELAY_MS);
        tiles = [poi('Guess Cafe', 'cafe', 5)];
        expect((await mapNames.near(at(0))).names[0].name).toBe('Guess Cafe');
        expect(titles()[0]).toBe('At a spot without a name');
        expect(JSON.stringify(days.dayOf(conn(), DAY, Date.now()))).not.toContain('Guess');

        const saved = await admin('post', '/locations/spots/save').send({ label: 'Reef Cafe', kind: 'other', ...at(0), radius_m: 100 });
        expect(saved.status).toBe(201);
        jest.advanceTimersByTime(days.DELAY_MS);
        expect(titles()[0]).toBe('At Reef Cafe');

        expect((await admin('patch', `/places/${saved.body.id}`).send({ label: 'Reef House' })).status).toBe(200);
        jest.advanceTimersByTime(days.DELAY_MS);
        expect(titles()[0]).toBe('At Reef House');

        expect((await put(saved.body.id, { ...at(3000), radius_m: 100 })).status).toBe(200);
        jest.advanceTimersByTime(days.DELAY_MS);
        expect(titles()[0]).toBe('At a spot without a name');
        await put(saved.body.id, { ...at(0), radius_m: 100 });
        jest.advanceTimersByTime(days.DELAY_MS);
        expect(titles()[0]).toBe('At Reef House');
    });
});
