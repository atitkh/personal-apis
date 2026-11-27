process.env.HUB_DB_FILE = ':memory:';

// Gitea links open in a browser: they are built from the setting gitea_public_url, never from Gitea's html_url or the address the
// hub reaches Gitea at. The helper, the setting, saving, legacy rows rewritten on read, suggest-repos, activity links and the view.
// Every project, repo and person here is invented.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const projects = require('../services/projects');
const settings = require('../services/settings');
const links = require('../services/giteaLinks');
const svc = require('../services/projectsGitea');
const { lint } = require('../services/projectsLint');
const { BASE, ENV, repo, server } = require('./fixtures/gitea');

const conn = () => db.get();
const PUB = 'https://git.atitkharel.com.np';
const NOW = new Date('2026-11-27T12:00:00Z');
const run = { baseUrl: BASE, env: ENV, now: () => NOW, delayMs: 0 };
const mk = (title, extra = {}) => projects.create(conn(), { title, ...extra }, 'seed');
const read = (rel) => fs.readFileSync(path.join(__dirname, '../routes/admin/public', rel), 'utf8');
const rawRepos = (slug) => JSON.parse(conn().prepare('SELECT repos FROM projects WHERE slug = ?').get(slug).repos);

beforeAll(() => { conn(); });
afterAll(() => db.close());
beforeEach(() => {
    conn().prepare('DELETE FROM project_repo_activity').run();
    conn().prepare('DELETE FROM projects').run();
    conn().prepare("DELETE FROM hub_settings WHERE key LIKE 'gitea_%'").run();
});

describe('helper', () => {
    test('builds repo, commit, branch, tag, pulls and issues links; no trailing slash; segments encoded', () => {
        expect(links.repoUrl(PUB, 'atit', 'quartz')).toBe(`${PUB}/atit/quartz`);
        expect(links.repoUrl(`${PUB}/`, 'atit', 'quartz')).toBe(`${PUB}/atit/quartz`);
        expect(links.commitUrl(PUB, 'atit', 'quartz', 'abc1234')).toBe(`${PUB}/atit/quartz/commit/abc1234`);
        expect(links.branchUrl(PUB, 'atit', 'quartz', 'feat/dials x')).toBe(`${PUB}/atit/quartz/src/branch/feat/dials%20x`);
        expect(links.tagUrl(PUB, 'atit', 'quartz', 'v1.4.0')).toBe(`${PUB}/atit/quartz/releases/tag/v1.4.0`);
        expect(links.pullsUrl(PUB, 'atit', 'quartz')).toBe(`${PUB}/atit/quartz/pulls`);
        expect(links.issuesUrl(PUB, 'atit', 'quartz')).toBe(`${PUB}/atit/quartz/issues`);
        expect(links.repoUrl(PUB, 'a b', 'c?d')).toBe(`${PUB}/a%20b/c%3Fd`);
    });

    test('publicRepo rewrites Gitea repos with owner and name (localhost, gateway, container address), leaves the rest', () => {
        for (const url of ['http://localhost:9999/atit/quartz', 'http://172.23.0.1:9999/atit/quartz.git', 'http://host.docker.internal:9999/atit/quartz', '', null, PUB + '/atit/quartz']) {
            expect(links.publicRepo(PUB, { url, host: 'gitea', owner: 'atit', name: 'quartz', role: 'main' })).toEqual({ url: `${PUB}/atit/quartz`, host: 'gitea', owner: 'atit', name: 'quartz', role: 'main' });
        }
        const gh = { url: 'https://github.com/x/y', host: 'github', owner: 'x', name: 'y' };
        expect(links.publicRepo(PUB, gh)).toBe(gh);
        const noName = { url: 'http://localhost:9999/', host: 'gitea', owner: null, name: null };
        expect(links.publicRepo(PUB, noName)).toBe(noName);
        expect(links.publicRepos(PUB, null)).toBeNull();
    });

    test('giteaHosts: the public and the internal host', () => {
        expect(links.giteaHosts(conn()).sort()).toEqual(['git.atitkharel.com.np', 'host.docker.internal']);
    });
});

