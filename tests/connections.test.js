process.env.HUB_DB_FILE = ':memory:';
process.env.HUB_SECRET_KEY = 'k'.repeat(40);
process.env.ADMIN_KEY = 'n'.repeat(40);

// Connections, against a Home Assistant made up in this file: every entity, position and value is invented.
const http = require('http');
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const { frame, reader, acceptOf, TEXT } = require('../services/lib/webSocket');
const connections = require('../services/connections');
const homeAssistant = require('../services/connections/homeAssistant');
const rules = require('../services/connections/homeAssistantRules');
const address = require('../services/connections/address');
const locationKeys = require('../services/locationKeys');

const TOKEN = 'invented-token-0123456789';
const H = { 'X-Requested-With': 'hub-admin' };
const MIN = 60000;
const PHONE = { position: 'device_tracker.test_phone', wifi: 'sensor.test_phone_ssid', ap: 'sensor.test_phone_bssid', activity: 'sensor.test_phone_activity', steps: 'sensor.test_phone_steps', address: 'sensor.test_phone_geocoded_location' };
const FEEDS = [
    { item: PHONE.position, role: 'phone.position' }, { item: PHONE.wifi, role: 'phone.wifi' }, { item: PHONE.ap, role: 'phone.access_point' },
    { item: PHONE.activity, role: 'phone.activity' }, { item: PHONE.address, role: 'phone.address' }, { item: PHONE.steps, role: 'steps' },
];
const AP = '02:00:00:00:00:01';
const spot = (latitude, more = {}) => ({ latitude, longitude: -45.5, gps_accuracy: 14, altitude: 80, source_type: 'gps', ...more });
const conn = () => db.get();
const points = () => conn().prepare('SELECT * FROM location_points ORDER BY at').all();
const steps = () => conn().prepare("SELECT SUM(value) AS n FROM health_hours WHERE measure = 'steps'").get().n;

