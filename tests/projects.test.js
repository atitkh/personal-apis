process.env.HUB_DB_FILE = ':memory:';

// Every project in this file is invented.
const db = require('../db');
const projects = require('../services/projects');
const { seedMachines } = require('./fixtures/machines');
const links = require('../services/links');
const search = require('../services/search');
const audit = require('../services/audit');

let conn;
beforeEach(() => { conn = db.open(':memory:'); seedMachines(conn, ['builder', 'docker1']); });
afterEach(() => conn.close());

const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const mk = (extra = {}) => projects.create(conn, { title: 'Frobnicator Lab', summary: 'Sorts widgets', status: 'active', ...extra }, 'tester');

describe('create and validation', () => {
    test('files a project with revision 1, a slug from the title and defaults', () => {
        const r = mk({ title: '  NFT   Viewer - VR ' });
        expect(r).toEqual({ status: 'created', id: 1, slug: 'nft-viewer-vr', rev: 1 });
        expect(projects.get(conn, 'nft-viewer-vr')).toMatchObject({
            title: 'NFT Viewer - VR', published: 0, public_id: null, status: 'active', tech: [], links: [], extras: {}, repos: [], rev: 1, revisions: 1,
        });
    });

    test('slugs: given or derived, unique ignoring case, de-duped from the title', () => {
        expect(mk({ slug: 'frob' }).slug).toBe('frob');
        expect(mk().slug).toBe('frobnicator-lab');
        expect(mk().slug).toBe('frobnicator-lab-2');
        expect(mk().slug).toBe('frobnicator-lab-3');
        let err;
        try { mk({ slug: 'FROB' }); } catch (e) { err = e; }
        expect(err.code).toBe('exists');
        expect(err.status).toBe(409);
        expect(code(() => mk({ slug: 'Bad Slug' }))).toBe('bad_slug');
        expect(code(() => mk({ slug: 'x'.repeat(41) }))).toBe('bad_request');
        expect(projects.slugify('Agents & Bots: Ünïcode!')).toBe('agents-bots-unicode');
        expect(projects.slugify('???')).toBe('project');
        expect(projects.slugify('a'.repeat(60)).length).toBeLessThanOrEqual(40);
    });

    test('fields are checked', () => {
        expect(code(() => mk({ title: ' ' }))).toBe('bad_title');
        expect(code(() => projects.create(conn, { summary: 'x' }, 't'))).toBe('bad_title');
        expect(code(() => mk({ title: 't'.repeat(121) }))).toBe('bad_request');
        expect(code(() => mk({ status: 'dead' }))).toBe('bad_status');
        expect(code(() => mk({ kind: 'tool' }))).toBe('kind_retired');
        expect(code(() => mk({ colour: 'red' }))).toBe('bad_field');
        expect(code(() => mk({ tech: 'js' }))).toBe('bad_request');
        expect(code(() => mk({ date_sort: 'soon' }))).toBe('bad_date');
        expect(code(() => mk({ started_on: '2026-02-30' }))).toBe('bad_date');
        expect(code(() => mk({ discord_thread_id: 'abc' }))).toBe('bad_discord');
        expect(code(() => mk({ card_path: '/etc/passwd' }))).toBe('bad_path');
        expect(code(() => mk({ card_path: '../x.md' }))).toBe('bad_path');
        expect(code(() => mk({ extras: [1] }))).toBe('bad_extras');
        expect(projects.list(conn).total).toBe(0);
    });

    test('repos, locations, deployments and commands are checked and tidied', () => {
        for (const name of ['Mira', 'Ola']) require('../services/entities').create(conn, { kind: 'person', name }, 't');
        const r = mk({
            repos: [{ url: 'https://github.com/atitkh/Frob.git' }, { url: 'https://gitea.example.lan/voltex/frob', role: 'origin' }],
            locations: [{ host: 'builder', path: '/srv/frob', note: 'main checkout' }],
            deployments: [{ host: 'docker1', port: '8080', container: 'frob' }],
            commands: [{ label: 'test', command: '  npm test ' }],
            collaborators: ['Mira', 'Mira', ' Ola '],
            vault_ref: 'Frob API login',
        });
        const p = projects.get(conn, r.slug);
        expect(p.repos[0]).toEqual({ url: 'https://github.com/atitkh/Frob.git', host: 'github', owner: 'atitkh', name: 'Frob', role: null });
        expect(p.repos[1]).toMatchObject({ host: 'gitea', owner: 'voltex', name: 'frob', role: 'origin' });
        expect(p.locations).toEqual([{ host: 'builder', host_id: expect.any(Number), host_kind: 'device', host_aliases: [], path: '/srv/frob', note: 'main checkout' }]);
        expect(p.deployments[0]).toMatchObject({ host: 'docker1', port: 8080, container: 'frob', url: null });
        expect(p.commands).toEqual([{ label: 'test', command: 'npm test' }]);
        expect(p.collaborators).toEqual(['Mira', 'Ola']);
        expect(code(() => mk({ repos: [{ host: 'github' }] }))).toBe('bad_repo');
        expect(code(() => mk({ repos: [{ url: 'x', host: 'svn' }] }))).toBe('bad_repo');
        expect(code(() => mk({ repos: [{ url: 'x', extra: 1 }] }))).toBe('bad_field');
        expect(code(() => mk({ locations: [{ host: 'a' }] }))).toBe('bad_location');
        expect(code(() => mk({ deployments: [{ port: 80 }] }))).toBe('bad_deployment');
        expect(code(() => mk({ deployments: [{ host: 'a', port: 70000 }] }))).toBe('bad_deployment');
        expect(code(() => mk({ commands: [{ label: 'x' }] }))).toBe('bad_command');
        expect(code(() => mk({ repos: Array.from({ length: 11 }, (_, i) => ({ url: `https://github.com/a/r${i}` })) }))).toBe('bad_request');
    });

    test('vault_ref is a name only: anything that looks like a secret is refused, without echoing it', () => {
        for (const v of ['pak_abcdef1234567890', 'sk-live-whatever', 'AKIAABCDEFGH', '1234 5678 9012 3456', 'abcdefghijklmnopqrstuvwx1']) {
            let err;
            try { mk({ vault_ref: v }); } catch (e) { err = e; }
            expect(err && err.code).toBe('secret_like');
            expect(err.message).not.toContain(v);
        }
        expect(mk({ vault_ref: 'Frob production login' }).status).toBe('created');
        const p = projects.create(conn, { title: 'Plain' }, 't');
        expect(code(() => projects.update(conn, p.slug, { vault_ref: 'pak_abcdef1234567890' }, 't'))).toBe('secret_like');
    });

    test('date_sort is derived from the display text unless given', () => {
        expect(projects.deriveDateSort('2022')).toBe('2022');
        expect(projects.deriveDateSort('October 2024')).toBe('2024-10');
        expect(projects.deriveDateSort('Dec 10, 2024')).toBe('2024-12-10');
        expect(projects.deriveDateSort('March 21, 2026')).toBe('2026-03-21');
        expect(projects.deriveDateSort('sometime')).toBeNull();
        expect(mk({ date_text: 'October 2024' }).slug).toBe('frobnicator-lab');
        expect(projects.get(conn, 'frobnicator-lab').date_sort).toBe('2024-10');
        projects.update(conn, 'frobnicator-lab', { date_text: 'Dec 10, 2024' }, 't');
        expect(projects.get(conn, 'frobnicator-lab').date_sort).toBe('2024-12-10');
        projects.update(conn, 'frobnicator-lab', { date_text: '2020', date_sort: '2021-05' }, 't');
        expect(projects.get(conn, 'frobnicator-lab')).toMatchObject({ date_text: '2020', date_sort: '2021-05' });
    });
});

