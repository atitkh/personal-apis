process.env.HUB_DB_FILE = ':memory:';

// services/projectsGitea.js against a fake Gitea: refresh, errors stored per repo, last_touched_at, scheduler, stale
// briefing item, suggest-repos matching, the two Gitea settings. Every project, repo, person and commit here is invented.
const db = require('../db');
const projects = require('../services/projects');
const settings = require('../services/settings');
const briefing = require('../services/briefing');
const svc = require('../services/projectsGitea');
const { TOKEN, BASE, ENV, repo, commit, server } = require('./fixtures/gitea');

const conn = () => db.get();
const NOW = new Date('2026-11-27T12:00:00Z');
const run = { baseUrl: BASE, env: ENV, now: () => NOW, delayMs: 0 };
const gitea = (owner, name) => ({ url: `${BASE}/${owner}/${name}`, host: 'gitea', owner, name });
const mk = (title, extra = {}) => projects.create(conn(), { title, ...extra }, 'seed');
const rows = (slug) => conn().prepare('SELECT a.* FROM project_repo_activity a JOIN projects p ON p.id = a.project_id WHERE p.slug = ? ORDER BY a.repo_full_name').all(slug);
const touched = (slug) => conn().prepare('SELECT last_touched_at FROM projects WHERE slug = ?').get(slug).last_touched_at;

beforeAll(() => { conn(); });
afterAll(() => db.close());
beforeEach(() => {
    conn().prepare('DELETE FROM project_repo_activity').run();
    conn().prepare('DELETE FROM projects').run();
    conn().prepare("DELETE FROM hub_settings WHERE key LIKE 'gitea_%'").run();
});

describe('settings', () => {
    test('defaults, and the address is checked and normalised', () => {
        expect(settings.get(conn(), 'gitea_base_url')).toBe('http://host.docker.internal:9999');
        expect(settings.get(conn(), 'gitea_refresh_hours')).toBe(6);
        expect(settings.set(conn(), 'gitea_base_url', ' https://git.example.test:3000/sub// ').new).toBe('https://git.example.test:3000/sub');
        expect(settings.set(conn(), 'gitea_base_url', 'http://172.23.0.1:9999/').new).toBe('http://172.23.0.1:9999');
        for (const bad of ['', 'host.docker.internal:9999', 'ftp://x.test', 'http://user:pw@x.test', 'http://x.test/?token=1', 'http://x.test/#a', 'javascript:alert(1)', 5, 'http://' + 'a'.repeat(200)]) {
            expect(() => settings.set(conn(), 'gitea_base_url', bad)).toThrow(settings.SettingError);
        }
        expect(settings.set(conn(), 'gitea_base_url', null).new).toBe('http://host.docker.internal:9999');
    });

    test('the refresh interval is 0 to 168 whole hours (0 = off)', () => {
        expect(settings.set(conn(), 'gitea_refresh_hours', 0).new).toBe(0);
        expect(settings.get(conn(), 'gitea_refresh_hours')).toBe(0);
        expect(settings.set(conn(), 'gitea_refresh_hours', '12').new).toBe(12);
        for (const bad of [-1, 169, 1.5, 'x', '']) expect(() => settings.set(conn(), 'gitea_refresh_hours', bad)).toThrow(settings.SettingError);
        expect(settings.all(conn()).defaults).toMatchObject({ gitea_base_url: 'http://host.docker.internal:9999', gitea_refresh_hours: 6 });
    });

    test('there is no token setting: only these three keys mention Gitea', () => {
        expect(settings.KEYS.filter((k) => /gitea|token/i.test(k)).sort()).toEqual(['gitea_base_url', 'gitea_public_url', 'gitea_refresh_hours']);
    });
});