function fakeHome() {
    const rows = new Map(); // entity -> [{ s, a, lu }]
    const sockets = new Set();
    const asked = [];
    const server = http.createServer((req, res) => { res.writeHead(302, { Location: 'http://127.0.0.1:1/' }); res.end(); });
    server.on('upgrade', (req, socket) => {
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptOf(req.headers['sec-websocket-key'])}\r\n\r\n`);
        const send = (o) => socket.write(frame(TEXT, JSON.stringify(o), false));
        const one = { socket, send, watch: null };
        const answer = (id, result) => send({ id, type: 'result', success: true, result });
        const read = reader(({ opcode, data }) => {
            if (opcode !== TEXT) return;
            const m = JSON.parse(data.toString());
            if (m.type === 'auth') { send({ type: m.access_token === TOKEN ? 'auth_ok' : 'auth_invalid' }); return; }
            asked.push(m);
            if (m.type === 'ping') send({ id: m.id, type: 'pong' });
            else if (m.type === 'get_config') answer(m.id, { time_zone: 'UTC' });
            else if (m.type === 'get_states') answer(m.id, [...rows].map(([entity_id, l]) => ({ entity_id, state: l.at(-1).s, attributes: { friendly_name: `Test ${entity_id.split('.')[1]}`, ...l.at(-1).a } })));
            else if (m.type.endsWith('registry/list')) answer(m.id, m.type.includes('device') ? [{ id: 'd1', name: 'Test phone' }] : [...rows.keys()].filter((k) => k.includes('phone')).map((entity_id) => ({ entity_id, device_id: 'd1' })));
            else if (m.type === 'subscribe_entities') {
                one.watch = { id: m.id, items: m.entity_ids };
                answer(m.id, null);
                send({ id: m.id, type: 'event', event: { a: Object.fromEntries(m.entity_ids.filter((k) => rows.has(k)).map((k) => { const r = rows.get(k).at(-1); return [k, { s: r.s, a: r.a, lc: r.lu }]; })) } });
            } else if (m.type === 'history/history_during_period') {
                const [from, to] = [Date.parse(m.start_time) / 1000, Date.parse(m.end_time) / 1000];
                answer(m.id, Object.fromEntries(m.entity_ids.map((k) => {
                    const l = rows.get(k) || [];
                    const before = l.filter((r) => r.lu < from).at(-1);
                    return [k, [...(before ? [{ ...before, lu: from }] : []), ...l.filter((r) => r.lu >= from && r.lu <= to && !r.unsaved)]];
                })));
            }
        }, 1e7);
        socket.on('data', read);
        socket.on('error', () => {});
        socket.on('end', () => socket.end());
        socket.on('close', () => sockets.delete(one));
        sockets.add(one);
        send({ type: 'auth_required' });
    });
    return {
        rows, sockets, asked, server,
        // `unsaved`: sent live, but not in the history yet
        set(item, s, a, at, unsaved = false) {
            const r = { s: String(s), a: a || {}, lu: at / 1000, unsaved };
            rows.set(item, [...(rows.get(item) || []), r]);
            for (const c of sockets) if (c.watch?.items.includes(item)) c.send({ id: c.watch.id, type: 'event', event: { c: { [item]: { '+': { s: r.s, a: r.a, lc: r.lu } } } } });
        },
        cut() { for (const c of sockets) c.socket.destroy(); },
        close() { this.cut(); return new Promise((done) => { server.close(done); }); },
    };
}

let home;
let url;
let agent;
let start; // half an hour ago, a little after a full second
const until = async (test) => { for (let i = 0; i < 200; i++) { if (test()) return; await new Promise((r) => { setTimeout(r, 20); }); } throw new Error('waited too long'); };
const quiet = () => new Promise((r) => { setTimeout(r, 200); });

// The values below are written with times in the past: as if the hub had looked last just after the first check-in
const lookedAt = (at) => conn().prepare('UPDATE connections SET read_until = ?').run(at);

// One check-in: the values a moment apart, the position in the middle unless he did not move
function checkIn(at, { lat, count, activity = 'Walking', unsaved } = {}) {
    home.set(PHONE.wifi, 'Test net', {}, at, unsaved);
    home.set(PHONE.ap, AP, {}, at + 200, unsaved);
    home.set(PHONE.activity, activity, {}, at + 400, unsaved);
    if (lat) home.set(PHONE.position, 'not_home', spot(lat), at + 700.4567, unsaved);
    home.set(PHONE.steps, count, { unit_of_measurement: 'steps' }, at + 1500, unsaved);
}

beforeAll(async () => {
    homeAssistant.timing.settle = 40;
    connections.timing.retry = 40;
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: process.env.ADMIN_KEY }).expect(200);
});
beforeEach(async () => {
    conn().exec('DELETE FROM connections; DELETE FROM location_source_keys; DELETE FROM location_points; DELETE FROM location_forgotten; DELETE FROM health_hours; DELETE FROM health_days; DELETE FROM audit_log;');
    home = fakeHome();
    await new Promise((r) => { home.server.listen(0, '127.0.0.1', r); });
    url = `http://127.0.0.1:${home.server.address().port}`;
    start = Math.floor((Date.now() - 30 * MIN) / 1000) * 1000 + 120;
    // Known for long: the state at the start of every window
    home.set(PHONE.steps, 0, { unit_of_measurement: 'steps' }, start - 20 * 86400000);
    checkIn(start, { lat: 12.5, count: 0 });
});
afterEach(async () => { connections.stop(); await home.close(); });
afterAll(() => db.close());

const add = async (more = {}) => (await agent.post('/admin/api/connections').set(H).send({ type: 'home-assistant', address: url, token: TOKEN, ...more }).expect(201)).body;
const choose = (id, feeds = FEEDS) => agent.put(`/admin/api/connections/${id}/feeds`).set(H).send({ feeds });
const read = async (id) => (await agent.get(`/admin/api/connections/${id}`).expect(200)).body;
async function connected() {
    connections.start(() => db.get());
    const c = await add();
    await choose(c.id).expect(200);
    await until(() => connections.get(conn(), c.id).status === 'connected');
    return c.id;
}

