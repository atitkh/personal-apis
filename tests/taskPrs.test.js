process.env.HUB_DB_FILE = ':memory:';

// Every task, repo and pull request here is invented. Gitea is a fake fetch.
const db = require('../db');
const tasks = require('../services/agentTasks');
const taskPrs = require('../services/taskPrs');
const settings = require('../services/settings');

const ADMIN = { name: 'admin', admin: true };
const BUILDER = { name: 'builder', admin: false };
const OTHER = { name: 'scout', admin: false };
const NOW = new Date('2026-12-10T12:00:00.000Z');
const T0 = '2026-12-10T08:00:00.000Z';
const env = { GITEA_ACCESS_TOKEN: 'invented-token' };

let conn;
let project;
let pulls;
let reviews;
let calls;
const fetch = async (url) => {
    calls.push(String(url));
    const path = new URL(url).pathname.replace('/api/v1/repos/sam/notes', '');
    const one = /^\/pulls\/(\d+)(\/reviews)?$/.exec(path);
    const body = !one ? pulls : one[2] ? reviews : { ...pulls.find((p) => p.number === Number(one[1])), additions: 10, deletions: 2 };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
};
const pr = (over = {}) => ({ number: 5, title: 'Index the notes', state: 'open', merged: false, created_at: '2026-12-10T09:00:00Z', head: { ref: 'index-notes', label: 'index-notes' }, base: { ref: 'master' }, ...over });
const sync = () => taskPrs.sync(conn, { fetch, env, now: NOW });
const finished = (branch = 'index-notes') => {
    const id = tasks.create(conn, { title: 'Index the notes', project_id: project }, ADMIN, { now: T0 }).id;
    tasks.claim(conn, id, BUILDER, { now: T0 });
    tasks.done(conn, id, { text: 'done', result_branch: branch }, BUILDER, { now: T0 });
    return id;
};

beforeEach(() => {
    conn = db.open(':memory:');
    project = conn.prepare("INSERT INTO projects (slug, title, repos, updated_by, created_at, updated_at) VALUES ('notes', 'Notes', ?, 'admin', ?, ?)")
        .run(JSON.stringify([{ host: 'gitea', owner: 'sam', name: 'notes', url: 'https://git.example.test/sam/notes.git' }]), T0, T0).lastInsertRowid;
    settings.set(conn, 'gitea_base_url', 'http://gitea.test:3000');
    pulls = [pr()];
    reviews = [];
    calls = [];
});
afterEach(() => conn.close());

test('finds the pull request of the result branch, with its review', async () => {
    const id = finished();
    reviews = [{ state: 'COMMENT', submitted_at: '2026-12-10T10:00:00Z', stale: true, html_url: 'http://172.0.0.1/x/pulls/5#issuecomment-9' }];
    await sync();
    expect(tasks.get(conn, id).pr).toMatchObject({ number: 5, state: 'open', url: 'https://git.example.test/sam/notes/pulls/5', review_url: 'https://git.example.test/sam/notes/pulls/5#issuecomment-9', reviews: 1, new_commits: true, additions: 10 });
    expect(tasks.list(conn, { to_merge: true }).map((t) => t.id)).toEqual([id]);
});

test('a merged one is found by its label and never asked about again', async () => {
    const id = finished();
    pulls = [pr({ state: 'closed', merged: true, merged_at: '2026-12-10T11:00:00Z', head: { ref: 'refs/pull/5/head', label: 'index-notes' } })];
    await sync();
    expect(tasks.get(conn, id).pr.state).toBe('merged');
    expect(tasks.list(conn, { to_merge: true })).toEqual([]);
    calls = [];
    await sync();
    expect(calls).toEqual([]);
});

test('no calls for the default branch, and an older pull request of the same name is not taken', async () => {
    finished('master');
    await sync();
    expect(calls).toEqual([]);
    const id = finished();
    pulls = [pr({ created_at: '2026-11-01T00:00:00Z' })];
    await sync();
    expect(tasks.get(conn, id).pr).toBeNull();
});

test('a known pull request is read by its number, without the list', async () => {
    const id = finished();
    await sync();
    pulls = [pr({ state: 'closed', merged: true })];
    calls = [];
    await sync();
    expect(calls.some((u) => u.includes('?state=all'))).toBe(false);
    expect(tasks.get(conn, id).pr).toMatchObject({ state: 'merged', head: 'index-notes' });
});

test('finishing again on another branch drops the old pull request', async () => {
    const id = finished();
    await sync();
    tasks.claim(conn, id, BUILDER, { now: T0 });
    tasks.done(conn, id, { text: 'moved', result_branch: 'index-notes-2' }, BUILDER, { now: T0 });
    expect(tasks.get(conn, id).pr).toBeNull();
    expect(tasks.list(conn, { to_merge: true })).toEqual([]);
});

test('another agent is told an assigned task is not theirs', async () => {
    const id = finished();
    conn.prepare('UPDATE agent_tasks SET assignee = ? WHERE id = ?').run(BUILDER.name, id);
    await sync();
    expect(() => tasks.claim(conn, id, OTHER)).toThrow('assigned to someone else');
});

test('a finished task can be claimed again only while its pull request is open', async () => {
    const id = finished();
    expect(() => tasks.claim(conn, id, OTHER)).toThrow();
    await sync();
    expect(tasks.claim(conn, id, OTHER, { now: T0 }).status).toBe('claimed');
    const again = tasks.done(conn, id, { text: 'review answered' }, OTHER, { now: T0 });
    expect(again.result_branch).toBe('index-notes');
    pulls = [pr({ state: 'closed', merged: true })];
    await sync();
    expect(() => tasks.claim(conn, id, OTHER)).toThrow();
});
