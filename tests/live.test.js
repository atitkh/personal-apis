process.env.HUB_DB_FILE = ':memory:';
// In a zone where it is around noon: near midnight "an hour ago" would be yesterday
process.env.DIGEST_TZ = ((h) => (h < 0 ? `Etc/GMT+${-h}` : `Etc/GMT-${h}`))(12 - new Date().getUTCHours());

// Live screens: the links, what they may open, and what the feed gives away. Every name in this file is invented.
const express = require('express');
const request = require('supertest');
const db = require('../db');
const audit = require('../services/audit');
const projects = require('../services/projects');
const screens = require('../services/liveScreens');
const feed = require('../services/liveFeed');
const signals = require('../services/signals');
const machines = require('../services/machines');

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
beforeEach(() => signals.reset());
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
    test('since when it is at it: after its last pause, not since a claim of hours ago', () => {
        const step = conn().prepare("INSERT INTO work_signals (agent, kind, start_at, end_at, ms) VALUES ('fern-bot', 'editing', ?, ?, 60000)");
        const from = (min, long = 1) => step.run(NOW - min * 60000, NOW - (min - long) * 60000);
        const ago = () => (NOW - see().working[0].since) / 60000;
        const id = task('Fold the leaflets', 'claimed', 'fern-bot', 300);
        for (const m of [299, 290, 200, 100, 90, 80, 70, 58, 46, 35, 24, 12]) from(m);
        call(3, 'fern-bot', 'projects', 'get', { id: project.slug });
        expect(ago()).toBe(100); // longer than the hour that is shown
        call(110, 'fern-bot', 'projects', 'get', { id: project.slug });
        expect(ago()).toBe(110); // what it did in the hub counts too
        // A long step goes on over what is inside it: something in the hub, and a helper's short step
        conn().exec('DELETE FROM work_signals; DELETE FROM audit_log');
        for (const [m, long] of [[2, 1], [50, 45], [40, 1]]) from(m, long);
        call(35, 'fern-bot', 'projects', 'get', { id: project.slug });
        expect(ago()).toBe(50);
        conn().prepare('UPDATE agent_tasks SET claimed_at = ? WHERE id = ?').run(iso(20), id);
        expect(ago()).toBe(20);
        conn().exec('DELETE FROM work_signals');
    });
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
        screens.setAgent(conn(), 'fern-bot', { label: 'Leaf' });
        expect(names()).toEqual({ 'fern-bot': 'Leaf', 'moss-bot': 'Moss bot' });
        screens.setAgent(conn(), 'fern-bot', { label: '' }); screens.setAgent(conn(), 'moss-bot', { label: 'Leaf' });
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
    test('a digest that was read is named, and only where personal things may show', () => {
        require('../services/digests').put(conn(), 'daily', '2026-11-08', { body: 'A day with ferns.', source: 'generated', actor: 'fern-bot' });
        call(2, 'fern-bot', 'digests', 'get', { ref: { kind: 'daily', period: '2026-11-08' } });
        expect(JSON.stringify(see())).toContain('Daily digest 2026-11-08');
        expect(JSON.stringify(see({ ...all, personal: false }))).not.toMatch(/digest|2026-11-08/i);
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
        screens.setAgent(conn(), 'fern-bot', { label: 'Fern' });
        const again = see().lanes;
        expect(again.map((l) => [l.key, l.colour]).sort()).toEqual(first);
        expect(again.find((l) => l.key === 'fern-bot').name).toBe('Fern');
        expect(() => screens.setAgent(conn(), 'nobody', { label: 'x' })).toThrow(expect.objectContaining({ status: 404 }));
    });
});

