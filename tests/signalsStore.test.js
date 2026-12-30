process.env.HUB_DB_FILE = ':memory:';

// Work signals in the database: what is written, joined, pruned and forgotten, and what is read from them. Every name in this file is invented.
const db = require('../db');
const lifelog = require('../services/lifelog');
const machines = require('../services/machines');
const projects = require('../services/projects');
const settings = require('../services/settings');
const signals = require('../services/signals');
const store = require('../services/signalStore');
const work = require('../services/work');

const conn = () => db.get();
const MIN = 60000;
const DAY = 24 * 60 * MIN;
const T = Date.parse('2026-11-10T18:00:00Z'); // noon in Chicago
const ROOT = '/srv/a/quillfern';
const ME = { id: 1, agent: 'quill' };
const ev = (id, more = {}) => ({ id, state: 'start', ago: 0, kind: 'testing', folder: `${ROOT}/routes/live`, sub: false, ...more });
const send = (events, now = T, key = ME) => { signals.record(conn(), key, { machine: 'fernbox', events }, now); return store.flush(conn()); };
const wrote = (now, folder = null, key = ME) => send([{ kind: 'presence', ago: 0, folder }], now, key);
// A step from minute a to minute b after T
let count = 0;
const did = (a, b, more = {}, key = ME) => { const id = `d${count += 1}`; send([ev(id, more)], T + a * MIN, key); send([ev(id, { ...more, state: 'end' })], T + b * MIN, key); };
const rows = () => conn().prepare('SELECT * FROM work_signals ORDER BY id').all();
const messages = () => conn().prepare('SELECT * FROM work_presence ORDER BY at').all();
const restart = () => { signals.reset(); store.reset(); store.closeOpen(conn()); };
const slug = (title) => conn().prepare('SELECT id, slug FROM projects WHERE title = ?').get(title);
const all = { from: T - DAY, to: T + DAY };

beforeAll(() => {
    machines.create(conn(), { name: 'Fernbox', kind: 'device' }, 'seed');
    projects.create(conn(), { title: 'Quillfern Tools', status: 'active', locations: [{ host: 'Fernbox', path: ROOT }] }, 'seed');
    projects.create(conn(), { title: 'Inner Moss', status: 'active', locations: [{ host: 'Fernbox', path: '/srv/a/moss' }] }, 'seed');
});
beforeEach(() => {
    signals.reset();
    store.reset();
    conn().exec('DELETE FROM work_signals; DELETE FROM work_presence; DELETE FROM location_forgotten');
});
afterAll(() => db.close());

