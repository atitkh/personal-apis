process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'health-test-admin-key-0123456789abcdef';

// Health values: who may send them, what a day looks like, that forget takes them, and who may read. Every value in this file is invented.
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const health = require('../services/health');
const keyLimits = require('../middleware/keyLimits');
const lifelog = require('../services/lifelog');
const locationKeys = require('../services/locationKeys');

const conn = () => db.get();
const DAY = '2026-11-10'; // Chicago, UTC-6: from 06:00Z to 06:00Z
const hour = (at, value, measure = 'steps', more = {}) => ({ at, measure, value, ...more });
const day = (date, measure, value, more = {}) => ({ date, measure, value, ...more });
const send = (body, token = key.token) => {
    const r = request(app).post('/hub/health');
    if (token) r.set('Authorization', `Bearer ${token}`);
    return r.send(body);
};
const count = (table) => conn().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const valueOf = (d, measure) => d.values.find((v) => v.measure === measure);
const later = (n) => new Date(Date.parse(`${DAY}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
let key;

beforeEach(() => {
    keyLimits.reset();
    conn().exec('DELETE FROM location_source_keys; DELETE FROM health_hours; DELETE FROM health_days; DELETE FROM health_forgotten_days; DELETE FROM location_forgotten; DELETE FROM trips; DELETE FROM audit_log;');
    key = locationKeys.create(conn(), { source: 'home-assistant' });
});
afterEach(() => { jest.useRealTimers(); domains.setEnabled(conn(), 'health', true, 'test'); });
afterAll(() => db.close());

describe('receiving', () => {
    test('only a location token; it reads nothing', async () => {
        const all = apiKeys.create(conn(), { name: 'quill', scopes: ['*', 'health:*'] }).key;
        for (const t of [null, all, 'loc_wrong']) expect((await send({ hours: [hour(`${DAY}T15:00:00Z`, 5)] }, t)).status).toBe(401);
        expect(count('health_hours')).toBe(0);
        for (const url of ['/hub/health', `/admin/api/health/day?date=${DAY}`]) {
            keyLimits.reset();
            expect([401, 404]).toContain((await request(app).get(url).set('Authorization', `Bearer ${key.token}`)).status);
        }
    });

    test('stored in our units, and a later value replaces the earlier one', async () => {
        const body = { hours: [hour(`${DAY}T15:00:00Z`, 120), hour(`${DAY}T15:00:00Z`, 0.5, 'distance', { unit: 'mi' })], days: [day(DAY, 'heart_rate', 90, { low: 70, high: 130, unit: 'bpm' })] };
        expect((await send(body)).body).toEqual({ received: 3, stored: 3, unchanged: 0, rejected: 0 });
        expect((await send(body)).body).toEqual({ received: 3, stored: 0, unchanged: 3, rejected: 0 });
        expect((await send({ hours: [hour(`${DAY}T09:00:00-06:00`, 150)], days: [day(DAY, 'heart_rate', 95, { low: 70, high: 140 })] })).body.stored).toBe(2);
        expect(conn().prepare('SELECT measure, value FROM health_hours ORDER BY measure').all()).toEqual([{ measure: 'distance', value: 804.672 }, { measure: 'steps', value: 150 }]);
        expect(conn().prepare('SELECT value, low, high, unit, source FROM health_days').all()).toEqual([{ value: 95, low: 70, high: 140, unit: 'bpm', source: 'home-assistant' }]);
    });

    test('bad rows are counted, the others stored', async () => {
        const at = `${DAY}T15:00:00Z`;
        const hours = [null, 'x', hour(at, -1), hour(at, '5'), hour(at, 5, 'Steps!'), hour(at, 5, undefined, { measure: undefined }), hour(at, 5, ['steps']), hour(at, 5, 'steps', { unit: 'mi' }), hour(`${DAY}T15:30:00Z`, 5),
            hour(`${DAY}T15:00:00`, 5), hour('1999-01-01T00:00:00Z', 5), hour(new Date(Math.ceil(Date.now() / 3600000 + 2) * 3600000).toISOString(), 5)];
        const days = [null, day('2026-02-30', 'weight', 60), day(DAY, 'weight', null), day(DAY, 'heart_rate', 80, { low: 90, high: 70 }), day(DAY, 'mood', 1, { unit: '<b>' })];
        expect((await send({ hours: [...hours, hour(at, 5)], days })).body).toEqual({ received: 18, stored: 1, unchanged: 0, rejected: 17 });
    });

    test('a body that is no batch is refused, without quoting it or logging it', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        for (const body of [{}, { hours: 'x' }, { days: {} }]) expect((await send(body)).status).toBe(400);
        const res = await request(app).post('/hub/health').set('Authorization', `Bearer ${key.token}`).set('Content-Type', 'application/json').send('{"hours": canary');
        expect([res.status, res.text.includes('canary')]).toEqual([400, false]);
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });

    test('a paused source is answered as usual and nothing is stored; a domain that is off refuses', async () => {
        locationKeys.setPaused(conn(), key.id, true);
        expect((await send({ hours: [hour(`${DAY}T15:00:00Z`, 5)] })).body).toMatchObject({ received: 1, stored: 0, paused: true });
        locationKeys.setPaused(conn(), key.id, false);
        domains.setEnabled(conn(), 'health', false, 'test');
        expect((await send({ hours: [hour(`${DAY}T15:00:00Z`, 5)] })).status).toBe(503);
        expect(count('health_hours')).toBe(0);
        expect(count('audit_log')).toBe(0);
    });
});

describe('a day', () => {
    const put = (hours, days = [], source = 'home-assistant') => health.store(conn(), { source }, { hours, days });

    test('hours of the local day, added up; two sources are not', () => {
        put([hour('2026-11-10T05:00:00Z', 1000), hour('2026-11-10T06:00:00Z', 10), hour('2026-11-11T05:00:00Z', 20), hour('2026-11-11T06:00:00Z', 1000)]);
        put([hour('2026-11-10T18:00:00Z', 25)], [], 'watch');
        const d = health.dayOf(conn(), DAY);
        expect(d.tz).toBe('America/Chicago');
        expect(d.hours).toHaveLength(24);
        expect([d.hours[0], d.hours[23]]).toEqual([{ at: Date.parse('2026-11-10T06:00:00Z'), hour: 0, values: { steps: 10 } }, { at: Date.parse('2026-11-11T05:00:00Z'), hour: 23, values: { steps: 20 } }]);
        expect(d.values).toEqual([expect.objectContaining({ measure: 'steps', label: 'Steps', unit: 'steps', value: 30, source: 'home-assistant', usual: null })]);
    });

    test('in the zone he was in, also one that is not whole hours from UTC', () => {
        conn().prepare("INSERT INTO trips (title, start_date, end_date, timezone, created_at, updated_at, updated_by) VALUES ('Away', '2026-11-05', '2026-11-15', 'Asia/Kathmandu', 'x', 'x', 'x')").run();
        // 10 November there: 18:15Z to 18:15Z
        put([hour('2026-11-09T17:00:00Z', 1000), hour('2026-11-09T18:00:00Z', 1), hour('2026-11-10T17:00:00Z', 2), hour('2026-11-10T18:00:00Z', 1000)]);
        const d = health.dayOf(conn(), DAY);
        expect(d.tz).toBe('Asia/Kathmandu');
        expect(valueOf(d, 'steps').value).toBe(3);
        expect([d.hours[0].values, d.hours[23].values]).toEqual([{ steps: 1 }, { steps: 2 }]);
    });

    test('23 and 25 hours when the clock changes', () => {
        expect(health.dayOf(conn(), '2026-03-08').hours).toHaveLength(23);
        expect(health.dayOf(conn(), '2026-11-01').hours).toHaveLength(25);
    });

    test('a measure nobody knows yet is shown by its slug, whatever it is called', () => {
        put([hour(`${DAY}T15:00:00Z`, 4, 'hour')], [day(DAY, 'mindful_minutes', 12, { unit: 'min' }), day(DAY, 'resting_heart_rate', 55)]);
        const d = health.dayOf(conn(), DAY);
        expect(d.values.map((v) => [v.label, v.value, v.unit, v.known])).toEqual([['Resting heart rate', 55, 'bpm', true], ['hour', 4, null, false], ['mindful_minutes', 12, 'min', false]]);
        expect(d.hours[9]).toMatchObject({ hour: 9, values: { hour: 4 } });
    });

    test('usual is the median of the 28 days before, from 7 days on', () => {
        const values = [100, 1, 2, 3, 4, 5]; // six days
        put([hour(`${DAY}T18:00:00Z`, 50), ...values.map((v, i) => hour(`${later(-1 - i)}T18:00:00Z`, v)), hour(`${later(-29)}T18:00:00Z`, 9)], [day(DAY, 'heart_rate', 80, { low: 60, high: 120 })]);
        expect(valueOf(health.dayOf(conn(), DAY), 'steps').usual).toBeNull();
        put([hour(`${later(-28)}T18:00:00Z`, 6)], Array.from({ length: 7 }, (_, i) => day(later(-1 - i), 'heart_rate', 80 + i, { low: 60 + i, high: 120 + i })));
        const d = health.dayOf(conn(), DAY);
        expect(valueOf(d, 'steps').usual).toBe(4);
        expect(valueOf(d, 'heart_rate')).toMatchObject({ low: 60, high: 120, usual: 83, usual_low: 63, usual_high: 123 });
    });

    test('a range has every date, and a limit', async () => {
        put([hour(`${DAY}T18:00:00Z`, 50)]);
        expect(health.range(conn(), later(-1), later(1)).days.map((d) => [d.date, d.values.map((v) => v.value)])).toEqual([[later(-1), []], [DAY, [50]], [later(1), []]]);
        for (const [a, b] of [[DAY, later(-1)], [DAY, later(31)], ['x', DAY]]) expect(() => health.range(conn(), a, b)).toThrow();
        const login = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
        const admin = (url) => request(app).get(`/admin/api${url}`).set('Cookie', login.headers['set-cookie']).set('X-Requested-With', 'hub-admin');
        expect((await admin(`/health/day?date=${DAY}`).expect(200)).body.values[0].value).toBe(50);
        expect((await admin(`/health/range?from=${DAY}&to=${DAY}`).expect(200)).body.days).toHaveLength(1);
        const now = (await admin('/health/day').expect(200)).body; // without a date: today
        expect(now.date).toBe(now.today);
        expect(now.now >= now.start_at && now.now < now.end_at).toBe(true);
        await admin('/health/day?date=yesterday').expect(400);
        await request(app).get(`/admin/api/health/day?date=${DAY}`).expect(401);
    });
});

describe('forget', () => {
    const batch = () => ({
        hours: [hour('2026-11-10T14:00:00Z', 1), hour('2026-11-10T15:00:00Z', 2), hour('2026-11-10T16:00:00Z', 3), hour('2026-11-11T15:00:00Z', 4)],
        days: [day(DAY, 'weight', 60), day('2026-11-11', 'weight', 61)],
    });

    test('hours inside the range go and are refused afterwards; a day only when it lies fully inside', async () => {
        await send(batch());
        const part = { from: '2026-11-10T15:00:00Z', to: '2026-11-10T16:30:00Z' };
        expect(lifelog.forgetPreview(conn(), { ...part, source: 'home-assistant' }).counts).toMatchObject({ health_hours: 0, health_days: 0 });
        expect(lifelog.forgetPreview(conn(), part).counts).toMatchObject({ health_hours: 1, health_days: 0 });
        const done = lifelog.forget(conn(), { ...part, confirm: true });
        expect(lifelog.forgetAuditDetail(done)).toMatchObject({ health_hours: 1, health_days: 0 });
        expect((await send(batch())).body).toMatchObject({ stored: 0, unchanged: 4, rejected: 2 }); // 16:00 is only partly inside: it stays, but learns nothing
        expect(lifelog.forget(conn(), { from: DAY, to: DAY, confirm: true }).counts).toMatchObject({ health_hours: 2, health_days: 1 });
        expect((await send(batch())).body).toMatchObject({ stored: 0, unchanged: 2, rejected: 4 });
        expect(health.dayOf(conn(), DAY).values).toEqual([]);
        expect(valueOf(health.dayOf(conn(), '2026-11-11'), 'weight').value).toBe(61);
    });

    test('a day forgotten at noon: the afternoon is counted, the value of the whole day is not', () => {
        const at = (t) => Date.parse(`${DAY}T${t}Z`);
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval'], now: at('18:20:00') });
        const source = { source: 'home-assistant' };
        const rows = { hours: [hour(`${DAY}T17:00:00Z`, 1), hour(`${DAY}T18:00:00Z`, 2)], days: [day(DAY, 'active_energy', 100)] };
        health.store(conn(), source, rows);
        expect(lifelog.forget(conn(), { from: DAY, to: DAY, confirm: true }).counts).toMatchObject({ health_hours: 2, health_days: 1 });
        jest.setSystemTime(at('23:00:00'));
        expect(health.store(conn(), source, { ...rows, hours: [...rows.hours, hour(`${DAY}T19:00:00Z`, 3)] })).toMatchObject({ stored: 1, rejected: 3 });
        expect(health.dayOf(conn(), DAY).values.map((v) => [v.measure, v.value])).toEqual([['steps', 3]]);
    });
});

describe('agents', () => {
    const rpc = async (scopes, method, params = {}) => {
        const { key: k } = apiKeys.create(conn(), { name: `agent-${Math.random()}`, scopes: `${scopes}, overview:read` });
        return (await request(app).post('/hub/mcp').set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json').set('Authorization', `Bearer ${k}`)
            .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
    };
    const tool = async (scopes) => (await rpc(scopes, 'tools/list')).tools.find((t) => t.name === 'health');

    test('not covered by "*"; health:read reads and nothing writes', async () => {
        for (const scopes of ['*', 'lifelog:*', 'places:read']) expect(await tool(scopes)).toBeUndefined();
        expect((await tool('health:read')).inputSchema.properties.action.enum.sort()).toEqual(['day', 'range']);
        domains.setMcpMode(conn(), 'health', 'write', 'test');
        expect((await tool('health:*')).inputSchema.properties.action.enum.sort()).toEqual(['day', 'range']);
        domains.setMcpMode(conn(), 'health', 'read', 'test');
        const seen = async (scopes) => JSON.stringify(await rpc(scopes, 'tools/call', { name: 'hub_overview', arguments: {} }));
        expect(await seen('*')).not.toMatch(/health/i);
        expect(await seen('health:read')).toMatch(/health/);
    });

    test('day and range', async () => {
        await send({ hours: [hour(`${DAY}T15:00:00Z`, 4321)] });
        const call = async (args) => (await rpc('health:read', 'tools/call', { name: 'health', arguments: args })).content[0].text;
        expect(await call({ action: 'day', date: DAY })).toMatch(/2026-11-10T15:00:00.000Z[^]*4321/);
        expect(await call({ action: 'range', from: DAY, to: DAY })).toMatch(/4321/);
        expect(await call({ action: 'range' })).toMatch(/needs from and to/);
        expect(JSON.stringify(conn().prepare('SELECT * FROM audit_log').all())).not.toMatch(/4321|2026-11-10T15/);
    });
});
