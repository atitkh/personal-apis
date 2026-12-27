process.env.HUB_DB_FILE = ':memory:';

// Every record here is invented.
const db = require('../db');
const projects = require('../services/projects');
const tasks = require('../services/agentTasks');
const today = require('../services/today');

const ADMIN = { name: 'admin', admin: true };
let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

test('an empty hub gives empty parts, not errors', () => {
    const r = today.collect(conn);
    expect(r).toMatchObject({ trip: null, needs: [], due: [], latest: [], agents: { calls: [], working: [], tasks: { open: 0, claimed: 0, done: 0 } } });
    expect(r.work).toMatchObject({ total: 0, projects: [] });
    expect(r.work.days).toHaveLength(14);
});

test('work is counted by project and day, with the rest together', () => {
    const now = new Date();
    for (let i = 0; i < 6; i++) {
        const p = projects.create(conn, { title: `Project ${i}` }, 'admin');
        for (let n = 0; n <= 6 - i; n++) conn.prepare("INSERT INTO project_log (project_id, at, type, text, actor, created_at) VALUES (?, ?, 'shipped', 'It works. More words.', 'x', ?)").run(p.id, now.toISOString(), now.toISOString());
    }
    const r = today.collect(conn, { now });
    expect(r.work.projects.map((p) => p.n)).toEqual([7, 6, 5, 4]);
    expect(r.work.values[13]).toEqual([7, 6, 5, 4, 5]);
    expect(r.latest[0].text).toBe('It works.');
});

test('a pull request to merge and a proposed task both wait for him', () => {
    const id = tasks.create(conn, { title: 'Index the notes' }, ADMIN).id;
    tasks.claim(conn, id, { name: 'builder' });
    tasks.done(conn, id, { text: 'done', result_branch: 'b' }, { name: 'builder' });
    conn.prepare("INSERT INTO task_prs (task_id, repo, number, url, state, head, checked_at) VALUES (?, 'sam/notes', 5, 'https://git.example.test/sam/notes/pulls/5', 'open', 'b', 'x')").run(id);
    tasks.create(conn, { title: 'Tidy the logs' }, { name: 'builder' });
    const { needs } = today.collect(conn);
    expect(needs[0]).toMatchObject({ text: 'PR #5: Index the notes', detail: 'Not reviewed yet', url: 'https://git.example.test/sam/notes/pulls/5' });
    expect(needs.map((n) => n.id)).toContain('agent_tasks:proposed');
});
