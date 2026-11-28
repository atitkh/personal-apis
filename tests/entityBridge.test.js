const KEY = 'b'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

// Entity bridge (stage 7a): migration 030, linking project records to project entities, admin merge. Everything is invented.
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const Database = require('better-sqlite3');
const db = require('../db');
const projects = require('../services/projects');
const entities = require('../services/entities');
const links = require('../services/links');
const bridge = require('../services/entityBridge');
const graph = require('../services/graph');
const search = require('../services/search');
const wikiresolve = require('../services/lib/wikiresolve');
const app = require('../app');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const err = (fn) => { try { fn(); } catch (e) { return e; } return null; };
const ent = (name, o = {}) => entities.create(conn, { kind: 'project', name, ...o }, 't').id;
// A record with no entity (as a database from before 030 has them).
const bare = (title, slug) => {
    const had = new Set(conn.prepare('SELECT id FROM entities').all().map((x) => x.id));
    const r = projects.create(conn, { title, ...(slug ? { slug } : {}) }, 't');
    const e = conn.prepare('SELECT entity_id FROM projects WHERE slug = ?').get(r.slug).entity_id;
    conn.prepare('UPDATE projects SET entity_id = NULL WHERE slug = ?').run(r.slug);
    if (e != null && !had.has(e)) conn.prepare('DELETE FROM entities WHERE id = ?').run(e);
    return r.slug;
};
const entityOf = (slug) => conn.prepare('SELECT entity_id FROM projects WHERE slug = ?').get(slug).entity_id;
const ref = (domain, id) => ({ domain, id: String(id) });
const link = (a, b, rel = 'related') => links.add(conn, { from: a, to: b, rel }, 't');
const count = (sql, ...a) => conn.prepare(sql).get(...a).n;

