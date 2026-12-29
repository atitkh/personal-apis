// Links that a record's own fields say (a task's project, a flight's trip): in every reader of links, never stored, seen only
// by a caller that may read both ends. Everything is invented.
const KEY = 'f'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const deadlines = require('../services/deadlines');
const entities = require('../services/entities');
const flights = require('../services/flights');
const graph = require('../services/graph');
const links = require('../services/links');
const machines = require('../services/machines');
const notes = require('../services/notes');
const papers = require('../services/papers');
const projects = require('../services/projects');
const tasks = require('../services/agentTasks');
const trips = require('../services/trips');
const graphAccess = require('../services/graphAccess');
const { DATA_NOTE } = require('../services/mcp/util');
const app = require('../app');

const conn = db.get();
const H = { 'X-Requested-With': 'hub-admin' };
const ADMIN = { name: 'admin', admin: true };
const rec = (domain, id) => ({ domain, id: String(id) });
const keys = {};
const saved = () => conn.prepare('SELECT COUNT(*) AS n FROM links').get().n;
const projectRow = (slug) => conn.prepare('SELECT id FROM projects WHERE slug = ?').get(slug).id;
let agent; let trip; let flight; let task; let lone; let dl; let machine;

beforeAll(async () => {
    const make = (name, scopes) => { keys[name] = apiKeys.create(conn, { name, scopes: `${scopes}, overview:read` }).key; };
    make('all', 'links:read, links:agent-write, links:api-write, trips:read, flights:read, projects:read, agent_tasks:read');
    make('no-trips', 'links:read, links:agent-write, links:api-write, flights:read, projects:read');
    make('no-flights', 'links:read, links:agent-write, links:api-write, trips:read, projects:read');
    domains.setMcpMode(conn, 'links', 'write');
    trip = trips.create(conn, { title: 'Lantern coast', kind: 'work' }, 't').id;
    flight = flights.create(conn, { airline_iata: 'AS', flight_number: '2', origin_iata: 'SEA', dest_iata: 'PDX', sched_dep: '2030-07-12T08:00', booking_ref: 'QZXW12', trip_id: trip }, 't').id;
    dl = deadlines.create(conn, { title: 'Pack the lantern', kind: 'task', due_date: '2030-07-01', trip_id: trip }, 't').id;
    projects.create(conn, { title: 'Glasshouse', slug: 'glasshouse' }, 't');
    projects.create(conn, { title: 'Orchard', slug: 'orchard' }, 't');
    papers.create(conn, { title: 'On glass', slug: 'on-glass', projects: ['glasshouse'] }, 't');
    machine = machines.create(conn, { name: 'Pebblebox', kind: 'device' }, 't').id;
    task = tasks.create(conn, { title: 'Clean the panes', brief: 'secret brief words', project_id: projectRow('glasshouse'), machine_id: machine }, ADMIN).id;
    lone = tasks.create(conn, { title: 'Sweep the yard' }, ADMIN).id;
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => db.close());

const rpc = (key, args) => request(app).post('/hub/mcp')
    .set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
    .set('Authorization', `Bearer ${keys[key]}`).send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'links', arguments: args } });
const text = async (key, args) => (await rpc(key, args).expect(200)).body.result.content[0].text;
const mcp = async (key, args) => JSON.parse((await text(key, args)).replace(`${DATA_NOTE}\n`, ''));
const hub = (key, path) => request(app).get(path).set('Authorization', `Bearer ${keys[key]}`);