describe('writing', () => {
    test('a step is one row: the end joins its start, and a batch sent again adds nothing', () => {
        send([ev('a')]);
        expect(rows()).toMatchObject([{ agent: 'quill', kind: 'testing', project_id: slug('Quillfern Tools').id, folder: 'routes/live', start_at: T, end_at: null, ms: null, helper: 0 }]);
        send([ev('a')], T + 500);
        send([ev('a', { state: 'end' })], T + 2 * MIN);
        send([ev('a'), ev('a', { state: 'end' })], T + 3 * MIN);
        expect(rows()).toMatchObject([{ start_at: T, end_at: T + 2 * MIN, ms: 2 * MIN }]);
    });

    test('start and end in one batch, in either order; an end alone has an unknown length', () => {
        send([ev('a', { ago: 9000 }), ev('a', { state: 'end' }), ev('b', { state: 'end' }), ev('b', { ago: 5000 }), ev('c', { state: 'end', sub: true, by: 'x1' })]);
        expect(rows().map((r) => [r.ms, r.helper])).toEqual([[9000, 0], [5000, 0], [null, 1]]);
        expect(JSON.stringify(rows())).not.toContain('x1');
    });

    test('a restart closes what was open; its end still finds it, and a batch sent again does not double it', () => {
        send([ev('a'), ev('b')]);
        restart();
        expect(rows()).toMatchObject([{ end_at: T, ms: null }, { end_at: T, ms: null }]);
        send([ev('a', { state: 'end' }), ev('b')], T + MIN);
        expect(rows()).toMatchObject([{ start_at: T, end_at: T + MIN, ms: MIN }, { start_at: T, ms: null }]);
        restart();
        send([ev('a'), ev('a', { state: 'end' })], T + 2 * MIN);
        expect(rows()).toHaveLength(2);
        expect(rows()[0].ms).toBe(MIN);
    });

    test('other paths, unknown projects and texts are not written', () => {
        send([ev('a', { folder: '/home/someone/secret-plan' }), ev('b', { folder: `${ROOT}/../secret-plan` }), ev('c', { text: 'secret-plan', kind: 'reading' }), ev('d', { kind: 'secret-plan' }),
            { kind: 'presence', ago: 0, folder: '/home/secret-plan', text: 'secret-plan', sender: 'secret-plan' }]);
        expect(rows().map((r) => [r.project_id === null, r.folder])).toEqual([[true, null], [true, null], [false, 'routes/live']]);
        expect(JSON.stringify([rows(), messages()])).not.toContain('secret-plan');
    });

    test('a deleted project takes its folder along', () => {
        const p = projects.create(conn(), { title: 'Short Lived', status: 'active', locations: [{ host: 'Fernbox', path: '/srv/a/short' }] }, 'seed');
        send([ev('a', { folder: '/srv/a/short/src' })]);
        expect(rows()[0].folder).toBe('src');
        conn().prepare('DELETE FROM projects WHERE slug = ?').run(p.slug || 'short-lived');
        expect(rows()[0]).toMatchObject({ project_id: null, folder: null });
    });

    test('presence: one a minute for each agent, with the project when one of them has it', () => {
        wrote(T); wrote(T + 1000, ROOT); wrote(T + 2000); wrote(T + MIN); wrote(T, null, { id: 2, agent: 'moss' });
        expect(messages().map((m) => [m.agent, m.at, m.project_id])).toEqual([['quill', T, slug('Quillfern Tools').id], ['moss', T, null], ['quill', T + MIN, null]]);
        expect(signals.agents(T)).toEqual([]); // no live screen sees it
        send([{ kind: 'presence', ago: -5 }, { kind: 'presence' }], T + 5 * MIN);
        expect(messages()).toHaveLength(3);
    });

    test('a failure is logged by its code only, tried again and then given up', () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        const broken = { transaction: () => () => { throw Object.assign(new Error('routes/live'), { code: 'SQLITE_FULL' }); } };
        signals.record(conn(), ME, { machine: 'fernbox', events: [ev('a')] }, T);
        expect([store.flush(broken), store.flush(broken), store.flush(broken)]).toEqual([false, false, true]);
        expect(log.mock.calls).toEqual(Array(3).fill(['work signals not saved:', 'SQLITE_FULL']));
        log.mockRestore();
        signals.record(conn(), ME, { machine: 'fernbox', events: [ev('b')] }, T);
        expect(store.flush(conn())).toBe(true);
        expect(rows()).toHaveLength(1);
    });
});

describe('removing', () => {
    test('kept for good unless signals.keep_days says otherwise', () => {
        did(0, 1); wrote(T);
        did(3 * 1440, 3 * 1440 + 1); wrote(T + 3 * DAY);
        expect(store.prune(conn(), T + 4 * DAY)).toBe(0);
        expect(rows().map((r) => r.ref === null)).toEqual([true, false]);
        settings.set(conn(), 'signals.keep_days', 2);
        expect(store.prune(conn(), T + 4 * DAY)).toBe(2);
        expect([rows().length, messages().length]).toEqual([1, 1]);
        expect(() => settings.set(conn(), 'signals.keep_days', -1)).toThrow();
        settings.set(conn(), 'signals.keep_days', null);
    });

    test('forget a time range: counted, removed, and an end that comes later does not bring it back', () => {
        const range = { from: '2026-11-10', to: '2026-11-10' };
        did(0, 1); did(1440, 1441); wrote(T); wrote(T + DAY);
        send([ev('open')], T + 10 * MIN);
        signals.record(conn(), ME, { machine: 'fernbox', events: [ev('waiting')] }, T + 11 * MIN); // not written yet
        expect(lifelog.forgetPreview(conn(), { ...range, source: 'glasses' }).counts).toMatchObject({ work_signals: 0, work_presence: 0 });
        expect(lifelog.forgetPreview(conn(), range).counts).toMatchObject({ work_signals: 3, work_presence: 1 });
        lifelog.forget(conn(), { ...range, source: 'glasses', confirm: true });
        expect(rows()).toHaveLength(4);
        expect(lifelog.forget(conn(), { ...range, confirm: true }).counts).toMatchObject({ work_signals: 3, work_presence: 1 });
        send([ev('open', { state: 'end' }), ev('late', { ago: MIN })], T + 12 * MIN);
        wrote(T + 12 * MIN);
        expect(rows().map((r) => r.start_at)).toEqual([T + DAY]);
        expect(messages().map((m) => m.at)).toEqual([T + DAY]);
    });
});

