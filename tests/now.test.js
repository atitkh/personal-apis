process.env.HUB_DB_FILE = ':memory:';

// Invented days: home in Chicago, a hotel nobody named, a calendar with two meetings.
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const connections = require('../services/connections');
const calendar = require('../services/connections/calendar');
const domains = require('../services/domains');
const oauth = require('../services/oauth');
const signals = require('../services/signals');
const now = require('../services/now');

const MIN = 60000;
const HOUR = 60 * MIN;
const NOON = Date.parse('2026-03-10T17:00:00Z'); // 12:00 in Chicago
const NIGHT = Date.parse('2026-03-10T07:00:00Z'); // 02:00
let conn;
let calendars;
let home;

const insert = (table, row) => {
    const need = conn.prepare(`PRAGMA table_info(${table})`).all().filter((c) => c.notnull && c.dflt_value === null && !c.pk && !(c.name in row));
    const full = { ...row, ...Object.fromEntries(need.map((c) => [c.name, /INT|REAL/.test(c.type) ? 1 : c.name.endsWith('_at') ? '2026-02-01T00:00:00.000Z' : 'x'])) };
    const keys = Object.keys(full);
    return Number(conn.prepare(`INSERT INTO ${table} (${keys.join()}) VALUES (${keys.map((k) => `@${k}`).join()})`).run(full).lastInsertRowid);
};
const visit = (row) => insert('location_visits', { lat: 41, lon: -87, end_at: null, how: 'reports', ...row });
const seen = (at) => insert('location_points', { source: 'phone', at, lat: 41, lon: -87 });
const at = (level, time) => now.answer(conn, level, time);

beforeEach(() => {
    process.env.DIGEST_TZ = 'America/Chicago';
    conn = db.get();
    for (const t of ['location_trips', 'location_visits', 'location_points', 'work_signals', 'work_presence', 'health_hours', 'trips', 'projects', 'places', 'time_zones', 'api_keys']) conn.exec(`DELETE FROM ${t}`);
    signals.reset();
    home = insert('places', { label: 'Maple House', kind: 'home' });
    calendars = [{ every: 15 * MIN, readAt: NOON - 5 * MIN, events: [
        { start: NOON - 30 * MIN, end: NOON + 30 * MIN, title: 'Kite club' }, { start: NOON + 3 * HOUR, end: NOON + 4 * HOUR, title: 'Teapot review' }] }];
    jest.spyOn(connections, 'calendars').mockImplementation(() => calendars);
});
afterEach(() => {
    jest.restoreAllMocks();
    for (const d of ['lifelog', 'projects', 'trips', 'health', 'now']) domains.setEnabled(conn, d, true, 'test');
});

// A full moment: at a named place on a trip, in a meeting, working with quill
function busyDay() {
    visit({ start_at: NOON - 2 * HOUR, place_id: insert('places', { label: 'Lantern Library', kind: 'other' }) });
    seen(NOON - 10 * MIN);
    insert('trips', { title: 'Lake week', start_date: '2026-03-09', end_date: '2026-03-12' });
    conn.prepare("INSERT INTO time_zones (from_at, tz, why) VALUES (?, 'America/New_York', 'location')").run(NOON - 5 * HOUR);
    const project = insert('projects', { slug: 'kiteboard', title: 'Kiteboard' });
    insert('work_presence', { agent: 'quill', project_id: project, at: NOON - 10 * MIN });
    insert('work_signals', { agent: 'quill', kind: 'editing', project_id: project, start_at: NOON - 8 * MIN, end_at: NOON - 5 * MIN, ms: 3 * MIN });
}

test('level read: the time, busy, up, working; nothing that tells the place', () => {
    busyDay();
    const a = at('read', NOON);
    expect(Object.keys(a).sort()).toEqual(['asleep', 'busy', 'level', 'time', 'working_with_agent']);
    expect(a.time).toEqual({ local: '2026-03-10 13:00', weekday: 'Tuesday', timezone: 'America/New_York', why: 'location', as_of: '2026-03-10T17:00:00.000Z', fresh: true });
    expect(a.busy).toEqual({ state: 'in a meeting', until: '2026-03-10T17:30:00.000Z', next: { start: '2026-03-10T20:00:00.000Z' }, as_of: '2026-03-10T16:55:00.000Z', fresh: true });
    expect(a.asleep).toEqual({ state: 'up', as_of: '2026-03-10T17:00:00.000Z', fresh: true });
    expect(a.working_with_agent).toEqual({ state: 'yes', as_of: '2026-03-10T17:00:00.000Z', fresh: true });
    expect(a.level).toMatch(/^now:read\. now:where would add/);
    expect(JSON.stringify(a)).not.toMatch(/Lantern|Lake|Kite|Teapot|quill|since/i);
});