describe('setting gitea_public_url', () => {
    test('default, normalising, validation, reset', () => {
        expect(settings.get(conn(), 'gitea_public_url')).toBe(PUB);
        expect(settings.set(conn(), 'gitea_public_url', ' https://git.example.test/sub// ').new).toBe('https://git.example.test/sub');
        expect(links.publicOf(conn())).toBe('https://git.example.test/sub');
        for (const bad of ['', 'ftp://x', 'nope', 'https://u:p@git.example.test', 'https://git.example.test/?a=1', 'https://git.example.test/#x', 5, 'https://' + 'a'.repeat(200)]) {
            expect(() => settings.set(conn(), 'gitea_public_url', bad)).toThrow(settings.SettingError);
        }
        expect(settings.set(conn(), 'gitea_public_url', null).new).toBe(PUB);
        expect(settings.all(conn()).defaults).toMatchObject({ gitea_public_url: PUB });
    });
});

describe('saving and reading repos', () => {
    test('a Gitea repo is stored with the public link, whatever url was typed; other hosts are untouched', () => {
        const p = mk('Quartz', { repos: [
            { url: 'http://localhost:9999/atit/quartz', host: 'gitea', owner: 'atit', name: 'quartz' },
            { url: 'http://172.23.0.1:9999/atit/dials.git' },                 // not the configured internal host (default is host.docker.internal): stays 'other'
            { url: 'https://github.com/atit/other', host: 'github', owner: 'atit', name: 'other' },
        ] });
        expect(rawRepos('quartz')[0].url).toBe(`${PUB}/atit/quartz`);
        expect(rawRepos('quartz')[1]).toMatchObject({ host: 'other', url: 'http://172.23.0.1:9999/atit/dials.git' });
        settings.set(conn(), 'gitea_base_url', 'http://172.23.0.1:9999');
        mk('Gate', { repos: [{ url: 'http://172.23.0.1:9999/atit/gate.git' }] });
        expect(rawRepos('gate')[0]).toMatchObject({ host: 'gitea', url: `${PUB}/atit/gate` });
        expect(rawRepos('quartz')[2].url).toBe('https://github.com/atit/other');
        expect(projects.get(conn(), p.slug).repos[0].url).toBe(`${PUB}/atit/quartz`);
    });

    test('an address on the public or the internal host is recognised as Gitea and stored as the public link', () => {
        mk('Dials', { repos: [{ url: 'http://host.docker.internal:9999/atit/dials' }, { url: `${PUB}/atit/flange.git` }] });
        expect(rawRepos('dials')).toEqual([
            { url: `${PUB}/atit/dials`, host: 'gitea', owner: 'atit', name: 'dials', role: null },
            { url: `${PUB}/atit/flange`, host: 'gitea', owner: 'atit', name: 'flange', role: null },
        ]);
    });

    test('legacy rows with a localhost or gateway url are rewritten at read time; the stored row is not touched', () => {
        mk('Legacy');
        const old = [{ url: 'http://localhost:9999/atit/legacy', host: 'gitea', owner: 'atit', name: 'legacy', role: null }, { url: 'http://172.23.0.1:9999/atit/two', host: 'gitea', owner: 'atit', name: 'two', role: null }];
        conn().prepare('UPDATE projects SET repos = ? WHERE slug = ?').run(JSON.stringify(old), 'legacy');
        expect(projects.get(conn(), 'legacy').repos.map((r) => r.url)).toEqual([`${PUB}/atit/legacy`, `${PUB}/atit/two`]);
        expect(rawRepos('legacy')).toEqual(old);
        expect(projects.locate(conn(), 'legacy').projects[0].repos.map((r) => r.url)).toEqual([`${PUB}/atit/legacy`, `${PUB}/atit/two`]);
        // the setting is followed on the next read
        settings.set(conn(), 'gitea_public_url', 'https://git.example.test');
        expect(projects.get(conn(), 'legacy').repos[0].url).toBe('https://git.example.test/atit/legacy');
    });
});