describe('migration 030', () => {
    const DIR = path.join(__dirname, '..', 'db', 'migrations');
    const FILES = fs.readdirSync(DIR).filter((n) => n.endsWith('.sql')).sort();
    const SQL = fs.readFileSync(path.join(DIR, '030_entity_bridge.sql'), 'utf8');
    const DATA = SQL.slice(SQL.indexOf('CREATE TEMP TABLE _e030'));
    const SERVICES = ['Gitea', 'Home Assistant', 'Pi-hole', 'Ollama', 'Vaultwarden', 'Media stack', 'OpenClaw gateway'];

    function before() {
        const c = new Database(':memory:');
        c.pragma('foreign_keys = ON');
        for (const f of FILES) if (f < '030') c.exec(fs.readFileSync(path.join(DIR, f), 'utf8'));
        const add = c.prepare("INSERT INTO entities (kind, name, aliases, notes, current_rev, created_at, updated_at, updated_by) VALUES (?, ?, '[]', NULL, 1, 'c', 'u', 'seed')");
        const rev = c.prepare("INSERT INTO entity_revisions (entity_id, rev, snapshot, source, actor, at) VALUES (?, 1, ?, 'create', 'seed', 'c')");
        const ids = {};
        for (const [kind, name] of [...SERVICES.map((n) => ['project', n.toUpperCase() === 'GITEA' ? 'gitea' : n]), ['project', 'Mylo'], ['person', 'Ollama Person'], ['topic', 'Pi-hole']]) {
            ids[`${kind}:${name}`] = Number(add.run(kind, name).lastInsertRowid);
            rev.run(ids[`${kind}:${name}`], JSON.stringify({ kind, name, aliases: [], notes: null }));
        }
        c.prepare("INSERT INTO links (from_domain, from_id, to_domain, to_id, rel, created_at, actor) VALUES ('entities', ?, 'entities', ?, 'related', 'c', 's')").run(String(ids['project:gitea']), String(ids['project:Mylo']));
        return { c, ids };
    }
    const snap = (c) => ({
        e: c.prepare('SELECT id, kind, name, current_rev, updated_at FROM entities ORDER BY id').all(),
        r: c.prepare('SELECT entity_id, rev, source FROM entity_revisions ORDER BY entity_id, rev').all(),
        l: c.prepare('SELECT * FROM links ORDER BY id').all(),
    });

    test('the seven service names (any case) become kind service; project entities that are not services and other kinds stay', () => {
        const { c, ids } = before();
        c.exec(SQL);
        const kindOf = (id) => c.prepare('SELECT kind FROM entities WHERE id = ?').get(id).kind;
        for (const n of SERVICES) expect(kindOf(ids[`project:${n === 'Gitea' ? 'gitea' : n}`])).toBe('service');
        expect(kindOf(ids['project:Mylo'])).toBe('project');
        expect(kindOf(ids['person:Ollama Person'])).toBe('person');
        expect(kindOf(ids['topic:Pi-hole'])).toBe('topic'); // same name as a service, other kind: untouched
        c.close();
    });

    test('ids, links and old revisions stay; each recolored entity gets one migration revision with the new kind', () => {
        const { c, ids } = before();
        const was = snap(c);
        c.exec(SQL);
        const now = snap(c);
        expect(now.e.map((e) => e.id)).toEqual(was.e.map((e) => e.id));
        expect(now.l).toEqual(was.l);
        const mig = now.r.filter((r) => r.source === 'migration');
        expect(mig.map((r) => r.entity_id).sort((a, b) => a - b)).toEqual(SERVICES.map((n) => ids[`project:${n === 'Gitea' ? 'gitea' : n}`]).sort((a, b) => a - b));
        expect(now.r.filter((r) => r.source === 'create').length).toBe(was.r.length);
        const snapRow = c.prepare("SELECT snapshot FROM entity_revisions WHERE source = 'migration' AND entity_id = ?").get(ids['project:Ollama']);
        expect(JSON.parse(snapRow.snapshot).kind).toBe('service');
        expect(c.prepare('SELECT current_rev FROM entities WHERE id = ?').get(ids['project:Mylo']).current_rev).toBe(1);
        expect(c.pragma('foreign_key_check')).toEqual([]);
        c.close();
    });

    test('recolor is idempotent: running the data step again changes nothing', () => {
        const { c } = before();
        c.exec(SQL);
        const once = snap(c);
        c.exec(DATA);
        expect(snap(c)).toEqual(once);
        c.close();
    });

    test('projects.entity_id exists, is nullable, and only one record can hold an entity', () => {
        const a = projects.create(conn, { title: 'Alpha' }, 't').slug;
        const b = projects.create(conn, { title: 'Beta' }, 't').slug;
        expect(entityOf(a)).toBeGreaterThan(0);
        const e = entityOf(a);
        const e2 = err(() => conn.prepare('UPDATE projects SET entity_id = ? WHERE slug = ?').run(e, b));
        expect(String(e2.message)).toMatch(/UNIQUE/);
        conn.prepare('UPDATE projects SET entity_id = NULL').run();
        expect(count('SELECT COUNT(*) AS n FROM projects WHERE entity_id IS NULL')).toBe(2);
        expect(err(() => conn.prepare('UPDATE projects SET entity_id = 9999 WHERE slug = ?').run(a))).not.toBeNull(); // foreign key
    });

    test('deleting an entity leaves its record unlinked, not deleted', () => {
        const a = projects.create(conn, { title: 'Alpha' }, 't').slug;
        conn.prepare('DELETE FROM entities WHERE id = ?').run(entityOf(a));
        expect(entityOf(a)).toBeNull();
        expect(projects.get(conn, a).title).toBe('Alpha');
    });
});