test('the routes: sign-in needed, no token in an answer, a log or the audit rows, wrong input refused', async () => {
    const logs = ['log', 'error', 'warn'].map((k) => jest.spyOn(console, k).mockImplementation(() => {}));
    await request(app).get('/admin/api/connections').expect(401);
    const said = [];
    const c = await add({ title: ' At  home ' });
    said.push(c);
    expect(c).toMatchObject({ title: 'At home', address: url, has_token: true, status: 'new', live: true, feeds: [] });
    expect(c.days).toHaveLength(7);
    await agent.post('/admin/api/connections').set(H).send({ type: 'home-assistant', address: url, token: TOKEN }).expect(409);
    said.push((await agent.post(`/admin/api/connections/${c.id}/test`).set(H).expect(200)).body);
    expect(said.at(-1)).toEqual({ ok: true, error: null });
    said.push((await agent.patch(`/admin/api/connections/${c.id}`).set(H).send({ token: `${TOKEN}-wrong` }).expect(200)).body);
    said.push((await agent.post(`/admin/api/connections/${c.id}/test`).set(H).expect(200)).body);
    expect(said.at(-1)).toEqual({ ok: false, error: 'Home Assistant refused the token.' });
    said.push((await agent.post(`/admin/api/connections/${c.id}/discover`).set(H).expect(502)).body);
    for (const feeds of [undefined, [{ item: PHONE.wifi, role: 'nothing' }], [{ item: 'no entity', role: 'steps' }], [{ item: PHONE.wifi, role: 'steps' }, { item: PHONE.ap, role: 'steps' }], [{ item: PHONE.steps, role: 'steps', domain: 'locations' }]]) {
        await agent.put(`/admin/api/connections/${c.id}/feeds`).set(H).send({ feeds }).expect(400);
    }
    said.push((await choose(c.id).expect(200)).body);
    said.push((await agent.get('/admin/api/connections').expect(200)).body);
    expect(said.at(-1)).toMatchObject({ tools: [], types: [{ type: 'home-assistant' }, { type: 'calendar' }], counts: { points: 0, health_days: 0 } });
    await agent.delete(`/admin/api/connections/${c.id}`).set(H).expect(200);
    await agent.get(`/admin/api/connections/${c.id}`).expect(404);
    expect(conn().prepare("SELECT COUNT(*) AS n FROM hub_settings WHERE key LIKE 'secret.connection.%'").get().n).toBe(0);
    const audit = JSON.stringify(conn().prepare('SELECT * FROM audit_log').all());
    expect(audit).toContain('connection_added');
    for (const secret of [TOKEN, url, 'At home', 'test_phone']) expect(audit).not.toContain(secret);
    expect(JSON.stringify([said, logs.map((l) => l.mock.calls)])).not.toContain(TOKEN);
    logs.forEach((l) => l.mockRestore());
});

test('addresses: http only inside the network, and what is refused before anything is sent', async () => {
    for (const bad of ['http://203.0.113.5:8123', 'http://169.254.169.254', 'https://169.254.169.254', 'http://[::ffff:203.0.113.5]', 'ftp://10.0.0.1', 'http://a:b@10.0.0.1', 'http://10.0.0.1/?x=1', 'nothing']) {
        await agent.post('/admin/api/connections').set(H).send({ type: 'home-assistant', address: bad, token: TOKEN }).expect(400);
    }
    expect(await address.clean('http://192.168.7.7:8123/')).toBe('http://192.168.7.7:8123');
    expect(await address.clean('http://[fd00::7]:8123')).toBe('http://[fd00::7]:8123');
    expect(await address.clean('https://203.0.113.5/ha/')).toBe('https://203.0.113.5/ha');
    expect(() => address.guard('http://203.0.113.5')).toThrow('address_refused');
    // The name of this machine is private: http may go there
    await new Promise((done) => { address.guard('http://localhost')('localhost', {}, (err, ip) => { expect(err).toBeNull(); expect(ip).toMatch(/^(127\.|::1)/); done(); }); });
});

