process.env.HUB_DB_FILE = ':memory:';

// Live screens: the links, what they may open, and what the feed gives away. Every name in this file is invented.
const express = require('express');
const request = require('supertest');
const db = require('../db');
const audit = require('../services/audit');
const projects = require('../services/projects');
const screens = require('../services/liveScreens');
const feed = require('../services/liveFeed');

const conn = () => db.get();
const NOW = Date.now();
const iso = (min) => new Date(NOW - min * 60000).toISOString();
const all = { name: 's', titles: true, notes: true, personal: true };
const log = (min, actor, action, detail) => conn().prepare('INSERT INTO audit_log (at, actor, action, detail) VALUES (?, ?, ?, ?)').run(iso(min), actor, action, JSON.stringify(detail));
const call = (min, actor, tool, action, more = {}) => log(min, actor, 'mcp_call', { tool, action, ok: true, ...more });
const see = (screen = all) => feed.build(conn(), screen, NOW);
let project; let trip;

beforeAll(() => {
    project = projects.create(conn(), { title: 'Quillfern Tools', status: 'active' }, 'seed');
    trip = Number(conn().prepare("INSERT INTO trips (title, start_date, created_at, updated_at, updated_by) VALUES ('Fern valley', '2030-01-01', ?, ?, 'seed')").run(iso(1), iso(1)).lastInsertRowid);
});
beforeEach(() => conn().exec('DELETE FROM audit_log; DELETE FROM agent_task_log; DELETE FROM agent_tasks; DELETE FROM live_screens; DELETE FROM live_agents;'));
afterAll(() => db.close());

