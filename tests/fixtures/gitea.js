// A fake Gitea for the tests: a fetch stand-in that answers the read-only /api/v1 calls the adapter makes from fixtures.
// Everything here is invented (repos, people, commits); no network is used. The token is an invented canary string.
const TOKEN = 'giteatoken-canary-7f3a9c1d5b';
const BASE = 'http://gitea.test:9999';
const ENV = { GITEA_ACCESS_TOKEN: TOKEN };

const reply = (status, body, headers = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (headers[String(k).toLowerCase()] !== undefined ? String(headers[String(k).toLowerCase()]) : null) },
    json: async () => {
        if (body === '__bad_json__') throw new SyntaxError('Unexpected token');
        return body;
    },
});

const commit = (sha, message, author, date) => ({
    sha, created: date, commit: { message, author: { name: author, date }, committer: { name: author, date } }, author: { login: author.toLowerCase().replace(/\s+/g, '') },
});

// One repo: its API answers. `fail` maps a path suffix ('' = the repo, 'commits', 'branches', 'releases', 'tags') to an HTTP
// status or to 'timeout' / 'network' / 'bad_json'.
function repo(over = {}) {
    return {
        default_branch: 'main',
        open_issues_count: 3,
        open_pr_counter: 2,
        commits: [
            commit('aaaaaaa1111111111111111111111111111111aa', 'Wire the quartz dials\n\nlong body that must not be kept', 'Quill Marrow', '2026-11-20T10:00:00Z'),
            commit('bbbbbbb2222222222222222222222222222222bb', 'Fix flange alignment', 'Quill Marrow', '2026-11-18T09:00:00Z'),
            commit('ccccccc3333333333333333333333333333333cc', 'Initial scaffold', 'Rune Tallow', '2026-10-01T08:00:00Z'),
        ],
        total30: 7,
        branches: ['main', 'dials', 'flange-fix'],
        releases: [{ tag_name: 'v1.4.0', published_at: '2026-11-01T12:00:00Z', created_at: '2026-11-01T11:00:00Z' }],
        tags: [{ name: 'v1.4.0' }],
        empty: false,
        fail: {},
        ...over,
    };
}

// repos: { 'owner/name': repo(...) }; search: the repos /repos/search lists (default: those of `repos`).
function server({ repos = {}, search, token = TOKEN, searchPage = 50 } = {}) {
    const calls = [];
    const fn = async (url, init = {}) => {
        const u = new URL(url);
        calls.push({ url: String(url), path: u.pathname, query: Object.fromEntries(u.searchParams), headers: init.headers || {} });
        if ((init.headers || {}).Authorization !== `token ${token}`) return reply(401, { message: 'bad token' });
        const p = u.pathname.replace(/^\/api\/v1/, '');
        if (p === '/repos/search') {
            const all = (search || Object.keys(repos).map((full) => ({ full_name: full, description: `The ${full} repo`, updated_at: '2026-11-20T10:00:00Z' })))
                .map((r) => ({ name: r.full_name.split('/')[1], owner: { login: r.full_name.split('/')[0] }, html_url: `${BASE}/${r.full_name}`, archived: false, ...r }));
            const page = Number(u.searchParams.get('page') || 1);
            return reply(200, { ok: true, data: all.slice((page - 1) * searchPage, page * searchPage) });
        }
        const m = /^\/repos\/([^/]+)\/([^/]+)(?:\/(commits|branches|releases|tags))?$/.exec(p);
        const r = m && repos[`${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}`];
        if (!r) return reply(404, { message: 'not found' });
        const kind = m[3] || '';
        const f = r.fail[kind];
        if (f === 'timeout') { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
        if (f === 'network') throw new TypeError('fetch failed (ECONNREFUSED)');
        if (f === 'bad_json') return reply(200, '__bad_json__');
        if (typeof f === 'number') return reply(f, { message: 'nope' });
        switch (kind) {
        case '': return reply(200, { default_branch: r.default_branch, open_issues_count: r.open_issues_count, open_pr_counter: r.open_pr_counter, full_name: `${m[1]}/${m[2]}` });
        case 'commits': {
            if (r.empty) return reply(409, { message: 'Git Repository is empty.' });
            const limit = Number(u.searchParams.get('limit') || 30);
            if (u.searchParams.has('since')) return reply(200, r.commits.slice(0, limit), r.total30 == null ? {} : { 'x-total-count': r.total30 });
            return reply(200, r.commits.slice(0, limit));
        }
        case 'branches': return reply(200, r.branches.map((name) => ({ name })));
        case 'releases': return reply(200, r.releases.slice(0, 1));
        default: return reply(200, r.tags.slice(0, 1));
        }
    };
    fn.calls = calls;
    return fn;
}

module.exports = { TOKEN, BASE, ENV, repo, commit, server, reply };