test('level where adds the place, the trip and the names', () => {
    busyDay();
    const a = at('where', NOON);
    expect(a.where).toEqual({ state: 'at Lantern Library', since: '2026-03-10T15:00:00.000Z', as_of: '2026-03-10T16:50:00.000Z', fresh: true });
    expect(a.trip).toMatchObject({ state: 'on a trip', titles: ['Lake week'] });
    expect(a.busy).toMatchObject({ title: 'Kite club', next: { title: 'Teapot review' } });
    expect(a.working_with_agent.with).toEqual([{ agent: 'quill', project: 'Kiteboard' }]);
    expect(a.time.since).toBe('2026-03-10T12:00:00.000Z');
    expect(JSON.stringify(a)).not.toMatch(/"(lat|lon|wifi|address)"/);
});

test('old positions are said to be old; the home Wi-Fi counts as a sign', () => {
    const id = visit({ start_at: NOON - 9 * HOUR, place_id: home });
    seen(NOON - 2.5 * HOUR);
    expect(at('where', NOON).where).toMatchObject({ state: 'at home', fresh: false, text: 'last seen 3 h ago' });
    conn.prepare("UPDATE location_visits SET how = 'wifi-name' WHERE id = ?").run(id);
    expect(at('where', NOON).where).toMatchObject({ state: 'at home', fresh: true });
    expect(at('where', NOON + 5 * HOUR).where).toMatchObject({ state: 'at home', fresh: false, text: 'last seen 8 h ago' });
    conn.exec('DELETE FROM location_visits; DELETE FROM location_points');
    expect(at('where', NOON).where).toEqual({ state: 'unknown', as_of: null, fresh: false });
});

test('on the way, and a spot without a name', () => {
    visit({ start_at: NOON - 3 * HOUR, end_at: NOON - HOUR });
    seen(NOON - HOUR);
    expect(at('where', NOON).where).toMatchObject({ state: 'at a spot without a name', text: 'last seen 1 h ago' });
    insert('location_trips', { start_at: NOON - 20 * MIN, end_at: null, mode: 'drive' });
    seen(NOON - 2 * MIN);
    expect(at('where', NOON).where).toMatchObject({ state: 'on the way, driving', since: '2026-03-10T16:40:00.000Z', fresh: true });
    expect(at('read', NOON).asleep.state).toBe('up');
});

test('meetings: free, a stale calendar is unknown, a fresh one still shows its meeting', () => {
    expect(at('read', NOON + HOUR - 40 * MIN).busy.state).toBe('in a meeting');
    calendars[0].readAt = NOON + 25 * MIN;
    expect(at('read', NOON + 30 * MIN).busy).toMatchObject({ state: 'free', next: {}, fresh: true });
    calendars[0].readAt = NOON - 3 * HOUR;
    const old = at('where', NOON).busy;
    expect(old).toMatchObject({ state: 'unknown', fresh: false, text: 'a calendar was last read 3 h ago' });
    expect(old).not.toHaveProperty('title');
    calendars.push({ every: 15 * MIN, readAt: NOON, events: [{ start: NOON, end: NOON + HOUR, title: 'Yarn' }] });
    expect(at('read', NOON).busy).toMatchObject({ state: 'in a meeting', until: '2026-03-10T18:00:00.000Z', fresh: true });
    calendars = [{ every: 15 * MIN, readAt: null, events: [] }];
    expect(at('read', NOON).busy).toMatchObject({ state: 'unknown', as_of: null });
    calendars = [];
    expect(at('read', NOON).busy.state).toBe('unknown');
});

test('what the calendar keeps in memory: nothing before a read, then only times and titles', () => {
    expect(calendar.reading(undefined)).toEqual({ readAt: null, events: [] });
    expect(calendar.reading({ events: [{ event: 'k', title: 'Yarn', place: 'Attic', start: 1, end: 2 }], checkedAt: 5 })).toEqual({ readAt: 5, events: [{ start: 1, end: 2, title: 'Yarn' }] });
});

