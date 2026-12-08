// Papers (migration 035, services/papers.js): records, revisions, log, linked projects, the paper entity. Every paper here is invented.
process.env.HUB_DB_FILE = ':memory:';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const db = require('../db');
const papers = require('../services/papers');
const projects = require('../services/projects');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());
const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const mk = (title, extra = {}) => papers.create(conn, { title, status: 'drafting', ...extra }, 't');

describe('migration 035', () => {
    test('entities accept the paper kind and keep their triggers', () => {
        const e = require('../services/entities').create(conn, { kind: 'paper', name: 'P' }, 't');
        expect(conn.prepare('SELECT kind FROM entities WHERE id = ?').get(e.id).kind).toBe('paper');
        const names = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'entities' ORDER BY name").all().map((r) => r.name);
        expect(names).toEqual(['links_gone_entities', 'machines_from_entity_insert', 'machines_from_entity_kind',
            'name_index_entities_delete', 'name_index_entities_insert', 'name_index_entities_update']);
        const d = require('../services/entities').create(conn, { kind: 'device', name: 'Box' }, 't');
        expect(conn.prepare('SELECT COUNT(*) AS n FROM machines WHERE entity_id = ?').get(d.id).n).toBe(1);
    });

    test('upgrades a database at 034 and keeps ids, revisions, links and machines', () => {
        const dir = path.join(__dirname, '..', 'db', 'migrations');
        const old = new Database(':memory:');
        old.pragma('foreign_keys = ON');
        old.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
        for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '035').sort()) {
            const sql = fs.readFileSync(path.join(dir, f), 'utf8');
            if (/^PRAGMA\s+foreign_keys\s*=\s*OFF\s*;/im.test(sql)) old.pragma('foreign_keys = OFF');
            old.transaction(() => { old.exec(sql); old.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(f, 'x'); })();
            old.pragma('foreign_keys = ON');
        }
        old.prepare("INSERT INTO entities (kind, name, created_at, updated_at, updated_by) VALUES ('topic', 'T1', 'x', 'x', 'x')").run();
        old.prepare("INSERT INTO entities (kind, name, created_at, updated_at, updated_by) VALUES ('device', 'D1', 'x', 'x', 'x')").run();
        const before = old.prepare('SELECT id, kind, name FROM entities ORDER BY id').all();
        const revs = old.prepare('SELECT COUNT(*) AS n FROM machine_revisions').get().n;
        old.close();
        // run the real migration on a file copy via db.open
        const tmp = path.join(require('os').tmpdir(), `pa035-${process.pid}.db`);
        const seed = new Database(tmp);
        for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '035').sort()) {
            const sql = fs.readFileSync(path.join(dir, f), 'utf8');
            seed.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
            if (/^PRAGMA\s+foreign_keys\s*=\s*OFF\s*;/im.test(sql)) seed.pragma('foreign_keys = OFF');
            seed.transaction(() => { seed.exec(sql); seed.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(f, 'x'); })();
            seed.pragma('foreign_keys = ON');
        }
        seed.prepare("INSERT INTO entities (kind, name, created_at, updated_at, updated_by) VALUES ('topic', 'T1', 'x', 'x', 'x')").run();
        seed.prepare("INSERT INTO entities (kind, name, created_at, updated_at, updated_by) VALUES ('device', 'D1', 'x', 'x', 'x')").run();
        seed.close();
        const up = db.open(tmp);
        try {
            expect(up.prepare('SELECT id, kind, name FROM entities ORDER BY id').all()).toEqual(before);
            expect(up.prepare('SELECT COUNT(*) AS n FROM machine_revisions').get().n).toBe(revs);
            expect(up.pragma('foreign_key_check')).toEqual([]);
            expect(up.prepare("SELECT name FROM schema_migrations WHERE name LIKE '035%'").get()).toBeTruthy();
        } finally { up.close(); for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(tmp + s); } catch (e) { /* none */ } }
    });
});

