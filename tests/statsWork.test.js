process.env.HUB_DB_FILE = ':memory:';

// Every project and log entry here is invented.
const db = require('../db');
const projects = require('../services/projects');
const stats = require('../services/stats');

const NOW = new Date('2027-03-31T17:00:00Z');
let conn;
const log = (id, at, type) => conn.prepare("INSERT INTO project_log (project_id, at, type, text, actor, created_at) VALUES (?, ?, ?, 'x', 'x', ?)").run(id, at, type, at);
const work = (range) => stats.collect(conn, { range, now: NOW, only: ['work'] }).sections.work;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

test('counts the range and compares only with a whole period before it', () => {
    const a = projects.create(conn, { title: 'Alpha' }, 'admin').id;
    const b = projects.create(conn, { title: 'Beta' }, 'admin').id;
    log(a, '2027-03-31T12:00:00Z', 'shipped');
    log(a, '2027-03-31T13:00:00Z', 'decision');
    log(b, '2027-03-02T12:00:00Z', 'shipped'); // the first day of the 30
    log(b, '2027-03-01T12:00:00Z', 'shipped'); // the day before it
    expect(work('30')).toMatchObject({ count: { shipped: 2, decision: 1, blocker: 0, entries: 3, projects: 2 }, previous: null });
    log(b, '2027-01-20T12:00:00Z', 'blocker');
    const w = work('30');
    expect(w.previous).toEqual({ shipped: 1, decision: 0, blocker: 0, entries: 1, projects: 1 });
    expect(w.grid.labels).toHaveLength(30);
    expect(w.grid.projects.map((p) => [p.title, p.total, p.values[29], p.values[0]])).toEqual([['Alpha', 2, 2, 0], ['Beta', 1, 0, 1]]);
    expect(w.by_type.series.find((s) => s.name === 'shipped').values.reduce((x, y) => x + y)).toBe(3); // the first week whole, so with the day before
    expect(work('all').previous).toBeNull();
});

test('all time keeps an entry from the evening before, and the first week is drawn whole', () => {
    const a = projects.create(conn, { title: 'Alpha' }, 'admin').id;
    log(a, '2027-03-01T03:00:00Z', 'shipped'); // still February 28 at home
    expect(work('all').count.entries).toBe(1);
    log(a, '2027-02-24T18:00:00Z', 'shipped');
    const w = work('30'); // from March 2, a Tuesday
    expect(w.count.shipped).toBe(0);
    log(a, '2027-03-01T18:00:00Z', 'shipped'); // the Monday of that week
    expect(work('30').by_type.labels[0]).toBe('2027-03-01');
    expect(work('30').by_type.series[0].values[0]).toBe(1);
    expect(work('30').count.shipped).toBe(0);
});

test('an empty hub has nothing to show, without errors', () => {
    expect(work('90')).toMatchObject({ count: { entries: 0 }, previous: null, tasks_done: 0, grid: { projects: [], more: 0 } });
});