describe('a record\'s links', () => {
    test('each field shows from both ends, in the shape of a saved link, without an id, and nothing is stored', () => {
        const before = saved();
        const of = (d, i) => links.listFor(conn, d, i).links;
        expect(of('agent_tasks', task)).toEqual([
            { link_id: null, rel: 'part-of', note: null, direction: 'out', created_at: null, from_field: 'project_id', other: expect.objectContaining({ domain: 'projects', id: 'glasshouse', title: 'Glasshouse' }) },
            { link_id: null, rel: 'about', note: null, direction: 'out', created_at: null, from_field: 'machine_id', other: expect.objectContaining({ domain: 'machines', id: String(machine) }) },
        ]);
        expect(of('projects', 'glasshouse').map((l) => [l.direction, l.from_field, l.other.domain, l.other.id])).toEqual([
            ['in', 'project_id', 'agent_tasks', String(task)], ['in', 'projects', 'papers', 'on-glass']]);
        expect(of('trips', trip).map((l) => [l.rel, l.other.domain])).toEqual([['part-of', 'flights'], ['part-of', 'deadlines']]);
        expect(of('flights', flight)[0].other).toMatchObject({ domain: 'trips', title: 'Lantern coast' });
        expect(of('deadlines', dl)[0].from_field).toBe('trip_id');
        expect(of('papers', 'on-glass')[0].from_field).toBe('projects');
        expect(of('machines', machine)[0].other.title).toBe('Clean the panes');
        expect(of('agent_tasks', lone)).toEqual([]);
        expect(saved()).toBe(before);
        expect(JSON.stringify([of('projects', 'glasshouse'), of('trips', trip)])).not.toMatch(/secret|QZXW12/);
    });

    test('adding over a field link, or removing one, names the field to change', async () => {
        const before = saved();
        const ends = { from: rec('agent_tasks', task), to: rec('projects', 'glasshouse') };
        const says = new RegExp(`project_id field of agent_tasks ${task}`);
        expect(() => links.add(conn, { ...ends, rel: 'part-of' }, 't')).toThrow(says);
        expect(() => links.add(conn, { from: ends.to, to: ends.from }, 't')).toThrow(says);
        expect((await agent.post('/admin/api/links').set(H).send(ends).expect(409)).text).toMatch(says);
        expect((await agent.delete('/admin/api/links/null').set(H).send(ends).expect(409)).text).toMatch(says);
        const api = await request(app).post('/hub/links/null/remove').set('Authorization', `Bearer ${keys.all}`).send(ends).expect(409);
        expect(api.body.message).toMatch(says);
        const args = { domain: 'agent_tasks', id: task, to_domain: 'projects', to_id: 'glasshouse' };
        expect(await text('all', { action: 'unlink', ...args })).toMatch(says);
        expect(await text('all', { action: 'link', ...args })).toMatch(says);
        expect(await text('all', { action: 'unlink' })).toMatch(/link_id/);
        // a key that cannot read one end is not told that the field says so
        for (const action of ['link', 'unlink']) {
            const t = await text('no-trips', { action, domain: 'flights', id: flight, to_domain: 'trips', to_id: trip });
            expect(t).toMatch(/cannot read/);
            expect(t).not.toMatch(/trip_id field/);
        }
        expect(saved()).toBe(before);
    });

    test('a pair that is saved and in a field shows once, as the saved link, in every reader', () => {
        const other = tasks.create(conn, { title: 'Oil the hinges' }, ADMIN).id;
        const l = links.add(conn, { from: rec('agent_tasks', other), to: rec('projects', 'orchard'), rel: 'about', note: 'by hand' }, 't');
        conn.prepare('UPDATE agent_tasks SET project_id = ? WHERE id = ?').run(projectRow('orchard'), other);
        expect(links.listFor(conn, 'agent_tasks', other).links).toEqual([expect.objectContaining({ link_id: l.id, note: 'by hand' })]);
        expect(links.listFor(conn, 'projects', 'orchard').links).toHaveLength(1);
        const at = `agent_tasks:${other}`;
        expect(graph.neighborhood(conn, { domain: 'agent_tasks', id: other }).edges.map((e) => e.id)).toEqual([l.id]);
        expect(graph.overview(conn).edges.filter((e) => e.from === at || e.to === at).map((e) => e.id)).toEqual([l.id]);
        expect(graph.hubs(conn, { limit: 50 }).find((n) => n.key === at).degree).toBe(1);
        links.remove(conn, l.id);
        tasks.cancel(conn, other, 'test over', ADMIN);
        conn.prepare('DELETE FROM agent_tasks WHERE id = ?').run(other);
    });

    test('many tasks: the project shows up to the limit and says how many more there are', () => {
        projects.create(conn, { title: 'Busy bee', slug: 'busy-bee' }, 't');
        const ins = conn.prepare("INSERT INTO agent_tasks (title, project_id, status, created_by, created_at, updated_at) VALUES (?, ?, 'open', 't', '2030-01-01T00:00:00Z', '2030-01-01T00:00:00Z')");
        for (let i = 0; i < links.LIST_MAX + 5; i += 1) ins.run(`Bee ${i}`, projectRow('busy-bee'));
        const n = notes.create(conn, { title: 'Honey', body: 'x' }, 't').id;
        links.add(conn, { from: rec('notes', n), to: rec('projects', 'busy-bee') }, 't');
        const r = links.listFor(conn, 'projects', 'busy-bee');
        expect(r.links[0].other.domain).toBe('notes');
        expect(r.links).toHaveLength(links.LIST_MAX + 1);
        expect(r.more).toBe(5);
        // In the graph the saved link keeps its place, and one more task is not one more round of loading links.
        const g = graph.neighborhood(conn, { domain: 'projects', id: 'busy-bee' });
        expect(g.nodes.map((x) => x.domain)).toContain('notes');
        expect(g.nodes).toHaveLength(1 + graph.PER_NODE_CAP);
        expect(g.nodes[0].hidden).toBe(links.LIST_MAX + 6 - graph.PER_NODE_CAP);
        const spy = jest.spyOn(conn, 'prepare');
        graph.overview(conn, { cap: 1 });
        const used = spy.mock.calls.length;
        spy.mockRestore();
        expect(used).toBeLessThan(40);
        conn.prepare('DELETE FROM agent_tasks WHERE project_id = ?').run(projectRow('busy-bee'));
        conn.prepare("DELETE FROM links WHERE to_id = 'busy-bee'").run();
        conn.prepare("DELETE FROM projects WHERE slug = 'busy-bee'").run();
    });
});

