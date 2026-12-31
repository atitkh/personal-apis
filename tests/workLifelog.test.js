process.env.HUB_DB_FILE = ':memory:';

// Work Atit was part of in the lifelog. Every name in this file is invented.
const db = require('../db');
const lifelog = require('../services/lifelog');
const projects = require('../services/projects');
const settings = require('../services/settings');
const workLifelog = require('../services/workLifelog');

const conn = () => db.get();
const MIN = 60000;
const HOUR = 60 * MIN;
const NOW = Date.now();
const T = Math.floor((NOW - 26 * HOUR) / MIN) * MIN;
const id = (title) => (title ? conn().prepare('SELECT id FROM projects WHERE title = ?').get(title).id : null);
const FERN = 'Quillfern Tools';
const MOSS = 'Inner Moss';
// Steps of five minutes, one after the other, from minute a to minute b after T; b null: still going on
const did = (a, b, { agent = 'quill', title = FERN, kind = 'testing' } = {}) => {
    const add = conn().prepare('INSERT INTO work_signals (agent, kind, project_id, start_at, end_at, ms) VALUES (?, ?, ?, ?, ?, ?)');
    if (b === null) add.run(agent, kind, id(title), T + a * MIN, null, null);
    else for (let m = a; m < b; m += 5) add.run(agent, kind, id(title), T + m * MIN, T + Math.min(m + 5, b) * MIN, Math.min(5, b - m) * MIN);
};
const wrote = (m, { agent = 'quill', title = null } = {}) => conn().prepare('INSERT INTO work_presence (agent, project_id, at) VALUES (?, ?, ?)').run(agent, id(title), T + m * MIN);
// A task that an agent finished at minute m
const task = (title, m, { agent = 'quill', project = FERN } = {}) => {
    const at = new Date(T + m * MIN).toISOString();
    const t = Number(conn().prepare(`INSERT INTO agent_tasks (title, project_id, status, created_by, created_at, updated_at) VALUES (?, ?, 'done', 'seed', ?, ?)`).run(title, id(project), at, at).lastInsertRowid);
    conn().prepare("INSERT INTO agent_task_log (task_id, at, actor, status) VALUES (?, ?, ?, 'done')").run(t, at, agent);
    return t;
};
const linked = (episode) => conn().prepare("SELECT from_id FROM links WHERE from_domain = 'agent_tasks' AND to_id = ? ORDER BY id").all(String(episode)).map((l) => Number(l.from_id));
const times = () => active().map(([, a, b]) => [a, b]);
const dates = () => [...new Set(all().map((e) => e.local_date))]; // the run can cross midnight
const line = () => dates().flatMap((d) => workLifelog.forDay(conn(), d)).reduce((n, w) => ({ minutes: n.minutes + w.minutes, sessions: n.sessions + w.sessions }), { minutes: 0, sessions: 0 });
// One entry over minutes a to b, as the longer pauses of before gave it
const old = (a, b) => {
    const start = T + a * MIN;
    const key = `quillfern-tools ${new Date(start).toISOString().slice(0, 16)}Z`;
    const e = lifelog.createEpisode(conn(), { kind: 'work', title: 'Worked on Quillfern Tools with Quill', start_at: new Date(start).toISOString(), end_at: new Date(T + b * MIN).toISOString(), source: 'derived', detail: `Auto: work (${key}). 1 hour.` }, 'work');
    conn().prepare('INSERT INTO work_episodes VALUES (?, ?, ?, ?, ?)').run(key, e.id, 'quillfern-tools', start, T + b * MIN);
    return e.id;
};
const run = (m = 24 * 60) => workLifelog.run(conn(), T + m * MIN);
const all = () => conn().prepare('SELECT * FROM lifelog_episodes ORDER BY start_at, id').all();
const active = () => all().filter((e) => e.status === 'active').map((e) => [e.title, (Date.parse(e.start_at) - T) / MIN, (Date.parse(e.end_at) - T) / MIN]);

beforeAll(() => {
    for (const title of [FERN, MOSS]) projects.create(conn(), { title, status: 'active' }, 'seed');
});
beforeEach(() => {
    workLifelog.reset();
    conn().exec('DELETE FROM work_signals; DELETE FROM work_presence; DELETE FROM work_episodes; DELETE FROM lifelog_episodes; DELETE FROM links; DELETE FROM agent_tasks; DELETE FROM location_forgotten');
    settings.set(conn(), 'lifelog_from_work', null);
    settings.set(conn(), 'signals.keep_days', null);
});
afterAll(() => db.close());