function task(title, status, by, min, text) {
    const id = Number(conn().prepare('INSERT INTO agent_tasks (title, status, project_id, claimed_by, claimed_at, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(title, status, project.id, by, iso(min), by, iso(min), iso(min)).lastInsertRowid);
    conn().prepare('INSERT INTO agent_task_log (task_id, at, actor, status, text) VALUES (?, ?, ?, ?, ?)').run(id, iso(min), by, status, text || null);
    return id;
}

describe('links', () => {
    test('a token opens its screen, is kept only as a hash, and is given once', () => {
        const s = screens.create(conn(), { name: ' Desk ', days: 1 });
        expect(s).toMatchObject({ name: 'Desk', titles: true, notes: true, personal: false });
        expect(JSON.stringify(conn().prepare('SELECT * FROM live_screens').all())).not.toContain(s.token);
        expect(JSON.stringify(screens.list(conn()))).not.toContain(s.token);
        expect(screens.resolve(conn(), s.token).id).toBe(s.id);
        expect(screens.list(conn())[0].last_seen_at).toBeTruthy();
    });
    test('it ends on its date and when it is switched off', () => {
        const s = screens.create(conn(), { name: 'Desk', days: 1 });
        expect(screens.resolve(conn(), s.token, Date.now() + 86400001)).toBeNull();
        screens.remove(conn(), s.id);
        expect(screens.resolve(conn(), s.token)).toBeNull();
    });
    test.each([undefined, '', 'live_x', 'hub_abc', ['live_x'], `live_${'a'.repeat(200)}`])('nonsense opens nothing: %p', (t) => expect(screens.resolve(conn(), t)).toBeNull());
    test.each([[{}, 'name'], [{ name: 'x', days: 0 }, 'days'], [{ name: 'x', days: 1.5 }, 'days'], [{ name: 'x', personal: 'no' }, 'personal']])('bad input is refused: %p', (input, field) => {
        expect(() => screens.create(conn(), input)).toThrow(expect.objectContaining({ status: 400, field }));
    });
});

describe('feed', () => {
    test('an agent is working on its task, with what it read and changed', () => {
        task('Sort the ferns', 'claimed', 'fern-bot', 20, 'Half of them are sorted');
        call(3, 'fern-bot', 'projects', 'get', { ref: { slug: project.slug } });
        log(2, 'fern-bot', 'project_updated', { id: project.id, slug: project.slug, key_id: 1, via: 'mcp' });
        call(2, 'fern-bot', 'projects', 'edit', { ref: { slug: project.slug } }); // the same change, as a call
        const r = see();
        expect(r.working).toHaveLength(1);
        expect(r.working[0]).toMatchObject({ name: 'Fern bot', reads: 1, changes: 1, task: { title: 'Sort the ferns', project: 'Quillfern Tools' }, note: { text: 'Half of them are sorted' } });
        expect(r.feed.map((e) => [e.verb, e.what, e.title, e.change])).toEqual([['Changed', 'the project', 'Quillfern Tools', true], ['Read', 'the project', 'Quillfern Tools', false]]);
        expect(r.lanes[0].bars[0]).toMatchObject({ on: true });
    });
    test('a log entry shows what was written, unless notes are off', () => {
        const entry = Number(conn().prepare("INSERT INTO project_log (project_id, at, type, text, actor, created_at) VALUES (?, ?, 'shipped', 'Ferns sort themselves', 'fern-bot', ?)").run(project.id, iso(1), iso(1)).lastInsertRowid);
        task('Sort the ferns', 'claimed', 'fern-bot', 20, 'Half of them are sorted');
        log(1, 'fern-bot', 'project_logged', { id: project.id, slug: project.slug, entry_id: entry, key_id: 1, via: 'mcp' });
        const r = see();
        expect(r.feed[0]).toMatchObject({ verb: 'Shipped in', title: 'Quillfern Tools', text: 'Ferns sort themselves' });
        expect(r.working[0].note.text).toBe('Ferns sort themselves');
        for (const off of [{ notes: false }, { titles: false }]) expect(JSON.stringify(see({ ...all, ...off }))).not.toMatch(/themselves|Half/);
    });
    test('silent for a while: still working with a recent task, resting without one', () => {
        call(25, 'fern-bot', 'projects', 'list');
        expect(see().working).toHaveLength(0);
        task('Sort the ferns', 'claimed', 'fern-bot', 30);
        expect(see().working).toHaveLength(1);
    });
    test('failed calls and sign-ins are not shown, and the admin is never an agent at work', () => {
        call(1, 'fern-bot', 'projects', 'get', { ok: false, ref: { slug: project.slug } });
        log(1, 'admin', 'login', {});
        log(1, 'admin', 'project_updated', { id: project.id, slug: project.slug });
        const r = see();
        expect(r.working).toEqual([]);
        expect(r.lanes.map((l) => l.name)).toEqual(['You']);
        expect(r.feed).toHaveLength(1);
    });
    test('tasks that wait are fresh for half an hour', () => {
        task('Old one', 'proposed', 'fern-bot', 50);
        task('New one', 'blocked', 'fern-bot', 5, 'Which fern?');
        expect(see().needs.map((n) => [n.title, n.fresh, n.note])).toEqual([['New one', true, 'Which fern?'], ['Old one', false, null]]);
    });
    test('a task the admin wrote is from you, and makes no agent of the admin', () => {
        task('Mine', 'proposed', 'admin', 5);
        expect(see().needs[0].by).toBe('You');
        expect(screens.agents(conn())).toEqual([]);
    });
    test('moving a name from one agent to another shows at once', () => {
        call(1, 'fern-bot', 'projects', 'list'); call(1, 'moss-bot', 'projects', 'list');
        const names = () => Object.fromEntries(feed.current(conn(), all, NOW).lanes.map((l) => [l.key, l.name]));
        names();
        screens.nameAgent(conn(), 'fern-bot', 'Leaf');
        expect(names()).toEqual({ 'fern-bot': 'Leaf', 'moss-bot': 'Moss bot' });
        screens.nameAgent(conn(), 'fern-bot', ''); screens.nameAgent(conn(), 'moss-bot', 'Leaf');
        expect(names()).toEqual({ 'fern-bot': 'Fern bot', 'moss-bot': 'Leaf' });
    });
    test('without personal things, nothing says which they were', () => {
        call(2, 'fern-bot', 'trips', 'get', { ref: { id: trip } });
        call(1, 'fern-bot', 'deadlines', 'list');
        expect(JSON.stringify(see())).toContain('Fern valley');
        const r = JSON.stringify(see({ ...all, personal: false }));
        expect(r).not.toMatch(/Fern valley|trip|deadline/i);
        expect(r).toContain('something personal');
    });
    test('without titles, no name and no note leaves the server', () => {
        task('Sort the ferns', 'claimed', 'fern-bot', 20, 'Half of them are sorted');
        task('New one', 'blocked', 'fern-bot', 5, 'Which fern?');
        call(3, 'fern-bot', 'projects', 'get', { ref: { slug: project.slug } });
        call(2, 'fern-bot', 'trips', 'get', { ref: { id: trip } });
        expect(JSON.stringify(see({ ...all, titles: false }))).not.toMatch(/Sort|Half|New one|Which|Quillfern|valley/);
    });
    test('an agent keeps its colour and can be renamed', () => {
        call(1, 'fern-bot', 'projects', 'list'); call(1, 'moss-bot', 'projects', 'list');
        const first = see().lanes.map((l) => [l.key, l.colour]).sort();
        expect(new Set(first.map((x) => x[1])).size).toBe(2);
        screens.nameAgent(conn(), 'fern-bot', 'Fern');
        const again = see().lanes;
        expect(again.map((l) => [l.key, l.colour]).sort()).toEqual(first);
        expect(again.find((l) => l.key === 'fern-bot').name).toBe('Fern');
        expect(() => screens.nameAgent(conn(), 'nobody', 'x')).toThrow(expect.objectContaining({ status: 404 }));
    });
});

describe('route', () => {
    const app = express().use('/live', require('../routes/live'));
    test('data needs a live link; the page itself holds nothing', async () => {
        const s = screens.create(conn(), { name: 'Desk' });
        await request(app).get('/live/data').expect(401);
        await request(app).get(`/live/data?token=${s.token}`).expect(401);
        const r = await request(app).get('/live/data').set('X-Live-Token', s.token).expect(200);
        expect(r.headers['cache-control']).toBe('no-store');
        expect(r.body.screen).toEqual({ name: 'Desk' });
        screens.remove(conn(), s.id);
        await request(app).get('/live/data').set('X-Live-Token', s.token).expect(401);
        const page = await request(app).get('/live/').expect(200);
        expect(page.headers['content-security-policy']).toContain("default-src 'none'");
        expect(page.text).not.toMatch(/<script(?! src="live\.js")/);
    });
    test('the page script parses (it is served as it is, without a build)', () => {
        const file = require('path').join(__dirname, '../routes/live/page/live.js');
        expect(() => new (require('vm').Script)(require('fs').readFileSync(file, 'utf8'))).not.toThrow();
    });
    test('a link is not a key: it opens nothing else and only answers GET', async () => {
        const s = screens.create(conn(), { name: 'Desk' });
        await request(app).post('/live/data').set('X-Live-Token', s.token).expect(404);
        expect(require('../services/apiKeys').verify?.(conn(), s.token) || null).toBeNull();
    });
    test('making a link is in the audit log without its token', () => {
        const s = screens.create(conn(), { name: 'Desk' });
        audit.record(conn(), 'admin', 'live_screen_created', { id: s.id, name: s.name }, null);
        expect(JSON.stringify(conn().prepare('SELECT * FROM audit_log').all())).not.toContain(s.token);
    });
});