describe('linking records to project entities', () => {
    test('matches by name, alias or slug (any case); creates a project entity with the slug as alias when none matches', () => {
        const byName = ent('Alpha Lab');
        const byAlias = ent('Something Else', { aliases: ['Beta Thing'] });
        const bySlug = ent('gamma-repo');
        const a = bare('alpha lab');
        const b = bare('BETA thing');
        const c = bare('Gamma Project', 'gamma-repo');
        const d = bare('Delta Project', 'delta');
        const before = count('SELECT COUNT(*) AS n FROM entities');
        const plan = bridge.plan(conn);
        expect(plan.link.map((r) => [r.slug, r.entity_id])).toEqual([[a, byName], [b, byAlias], [c, bySlug]]);
        expect(plan.create.map((r) => r.slug)).toEqual([d]);
        expect(count('SELECT COUNT(*) AS n FROM entities')).toBe(before); // a plan writes nothing
        const res = bridge.linkProjects(conn, 't');
        expect(res.linked.length).toBe(3);
        expect(res.created.length).toBe(1);
        expect(entityOf(a)).toBe(byName);
        expect(entityOf(c)).toBe(bySlug);
        const made = entities.get(conn, entityOf(d));
        expect(made).toMatchObject({ kind: 'project', name: 'Delta Project', aliases: ['delta'], rev: 1 });
    });

    test('never guesses: several matches, a match another record owns, and two records after one entity are reported and left alone', () => {
        ent('Twin A', { aliases: ['twin'] });
        ent('Twin B', { aliases: ['twin'] });
        const amb = bare('Twin', 'twin-1');
        ent('Owned');
        const owner = bare('Owned', 'owned-rec');
        conn.prepare('UPDATE projects SET entity_id = (SELECT id FROM entities WHERE name = ?) WHERE slug = ?').run('Owned', owner);
        const second = bare('Owned', 'owned-rec-2');
        ent('Shared');
        const s1 = bare('Shared', 'shared-1');
        const s2 = bare('Shared', 'shared-2');
        const n = count('SELECT COUNT(*) AS n FROM entities');
        const res = bridge.linkProjects(conn, 't');
        const slugs = res.ambiguous.map((r) => r.slug).sort();
        expect(slugs).toEqual([amb, second, s1, s2].sort());
        for (const s of [amb, second, s1, s2]) expect(entityOf(s)).toBeNull();
        expect(entityOf(owner)).not.toBeNull();
        expect(count('SELECT COUNT(*) AS n FROM entities')).toBe(n + res.created.length); // nothing made for an ambiguous record
        expect(res.ambiguous.find((r) => r.slug === amb).candidates.length).toBe(2);
    });

    test('two records with the same title get two entities (the second named "Title (slug)"); a second run changes nothing', () => {
        const a = bare('Chabahil', 'chabahil');
        const b = bare('Chabahil', 'chabahil-2');
        const first = bridge.linkProjects(conn, 't');
        expect(first.created.length).toBe(2);
        expect(entities.get(conn, entityOf(a)).name).toBe('Chabahil');
        expect(entities.get(conn, entityOf(b)).name).toBe('Chabahil (chabahil-2)');
        expect(entityOf(a)).not.toBe(entityOf(b));
        const snap = conn.prepare('SELECT id, slug, entity_id FROM projects ORDER BY id').all();
        const ents = count('SELECT COUNT(*) AS n FROM entities');
        const again = bridge.linkProjects(conn, 't');
        expect(again.linked.length + again.created.length).toBe(0);
        expect(again.already).toBe(snap.length);
        expect(conn.prepare('SELECT id, slug, entity_id FROM projects ORDER BY id').all()).toEqual(snap);
        expect(count('SELECT COUNT(*) AS n FROM entities')).toBe(ents);
    });

    test('a new project gets its entity at once (and an existing entity of that name is linked, not duplicated)', () => {
        const existing = ent('Fresh Idea');
        const r = projects.create(conn, { title: 'Fresh Idea' }, 't');
        expect(entityOf(r.slug)).toBe(existing);
        const r2 = projects.create(conn, { title: 'Totally New' }, 't');
        expect(entities.get(conn, entityOf(r2.slug))).toMatchObject({ kind: 'project', name: 'Totally New', aliases: ['totally-new'] });
    });

    test('projects get answers entity_id and entity_name (also for an old revision); the revision does not hold the pointer', () => {
        const r = projects.create(conn, { title: 'Gamma' }, 't');
        const got = projects.get(conn, r.slug);
        expect(got).toMatchObject({ entity_id: entityOf(r.slug), entity_name: 'Gamma' });
        projects.update(conn, r.slug, { next_step: 'x' }, 't');
        expect(projects.get(conn, r.slug, { rev: 1 })).toMatchObject({ entity_name: 'Gamma' });
        expect(JSON.stringify(conn.prepare('SELECT snapshot FROM project_revisions').all())).not.toMatch(/entity_id/);
        conn.prepare('UPDATE projects SET entity_id = NULL').run();
        expect(projects.get(conn, r.slug)).toMatchObject({ entity_id: null, entity_name: null });
    });
});