describe('refreshProject', () => {
    test('stores the activity, sets last_touched_at, and reads it back', async () => {
        mk('Quartz Console', { repos: [gitea('atit', 'quartz'), { url: 'https://github.com/atit/other', host: 'github' }] });
        const fetch = server({ repos: { 'atit/quartz': repo() } });
        const out = await svc.refreshProject(conn(), 'quartz-console', { ...run, fetch });
        expect(out).toEqual({ slug: 'quartz-console', configured: true, repos: [{ full_name: 'atit/quartz', ok: true, error: null }] });
        expect(touched('quartz-console')).toBe('2026-11-20T10:00:00.000Z');
        const a = svc.activity(conn(), conn().prepare("SELECT * FROM projects WHERE slug = 'quartz-console'").get(), { env: ENV });
        expect(a.configured).toBe(true);
        expect(a.last_touched_at).toBe('2026-11-20T10:00:00.000Z');
        expect(a.repos).toHaveLength(1); // the github repo is not read
        expect(a.repos[0]).toMatchObject({
            full_name: 'atit/quartz', default_branch: 'main', commit_count_30d: 7, open_issues: 3, open_prs: 2, latest_tag: 'v1.4.0', error: null,
            last_commit: { message: 'Wire the quartz dials', author: 'Quill Marrow', at: '2026-11-20T10:00:00.000Z' },
        });
        expect(a.repos[0].recent_commits).toHaveLength(3);
        expect(a.repos[0].fetched_at).toBe(NOW.toISOString());
        expect(a.repos[0].ok_at).toBe(NOW.toISOString());
    });

    test('last_touched_at is the newest last commit over the repos', async () => {
        mk('Two Repos', { repos: [gitea('atit', 'one'), gitea('atit', 'two')] });
        const old = repo({ commits: [commit('d'.repeat(40), 'old', 'A', '2026-09-01T00:00:00Z')] });
        const fresh = repo({ commits: [commit('e'.repeat(40), 'fresh', 'B', '2026-11-25T00:00:00Z')] });
        await svc.refreshProject(conn(), 'two-repos', { ...run, fetch: server({ repos: { 'atit/one': old, 'atit/two': fresh } }) });
        expect(touched('two-repos')).toBe('2026-11-25T00:00:00.000Z');
    });

    test('an error is stored for that repo only; the others and the earlier data stay', async () => {
        mk('Mixed', { repos: [gitea('atit', 'good'), gitea('atit', 'bad')] });
        const good = repo();
        const first = await svc.refreshProject(conn(), 'mixed', { ...run, fetch: server({ repos: { 'atit/good': good, 'atit/bad': repo() } }) });
        expect(first.repos.map((r) => r.ok)).toEqual([true, true]);
        const later = new Date('2026-11-28T12:00:00Z');
        const second = await svc.refreshProject(conn(), 'mixed', { ...run, now: () => later, fetch: server({ repos: { 'atit/good': good, 'atit/bad': repo({ fail: { '': 'timeout' } }) } }) });
        expect(second.repos).toEqual([{ full_name: 'atit/good', ok: true, error: null }, { full_name: 'atit/bad', ok: false, error: 'timeout' }]);
        const [bad, ok] = rows('mixed');
        expect(bad).toMatchObject({ repo_full_name: 'atit/bad', error: 'timeout', fetched_at: later.toISOString(), ok_at: NOW.toISOString(), open_prs: 2, last_commit_message: 'Wire the quartz dials' });
        expect(ok).toMatchObject({ repo_full_name: 'atit/good', error: null, ok_at: later.toISOString() });
        // an error never changes last_touched_at
        expect(touched('mixed')).toBe('2026-11-20T10:00:00.000Z');
    });

    test('a first fetch that fails stores a row with the error and no data', async () => {
        mk('Ghost', { repos: [gitea('atit', 'ghost')] });
        const out = await svc.refreshProject(conn(), 'ghost', { ...run, fetch: server({ repos: {} }) });
        expect(out.repos).toEqual([{ full_name: 'atit/ghost', ok: false, error: 'not_found' }]);
        expect(rows('ghost')[0]).toMatchObject({ error: 'not_found', ok_at: null, last_commit_at: null });
        expect(touched('ghost')).toBeNull();
        const a = svc.activity(conn(), conn().prepare("SELECT * FROM projects WHERE slug = 'ghost'").get(), { env: ENV });
        expect(a.repos[0]).toMatchObject({ full_name: 'atit/ghost', error: 'not_found', last_commit: null });
    });

    test('rows of repos the project no longer lists are dropped; a never fetched repo shows as such', async () => {
        mk('Moving', { repos: [gitea('atit', 'one'), gitea('atit', 'two')] });
        const f = server({ repos: { 'atit/one': repo(), 'atit/two': repo() } });
        await svc.refreshProject(conn(), 'moving', { ...run, fetch: f });
        expect(rows('moving')).toHaveLength(2);
        projects.update(conn(), 'moving', { repos: [gitea('atit', 'two'), gitea('atit', 'three')] }, 'seed');
        const row = conn().prepare("SELECT * FROM projects WHERE slug = 'moving'").get();
        expect(svc.activity(conn(), row, { env: ENV }).repos.map((r) => [r.full_name, r.fetched_at ? 'fetched' : 'never'])).toEqual([['atit/two', 'fetched'], ['atit/three', 'never']]);
        await svc.refreshProject(conn(), 'moving', { ...run, fetch: server({ repos: { 'atit/two': repo() } }) });
        expect(rows('moving').map((r) => r.repo_full_name)).toEqual(['atit/three', 'atit/two']);
    });

    test('not configured (no token): nothing is called, nothing is stored, nothing throws', async () => {
        mk('No Token', { repos: [gitea('atit', 'quartz')] });
        const fetch = server({ repos: { 'atit/quartz': repo() } });
        expect(await svc.refreshProject(conn(), 'no-token', { ...run, env: {}, fetch })).toEqual({ slug: 'no-token', configured: false, repos: [] });
        expect(await svc.refreshAll(conn(), { ...run, env: {}, fetch })).toMatchObject({ configured: false, projects: 0 });
        expect(fetch.calls).toHaveLength(0);
        expect(rows('no-token')).toEqual([]);
        expect(svc.activity(conn(), conn().prepare('SELECT * FROM projects').get(), { env: {} }).configured).toBe(false);
    });

    test('an unknown project is a 404; a second refresh while one runs is a 409', async () => {
        await expect(svc.refreshProject(conn(), 'nope', run)).rejects.toMatchObject({ status: 404 });
        mk('Slow', { repos: [gitea('atit', 'quartz')] });
        let release;
        const gate = new Promise((r) => { release = r; });
        const slow = async (...a) => { await gate; return server({ repos: { 'atit/quartz': repo() } })(...a); };
        const first = svc.refreshProject(conn(), 'slow', { ...run, fetch: slow });
        await new Promise((r) => setImmediate(r));
        await expect(svc.refreshProject(conn(), 'slow', { ...run, fetch: slow })).rejects.toMatchObject({ status: 409, code: 'busy' });
        release();
        expect((await first).repos[0].ok).toBe(true);
        expect((await svc.refreshProject(conn(), 'slow', { ...run, fetch: server({ repos: { 'atit/quartz': repo() } }) })).repos[0].ok).toBe(true);
    });

    test('the stored rows and every answer carry no token', async () => {
        mk('Secret Check', { repos: [gitea('atit', 'quartz'), gitea('atit', 'ghost')] });
        const out = await svc.refreshProject(conn(), 'secret-check', { ...run, fetch: server({ repos: { 'atit/quartz': repo() } }) });
        const dump = JSON.stringify([out, conn().prepare('SELECT * FROM project_repo_activity').all(), conn().prepare('SELECT * FROM hub_settings').all()]);
        expect(dump).not.toContain(TOKEN);
    });
});

