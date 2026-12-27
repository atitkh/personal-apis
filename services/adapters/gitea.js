// Gitea (read-only): the activity of one repo and a list of the repos the token can see, for services/projectsGitea.js.
// Uses only GET /api/v1 calls (repos, commits, branches, releases, tags, pulls and their reviews, repos/search). Not a flight source, so it is not in
// adapters/index.js.
//
// Env: GITEA_ACCESS_TOKEN, read at call time and sent only as the Authorization header of the request. It is never stored,
// logged or put in an answer; errors are short codes (not_configured, unauthorized, not_found, timeout, ...), never a body.
// The base URL is a hub setting (gitea_base_url) and is passed in by the caller.
//   fetchRepo(owner, name, { fetch, baseUrl, env, now, timeoutMs })  async, NEVER throws:
//       { ok, data, error }; data: { default_branch, last_commit: { sha, message, author, at } | null, commit_count_30d,
//       open_issues, open_prs, latest_tag, latest_release_at, branches: [name], recent_commits: [{ sha, message, author, at }] }
//   listRepos({ fetch, baseUrl, env, timeoutMs })  async, NEVER throws: { ok, repos: [{ full_name, owner, name, description,
//       html_url, updated_at, archived }], error }
const TIMEOUT_MS = 10000;
const KEY_ENV = 'GITEA_ACCESS_TOKEN';
const RECENT = 5;
const BRANCHES = 30;
const SEARCH_PAGE = 50;
const SEARCH_PAGES = 10;
const DAY_MS = 86400000;

const tokenOf = (env) => (typeof env[KEY_ENV] === 'string' && env[KEY_ENV].trim() ? env[KEY_ENV].trim() : null);
const configured = (env = process.env) => Boolean(tokenOf(env));

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const iso = (t) => { const ms = typeof t === 'string' ? Date.parse(t) : NaN; return Number.isFinite(ms) ? new Date(ms).toISOString() : null; };
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const firstLine = (s) => { const l = str(s) && s.split(/\r?\n/).find((x) => x.trim()); return l ? clip(l.trim(), 200) : null; };

// One GET. Answers { ok, body, total } or { ok: false, status, error }.
async function call(path, { fetch, baseUrl, token, timeoutMs }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(`${baseUrl}/api/v1${path}`, {
            headers: { Accept: 'application/json', Authorization: `token ${token}` },
            signal: controller.signal,
        });
        if (res.status === 401 || res.status === 403) return { ok: false, status: res.status, error: 'unauthorized' };
        if (res.status === 404) return { ok: false, status: 404, error: 'not_found' };
        if (res.status === 429) return { ok: false, status: 429, error: 'rate_limited' };
        if (!res.ok) return { ok: false, status: res.status, error: `http_${res.status}` };
        const body = await res.json();
        const raw = res.headers && typeof res.headers.get === 'function' ? res.headers.get('x-total-count') : null;
        const header = raw == null || raw === '' ? NaN : Number(raw);
        return { ok: true, body, total: Number.isInteger(header) && header >= 0 ? header : null };
    } catch (err) {
        return { ok: false, status: 0, error: err && err.name === 'AbortError' ? 'timeout' : err instanceof SyntaxError ? 'bad_response' : 'network' };
    } finally {
        clearTimeout(timer);
    }
}

// One commit from the commits list: { sha, message (first line), author, at }; null when it has no sha.
function mapCommit(c) {
    if (!c || typeof c !== 'object' || !str(c.sha)) return null;
    const meta = c.commit || {};
    const name = str(meta.author && meta.author.name) || str(c.author && c.author.login) || str(meta.committer && meta.committer.name);
    return {
        sha: c.sha.trim(),
        message: firstLine(meta.message),
        author: name ? clip(name, 80) : null,
        at: iso(meta.author && meta.author.date) || iso(meta.committer && meta.committer.date) || iso(c.created),
    };
}

const fail = (error) => ({ ok: false, data: null, error });