describe('merge', () => {
    function setup() {
        const to = ent('DataEcho', { aliases: ['Data Echo'], notes: 'keep me' });
        const from = ent('dataecho-ml', { aliases: ['de-ml'] });
        const other = entities.create(conn, { kind: 'person', name: 'Mira' }, 't').id;
        const org = entities.create(conn, { kind: 'organization', name: 'Lab' }, 't').id;
        link(ref('entities', to), ref('entities', org), 'owner');       // the target has it already
        link(ref('entities', from), ref('entities', org), 'owner');     // duplicate after the move
        link(ref('entities', from), ref('entities', other), 'worked-with'); // moves
        const holder = projects.create(conn, { title: 'Holder' }, 't').slug;
        link(ref('projects', holder), ref('entities', from), 'about');       // moves
        link(ref('entities', from), ref('entities', to), 'related');        // joins the two: disappears
        return { to, from, other, org };
    }
    const linkCountOf = (id) => count(`SELECT COUNT(*) AS n FROM links WHERE (from_domain = 'entities' AND from_id = ?) OR (to_domain = 'entities' AND to_id = ?)`, String(id), String(id));

    test('preview writes nothing and counts moved, deduplicated and dropped links; target after = unique union', () => {
        const { to, from } = setup();
        const before = [count('SELECT COUNT(*) AS n FROM links'), count('SELECT COUNT(*) AS n FROM entities'), count('SELECT COUNT(*) AS n FROM entity_revisions')];
        const pre = bridge.mergePreview(conn, from, to);
        expect(pre.blockers).toEqual([]);
        expect(pre.links).toMatchObject({ total: 4, moved: 2, deduped: 1, dropped: 1, target_before: 2, target_after: 3 });
        expect(pre.aliases_added).toEqual(['dataecho-ml', 'de-ml']);
        expect(pre.revisions_kept).toBe(1);
        expect(pre.from.label).toBe('dataecho-ml');
        expect([count('SELECT COUNT(*) AS n FROM links'), count('SELECT COUNT(*) AS n FROM entities'), count('SELECT COUNT(*) AS n FROM entity_revisions')]).toEqual(before);
    });

    test('apply: links moved and deduped, old names become aliases, merge revision, ledger keeps the history, merged entity is gone', () => {
        const { to, from, other } = setup();
        expect(err(() => bridge.merge(conn, from, to, 'admin')).code).toBe('confirm_required');
        const res = bridge.merge(conn, from, to, 'admin', { confirm: true });
        expect(res).toMatchObject({ status: 'merged', id: to, from_id: from, counts: { links_moved: 2, links_deduped: 1, links_dropped: 1, aliases_added: 2, revisions_kept: 1, record_moved: 0 } });
        expect(conn.prepare('SELECT 1 FROM entities WHERE id = ?').get(from)).toBeUndefined();
        expect(linkCountOf(to)).toBe(3);
        expect(count("SELECT COUNT(*) AS n FROM links WHERE from_domain = 'entities' AND from_id = ? AND to_id = ?", String(to), String(other))).toBe(1);
        expect(count("SELECT COUNT(*) AS n FROM links WHERE to_domain = 'entities' AND to_id = ? AND from_domain = 'projects'", String(to))).toBe(1);
        expect(count("SELECT COUNT(*) AS n FROM links WHERE from_id = ? OR to_id = ?", String(from), String(from))).toBe(0);
        const e = entities.get(conn, to);
        expect(e.aliases).toEqual(['Data Echo', 'dataecho-ml', 'de-ml']);
        expect(e.notes).toBe('keep me');
        expect(e.rev).toBe(2);
        const hist = entities.history(conn, to);
        expect(hist[0]).toMatchObject({ rev: 2, source: 'merge', actor: 'admin' });
        expect(hist.length).toBe(2);
        const ledger = conn.prepare('SELECT * FROM entity_merges').get();
        expect(ledger).toMatchObject({ from_id: from, into_id: to, links_moved: 2, links_deduped: 1, links_dropped: 1, actor: 'admin' });
        expect(JSON.parse(ledger.from_snapshot)).toMatchObject({ kind: 'project', name: 'dataecho-ml', aliases: ['de-ml'] });
        expect(JSON.parse(ledger.from_revisions).map((r) => r.rev)).toEqual([1]);
    });

    test('alias resolution after the merge: the old names find the target, [[wikilinks]] to them still resolve', () => {
        const { to, from } = setup();
        bridge.merge(conn, from, to, 'admin', { confirm: true });
        expect(entities.find(conn, 'DATAECHO-ML').entities.map((e) => e.id)).toEqual([to]);
        expect(entities.find(conn, 'de-ml').entities.map((e) => e.id)).toEqual([to]);
        const r = wikiresolve.resolveOne(conn, { target: 'dataecho-ml' }, { visible: null });
        expect(r).toMatchObject({ status: 'resolved', domain: 'entities', id: String(to), candidates: 1 });
    });

    test('a project record on the merged entity moves to the target; both having a record is refused', () => {
        const to = ent('Core');
        const from = ent('core-old');
        const rec = bare('Core Old', 'core-old-rec');
        conn.prepare('UPDATE projects SET entity_id = ? WHERE slug = ?').run(from, rec);
        expect(bridge.mergePreview(conn, from, to).project_record).toEqual({ from: rec, into: null, moves: true });
        const res = bridge.merge(conn, from, to, 'admin', { confirm: true });
        expect(res.counts.record_moved).toBe(1);
        expect(entityOf(rec)).toBe(to);
        const x = ent('Other');
        const y = ent('Other2');
        const rx = bare('Other', 'rx');
        const ry = bare('Other2', 'ry');
        conn.prepare('UPDATE projects SET entity_id = ? WHERE slug = ?').run(x, rx);
        conn.prepare('UPDATE projects SET entity_id = ? WHERE slug = ?').run(y, ry);
        const e = err(() => bridge.merge(conn, x, y, 'admin', { confirm: true }));
        expect(e).toMatchObject({ status: 409, code: 'merge_blocked' });
        expect(e.extra.blockers).toEqual(['both_have_records']);
        expect(entityOf(rx)).toBe(x);
    });

    test('refuses itself, other kinds, machines and an alias overflow; nothing changes', () => {
        const a = ent('A');
        const p = entities.create(conn, { kind: 'person', name: 'P' }, 't').id;
        const d1 = entities.create(conn, { kind: 'device', name: 'Box 1' }, 't').id;
        const d2 = entities.create(conn, { kind: 'device', name: 'Box 2' }, 't').id;
        expect(bridge.mergePreview(conn, a, a).blockers).toEqual(['same_entity']);
        expect(bridge.mergePreview(conn, a, p).blockers).toEqual(['kind_mismatch']);
        expect(bridge.mergePreview(conn, d1, d2).blockers).toEqual(['machine_kind']);
        const big = ent('Big', { aliases: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] });
        const small = ent('Small', { aliases: ['s1', 's2'] });
        expect(bridge.mergePreview(conn, small, big).blockers).toEqual(['too_many_aliases']);
        expect(err(() => bridge.merge(conn, small, big, 'admin', { confirm: true })).status).toBe(409);
        expect(count('SELECT COUNT(*) AS n FROM entities WHERE id IN (?, ?)', small, big)).toBe(2);
        expect(err(() => bridge.mergePreview(conn, 99999, a)).status).toBe(404);
    });

    test('suggestions that pointed at the merged entity point at the target; the audit detail has ids and counts only', () => {
        const to = ent('Target');
        const from = ent('Old Target');
        conn.prepare("INSERT INTO entity_suggestions (name, kind, count, first_seen, last_seen, status, resolved_entity_id) VALUES ('Old Target X', 'project', 1, 'a', 'b', 'accepted', ?)").run(from);
        const res = bridge.merge(conn, from, to, 'admin', { confirm: true });
        expect(conn.prepare('SELECT resolved_entity_id AS r FROM entity_suggestions').get().r).toBe(to);
        const detail = bridge.mergeAuditDetail(res);
        expect(Object.keys(detail).sort()).toEqual(['aliases_added', 'from_id', 'into_id', 'kind', 'links_deduped', 'links_dropped', 'links_moved', 'record_moved', 'rev', 'revisions_kept']);
        expect(JSON.stringify(detail)).not.toMatch(/Target/);
    });
});