describe('refreshAll', () => {
    test('walks every project with a Gitea repo, one repo at a time, and counts', async () => {
        mk('A', { repos: [gitea('atit', 'a1'), gitea('atit', 'a2')] });
        mk('B', { repos: [gitea('atit', 'b1')] });
        mk('C', { repos: [{ url: 'https://github.com/x/y', host: 'github' }] });
        mk('D');
        const fetch = server({ repos: { 'atit/a1': repo(), 'atit/a2': repo({ fail: { '': 500 } }), 'atit/b1': repo() } });
        const report = await svc.refreshAll(conn(), { ...run, fetch });
        expect(report).toEqual({ configured: true, projects: 2, repos: 3, ok: 2, failed: 1, errors: [{ slug: 'a', full_name: 'atit/a2', error: 'http_500' }] });
        // sequential: a repo's calls never interleave with another's
        const seq = fetch.calls.map((c) => /\/repos\/atit\/([^/?]+)/.exec(c.path)[1]);
        const order = seq.filter((x, i) => i === 0 || x !== seq[i - 1]);
        expect(order).toEqual(['a1', 'a2', 'b1']);
        expect(touched('a')).toBe('2026-11-20T10:00:00.000Z');
        expect(touched('c')).toBeNull();
    });

    test('badges: open PRs and issues summed over the successfully fetched repos', async () => {
        mk('A', { repos: [gitea('atit', 'a1'), gitea('atit', 'a2')] });
        mk('B', { repos: [gitea('atit', 'b1')] });
        await svc.refreshAll(conn(), { ...run, fetch: server({ repos: { 'atit/a1': repo(), 'atit/a2': repo({ open_pr_counter: 5, open_issues_count: 1 }), 'atit/b1': repo({ fail: { '': 404 } }) } }) });
        expect(svc.badges(conn())).toEqual({ a: { open_prs: 7, open_issues: 4 } });
    });
});