describe('the graph', () => {
    test('tasks and flights are nodes with safe titles; their links land on the project and trip nodes', () => {
        const o = graph.overview(conn);
        const node = (k) => o.nodes.find((n) => n.key === k);
        expect(node(`agent_tasks:${task}`)).toMatchObject({ title: 'Clean the panes', kind: 'open', degree: 2 });
        expect(node(`flights:${flight}`)).toMatchObject({ title: 'AS 2 SEA to PDX', degree: 1 });
        expect(node('projects:glasshouse').degree).toBe(2);
        expect(o.edges.find((e) => e.from === `agent_tasks:${task}` && e.to === 'projects:glasshouse')).toEqual({
            id: null, from_field: 'project_id', from: `agent_tasks:${task}`, to: 'projects:glasshouse', rel: 'part-of', created_at: null });
        expect(node(`agent_tasks:${lone}`)).toBeUndefined();
        expect(JSON.stringify(o)).not.toMatch(/secret|QZXW12/);
        const two = graph.neighborhood(conn, { domain: 'agent_tasks', id: task, depth: 2 });
        expect(two.nodes.find((n) => n.key === 'papers:on-glass').depth).toBe(2);
        expect(two.edges).toHaveLength(3);
        expect(graph.hubs(conn, { limit: 50 }).find((n) => n.key === `trips:${trip}`).degree).toBe(2);
        const u = graph.unlinked(conn, { domain: 'agent_tasks' });
        expect(u.records.map((r) => r.id)).toEqual([String(lone)]);
        expect(graph.unlinked(conn, { domain: 'flights' }).counts.flights).toEqual({ total: 1, unlinked: 0 });
    });

    test('a project with an entity is one node: field links and the entity\'s links meet there, and a pair counts once', () => {
        const ent = entities.create(conn, { kind: 'project', name: 'Orchard twin' }, 't').id;
        const t = tasks.create(conn, { title: 'Prune the pears', project_id: projectRow('orchard') }, ADMIN).id;
        conn.prepare("UPDATE projects SET entity_id = ? WHERE slug = 'orchard'").run(ent);
        const l = links.add(conn, { from: rec('agent_tasks', t), to: rec('entities', ent), rel: 'about' }, 't');
        const at = `agent_tasks:${t}`;
        for (const g of [graph.overview(conn), graph.neighborhood(conn, { domain: 'entities', id: ent }), graph.neighborhood(conn, { domain: 'agent_tasks', id: t })]) {
            expect(g.nodes.some((n) => n.key === `entities:${ent}`)).toBe(false);
            expect(g.edges.filter((e) => e.from === at || e.to === at)).toEqual([expect.objectContaining({ id: l.id, to: 'projects:orchard' })]);
        }
        expect(graph.hubs(conn, { limit: 50 }).find((n) => n.key === 'projects:orchard').degree).toBe(1);
        links.remove(conn, l.id);
        expect(graph.neighborhood(conn, { domain: 'entities', id: ent }).edges).toEqual([expect.objectContaining({ id: null, from: at, to: 'projects:orchard' })]);
        conn.prepare("UPDATE projects SET entity_id = NULL WHERE slug = 'orchard'").run();
        conn.prepare('DELETE FROM agent_tasks WHERE id = ?').run(t);
    });
});