describe('reading', () => {
    test('totals: overlapping steps count once, helpers apart, agents added up', () => {
        did(0, 10); did(5, 12, { kind: 'reading' }); did(0, 8, { sub: true }); did(4, 9, { sub: true });
        did(0, 10, { folder: '/srv/a/moss' }, { id: 2, agent: 'moss' });
        send([ev('u', { state: 'end' })], T + 13 * MIN);
        const t = work.totals(conn(), all);
        expect(t.projects).toEqual([
            { project: { slug: slug('Quillfern Tools').slug, title: 'Quillfern Tools' }, ms: 12 * MIN, helper_ms: 9 * MIN, steps: 5, unknown: 1 },
            { project: { slug: slug('Inner Moss').slug, title: 'Inner Moss' }, ms: 10 * MIN, helper_ms: 0, steps: 1, unknown: 0 }]);
        expect(t.agents.map((a) => [a.agent, a.ms])).toEqual([['quill', 12 * MIN], ['moss', 10 * MIN]]);
        expect(t.kinds.map((k) => [k.kind, k.ms])).toEqual([['testing', 20 * MIN], ['reading', 7 * MIN]]);
        expect(t.days).toEqual([{ day: '2026-11-10', ms: 22 * MIN, helper_ms: 9 * MIN, steps: 6, unknown: 1 }]);
        expect(work.totals(conn(), { ...all, agent: 'moss' }).projects).toHaveLength(1);
        expect(work.totals(conn(), { ...all, project: slug('Inner Moss').slug }).agents.map((a) => a.agent)).toEqual(['moss']);
        expect(work.totals(conn(), { from: T + 2 * MIN, to: T + 6 * MIN }).agents[0]).toMatchObject({ ms: 4 * MIN, helper_ms: 4 * MIN });
    });

    test('totals: a step over midnight counts for both days', () => {
        did(12 * 60 - 5, 12 * 60 + 10);
        expect(work.totals(conn(), all).days.map((d) => [d.day, d.ms])).toEqual([['2026-11-10', 5 * MIN], ['2026-11-11', 10 * MIN]]);
    });

    test('stretches: a pause over 15 minutes ends one; each project and agent has its own', () => {
        did(0, 5); did(20, 25); did(41, 42); did(3, 4, { folder: '/srv/a/moss' }); did(3, 4, {}, { id: 2, agent: 'moss' });
        const s = work.stretches(conn(), all).map((x) => [x.agent, x.project.title, (x.start - T) / MIN, (x.end - T) / MIN, x.ms / MIN, x.steps]);
        expect(s).toEqual([['quill', 'Quillfern Tools', 0, 25, 10, 2], ['quill', 'Inner Moss', 3, 4, 1, 1], ['moss', 'Quillfern Tools', 3, 4, 1, 1], ['quill', 'Quillfern Tools', 41, 42, 1, 1]]);
        expect(work.stretches(conn(), { from: T + 10 * MIN, to: T + 12 * MIN })[0]).toMatchObject({ start: T, end: T + 25 * MIN }); // whole
    });

    test.each([
        ['during it', 5, true, 0.5], ['30 minutes before', -30, true, 0], ['20 minutes before', -20, true, 1], ['a long time before', -31, false, 0], ['after it', 11, false, 0],
    ])('present: a message %s', (_, at, present, share) => {
        wrote(T + at * MIN);
        did(0, 10);
        expect(work.stretches(conn(), all)).toMatchObject([{ present, share, named: false }]);
    });

    test('work without a message, or with one to another agent, is unattended; a message in the project is named', () => {
        did(0, 10); wrote(T + MIN, null, { id: 2, agent: 'moss' });
        expect(work.stretches(conn(), all)[0]).toMatchObject({ present: false, named: false, share: 0 });
        wrote(T + MIN, '/srv/a/moss');
        expect(work.stretches(conn(), all)[0]).toMatchObject({ present: true, named: false });
        wrote(T + 2 * MIN, ROOT);
        expect(work.stretches(conn(), all)[0]).toMatchObject({ present: true, named: true });
    });

    test('a long stretch says how much of it was near a message', () => {
        for (let m = 0; m < 120; m += 10) did(m, m + 10);
        wrote(T); wrote(T + 20 * MIN);
        expect(work.stretches(conn(), all)).toMatchObject([{ start: T, end: T + 120 * MIN, present: true, share: 0.42 }]);
    });
});