describe('scheduler tick', () => {
    const repos = { 'atit/quartz': repo() };
    beforeEach(() => { mk('Ticker', { repos: [gitea('atit', 'quartz')] }); });

    test('off at 0 hours, not configured, no repos: skips without calling', async () => {
        const fetch = server({ repos });
        settings.set(conn(), 'gitea_refresh_hours', 0);
        expect(await svc.tick(conn(), { ...run, fetch })).toEqual({ ran: false, skipped: 'off' });
        settings.set(conn(), 'gitea_refresh_hours', null);
        expect(await svc.tick(conn(), { ...run, env: {}, fetch })).toEqual({ ran: false, skipped: 'not configured' });
        conn().prepare("UPDATE projects SET repos = '[]'").run();
        expect(await svc.tick(conn(), { ...run, fetch })).toEqual({ ran: false, skipped: 'no repos' });
        expect(fetch.calls).toHaveLength(0);
    });

    test('runs when nothing was fetched or the newest attempt is older than the interval, not before', async () => {
        const fetch = server({ repos });
        expect((await svc.tick(conn(), { ...run, fetch })).ran).toBe(true);
        const n = fetch.calls.length;
        expect(await svc.tick(conn(), { ...run, fetch, now: () => new Date(NOW.getTime() + 5 * 3600 * 1000) })).toEqual({ ran: false, skipped: 'not due' });
        expect(fetch.calls).toHaveLength(n);
        const r = await svc.tick(conn(), { ...run, fetch, now: () => new Date(NOW.getTime() + 6 * 3600 * 1000) });
        expect(r.ran).toBe(true);
        expect(r.report).toMatchObject({ projects: 1, ok: 1 });
        settings.set(conn(), 'gitea_refresh_hours', 24);
        expect((await svc.tick(conn(), { ...run, fetch, now: () => new Date(NOW.getTime() + 12 * 3600 * 1000) })).ran).toBe(false);
    });

    test('a failing refresh still counts as an attempt (no hammering)', async () => {
        const fetch = server({ repos: { 'atit/quartz': repo({ fail: { '': 500 } }) } });
        expect((await svc.tick(conn(), { ...run, fetch })).ran).toBe(true);
        const n = fetch.calls.length;
        expect((await svc.tick(conn(), { ...run, fetch, now: () => new Date(NOW.getTime() + 3600 * 1000) })).skipped).toBe('not due');
        expect(fetch.calls).toHaveLength(n);
    });
});