describe('a busy record', () => {
    test('keeps places for its field links among the 25 neighbours, and gives unused ones back', () => {
        projects.create(conn, { title: 'Beehive', slug: 'beehive' }, 't');
        const made = [];
        for (let n = 0; n < 30; n += 1) {
            const id = entities.create(conn, { kind: 'topic', name: `Hive topic ${n}` }, 't').id;
            made.push(links.add(conn, { from: rec('projects', 'beehive'), to: rec('entities', id) }, 't').id);
        }
        const near = () => {
            const g = graph.neighborhood(conn, { domain: 'projects', id: 'beehive' });
            const of = (d) => g.nodes.filter((n) => n.domain === d).length;
            return { saved: of('entities'), field: of('agent_tasks'), hidden: g.nodes[0].hidden, truncated: g.truncated };
        };
        expect(near()).toEqual({ saved: 25, field: 0, hidden: 5, truncated: true });
        const add = (n) => tasks.create(conn, { title: `Hive job ${n}`, project_id: projectRow('beehive') }, ADMIN).id;
        const ids = [add(1), add(2), add(3)];
        expect(near()).toEqual({ saved: 22, field: 3, hidden: 8, truncated: true });
        for (let n = 4; n <= 12; n += 1) ids.push(add(n));
        expect(near()).toEqual({ saved: 17, field: 8, hidden: 17, truncated: true });
        for (const l of made.slice(5)) links.remove(conn, l);
        expect(near()).toEqual({ saved: 5, field: 12, hidden: 0, truncated: false });
        for (const l of made.slice(0, 5)) links.remove(conn, l);
        for (const id of ids) conn.prepare('DELETE FROM agent_tasks WHERE id = ?').run(id);
    });
});

