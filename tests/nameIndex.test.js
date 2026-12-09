process.env.HUB_DB_FILE = ':memory:';

// Every name in this file is invented.
const db = require('../db');
const { REGISTRY } = require('../services/domains');
const nameIndex = require('../services/nameIndex');
const entities = require('../services/entities');
const notes = require('../services/notes');
const papers = require('../services/papers');
const projects = require('../services/projects');
const { compare } = require('../scripts/name-index-compare');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const entity = (kind, name, aliases = []) => entities.create(conn, { kind, name, aliases }, 'test').id;
const hits = (name, opts) => nameIndex.resolve(conn, name, opts).map((m) => `${m.domain}:${m.id}`);

describe('registry hooks', () => {
    test('the domains that go by name register one', () => {
        expect(Object.keys(REGISTRY).filter((d) => REGISTRY[d].names).sort()).toEqual(['entities', 'machines', 'notes', 'papers', 'projects']);
    });

    test('a hook gives domain, id, name, aliases and kind label', () => {
        const id = entity('person', 'Mira Delgado', ['MD']);
        expect(REGISTRY.entities.names(conn)).toEqual([{ domain: 'entities', id: String(id), name: 'Mira Delgado', aliases: ['MD'], kindLabel: 'person' }]);
    });

    test('machines, projects and papers are named records', () => {
        require('../services/machines').create(conn, { kind: 'device', name: 'Box', aliases: ['the box'] }, 'test');
        projects.create(conn, { title: 'Sample Rig' }, 'test', { admin: true });
        papers.create(conn, { title: 'On Sample Rigs', status: 'drafting' }, 'test');
        expect(REGISTRY.machines.names(conn)).toMatchObject([{ domain: 'machines', name: 'Box', aliases: ['the box'], kindLabel: 'device' }]);
        expect(REGISTRY.projects.names(conn)[0]).toMatchObject({ name: 'Sample Rig', kindLabel: 'project' });
        expect(REGISTRY.projects.names(conn)[0].aliases).toContain('sample-rig');
        expect(hits('sample-rig')).toContain('projects:sample-rig');
        expect(hits('on sample rigs')).toContain('papers:on-sample-rigs');
    });
});

describe('rebuild and resolve', () => {
    test('rebuild fills the table once per name and record, from scratch', () => {
        entity('person', 'Mira', ['MD']);
        expect(nameIndex.rebuild(conn)).toEqual({ records: 1, names: 2 });
        expect(nameIndex.rebuild(conn)).toEqual({ records: 1, names: 2 });
        expect(conn.prepare('SELECT COUNT(*) AS n FROM name_index').get().n).toBe(2);
    });

    test('returns every match, any case, and filters by kind and readable domain', () => {
        const person = entity('person', 'Atlas');
        const topic = entity('topic', 'Maps', ['atlas']);
        const note = notes.create(conn, { title: 'ATLAS' }, 'test').id;
        expect(hits('atlas')).toEqual([`entities:${person}`, `entities:${topic}`, `notes:${note}`]);
        expect(hits('atlas', { kinds: ['topic'] })).toEqual([`entities:${topic}`]);
        expect(hits('atlas', { visible: ['notes'] })).toEqual([`notes:${note}`]);
        expect(hits('atlas', { visible: [] })).toEqual([]);
        expect(hits('  ')).toEqual([]);
    });

    test('follows renames and deletes', () => {
        const id = entity('topic', 'Old Name');
        const note = notes.create(conn, { title: 'Draft' }, 'test').id;
        expect(hits('old name')).toEqual([`entities:${id}`]);
        conn.prepare('UPDATE entities SET name = ? WHERE id = ?').run('New Name', id);
        expect(hits('old name')).toEqual([]);
        expect(hits('new name')).toEqual([`entities:${id}`]);
        conn.prepare('DELETE FROM entities WHERE id = ?').run(id);
        expect(hits('new name')).toEqual([]);
        expect(hits('draft')).toEqual([`notes:${note}`]);
        conn.prepare("UPDATE notes SET removed_at = 'x' WHERE id = ?").run(note);
        expect(hits('draft')).toEqual([]);
    });
});

describe('compare script', () => {
    test('reports names that more than one record goes by', () => {
        entity('person', 'Solo');
        entity('person', 'Twin');
        entity('topic', 'Twin');
        const r = compare(conn);
        expect(r).toMatchObject({ names: 2, same: 1, differ: [] });
        expect(r.ambiguous).toMatchObject([{ name: 'Twin' }]);
    });
});

describe('mirror pairs', () => {
    const wikiresolve = require('../services/lib/wikiresolve');
    const projects = require('../services/projects');
    const stored = () => conn.prepare("SELECT to_domain || ':' || to_id AS t FROM links WHERE rel = 'mentions' ORDER BY t").all().map((r) => r.t);
    const mirror = () => {
        const eid = entity('project', 'Atlas');
        projects.create(conn, { title: 'Atlas' }, 'test');
        conn.prepare('UPDATE projects SET entity_id = ?').run(eid);
        return { eid, slug: conn.prepare('SELECT slug FROM projects').get().slug };
    };

    test('collapse into the record, and the link stays on the entity', () => {
        const { eid, slug } = mirror();
        expect(nameIndex.resolve(conn, 'atlas')).toMatchObject([{ domain: 'projects', id: slug, entityId: String(eid), entityMatched: true }]);
        const note = require('../services/notes').create(conn, { title: 'Src', body: 'x' }, 'test').id;
        const { res } = wikiresolve.syncMentions(conn, { domain: 'notes', id: String(note) }, '[[Atlas]]', 'test');
        expect(res.resolved).toMatchObject([{ domain: 'projects', id: slug, title: 'Atlas' }]);
        expect(res.ambiguous).toEqual([]);
        expect(stored()).toEqual([`entities:${eid}`]);
        expect(compare(conn)).toMatchObject({ differ: [], ambiguous: [] });
    });

    test('without the record domain the entity answers; without entities nothing does', () => {
        const { eid } = mirror();
        expect(hits('atlas', { visible: ['entities'] })).toEqual([`entities:${eid}`]);
        expect(wikiresolve.resolveBody(conn, '[[Atlas]]', { visible: ['projects'] }).unresolved).toEqual(['Atlas']);
    });

    test('a real clash is reported with every match and its type', () => {
        const { eid, slug } = mirror();
        const topic = entity('topic', 'Atlas');
        const res = wikiresolve.resolveBody(conn, '[[Atlas]]');
        expect(res.ambiguous).toMatchObject([{ target: 'Atlas', candidates: 2 }]);
        expect(res.ambiguous[0].matches.map((m) => `${m.domain}:${m.id}:${m.kind}`)).toEqual([`entities:${topic}:topic`, `projects:${slug}:project`]);
        expect(wikiresolve.walk(conn, '[[Atlas]]').targets[0].domain).toBe('entities');
        expect([String(eid), String(topic)]).toContain(wikiresolve.walk(conn, '[[Atlas]]').targets[0].id);
    });
});