describe('one node per project in the graph and in search', () => {
    function world() {
        const slug = projects.create(conn, { title: 'Glasshouse', next_step: 'ship', notes_md: 'tide notes' }, 't').slug;
        const e = entityOf(slug);
        const org = entities.create(conn, { kind: 'organization', name: 'Harbour Lab' }, 't').id;
        const topic = entities.create(conn, { kind: 'topic', name: 'Tides' }, 't').id;
        link(ref('entities', e), ref('entities', org), 'part-of');   // stored on the entity
        link(ref('projects', slug), ref('entities', topic), 'about'); // stored on the record
        link(ref('projects', slug), ref('entities', e), 'related');   // between the two ends of one thing
        return { slug, e, org, topic };
    }

    test('the neighbourhood from the entity or from the record is the same: one project node, both sets of links, no self edge', () => {
        const { slug, e } = world();
        for (const [d, i] of [['projects', slug], ['entities', String(e)]]) {
            const g = graph.neighborhood(conn, { domain: d, id: i, depth: 1 });
            expect(g.center).toBe(`projects:${slug}`);
            expect(g.nodes.filter((n) => n.title === 'Glasshouse').length).toBe(1);
            expect(g.nodes.some((n) => n.key === `entities:${e}`)).toBe(false);
            expect(g.nodes.map((n) => n.title).sort()).toEqual(['Glasshouse', 'Harbour Lab', 'Tides']);
            expect(g.edges.length).toBe(2);
        }
    });

    test('the overview and the hubs list the project once; an entity of a record is not "unlinked" and not listed twice', () => {
        const { slug, e } = world();
        const ov = graph.overview(conn);
        expect(ov.nodes.filter((n) => n.title === 'Glasshouse').map((n) => n.key)).toEqual([`projects:${slug}`]);
        expect(ov.nodes.find((n) => n.key === `projects:${slug}`).degree).toBe(2);
        expect(graph.hubs(conn, { limit: 5 }).filter((n) => n.title === 'Glasshouse').length).toBe(1);
        const un = graph.unlinked(conn, {});
        expect(un.counts.projects.unlinked).toBe(0);
        const ents = graph.unlinked(conn, { domain: 'entities' });
        expect(ents.records.some((r) => r.id === String(e))).toBe(false);
    });

    test('search shows a project that matched by an entity name or alias once, as the record, with its entity id', () => {
        const { slug, e } = world();
        entities.update(conn, e, { aliases: ['Greenhouse'] }, 't');
        const res = search.search(conn, 'Greenhouse');
        const hits = res.groups.flatMap((g) => g.results.map((r) => [g.domain, r.id]));
        expect(hits).toEqual([['projects', slug]]);
        expect(res.groups[0].results[0].entity_id).toBe(e);
        expect(res.total).toBe(1);
        const both = search.search(conn, 'glasshouse');
        expect(both.groups.flatMap((g) => g.results.map((r) => r.domain))).toEqual(['projects']);
        // an entity that is not a project record is still its own hit
        entities.create(conn, { kind: 'person', name: 'Glass Person' }, 't');
        expect(search.search(conn, 'glass').groups.map((g) => g.domain).filter((d) => d !== 'portfolio').sort()).toEqual(['entities', 'projects']);
        // when only entities are searched, nothing is folded away
        expect(search.search(conn, 'Greenhouse', { domains: ['entities'] }).groups[0].results[0].id).toBe(e);
    });
});