describe('suggest-repos and activity', () => {
    test('suggest-repos ignores the API html_url and rebuilds the link from owner and name', async () => {
        mk('Dials');
        const search = [{ full_name: 'atit/dials-ui', description: 'x', updated_at: '2026-11-20T10:00:00Z' }];
        const out = await svc.suggestRepos(conn(), { ...run, fetch: server({ repos: {}, search }) });
        expect(out.repos[0].url).toBe(`${PUB}/atit/dials-ui`);
        expect(JSON.stringify(out)).not.toContain(BASE);
        expect(JSON.stringify(out)).not.toContain('html_url');
        settings.set(conn(), 'gitea_public_url', 'https://git.example.test');
        expect((await svc.suggestRepos(conn(), { ...run, fetch: server({ repos: {}, search }) })).repos[0].url).toBe('https://git.example.test/atit/dials-ui');
    });

    test('activity carries public links for the repo, pulls, issues, commits, branches and tag', async () => {
        const p = mk('Quartz', { repos: [{ url: 'x', host: 'gitea', owner: 'atit', name: 'quartz' }] });
        await svc.refreshProject(conn(), p.slug, { ...run, fetch: server({ repos: { 'atit/quartz': repo() } }) });
        const a = svc.activity(conn(), projects.need(conn(), p.slug), { env: ENV }).repos[0];
        expect(a).toMatchObject({ url: `${PUB}/atit/quartz`, pulls_url: `${PUB}/atit/quartz/pulls`, issues_url: `${PUB}/atit/quartz/issues`, tag_url: `${PUB}/atit/quartz/releases/tag/v1.4.0` });
        expect(a.recent_commits[0].url).toBe(`${PUB}/atit/quartz/commit/${a.recent_commits[0].sha}`);
        expect(a.last_commit.url).toBe(`${PUB}/atit/quartz/commit/${a.last_commit.sha}`);
        expect(a.branch_urls).toEqual(a.branches.map((b) => `${PUB}/atit/quartz/src/branch/${b}`));
        expect(JSON.stringify(a)).not.toMatch(/localhost|172\.23|host\.docker/);
        // not read yet: the repo links are still there
        const q = mk('Flange', { repos: [{ url: 'x', host: 'gitea', owner: 'atit', name: 'flange' }] });
        expect(svc.activity(conn(), projects.need(conn(), q.slug), { env: ENV }).repos[0]).toMatchObject({ fetched_at: null, url: `${PUB}/atit/flange` });
    });
});

describe('view and lint', () => {
    test('Settings has the public address field; Activity links come from the hub, none is built from a stored address', () => {
        const forms = read('views/settingsForms.js');
        const g = forms.slice(forms.indexOf('export function giteaSection'), forms.indexOf('export function backupSection'));
        expect(g).toContain("name: 'gitea_public_url'");
        expect(g).toContain('public_url:');
        const panels = read('views/projectsPanels.js');
        for (const k of ['r.pulls_url', 'r.issues_url', 'r.tag_url', 'r.branch_urls', 'k.url', 'r.url']) expect(panels).toContain(k);
        for (const f of ['projectsPanels.js', 'projectsPage.js', 'projectsBoard.js', 'projectsKit.js']) expect(read(`views/${f}`)).not.toMatch(/localhost:9999|172\.23\.0\.1|html_url/);
        expect(read('views/activity.js')).toContain('gitea_public_url');
    });

    test('the public Gitea domain is not a private host: lint stays clean for a link to it, and flags it only when a deployment lists it', () => {
        const linked = { title: 'Quartz', summary: `Source at ${PUB}/atit/quartz`, links: [`${PUB}/atit/quartz`] };
        expect(lint(linked)).toEqual([]);
        const deployed = lint({ ...linked, deployments: [{ host: null, url: `${PUB}/app`, container: 'q' }] });
        expect(deployed.map((f) => f.kind)).toContain('own_host');
        expect(lint({ title: 'Q', summary: 'at http://localhost:9999/atit/quartz' }).map((f) => f.kind)).toContain('local_host');
    });
});
