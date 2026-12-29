process.env.HUB_DB_FILE = ':memory:';
process.env.DIGEST_TZ = ((h) => (h < 0 ? `Etc/GMT+${-h}` : `Etc/GMT-${h}`))(12 - new Date().getUTCHours());

// The live map: places that never move, and what each kind of screen may see of them. Every name in this file is invented.
const express = require('express');
const request = require('supertest');
const db = require('../db');
const domains = require('../services/domains');
const projects = require('../services/projects');
const screens = require('../services/liveScreens');
const feed = require('../services/liveFeed');
const places = require('../services/livePlaces');
const signals = require('../services/signals');

const conn = () => db.get();
const NOW = Date.now();
const iso = (min) => new Date(NOW - min * 60000).toISOString();
const ALL = { name: 's', titles: true, notes: true, personal: true, view: 'map' };
const log = (min, actor, action, detail) => conn().prepare('INSERT INTO audit_log (at, actor, action, detail) VALUES (?, ?, ?, ?)').run(iso(min), actor, action, JSON.stringify(detail));
const call = (min, actor, tool, action, ref) => log(min, actor, 'mcp_call', { tool, action, ok: true, ref });
const insert = (table, row) => {
    const cols = Object.keys(row);
    return Number(conn().prepare(`INSERT INTO ${table} (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(row)).lastInsertRowid);
};
const stamps = { created_at: iso(500), updated_at: iso(500) };
const task = (title, project_id) => insert('agent_tasks', { title, status: 'open', project_id, created_by: 'seed', ...stamps });
const note = (title) => insert('notes', { title, body: 'x', kind: 'note', created_by: 'seed', updated_by: 'seed', ...stamps });
const trip = (title) => insert('trips', { title, start_date: '2030-01-01', updated_by: 'seed', ...stamps });
const link = (a, b) => insert('links', { from_domain: a[0], from_id: String(a[1]), to_domain: b[0], to_id: String(b[1]), rel: 'about', actor: 'seed', created_at: iso(400) });
const step = (id, folder, min = 0.02, agent = 'fern-bot') => signals.record(conn(), { id: 1, agent }, { machine: 'Denbox', events: [{ id, state: 'start', ago: min * 60000, kind: 'editing', folder: `/srv/den/${folder}`, sub: false }] }, NOW);

let clock = NOW;
const later = () => { clock += places.LOOK_MS + 1; return clock; };
const see = (screen = ALL, at = later()) => places.view(conn(), screen, at);
const data = (screen = ALL) => feed.build(conn(), screen, NOW);
const slots = () => conn().prepare('SELECT area, key, slot FROM live_map_slots ORDER BY area, key').all();
const spots = () => new Map(slots().filter((r) => !r.area.includes('#')).map((r) => [`${r.area} ${r.key}`, r.slot]));
const overlaps = (areas) => areas.flatMap((a, i) => areas.slice(i + 1).filter((b) => Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r).map((b) => [a, b]));
const inside = (body) => { for (let i = 0; i < body.dots.length; i += 3) if (!body.areas.some((a) => Math.hypot(a.x - body.dots[i], a.y - body.dots[i + 1]) <= a.r)) return false; return true; };

let den; let zebra; let secret; let walk; let paperNote;
beforeAll(() => {
    require('../services/machines').create(conn(), { name: 'Denbox', kind: 'device' }, 'seed');
    den = projects.create(conn(), { title: 'Badger Den', status: 'active', locations: [{ host: 'Denbox', path: '/srv/den' }] }, 'seed');
    projects.create(conn(), { title: 'Mosswick', status: 'active' }, 'seed');
    zebra = task('Zebrafern task', den.id);
    for (let i = 0; i < 5; i += 1) task(`Quillwort ${i}`, den.id);
    task('Lonewort', null);
    secret = note('Nightshade note');
    paperNote = note('Hemlock note');
    walk = trip('Foxglove trip');
    link(['agent_tasks', zebra], ['notes', secret]);
    link(['agent_tasks', zebra], ['trips', walk]);
});
beforeEach(() => { signals.reset(); conn().exec('DELETE FROM audit_log; DELETE FROM live_screens; DELETE FROM live_agents;'); for (const d of domains.names()) domains.setEnabled(conn(), d, true, 'seed'); });
afterAll(() => db.close());

describe('places', () => {
    test('nothing moves when records come and go, and a new one takes the lowest free slot', () => {
        see();
        const before = spots();
        const areas = conn().prepare('SELECT * FROM live_map_areas ORDER BY key').all();
        const gone = Number(conn().prepare("SELECT id FROM agent_tasks WHERE title = 'Quillwort 2'").get().id);
        const freed = before.get(`project:${den.slug} agent_tasks:${gone}`);
        conn().prepare('DELETE FROM agent_tasks WHERE id = ?').run(gone);
        see();
        const fresh = task('Quillwort new', den.id);
        projects.create(conn(), { title: 'Later Den', status: 'active' }, 'seed');
        see();
        const after = spots();
        for (const [k, slot] of before) if (!k.endsWith(`agent_tasks:${gone}`)) expect([k, after.get(k)]).toEqual([k, slot]);
        expect(after.get(`project:${den.slug} agent_tasks:${fresh}`)).toBe(freed);
        const now = new Map(conn().prepare('SELECT * FROM live_map_areas').all().map((a) => [a.key, a]));
        for (const a of areas) expect(now.get(a.key)).toEqual(a);
    });
    test('the same map after a restart', () => {
        const before = see().body;
        jest.isolateModules(() => {
            const again = require('../services/livePlaces');
            expect(again).not.toBe(places);
            expect(again.view(conn(), ALL, NOW).body).toEqual(before);
        });
    });
    test('a second look without changes writes nothing, and one soon after does not even read', () => {
        see();
        step('w', 'services'); call(1, 'fern-bot', 'agent_tasks', 'get', { id: zebra });
        data();
        const count = conn().prepare('SELECT total_changes() AS n').get().n;
        const rev = see().body.rev;
        data();
        expect(see().body.rev).toBe(rev);
        expect(conn().prepare('SELECT total_changes() AS n').get().n).toBe(count);
        const at = later();
        see(ALL, at);
        task('Not yet seen', den.id);
        expect(see(ALL, at + 1000).body.rev).toBe(rev);
        expect(see().body.rev).not.toBe(rev);
    });
    test('a full circle divides its slots anew and stays where it is', () => {
        const small = projects.create(conn(), { title: 'Small Den', status: 'active' }, 'seed');
        const area = () => conn().prepare('SELECT * FROM live_map_areas WHERE key = ?').get(`project:${small.slug}`);
        see();
        const { cap, ...circle } = area();
        for (let i = 0; i <= cap; i += 1) task(`Sprout ${i}`, small.id);
        const { body } = see();
        expect(area()).toEqual({ ...circle, cap: cap * 2 });
        expect(inside(body)).toBe(true);
        conn().prepare('DELETE FROM agent_tasks WHERE project_id = ?').run(small.id);
        see();
        expect(area().cap).toBe(cap * 2); // and it does not go back
    });
    test('seats never overlap, and every personal domain has one', () => {
        const all = Object.entries(places.SEATS).map(([key, s]) => ({ key, ...s, r: s.max }));
        expect(overlaps(all)).toEqual([]);
        const shares = { flights: 'trips' };
        for (const d of feed.PERSONAL) expect(places.SEATS).toHaveProperty([`domain:${shares[d] || d}`]);
    });
});

describe('the ring', () => {
    const ring = (items, now = NOW, screen = ALL) => places.ringPlaces(conn(), screen, see(), items.map(([key, min]) => ({ key, project: den.slug, at: now - min * 60000 })), now);
    beforeEach(() => conn().exec("DELETE FROM live_map_slots WHERE area LIKE '%#ring%'"));
    const N = places.RING_SLOTS;
    const names = (n, p = 'f') => Array.from({ length: n }, (_, i) => `${p}${i}`);
    test('when it is full the one unused longest goes, and the others stay', () => {
        const old = names(N).map((k, i) => [k, 200 - i]);
        const first = ring(old);
        const next = ring([['new', 0]]);
        expect(next.get('new')).toEqual(first.get('f0'));
        const rest = ring(old.slice(1));
        for (const [k] of old.slice(1)) expect(rest.get(k)).toEqual(first.get(k));
    });
    test('never one that is still listed', () => {
        const first = ring(names(N).map((k) => [k, 50]));
        const next = ring([['new', 0]]);
        const all = [...first.values(), ...next.values()].map((p) => `${p.x} ${p.y}`);
        expect(new Set(all).size).toBe(N + 1);
        expect(conn().prepare("SELECT COUNT(*) AS n FROM live_map_slots WHERE area LIKE '%#ring%'").get().n).toBe(N + 1);
    });
    test('it lies inside the circle and outside the tasks', () => {
        const { areas, dots } = see().body;
        const a = areas.find((x) => x.name === 'Badger Den');
        const far = (x, y) => Math.hypot(x - a.x, y - a.y);
        const nearest = Math.min(...[...ring(names(N).map((k) => [k, 0])).values()].map((p) => far(p.x, p.y)));
        for (let i = 0; i < dots.length; i += 3) if (far(dots[i], dots[i + 1]) < a.r) expect(far(dots[i], dots[i + 1])).toBeLessThan(nearest - 4);
        expect(nearest).toBeLessThan(a.r);
    });
});

describe('what is touched', () => {
    const work = () => {
        call(4, 'fern-bot', 'notes', 'get', { id: secret });
        call(3, 'fern-bot', 'trips', 'get', { id: walk });
        call(2, 'reed-bot', 'projects', 'note', { slug: den.slug });
        log(2, 'reed-bot', 'project_logged', { id: den.id, slug: den.slug, key_id: 1, via: 'mcp' });
        call(0.02, 'fern-bot', 'agent_tasks', 'get', { id: zebra });
    };
    test('things are at their places, with who stands there, links and moves', () => {
        work();
        const { map } = data();
        const by = Object.fromEntries(map.items.map((x) => [x.name, x]));
        const { areas, dots, rev } = places.view(conn(), ALL, clock).body;
        expect(map.rev).toBe(rev);
        expect(by['Zebrafern task']).toMatchObject({ kind: 'task', change: false, agents: ['fern-bot'] });
        expect(areas[by['Zebrafern task'].area].name).toBe('Badger Den');
        expect(areas[by.Log.area].name).toBe('Badger Den');
        expect(by.Log).toMatchObject({ kind: 'log', change: true, agents: ['reed-bot'] });
        expect(by['Nightshade note']).toMatchObject({ kind: 'note', agents: [] });
        const isDot = (x, y) => dots.some((v, i) => i % 3 === 0 && v === x && dots[i + 1] === y);
        expect(isDot(by['Zebrafern task'].x, by['Zebrafern task'].y)).toBe(true);
        const from = [by['Zebrafern task'].x, by['Zebrafern task'].y];
        expect(map.links).toEqual(expect.arrayContaining([[...from, by['Nightshade note'].x, by['Nightshade note'].y], [...from, by['Foxglove trip'].x, by['Foxglove trip'].y]]));
        expect(map.links).toHaveLength(2);
        expect(map.moves).toEqual([expect.objectContaining({ key: 'fern-bot', item: by['Zebrafern task'].id })]);
        expect(JSON.stringify(map)).not.toMatch(/agent_tasks|notes:|trips:|projects:|badger-den|folder:/);
    });
    test('folders keep their place on the ring, whoever works there', () => {
        step('a', 'services'); step('b', 'tests', 0.01);
        const first = data().map;
        const dir = (m, name) => m.items.find((x) => x.name === name);
        expect(dir(first, 'tests')).toMatchObject({ kind: 'folder', agents: ['fern-bot'] });
        expect(dir(first, 'services').agents).toEqual([]);
        expect(first.moves.map((m) => m.item)).toEqual([dir(first, 'services').id, dir(first, 'tests').id]);
        step('c', 'tests', 0.01, 'reed-bot');
        const next = data().map;
        expect(dir(next, 'tests')).toMatchObject({ x: dir(first, 'tests').x, y: dir(first, 'tests').y, agents: ['fern-bot', 'reed-bot'] });
    });
    describe('helpers', () => {
        const help = (id, folder, by, min = 0.02) => signals.record(conn(), { id: 1, agent: 'fern-bot' }, { machine: 'Denbox', events: [{ id, state: 'start', ago: min * 60000, kind: 'testing', folder, sub: true, by }] }, NOW);
        beforeAll(() => projects.create(conn(), { title: 'Mosswater', status: 'active', locations: [{ host: 'Denbox', path: '/srv/moss' }] }, 'seed'));
        test('each stands at its own place, beside its agent or in another project, and walks by itself', () => {
            step('a', 'services', 0.05); help('b', '/srv/den/services', 'aaaa1111', 0.04); help('c', '/srv/moss/web', 'bbbb2222', 0.03);
            see(); // the new project gets its place
            const s = data();
            const [web, beside] = s.working[0].work.helpers;
            const dir = (name) => s.map.items.find((x) => x.name === name);
            const { colour } = s.working[0];
            expect(dir('services')).toMatchObject({ agents: ['fern-bot'], helpers: [{ id: beside.id, key: 'fern-bot', colour, kind: 'testing' }] });
            expect(dir('web')).toMatchObject({ kind: 'folder', agents: [], helpers: [{ id: web.id, key: 'fern-bot', colour, kind: 'testing' }] });
            expect(places.view(conn(), ALL, clock).body.areas[dir('web').area].name).toBe('Mosswater');
            expect(s.map.moves.map((m) => [m.helper, m.item])).toEqual([[undefined, dir('services').id], [beside.id, dir('services').id], [web.id, dir('web').id]]);
            expect(JSON.stringify(s)).not.toMatch(/aaaa1111|bbbb2222|"by"/);
            const bare = data({ ...ALL, titles: false });
            expect(JSON.stringify(bare)).not.toMatch(/services|mosswater|"web"|aaaa1111|bbbb2222/i);
            expect(bare.map.moves.map((m) => m.item)).toEqual([null, null, null]);
        });
        test('the place of a helper is sent, however many newer things there are', () => {
            help('old', '/srv/moss/far', 'aaaa1111', 2.5);
            signals.record(conn(), { id: 1, agent: 'fern-bot' }, { machine: 'Denbox', events: [{ id: 'old', state: 'end', ago: 50000 }] }, NOW);
            for (let i = 0; i < 45; i += 1) call(0.5, 'reed-bot', 'agent_tasks', 'get', { id: task(`Reedling ${i}`, den.id) });
            const { items } = data().map;
            expect(items).toHaveLength(40);
            expect(items.find((x) => x.name === 'far').helpers).toHaveLength(1);
        });
    });
    test('a record made a moment ago has a place at once', () => {
        data();
        const id = task('Justborn', den.id);
        call(0.01, 'fern-bot', 'agent_tasks', 'get', { id });
        expect(data().map.items.map((x) => x.name)).toContain('Justborn');
    });
    test('tiles screens get no map', () => {
        work();
        expect(data({ ...ALL, view: 'tiles' })).not.toHaveProperty('map');
        expect(feed.peek(conn(), { ...ALL, view: 'tiles' }, NOW).data).not.toHaveProperty('map');
        expect(feed.peek(conn(), ALL, NOW).data).toHaveProperty('map.rev');
    });

    describe('privacy, on everything that is sent', () => {
        const text = (screen) => JSON.stringify([see(screen).body, data(screen).map]);
        const everybody = () => { work(); step('a', 'services', 0.04); }; // before the last call, so the agent stands on the task and its links count
        test('without titles: no names, no projects, no folders, no links', () => {
            everybody();
            const screen = { ...ALL, titles: false, notes: false };
            const out = text(screen);
            expect(out).not.toMatch(/badger|mosswick|zebrafern|quillwort|lonewort|nightshade|hemlock|foxglove|services|folder|people|trips|other/i);
            const { body } = see(screen);
            expect(body.areas.every((a) => a.name === null && a.kind === 'domain')).toBe(true);
            const { map } = data(screen);
            expect(map.links).toEqual([]);
            expect(map.items.length).toBeGreaterThan(0);
            expect(map.items.every((x) => x.name === null)).toBe(true);
            const { n } = conn().prepare("SELECT COUNT(*) AS n FROM agent_tasks WHERE status != 'cancelled'").get();
            const t = map.items.find((x) => x.kind === 'task');
            const circle = body.areas[t.area];
            let dots = 0;
            for (let i = 0; i < body.dots.length; i += 3) if (Math.hypot(body.dots[i] - circle.x, body.dots[i + 1] - circle.y) < circle.r) dots += 1;
            expect(dots).toBe(n); // all of them, with and without a project
        });
        test.each([true, false])('without personal: nothing of it, and nothing changes when it does (titles %p)', (titles) => {
            everybody();
            const screen = { ...ALL, titles, personal: false };
            const before = see(screen).body;
            expect(text(screen)).not.toMatch(/nightshade|hemlock|foxglove|"notes"|trips|"note"|"trip"/i);
            expect(data(screen).map.links).toEqual([]);
            for (let i = 0; i < 40; i += 1) { note(`Extra ${i}`); trip(`Away ${i}`); }
            expect(see(ALL).body.rev).not.toBe(before.rev);
            expect(see(screen).body).toEqual(before);
        });
        test('notes need the switch for what is written', () => {
            everybody();
            const out = text({ ...ALL, notes: false });
            expect(out).not.toMatch(/nightshade|hemlock|"note"/i);
            expect(out).toMatch(/foxglove/i);
            expect(data({ ...ALL, notes: false }).map.links).toHaveLength(1);
        });
        test('an agent that is hidden is nowhere', () => {
            everybody();
            screens.agentsFor(conn(), ['reed-bot', 'fern-bot']);
            conn().prepare("UPDATE live_agents SET shown = 0 WHERE key_name = 'fern-bot'").run();
            const { map } = data();
            expect(JSON.stringify(map)).not.toMatch(/fern-bot|services|zebrafern/i);
            expect(map.items.map((x) => x.name)).toEqual(['Log']);
        });
        test('a domain that is switched off is left out', () => {
            everybody();
            domains.setEnabled(conn(), 'trips', false, 'seed');
            domains.setEnabled(conn(), 'agent_tasks', false, 'seed');
            const { body } = see();
            expect(text(ALL)).not.toMatch(/foxglove|zebrafern|trips|other tasks/i);
            const a = body.areas.find((x) => x.name === 'Badger Den');
            for (let i = 0; i < body.dots.length; i += 3) expect(Math.hypot(body.dots[i] - a.x, body.dots[i + 1] - a.y)).toBeGreaterThan(a.r);
        });
    });
});

describe('GET /live/places', () => {
    const app = express().use('/live', require('../routes/live'));
    test('needs the link, and is not kept', async () => {
        expect((await request(app).get('/live/places')).status).toBe(401);
        const s = screens.create(conn(), { name: 'Desk' });
        const r = await request(app).get('/live/places').set('x-live-token', s.token);
        expect(r.status).toBe(200);
        expect(r.headers['cache-control']).toBe('no-store');
        expect(Object.keys(r.body).sort()).toEqual(['areas', 'bounds', 'dots', 'rev']);
        expect(r.text).not.toMatch(/foxglove|nightshade/i);
    });
    test('one dot: what it is, only as much as this screen may see, and only when it lies on its map', async () => {
        const p = projects.create(conn(), { title: 'Burrow Works', status: 'active' }, 'seed');
        task('Oil the hinge', p.id); note('Quiet plan'); trip('Fern coast');
        const s = screens.create(conn(), { name: 'Tap' });
        const at = async (q, token = s.token) => (await request(app).get('/live/places/at').query(q).set('x-live-token', token)).body.dot;
        const every = async (screen, token) => {
            screens.update(conn(), s.id, screen);
            const { rev, dots } = (await request(app).get('/live/places').set('x-live-token', token || s.token)).body;
            const map = screens.resolve(conn(), s.token), out = [];
            for (let i = 0; i < dots.length; i += 3) out.push(places.dotAt(conn(), map, { rev, x: String(dots[i]), y: String(dots[i + 1]) }));
            return { rev, dots, out };
        };
        places.view(conn(), ALL, later());
        const full = await every({ titles: true, notes: true, personal: true });
        expect(full.out).not.toContain(null);
        expect(full.out.find((d) => d.name === 'Oil the hinge')).toEqual({ kind: 'task', name: 'Oil the hinge', state: 'open', project: 'Burrow Works', changed_at: Date.parse(stamps.updated_at) });
        expect(full.out.map((d) => d.name)).toEqual(expect.arrayContaining(['Quiet plan', 'Fern coast']));
        expect(JSON.stringify(full.out)).not.toContain(p.slug);
        const i = full.out.findIndex((d) => d.name === 'Fern coast') * 3, q = { rev: full.rev, x: full.dots[i], y: full.dots[i + 1] };
        expect(await at(q)).toMatchObject({ kind: 'trip', name: 'Fern coast' });
        expect(await at({ ...q, x: q.x + 0.1 })).toBeNull();
        expect((await request(app).get('/live/places/at').query(q)).status).toBe(401);
        const gone = full.out.findIndex((d) => d.name === 'Quiet plan') * 3;
        conn().prepare("DELETE FROM notes WHERE title = 'Quiet plan'").run();
        expect(await at({ rev: full.rev, x: full.dots[gone], y: full.dots[gone + 1] })).toBeNull(); // deleted since the map was read
        const less = await every({ personal: false });
        expect(JSON.stringify(less.out)).not.toMatch(/Fern coast|Quiet plan/);
        expect(await at(q)).toEqual({ changed: true });
        expect(await at({ ...q, rev: less.rev })).toBeNull();
        const bare = await every({ titles: false, personal: true });
        expect(bare.out.every((d) => d.kind && [d.name, d.state, d.project, d.changed_at].every((v) => v === null))).toBe(true);
    });
});

// Last: it fills the database
test('a hub of real size: no two circles overlap, and it is small', () => {
    conn().exec('DELETE FROM live_map_areas; DELETE FROM live_map_slots; DELETE FROM agent_tasks;');
    const ids = Array.from({ length: 66 }, (_, i) => projects.create(conn(), { title: `Project number ${i}`, status: 'active' }, 'seed').id);
    for (let i = 0; i < 98; i += 1) task(`Big ${i}`, ids[0]);
    ids.forEach((id, i) => { for (let j = 0; j < i % 7; j += 1) task(`T ${i} ${j}`, id); });
    for (let i = 0; i < 358; i += 1) insert('lifelog_episodes', { kind: 'walk', title: `Walk ${i}`, start_at: iso(i), local_date: '2030-01-01', source: 'manual', status: 'active', updated_by: 'seed', ...stamps });
    for (let i = 0; i < 137; i += 1) insert('wardrobe_items', { name: `Shirt ${i}`, category: 'shirt', updated_by: 'seed', ...stamps });
    for (let i = 0; i < 102; i += 1) insert('digests', { kind: 'daily', period: new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10), current_rev: 1, ...stamps });
    for (let i = 0; i < 80; i += 1) insert('entities', { kind: 'topic', name: `Topic ${i}`, updated_by: 'seed', ...stamps });
    jest.isolateModules(() => {
        const fresh = require('../services/livePlaces');
        const t0 = Date.now();
        const { body } = fresh.view(conn(), ALL, NOW);
        const took = Date.now() - t0;
        const size = JSON.stringify(body).length;
        if (process.env.MAP_OUT) require('fs').writeFileSync(process.env.MAP_OUT, JSON.stringify({ took, size, body, bare: fresh.view(conn(), { ...ALL, titles: false }, NOW).body }));
        expect(body.areas.length).toBeGreaterThan(70);
        expect(overlaps(body.areas)).toEqual([]);
        expect(inside(body)).toBe(true);
        expect(size).toBeLessThan(40 * 1024);
        const bare = fresh.view(conn(), { ...ALL, titles: false }, NOW).body;
        expect(overlaps(bare.areas)).toEqual([]);
        expect(inside(bare)).toBe(true);
    });
});