async function fetchRepo(owner, name, { fetch = globalThis.fetch, baseUrl, env = process.env, now = new Date(), timeoutMs = TIMEOUT_MS } = {}) {
    const token = tokenOf(env);
    if (!token) return fail('not_configured');
    if (!baseUrl) return fail('no_base_url');
    if (!str(owner) || !str(name)) return fail('bad_repo');
    const o = { fetch, baseUrl, token, timeoutMs };
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    try {
        const repo = await call(base, o);
        if (!repo.ok) return fail(repo.error);
        const r = repo.body && typeof repo.body === 'object' ? repo.body : {};
        const branch = str(r.default_branch);
        const sha = branch ? `&sha=${encodeURIComponent(branch)}` : '';

        const recent = await call(`${base}/commits?limit=${RECENT}${sha}&stat=false&verification=false&files=false`, o);
        // 409: a repo without a commit yet.
        if (!recent.ok && recent.status !== 409) return fail(recent.error);
        const commits = recent.ok && Array.isArray(recent.body) ? recent.body.map(mapCommit).filter(Boolean) : [];

        let thirty = commits.length ? null : 0;
        if (commits.length) {
            const since = new Date(now.getTime() - 30 * DAY_MS).toISOString();
            const c = await call(`${base}/commits?limit=50&since=${encodeURIComponent(since)}${sha}&stat=false&verification=false&files=false`, o);
            if (c.ok) thirty = c.total != null ? c.total : Array.isArray(c.body) ? c.body.length : null;
        }

        const br = await call(`${base}/branches?limit=${BRANCHES}`, o);
        const branches = br.ok && Array.isArray(br.body) ? br.body.map((b) => str(b && b.name)).filter(Boolean).map((n) => clip(n, 100)) : [];

        let tag = null;
        let releaseAt = null;
        const rel = await call(`${base}/releases?draft=false&limit=1`, o);
        if (rel.ok && Array.isArray(rel.body) && rel.body[0]) {
            tag = str(rel.body[0].tag_name);
            releaseAt = iso(rel.body[0].published_at) || iso(rel.body[0].created_at);
        }
        if (!tag) {
            const tags = await call(`${base}/tags?limit=1`, o);
            if (tags.ok && Array.isArray(tags.body) && tags.body[0]) tag = str(tags.body[0].name);
        }

        return {
            ok: true,
            error: null,
            data: {
                default_branch: branch,
                last_commit: commits[0] || null,
                commit_count_30d: thirty,
                open_issues: count(r.open_issues_count),
                open_prs: count(r.open_pr_counter),
                latest_tag: tag ? clip(tag, 100) : null,
                latest_release_at: releaseAt,
                branches,
                recent_commits: commits.map((c) => ({ ...c, sha: c.sha.slice(0, 7) })),
            },
        };
    } catch (err) {
        return fail('network');
    }
}

// The pull requests of a repo, newest activity first (two pages at most).
async function listPulls(owner, name, { fetch = globalThis.fetch, baseUrl, env = process.env, timeoutMs = TIMEOUT_MS } = {}) {
    const token = tokenOf(env);
    if (!token || !baseUrl) return { ok: false, pulls: [], error: 'not_configured' };
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls`;
    const pulls = [];
    for (let page = 1; page <= 2; page++) {
        const res = await call(`${base}?state=all&sort=recentupdate&limit=${SEARCH_PAGE}&page=${page}`, { fetch, baseUrl, token, timeoutMs });
        if (!res.ok || !Array.isArray(res.body)) return { ok: false, pulls, error: res.error || 'bad_response' };
        pulls.push(...res.body.filter((p) => p && Number.isInteger(p.number)));
        if (res.body.length < SEARCH_PAGE) break;
    }
    return { ok: true, pulls, error: null };
}

// One pull request with its size, and its reviews.
async function fetchPull(owner, name, number, { fetch = globalThis.fetch, baseUrl, env = process.env, timeoutMs = TIMEOUT_MS } = {}) {
    const token = tokenOf(env);
    if (!token || !baseUrl) return { ok: false, error: 'not_configured' };
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${Number(number)}`;
    const o = { fetch, baseUrl, token, timeoutMs };
    const one = await call(base, o);
    if (!one.ok || !one.body) return { ok: false, error: one.error || 'bad_response' };
    const reviews = await call(`${base}/reviews?limit=${SEARCH_PAGE}`, o);
    if (!reviews.ok) return { ok: false, error: reviews.error };
    return { ok: true, pull: one.body, reviews: Array.isArray(reviews.body) ? reviews.body : [], error: null };
}

// Every repo the token can see (up to SEARCH_PAGES * SEARCH_PAGE), most recently updated first.
async function listRepos({ fetch = globalThis.fetch, baseUrl, env = process.env, timeoutMs = TIMEOUT_MS } = {}) {
    const token = tokenOf(env);
    if (!token) return { ok: false, repos: [], error: 'not_configured' };
    if (!baseUrl) return { ok: false, repos: [], error: 'no_base_url' };
    const repos = [];
    try {
        for (let page = 1; page <= SEARCH_PAGES; page++) {
            const res = await call(`/repos/search?limit=${SEARCH_PAGE}&page=${page}&sort=updated&order=desc`, { fetch, baseUrl, token, timeoutMs });
            if (!res.ok) return { ok: false, repos, error: res.error };
            const list = res.body && Array.isArray(res.body.data) ? res.body.data : [];
            for (const r of list) {
                const full = str(r && r.full_name);
                const owner = str(r && r.owner && r.owner.login) || (full ? full.split('/')[0] : null);
                const name = str(r && r.name) || (full ? full.split('/')[1] : null);
                if (!owner || !name) continue;
                repos.push({
                    full_name: `${owner}/${name}`, owner, name,
                    description: str(r.description) ? clip(r.description.trim(), 200) : null,
                    html_url: str(r.html_url), updated_at: iso(r.updated_at), archived: r.archived === true,
                });
            }
            if (list.length < SEARCH_PAGE) break;
        }
        return { ok: true, repos, error: null };
    } catch (err) {
        return { ok: false, repos, error: 'network' };
    }
}

module.exports = {
    id: 'gitea', label: 'Gitea', keyEnv: KEY_ENV, configured, fetchRepo, listRepos, listPulls, fetchPull,
    // For tests.
    mapCommit, TIMEOUT_MS,
};