describe('headline of an agent without a task', () => {
    const head = (screen) => see(screen).working[0].head;
    let moss;
    const other = () => moss;
    beforeAll(() => { moss = projects.create(conn(), { title: 'Mosswick', status: 'active' }, 'seed'); });
    const reads = (slug, min) => call(min, 'fern-bot', 'projects', 'get', { ref: { slug } });
    const connector = (name, title, personal) => conn().prepare("INSERT OR REPLACE INTO connectors (name, title, prefix, url, auth_kind, mode, personal, created_at, updated_at, updated_by) VALUES (?, ?, ?, 'https://x.invalid', 'none', 'write', ?, ?, ?, 'seed')").run(name, title, name, personal, iso(1), iso(1));
    const used = (name, min) => call(min, 'fern-bot', `${name}_do`, 'call', { connector: name });

    test('reading or working on one record', () => {
        reads(project.slug, 5);
        expect(head()).toEqual({ title: 'Reading Quillfern Tools', sub: '1 project' });
        log(4, 'fern-bot', 'project_updated', { id: project.id, slug: project.slug, key_id: 1 });
        expect(head().title).toBe('Working on Quillfern Tools');
        expect(head({ ...all, titles: false }).title).toBe('Working on a project');
    });
    test('several of a kind, and a mix', () => {
        reads(project.slug, 5); reads(other().slug, 4);
        expect(head()).toEqual({ title: 'Going through 2 projects', sub: 'Mosswick, Quillfern Tools' });
        expect(head({ ...all, titles: false })).toEqual({ title: 'Going through 2 projects', sub: '' });
        call(3, 'fern-bot', 'trips', 'get', { ref: { id: trip } });
        expect(head()).toEqual({ title: 'Fern valley, Mosswick and 1 more', sub: '2 projects, 1 trip' });
        expect(JSON.stringify(head({ ...all, personal: false }))).not.toMatch(/Fern valley|trip/);
        log(2.5, 'fern-bot', 'project_updated', { id: other().id, slug: other().slug, key_id: 1 });
        reads(project.slug, 2.4); reads(project.slug, 2.3); reads(project.slug, 2.2);
        expect(head()).toEqual({ title: 'Working on Mosswick', sub: '2 projects, 1 trip' });
    });
    test('searching, lists, and only personal things', () => {
        call(5, 'fern-bot', 'hub_search', 'search');
        expect(head().title).toBe('Looking something up');
        call(4, 'fern-bot', 'wardrobe', 'list');
        expect(head().title).toBe('Looking through the wardrobe');
        conn().exec('DELETE FROM audit_log');
        call(2, 'fern-bot', 'trips', 'get', { ref: { id: trip } });
        expect(head({ ...all, personal: false })).toEqual({ title: 'On something personal', sub: 'Something personal' });
    });
    test('a connected tool it used last, by name only when the connector is not personal', () => {
        connector('fernforge', 'Fern Forge', 0); connector('mosshome', 'mosshome', 1);
        reads(project.slug, 5); used('fernforge', 3);
        expect(head()).toEqual({ title: 'Working in Fern Forge', sub: '1 project, Fern Forge' });
        expect(see().feed[0]).toMatchObject({ verb: 'Used', what: 'Fern Forge', how: 'do' });
        expect(see().working[0].tool).toBeNull(); // three minutes ago
        used('fernforge', 0.2);
        expect(see().working[0].tool).toEqual({ name: 'Fern Forge', text: 'Do' });
        const bare = see({ ...all, titles: false });
        expect(bare.working[0].tool).toBeNull();
        expect(JSON.stringify(bare)).not.toMatch(/fern ?forge|"do"/i);
        expect(bare.working[0].head).toEqual({ title: 'Using a connected tool', sub: '1 project, a connected tool' });
        expect(bare.feed[0]).toMatchObject({ verb: 'Used', what: 'a connected tool', how: null });
        conn().exec('DELETE FROM audit_log WHERE id = (SELECT MAX(id) FROM audit_log)');
        reads(project.slug, 1);
        expect(head().title).toBe('Reading Quillfern Tools');
        used('mosshome', 0.5);
        expect(head().title).toBe('Working in Mosshome');
        expect(JSON.stringify(see({ ...all, personal: false }))).not.toMatch(/mosshome/i);
        conn().exec("DELETE FROM connectors WHERE name = 'fernforge'");
        expect(JSON.stringify(see({ ...all, personal: false }))).not.toMatch(/fernforge|Fern Forge/i);
    });
    test('a tool in words', () => {
        connector('fernforge', 'Fern Forge', 0);
        const now = (tool) => { conn().exec('DELETE FROM audit_log'); task('Sort the ferns', 'claimed', 'fern-bot', 5); call(0.1, 'fern-bot', tool, 'call', { connector: 'fernforge' }); return see().working[0].tool.text; };
        expect(['fernforge_pull_request_write', 'fernforge_issue_read', 'fernforge_get_file_contents', 'fernforge_FernTurnOn', 'fernforge_run_script', 'fernforge_read'].map(now))
            .toEqual(['Changing pull request', 'Reading issue', 'Reading file contents', 'Fern turn on', 'Running script', 'Reading']);
    });
    test('finished: said for three minutes, then it makes room; if it goes on, what it does next', () => {
        task('Sort the ferns', 'done', 'fern-bot', 2);
        log(2, 'fern-bot', 'agent_task_done', { id: 1, key_id: 1 });
        reads(project.slug, 1.5);
        expect(head()).toEqual({ title: 'Finished: Sort the ferns', sub: 'Quillfern Tools' });
        expect(head({ ...all, titles: false })).toEqual({ title: 'Finished its task', sub: '' });
        const later = feed.build(conn(), all, NOW + 2 * 60000);
        expect(later.working).toEqual([]);
        expect(later.lanes[0].bars[0].on).toBe(false);
        reads(other().slug, 0.2);
        expect(head().title).toBe('Reading Mosswick');
    });
    test('things: one row for what was touched, with who is on it, and nothing that tells which record it is', () => {
        reads(project.slug, 5); reads(project.slug, 1); call(2, 'moss-bot', 'projects', 'get', { ref: { slug: project.slug } });
        call(0.5, 'fern-bot', 'trips', 'get', { ref: { id: trip } });
        const [first, second] = see().things;
        expect(first).toMatchObject({ name: 'Quillfern Tools', together: true, agents: [{ name: 'Fern bot' }, { name: 'Moss bot' }] });
        expect(second).toMatchObject({ name: 'Fern valley', together: false, change: false });
        const bare = see({ ...all, titles: false, personal: false }).things;
        expect(bare.map((t) => t.name).sort()).toEqual(['A project', 'Something personal']);
        expect(JSON.stringify(bare)).not.toMatch(/quillfern|fern valley|projects:|trips:/i);
        expect(bare.every((t) => /^[0-9a-f]{10}$/.test(t.id))).toBe(true);
        expect(see().lanes.find((l) => l.key === 'fern-bot').dots.map((d) => d.thing)).toEqual([0, 0, 1]);
    });
    const step = (id, by, min, status, text = null) => conn().prepare('INSERT INTO agent_task_log (task_id, at, actor, status, text) VALUES (?, ?, ?, ?, ?)').run(id, iso(min), by, status, text);
    const claims = (id, by, min) => { step(id, by, min, 'claimed'); conn().prepare("UPDATE agent_tasks SET status = 'claimed', claimed_by = ?, claimed_at = ?, updated_at = ? WHERE id = ?").run(by, iso(min), iso(min), id); };
    test('a handoff is said once: a later note, the admin or an agent in between do not make it one', () => {
        const passOf = () => see().things.find((t) => t.name === 'Sort the ferns').pass;
        const id = task('Sort the ferns', 'claimed', 'fern-bot', 60, 'Handoff\nDone: half');
        claims(id, 'moss-bot', 50);
        for (const by of ['moss-bot', 'admin']) { step(id, by, 1, 'claimed', 'Half way'); log(1, by, 'agent_task_noted', { id, key_id: 1, via: 'mcp' }); }
        expect(passOf()).toBeNull();
        step(id, 'moss-bot', 0.9, 'open'); claims(id, 'lark-bot', 0.5); // moss had it in between
        log(0.5, 'lark-bot', 'agent_task_claimed', { id, key_id: 1, via: 'mcp' });
        expect(passOf()?.certain).not.toBe(true);
        const other_ = task('Water the ferns', 'claimed', 'fern-bot', 60, 'Handoff is not needed here');
        claims(other_, 'moss-bot', 1);
        log(1, 'moss-bot', 'agent_task_claimed', { id: other_, key_id: 1, via: 'mcp' });
        expect(see().things.find((t) => t.name === 'Water the ferns').pass).toBeNull();
    });
    test('a whole tool, or two personal things on a screen that hides them, are not one thing two agents share', () => {
        connector('fernforge', 'Fern Forge', 0);
        const far = Number(conn().prepare("INSERT INTO trips (title, start_date, created_at, updated_at, updated_by) VALUES ('Moss coast', '2030-02-01', ?, ?, 'seed')").run(iso(1), iso(1)).lastInsertRowid);
        call(3, 'fern-bot', 'fernforge_issue_write', 'call', { connector: 'fernforge' }); call(1, 'moss-bot', 'fernforge_issue_read', 'call', { connector: 'fernforge' });
        log(3, 'fern-bot', 'trip_updated', { id: trip, key_id: 1, via: 'mcp' }); log(1, 'moss-bot', 'trip_updated', { id: far, key_id: 1, via: 'mcp' });
        const s = see({ ...all, personal: false });
        expect(s.things.every((t) => !t.pass && !t.together)).toBe(true);
        expect(s.working.every((w) => !w.picked)).toBe(true);
    });
    test('picking up what another just changed is said as such, and for sure only with a handoff', () => {
        log(6, 'fern-bot', 'project_updated', { id: project.id, slug: project.slug, key_id: 1, via: 'mcp' });
        call(1, 'moss-bot', 'projects', 'get', { ref: { slug: project.slug } });
        expect(see().things[0].pass).toMatchObject({ certain: false, from: { name: 'Fern bot' }, to: { name: 'Moss bot' } });
        expect(see().working.find((w) => w.key === 'moss-bot').picked).toBe('Fern bot');
        call(70, 'moss-bot', 'projects', 'get', { ref: { slug: project.slug } }); // it had been there before
        expect(see().things[0].pass).toBeNull();
        conn().exec('DELETE FROM audit_log');
        const id = task('Sort the ferns', 'claimed', 'fern-bot', 90, 'Handoff\nDone: half');
        claims(id, 'moss-bot', 1);
        log(1, 'moss-bot', 'agent_task_claimed', { id, key_id: 1, via: 'mcp' });
        see(); reads(project.slug, 50);
        expect(see().things.find((t) => t.name === 'Sort the ferns').pass).toMatchObject({ certain: true, from: { name: 'Fern bot' }, to: { name: 'Moss bot' } });
    });
    test('with a task it stays 45 minutes after its last sign; without one, ten', () => {
        task('Sort the ferns', 'claimed', 'fern-bot', 50);
        reads(project.slug, 44);
        expect(see().working[0].last).toBe(Date.parse(iso(44)));
        expect(feed.build(conn(), all, NOW + 2 * 60000).working).toEqual([]);
        reads(other().slug, 11);
        conn().exec("UPDATE agent_tasks SET status = 'open'");
        expect(see().working).toEqual([]);
    });
    test('a finished task says what it took and what it came to', () => {
        const id = task('Sort the ferns', 'done', 'fern-bot', 1);
        conn().prepare("INSERT INTO agent_task_log (task_id, at, actor, status) VALUES (?, ?, 'fern-bot', 'claimed')").run(id, iso(8));
        [9, 6, 4].forEach((m) => reads(project.slug, m));
        log(3, 'fern-bot', 'project_updated', { id: project.id, slug: project.slug, key_id: 1, via: 'mcp' });
        expect(see().working[0].done).toMatchObject({ title: 'Sort the ferns', took: 7 * 60000, reads: 2, changes: 1 });
        expect(see({ ...all, titles: false }).working[0].done.title).toBeNull();
    });
    test('a finished task counts what came before a long pause', () => {
        const id = task('Sort the ferns', 'done', 'fern-bot', 1);
        step(id, 'fern-bot', 40, 'claimed');
        [39, 38, 37, 2].forEach((m) => reads(project.slug, m));
        expect(see().working[0].done).toMatchObject({ took: 39 * 60000, reads: 4, changes: 0 });
        conn().prepare("UPDATE agent_task_log SET at = ? WHERE status = 'claimed'").run(iso(3 * 1440));
        expect(see().working[0].done).toMatchObject({ reads: null, changes: null });
    });
    test('a long project name is one block', () => {
        const long = projects.create(conn(), { title: `Quillfern ${'of the deep green valley '.repeat(4)}`.trim(), status: 'active' }, 'seed');
        const id = task('Sort the ferns', 'claimed', 'fern-bot', 0.2);
        conn().prepare('UPDATE agent_tasks SET project_id = ? WHERE id = ?').run(long.id, id);
        log(0.1, 'fern-bot', 'project_updated', { id: long.id, slug: long.slug, key_id: 1, via: 'mcp' }); log(0.1, 'fern-bot', 'agent_task_noted', { id, key_id: 1, via: 'mcp' });
        expect(see().day.blocks.map((b) => b.changes)).toEqual([2]);
    });
    test('the day starts at midnight, also when the clocks change', () => {
        const settings = require('../services/settings');
        const spy = jest.spyOn(settings, 'get').mockImplementation(() => 'America/Chicago');
        try {
            expect(new Date(feed.build(conn(), all, Date.parse('2027-03-14T20:00:00Z')).day.start).toISOString()).toBe('2027-03-14T06:00:00.000Z');
            expect(new Date(feed.build(conn(), all, Date.parse('2027-11-07T20:00:00Z')).day.start).toISOString()).toBe('2027-11-07T05:00:00.000Z');
        } finally { spy.mockRestore(); }
    });
    test('the day in blocks: changes by project and by whom, nameless where names are off', () => {
        const id = task('Sort the ferns', 'done', 'fern-bot', 2);
        log(3, 'fern-bot', 'project_updated', { id: project.id, slug: project.slug, key_id: 1, via: 'mcp' });
        log(2, 'moss-bot', 'agent_task_noted', { id, key_id: 1, via: 'mcp' });
        log(1, 'admin', 'project_updated', { id: project.id, slug: project.slug });
        expect(see().day.blocks).toEqual([{ name: 'Quillfern Tools', changes: 2, done: 1, by: [expect.objectContaining({ name: 'Fern bot', n: 1 }), expect.objectContaining({ name: 'Moss bot', n: 1 })] }]);
        expect(JSON.stringify(see({ ...all, titles: false }).day.blocks)).not.toMatch(/quillfern/i);
    });
    test('tools are not work: no thing, no block, no height on the path', () => {
        connector('fernforge', 'Fern Forge', 0);
        reads(project.slug, 5); call(4, 'fern-bot', 'projects', 'list'); call(3, 'fern-bot', 'hub_search', 'search');
        call(2, 'fern-bot', 'fernforge_pull_request_write', 'call', { connector: 'fernforge' });
        conn().prepare("UPDATE connectors SET personal = 1").run();
        for (const screen of [all, { ...all, personal: false }, { ...all, titles: false, personal: false }]) {
            const s = see(screen);
            expect(s.things).toHaveLength(1);
            expect(s.day.blocks).toEqual([]);
            expect(s.lanes[0].dots.map((d) => [d.thing, Boolean(d.tool)])).toEqual([[0, false], [undefined, true], [undefined, true], [undefined, true]]);
            expect(s.working[0].recent.map((e) => Boolean(e.tool))).toEqual([true, true, true, false]);
        }
    });
    test('a paper is part of the task when it is linked to its project', () => {
        const paper = (slug) => Number(conn().prepare("INSERT INTO papers (slug, title, status, created_at, updated_at, updated_by) VALUES (?, ?, 'drafting', ?, ?, 'seed')").run(slug, slug, iso(1), iso(1)).lastInsertRowid);
        conn().prepare('INSERT INTO paper_projects (paper_id, project_id) VALUES (?, ?)').run(paper('fern-paper'), project.id);
        paper('moss-paper');
        task('Sort the ferns', 'claimed', 'fern-bot', 6);
        ['fern-paper', 'moss-paper'].forEach((slug, i) => call(4 - i, 'fern-bot', 'papers', 'get', { ref: { slug } }));
        expect(see().lanes[0].dots.map((d) => Boolean(d.aside))).toEqual([false, true]);
    });
    test('a connected tool that names its item is work on that item, nameless where names or personal things are off', () => {
        connector('fernforge', 'Fern Forge', 0);
        conn().prepare("UPDATE connectors SET item_inputs = ? WHERE name = 'fernforge'").run(JSON.stringify({ place: ['owner', 'repo'], numbers: [{ input: 'pull_number', label: 'PR' }] }));
        const repo = (id, name) => conn().prepare('UPDATE projects SET repos = ? WHERE id = ?').run(JSON.stringify(name ? [{ url: `https://x.invalid/sam/${name}`, host: 'gitea', owner: 'sam', name }] : []), id);
        repo(project.id, 'ferns'); repo(other().id, 'moss');
        const forge = (min, what, ref) => call(min, 'fern-bot', `fernforge_${what}`, 'call', { connector: 'fernforge', ref });
        const pr = { number: 7, input: 'pull_number' };
        conn().prepare("INSERT OR IGNORE INTO connector_tools (connector_id, name, input_schema, def_hash, access, seen_at) SELECT id, 'pr_write', '{}', 'h', 'write', 'x' FROM connectors WHERE name = 'fernforge'").run();
        task('Sort the ferns', 'claimed', 'fern-bot', 9);
        reads(project.slug, 8); forge(7, 'list', { place: 'sam/ferns' }); forge(6, 'pr_write', { place: 'sam/ferns', ...pr }); forge(5, 'read', { place: 'sam/moss', ...pr }); forge(4, 'read', { place: 'sam/unknown' }); forge(3, 'read');
        const s = see();
        expect(s.things.map((t) => [t.name, t.change])).toEqual([['sam/unknown', false], ['PR #7, Mosswick', false], ['PR #7, Quillfern Tools', true], ['Quillfern Tools', false]]);
        expect(s.working[0].recent.map((e) => [Boolean(e.tool), Boolean(e.aside), e.via])).toEqual([[true, false, null], [false, false, 'Fern Forge'], [false, true, 'Fern Forge'], [false, false, 'Fern Forge'], [false, false, 'Fern Forge'], [false, false, null]]);
        expect(s.day.blocks).toMatchObject([{ name: 'Quillfern Tools', changes: 1 }]);
        expect(see({ ...all, titles: false }).things.map((t) => t.name)).toEqual(['A project']);
        const bare = JSON.stringify(see({ ...all, titles: false }));
        expect(bare).not.toMatch(/quillfern|mosswick|sam\/|PR #|fern forge/i);
        conn().prepare('UPDATE connectors SET personal = 1').run();
        expect(JSON.stringify(see({ ...all, personal: false }))).not.toMatch(/mosswick|sam\/|PR #|fern forge/i);
        repo(project.id, null); repo(other().id, null);
    });
    test('the headline names what a connected tool was used on, and the tool only when that is not known', () => {
        connector('fernforge', 'Fern Forge', 0);
        conn().prepare("UPDATE connectors SET item_inputs = ? WHERE name = 'fernforge'").run(JSON.stringify({ place: ['owner', 'repo'], numbers: [{ input: 'pull_number', label: 'PR' }] }));
        conn().prepare('UPDATE projects SET repos = ? WHERE id = ?').run(JSON.stringify([{ url: 'https://x.invalid/sam/ferns', host: 'gitea', owner: 'sam', name: 'ferns' }]), project.id);
        const forge = (min, ref) => call(min, 'fern-bot', 'fernforge_read', 'call', { connector: 'fernforge', ref });
        forge(3, { place: 'sam/ferns', number: 7, input: 'pull_number' }); forge(2, { place: 'sam/ferns', number: 7, input: 'pull_number' }); forge(1);
        expect(head()).toEqual({ title: 'Reading PR #7, Quillfern Tools', sub: 'Fern Forge' });
        expect(head({ ...all, titles: false }).title).toBe('Using a connected tool');
        conn().exec('DELETE FROM audit_log');
        forge(2, { place: 'sam/ferns' }); reads(project.slug, 1); // the repo and the project are one thing
        expect(head().title).toBe('Reading Quillfern Tools');
        conn().prepare("UPDATE projects SET repos = '[]' WHERE id = ?").run(project.id);
    });
    test('with a task, what belongs to another project is marked, from the claim on and only when it is known', () => {
        const id = task('Sort the ferns', 'claimed', 'fern-bot', 6);
        const far = other();
        const same = task('Water the ferns', 'open', 'moss-bot', 60);
        reads(far.slug, 8); reads(project.slug, 5); reads(far.slug, 4); // the first one was before the claim
        call(3, 'fern-bot', 'trips', 'get', { ref: { id: trip } });
        log(2, 'fern-bot', 'agent_task_noted', { id: same, key_id: 1, via: 'mcp' });
        const marks = (s) => s.lanes[0].dots.map((d) => Boolean(d.aside));
        expect(see().lanes[0].home).toBe(true);
        expect(marks(see())).toEqual([false, false, true, false, false]);
        expect(see().working[0].recent.map((e) => Boolean(e.aside))).toEqual([false, false, true, false, false]);
        expect(feed.detail(conn(), all, 'fern-bot', NOW).events.map((e) => Boolean(e.aside))).toEqual([false, false, true, false, false]);
        conn().prepare('UPDATE agent_tasks SET claimed_at = ? WHERE id = ?').run(iso(50), id); reads(far.slug, 40); // before a long pause
        expect(see().lanes[0].dots.map((d) => Boolean(d.aside))[0]).toBe(true);
        expect(JSON.stringify(see({ ...all, titles: false, personal: false }))).not.toMatch(/quillfern|mosswick|project_id/i);
        conn().prepare('UPDATE agent_tasks SET project_id = NULL WHERE id = ?').run(id);
        expect(see().lanes[0].home).toBeUndefined();
        expect(marks(see()).some(Boolean)).toBe(false);
    });
    describe('project boxes', () => {
        const names = (r) => r.rooms.map((b) => [b.name, b.items.map((x) => x.name)]);
        const items = (r) => r.rooms.flatMap((b) => b.items);
        const on = (r) => Object.fromEntries(items(r).flatMap((x) => x.agents.map((a) => [a.key, x.name])));
        const noted = (min, by, p = project) => log(min, by, 'project_logged', { id: p.id, slug: p.slug, key_id: 1, via: 'mcp' });
        const touch = (min, by, id) => call(min, by, 'agent_tasks', 'get', { ref: { id } });
        const note = (title) => Number(conn().prepare("INSERT INTO notes (title, body, created_at, created_by, updated_at, updated_by) VALUES (?, '', ?, 'seed', ?, 'seed')").run(title, iso(1), iso(1)).lastInsertRowid);
        const partOf = (domain, id, p = project) => conn().prepare("INSERT INTO links (from_domain, from_id, to_domain, to_id, rel, created_at, actor) VALUES (?, ?, 'projects', ?, 'part-of', ?, 'seed')").run(domain, String(id), p.slug, iso(1));
        const paper = (slug, title, ...ps) => {
            const id = Number(conn().prepare("INSERT INTO papers (slug, title, status, created_at, updated_at, updated_by) VALUES (?, ?, 'drafting', ?, ?, 'seed')").run(slug, title, iso(1), iso(1)).lastInsertRowid);
            for (const p of ps) conn().prepare('INSERT INTO paper_projects (paper_id, project_id) VALUES (?, ?)').run(id, p.id);
        };
        const forge = (min, by, ref) => call(min, by, 'fernforge_read', 'call', { connector: 'fernforge', ref });
        const pr = (n) => ({ place: 'sam/ferns', number: n, input: 'pull_number' });
        beforeEach(() => {
            conn().exec('DELETE FROM links; DELETE FROM notes; DELETE FROM paper_projects; DELETE FROM papers; DELETE FROM task_prs;');
            connector('fernforge', 'Fern Forge', 0);
            conn().prepare("UPDATE connectors SET item_inputs = ? WHERE name = 'fernforge'").run(JSON.stringify({ place: ['owner', 'repo'], numbers: [{ input: 'pull_number', label: 'PR' }] }));
            conn().prepare('UPDATE projects SET repos = ? WHERE id = ?').run(JSON.stringify([{ url: 'https://x.invalid/sam/ferns', host: 'gitea', owner: 'sam', name: 'ferns' }]), project.id);
        });
        afterAll(() => { conn().exec("DELETE FROM links; DELETE FROM notes; DELETE FROM paper_projects; DELETE FROM papers; DELETE FROM task_prs; UPDATE projects SET repos = '[]'; UPDATE connectors SET personal = 1"); });

        test('what belongs to a project stands in its box: by a field and by a saved link; the rest is a box without a name', () => {
            const id = task('Sort the ferns', 'open', 'moss-bot', 60);
            const n = note('Fern soil'); partOf('notes', n);
            paper('spores', 'On spores', other(), project);
            touch(5, 'fern-bot', id); call(4, 'fern-bot', 'notes', 'get', { ref: { id: n } }); call(3, 'fern-bot', 'papers', 'get', { ref: { slug: 'spores' } }); call(2, 'fern-bot', 'trips', 'get', { ref: { id: trip } });
            // The paper is in two projects: always in the first one
            expect(names(see())).toEqual([[null, ['Fern valley']], ['Quillfern Tools', ['On spores', 'Fern soil', 'Sort the ferns']]]);
        });
        test('a pull request goes with its task, else with its repo, and says its project only where the box does not', () => {
            const id = task('Sort the ferns', 'open', 'moss-bot', 60);
            conn().prepare('UPDATE agent_tasks SET project_id = ? WHERE id = ?').run(other().id, id);
            conn().prepare("INSERT INTO task_prs (task_id, repo, number, head, state, checked_at) VALUES (?, 'sam/ferns', 8, 'fern-branch', 'open', ?)").run(id, iso(1));
            forge(5, 'fern-bot', pr(7)); forge(4, 'fern-bot', pr(8)); forge(3, 'fern-bot', { place: 'sam/unknown' }); forge(2, 'fern-bot', { place: 'sam/ferns' });
            expect(names(see())).toEqual([['Quillfern Tools', ['Details', 'PR #7']], [null, ['sam/unknown']], ['Mosswick', ['PR #8, Quillfern Tools']]]);
        });
        test("the project's own record is two rows, its log and the rest, for reads and changes", () => {
            reads(project.slug, 6); call(5, 'fern-bot', 'projects', 'log', { ref: { slug: project.slug } });
            expect(names(see())).toEqual([['Quillfern Tools', ['Log', 'Details']]]);
            noted(4, 'fern-bot'); log(3, 'fern-bot', 'project_updated', { id: project.id, slug: project.slug, key_id: 1, via: 'mcp' });
            expect(items(see()).map((x) => [x.name, x.change])).toEqual([['Details', true], ['Log', true]]);
            call(1, 'fern-bot', 'projects', 'activity', { ref: { slug: project.slug } });
            expect(items(see()).map((x) => [x.name, x.change])).toEqual([['Log', false], ['Details', true]]);
        });
        test('an agent stands on what it touched last, as long as it has a tile', () => {
            const a = task('Sort the ferns', 'open', 'x', 60); const b = task('Water the ferns', 'open', 'x', 60);
            touch(5, 'fern-bot', a); touch(4, 'moss-bot', a); touch(3, 'fern-bot', b); call(1, 'fern-bot', 'projects', 'list'); // a tool does not move it
            expect(on(see())).toEqual({ 'fern-bot': 'Water the ferns', 'moss-bot': 'Sort the ferns' });
            expect(items(see()).map((x) => [x.name, x.together])).toEqual([['Water the ferns', false], ['Sort the ferns', false]]);
            touch(2, 'moss-bot', b);
            expect(items(see())[0]).toMatchObject({ name: 'Water the ferns', together: true, agents: [{ key: 'fern-bot', name: 'Fern bot', colour: 0 }, { key: 'moss-bot' }] });
            touch(20, 'reed-bot', a); // rests: no tile, no face
            expect(on(see())['reed-bot']).toBeUndefined();
        });
        test('picked up from another: said on the row, not of an agent that went on', () => {
            const a = task('Sort the ferns', 'open', 'x', 60);
            log(4, 'fern-bot', 'agent_task_noted', { id: a, key_id: 1, via: 'mcp' }); touch(2, 'moss-bot', a);
            expect(items(see())[0].pass).toMatchObject({ certain: false, from: { key: 'fern-bot' }, to: { key: 'moss-bot' } });
            reads(project.slug, 1); call(1, 'moss-bot', 'projects', 'get', { ref: { slug: project.slug } });
            expect(items(see()).every((x) => !x.pass)).toBe(true);
        });
        test("an agent's row is always sent and comes first; the others are counted", () => {
            const old = task('The old fern', 'open', 'x', 60); touch(9, 'moss-bot', old);
            for (let i = 0; i < 9; i += 1) touch(8 - i / 2, 'fern-bot', task(`Fern ${i}`, 'open', 'x', 60));
            const [box] = see().rooms;
            expect(box.items.map((x) => x.name)).toEqual(['Fern 8', 'The old fern', 'Fern 7', 'Fern 6', 'Fern 5', 'Fern 4']);
            expect(box.more).toBe(4);
            // More agents than rows, and more boxes than there are places
            conn().exec('DELETE FROM audit_log');
            for (let i = 0; i < 8; i += 1) { touch(5, `bot-${i}`, task(`Own ${i}`, 'open', 'x', 60)); call(5, `far-${i}`, 'notes', 'get', { ref: { id: note(`Loose ${i}`) } }); }
            const r = see();
            expect(Object.keys(on(r))).toHaveLength(16);
            expect(r.rooms).toHaveLength(9);
        });
        test('the order stays while nothing happens, also for calls of the same moment', () => {
            for (let i = 0; i < 5; i += 1) { touch(5, 'fern-bot', task(`Same ${i}`, 'open', 'x', 60)); call(5, 'fern-bot', 'notes', 'get', { ref: { id: note(`Loose ${i}`) } }); }
            const shape = (r) => JSON.stringify(r.rooms.map((b) => [b.id, b.more, b.items.map((x) => x.id)]));
            const first = shape(see());
            for (const s of [1, 20, 60]) expect(shape(feed.build(conn(), all, NOW + s * 1000))).toBe(first);
        });
        test('moves: the calls of the last seconds, oldest first; a tool has no item, and who is hidden or the admin has none', () => {
            const a = task('Sort the ferns', 'open', 'x', 60);
            const s = (sec) => sec / 60;
            touch(s(9), 'fern-bot', a); touch(s(4), 'fern-bot', a); noted(s(3), 'moss-bot'); call(s(2), 'fern-bot', 'hub_search', 'search'); touch(s(1), 'reed-bot', a);
            log(s(1), 'admin', 'project_updated', { id: project.id, slug: project.slug });
            see(); screens.setAgent(conn(), 'reed-bot', { shown: false });
            const r = see(); const id = (n) => items(r).find((x) => x.name === n).id;
            expect(r.moves.map((m) => [m.key, m.item, m.change])).toEqual([['fern-bot', id('Sort the ferns'), false], ['moss-bot', id('Log'), true], ['fern-bot', null, false]]);
            expect(r.moves.map((m) => m.id)).toEqual([...r.moves.map((m) => m.id)].sort((x, y) => x - y));
            expect(conn().prepare('SELECT actor FROM audit_log WHERE id = ?').get(r.moves[0].id).actor).toBe('fern-bot');
            expect(JSON.stringify([r.rooms, r.moves])).not.toMatch(/reed|admin/i);
        });
        test('an answer that is kept is a new one as soon as a call arrives', () => {
            const now = Date.now(); // peek goes by what is recorded, not by NOW
            touch(1, 'fern-bot', task('Sort the ferns', 'open', 'x', 60));
            feed.peek(conn(), all, now); // the first look files the agent
            const kept = feed.peek(conn(), all, now);
            expect(feed.peek(conn(), all, now + 700)).toBe(kept);
            audit.record(conn(), 'fern-bot', 'mcp_call', { tool: 'projects', action: 'get', ok: true, ref: { slug: project.slug } });
            const next = feed.peek(conn(), all, now + 1400);
            expect(next).not.toBe(kept);
            expect(next.data.moves).toHaveLength(1);
        });
        test('nothing leaks, whatever the screen may show', () => {
            const a = task('Zebrafern task', 'open', 'x', 60);
            const n = note('Zebrafern note'); partOf('notes', n, other());
            const m = note('Zebrafern bridge'); partOf('notes', m, other());
            paper('zebrafern-paper', 'Zebrafern paper');
            conn().prepare("INSERT INTO links (from_domain, from_id, to_domain, to_id, rel, created_at, actor) VALUES ('papers', 'zebrafern-paper', 'notes', ?, 'part-of', ?, 'seed')").run(String(m), iso(1));
            const s = (sec) => sec / 60;
            touch(s(4.5), 'fern-bot', a); call(s(4), 'fern-bot', 'papers', 'get', { ref: { slug: 'zebrafern-paper' } }); forge(s(3), 'fern-bot', pr(7)); noted(s(2), 'moss-bot');
            call(s(1), 'fern-bot', 'trips', 'get', { ref: { id: trip } }); call(s(0.5), 'fern-bot', 'notes', 'get', { ref: { id: n } });
            for (const titles of [true, false]) for (const personal of [true, false]) for (const notes of [true, false]) {
                const r = see({ name: 's', titles, personal, notes });
                const text = JSON.stringify(r);
                const ids = [...r.rooms.map((b) => b.id), ...items(r).map((x) => x.id)];
                expect(new Set(ids).size).toBe(ids.length);
                expect(ids.every((x) => /^[0-9a-f]{10}$/.test(x))).toBe(true);
                expect(r.moves).toHaveLength(6);
                expect(r.moves.every((x) => x.item === null || ids.includes(x.item))).toBe(true);
                expect(JSON.stringify([r.rooms, r.moves])).not.toMatch(/"(slug|domain|rec|project)"|notes:|trips:|projects:/);
                if (!titles) {
                    expect(text).not.toMatch(/zebrafern|quillfern|mosswick|fern valley|fern forge|sam\/|PR #/i);
                    expect(r.rooms.every((b) => b.name === null && b.items.length === 1 && b.more === 0)).toBe(true); // nor what belongs together
                }
                if (!personal) {
                    expect(text).not.toMatch(/zebrafern (note|bridge)|fern valley|mosswick/i); // the project of the notes, and of the paper only through one
                    expect(r.rooms.filter((b) => b.items.some((x) => x.name === 'Something personal'))).toMatchObject([{ name: null, more: 0, items: [{ agents: [{ key: 'fern-bot' }], together: false, pass: null }] }]);
                    expect(new Set(r.moves.slice(-2).map((x) => x.item)).size).toBe(1);
                }
                if (titles) expect(r.rooms.find((b) => b.name === 'Quillfern Tools').items.map((x) => x.name).sort()).toEqual(['Log', 'PR #7', 'Zebrafern task']);
                if (titles && personal) expect(r.rooms.find((b) => b.name === 'Mosswick').items.map((x) => x.name)).toEqual(['Zebrafern note', 'Zebrafern paper']);
            }
            conn().prepare("UPDATE connectors SET personal = 1 WHERE name = 'fernforge'").run();
            expect(JSON.stringify(see({ ...all, personal: false }))).not.toMatch(/PR #|fern forge/i);
        });
    });
    test('an agent that is switched off is nowhere, except for a task that waits', () => {
        task('Which fern', 'proposed', 'fern-bot', 5);
        task('Old work', 'done', 'fern-bot', 4);
        reads(project.slug, 2); call(1, 'moss-bot', 'projects', 'list');
        see();
        expect(screens.setAgent(conn(), 'fern-bot', { shown: false })).toMatchObject({ shown: false, name: 'Fern bot' });
        const r = see();
        expect([r.working, r.lanes, r.feed, r.day.lanes].map((x) => x.map((y) => y.key))).toEqual([['moss-bot'], ['moss-bot'], ['moss-bot'], ['moss-bot']]);
        expect(r.day).toMatchObject({ agents: 1, done: 0 });
        expect(r.needs.map((n) => n.title)).toEqual(['Which fern']);
        expect(() => screens.setAgent(conn(), 'fern-bot', { shown: 'no' })).toThrow(expect.objectContaining({ status: 400 }));
    });
});

describe('approving from a screen', () => {
    const app = express().use('/live', require('../routes/live'));
    const status = (id) => conn().prepare('SELECT status FROM agent_tasks WHERE id = ?').get(id).status;
    const rows = (action) => conn().prepare('SELECT actor, detail FROM audit_log WHERE action = ?').all(action).map((r) => ({ actor: r.actor, ...JSON.parse(r.detail) }));
    const desk = (more) => screens.create(conn(), { name: 'Desk', approve: true, ...more });
    const get = (s, id) => request(app).get(`/live/task/${id}`).set('X-Live-Token', s.token);
    const post = (s, id, body) => request(app).post(`/live/task/${id}/approve`).set('X-Live-Token', s.token).send(body);
    const wait = () => { const id = task('Sort the ferns', 'proposed', 'fern-bot', 5); conn().prepare("UPDATE agent_tasks SET brief = 'By size' WHERE id = ?").run(id); return id; };

    test('reads the whole text, approves what was read, and says from where', async () => {
        const s = desk(); const id = wait();
        const t = (await get(s, id).expect(200)).body;
        expect(t).toMatchObject({ kind: 'proposed', title: 'Sort the ferns', brief: 'By size', project: 'Quillfern Tools', by: 'Fern bot' });
        await post(s, id, { rev: t.rev }).expect(200);
        expect(status(id)).toBe('open');
        expect(rows('agent_task_approved')).toEqual([{ actor: 'admin', id, status: 'open', screen: 'Desk' }]);
        expect((await post(s, id, { rev: t.rev }).expect(404)).body.code).toBe('gone');
    });
    test('a screen without the switch, without titles, or that ended can do nothing', async () => {
        const id = wait(); const rev = (await get(desk(), id)).body.rev;
        for (const s of [screens.create(conn(), { name: 'Look' }), desk({ titles: false })]) {
            await get(s, id).expect(403);
            expect((await post(s, id, { rev }).expect(403)).body.code).toBe('view_only');
        }
        const gone = desk(); screens.remove(conn(), gone.id);
        await get(gone, id).expect(401); await post(gone, id, { rev }).expect(401);
        await request(app).post(`/live/task/${id}/approve`).send({ rev }).expect(401);
        const s = desk(); screens.update(conn(), s.id, { approve: false });
        await post(s, id, { rev }).expect(403);
        expect(status(id)).toBe('proposed');
    });
    test('text that changed since it was read is not approved', async () => {
        const s = desk(); const id = wait(); const { rev } = (await get(s, id)).body;
        conn().prepare("UPDATE agent_tasks SET brief = 'Burn them' WHERE id = ?").run(id);
        for (const body of [{ rev }, {}, { rev: null }]) expect((await post(s, id, body).expect(409)).body.code).toBe('changed');
        expect(status(id)).toBe('proposed');
    });
    test('the note of an earlier agent is shown, and is part of what is approved', async () => {
        const s = desk(); const id = wait();
        expect((await get(s, id)).body.handoff).toBeNull();
        const bare = (await get(s, id)).body.rev;
        conn().prepare('INSERT INTO agent_task_log (task_id, at, actor, status, text) VALUES (?, ?, ?, ?, ?)').run(id, iso(1), 'moss-bot', 'open', 'Handoff\nDone: the small ones\nWatch out: burn the big ones');
        const t = (await get(s, id)).body;
        expect(t.handoff).toMatchObject({ by: 'Moss bot', done: 'the small ones', watch: 'burn the big ones' });
        expect((await post(s, id, { rev: bare }).expect(409)).body.code).toBe('changed');
        await post(s, id, { rev: t.rev }).expect(200);
    });
    test('switching titles off takes approving away, also when they come back', () => {
        const s = desk();
        expect(screens.update(conn(), s.id, { titles: false, approve: true }).approve).toBe(false);
        expect(screens.update(conn(), s.id, { titles: true }).approve).toBe(false);
        const bare = desk({ titles: false });
        expect(screens.update(conn(), bare.id, { titles: true }).approve).toBe(false);
    });
    test('only waiting tasks can be read, and a blocked one not approved', async () => {
        const s = desk();
        const blocked = task('Which', 'blocked', 'fern-bot', 5, 'Which fern?');
        const t = (await get(s, blocked).expect(200)).body;
        expect(t).toMatchObject({ kind: 'blocked', reason: 'Which fern?' });
        expect((await post(s, blocked, { rev: t.rev }).expect(409)).body.code).toBe('blocked');
        for (const x of [task('Busy', 'claimed', 'fern-bot', 5), 999999, 'abc', '1e1']) await get(s, x).expect(404);
        expect(status(blocked)).toBe('blocked');
    });
    test('PIN: wrong ones count and lock, a right one starts again, Settings unlocks', async () => {
        const s = desk({ pin: '0427' }); const id = wait(); const { rev } = (await get(s, id)).body;
        expect(JSON.stringify([conn().prepare('SELECT * FROM live_screens').all(), screens.list(conn())])).not.toContain('0427');
        expect((await post(s, id, { rev }).expect(403)).body).toMatchObject({ code: 'wrong_pin', left: 4 });
        for (const [pin, left] of [['1111', 3], [427, 2], [['0427'], 1]]) expect((await post(s, id, { rev, pin }).expect(403)).body.left).toBe(left);
        await post(s, id, { rev, pin: '0427' }).expect(200);
        const second = wait(); const again = (await get(s, second)).body.rev;
        for (let i = 0; i < 4; i++) await post(s, second, { rev: again, pin: '9999' }).expect(403);
        await post(s, second, { rev: again, pin: '9999' }).expect(423);
        expect((await post(s, second, { rev: again, pin: '0427' }).expect(423)).body.code).toBe('locked');
        expect(rows('live_screen_locked')).toEqual([{ actor: 'admin', id: s.id, name: 'Desk' }]);
        expect(JSON.stringify(conn().prepare('SELECT * FROM audit_log').all())).not.toMatch(/0427|9999/);
        expect(status(second)).toBe('proposed');
        expect(screens.update(conn(), s.id, { unlock: true }).locked).toBe(false);
        await post(s, second, { rev: again, pin: '0427' }).expect(200);
    });
    test('a PIN is 4 numbers; null takes it away', () => {
        for (const pin of ['123', '12345', 'abcd', 1234, '']) expect(() => desk({ pin })).toThrow(expect.objectContaining({ status: 400, field: 'pin' }));
        const s = desk({ pin: '0427' });
        expect(screens.update(conn(), s.id, { name: 'Same' }).pin).toBe(true);
        expect(screens.update(conn(), s.id, { pin: null }).pin).toBe(false);
    });
    test('broken JSON gets a short answer', async () => {
        const r = await request(app).post('/live/task/1/approve').set('X-Live-Token', desk().token).set('Content-Type', 'application/json').send('{').expect(400);
        expect(r.body).toEqual({ error: 'Bad request.' });
    });
});

describe('one agent, opened by a tap', () => {
    const app = express().use('/live', require('../routes/live'));
    const get = (s, key) => request(app).get(`/live/agent?key=${encodeURIComponent(key)}`).set('X-Live-Token', s.token);
    const prepare = () => {
        const id = task('Sort the ferns', 'claimed', 'fern-bot', 10, 'Half sorted');
        conn().prepare("UPDATE agent_tasks SET brief = 'By size, then colour' WHERE id = ?").run(id);
        call(3, 'fern-bot', 'projects', 'get', { ref: { slug: project.slug } });
        call(2, 'fern-bot', 'trips', 'get', { ref: { id: trip } });
    };

    test('gives the task, what was written and the hour', async () => {
        prepare();
        const d = (await get(screens.create(conn(), { name: 'D', personal: true }), 'fern-bot').expect(200)).body;
        expect(d).toMatchObject({ name: 'Fern bot', brief: 'By size, then colour', task: { title: 'Sort the ferns' }, reads: 2, changes: 0 });
        expect(d.wrote.map((n) => n.text)).toEqual(['Half sorted']);
        expect(d.events.map((e) => e.title)).toEqual(['Fern valley', 'Quillfern Tools']);
    });
    test('keeps to the switches of the screen', async () => {
        prepare();
        const body = async (more) => JSON.stringify((await get(screens.create(conn(), { name: 'D', ...more }), 'fern-bot').expect(200)).body);
        expect(await body({})).not.toMatch(/valley|trip/i);
        expect(await body({ notes: false })).not.toMatch(/By size|Half/);
        expect(await body({ titles: false })).not.toMatch(/Sort|By size|Half|Quillfern|valley/);
    });
    test('nothing for a switched-off agent, the admin, a stranger or a dead link', async () => {
        prepare();
        log(1, 'admin', 'project_updated', { id: project.id });
        const s = screens.create(conn(), { name: 'D' });
        await get(s, 'nobody').expect(404);
        await get(s, 'admin').expect(404);
        see();
        screens.setAgent(conn(), 'fern-bot', { shown: false });
        await get(s, 'fern-bot').expect(404);
        screens.remove(conn(), s.id);
        await get(s, 'fern-bot').expect(401);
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
        expect(r.body.screen).toEqual({ name: 'Desk', sees: '110', approve: false, pin: false, locked: false, view: 'tiles', views: ['tiles', 'map', 'transit'] });
        screens.remove(conn(), s.id);
        await request(app).get('/live/data').set('X-Live-Token', s.token).expect(401);
        // The page that stays open, and the screen it holds in a frame
        const shell = await request(app).get('/live/').expect(200);
        expect(shell.text).toMatch(/shell\.js\?v=[0-9a-f]{12}"/);
        expect(shell.headers['content-security-policy']).toContain("frame-ancestors 'none'");
        expect(shell.headers['x-frame-options']).toBe('DENY');
        expect(shell.headers['content-security-policy']).toContain("frame-src 'self'");
        const page = await request(app).get('/live/screen.html').expect(200);
        expect(page.headers['content-security-policy']).not.toContain('frame-src');
        expect(page.headers['x-frame-options']).toBe('SAMEORIGIN');
        expect(page.headers['content-security-policy']).toContain("frame-ancestors 'self'");
        expect(page.headers['content-security-policy']).toContain("default-src 'none'");
        expect(page.text).not.toMatch(/<script(?! src="(?:faces|scene|map|layout|transit|live)\.js\?v=)/);
        expect(page.text).toContain(`map.js?v=${page.text.match(/live\.js\?v=([0-9a-f]{12})"/)[1]}`);
        const v = page.text.match(/live\.js\?v=([0-9a-f]{12})"/)[1];
        expect(page.text).toContain(`live.css?v=${v}`);
        expect(page.text).toContain(`faces.js?v=${v}`);
        expect(page.headers['cache-control']).toBe('no-cache');
        expect(r.body.version).toBe(v);
        await request(app).get(`/live/live.js?v=${v}`).expect(200);
        await request(app).get('/live').expect(302).expect('Location', '/live/');
    });
    describe('stream', () => {
        const http = require('http');
        const { closeStreams } = require('../routes/live');
        const { count, PER_SCREEN_MAX } = require('../routes/live/stream');
        let server;
        beforeAll((done) => { server = express().use(require('compression')()).use('/live', require('../routes/live')).listen(0, done); });
        afterAll((done) => { closeStreams(); server.close(done); });
        const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); expect(ok()).toBe(true); };
        function listen(token) {
            const s = { lines: [], closed: false, status: 0 };
            s.req = http.get({ port: server.address().port, path: '/live/stream', headers: { 'X-Live-Token': token, 'Accept-Encoding': 'gzip' } }, (res) => {
                Object.assign(s, { status: res.statusCode, headers: res.headers });
                let rest = '';
                res.on('data', (b) => { const l = (rest + b).split('\n'); rest = l.pop(); s.lines.push(...l.map((x) => JSON.parse(x))); });
                res.on('close', () => { s.closed = true; });
            }).on('error', () => { s.closed = true; });
            return s;
        }
        test('a change of view reaches an open screen at the next look, with the same data', async () => {
            const screen = screens.create(conn(), { name: 'Hall' });
            const s = listen(screen.token);
            await until(() => s.lines.length === 1);
            expect(s.lines[0].screen).toMatchObject({ view: 'tiles', views: ['tiles', 'map', 'transit'] });
            screens.update(conn(), screen.id, { view: 'map' });
            await until(() => s.lines.length === 2);
            expect(s.lines[1].screen.view).toBe('map');
            expect(s.lines[1].feed).toEqual(s.lines[0].feed);
            screens.remove(conn(), screen.id);
            await until(() => s.closed);
        });
        test('sends at once, again when something happens, and not in between; switching off ends it', async () => {
            const screen = screens.create(conn(), { name: 'Desk' });
            const s = listen(screen.token);
            await until(() => s.lines.length === 1);
            expect(s.headers['content-encoding']).toBeUndefined();
            expect(s.lines[0]).toMatchObject({ screen: { name: 'Desk' }, version: expect.any(String) });
            await new Promise((r) => setTimeout(r, 1600));
            expect(s.lines).toHaveLength(1);
            conn().prepare('INSERT INTO audit_log (at, actor, action, detail) VALUES (?, ?, ?, ?)').run(new Date().toISOString(), 'fern-bot', 'mcp_call', JSON.stringify({ tool: 'projects', action: 'list', ok: true }));
            await until(() => s.lines.length === 2);
            expect(s.lines[1].feed[0].what).toBe('projects');
            screens.remove(conn(), screen.id);
            await until(() => s.closed);
            expect(s.lines[2]).toEqual({ ended: true });
            expect(count()).toBe(0);
        });
        test('needs a live link, has a limit per screen, and forgets a screen that leaves', async () => {
            const bad = listen('live_nope');
            await until(() => bad.status === 401);
            const { token } = screens.create(conn(), { name: 'Desk' });
            const many = Array.from({ length: PER_SCREEN_MAX }, () => listen(token));
            await until(() => many.every((s) => s.lines.length));
            const extra = http.get({ port: server.address().port, path: '/live/stream', headers: { 'X-Live-Token': token } });
            expect(await new Promise((r) => extra.on('response', (res) => { res.resume(); r(res.statusCode); }))).toBe(429);
            many.forEach((s) => s.req.destroy());
            await until(() => count() === 0);
        });
        test('shutting down closes them', async () => {
            const s = listen(screens.create(conn(), { name: 'Desk' }).token);
            await until(() => s.lines.length === 1);
            closeStreams();
            await until(() => s.closed);
        });
    });
    test('the page script parses (it is served as it is, without a build)', () => {
        for (const name of ['faces.js', 'scene.js', 'map.js', 'layout.js', 'transit.js', 'live.js', 'shell.js']) {
            const file = require('path').join(__dirname, '../routes/live/page', name);
            expect(() => new (require('vm').Script)(require('fs').readFileSync(file, 'utf8'))).not.toThrow();
        }
    });
    test('only the screen in the frame reloads itself; the page that keeps the display on never does', () => {
        const read = (f) => require('fs').readFileSync(require('path').join(__dirname, '../routes/live/page', f), 'utf8');
        expect(read('shell.js')).not.toMatch(/location\.(reload|replace|assign|href)/);
        expect(read('live.js')).not.toContain('wakeLock');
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

describe('views', () => {
    const app = express().use('/live', require('../routes/live'));
    const keep = (r) => { const { view, last_seen_at, ...rest } = r; return rest; };
    test('a screen shows tiles at first; only a view that exists can be chosen', () => {
        const s = screens.create(conn(), { name: 'Desk' });
        expect(s).toMatchObject({ view: 'tiles', views: ['tiles', 'map', 'transit'] });
        expect(screens.update(conn(), s.id, { view: 'map' }).view).toBe('map');
        expect(screens.update(conn(), s.id, { name: 'Desk 2' }).view).toBe('map');
        for (const v of ['junk', '', 3, null]) {
            expect(() => screens.update(conn(), s.id, { view: v })).toThrow(/tiles, map or transit/);
            expect(() => screens.create(conn(), { name: 'Bad', view: v })).toThrow(/tiles, map or transit/);
        }
        expect(conn().prepare('SELECT view FROM live_screens WHERE id = ?').get(s.id).view).toBe('map');
        // Tiles and map are both fine without titles
        expect(screens.create(conn(), { name: 'Quiet', titles: false, view: 'map' }).view).toBe('map');
        expect(screens.update(conn(), s.id, { titles: false, view: 'tiles' })).toMatchObject({ view: 'tiles', titles: false });
    });
    test('transit needs titles: without them it is refused, not offered, and falls back to tiles', () => {
        const s = screens.create(conn(), { name: 'Desk', view: 'transit' });
        expect(s.view).toBe('transit');
        expect(screens.update(conn(), s.id, { titles: false })).toMatchObject({ view: 'tiles', views: ['tiles', 'map'] });
        expect(() => screens.update(conn(), s.id, { view: 'transit' })).toThrow(/needs titles/);
        expect(() => screens.create(conn(), { name: 'Quiet', titles: false, view: 'transit' })).toThrow(/needs titles/);
    });
    test('the POST saves the view with the screen’s token and changes nothing else', async () => {
        const s = screens.create(conn(), { name: 'Desk', pin: '0427' });
        const before = conn().prepare('SELECT * FROM live_screens WHERE id = ?').get(s.id);
        await request(app).post('/live/view').send({ view: 'map' }).expect(401);
        await request(app).post('/live/view').set('X-Live-Token', 'live_nope').send({ view: 'map' }).expect(401);
        await request(app).post('/live/view').set('X-Live-Token', s.token).send({ view: 'junk' }).expect(400);
        await request(app).post('/live/view').set('X-Live-Token', s.token).type('json').send('{').expect(400);
        expect(conn().prepare('SELECT view FROM live_screens WHERE id = ?').get(s.id).view).toBe('tiles');
        const r = await request(app).post('/live/view').set('X-Live-Token', s.token).send({ view: 'map', name: 'Other', show_titles: 0, can_approve: 1 }).expect(200);
        expect(r.body).toEqual({ view: 'map' });
        const after = conn().prepare('SELECT * FROM live_screens WHERE id = ?').get(s.id);
        expect(after.view).toBe('map');
        expect(keep(after)).toEqual(keep(before));
    });
    test('two screens with the same switches can show different views, and only the one on the map gets what is on it', () => {
        const a = screens.create(conn(), { name: 'Desk' }); const b = screens.create(conn(), { name: 'Wall' });
        screens.update(conn(), b.id, { view: 'map' });
        const sa = screens.resolve(conn(), a.token), sb = screens.resolve(conn(), b.token);
        expect(feed.current(conn(), sa, NOW).screen.view).toBe('tiles');
        expect(feed.current(conn(), sb, NOW).screen.view).toBe('map');
        expect(feed.peek(conn(), sa).data).not.toHaveProperty('map');
        expect(feed.peek(conn(), sb).data).toHaveProperty('map.rev');
        expect(feed.peek(conn(), sb)).toBe(feed.peek(conn(), sb));
    });
});

describe('transit', () => {
    const T = { ...all, view: 'transit' };
    const lines = (screen = T, now = NOW) => feed.build(conn(), screen, now).transit;
    const names = (t) => t.lines.flatMap((l) => l.stations.map((s) => s.name));
    const touch = (min, id, actor = 'fern-bot') => call(min, actor, 'agent_tasks', 'get', { ref: { id } });
    const own = (title, project_id = project.id) => { const id = task(title, 'open', 'seed', 5000); conn().prepare('UPDATE agent_tasks SET project_id = ? WHERE id = ?').run(project_id, id); return id; };
    const HALF = 30;

    test('a note linked to one project is a station on its line; with two or none it stays with the papers and notes', () => {
        conn().exec('DELETE FROM links; DELETE FROM notes;');
        const other = conn().prepare('SELECT * FROM projects WHERE id != ? LIMIT 1').get(project.id) || (() => { conn().prepare("INSERT INTO projects (slug, title, created_at, updated_at) VALUES ('second-den', 'Second Den', ?, ?)").run(iso(1), iso(1)); return conn().prepare("SELECT * FROM projects WHERE slug = 'second-den'").get(); })();
        const note = (title, ...ps) => { const id = Number(conn().prepare("INSERT INTO notes (title, body, created_at, created_by, updated_at, updated_by) VALUES (?, '', ?, 'seed', ?, 'seed')").run(title, iso(1), iso(1)).lastInsertRowid); for (const p of ps) conn().prepare("INSERT INTO links (from_domain, from_id, to_domain, to_id, rel, created_at, actor) VALUES ('notes', ?, 'projects', ?, 'about', ?, 'seed')").run(String(id), p.slug, iso(1)); return id; };
        for (const [i, id] of [note('One den', project), note('Two dens', project, other), note('No den')].entries()) call(9 - i, 'fern-bot', 'notes', 'get', { ref: { id } });
        const seen = { ...T, personal: true, notes: true };
        expect(lines(seen).lines.map((l) => [l.name, l.stations.map((x) => x.name)])).toEqual(expect.arrayContaining([['Quillfern Tools', ['One den']], ['Papers and notes', ['Two dens', 'No den']]]));
        conn().exec('DELETE FROM links; DELETE FROM notes;');
    });
    test('a line for each project, first touched first, with who stands there; only for this view', () => {
        touch(9, own('Mossy gate')); touch(5, own('Loose plank', null)); touch(2, own('Reed roof'));
        const t = lines();
        expect(t.lines.map((l) => [l.name, l.stations.map((s) => s.name)])).toEqual([['Quillfern Tools', ['Mossy gate', 'Reed roof']], ['Papers and notes', ['Loose plank']]]);
        expect(t.lines[0].stations[1]).toMatchObject({ kind: 'task', agents: ['fern-bot'], helpers: [], change: false });
        expect(JSON.stringify(t)).not.toMatch(/agent_tasks|"rec"|"key"/);
        expect(see()).not.toHaveProperty('transit');
        expect(see({ ...all, view: 'map' })).not.toHaveProperty('transit');
        expect(see(T)).not.toHaveProperty('map');
        // Touched again it keeps its place
        touch(1, Number(conn().prepare("SELECT id FROM agent_tasks WHERE title = 'Mossy gate'").get().id));
        expect(names(lines())).toEqual(['Mossy gate', 'Reed roof', 'Loose plank']);
    });
    test('four half hours with work count, a night does not', () => {
        const night = 20 * HALF;
        for (let i = 0; i < 6; i += 1) touch(i * HALF + (i > 1 ? night : 0), own(`Stone ${i}`));
        expect(names(lines()).sort()).toEqual(Array.from({ length: 4 }, (_, i) => `Stone ${i}`).sort());
    });
    test('at most 35 stations and 5 lines, the oldest leave, never one somebody stands on', () => {
        touch(50, own('Old bench'), 'reed-bot');
        signals.record(conn(), { id: 1, agent: 'reed-bot' }, { machine: 'Nowhere', events: [{ id: 'a', state: 'start', ago: 1000, kind: 'testing' }] }, NOW);
        for (let i = 0; i < 40; i += 1) touch(45 - i, own(`Pebble ${i}`));
        const t = names(lines());
        expect(t).toHaveLength(35);
        expect(t).toEqual(expect.arrayContaining(['Old bench', 'Pebble 39']));
        expect(t).not.toContain('Pebble 3');
        for (let i = 0; i < 6; i += 1) touch(0.5, own(`Leaf ${i}`, projects.create(conn(), { title: `Grove ${i}`, status: 'active' }, 'seed').id));
        expect(lines().lines).toHaveLength(5);
        expect(names(lines())).toContain('Old bench');
    });
    test('folders stay after their steps are forgotten', () => {
        machines.create(conn(), { name: 'Transitbox', kind: 'device' }, 'seed');
        projects.create(conn(), { title: 'Fernway', status: 'active', locations: [{ host: 'Transitbox', path: '/srv/fernway' }] }, 'seed');
        signals.record(conn(), { id: 1, agent: 'fern-bot' }, { machine: 'Transitbox', events: [{ id: 'a', state: 'start', ago: 0, kind: 'editing', folder: '/srv/fernway/bridge' }] }, NOW);
        expect(lines().lines[0]).toMatchObject({ name: 'Fernway', stations: [{ name: 'bridge', kind: 'folder', agents: ['fern-bot'] }] });
        expect(names(lines(T, NOW + 3 * 3600000))).toEqual(['bridge']);
        conn().prepare("INSERT INTO live_agents (key_name, shown, colour) VALUES ('fern-bot', 0, 0) ON CONFLICT (key_name) DO UPDATE SET shown = 0").run();
        expect(lines().lines).toEqual([]);
    });
    test('privacy: nothing without titles, nothing personal, nothing of a hidden agent', () => {
        touch(5, own('Mossy gate')); touch(4, own('Hidden hatch'), 'reed-bot');
        call(3, 'fern-bot', 'trips', 'get', { ref: { id: trip } });
        expect(JSON.stringify(lines())).toMatch(/Fern valley/);
        const t = JSON.stringify(lines({ ...T, personal: false }));
        expect(t).toMatch(/Mossy gate/);
        expect(t).not.toMatch(/Fern valley|trip|personal/i);
        expect(see({ ...T, titles: false })).not.toHaveProperty('transit');
        screens.agentsFor(conn(), ['reed-bot']);
        conn().prepare("UPDATE live_agents SET shown = 0 WHERE key_name = 'reed-bot'").run();
        expect(JSON.stringify(lines())).not.toMatch(/Hidden hatch|reed-bot/);
    });
});

describe('own work', () => {
    let den;
    const step = (id, min, kind, more = {}, state = 'start', key = 'fern-bot') => signals.record(conn(), { id: 1, agent: key }, { machine: 'Denbox', events: [{ id, state, ago: min * 60000, kind, folder: null, sub: false, ...more }] }, NOW);
    const at = (dir) => ({ folder: `/srv/den/${dir}` });
    const boxes = (s = see()) => s.rooms.map((r) => [r.name, r.items.map((x) => [x.name, x.agents.map((a) => a.key)])]);
    test('a long step that goes on says where the agent is, also when a short one began and ended after it', () => {
        step('long', 1, 'testing', at('tests')); step('short', 0.5, 'reading', at('src')); step('short', 0.4, 'reading', at('src'), 'end');
        expect(boxes()).toEqual([['Badger Den', [['tests', ['fern-bot']]]]]);
    });
    test('a list of steps: two numbers of the one that changed last, gone when it is finished, cleared, old or not a number', () => {
        const card = (min, done, total, by = 'aa11') => signals.record(conn(), { id: 1, agent: 'fern-bot' }, { machine: 'Denbox', events: [{ id: `c${min}`, state: 'end', ago: min * 60000, kind: 'steps', done, total, by }] }, NOW);
        const steps = (now = NOW) => { const w = feed.build(conn(), all, now).working.find((x) => x.key === 'fern-bot'); return w && w.steps; };
        step('w', 0.1, 'testing');
        expect(steps()).toBeNull();
        card(9, 2, 6); card(8, 0, 4, 'bb22');
        expect(steps()).toEqual({ done: 0, total: 4 });
        card(7, 4, 4, 'bb22');
        expect(steps()).toEqual({ done: 2, total: 6 });
        card(7.5, 3, 4, 'bb22'); // late: it was finished since
        expect(steps()).toEqual({ done: 2, total: 6 });
        card(6, 7, 6); card(5, 'x', 6); card(4, 1, 6, 'No mark!'); card(10, 1, 6);
        expect(steps()).toEqual({ done: 2, total: 6 });
        expect(signals.progress('fern-bot', NOW + 52 * 60000)).toBeNull();
        card(3, 0, 0);
        expect(steps()).toBeNull();
        expect(signals.recent('fern-bot', NOW)).toHaveLength(1);
    });
    test('the timeline: when an agent worked by itself, its tests apart, also for one that made no call to the hub', () => {
        for (const [id, from, to, kind] of [['a', 40, 38, 'editing'], ['b', 37, 35, 'testing'], ['c', 20, 19, 'reading']]) { step(id, from, kind); step(id, to, kind, {}, 'end'); }
        step('d', 4, 'building');
        const ago = (list) => list.map(([x, y, on]) => [(NOW - x) / 60000, (NOW - y) / 60000, on]);
        const lane = see({ ...all, titles: false }).lanes.find((l) => l.key === 'fern-bot');
        expect(ago(lane.work)).toEqual([[40, 35, false], [20, 19, false], [4, 0, true]]);
        expect(ago(lane.long)).toEqual([[37, 35, false], [4, 0, true]]);
        expect(lane.bars.map((b) => [(NOW - b.from) / 60000, (NOW - b.to) / 60000, b.on])).toEqual([[40, 35, false], [20, 19, false], [4, 0, true]]);
        conn().prepare("INSERT INTO live_agents (key_name, shown, colour) VALUES ('fern-bot', 0, 0) ON CONFLICT (key_name) DO UPDATE SET shown = 0").run();
        expect(JSON.stringify(see())).not.toMatch(/fern-bot/);
        conn().prepare("UPDATE live_agents SET shown = 1 WHERE key_name = 'fern-bot'").run();
    });
    test('an opened agent: its own boxes with every folder of the hour, its helper where it works, and nobody else', () => {
        for (const [i, d] of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].entries()) { step(`x${d}`, 30 - i, 'reading', at(d)); step(`x${d}`, 29.5 - i, 'reading', at(d), 'end'); }
        step('m', 0.2, 'editing', at('src')); step('s', 0.1, 'testing', { ...at('tests'), sub: true, by: 'h1' }); step('o', 0.1, 'reading', at('other'), 'start', 'oak-bot');
        const d = feed.detail(conn(), all, 'fern-bot', NOW);
        const rows = d.rooms.find((r) => r.name === 'Badger Den').items.filter((x) => x.folder);
        expect(rows.map((x) => x.name).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'src', 'tests']);
        expect(rows.filter((x) => x.agents.length).map((x) => x.name)).toEqual(['src']);
        expect(rows.filter((x) => x.helpers.length).map((x) => x.name)).toEqual(['tests']);
        expect(JSON.stringify(d.rooms)).not.toMatch(/oak-bot/);
        const bare = JSON.stringify(feed.detail(conn(), { ...all, titles: false }, 'fern-bot', NOW).rooms);
        expect(bare).not.toMatch(/Badger|src|tests/);
    });
    beforeAll(() => {
        machines.create(conn(), { name: 'Denbox', kind: 'device' }, 'seed');
        den = projects.create(conn(), { title: 'Badger Den', status: 'active', locations: [{ host: 'Denbox', path: '/srv/den' }] }, 'seed');
    });
    const read = (min, key = 'fern-bot') => call(min, key, 'projects', 'get', { ref: { slug: project.slug } });

    test('the folder it works in is a row of the project, one per agent, and the newest of call and step decides where it stands', () => {
        read(5);
        step('a', 2, 'editing', at('routes/live')); step('a', 1.9, 'editing', at('routes/live'), 'end');
        const first = see();
        expect(boxes(first)).toEqual([['Badger Den', [['routes/live', ['fern-bot']]]], ['Quillfern Tools', [['Details', []]]]]);
        const row = first.rooms[0].items[0];
        expect(row).toMatchObject({ folder: true, kind: 'editing', running: false });
        step('b', 1, 'testing', at('tests'));
        const next = see();
        expect(next.rooms[0].items).toEqual([expect.objectContaining({ id: row.id, name: 'tests', kind: 'testing', running: true })]);
        expect(next.working[0].work).toMatchObject({ kind: 'testing', folder: 'tests', project: 'Badger Den', running: true, helpers: [] });
        read(0.5);
        expect(Object.fromEntries(boxes())).toEqual({ 'Quillfern Tools': [['Details', ['fern-bot']]], 'Badger Den': [['tests', []]] });
    });
    test('a long step keeps an agent awake; a silent one leaves, and a folder row before it', () => {
        read(50);
        step('a', 12, 'testing', at('tests'));
        expect(see().working[0].work.running).toBe(true);
        step('a', 4, 'testing', at('tests'), 'end');
        expect(see().working[0].work).toMatchObject({ running: false, at: NOW - 4 * 60000 });
        expect(JSON.stringify(see().rooms)).not.toContain('"tests"');
        expect(feed.build(conn(), all, NOW + 7 * 60000).working).toEqual([]);
    });
    test('an agent seen only by its own work has a tile and a face', () => {
        step('a', 1, 'reading', at('src'));
        const s = see();
        expect(s.working).toEqual([expect.objectContaining({ key: 'fern-bot', name: 'Fern bot', head: null, recent: [] })]);
        expect(boxes(s)).toEqual([['Badger Den', [['src', ['fern-bot']]]]]);
    });
    describe('helpers', () => {
        const by = (mark, dir) => ({ sub: true, by: mark, ...(dir ? at(dir) : {}) });
        const moss = { folder: '/srv/moss/web/search' };
        const work = (s = see()) => s.working[0].work;
        const rows = (s = see()) => Object.fromEntries(s.rooms.flatMap((r) => r.items.filter((x) => x.folder).map((x) => [`${r.name}/${x.name}`, [x.agents.map((a) => a.key), x.helpers.map((h) => h.kind)]])));
        const row = (s, name) => s.rooms.flatMap((r) => r.items).find((x) => x.name === name);
        beforeAll(() => projects.create(conn(), { title: 'Mosswater', status: 'active', locations: [{ host: 'Denbox', path: '/srv/moss' }] }, 'seed'));

        test('two in different projects and one beside its agent, whose place is its own', () => {
            step('a', 1, 'editing', at('routes'));
            step('b', 0.5, 'reading', by('aaaa1111', 'routes')); step('c', 0.4, 'testing', by('bbbb2222', 'tests')); step('d', 0.3, 'building', { ...by('cccc3333'), ...moss });
            const s = see();
            expect(rows(s)).toEqual({ 'Badger Den/routes': [['fern-bot'], ['reading']], 'Badger Den/tests': [[], ['testing']], 'Mosswater/web/search': [[], ['building']] });
            expect(work(s)).toMatchObject({ kind: 'editing', folder: 'routes', project: 'Badger Den', waiting: false, helperCount: 3 });
            const id = expect.stringMatching(/^[0-9a-f]{10}$/);
            expect(work(s).helpers).toEqual([
                { id, kind: 'building', folder: 'web/search', project: 'Mosswater', at: NOW - 18000, running: true },
                { id, kind: 'testing', folder: 'tests', project: 'Badger Den', at: NOW - 24000, running: true },
                { id, kind: 'reading', folder: 'routes', project: 'Badger Den', at: NOW - 30000, running: true },
            ]);
            expect(new Set(work(s).helpers.map((h) => h.id)).size).toBe(3);
            expect(row(s, 'web/search').helpers).toEqual([{ id: work(s).helpers[0].id, key: 'fern-bot', colour: s.working[0].colour, kind: 'building' }]);
            expect(row(s, 'web/search')).toMatchObject({ kind: 'building', running: true });
            expect(JSON.stringify(s)).not.toMatch(/aaaa1111|bbbb2222|cccc3333|"by"/);
        });
        test('two in one folder share a row, and a helper takes its row along', () => {
            step('a', 1, 'reading', by('aaaa1111', 'src')); step('b', 0.9, 'testing', by('bbbb2222', 'src'));
            const one = see();
            expect(rows(one)).toEqual({ 'Badger Den/src': [[], ['testing', 'reading']] });
            step('a', 0.6, 'reading', by('aaaa1111'), 'end'); step('c', 0.5, 'editing', by('aaaa1111', 'docs'));
            const two = see();
            expect(rows(two)).toEqual({ 'Badger Den/src': [[], ['testing']], 'Badger Den/docs': [[], ['editing']] });
            expect(row(two, 'docs').id).toBe(row(one, 'src').id);
            expect(row(two, 'docs').helpers[0].id).toBe(row(one, 'src').helpers[1].id);
        });
        test('one that ended stays for a minute, one that lost its end as long as such a step may take', () => {
            step('own', 0.1, 'editing', at('routes'));
            step('a', 3, 'testing', by('aaaa1111', 'tests')); step('a', 0.9, 'testing', by('aaaa1111'), 'end');
            step('b', 1.9, 'reading', by('bbbb2222', 'src'));
            expect(work().helpers.map((h) => [h.kind, h.running])).toEqual([['reading', true], ['testing', false]]);
            const later = feed.build(conn(), all, NOW + 0.2 * 60000);
            expect(work(later)).toMatchObject({ helpers: [], helperCount: 0 });
            expect(Object.keys(rows(later))).toEqual(['Badger Den/routes']);
        });
        test('an old sender without marks: all of them are one', () => {
            step('a', 1, 'testing', { ...at('tests'), sub: true }); step('b', 0.9, 'reading', { sub: true });
            expect(work()).toMatchObject({ helperCount: 1, helpers: [{ kind: 'reading' }] });
            expect(rows()).toEqual({ 'Badger Den/tests': [[], ['reading']] });
        });
        test('at most four are sent, those that came last, and their order stays', () => {
            for (let i = 0; i < 6; i += 1) step(`s${i}`, 1 - i / 10, 'testing', by(`mark${i}`, `dir${i}`));
            const s = see();
            const ids = work(s).helpers.map((h) => h.id);
            expect(work(s).helperCount).toBe(6);
            expect(work(s).helpers.map((h) => h.folder)).toEqual(['dir5', 'dir4', 'dir3', 'dir2']);
            expect(Object.keys(rows(s)).sort()).toEqual(['Badger Den/dir2', 'Badger Den/dir3', 'Badger Den/dir4', 'Badger Den/dir5']);
            step('more', 0.05, 'editing', by('mark3', 'dir3')); step('first', 0.04, 'editing', by('mark0', 'dir0'));
            expect(work().helpers.map((h) => h.id)).toEqual(ids);
        });
        test('an agent that waits for its helpers is at work, with its own last step or none', () => {
            step('h', 11, 'testing', by('aaaa1111', 'tests'));
            expect(see().working[0]).toMatchObject({ key: 'fern-bot', last: NOW, work: { kind: null, folder: null, project: null, at: null, running: false, waiting: true, helperCount: 1 } });
            step('own', 14, 'editing', at('routes')); step('own', 13, 'editing', at('routes'), 'end');
            expect(see().working[0]).toMatchObject({ last: NOW, work: { kind: 'editing', folder: 'routes', at: NOW - 13 * 60000, waiting: true } });
            read(30);
            expect(see().working[0]).toMatchObject({ last: NOW, work: { waiting: true } });
            read(0.2); // it did something itself
            expect(work().waiting).toBe(false);
        });
        test('an agent that finished its task while a helper goes on does not leave', () => {
            step('h', 9, 'testing', by('aaaa1111', 'tests'));
            const id = task('Rake the moss', 'done', 'fern-bot', 5);
            conn().prepare("INSERT INTO agent_task_log (task_id, at, actor, status) VALUES (?, ?, 'fern-bot', 'done')").run(id, iso(5));
            log(5, 'fern-bot', 'agent_task_done', { id, key_id: 1 });
            expect(see().working).toEqual([expect.objectContaining({ key: 'fern-bot', done: null, work: expect.objectContaining({ waiting: true, helperCount: 1 }) })]);
        });
        test('a move says which helper it was, and goes to the row of that one', () => {
            step('a', 0.05, 'editing', at('routes')); step('b', 0.04, 'testing', by('aaaa1111', 'tests')); step('c', 0.03, 'reading', by('bbbb2222', 'routes')); step('d', 0.02, 'running', by('aaaa1111'));
            const s = see();
            const [reads, tests] = work(s).helpers.map((h) => h.id);
            expect(s.moves.map((m) => [m.key, m.kind, m.helper, m.item])).toEqual([
                ['fern-bot', 'editing', undefined, row(s, 'routes').id], ['fern-bot', 'testing', tests, row(s, 'tests').id], ['fern-bot', 'reading', reads, row(s, 'routes').id], ['fern-bot', 'running', tests, null]]);
            expect(s.moves.every((m, i) => !i || m.id > s.moves[i - 1].id)).toBe(true);
        });
        test('what a screen may not see is not said of helpers either', () => {
            read(5); step('own', 1, 'editing', at('routes')); step('a', 0.05, 'testing', { ...by('aaaa1111'), ...moss });
            const quiet = /badger|mosswater|web\/search|routes|"folder":true|aaaa1111/i;
            for (const personal of [true, false]) {
                const bare = see({ ...all, titles: false, personal });
                expect(JSON.stringify(bare)).not.toMatch(quiet);
                expect(work(bare).helpers).toEqual([{ id: expect.any(String), kind: 'testing', folder: null, project: null, at: NOW - 3000, running: true }]);
                expect(bare.moves).toEqual([expect.objectContaining({ helper: work(bare).helpers[0].id, item: null })]);
            }
            expect(rows(see({ ...all, personal: false, notes: false }))).toHaveProperty(['Mosswater/web/search']);
            const domains = require('../services/domains');
            domains.setEnabled(conn(), 'projects', false, 'seed');
            try { expect(JSON.stringify(see())).not.toMatch(/mosswater|web\/search/i); } finally { domains.setEnabled(conn(), 'projects', true, 'seed'); }
            screens.setAgent(conn(), 'fern-bot', { shown: false });
            expect(JSON.stringify(see())).not.toMatch(/fern-bot|mosswater|"helper":|aaaa1111/i);
        });
    });
    test('steps are moves of their own, a folder outside every project moves nobody, and a search is known as one', () => {
        call(0.05, 'fern-bot', 'hub_search', undefined);
        step('a', 0.04, 'reading', at('src')); step('b', 0.02, 'running', { folder: '/srv/secret/place' });
        const s = see();
        const row = s.rooms.flatMap((r) => r.items).find((x) => x.folder).id;
        expect(s.moves.map((m) => [m.kind, m.item, m.search])).toEqual([[undefined, null, true], ['reading', row, undefined], ['running', null, undefined]]);
        expect(s.moves[2].id).toBeGreaterThan(s.moves[1].id);
        expect(JSON.stringify(s)).not.toContain('secret');
    });
    test('without titles only the kind of work, and nothing of an agent that is switched off', () => {
        read(5); step('a', 0.05, 'editing', at('routes/live'));
        const bare = see({ ...all, titles: false });
        expect(bare.working[0].work).toEqual({ kind: 'editing', folder: null, project: null, at: NOW - 3000, running: true, helpers: [], helperCount: 0, waiting: false });
        expect(JSON.stringify(bare)).not.toMatch(/badger|routes\/live|"folder":true/i);
        screens.setAgent(conn(), 'fern-bot', { shown: false });
        expect(JSON.stringify(see())).not.toMatch(/fern-bot|badger/i);
    });
    test('a step makes a new answer without reading the log again', () => {
        read(1); see(); // the first answer gives the agent its colour
        const one = feed.peek(conn(), all, NOW);
        expect(feed.peek(conn(), all, NOW + 1)).toBe(one);
        const spy = jest.spyOn(conn(), 'prepare');
        step('a', 0.01, 'editing', at('src'));
        const two = feed.peek(conn(), all, NOW + 2);
        expect(two).not.toBe(one);
        expect(two.data.working[0].work.kind).toBe('editing');
        expect(spy.mock.calls.some(([q]) => /FROM audit_log WHERE at >=/.test(q))).toBe(false);
        spy.mockRestore();
    });
});