test('discover: names, kinds and suggestions, no value and no attribute', async () => {
    home.set('light.test_lamp', 'on', {}, start);
    home.set('sensor.test_outdoor_pressure', '1013', { unit_of_measurement: 'hPa' }, start);
    home.set(PHONE.address, '1 Invented Street', { Location: [12.5, -45.5] }, start);
    const c = await add();
    const found = (await agent.post(`/admin/api/connections/${c.id}/discover`).set(H).expect(200)).body;
    expect(found.others).toBe(1);
    const of = (item) => found.items.find((i) => i.item === item);
    expect(FEEDS.map((f) => of(f.item).suggested)).toEqual(FEEDS.map((f) => f.role));
    expect(of(PHONE.steps)).toEqual({ item: PHONE.steps, name: 'Test test_phone_steps', kind: 'sensor', unit: 'steps', device: 'Test phone', suggested: 'steps' });
    expect(of('sensor.test_outdoor_pressure')).toMatchObject({ device: null, suggested: null });
    for (const value of ['Invented Street', 'Test net', AP, '12.5']) expect(JSON.stringify(found)).not.toContain(value);
});

test('nothing chosen: no connection. A check-in becomes one point with the time of the position; without a position it is "still here"', async () => {
    connections.start(() => db.get());
    const c = await add();
    await until(() => connections.get(conn(), c.id).status === 'empty');
    expect(home.sockets.size).toBe(0);
    await choose(c.id).expect(200);
    await until(() => points().length === 1);
    expect(points()[0]).toMatchObject({ source: 'home-assistant', at: start + 700, lat: 12.5, accuracy: 14, motion: 'walking', wifi: 'Test net', bssid: AP });
    expect(home.asked.find((m) => m.type === 'subscribe_entities').entity_ids.sort()).toEqual(FEEDS.map((f) => f.item).sort());
    await until(() => connections.get(conn(), c.id).status === 'connected');
    // Live, before the history has it
    await quiet();
    lookedAt(start + MIN);
    checkIn(start + 10 * MIN, { count: 250, activity: 'Unknown', unsaved: true });
    await until(() => points().length === 2 && steps() === 250);
    expect(points()[1]).toMatchObject({ at: start + 10 * MIN, lat: 12.5, accuracy: 1000, motion: null, bssid: AP });
    await quiet();
    const now = await read(c.id);
    expect(points()).toHaveLength(2);
    expect(now.feeds.find((f) => f.role === 'phone.position').last_value_at).toBe(new Date(start + 700).toISOString());
    expect(now.days.reduce((n, d) => n + d.count, 0)).toBe(9); // four values of the phone and the steps, then three and the steps
});

test('a break and a restart lose nothing and store nothing twice', async () => {
    const id = await connected();
    await quiet();
    lookedAt(start + MIN);
    home.cut();
    checkIn(start + 5 * MIN, { lat: 12.6, count: 100 });
    await until(() => points().length === 2);
    await until(() => connections.get(conn(), id).status === 'connected');
    expect((await read(id)).last_break_at).toBeTruthy();
    connections.stop();
    await until(() => home.sockets.size === 0);
    lookedAt(start + 6 * MIN);
    checkIn(start + 9 * MIN, { lat: 12.7, count: 180 });
    connections.start(() => db.get());
    await until(() => points().length === 3 && steps() === 180);
    await quiet();
    expect(points().map((p) => p.lat)).toEqual([12.5, 12.6, 12.7]);
    expect((await read(id)).days.reduce((n, d) => n + d.count, 0)).toBe(15); // three check-ins of five values
});

