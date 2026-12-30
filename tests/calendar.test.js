process.env.HUB_DB_FILE = ':memory:';
process.env.HUB_SECRET_KEY = 'k'.repeat(40);
process.env.ADMIN_KEY = 'n'.repeat(40);

// Calendars by their private link. Every event, name and address in this file is invented.
const dns = require('dns');
const http = require('http');
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const lifelog = require('../services/lifelog');
const settings = require('../services/settings');
const connections = require('../services/connections');
const calendar = require('../services/connections/calendar');
const ics = require('../services/connections/ics');
const { isPublic } = require('../services/connections/address');
const episodes = require('../services/calendarEpisodes');

const H = { 'X-Requested-With': 'hub-admin' };
const MIN = 60000;
const DAY = 86400000;
const OWNER = 'owner@example.com';
const LINK = 'https://calendar.example.com/calendar/ical/owner%40example.com/private-invented0123/basic.ics';
const conn = () => db.get();
const rows = () => conn().prepare('SELECT * FROM lifelog_episodes ORDER BY start_at, id').all();
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '');
const event = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const file = (...parts) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Invented calendar', ...parts, 'END:VCALENDAR', ''].join('\r\n');
const ZONE = ['BEGIN:VTIMEZONE', 'TZID:Made Up', 'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0600', 'TZOFFSETTO:-0500', 'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0600', 'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD', 'END:VTIMEZONE'].join('\r\n');
const window_ = { from: Date.parse('2026-10-01T00:00:00Z'), to: Date.parse('2026-12-01T00:00:00Z'), zone: 'America/Chicago', owners: [OWNER] };
const read = (text) => ics.read(text, window_);
const times = (got) => got.events.map((e) => new Date(e.start).toISOString().slice(0, 16)).sort();

afterEach(() => jest.restoreAllMocks());

// Clocks go back on 2026-11-01
test.each([['Made Up', ZONE], ['America/Chicago', null]])('a weekly event across the clock change, with an exception and an EXDATE (%s)', async (tz, zone) => {
    const got = await read(file(...(zone ? [zone] : []),
        event('UID:weekly', `DTSTART;TZID=${tz}:20261020T100000`, `DTEND;TZID=${tz}:20261020T110000`, 'RRULE:FREQ=WEEKLY;UNTIL=20261124T160000Z', `EXDATE;TZID=${tz}:20261110T100000`, 'SUMMARY:Weekly thing'),
        event('UID:weekly', `RECURRENCE-ID;TZID=${tz}:20261103T100000`, `DTSTART;TZID=${tz}:20261104T140000`, `DTEND;TZID=${tz}:20261104T150000`, 'SUMMARY:Weekly thing, moved')));
    expect(times(got)).toEqual(['2026-10-20T15:00', '2026-10-27T15:00', '2026-11-04T20:00', '2026-11-17T16:00', '2026-11-24T16:00']);
    const moved = got.events.find((e) => e.title.endsWith('moved'));
    expect(moved.event).toMatch(/ 2026-11-03T16:00:00.000Z$/);
    expect(got).toMatchObject({ name: 'Invented calendar', count: 1, complete: true, unsure: [] });
});

test('left out: all-day, cancelled, declined by the owner, longer than a day', async () => {
    const at = ['DTSTART:20261105T150000Z', 'DTEND:20261105T160000Z'];
    const got = await read(file(
        event('UID:a', 'DTSTART;VALUE=DATE:20261105', 'DTEND;VALUE=DATE:20261106', 'SUMMARY:All day'),
        event('UID:b', ...at, 'STATUS:CANCELLED', 'SUMMARY:Cancelled'),
        event('UID:c', ...at, `ATTENDEE;PARTSTAT=DECLINED:mailto:${OWNER}`, 'SUMMARY:Declined'),
        event('UID:d', 'DTSTART:20261105T150000Z', 'DTEND:20261107T160000Z', 'SUMMARY:Long'),
        event('UID:e', ...at, `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${OWNER}`, 'ATTENDEE;PARTSTAT=DECLINED:mailto:other@example.com', 'SUMMARY:Kept')));
    expect(got.events.map((e) => e.title)).toEqual(['Kept']);
    expect(got.count).toBe(5);
});