describe('access: both ends must be readable', () => {
    test('hub API and MCP: a key without one of the two domains only gets a count', async () => {
        const all = (await hub('all', `/hub/links?domain=flights&id=${flight}`).expect(200)).body;
        expect(all).toMatchObject({ links: [{ from_field: 'trip_id' }], hidden: 0 });
        for (const [key, domain, id] of [['no-trips', 'flights', flight], ['no-flights', 'trips', trip]]) {
            const api = (await hub(key, `/hub/links?domain=${domain}&id=${id}`).expect(200)).body;
            const rel = await mcp(key, { action: 'related', domain, id });
            // the trip also has a deadline, which neither key reads
            for (const r of [api, rel]) expect(r).toMatchObject({ links: [], hidden: domain === 'trips' ? 2 : 1 });
            const near = await mcp(key, { action: 'neighbors', domain, id, depth: 2 });
            expect(near).toMatchObject({ neighbors: [], links: [] });
            expect(near.hidden).toBeGreaterThan(0);
        }
        const near = await mcp('all', { action: 'neighbors', domain: 'flights', id: flight });
        expect(near.links).toEqual([expect.objectContaining({ from_field: 'trip_id', rel: 'part-of', to_title: 'Lantern coast' })]);
        const hubsOf = async (key) => (await mcp(key, { action: 'hubs', limit: 50 })).hubs.map((n) => n.domain);
        expect(await hubsOf('no-trips')).not.toContain('trips');
        expect(await hubsOf('no-flights')).not.toContain('flights');
        expect((await mcp('no-trips', { action: 'unlinked' })).counts.trips).toBeUndefined();
    });

    test('the record itself must be readable too, whichever end is asked for', async () => {
        // The same answer for one that exists and one that does not, and no title in it
        for (const id of [trip, 99999]) {
            const viaHub = await hub('no-trips', `/hub/links?domain=trips&id=${id}`).expect(403);
            expect(JSON.stringify(viaHub.body)).not.toMatch(/lantern/i);
        }
        for (const id of [flight, 99999]) {
            const viaMcp = await text('no-flights', { action: 'related', domain: 'flights', id });
            expect(viaMcp).toContain('not_allowed');
            expect(viaMcp).not.toMatch(/SEA|PDX/);
        }
        expect((await hub('all', `/hub/links?domain=trips&id=${trip}`).expect(200)).body.record.title).toBe('Lantern coast');
    });

    test('an entity that stands for a project: nobody learns that without both domains', () => {
        const ent = entities.create(conn, { kind: 'project', name: 'Orchard shade' }, 't').id;
        const t = tasks.create(conn, { title: 'Rake the leaves', project_id: projectRow('orchard') }, ADMIN).id;
        conn.prepare("UPDATE projects SET entity_id = ? WHERE slug = 'orchard'").run(ent);
        const got = (fn) => { try { return fn(); } catch (e) { return `${e.status} ${e.message}`; } };
        const none = { domain: 'entities', id: '99999' };
        const own = { domain: 'entities', id: String(ent) };
        try {
            for (const ask of [(r, v) => graph.partOf(conn, r, { visible: v }), (r, v) => graphAccess.neighbors(conn, r, { visible: v })]) {
                const noProjects = got(() => ask(own, ['entities', 'agent_tasks']));
                expect(noProjects).toMatch(/^404/);
                expect(noProjects.replace(ent, 'N')).toBe(got(() => ask(none, ['entities', 'agent_tasks'])).replace('99999', 'N'));
                expect(got(() => ask(own, ['projects']))).toMatch(/^403 .*entities/);
                expect(typeof got(() => ask(own, ['entities', 'projects']))).toBe('object');
            }
        } finally { conn.prepare('UPDATE projects SET entity_id = NULL WHERE entity_id = ?').run(ent); conn.prepare('DELETE FROM agent_tasks WHERE id = ?').run(t); }
    });
    test('an old entity that became a project gives nothing away when adding or removing', () => {
        const spy = jest.spyOn(require('../services/entityRedirects'), 'canon').mockImplementation((db_, d, i) => (d === 'entities' && String(i) === '777' ? ['projects', 'glasshouse'] : [d, i]));
        const visible = ['entities', 'agent_tasks'];
        const ends = (id) => ({ from: rec('agent_tasks', task), to: rec('entities', id) });
        const says = (fn) => { try { fn(); return 'ok'; } catch (e) { return `${e.status} ${e.message.replace(/777|99999/, 'N')}`; } };
        try {
            for (const act of [(e) => links.remove(conn, undefined, { visible, ends: e }), (e) => links.add(conn, e, 't', { visible })]) {
                expect(says(() => act(ends(777)))).toMatch(/^404/);
                expect(says(() => act(ends(777)))).toBe(says(() => act(ends(99999))));
            }
            expect(says(() => links.remove(conn, undefined, { visible: [...visible, 'projects'], ends: ends(777) }))).toMatch(/^409 .*project_id/);
        } finally { spy.mockRestore(); }
    });
    test('unlink with an id that is no number and no ends is just not found', async () => {
        expect(await text('all', { action: 'unlink', link_id: 999999 })).toContain('not_found');
        expect(() => links.remove(conn, 'abc', { visible: ['trips'] })).toThrow('There is no link abc.');
    });
    test('a small graph is not called cut short because a linked record is switched off', () => {
        domains.setEnabled(conn, 'trips', false);
        try { expect(graph.neighborhood(conn, { domain: 'flights', id: flight })).toMatchObject({ truncated: false, nodes: [{ hidden: 1 }] }); } finally { domains.setEnabled(conn, 'trips', true); }
    });
    test('a domain that is switched off hides its field links everywhere, for the admin too', async () => {
        domains.setEnabled(conn, 'trips', false);
        try {
            expect(links.listFor(conn, 'flights', flight)).toMatchObject({ links: [], hidden: 1 });
            expect(links.listFor(conn, 'trips', trip)).toMatchObject({ links: [], hidden: 2 });
            expect((await hub('all', `/hub/links?domain=flights&id=${flight}`).expect(200)).body).toMatchObject({ links: [], hidden: 1 });
            await hub('all', `/hub/links?domain=trips&id=${trip}`).expect(403);
            expect(await mcp('all', { action: 'related', domain: 'flights', id: flight })).toMatchObject({ links: [], hidden: 1 });
            expect((await mcp('all', { action: 'neighbors', domain: 'flights', id: flight })).neighbors).toEqual([]);
            const o = graph.overview(conn);
            expect(o.nodes.some((n) => ['trips', 'flights', 'deadlines'].includes(n.domain))).toBe(false);
            expect(graph.hubs(conn, { limit: 50 }).some((n) => ['trips', 'flights'].includes(n.domain))).toBe(false);
            expect(graph.partOf(conn, { domain: 'flights', id: flight })).toMatchObject({ parents: [], hidden: 1 });
        } finally { domains.setEnabled(conn, 'trips', true); }
        expect(links.listFor(conn, 'flights', flight).links).toHaveLength(1);
    });
});