describe('list, get, locate', () => {
    beforeEach(() => {
        mk({ title: 'Alpha', status: 'shipped', categories: ['Webapp'], summary: 'alpha tool' });
        mk({ title: 'Beta', status: 'active', categories: ['Research', 'ML'], next_step: 'write the intro', page_md: '# Beta\nbody' });
        mk({ title: 'Gamma', status: 'paused', categories: ['Webapp'], locations: [{ host: 'builder', path: '/srv/gamma' }], repos: [{ url: 'https://gitea.example.lan/voltex/gamma-core' }],
            deployments: [{ host: 'docker1', container: 'gamma-web' }], commands: [{ label: 'run', command: 'npm start' }] });
        mk({ title: 'Delta', status: 'archived' });
        mk({ title: 'Epsilon', status: 'idea' });
    });

    test('list orders by status (active, paused, idea, shipped, archived) and filters', () => {
        expect(projects.list(conn).projects.map((p) => p.title)).toEqual(['Beta', 'Gamma', 'Epsilon', 'Alpha', 'Delta']);
        expect(projects.list(conn, { status: 'paused' }).projects.map((p) => p.title)).toEqual(['Gamma']);
        expect(projects.list(conn, { category: 'webapp' }).total).toBe(2);
        expect(projects.list(conn, { category: 'ML' }).projects.map((p) => p.slug)).toEqual(['beta']);
        expect(code(() => projects.list(conn, { category: 'Nope' }))).toBe('unknown_category');
        expect(code(() => projects.list(conn, { kind: 'tool' }))).toBe('kind_retired');
        expect(projects.list(conn, { q: 'INTRO' }).projects.map((p) => p.slug)).toEqual(['beta']);
        expect(projects.list(conn, { published: 0 }).total).toBe(5);
        expect(projects.list(conn, { published: '1' }).total).toBe(0);
        expect(projects.list(conn, { limit: 2, offset: 1 }).projects.map((p) => p.slug)).toEqual(['gamma', 'epsilon']);
        expect(code(() => projects.list(conn, { status: 'x' }))).toBe('bad_status');
        const beta = projects.list(conn, { q: 'beta' }).projects[0];
        expect(beta).toMatchObject({ has_page: true, repo_count: 0 });
        expect(beta.page_md).toBeUndefined();
    });

    test('get by slug (any case), with or without the page; unknown is 404', () => {
        expect(projects.get(conn, 'BETA').page_md).toBe('# Beta\nbody');
        const noPage = projects.get(conn, 'beta', { noPage: true });
        expect(noPage.page_md).toBeUndefined();
        expect(noPage.page_chars).toBe(11);
        expect(code(() => projects.get(conn, 'nope'))).toBe('not_found');
        expect(code(() => projects.get(conn, 12))).toBe('not_found');
    });

    test('locate: slug, title, a path inside the folder, a repo or a container fragment', () => {
        const at = (q) => projects.locate(conn, q).projects.map((p) => p.slug);
        expect(at('gamma')).toEqual(['gamma']);
        expect(at('/srv/gamma')).toEqual(['gamma']);
        expect(at('/srv/gamma/src/index.js')).toEqual(['gamma']);
        expect(at('gamma-core')).toEqual(['gamma']);
        expect(at('gamma-web')).toEqual(['gamma']);
        expect(at('voltex/gamma-core')).toEqual(['gamma']);
        expect(at('zzz')).toEqual([]);
        const hit = projects.locate(conn, 'Gamma').projects[0];
        expect(hit).toMatchObject({ slug: 'gamma', status: 'paused', commands: [{ label: 'run', command: 'npm start' }], locations: [{ host: 'builder', path: '/srv/gamma', note: null }] });
        expect(hit.deployments[0]).toMatchObject({ container: 'gamma-web' });
        expect(hit.notes_md).toBeUndefined();
        expect(code(() => projects.locate(conn, 'a'))).toBe('bad_request');
        expect(at('a-b-c-nothing')).toEqual([]);
    });

    test('best match first: an exact slug beats a partial title', () => {
        mk({ title: 'Gamma Ray Viewer' });
        expect(projects.locate(conn, 'gamma').projects.map((p) => p.slug)).toEqual(['gamma', 'gamma-ray-viewer']);
    });
});

