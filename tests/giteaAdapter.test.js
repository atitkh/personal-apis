// The Gitea adapter against a fake Gitea (tests/fixtures/gitea.js): parsing, errors as codes, no token in any answer.
const gitea = require('../services/adapters/gitea');
const { TOKEN, BASE, ENV, repo, server } = require('./fixtures/gitea');

const NOW = new Date('2026-11-27T12:00:00Z');
const fetchRepo = (fetch, extra = {}) => gitea.fetchRepo('atit', 'quartz', { fetch, baseUrl: BASE, env: ENV, now: NOW, ...extra });

test('not configured without the environment variable; nothing is called', async () => {
    const fetch = server({ repos: { 'atit/quartz': repo() } });
    expect(gitea.configured({})).toBe(false);
    expect(gitea.configured({ GITEA_ACCESS_TOKEN: '  ' })).toBe(false);
    expect(gitea.configured(ENV)).toBe(true);
    expect(await gitea.fetchRepo('atit', 'quartz', { fetch, baseUrl: BASE, env: {} })).toEqual({ ok: false, data: null, error: 'not_configured' });
    expect((await gitea.listRepos({ fetch, baseUrl: BASE, env: {} })).error).toBe('not_configured');
    expect(fetch.calls).toHaveLength(0);
});

test('parses a repo: first line of the message, author, counts, branches, release, short shas', async () => {
    const fetch = server({ repos: { 'atit/quartz': repo() } });
    const r = await fetchRepo(fetch);
    expect(r.ok).toBe(true);
    expect(r.error).toBeNull();
    expect(r.data).toEqual({
        default_branch: 'main',
        last_commit: { sha: 'aaaaaaa1111111111111111111111111111111aa', message: 'Wire the quartz dials', author: 'Quill Marrow', at: '2026-11-20T10:00:00.000Z' },
        commit_count_30d: 7,
        open_issues: 3,
        open_prs: 2,
        latest_tag: 'v1.4.0',
        latest_release_at: '2026-11-01T12:00:00.000Z',
        branches: ['main', 'dials', 'flange-fix'],
        recent_commits: [
            { sha: 'aaaaaaa', message: 'Wire the quartz dials', author: 'Quill Marrow', at: '2026-11-20T10:00:00.000Z' },
            { sha: 'bbbbbbb', message: 'Fix flange alignment', author: 'Quill Marrow', at: '2026-11-18T09:00:00.000Z' },
            { sha: 'ccccccc', message: 'Initial scaffold', author: 'Rune Tallow', at: '2026-10-01T08:00:00.000Z' },
        ],
    });
});

test('only GET calls, the token only in the Authorization header, the 30-day window from now', async () => {
    const fetch = server({ repos: { 'atit/quartz': repo() } });
    const spy = jest.fn(fetch);
    await fetchRepo(spy);
    for (const [url, init] of spy.mock.calls) {
        expect(init.method).toBeUndefined(); // GET
        expect(init.headers.Authorization).toBe(`token ${TOKEN}`);
        expect(String(url)).not.toContain(TOKEN);
        expect(String(url).startsWith(`${BASE}/api/v1/repos/atit/quartz`)).toBe(true);
    }
    const since = fetch.calls.map((c) => c.query.since).find(Boolean);
    expect(since).toBe('2026-10-28T12:00:00.000Z');
    expect(fetch.calls.some((c) => c.query.sha === 'main')).toBe(true);
});

test('the 30-day count falls back to the list length without X-Total-Count; a tag stands in when there is no release', async () => {
    const r = await fetchRepo(server({ repos: { 'atit/quartz': repo({ total30: null, releases: [], tags: [{ name: 'v0.9' }] }) } }));
    expect(r.ok).toBe(true);
    expect(r.data.commit_count_30d).toBe(3);
    expect(r.data.latest_tag).toBe('v0.9');
    expect(r.data.latest_release_at).toBeNull();
});