test('a rule that never matches and one without end do not block, and the rest is read; half a file is none', async () => {
    ics.times.event = 700;
    const got = await read(file(
        event('UID:never', 'DTSTART:20261001T100000Z', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', 'SUMMARY:Never'),
        event('UID:many', 'DTSTART:20200101T100000Z', 'RRULE:FREQ=SECONDLY', 'SUMMARY:Many'),
        event('UID:one', 'DTSTART:20261105T150000Z', 'DURATION:PT30M', 'SUMMARY:One')));
    expect(got.events.map((e) => [e.title, e.end - e.start])).toEqual([['One', 30 * MIN]]);
    expect(got.unsure).toHaveLength(2);
    expect(await read(file(event('UID:x', 'DTSTART:20261105T150000Z')).slice(0, -20))).toBeNull();
    expect(await read('<html></html>')).toBeNull();
}, 20000);

describe('episodes', () => {
    const NOW = Date.parse('2026-11-20T12:00:00Z');
    const one = (name, ago, more = {}) => ({ event: name, title: `Talk ${name}`, place: 'Room 1', start: NOW - ago, end: NOW - ago + 30 * MIN, ...more });
    const add = (title) => Number(conn().prepare("INSERT INTO connections (type, title, address, created_at, updated_at) VALUES ('calendar', ?, 'calendar.example.com', '', '')").run(title).lastInsertRowid);
    let first;
    const write = (events, more = {}, id = first, notBefore = 0) => episodes.write(conn(), { id, title: 'Work', notBefore }, events, { complete: true, now: NOW, ...more });
    beforeEach(() => {
        conn().exec('DELETE FROM lifelog_episodes; DELETE FROM calendar_episodes; DELETE FROM connections;');
        settings.set(conn(), 'lifelog_from_calendar', 'write');
        first = add('Work');
    });

    test('filed when over, changed when moved, cancelled when gone from a whole file, and back again', () => {
        const a = one('a', DAY, { place: 'Room 1, https://meet.example.com/x?pwd=1' });
        expect(write([a, one('b', 10 * MIN), one('c', 15 * DAY)])).toEqual({ created: 1, changed: 0, cancelled: 0 });
        expect(rows()[0]).toMatchObject({ kind: 'meeting', source: 'derived', title: 'Talk a', place: 'Room 1', detail: `Auto: calendar (${first} a). From the calendar Work.` });
        expect(write([a])).toEqual({ created: 0, changed: 0, cancelled: 0 });
        expect(write([{ ...a, start: a.start + 60 * MIN, end: a.end + 60 * MIN }])).toEqual({ created: 0, changed: 1, cancelled: 0 });
        expect(write([], { complete: false }).cancelled).toBe(0);
        expect(write([], { unsure: ['a'] }).cancelled).toBe(0);
        expect(write([]).cancelled).toBe(1);
        expect(write([a]).changed).toBe(1);
        expect(rows()).toHaveLength(1);
        settings.set(conn(), 'lifelog_from_calendar', 'off');
        expect(write([])).toEqual({ created: 0, changed: 0, cancelled: 0 });
    });

    test('a flight the hub knows is no meeting, also when it was filed before', () => {
        const e = one('f', 5 * 60 * MIN);
        expect(write([e]).created).toBe(1);
        conn().prepare(`INSERT INTO flights (airline_iata, flight_number, origin_iata, dest_iata, sched_dep, dep_local_date, created_at, updated_at, updated_by)
            VALUES ('XX', '1', 'AAA', 'BBB', ?, '2026-11-20', '', '', 'test')`).run(new Date(e.start + 10 * MIN).toISOString());
        expect(write([e, { ...e, event: 'g' }])).toEqual({ created: 0, changed: 0, cancelled: 1 });
        conn().exec('DELETE FROM flights');
    });

    test('what he edited or deleted stays; nothing from a pause', () => {
        const [a, b] = [one('a', DAY), one('b', 2 * DAY)];
        write([a, b]);
        const [rb, ra] = rows();
        lifelog.updateEpisode(conn(), ra.id, { title: 'My words' }, 'admin');
        conn().prepare('DELETE FROM lifelog_episodes WHERE id = ?').run(rb.id);
        expect(write([{ ...a, title: 'New' }, b])).toEqual({ created: 0, changed: 0, cancelled: 0 });
        expect(write([])).toEqual({ created: 0, changed: 0, cancelled: 0 });
        expect(rows().map((r) => r.title)).toEqual(['My words']);
        expect(write([one('d', DAY)], {}, first, NOW).created).toBe(0);
    });

    test('no double: of the nightly job, of a second calendar, of one that was added again', () => {
        const a = one('a', DAY);
        lifelog.createEpisode(conn(), { kind: 'meeting', title: 'talk  A', start_at: new Date(a.start + 4 * MIN).toISOString(), source: 'derived', detail: 'Auto: from the calendar.' }, 'agent', { now: new Date(NOW) });
        expect(write([a, one('b', DAY)]).created).toBe(1);
        const second = add('Other');
        const b = one('b', DAY);
        expect(write([b], {}, second).created).toBe(0);
        write([]); // gone from the first one only
        expect(write([b], {}, second).created).toBe(1);
        expect(write([b]).changed).toBe(0);
        conn().prepare('DELETE FROM connections WHERE id = ?').run(second);
        const third = add('Again');
        expect(write([b], {}, third)).toMatchObject({ created: 0, changed: 1 });
        expect(rows().filter((r) => r.status === 'active' && r.title === 'Talk b')).toHaveLength(1);
    });
});

describe('the link', () => {
    let server;
    let answer;
    let asked;
    const lookup = (address) => jest.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address, family: 4 }]);
    const until = async (check) => { for (let i = 0; i < 300; i++) { if (check()) return; await new Promise((r) => { setTimeout(r, 20); }); } throw new Error('waited too long'); };
    const real = calendar.wire.request;
    beforeAll(async () => {
        server = http.createServer((req, res) => { asked.push(req); answer(req, res); });
        await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    });
    afterAll(() => { server.closeAllConnections(); return new Promise((r) => { server.close(r); }); });
    beforeEach(() => {
        asked = [];
        // Everything is asked of the server above
        calendar.wire.request = (u, o, cb) => http.request({ host: '127.0.0.1', port: server.address().port, path: u.pathname, headers: o.headers, signal: o.signal, agent: false }, cb);
    });
    afterEach(() => { connections.stop(); calendar.wire.request = real; Object.assign(calendar.limits, { time: 20000, bytes: 20 * 1024 * 1024, settle: 2000 }); });

    test('refused: other schemes, addresses that are not public, also when the name moves there', async () => {
        for (const link of ['http://calendar.example.com/a.ics', 'file:///etc/passwd', 'https://127.0.0.1/a.ics', 'https://[::ffff:10.0.0.1]/a', 'https://u:p@calendar.example.com/a', 'words']) {
            await expect(calendar.secret(link)).rejects.toMatchObject({ status: 400 });
        }
        lookup('10.0.0.5');
        await expect(calendar.secret(LINK)).rejects.toMatchObject({ code: 'bad_link' });
        lookup('93.184.216.34');
        expect(await calendar.secret(LINK.replace('https', 'webcal'))).toEqual({ token: LINK, address: 'calendar.example.com' });
        expect(['8.8.8.8', '2606:4700::1111'].every(isPublic)).toBe(true);
        expect(['192.168.1.1', '100.64.0.1', '169.254.169.254', '0.0.0.0', '198.18.0.1', '::1', 'fd00::1', '::ffff:8.8.8.8', '64:ff9b::a00:1', '2002:a00:1::'].some(isPublic)).toBe(false);
        calendar.wire.request = real;
        jest.spyOn(dns, 'lookup').mockImplementation((host, o, done) => done(null, [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]));
        await expect(calendar.fetchFile(LINK)).rejects.toMatchObject({ code: 'address_refused' });
        await expect(calendar.fetchFile('https://127.0.0.1/a')).rejects.toMatchObject({ code: 'address_refused' });
    });

    test('refused: another host after a redirect, too much, too slow, half a file', async () => {
        const failing = async (code, how) => { answer = how; await expect(calendar.fetchFile(LINK)).rejects.toMatchObject({ code }); };
        await failing('redirect', (req, res) => { res.writeHead(302, { Location: 'https://other.example.com/a.ics' }); res.end(); });
        await failing('redirect', (req, res) => { res.writeHead(302, { Location: 'http://calendar.example.com/a.ics' }); res.end(); });
        await failing('redirect', (req, res) => { res.writeHead(302, { Location: '/round' }); res.end(); });
        await failing('refused', (req, res) => { res.writeHead(404); res.end(); });
        await failing('unreachable', (req, res) => { res.writeHead(200, { 'Content-Length': 100 }); res.write('BEGIN'); setTimeout(() => res.destroy(), 20); });
        calendar.limits.bytes = 1000;
        await failing('too_big', (req, res) => { res.write('x'.repeat(800)); res.end('x'.repeat(800)); });
        calendar.limits.time = 100;
        await failing('timeout', (req, res) => { res.write('x'); });
        calendar.limits.time = 20000;
        answer = (req, res) => { if (req.url === '/new.ics') res.end('here'); else { res.writeHead(301, { Location: '/new.ics' }); res.end(); } };
        expect(await calendar.fetchFile(LINK)).toMatchObject({ text: 'here' });
    });

    test('the routes: added, tested, read, an event filed when it ends, paused; the link is nowhere', async () => {
        conn().exec('DELETE FROM lifelog_episodes; DELETE FROM calendar_episodes; DELETE FROM connections; DELETE FROM audit_log;');
        lookup('93.184.216.34');
        calendar.limits.settle = 50;
        const now = Date.now();
        // In whole seconds, as in the file
        const text = file(event('UID:past', `DTSTART:${stamp(now - DAY)}`, 'DURATION:PT1H', 'SUMMARY:Secret title'), event('UID:soon', `DTSTART:${stamp(now - 60 * MIN)}`, `DTEND:${stamp(now + 3000)}`, 'SUMMARY:Ends now'));
        answer = (req, res) => { if (req.headers['if-none-match'] === '"v1"') res.writeHead(304).end(); else res.writeHead(200, { ETag: '"v1"' }).end(text); };
        const logged = ['error', 'log', 'warn'].map((k) => jest.spyOn(console, k).mockImplementation(() => {}));
        const agent = request.agent(app);
        await agent.post('/admin/api/login').set(H).send({ key: process.env.ADMIN_KEY }).expect(200);
        const said = [];
        const send = async (method, path, body, status = 200) => { const r = await agent[method](`/admin/api/connections${path}`).set(H).send(body).expect(status); said.push(r.text); return r.body; };
        await send('post', '', { type: 'calendar', address: LINK }, 400);
        await send('post', '', { type: 'calendar', token: LINK, every_seconds: 60 }, 400);
        // Before it is saved: nothing is stored
        expect(await send('post', '/test', { type: 'calendar', token: LINK })).toEqual({ ok: true, error: null, name: 'Invented calendar', events: 2 });
        await send('post', '/test', { type: 'calendar', address: LINK }, 400);
        await send('post', '/test', { type: 'home-assistant', token: 'x' }, 400);
        expect(conn().prepare('SELECT COUNT(*) AS n FROM connections').get().n).toBe(0);
        connections.start(conn);
        const c = await send('post', '', { type: 'calendar', title: 'Work', token: LINK }, 201);
        expect(c).toMatchObject({ address: 'calendar.example.com', has_token: true, every_seconds: 900, live: false });
        await until(() => rows().length === 1);
        expect(await send('post', `/${c.id}/test`)).toEqual({ ok: true, error: null, name: 'Invented calendar', events: 2 });
        const reads = asked.length;
        await until(() => rows().length === 2);
        expect(asked).toHaveLength(reads); // from what was read last
        expect(await send('get', `/${c.id}`)).toMatchObject({ status: 'connected', days: expect.any(Array), last_value_at: rows().at(-1).end_at });
        expect(await send('patch', `/${c.id}`, { every_seconds: 600 })).toMatchObject({ every_seconds: 600, title: 'Work' });
        await until(() => asked.length === reads + 1);
        expect(await send('post', `/${c.id}/pause`)).toMatchObject({ status: 'paused' });
        await send('post', '', { type: 'calendar', title: 'Second', token: `${LINK}?2` }, 201);
        expect(await send('put', '/lifelog', { mode: 'off' })).toEqual({ mode: 'off' });
        await send('put', '/lifelog', { mode: 'write' });
        await send('delete', `/${c.id}`);
        expect(rows().filter((r) => r.status === 'active')).toHaveLength(2);
        const kept = JSON.stringify([said, conn().prepare('SELECT * FROM audit_log').all(), conn().prepare('SELECT * FROM connections').all(), logged.map((l) => l.mock.calls)]);
        expect(kept).not.toMatch(/private-|Secret title|owner/);
    }, 20000);
});