test('a point the script stored for the same check-in is not stored a second time', async () => {
    const id = await connected();
    connections.stop();
    const put = conn().prepare("INSERT INTO location_points (source, at, lat, lon, accuracy) VALUES ('home-assistant', ?, 12.5, -45.5, 1000)");
    put.run(start + 5 * MIN - 900); // a value the hub does not follow came first
    checkIn(start + 5 * MIN, { count: 10 });
    connections.start(() => db.get());
    await until(() => connections.get(conn(), id).status === 'connected' && steps() === 10);
    await quiet();
    expect(points()).toHaveLength(2);
});

test('a refused token is said and not tried again; a new token starts it', async () => {
    connections.start(() => db.get());
    const c = await add({ token: 'wrong' });
    await choose(c.id).expect(200);
    await until(() => connections.get(conn(), c.id).status === 'refused');
    await quiet();
    expect(await read(c.id)).toMatchObject({ status: 'refused', error: 'Home Assistant refused the token.', last_connected_at: null });
    await agent.patch(`/admin/api/connections/${c.id}`).set(H).send({ token: TOKEN }).expect(200);
    await until(() => connections.get(conn(), c.id).status === 'connected');
});

test('pause: no connection, and what happened meanwhile is not fetched afterwards; a paused token of the source stops it too', async () => {
    const id = await connected();
    expect((await agent.post(`/admin/api/connections/${id}/pause`).set(H).expect(200)).body.status).toBe('paused');
    await until(() => home.sockets.size === 0);
    checkIn(start + 5 * MIN, { lat: 12.6, count: 100 });
    await agent.post(`/admin/api/connections/${id}/resume`).set(H).expect(200);
    await until(() => connections.get(conn(), id).status === 'connected');
    await quiet();
    expect(points()).toHaveLength(1);
    expect(steps() || 0).toBe(0);

    const key = locationKeys.create(conn(), { source: 'home-assistant' });
    locationKeys.setPaused(conn(), key.id, true);
    conn().prepare('UPDATE connections SET not_before = NULL').run();
    checkIn(start + 6 * MIN, { lat: 12.8, count: 200 });
    await quiet();
    expect(points()).toHaveLength(1);
    expect((await read(id)).source_paused).toBe(true);
    locationKeys.setPaused(conn(), key.id, false);
    checkIn(start + 7 * MIN, { lat: 12.9, count: 300 });
    await quiet();
    expect(points()).toHaveLength(1); // all of this lies before the end of the pause
});

test('forgotten time stays forgotten, and deleting the connection keeps the data', async () => {
    conn().prepare('INSERT INTO location_forgotten (from_at, to_at) VALUES (?, ?)').run(start - MIN, start + MIN);
    const id = await connected();
    checkIn(start + 5 * MIN, { lat: 12.6, count: 0 });
    await until(() => points().length === 1);
    expect(points()[0].lat).toBe(12.6);
    await agent.delete(`/admin/api/connections/${id}`).set(H).expect(200);
    await until(() => home.sockets.size === 0);
    expect(points()).toHaveLength(1);
});

test('health rules: midnight, corrections, values that stop changing', () => {
    const t0 = Date.parse('2026-11-10T00:00:00Z') * 1000;
    const at = (h, s) => ({ t: t0 + h * 3600e6, s: String(s), a: {} });
    const run = (measure, list, notBefore) => rules.health(measure, null, list, 'UTC', t0, notBefore);
    expect(run('steps', [at(0, 40), at(9.1, 100), at(9.5, 160), at(10.2, 158), at(10.4, 170), at(24.5, 5), at(25, 'unavailable')]).hours.map((h) => [h.at.slice(8, 13), h.value]))
        .toEqual([['10T09', 120], ['10T10', 10], ['11T00', 5]]);
    expect(run('heart_rate', [at(0, 70), at(9, 70), at(10, 90), at(11, 65), at(30, 65)]).days).toEqual([{ date: '2026-11-10', measure: 'heart_rate', value: 65, low: 65, high: 90, unit: null }]);
    expect(run('active_energy', [at(0, 5), at(9, 300), at(23, 290)]).days[0].value).toBe(300);
    // The day of the start is not known whole, and neither is the hour a pause ended in
    expect(run('steps', [at(5, 40), at(6, 90)]).hours).toEqual([]);
    expect(run('steps', [at(0, 0), at(9.1, 50), at(10, 80)], t0 + 9.5 * 3600e6).hours.map((h) => h.value)).toEqual([30]);
});