describe('revisions, restore, history', () => {
    test('edit keeps a revision per change; unchanged writes nothing; restore is a new revision', () => {
        const { slug } = mk();
        expect(projects.update(conn, slug, { next_step: 'ship it' }, 'tester')).toMatchObject({ status: 'updated', rev: 2, fields: ['next_step'] });
        expect(projects.update(conn, slug, { next_step: 'ship it' }, 'tester').status).toBe('unchanged');
        expect(projects.update(conn, slug, { next_step: 'later', status: 'paused', tech: ['JS'], note: 'rethink' }, 'tester').fields).toEqual(['tech', 'status', 'next_step']);
        expect(projects.history(conn, slug).map((h) => [h.rev, h.source, h.current])).toEqual([[3, 'edit', true], [2, 'edit', false], [1, 'create', false]]);
        expect(projects.history(conn, slug)[0].note).toBe('rethink');
        expect(projects.get(conn, slug, { rev: 1 })).toMatchObject({ status: 'active', next_step: null, tech: [], rev: 1 });
        const r = projects.restore(conn, slug, 1, 'tester');
        expect(r).toMatchObject({ status: 'updated', rev: 4 });
        expect(projects.get(conn, slug)).toMatchObject({ status: 'active', next_step: null, tech: [] });
        expect(projects.restore(conn, slug, 4, 'tester').status).toBe('unchanged');
        expect(code(() => projects.restore(conn, slug, 99, 'tester'))).toBe('no_revision');
        expect(code(() => projects.update(conn, slug, {}, 'tester'))).toBe('bad_request');
        expect(code(() => projects.update(conn, slug, { slug: 'other', next_step: 'x' }, 'tester'))).toBe('bad_field');
    });

    test('note appends to notes_md with a blank line and keeps a revision', () => {
        const { slug } = mk();
        expect(projects.addNote(conn, slug, 'first line', 'agent')).toMatchObject({ status: 'updated', rev: 2, fields: ['notes_md'] });
        projects.addNote(conn, slug, 'second line', 'agent');
        expect(projects.get(conn, slug).notes_md).toBe('first line\n\nsecond line');
        expect(projects.history(conn, slug)[0].source).toBe('note');
        expect(code(() => projects.addNote(conn, slug, '  ', 'agent'))).toBe('bad_request');
        expect(code(() => projects.addNote(conn, slug, 'x'.repeat(5001), 'agent'))).toBe('bad_request');
    });
});