describe('create and read', () => {
    test('slug from the title, defaults, no mirror entity, revision 1', () => {
        const r = mk('A Study of Things');
        expect(r).toMatchObject({ status: 'created', slug: 'a-study-of-things', rev: 1 });
        const p = papers.get(conn, 'A-Study-Of-Things');
        expect(p).toMatchObject({ title: 'A Study of Things', status: 'drafting', deadline: null, co_authors: [], tags: [], brief: null, overleaf: null, projects: [] });
        expect(p.entity_id).toBeNull();
        expect(p.entity_name).toBeNull();
        expect(conn.prepare("SELECT COUNT(*) AS n FROM entities WHERE kind = 'paper'").get().n).toBe(0);
    });

    test('an explicit slug, a taken slug (409) and a bad slug', () => {
        expect(mk('One', { slug: 'my-paper' }).slug).toBe('my-paper');
        expect(code(() => mk('Two', { slug: 'MY-PAPER' }))).toBe('exists');
        expect(code(() => mk('Three', { slug: 'bad slug' }))).toBe('bad_slug');
        expect(mk('One').slug).toBe('one');
        expect(mk('One').slug).toBe('one-2');
    });

    test('validation: title, status, deadline, tags, brief length', () => {
        expect(code(() => papers.create(conn, {}, 't'))).toBe('bad_title');
        expect(code(() => mk('X', { status: 'done' }))).toBe('bad_status');
        expect(code(() => mk('X', { deadline: '2027-02-30' }))).toBe('bad_deadline');
        expect(code(() => mk('X', { deadline: 'soon' }))).toBe('bad_deadline');
        expect(mk('Tagged', { tags: ['CCI', ' cci ', 'Journal'] }).status).toBe('created');
        expect(papers.get(conn, 'tagged').tags).toEqual(['cci', 'journal']);
        expect(code(() => mk('Long', { brief: 'x'.repeat(1501) }))).toBe('brief_too_long');
        expect(code(() => mk('Odd', { nonsense: 1 }))).toBe('bad_field');
    });

    test('list: status order, filters, q', () => {
        mk('Alpha', { status: 'idea' }); mk('Beta', { status: 'drafting', tags: ['chi'], deadline: '2027-09-01' }); mk('Gamma', { status: 'archived' });
        const l = papers.list(conn);
        expect(l.papers.map((p) => p.slug)).toEqual(['beta', 'alpha', 'gamma']);
        expect(papers.list(conn, { status: 'idea' }).papers.map((p) => p.slug)).toEqual(['alpha']);
        expect(papers.list(conn, { tag: 'CHI' }).papers.map((p) => p.slug)).toEqual(['beta']);
        expect(papers.list(conn, { q: 'gam' }).total).toBe(1);
        expect(code(() => papers.list(conn, { status: 'x' }))).toBe('bad_status');
    });

    test('locate finds by title, tag and venue', () => {
        mk('Dominant Hand Study', { venue: 'CHI 2027', tags: ['chi'] });
        expect(papers.locate(conn, 'dominant').matches[0]).toMatchObject({ slug: 'dominant-hand-study', matched: 'slug' });
        expect(papers.locate(conn, 'chi 2027').matches[0].slug).toBe('dominant-hand-study');
        expect(papers.locate(conn, 'zzz').matches).toEqual([]);
    });
});

describe('update, revisions, restore', () => {
    test('only sent fields change; same value is unchanged; history and get at rev', () => {
        const { slug } = mk('Rev Paper', { venue: 'A' });
        expect(papers.update(conn, slug, { venue: 'A' }, 't').status).toBe('unchanged');
        const u = papers.update(conn, slug, { venue: 'B', next_step: 'Write intro', note: 'why' }, 'agent');
        expect(u).toMatchObject({ status: 'updated', rev: 2, fields: ['venue', 'next_step'] });
        expect(papers.history(conn, slug).map((h) => [h.rev, h.source, h.actor])).toEqual([[2, 'edit', 'agent'], [1, 'create', 't']]);
        expect(papers.get(conn, slug, { rev: 1 }).venue).toBe('A');
        expect(code(() => papers.update(conn, slug, {}, 't'))).toBe('bad_request');
    });

    test('restore is a new revision', () => {
        const { slug } = mk('Rest', { venue: 'A', tags: ['x'] });
        papers.update(conn, slug, { venue: 'B', tags: [] }, 't');
        const r = papers.restore(conn, slug, 1, 't');
        expect(r).toMatchObject({ status: 'updated', rev: 3 });
        expect(papers.get(conn, slug)).toMatchObject({ venue: 'A', tags: ['x'] });
        expect(papers.restore(conn, slug, 3, 't').status).toBe('unchanged');
        expect(code(() => papers.restore(conn, slug, 99, 't'))).toBe('no_revision');
    });

    test('overleaf is admin only and validated', () => {
        const { slug } = mk('Ov');
        const ov = { project_id: 'abc123def456', push_mode: 'approval' };
        expect(code(() => papers.update(conn, slug, { overleaf: ov }, 't'))).toBe('admin_only');
        expect(code(() => papers.update(conn, slug, { overleaf: { project_id: '!' } }, 't', { admin: true }))).toBe('bad_overleaf');
        expect(papers.update(conn, slug, { overleaf: ov }, 't', { admin: true }).status).toBe('updated');
        expect(papers.get(conn, slug).overleaf).toEqual({ type: 'overleaf', project_id: 'abc123def456', push_mode: 'approval' });
        papers.update(conn, slug, { overleaf: null }, 't', { admin: true });
        expect(papers.get(conn, slug).overleaf).toBeNull();
    });
});

