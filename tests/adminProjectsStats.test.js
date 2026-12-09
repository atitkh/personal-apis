// GET /admin/api/projects/stats: the numbers behind the Projects home. Admin only, read only, no private text. Every project is invented.
const KEY = 's'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const db = require('../db');
const projects = require('../services/projects');
const entities = require('../services/entities');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
let agent;

beforeAll(async () => {
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
    const c = db.get();
    require('../services/machines').create(c, { kind: 'device', name: 'Dev Box' }, 'seed');
    require('../services/machines').create(c, { kind: 'network', name: 'Mesh Net' }, 'seed');
    require('../services/machines').create(c, { kind: 'device', name: 'Spare Pi' }, 'seed');
    const mk = (o) => projects.create(c, o, 'seed', { admin: true });
    mk({ title: 'Alpha', status: 'active', repos: [{ url: 'https://github.com/x/alpha' }], locations: [{ host: 'dev box', path: '/secret/path/alpha' }], deployments: [{ host: 'Mesh Net', url: 'http://10.0.0.9:8080', container: 'alpha-web' }], notes_md: 'PRIVATE-NOTE-TEXT', published: 1 });
    mk({ title: 'Beta', status: 'paused' });
    mk({ title: 'Gamma', status: 'idea', repos: [{ url: 'https://github.com/x/gamma' }] });
    // a legacy row with a free-text host
    const id = mk({ title: 'Delta', status: 'active', repos: [{ url: 'https://github.com/x/delta' }] }).id;
    c.prepare('UPDATE projects SET locations = ? WHERE id = ?').run(JSON.stringify([{ host: 'old laptop', path: '/x' }]), id);
});
afterAll(() => db.close());

test('needs an admin session', async () => {
    await request(app).get('/admin/api/projects/stats').expect(401);
});

test('totals: by status, published vs private, needs details, unlinked hosts, stale and commits default to zero', async () => {
    const r = await agent.get('/admin/api/projects/stats').expect(200);
    expect(r.body.totals).toMatchObject({ projects: 4, published: 1, private: 3, needs_details: 2, unlinked_hosts: 1, stale: 0, commits_30d: 0, read_repos: 0 });
    expect(r.body.totals.by_status).toEqual({ active: 2, paused: 1, idea: 1, shipped: 0, archived: 0 });
    expect(r.body.stale_days).toBe(21);
});

test('per project: machine names with kind and linked state; unlinked legacy host flagged; machine use counts', async () => {
    const r = await agent.get('/admin/api/projects/stats').expect(200);
    const alpha = r.body.projects.alpha.hosts;
    expect(alpha.map((x) => [x.host, x.kind, x.unlinked, x.uses])).toEqual([['Dev Box', 'device', false, ['location']], ['Mesh Net', 'network', false, ['deployment']]]);
    expect(r.body.projects.delta.hosts).toEqual([{ host: 'old laptop', host_id: null, kind: null, unlinked: true, uses: ['location'] }]);
    expect(r.body.projects.beta.hosts).toEqual([]);
    expect(r.body.machines.find((m) => m.name === 'Dev Box').projects).toBe(1);
    expect(r.body.machines.find((m) => m.name === 'Spare Pi').projects).toBe(0);
});

test('carries no paths, addresses, containers or notes', async () => {
    const text = JSON.stringify((await agent.get('/admin/api/projects/stats').expect(200)).body);
    for (const leak of ['/secret/path', '10.0.0.9', 'alpha-web', 'PRIVATE-NOTE-TEXT', 'github.com']) expect(text).not.toContain(leak);
});

test('commits over the last 30 days come from the cached Gitea rows of repos that were read', async () => {
    const c = db.get();
    const id = projects.need(c, 'alpha').id;
    c.prepare('INSERT INTO project_repo_activity (project_id, repo_full_name, commit_count_30d, open_prs, ok_at, fetched_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'x/alpha', 12, 1, '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z');
    c.prepare('INSERT INTO project_repo_activity (project_id, repo_full_name, commit_count_30d, fetched_at, error) VALUES (?, ?, ?, ?, ?)').run(id, 'x/alpha2', 99, '2026-11-20T00:00:00Z', 'timeout');
    const r = await agent.get('/admin/api/projects/stats').expect(200);
    expect(r.body.totals.commits_30d).toBe(12);
    expect(r.body.totals.read_repos).toBe(1);
    expect(r.body.projects.alpha.commits_30d).toBe(12);
    expect(r.body.projects.beta.commits_30d).toBeNull();
});