describe('admin API', () => {
    const H = { 'X-Requested-With': 'hub-admin' };
    let agent;
    beforeAll(async () => {
        agent = request.agent(app);
        await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
    });
    afterAll(() => db.close());

    test('merge preview and apply; the entity page data carries the project record; audit has no names', async () => {
        const c = db.get();
        const to = entities.create(c, { kind: 'project', name: 'Route Target' }, 't').id;
        const from = entities.create(c, { kind: 'project', name: 'Route Old', aliases: ['ro'] }, 't').id;
        const rec = projects.create(c, { title: 'Route Target' }, 't').slug;
        expect(c.prepare('SELECT entity_id FROM projects WHERE slug = ?').get(rec).entity_id).toBe(to);
        const one = (await agent.get(`/admin/api/entities/${to}`).expect(200)).body;
        expect(one.project_record).toMatchObject({ slug: rec, title: 'Route Target' });
        expect((await agent.get(`/admin/api/entities/${from}`).expect(200)).body.project_record).toBeNull();
        const pre = (await agent.get(`/admin/api/entities/${from}/merge-preview?into=${to}`).expect(200)).body;
        expect(pre).toMatchObject({ blockers: [], aliases_added: ['Route Old', 'ro'] });
        await agent.post(`/admin/api/entities/${from}/merge`).send({ into: to, confirm: true }).expect(403);
        await agent.post(`/admin/api/entities/${from}/merge`).set(H).send({ into: to }).expect(400);
        const res = (await agent.post(`/admin/api/entities/${from}/merge`).set(H).send({ into: to, confirm: true }).expect(200)).body;
        expect(res).toMatchObject({ status: 'merged', id: to, from_id: from, backup: null });
        const row = c.prepare("SELECT detail FROM audit_log WHERE action = 'entity_merged'").get();
        expect(JSON.parse(row.detail)).toMatchObject({ from_id: from, into_id: to, links_moved: 0 });
        expect(row.detail).not.toMatch(/Route/);
        await agent.get(`/admin/api/entities/${from}`).expect(404);
        const bad = await agent.post(`/admin/api/entities/${to}/merge`).set(H).send({ into: to, confirm: true }).expect(409);
        expect(bad.body.blockers).toEqual(['same_entity']);
    });
});