test('an empty repo (409 on commits) is fine: no commit, 0 in 30 days', async () => {
    const r = await fetchRepo(server({ repos: { 'atit/quartz': repo({ empty: true, branches: [], releases: [], tags: [] }) } }));
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ last_commit: null, commit_count_30d: 0, recent_commits: [], branches: [], latest_tag: null });
});

test('a failing optional call (branches, releases, tags) does not fail the repo', async () => {
    const r = await fetchRepo(server({ repos: { 'atit/quartz': repo({ fail: { branches: 500, releases: 'network', tags: 'timeout' } }) } }));
    expect(r.ok).toBe(true);
    expect(r.data.branches).toEqual([]);
    expect(r.data.latest_tag).toBeNull();
    expect(r.data.last_commit.message).toBe('Wire the quartz dials');
});

test.each([
    [{ '': 404 }, 'not_found'],
    [{ '': 401 }, 'unauthorized'],
    [{ '': 403 }, 'unauthorized'],
    [{ '': 429 }, 'rate_limited'],
    [{ '': 502 }, 'http_502'],
    [{ '': 'timeout' }, 'timeout'],
    [{ '': 'network' }, 'network'],
    [{ '': 'bad_json' }, 'bad_response'],
    [{ commits: 500 }, 'http_500'],
    [{ commits: 'timeout' }, 'timeout'],
])('failure %j becomes the code %s (never thrown, no message or body kept)', async (fail, code) => {
    const r = await fetchRepo(server({ repos: { 'atit/quartz': repo({ fail }) } }));
    expect(r).toEqual({ ok: false, data: null, error: code });
});

test('a repo that does not exist is not_found; a wrong token is unauthorized and never shows up in the answer', async () => {
    expect((await gitea.fetchRepo('atit', 'ghost', { fetch: server({ repos: {} }), baseUrl: BASE, env: ENV })).error).toBe('not_found');
    const r = await gitea.fetchRepo('atit', 'quartz', { fetch: server({ repos: { 'atit/quartz': repo() }, token: 'another' }), baseUrl: BASE, env: ENV });
    expect(r.error).toBe('unauthorized');
    expect(JSON.stringify(r)).not.toContain(TOKEN);
});

test('owner and name are URL-encoded; empty names and a missing base URL are errors, not calls', async () => {
    const fetch = server({ repos: {} });
    await gitea.fetchRepo('a b', 'x/../y', { fetch, baseUrl: BASE, env: ENV });
    expect(fetch.calls[0].path).toBe('/api/v1/repos/a%20b/x%2F..%2Fy');
    expect((await gitea.fetchRepo('', 'x', { fetch, baseUrl: BASE, env: ENV })).error).toBe('bad_repo');
    expect((await gitea.fetchRepo('a', 'b', { fetch, env: ENV })).error).toBe('no_base_url');
    expect(fetch.calls).toHaveLength(1);
});

test('a hung call is aborted by the timeout', async () => {
    const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => { const e = new Error('x'); e.name = 'AbortError'; reject(e); }));
    const r = await fetchRepo(hang, { timeoutMs: 20 });
    expect(r.error).toBe('timeout');
});

test('listRepos pages through repos/search and normalises', async () => {
    const search = Array.from({ length: 53 }, (_, i) => ({ full_name: `atit/repo-${i}`, description: i === 0 ? 'First one' : null, updated_at: '2026-11-20T10:00:00Z' }));
    const fetch = server({ repos: {}, search });
    const r = await gitea.listRepos({ fetch, baseUrl: BASE, env: ENV });
    expect(r.ok).toBe(true);
    expect(r.repos).toHaveLength(53);
    expect(r.repos[0]).toEqual({ full_name: 'atit/repo-0', owner: 'atit', name: 'repo-0', description: 'First one', html_url: `${BASE}/atit/repo-0`, updated_at: '2026-11-20T10:00:00.000Z', archived: false });
    expect(fetch.calls.map((c) => c.query.page)).toEqual(['1', '2']);
    expect((await gitea.listRepos({ fetch: server({ repos: {}, token: 'x' }), baseUrl: BASE, env: ENV })).error).toBe('unauthorized');
});