test('a long run after one message gives its first half hour, linked to the project; work alone gives nothing', () => {
    wrote(-10);
    did(0, 300);
    did(0, 60, { agent: 'moth', title: MOSS });
    expect(run()).toMatchObject({ created: 1 });
    expect(active()).toEqual([['Worked on Quillfern Tools with Quill', 0, 20]]);
    const [e] = all();
    expect(e).toMatchObject({ kind: 'work', source: 'derived' });
    expect(e.detail).toMatch(/^Auto: work \(quillfern-tools \S+Z\)\. 20 minutes, mostly testing\.$/);
    expect(conn().prepare('SELECT from_domain, from_id, to_id, rel FROM links').all()).toEqual([{ from_domain: 'projects', from_id: 'quillfern-tools', to_id: String(e.id), rel: 'during' }]);
    expect(run()).toBeNull(); // nothing new
});

test('a message about another project does not count; short work gives nothing', () => {
    wrote(0, { title: MOSS });
    did(0, 40);
    wrote(100, { agent: 'moth' });
    did(100, 104, { agent: 'moth' });
    run();
    expect(all()).toEqual([]);
});

test('pauses up to 15 minutes and several agents are one block, longer pauses are two', () => {
    wrote(0, { title: FERN });
    did(0, 10);
    wrote(20, { agent: 'moth' });
    did(25, 40, { agent: 'moth' });
    wrote(56);
    did(56, 66);
    run();
    expect(active()).toEqual([['Worked on Quillfern Tools with Moth and Quill', 0, 40], ['Worked on Quillfern Tools with Quill', 56, 66]]);
});

test('a long session is cut into blocks of at most five hours, without a hole and without a double', () => {
    for (let m = 0; m < 700; m += 20) wrote(m);
    did(0, 700);
    run();
    const got = active().map(([, a, b]) => [a, b]);
    expect(got.length).toBe(3);
    expect(got[0][0]).toBe(0);
    expect(got[2][1]).toBe(700);
    got.forEach(([a, b], i) => { expect(b - a).toBeLessThanOrEqual(300); if (i) expect(a).toBe(got[i - 1][1]); });
    workLifelog.reset();
    expect(run()).toMatchObject({ created: 0, changed: 0, cancelled: 0 });
});

test('filed once it is over, not while a step is open; one that grows later stays the same episode', () => {
    wrote(0);
    did(0, 10);
    expect(run(20)).toMatchObject({ created: 0, waiting: 1 });
    expect(run(26)).toMatchObject({ created: 1 });
    did(10, null);
    expect(run(27)).toMatchObject({ waiting: 1, cancelled: 0 });
    conn().prepare('UPDATE work_signals SET end_at = ?, ms = ? WHERE end_at IS NULL').run(T + 25 * MIN, 15 * MIN);
    expect(run(80)).toMatchObject({ created: 0, changed: 1 });
    expect(active()).toEqual([['Worked on Quillfern Tools with Quill', 0, 25]]);
});

test('deleted stays deleted and edited stays as it is, also when the block now begins earlier', () => {
    wrote(0);
    did(5, 15);
    wrote(100, { agent: 'moth' });
    did(105, 115, { agent: 'moth', title: MOSS });
    run();
    const [a, b] = all();
    lifelog.removeEpisode(conn(), a.id, { confirm: true });
    lifelog.updateEpisode(conn(), b.id, { title: 'Mine' }, 'admin');
    did(0, 5);
    did(100, 105, { agent: 'moth', title: MOSS });
    run();
    expect(active()).toEqual([['Mine', 105, 115]]);
});

test('a day the nightly job has for that project gets nothing for it, another project does', () => {
    const at = new Date(T).toISOString();
    lifelog.createEpisode(conn(), { kind: 'work', title: `Working on ${FERN}`, start_at: at, end_at: at, source: 'derived', detail: 'Auto: 4 messages.' }, 'nightly');
    wrote(0);
    did(0, 20);
    did(0, 20, { title: MOSS });
    run();
    expect(active().map(([title]) => title).sort()).toEqual(['Worked on Inner Moss with Quill', 'Working on Quillfern Tools']);
});

test('off files nothing; signals removed for their age take no episode with them', () => {
    wrote(0);
    did(0, 20);
    settings.set(conn(), 'lifelog_from_work', 'off');
    run();
    expect(all()).toEqual([]);
    settings.set(conn(), 'lifelog_from_work', 'write');
    run();
    expect(active()).toHaveLength(1);
    settings.set(conn(), 'signals.keep_days', 1);
    conn().exec('DELETE FROM work_signals');
    run(25 * 60);
    expect(active()).toHaveLength(1);
});

test('forgetting a range takes the keys inside it, and cuts an episode that reaches into it', () => {
    wrote(0);
    did(0, 25);
    wrote(80);
    did(80, 100);
    run();
    lifelog.forget(conn(), { from: new Date(T + 15 * MIN).toISOString(), to: new Date(T + 110 * MIN).toISOString(), confirm: true });
    expect(active().map(([, a, b]) => [a, b])).toEqual([[0, 10]]);
    expect(conn().prepare('SELECT COUNT(*) AS n FROM work_episodes').get().n).toBe(1);
    workLifelog.reset();
    expect(run()).toMatchObject({ created: 0 });
});