describe('stale projects and the briefing item', () => {
    const touch = (slug, iso) => conn().prepare('UPDATE projects SET last_touched_at = ?, updated_at = ? WHERE slug = ?').run(iso, iso, slug);
    const day = (n) => new Date(NOW.getTime() - n * 86400000).toISOString();

    test('active projects untouched for 21+ days, stalest first; unknown dates and other statuses give nothing', () => {
        mk('Old One', { status: 'active' });
        mk('Older One', { status: 'active' });
        mk('Fresh One', { status: 'active' });
        mk('Edge Twenty', { status: 'active' });
        mk('Edge Twentyone', { status: 'active' });
        mk('Paused Old', { status: 'paused' });
        mk('Never Seen', { status: 'active' });
        conn().prepare(`UPDATE projects SET repos = '[{"url":"https://gitea.example.lan/a/b","host":"gitea"}]'`).run();
        touch('old-one', day(40)); touch('older-one', day(90)); touch('fresh-one', day(2)); touch('edge-twenty', day(20)); touch('edge-twentyone', day(21)); touch('paused-old', day(60));
        expect(svc.stale(conn(), NOW).map((p) => [p.slug, p.days])).toEqual([['older-one', 90], ['old-one', 40], ['edge-twentyone', 21]]);
    });

    test('a recent log note or edit keeps a project from being stale', () => {
        mk('Logged', { status: 'active', repos: [gitea('atit', 'logged')] });
        mk('Edited', { status: 'active', repos: [gitea('atit', 'edited')] });
        mk('Quiet', { status: 'active', repos: [gitea('atit', 'quiet')] });
        touch('logged', day(50)); touch('edited', day(50)); touch('quiet', day(50));
        const id = conn().prepare("SELECT id FROM projects WHERE slug = 'logged'").get().id;
        conn().prepare("INSERT INTO project_log (project_id, at, type, text, actor, created_at) VALUES (?, ?, 'note', 'did something', 'tester', ?)").run(id, day(2), day(2));
        conn().prepare("UPDATE projects SET updated_at = ? WHERE slug = 'edited'").run(day(3));
        expect(svc.stale(conn(), NOW).map((p) => p.slug)).toEqual(['quiet']);
    });

    test('a project with no repo (none listed, or marked no_repo) is never stale', () => {
        mk('Has Repo', { status: 'active', repos: [gitea('atit', 'has')] });
        mk('No Repo Listed', { status: 'active' });
        mk('Marked NA', { status: 'active', na: ['no_repo'] });
        touch('has-repo', day(50)); touch('no-repo-listed', day(50)); touch('marked-na', day(50));
        expect(svc.stale(conn(), NOW).map((p) => p.slug)).toEqual(['has-repo']);
        // a stale last_touched_at left over from before the repo went away still gives nothing
        conn().prepare(`UPDATE projects SET repos = '[{"url":"https://gitea.example.lan/a/b","host":"gitea"}]' WHERE slug = 'marked-na'`).run();
        expect(svc.stale(conn(), NOW).map((p) => p.slug)).toEqual(['has-repo']);
    });

    test('the briefing has one info item per stale project with a fixed id; text is the title and days only', () => {
        mk('Dusty Console', { status: 'active', notes_md: 'canary-notes-granite', next_step: 'canary-next-step', repos: [gitea('atit', 'dusty')] });
        mk('Brisk One', { status: 'active' });
        touch('dusty-console', day(30)); touch('brisk-one', day(1));
        conn().prepare(`INSERT INTO project_repo_activity (project_id, repo_full_name, last_commit_message, last_commit_author, fetched_at) SELECT id, 'atit/dusty', 'canary-commit-msg', 'Canary Author', ? FROM projects WHERE slug = 'dusty-console'`).run(NOW.toISOString());
        const b = briefing.collect(conn(), { now: NOW, days: 14, domains: ['projects'] });
        expect(b.attention).toEqual([]);
        expect(b.upcoming).toEqual([{ id: 'projects:dusty-console:stale', domain: 'projects', severity: 'info', text: 'Dusty Console has not been touched for 30 days', ref: { domain: 'projects', id: 'dusty-console' } }]);
        const dump = JSON.stringify(b);
        for (const canary of ['canary-notes', 'canary-next-step', 'canary-commit-msg', 'Canary Author', 'atit/dusty']) expect(dump).not.toContain(canary);
        // the same id the next day: it does not pile up
        expect(briefing.collect(conn(), { now: new Date(NOW.getTime() + 86400000), days: 14, domains: ['projects'] }).upcoming[0].id).toBe('projects:dusty-console:stale');
    });

    test('a scoped caller who cannot read projects does not get it', () => {
        mk('Dusty', { status: 'active' });
        touch('dusty', day(30));
        expect(briefing.collect(conn(), { now: NOW, days: 14, visibleDomains: ['flights'] }).upcoming.filter((i) => i.id.startsWith('projects:'))).toEqual([]);
    });
});