test('asleep: only at night, where he sleeps, after a quiet hour', () => {
    const id = visit({ start_at: NIGHT - 6 * HOUR, place_id: home });
    seen(NIGHT - 10 * MIN);
    const state = (time = NIGHT) => at('read', time).asleep.state;
    expect(at('read', NIGHT).asleep).toEqual({ state: 'probably asleep', as_of: '2026-03-10T07:00:00.000Z', fresh: true });
    expect(at('where', NIGHT).asleep.text).toMatch(/where he sleeps/);
    insert('work_presence', { agent: 'quill', at: NIGHT - 45 * MIN });
    expect(state()).toBe('unknown');
    insert('work_presence', { agent: 'quill', at: NIGHT - 5 * MIN });
    expect(state()).toBe('up');
    conn.exec('DELETE FROM work_presence');
    insert('health_hours', { at: NIGHT - HOUR, measure: 'steps', value: 40, source: 'phone' });
    expect(state()).toBe('unknown');
    domains.setEnabled(conn, 'health', false, 'test');
    expect(state()).toBe('probably asleep');
    // Somewhere else: only where he spent the last night
    conn.prepare('UPDATE location_visits SET place_id = NULL WHERE id = ?').run(id);
    expect(state()).toBe('unknown');
    visit({ start_at: NIGHT - 30 * HOUR, end_at: NIGHT - 16 * HOUR });
    expect(state()).toBe('probably asleep');
    seen(NOON);
    expect(state(NOON)).toBe('unknown');
});

test('domains that are off take their parts out', () => {
    busyDay();
    domains.setEnabled(conn, 'projects', false, 'test');
    expect(at('where', NOON).working_with_agent.with).toEqual([{ agent: 'quill' }]);
    domains.setEnabled(conn, 'trips', false, 'test');
    domains.setEnabled(conn, 'lifelog', false, 'test');
    expect(Object.keys(at('where', NOON)).sort()).toEqual(['level', 'time', 'working_with_agent']);
});

describe('who gets what', () => {
    const key = (scopes) => apiKeys.create(conn, { name: `k-${Math.random()}`, scopes }).key;
    const route = (scopes) => request(app).get('/hub/now').set('Authorization', `Bearer ${key(scopes)}`);
    const rpc = async (scopes, method, params = {}) => (await request(app).post('/hub/mcp').set('Accept', 'application/json, text/event-stream')
        .set('Authorization', `Bearer ${key(scopes)}`).send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
    const tool = async (scopes) => JSON.parse((await rpc(scopes, 'tools/call', { name: 'now', arguments: {} })).content[0].text.replace(/^NOTE.*\n/, ''));

    test('"*" and now:read get read, now:where and now:* get both, others nothing', async () => {
        visit({ start_at: Date.now() - HOUR, place_id: home });
        seen(Date.now() - MIN);
        for (const scopes of ['*', 'now:read', 'now:read, lifelog:*']) {
            for (const a of [(await route(scopes).expect(200)).body, await tool(scopes)]) {
                expect(a.time.timezone).toBe('America/Chicago');
                expect(a).not.toHaveProperty('where');
                expect(a).not.toHaveProperty('trip');
                expect(a.level).toMatch(/^now:read/);
            }
        }
        for (const scopes of ['now:where', 'now:*', '*, now:where']) {
            for (const a of [(await route(scopes).expect(200)).body, await tool(scopes)]) expect(a.where.state).toBe('at home');
        }
        await route('lifelog:*').expect(403);
        expect((await rpc('lifelog:*', 'tools/list')).tools.some((t) => t.name === 'now')).toBe(false);
        domains.setEnabled(conn, 'now', false, 'test');
        await route('now:where').expect(503);
    });

    test('both levels are offered to apps, where unticked, and shown per key', () => {
        const ticked = Object.fromEntries(oauth.choices(conn).read.map((c) => [c.scope, c.checked]));
        expect([ticked['now:read'], ticked['now:where']]).toEqual([true, false]);
        const agents = require('../services/mcp/agents');
        expect(agents.tools().find((t) => t.tool === 'now').actions.map((a) => a.scope)).toEqual(['now:read', 'now:where']);
        const shown = (scopes) => agents.visibleFor(conn, { scopes }).find((t) => t.tool === 'now').actions;
        expect([shown(['*']), shown(['now:where'])]).toEqual([['get'], ['get', 'where']]);
    });
});