test('five breaks are six sessions, and a save alone neither makes nor stretches one', () => {
    const sessions = [[0, 20], [51, 66], [117, 146], [182, 216], [396, 443], [463, 480]];
    for (const [a, b] of sessions) { wrote(a); wrote(a + 25); did(a, b); }
    wrote(300);
    for (const m of [300, 90]) conn().prepare('INSERT INTO work_signals (agent, kind, project_id, start_at, end_at, ms) VALUES (?, ?, ?, ?, ?, NULL)').run('quill', 'editing', id(FERN), T + m * MIN, T + m * MIN);
    run();
    expect(times()).toEqual(sessions);
    expect(line()).toEqual({ minutes: 162, sessions: 6 });
    expect(workLifelog.forDay(conn(), dates()[0])[0].project).toEqual({ slug: 'quillfern-tools', title: FERN });
});

test('a long entry of before becomes its sessions, without doubles', () => {
    for (const m of [0, 50, 100]) { wrote(m); did(m, m + 20); }
    const e = old(0, 120);
    expect(run()).toMatchObject({ created: 2, changed: 1, cancelled: 0 });
    expect(times()).toEqual([[0, 20], [50, 70], [100, 120]]);
    expect(all()[0].id).toBe(e);
    workLifelog.reset();
    expect(run()).toMatchObject({ created: 0, changed: 0, cancelled: 0 });
});

test('one that begins at another minute is cancelled for its sessions; one from before the range stays, alone', () => {
    for (const m of [10, 60]) { wrote(m); did(m, m + 20); }
    old(0, 80);
    expect(run()).toMatchObject({ created: 2, cancelled: 1 });
    expect(times()).toEqual([[10, 30], [60, 80]]);
    conn().exec('DELETE FROM work_episodes; DELETE FROM lifelog_episodes');
    old(0, 80);
    workLifelog.write(conn(), T + 5 * MIN, T + 24 * HOUR, T + 24 * HOUR);
    expect(times()).toEqual([[0, 80]]);
});

test('a long entry he edited stays whole, a deleted one stays away, with all the sessions in them; later ones are filed', () => {
    for (const m of [0, 50, 200, 250, 400]) { wrote(m); did(m, m + 20); }
    const [a, b] = [old(0, 70), old(200, 270)];
    lifelog.updateEpisode(conn(), a, { detail: 'Mine' }, 'admin');
    lifelog.removeEpisode(conn(), b, { confirm: true });
    run();
    expect(times()).toEqual([[0, 70], [400, 420]]);
    expect(line()).toEqual({ minutes: 80, sessions: 2 });
});

test('a finished task belongs to its session or the one before, also when it comes later; the tool gives its title only with agent tasks', () => {
    for (const m of [0, 60]) { wrote(m); did(m, m + 20); }
    const inside = task('Oil the gate', 10);
    task('By another', 10, { agent: 'moth' });
    task('Elsewhere', 10, { project: MOSS });
    task('Too late', 141);
    run();
    const [a, b] = all();
    expect(linked(a.id)).toEqual([inside]);
    expect(a.detail).toMatch(/ 1 task finished\.$/);
    expect(b.detail).not.toMatch(/finished/);
    const between = task('Paint the fence', 40);
    const after = task('Sweep the shed', 139);
    expect(run()).toMatchObject({ created: 0, changed: 2 });
    expect([linked(a.id), linked(b.id)]).toEqual([[inside, between], [after]]);
    expect(workLifelog.finishedOn(conn(), a.local_date)).toContainEqual({ episode_id: a.id, id: between, title: 'Paint the fence' });

    const [from, to] = [Date.parse(a.start_at), Date.parse(b.start_at)];
    expect(workLifelog.forSpan(conn(), from, to + 1)).toEqual([expect.objectContaining(line())]);
    expect(workLifelog.forSpan(conn(), from, to)[0].sessions).toBe(1); // b began at the end, which is not in it

    const tool = require('../services/mcp/domains/lifelog');
    const day = (scopes) => JSON.stringify(dates().map((date) => tool.run('day', { date }, { db: conn(), key: { name: 'quill', scopes } })));
    expect(day(['lifelog:read'])).toMatch(/"sessions":/);
    expect(day(['lifelog:read'])).not.toMatch(/Oil the gate|Paint the fence|Sweep the shed/);

    conn().prepare("UPDATE agent_tasks SET status = 'claimed' WHERE id = ?").run(between);
    run();
    expect(linked(a.id)).toEqual([inside]);
});