describe('agents versus the dashboard (plan decisions 5 and 10)', () => {
    test('an agent cannot send published or public_id, on create or on edit', () => {
        expect(code(() => projects.create(conn, { title: 'X', published: 1 }, 'agent'))).toBe('admin_only');
        const { slug } = mk();
        expect(code(() => projects.update(conn, slug, { published: 1 }, 'agent'))).toBe('admin_only');
        expect(code(() => projects.update(conn, slug, { published: 0 }, 'agent'))).toBe('admin_only');
        expect(code(() => projects.update(conn, slug, { public_id: 99 }, 'agent'))).toBe('admin_only');
        expect(projects.get(conn, slug).published).toBe(0);
    });

    test('unpublished: an agent drafts public fields; published: only private fields change for an agent', () => {
        const { slug } = mk();
        expect(projects.update(conn, slug, { title: 'Draft', summary: 'a draft', page_md: '# hi' }, 'agent').status).toBe('updated');
        const file = '/nonexistent/atit.json';
        expect(projects.update(conn, slug, { published: 1 }, 'admin', { admin: true, file })).toMatchObject({ status: 'updated', published: 1, fields: ['published'] });
        const p = projects.get(conn, slug);
        expect(p).toMatchObject({ published: 1, public_id: 1 });
        for (const field of projects.PUBLIC_FIELDS) {
            const value = { tech: ['x'], categories: ['Game'], links: ['https://example.org'], extras: { a: 1 }, date_sort: '2020' }[field] || 'changed';
            expect(code(() => projects.update(conn, slug, { [field]: value }, 'agent'))).toBe('published_locked');
        }
        expect(projects.update(conn, slug, { next_step: 'private edit', status: 'paused', notes_md: 'n', repos: [{ url: 'https://github.com/a/b' }] }, 'agent').status).toBe('updated');
        expect(projects.update(conn, slug, { summary: 'a draft' }, 'agent').status).toBe('unchanged');
        expect(projects.addNote(conn, slug, 'a note', 'agent').status).toBe('updated');
        expect(projects.update(conn, slug, { summary: 'admin edit' }, 'admin', { admin: true }).status).toBe('updated');
    });

    test('restore of public fields on a published project is admin only; published never moves with a restore', () => {
        const { slug } = mk();
        projects.update(conn, slug, { summary: 'second' }, 'agent');
        projects.update(conn, slug, { published: 1 }, 'admin', { admin: true, file: '/none' });
        projects.update(conn, slug, { next_step: 'x' }, 'agent');
        expect(code(() => projects.restore(conn, slug, 1, 'agent'))).toBe('published_locked');
        expect(projects.restore(conn, slug, 1, 'admin', { admin: true }).status).toBe('updated');
        expect(projects.get(conn, slug)).toMatchObject({ summary: 'Sorts widgets', published: 1 });
        // a restore that only touches private fields is open to an agent
        projects.update(conn, slug, { next_step: 'y' }, 'agent');
        expect(projects.restore(conn, slug, projects.get(conn, slug).rev - 1, 'agent').status).toBe('updated');
    });

    test('the first publish assigns max(file ids, db ids) + 1 once; unpublishing keeps the id', () => {
        const fs = require('fs');
        const os = require('os');
        const path = require('path');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
        const file = path.join(dir, 'atit.json');
        fs.writeFileSync(file, JSON.stringify({ portfolio: [{ id: 3 }, { id: 60 }, { id: 7 }] }));
        const a = mk().slug;
        const b = mk().slug;
        expect(projects.update(conn, a, { published: true }, 'admin', { admin: true, file }).published).toBe(1);
        expect(projects.get(conn, a).public_id).toBe(61);
        projects.update(conn, b, { published: 1 }, 'admin', { admin: true, file });
        expect(projects.get(conn, b).public_id).toBe(62);
        expect(projects.update(conn, a, { published: 0 }, 'admin', { admin: true, file })).toMatchObject({ status: 'updated', published: 0 });
        expect(projects.get(conn, a)).toMatchObject({ published: 0, public_id: 61 });
        projects.update(conn, a, { published: 1 }, 'admin', { admin: true, file });
        expect(projects.get(conn, a).public_id).toBe(61);
        expect(projects.update(conn, a, { published: 1 }, 'admin', { admin: true, file }).status).toBe('unchanged');
        expect(code(() => projects.update(conn, a, { published: 'maybe' }, 'admin', { admin: true, file }))).toBe('bad_request');
        expect(projects.history(conn, a).map((h) => h.source)).toEqual(['publish', 'publish', 'publish', 'create']);
    });
});