describe('linked projects', () => {
    test('many to many by slug; unknown refused; shown in get and restored', () => {
        projects.create(conn, { title: 'DataEcho', status: 'active' }, 't');
        projects.create(conn, { title: 'Twin', status: 'active' }, 't');
        const { slug } = mk('Linked', { projects: ['dataecho', 'twin'] });
        expect(papers.get(conn, slug).projects.map((p) => p.slug)).toEqual(['dataecho', 'twin']);
        expect(code(() => papers.update(conn, slug, { projects: ['nope'] }, 't'))).toBe('unknown_project');
        papers.update(conn, slug, { projects: ['twin'] }, 't');
        expect(papers.list(conn, { project: 'dataecho' }).total).toBe(0);
        expect(papers.list(conn, { project: 'TWIN' }).total).toBe(1);
        papers.restore(conn, slug, 1, 't');
        expect(papers.get(conn, slug).projects.map((p) => p.slug)).toEqual(['dataecho', 'twin']);
        conn.prepare("DELETE FROM projects WHERE slug = 'twin'").run();
        expect(papers.get(conn, slug).projects.map((p) => p.slug)).toEqual(['dataecho']);
    });
});

describe('log and card', () => {
    test('append, page, filter; card cuts long entries and shows 6', () => {
        const { slug } = mk('Logged', { brief: 'Start here.' });
        for (let i = 0; i < 8; i++) papers.logAdd(conn, slug, { text: `entry ${i}${i === 7 ? 'x'.repeat(400) : ''}`, type: i === 0 ? 'decision' : 'note' }, 'a');
        const page = papers.logList(conn, slug, { limit: 5 });
        expect(page.total).toBe(8);
        expect(page.entries).toHaveLength(5);
        expect(page.next_before).not.toBeNull();
        expect(papers.logList(conn, slug, { type: 'decision' }).total).toBe(1);
        const card = papers.getCard(conn, slug);
        expect(card.brief).toBe('Start here.');
        expect(card.log).toHaveLength(6);
        expect(card.log[0].text).toMatch(/more chars; use the log action/);
        expect(card.log_more).toBe(true);
        expect('overleaf' in card).toBe(false);
        expect(code(() => papers.logAdd(conn, slug, { text: '' }, 'a'))).toBe('bad_request');
        expect(code(() => papers.logAdd(conn, slug, { text: 'x', type: 'zzz' }, 'a'))).toBe('bad_type');
    });
});

describe('remove', () => {
    test('needs confirm; the record, its revisions, log and links go; the entity stays', () => {
        const { slug } = mk('Gone');
        papers.logAdd(conn, slug, { text: 'x' }, 'a');
        const e = require('./fixtures/legacyMirror').legacyMirror(conn, 'papers', slug);
        expect(code(() => papers.remove(conn, slug, {}))).toBe('confirm_required');
        const r = papers.remove(conn, slug, { confirm: true });
        expect(r.counts).toMatchObject({ revisions: 1, log: 1 });
        expect(code(() => papers.get(conn, slug))).toBe('not_found');
        expect(conn.prepare('SELECT 1 FROM entities WHERE id = ?').get(e)).toBeTruthy();
    });
});
