process.env.HUB_DB_FILE = ':memory:';

// The Agents pages: who works on what. Every name in this file is invented.
const db = require('../db');
const board = require('../services/agentsBoard');
const projects = require('../services/projects');

const conn = () => db.get();
const MIN = 60000;
const NOON = Date.parse('2026-11-10T18:00:00Z'); // a Tuesday, noon in Chicago
const NOW = NOON + 10 * 60 * MIN;
const id = (title) => conn().prepare('SELECT id FROM projects WHERE title = ?').get(title)?.id ?? null;
const step = (agent, title, from, to, kind, helper = 0, folder = null) => conn().prepare('INSERT INTO work_signals (agent, kind, project_id, start_at, end_at, ms, helper, folder) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(agent, kind, id(title), NOON + from * MIN, NOON + to * MIN, (to - from) * MIN, helper, folder);
const FERN = { slug: 'quillfern-tools', title: 'Quillfern Tools' };
const MOSS = { slug: 'inner-moss', title: 'Inner Moss' };
const of = (r, key) => r.agents.find((a) => a.key === key);

beforeAll(() => {
    const c = conn();
    for (const { title } of [FERN, MOSS]) projects.create(c, { title, status: 'active' }, 'seed');
    c.prepare('INSERT INTO live_agents (key_name, colour, shown) VALUES (?, 0, 1), (?, 1, 0)').run('quill', 'moth');
    step('quill', FERN.title, 0, 60, 'testing', 0, 'services/lib');
    step('quill', FERN.title, 10, 30, 'searching', 1, 'docs');
    step('quill', MOSS.title, 100, 110, 'editing');
    step('quill', MOSS.title, 11 * 60, 13 * 60, 'running'); // over midnight
    const wrote = c.prepare('INSERT INTO work_presence (agent, project_id, at) VALUES (?, ?, ?)');
    wrote.run('quill', null, NOON - 10 * MIN);
    wrote.run('quill', id(FERN.title), NOON + 95 * MIN); // about the other project
    const at = new Date(NOON).toISOString();
    c.prepare('INSERT INTO audit_log (at, actor, action, detail) VALUES (?, ?, ?, ?)').run(at, 'moth', 'project_logged', JSON.stringify({ slug: MOSS.slug, key_id: 1 }));
    const task = Number(c.prepare("INSERT INTO agent_tasks (title, project_id, status, created_by, created_at, updated_at) VALUES ('Sweep the shed', ?, 'done', 'moth', ?, ?)").run(id(MOSS.title), at, at).lastInsertRowid);
    c.prepare("INSERT INTO agent_task_log (task_id, at, actor, status) VALUES (?, ?, 'moth', 'done')").run(task, at);
});
afterAll(() => db.close());

test('a day: minutes, lanes and kinds; an agent without signals has points and no minutes', () => {
    const r = board.all(conn(), { span: 'day', date: '2026-11-10' }, NOW);
    expect(r.range).toMatchObject({ first: '2026-11-10', last: '2026-11-10', previous: '2026-11-09', next: null, start: NOON - 720 * MIN, end: NOON + 720 * MIN });
    expect(r.signals_since).toBe(NOON);
    const quill = of(r, 'quill');
    expect(quill).toMatchObject({ measured: true, shown: true, minutes: 130, with_atit_minutes: 20, helper_minutes: 20, changes: 0 });
    expect(quill.lane.stretches).toEqual([
        { start: NOON, end: NOON + 60 * MIN, project: FERN, with_atit: [{ start: NOON, end: NOON + 20 * MIN }] },
        { start: NOON + 100 * MIN, end: NOON + 110 * MIN, project: MOSS, with_atit: [] },
        { start: NOON + 660 * MIN, end: NOON + 720 * MIN, project: MOSS, with_atit: [] },
    ]);
    expect(quill.lane.wrote).toEqual([{ at: NOON - 10 * MIN, project: null }, { at: NOON + 95 * MIN, project: FERN }]);
    const moth = of(r, 'moth');
    expect(moth).toMatchObject({ measured: false, shown: false, minutes: null, with_atit_minutes: null, helper_minutes: null, changes: 1, tasks_finished: 1 });
    expect(moth.lane).toMatchObject({ stretches: [], points: [{ at: NOON, project: MOSS, change: true }] });
    expect(r.projects).toEqual([
        { project: MOSS, minutes: 70, with_atit_minutes: 0, changes: 1, tasks_finished: 1 },
        { project: FERN, minutes: 60, with_atit_minutes: 20, changes: 0, tasks_finished: 0 },
    ]);
    // Searching beside the tests takes half of its 20 minutes from them
    expect(Object.fromEntries(r.kinds.map((k) => [k.kind, k.minutes]))).toEqual({ building: 0, reading: 10, testing: 50, editing: 10, deploying: 0, other: 60 });
});

test('one agent: a week by day, folders and tasks; months, and what is not asked right', () => {
    const c = conn();
    const later = NOW + 24 * 60 * MIN;
    const r = board.one(c, 'quill', { span: 'week', date: '2026-11-11' }, later);
    expect(r.range).toMatchObject({ first: '2026-11-09', last: '2026-11-15', previous: '2026-11-02', next: null });
    expect(r.days.map((d) => d.minutes)).toEqual([null, 130, 60, null, null, null, null]); // before the signals, and still to come
    expect(r.agent.minutes).toBe(190);
    expect(r.projects.map((p) => [p.project.slug, p.minutes, p.folders])).toEqual([['inner-moss', 130, []], ['quillfern-tools', 60, ['services', 'docs']]]);
    const moth = board.one(c, 'moth', { span: 'month', date: '2026-11-30' }, later);
    expect(moth.range).toMatchObject({ first: '2026-11-01', last: '2026-11-30', previous: '2026-10-01', next: null });
    expect(moth.projects[0]).toMatchObject({ minutes: null, finished: [{ title: 'Sweep the shed' }], pull_requests: 0 });
    expect(moth.tasks).toMatchObject([{ title: 'Sweep the shed', state: 'finished', project: MOSS }]);
    expect(moth.kinds).toBeNull();
    expect(of(board.all(c, { span: 'month', date: '2026-10-05' }, later), 'quill').minutes).toBeNull();
    expect(() => board.one(c, 'nobody', {}, later)).toThrow('no such agent');
    expect(() => board.all(c, { span: 'year' }, later)).toThrow('span');
    expect(() => board.all(c, { date: '2026-02-30' }, later)).toThrow('date');
});