describe('suggest-repos', () => {
    test('similarity: same letters 1, one inside the other 0.8, else shared words; camelCase splits', () => {
        expect(svc.similarity('quartz-console', 'Quartz Console')).toBe(1);
        expect(svc.similarity('QuartzConsole', 'quartz console')).toBe(1);
        expect(svc.similarity('quartz', 'Quartz Console')).toBe(0.8);
        expect(svc.similarity('quartz-dials-ui', 'Quartz dials')).toBeGreaterThanOrEqual(0.5);
        expect(svc.similarity('zzz', 'Quartz Console')).toBe(0);
        expect(svc.similarity('', 'x')).toBe(0);
        expect(svc.similarity('a', 'ab')).toBe(0); // too short to count as inside
    });

    test('matchRepos proposes up to three projects at 0.5 or more, best first', () => {
        const list = [{ slug: 'quartz-console', title: 'Quartz Console' }, { slug: 'quartz', title: 'Quartz' }, { slug: 'other', title: 'Other Thing' }, { slug: 'quartz-2', title: 'Quartz Console Two' }, { slug: 'quartz-3', title: 'Quartz Console Three' }];
        const [m] = svc.matchRepos([{ name: 'quartz-console' }], list);
        expect(m.suggestions.map((s) => s.slug)).toEqual(['quartz-console', 'quartz', 'quartz-2']);
        expect(m.suggestions[0].score).toBe(1);
        expect(svc.matchRepos([{ name: 'unrelated' }], list)[0].suggestions).toEqual([]);
    });

    test('lists only repos no project lists yet (case-insensitive), with proposals; never links', async () => {
        mk('Quartz Console', { repos: [gitea('atit', 'Quartz-Console')] });
        mk('Flange Tool');
        mk('Dials');
        const search = ['atit/quartz-console', 'atit/flange-tool', 'atit/dials-ui', 'atit/misc-notes'].map((f, i) => ({ full_name: f, description: `Repo ${f}`, updated_at: `2026-11-2${i}T10:00:00Z` }));
        const before = conn().prepare('SELECT COUNT(*) AS n, MAX(current_rev) AS r FROM projects').get();
        const out = await svc.suggestRepos(conn(), { ...run, fetch: server({ repos: {}, search }) });
        expect(out).toMatchObject({ configured: true, ok: true, error: null, total: 4, unlinked: 3 });
        expect(out.repos.map((r) => r.full_name)).toEqual(['atit/dials-ui', 'atit/flange-tool', 'atit/misc-notes']); // proposals first, then newest
        expect(out.repos[0]).toMatchObject({ owner: 'atit', name: 'dials-ui', url: "https://git.atitkharel.com.np/atit/dials-ui", suggestions: [{ slug: 'dials', title: 'Dials', score: 0.8 }] });
        expect(out.repos[1].suggestions[0]).toMatchObject({ slug: 'flange-tool', score: 1 });
        expect(out.repos[2].suggestions).toEqual([]);
        expect(conn().prepare('SELECT COUNT(*) AS n, MAX(current_rev) AS r FROM projects').get()).toEqual(before);
    });

    test('not configured and Gitea errors come back as codes', async () => {
        expect(await svc.suggestRepos(conn(), { ...run, env: {}, fetch: server({}) })).toMatchObject({ configured: false, ok: false, error: 'not_configured', repos: [] });
        expect(await svc.suggestRepos(conn(), { ...run, fetch: server({ token: 'other' }) })).toMatchObject({ configured: true, ok: false, error: 'unauthorized' });
    });
});
