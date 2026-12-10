// The project activity feed (services/projectsActivity.js): record versions, log, cached Gitea commits and agent task changes.
const KEY = 'project-activity-test-admin-key-0123456789';
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const db = require('../db');
const projects = require('../services/projects');
const feedMod = require('../services/projectsActivity');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
let agent;
let pid;
const conn = () => db.get();

beforeAll(async () => {
    const made = projects.create(conn(), { title: 'Demo project', slug: 'demo-project' }, 'seed');
    pid = made.id;
    const d = conn();
    projects.update(d, 'demo-project', { summary: 'Edited once' }, 'tester');
    projects.logAdd(d, 'demo-project', { type: 'decision', text: 'x'.repeat(600) }, 'tester');
    const commits = [
        { sha: 'abc1234def', message: 'Fix the thing\n\nlong body', author: 'dev', at: '2026-11-01T10:00:00Z' },
        { sha: 'fff9999aaa', message: 'Newer commit', author: 'dev', at: '2026-12-01T10:00:00Z' },
    ];
    d.prepare('INSERT INTO project_repo_activity (project_id, repo_full_name, fetched_at, recent_commits) VALUES (?, ?, ?, ?)')
        .run(pid, 'owner/repo', '2026-12-01T11:00:00Z', JSON.stringify(commits));
    d.prepare(`INSERT INTO agent_tasks (title, brief, project_id, status, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run('Secret-free task title that is quite long and goes past eighty characters for sure ok', 'PRIVATE BRIEF', pid, 'open', 'admin', '2026-12-02T09:00:00Z', '2026-12-02T09:00:00Z');
    const taskId = d.prepare('SELECT id FROM agent_tasks WHERE project_id = ?').get(pid).id;
    d.prepare('INSERT INTO agent_task_log (task_id, at, actor, status, text) VALUES (?, ?, ?, ?, ?)')
        .run(taskId, '2026-12-02T09:00:00Z', 'admin', 'open', 'PRIVATE NOTE');
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});

test('needs a session', async () => {
    await request(app).get('/admin/api/projects/demo-project/activity').expect(401);
});

test('merges record, log, commits and tasks newest first; clips log and task titles; no brief or note text', async () => {
    const r = (await agent.get('/admin/api/projects/demo-project/activity').set(H).expect(200)).body;
    expect(r.slug).toBe('demo-project');
    expect(new Set(r.entries.map((e) => e.kind))).toEqual(new Set(['record', 'log', 'commit', 'task']));
    const times = r.entries.map((e) => Date.parse(e.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const log = r.entries.find((e) => e.kind === 'log');
    expect(log.text.length).toBeLessThanOrEqual(501);
    const task = r.entries.find((e) => e.kind === 'task');
    expect(task.text.length).toBeLessThanOrEqual(80);
    expect(task.status).toBe('open');
    const blob = JSON.stringify(r);
    expect(blob).not.toContain('PRIVATE BRIEF');
    expect(blob).not.toContain('PRIVATE NOTE');
    const commit = r.entries.find((e) => e.kind === 'commit' && e.sha === 'fff9999aaa');
    expect(commit).toMatchObject({ short: 'fff9999', repo: 'owner/repo', text: 'Newer commit', actor: 'dev' });
    expect(r.counts.commit).toBe(2);
    expect(r.warnings).toBeUndefined();
});

test('limit is capped at 200 and applies to the merged list', async () => {
    const r = (await agent.get('/admin/api/projects/demo-project/activity?limit=2').set(H).expect(200)).body;
    expect(r.entries.length).toBe(2);
    const big = feedMod.feed(conn(), 'demo-project', { limit: 5000 });
    expect(big.entries.length).toBeLessThanOrEqual(200);
    expect(feedMod.LIMIT_MAX).toBe(200);
});

test('a source that fails leaves a warning and the others still show', async () => {
    const d = conn();
    const broken = Object.create(d);
    broken.prepare = (sql) => {
        if (/project_repo_activity/.test(sql)) throw new Error('cache unreadable');
        return d.prepare(sql);
    };
    const r = feedMod.feed(broken, 'demo-project', {});
    expect(r.warnings).toEqual(['Gitea commits is unavailable: cache unreadable']);
    expect(r.entries.some((e) => e.kind === 'record')).toBe(true);
    expect(r.entries.some((e) => e.kind === 'task')).toBe(true);
});

test('unknown project is a 404', async () => {
    await agent.get('/admin/api/projects/nope-nope/activity').set(H).expect(404);
});

describe('since: only what changed after a time', () => {
    test('a time in the future returns nothing; a time before the first change returns everything; a bad time is refused', () => {
        const d = conn();
        const all = feedMod.feed(d, 'demo-project', { limit: 200 }).entries;
        expect(all.length).toBeGreaterThan(0);
        expect(feedMod.feed(d, 'demo-project', { since: '2999-01-01T00:00:00Z' }).entries).toEqual([]);
        expect(feedMod.feed(d, 'demo-project', { since: '2000-01-01T00:00:00Z' }).entries.length).toBe(all.length);
        expect(() => feedMod.feed(d, 'demo-project', { since: 'last tuesday' })).toThrow(/ISO time/);
    });
    test('the filter keeps only entries newer than the time and never shows the brief', () => {
        const d = conn();
        const mid = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        const recent = feedMod.feed(d, 'demo-project', { since: mid });
        for (const e of recent.entries) expect(Date.parse(e.at)).toBeGreaterThan(Date.parse(mid));
        expect(JSON.stringify(recent)).not.toContain('PRIVATE BRIEF');
    });
});
