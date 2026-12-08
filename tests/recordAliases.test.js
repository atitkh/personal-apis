process.env.HUB_DB_FILE = ':memory:';

// Every name in this file is invented.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const nameIndex = require('../services/nameIndex');
const entities = require('../services/entities');
const papers = require('../services/papers');
const projects = require('../services/projects');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const hits = (name) => nameIndex.resolve(conn, name).map((m) => `${m.domain}:${m.id}`);
const { legacyMirror } = require('./fixtures/legacyMirror');
const mirror = (rec) => entities.get(conn, rec.entity_id).aliases;

test('the migration seeds each record with a copy of its mirror aliases', () => {
    const p = projects.create(conn, { title: 'Sample Rig' }, 'test', { admin: true }).slug;
    const q = papers.create(conn, { title: 'On Sample Rigs' }, 'test').slug;
    legacyMirror(conn, 'projects', p);
    legacyMirror(conn, 'papers', q);
    entities.update(conn, projects.get(conn, p).entity_id, { aliases: ['SR', 'the rig'] }, 'test');
    entities.update(conn, papers.get(conn, q).entity_id, { aliases: ['OSR'] }, 'test');
    // Back to the shape before 037, then run it.
    for (const t of ['papers', 'projects']) {
        conn.exec(`DROP TRIGGER name_index_${t}_update; ALTER TABLE ${t} DROP COLUMN aliases;
            CREATE TRIGGER name_index_${t}_update AFTER UPDATE OF title ON ${t} BEGIN SELECT 1; END;`);
    }
    conn.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', '037_record_aliases.sql'), 'utf8'));
    expect(projects.get(conn, p).aliases).toEqual(['SR', 'the rig']);
    expect(papers.get(conn, q).aliases).toEqual(['OSR']);
    expect(mirror(projects.get(conn, p))).toEqual(['SR', 'the rig']);
});

describe.each([
    // records with a legacy mirror that holds the copy of their aliases (new records get no mirror since S4b)
    ['projects', projects, () => { const s = projects.create(conn, { title: 'Sample Rig', aliases: ['First'] }, 'test', { admin: true }).slug; legacyMirror(conn, 'projects', s, { aliases: ['First'] }); return s; }],
    ['papers', papers, () => { const s = papers.create(conn, { title: 'On Sample Rigs', aliases: ['First'] }, 'test').slug; legacyMirror(conn, 'papers', s, { aliases: ['First'] }); return s; }],
])('%s aliases', (domain, service, make) => {
    test('round trip, history, restore, resolve and the one way copy to the mirror', () => {
        const slug = make();
        expect(mirror(service.get(conn, slug))).toContain('First');
        entities.update(conn, service.get(conn, slug).entity_id, { aliases: [...mirror(service.get(conn, slug)), 'Entity Only'] }, 'test');
        expect(service.update(conn, slug, { aliases: ['Zephyr', 'zephyr', ' '] }, 'test', { admin: true }).fields).toEqual(['aliases']);
        expect(service.get(conn, slug).aliases).toEqual(['Zephyr']);
        expect(service.get(conn, slug, { rev: 1 }).aliases).toEqual(['First']);
        expect(hits('zephyr')).toEqual([`${domain}:${slug}`]);
        expect(nameIndex.resolve(conn, 'First')).toEqual([]);
        expect(mirror(service.get(conn, slug))).toEqual(expect.arrayContaining(['Zephyr', 'Entity Only']));
        expect(mirror(service.get(conn, slug))).not.toContain('First');
        service.restore(conn, slug, 1, 'test', { admin: true });
        expect(service.get(conn, slug).aliases).toEqual(['First']);
        expect(mirror(service.get(conn, slug))).not.toContain('Zephyr');
    });

    test('the entity limits apply', () => {
        const slug = make();
        expect(() => service.update(conn, slug, { aliases: Array.from({ length: 11 }, (_, i) => `a${i}`) }, 'test')).toThrow(/At most 10/);
        expect(() => service.update(conn, slug, { aliases: ['x'.repeat(61)] }, 'test')).toThrow();
    });
});
