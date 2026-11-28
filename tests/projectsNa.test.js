// Applicability (migration 029): a project says which facets do not apply (no_repo, no_location, not_deployed). Everything that
// counted a missing repo, location or deployment as a gap skips a facet marked N/A. Every project here is invented.
process.env.HUB_DB_FILE = ':memory:';

const db = require('../db');
const projects = require('../services/projects');
const briefing = require('../services/briefing');
const { seedMachines } = require('./fixtures/machines');

let conn;
beforeEach(() => { conn = db.open(':memory:'); seedMachines(conn, ['builder']); });
afterEach(() => conn.close());
const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const mk = (title, extra = {}) => projects.create(conn, { title, status: 'active', ...extra }, 't');
const repo = { url: 'https://gitea.example.lan/voltex/x', host: 'gitea', owner: 'voltex', name: 'x' };

describe('the na field', () => {
    test('defaults to empty (never guessed) and is returned by get, list and locate', () => {
        const { slug } = mk('Plain');
        expect(projects.get(conn, slug).na).toEqual([]);
        expect(projects.list(conn).projects[0].na).toEqual([]);
        const { slug: s2 } = mk('Art Piece', { na: ['not_deployed', 'no_repo'] });
        expect(projects.get(conn, s2).na).toEqual(['no_repo', 'not_deployed']); // canonical order, no repeats
        expect(projects.locate(conn, 'art piece').projects[0].na).toEqual(['no_repo', 'not_deployed']);
    });

    test('only the three facets; text and objects are refused with the list', () => {
        expect(code(() => mk('Bad', { na: ['no_git'] }))).toBe('bad_na');
        expect(code(() => mk('Bad', { na: 'no_repo' }))).toBe('bad_request'); // not a list
        expect(projects.update(conn, mk('Ok').slug, { na: [] }, 't').status).toBe('unchanged');
    });

    test('a facet cannot be N/A while it holds data, either way round', () => {
        const { slug } = mk('Has Repo', { repos: [repo], locations: [{ host: 'builder', path: '/srv/x' }] });
        expect(code(() => projects.update(conn, slug, { na: ['no_repo'] }, 't'))).toBe('na_conflict');
        expect(code(() => projects.update(conn, slug, { na: ['no_location'] }, 't'))).toBe('na_conflict');
        // one write that clears the data and sets the facet is fine
        expect(projects.update(conn, slug, { repos: [], na: ['no_repo'] }, 't').status).toBe('updated');
        expect(code(() => projects.update(conn, slug, { repos: [repo] }, 't'))).toBe('na_conflict');
        expect(projects.update(conn, slug, { repos: [repo], na: [] }, 't').status).toBe('updated');
        expect(code(() => mk('Deployed', { na: ['not_deployed'], deployments: [{ host: 'builder', container: 'c' }] }))).toBe('na_conflict');
    });

    test('it is a normal private field: revisions carry it, agents may set it on a published project, a restore brings it back', () => {
        const { slug } = mk('Rev');
        projects.update(conn, slug, { na: ['no_repo'] }, 'agent');
        projects.update(conn, slug, { na: [] }, 'agent');
        expect(projects.restore(conn, slug, 2, 'a').status).toBe('updated');
        expect(projects.get(conn, slug).na).toEqual(['no_repo']);
        projects.update(conn, slug, { published: 1 }, 'admin', { admin: true, file: '/none' });
        expect(projects.update(conn, slug, { na: ['no_repo', 'no_location'] }, 'agent').status).toBe('updated');
    });
});

describe('N/A facets are not gaps', () => {
    test('Needs details: a missing repo or location counts only when it applies', () => {
        mk('Gap Both');
        mk('Only Repo', { repos: [repo] });
        mk('Only Location', { locations: [{ host: 'builder', path: '/srv/y' }] });
        mk('Complete', { repos: [repo], locations: [{ host: 'builder', path: '/srv/z' }] });
        mk('No Repo By Design', { na: ['no_repo'], locations: [{ host: 'builder', path: '/srv/a' }] });
        mk('No Location By Design', { na: ['no_location'], repos: [repo] });
        mk('Nothing Applies', { na: ['no_repo', 'no_location', 'not_deployed'] });
        const b = projects.boardStats(conn);
        expect(b.totals.needs_details).toBe(3); // Gap Both, Only Repo, Only Location
        expect(b.projects['nothing-applies']).toMatchObject({ needs_details: false, na: ['no_repo', 'no_location', 'not_deployed'] });
        expect(b.projects['no-repo-by-design'].needs_details).toBe(false);
        expect(b.projects['gap-both'].needs_details).toBe(true);
    });

    test('unlinked machines: hosts in a facet marked N/A are not counted (stats, list rows, the briefing)', () => {
        const { slug } = mk('Legacy Hosts', { locations: [{ host: 'builder', path: '/srv/q' }], deployments: [{ host: 'builder', container: 'c' }] });
        // legacy free text: a host the registry does not know, written the way the old rows were
        conn.prepare(`UPDATE projects SET locations = '[{"host":"oldbox","path":"/srv/q"}]', deployments = '[{"host":"oldbox2","container":"c"}]' WHERE slug = ?`).run(slug);
        expect(projects.boardStats(conn).totals.unlinked_hosts).toBe(2);
        expect(projects.list(conn).projects[0].unlinked_hosts).toBe(2);
        expect(projects.hostCheck(conn).count).toBe(2);
        conn.prepare(`UPDATE projects SET na = '["not_deployed"]' WHERE slug = ?`).run(slug);
        expect(projects.boardStats(conn).totals.unlinked_hosts).toBe(1);
        expect(projects.list(conn).projects[0].unlinked_hosts).toBe(1);
        expect(projects.hostCheck(conn).unlinked.map((u) => u.host)).toEqual(['oldbox']);
        expect(Object.values(projects.boardStats(conn).projects)[0].hosts.map((h) => h.host)).toEqual(['oldbox']);
        conn.prepare(`UPDATE projects SET na = '["not_deployed","no_location"]' WHERE slug = ?`).run(slug);
        expect(projects.boardStats(conn).totals.unlinked_hosts).toBe(0);
        const b = briefing.collect(conn, { now: new Date(), days: 14, domains: ['projects'] });
        expect(b.upcoming.filter((i) => i.id.endsWith(':hosts'))).toEqual([]);
    });

    test('the briefing: a project with machine names missing from the registry still shows, an N/A one does not', () => {
        const { slug } = mk('Gone Host', { locations: [{ host: 'builder', path: '/srv/q' }] });
        conn.prepare(`UPDATE projects SET locations = '[{"host":"oldbox","path":"/srv/q"}]' WHERE slug = ?`).run(slug);
        let b = briefing.collect(conn, { now: new Date(), days: 14, domains: ['projects'] });
        expect(b.upcoming.map((i) => i.id)).toEqual([`projects:${slug}:hosts`]);
        projects.update(conn, slug, { locations: [], na: ['no_location'] }, 't');
        b = briefing.collect(conn, { now: new Date(), days: 14, domains: ['projects'] });
        expect(b.upcoming).toEqual([]);
    });
});
