process.env.HUB_DB_FILE = ':memory:';

// What agents worked on in a day. Every name in this file is invented.
const db = require('../db');
const agentDay = require('../services/agentDay');
const projects = require('../services/projects');

const conn = () => db.get();
const MIN = 60000;
const NOON = Date.parse('2026-11-10T18:00:00Z');
const id = (title) => conn().prepare('SELECT id FROM projects WHERE title = ?').get(title).id;
const step = (agent, title, from, to, kind) => conn().prepare('INSERT INTO work_signals (agent, kind, project_id, start_at, end_at, ms) VALUES (?, ?, ?, ?, ?, ?)')
    .run(agent, kind, id(title), NOON + from * MIN, NOON + to * MIN, (to - from) * MIN);

test('time with Atit and alone, changes of an agent without signals, finished tasks only for who may see them', () => {
    const c = conn();
    for (const title of ['Quillfern Tools', 'Inner Moss']) projects.create(c, { title, status: 'active' }, 'seed');
    for (const key of ['quill', 'moth']) c.prepare('INSERT INTO live_agents (key_name, colour) VALUES (?, 0)').run(key);
    step('quill', 'Quillfern Tools', 0, 60, 'testing');
    step('quill', 'Quillfern Tools', 10, 20, 'editing');
    step('quill', 'Inner Moss', 100, 110, 'editing');
    step('quill', 'Inner Moss', 24 * 60, 24 * 60 + 30, 'editing'); // the next day
    c.prepare('INSERT INTO work_presence (agent, project_id, at) VALUES (?, ?, ?)').run('quill', null, NOON - 10 * MIN);
    c.prepare('INSERT INTO work_presence (agent, project_id, at) VALUES (?, ?, ?)').run('quill', id('Quillfern Tools'), NOON + 100 * MIN);
    const at = new Date(NOON).toISOString();
    const logged = c.prepare('INSERT INTO audit_log (at, actor, action, detail) VALUES (?, ?, ?, ?)');
    logged.run(at, 'moth', 'project_logged', JSON.stringify({ slug: 'inner-moss', key_id: 1 }));
    logged.run(at, 'admin', 'project_logged', JSON.stringify({ slug: 'inner-moss' }));
    const task = Number(c.prepare(`INSERT INTO agent_tasks (title, project_id, status, created_by, created_at, updated_at) VALUES ('Sweep the shed', ?, 'done', 'moth', ?, ?)`).run(id('Inner Moss'), at, at).lastInsertRowid);
    c.prepare("INSERT INTO agent_task_log (task_id, at, actor, status) VALUES (?, ?, 'moth', 'done')").run(task, at);

    const got = agentDay.forDay(c, '2026-11-10', { tasks: true });
    expect(got).toEqual([
        { agent: 'Quill', project: { slug: 'quillfern-tools', title: 'Quillfern Tools' }, minutes: 60, with_atit_minutes: 20, kinds: ['testing', 'editing'], changes: 0, tasks_finished: 0 },
        { agent: 'Quill', project: { slug: 'inner-moss', title: 'Inner Moss' }, minutes: 10, with_atit_minutes: 0, kinds: ['editing'], changes: 0, tasks_finished: 0 },
        { agent: 'Moth', project: { slug: 'inner-moss', title: 'Inner Moss' }, minutes: null, with_atit_minutes: null, kinds: [], changes: 1, tasks_finished: 1, tasks: ['Sweep the shed'] },
    ]);
    expect(JSON.stringify(agentDay.forDay(c, '2026-11-10'))).not.toContain('Sweep');
    db.close();
});