test('suggestions: one per role, of one phone, never a tablet; blood pressure is not a sign of life', () => {
    const of = (owner, ownerName, list) => list.map(([id, name, unit = null, kind = 'sensor']) => ({ item: id.includes('.') ? id : `sensor.${owner}_${id}`, name: `${ownerName} ${name}`, unit, kind, owner, ownerName }));
    const phone = of('fern', 'Fern', [
        ['device_tracker.fern', 'position'], ['floors_ascended', 'Floors Ascended', 'floors'], ['floors_descended', 'Floors Descended', 'floors'], ['flights_climbed', 'Flights Climbed', 'floors'],
        ['steps', 'Steps', 'steps'], ['health_steps', 'Health Steps', 'steps'], ['walking_running_distance', 'Walking Running Distance', 'm'], ['distance', 'Distance', 'm'],
        ['heart_rate', 'Heart Rate', 'bpm'], ['walking_heart_rate_average', 'Walking Heart Rate Average', 'bpm'], ['resting_heart_rate', 'Resting Heart Rate', 'bpm'],
        ['blood_pressure_systolic', 'Blood Pressure Systolic', 'mmHg', 'pressure'], ['pressure', 'Pressure', 'hPa', 'atmospheric_pressure'], ['battery_level', 'Battery Level', '%', 'battery'],
        ['storage', 'Storage', '%'], ['last_update_trigger', 'Last Update Trigger'], ['battery_state', 'Battery State'], ['ssid', 'SSID'], ['bssid', 'BSSID'],
    ]);
    const second = of('moss', 'Moss', [['device_tracker.moss', 'position'], ['steps', 'Steps', 'steps'], ['battery_level', 'Battery Level', '%', 'battery']]);
    const tablet = of('slate', 'Slate iPad14,1', phone.map((p) => [p.item.startsWith('device_tracker.') ? 'device_tracker.slate' : p.item.replace('sensor.fern_', ''), p.name, p.unit, p.kind]).concat([['weight', 'Weight', 'kg'], ['awake', 'Awake', 'min']]));
    const station = of('roof', 'Roof', [['pressure', 'Pressure', 'hPa'], ['weight', 'Weight', 'kg']]);
    const phones = new Set(['fern', 'moss', 'slate']);
    const wanted = {
        'device_tracker.fern': 'phone.position', 'sensor.fern_flights_climbed': 'floors', 'sensor.fern_health_steps': 'steps', 'sensor.fern_walking_running_distance': 'distance',
        'sensor.fern_heart_rate': 'heart_rate', 'sensor.fern_resting_heart_rate': 'resting_heart_rate', 'sensor.fern_pressure': 'phone.check_in', 'sensor.fern_battery_level': 'phone.check_in',
        'sensor.fern_storage': 'phone.check_in', 'sensor.fern_last_update_trigger': 'phone.check_in', 'sensor.fern_ssid': 'phone.wifi', 'sensor.fern_bssid': 'phone.access_point',
    };
    expect(Object.fromEntries(rules.suggest([...tablet, ...second, ...station, ...phone], phones))).toEqual(wanted);
    // The pedometer when there is nothing better, and nothing without a phone
    expect(Object.fromEntries(rules.suggest(second, phones))).toMatchObject({ 'sensor.moss_steps': 'steps' });
    expect(rules.suggest([...tablet, ...station], phones).size).toBe(0);
});