describe('delete, links, search, audit', () => {
    test('delete needs confirm, previews counts, takes its links and revisions with it', () => {
        const a = mk().slug;
        const b = mk({ title: 'Other' }).slug;
        projects.update(conn, a, { next_step: 'x' }, 't');
        links.add(conn, { from: { domain: 'projects', id: a }, to: { domain: 'projects', id: b }, rel: 'related' }, 't');
        expect(projects.removalPreview(conn, a)).toMatchObject({ label: 'Frobnicator Lab', published: 0, counts: { links: 1, revisions: 2 } });
        expect(code(() => projects.remove(conn, a, {}))).toBe('confirm_required');
        expect(projects.get(conn, a).title).toBe('Frobnicator Lab');
        expect(projects.remove(conn, a, { confirm: true })).toMatchObject({ status: 'deleted', counts: { links: 1, revisions: 2 } });
        expect(conn.prepare('SELECT COUNT(*) AS n FROM links').get().n).toBe(0);
        expect(conn.prepare('SELECT COUNT(*) AS n FROM project_revisions').get().n).toBe(1);
        expect(code(() => projects.get(conn, a))).toBe('not_found');
        expect(projects.removedAuditDetail(projects.removalPreview(conn, b))).toEqual({ id: 2, published: 0, links: 0, revisions: 1, log: 0 });
    });

    test('links describe a project by slug', () => {
        const a = mk().slug;
        const r = links.add(conn, { from: { domain: 'projects', id: a }, to: { domain: 'projects', id: mk({ title: 'Two' }).slug } }, 't');
        expect(r.status).toBe('created');
        expect(links.listFor(conn, 'projects', a).links[0].other).toMatchObject({ domain: 'projects', title: 'Two' });
        expect(() => links.add(conn, { from: { domain: 'projects', id: 'nope' }, to: { domain: 'projects', id: a } }, 't')).toThrow(/no projects record/);
    });

    test('search finds title, summary, next step and notes, never the vault name or commands', () => {
        mk({ title: 'Zork Engine', summary: 'text adventure interpreter', next_step: 'port the parser', vault_ref: 'Zork vault item', commands: [{ label: 'run', command: 'sekrit-binary --go' }] });
        const hit = (q) => search.ADAPTERS.projects(conn, search.termsOf(q), 5);
        expect(hit('adventure')[0]).toMatchObject({ id: 'zork-engine', title: 'Zork Engine' });
        expect(hit('parser')).toHaveLength(1);
        expect(hit('vault')).toHaveLength(0);
        expect(hit('sekrit')).toHaveLength(0);
    });

    test('stats count projects', () => {
        expect(projects.stats(conn)).toMatchObject({ records: 0, label: 'projects' });
        mk();
        expect(projects.stats(conn)).toMatchObject({ records: 1, label: 'project' });
    });

    test('audit detail has id, rev and field names, never values', () => {
        const r = mk();
        const u = projects.update(conn, r.slug, { next_step: 'secret-canary-plan' }, 't');
        expect(projects.auditDetail(u)).toEqual({ id: 1, rev: 2, fields: ['next_step'] });
        expect(JSON.stringify(projects.auditDetail(u))).not.toMatch(/canary|frob/i);
        audit.record(conn, 'x', 'project_updated', projects.auditDetail(u), null);
    });
});