describe('what is this part of', () => {
    const up = (r) => r.parents.map((p) => [p.key, p.steps]);
    test('parents nearest first, from fields and saved part-of links, only upwards, and a loop ends', () => {
        const a = links.add(conn, { from: rec('projects', 'glasshouse'), to: rec('projects', 'orchard'), rel: 'part-of' }, 't').id;
        const ent = entities.create(conn, { kind: 'organization', name: 'Harbour Lab' }, 't').id;
        const b = links.add(conn, { from: rec('projects', 'orchard'), to: rec('entities', ent), rel: 'part-of' }, 't').id;
        // closes a loop, and a relation that is not part-of
        const c = links.add(conn, { from: rec('entities', ent), to: rec('projects', 'glasshouse'), rel: 'part-of' }, 't').id;
        const r = graph.partOf(conn, { domain: 'agent_tasks', id: task });
        expect(up(r)).toEqual([['projects:glasshouse', 1], ['projects:orchard', 2], [`entities:${ent}`, 3]]);
        expect(r.record.title).toBe('Clean the panes');
        expect(up(graph.partOf(conn, { domain: 'agent_tasks', id: task, depth: 1 }))).toEqual([['projects:glasshouse', 1]]);
        links.remove(conn, c);
        // the parent does not become part of its child
        expect(up(graph.partOf(conn, { domain: 'projects', id: 'orchard' }))).toEqual([[`entities:${ent}`, 1]]);
        expect(up(graph.partOf(conn, { domain: 'trips', id: trip }))).toEqual([]);
        // nothing is reached through a parent the caller cannot read
        expect(graph.partOf(conn, { domain: 'agent_tasks', id: task }, { visible: ['agent_tasks', 'entities'] })).toMatchObject({ parents: [], hidden: 1 });
        expect(() => graph.partOf(conn, { domain: 'agent_tasks', id: task }, { visible: ['projects'] })).toThrow(/cannot read agent_tasks/);
        links.remove(conn, a);
        links.remove(conn, b);
    });
});

test('delete checks and the link count keep counting saved links only', () => {
    expect(links.stats(conn).records).toBe(saved());
    expect(links.listFor(conn, 'machines', machine).links).toHaveLength(1);
    expect(machines.removalPreview(conn, machine).counts.links).toBe(0);
});
