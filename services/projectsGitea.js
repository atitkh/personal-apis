// Live Gitea activity for projects (migration 027, services/adapters/gitea.js): the repos a project lists with host
// `gitea` and an owner and name are read (read-only) and cached in project_repo_activity. Nothing here throws on a Gitea
// problem: an error is stored per repo as a short code and shown next to the repo. The token is only the environment
// variable GITEA_ACCESS_TOKEN (adapter); the base URL is the setting gitea_base_url.
// PRIVATE: commit messages, authors and repo names go to the admin API and to the project `get` (REST/MCP), never to the
// public portfolio (services/portfolioProjection.js has no code path to this table).
// last_touched_at of a project = its newest last commit over its repos, written straight to projects.last_touched_at (no revision).
const gitea = require('./adapters/gitea');
const settings = require('./settings');
const projects = require('./projects');
const links = require('./giteaLinks');

const STALE_DAYS = 21;
const TICK_MS = 10 * 60 * 1000;
const DAY_MS = 86400000;
const DELAY_MS = 200;       // between two repos: one request set at a time
const SUGGEST_MAX = 200;

const err = (status, code, message) => new projects.ProjectError(status, code, message);
const parse = (v, fallback) => { try { const x = JSON.parse(v); return x == null ? fallback : x; } catch (e) { return fallback; } };
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

const config = (conn) => ({ baseUrl: settings.get(conn, 'gitea_base_url'), hours: settings.get(conn, 'gitea_refresh_hours') });

// The Gitea repos of a project's repos list, once each (case-insensitive): [{ full_name, owner, name, url }].
function giteaRepos(list) {
    const seen = new Set();
    const out = [];
    for (const r of Array.isArray(list) ? list : []) {
        if (!r || r.host !== 'gitea' || !r.owner || !r.name) continue;
        const full = `${r.owner}/${r.name}`;
        if (seen.has(full.toLowerCase())) continue;
        seen.add(full.toLowerCase());
        out.push({ full_name: full, owner: r.owner, name: r.name, url: r.url || null });
    }
    return out;
}
const reposOf = (row) => giteaRepos(parse(row.repos, []));

/* ---------- storing ---------- */

function store(conn, projectId, repo, result, nowIso) {
    const have = conn.prepare('SELECT id FROM project_repo_activity WHERE project_id = ? AND repo_full_name = ?').get(projectId, repo.full_name);
    if (!result.ok) {
        if (have) conn.prepare('UPDATE project_repo_activity SET fetched_at = ?, error = ? WHERE id = ?').run(nowIso, result.error, have.id);
        else conn.prepare('INSERT INTO project_repo_activity (project_id, repo_full_name, fetched_at, error) VALUES (?, ?, ?, ?)').run(projectId, repo.full_name, nowIso, result.error);
        return;
    }
    const d = result.data;
    const c = d.last_commit;
    const vals = [d.default_branch, c && c.sha, c && c.message, c && c.author, c && c.at, d.commit_count_30d, d.open_issues, d.open_prs,
        d.latest_tag, d.latest_release_at, JSON.stringify(d.branches), JSON.stringify(d.recent_commits), nowIso, nowIso];
    if (have) {
        conn.prepare(`UPDATE project_repo_activity SET default_branch = ?, last_commit_sha = ?, last_commit_message = ?, last_commit_author = ?,
            last_commit_at = ?, commit_count_30d = ?, open_issues = ?, open_prs = ?, latest_tag = ?, latest_release_at = ?, branches = ?,
            recent_commits = ?, fetched_at = ?, ok_at = ?, error = NULL WHERE id = ?`).run(...vals, have.id);
    } else {
        conn.prepare(`INSERT INTO project_repo_activity (default_branch, last_commit_sha, last_commit_message, last_commit_author, last_commit_at,
            commit_count_30d, open_issues, open_prs, latest_tag, latest_release_at, branches, recent_commits, fetched_at, ok_at, project_id, repo_full_name)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...vals, projectId, repo.full_name);
    }
}

// Drops rows of repos the project no longer lists, then sets last_touched_at to the newest last commit (unchanged when
// none is known).
function settle(conn, row, repos) {
    const keep = new Set(repos.map((r) => r.full_name));
    for (const a of conn.prepare('SELECT id, repo_full_name FROM project_repo_activity WHERE project_id = ?').all(row.id)) {
        if (!keep.has(a.repo_full_name)) conn.prepare('DELETE FROM project_repo_activity WHERE id = ?').run(a.id);
    }
    const newest = conn.prepare('SELECT MAX(last_commit_at) AS t FROM project_repo_activity WHERE project_id = ? AND last_commit_at IS NOT NULL').get(row.id).t;
    if (newest && newest !== row.last_touched_at) conn.prepare('UPDATE projects SET last_touched_at = ? WHERE id = ?').run(newest, row.id);
}

/* ---------- refreshing ---------- */

let busy = false;
const exclusive = async (fn) => {
    if (busy) throw err(409, 'busy', 'A Gitea refresh is already running. Try again in a moment.');
    busy = true;
    try { return await fn(); } finally { busy = false; }
};

async function refreshRow(conn, row, o) {
    const repos = reposOf(row);
    const out = [];
    for (let i = 0; i < repos.length; i++) {
        if (i > 0) await sleep(o.delayMs);
        const now = o.now();
        const result = await gitea.fetchRepo(repos[i].owner, repos[i].name, { fetch: o.fetch, baseUrl: o.baseUrl, env: o.env, now, timeoutMs: o.timeoutMs });
        store(conn, row.id, repos[i], result, now.toISOString());
        out.push({ full_name: repos[i].full_name, ok: result.ok, error: result.error });
    }
    settle(conn, row, repos);
    return out;
}

function options(conn, opts = {}) {
    const env = opts.env || process.env;
    const clock = opts.now || (() => new Date());
    return {
        env, fetch: opts.fetch, timeoutMs: opts.timeoutMs, delayMs: opts.delayMs == null ? DELAY_MS : opts.delayMs,
        now: typeof clock === 'function' ? clock : () => clock,
        baseUrl: opts.baseUrl || config(conn).baseUrl,
    };
}

// One project (slug). { slug, configured, repos: [{ full_name, ok, error }] }. Without a token nothing is called or changed.
async function refreshProject(conn, ref, opts = {}) {
    const row = projects.need(conn, ref);
    const o = options(conn, opts);
    if (!gitea.configured(o.env)) return { slug: row.slug, configured: false, repos: [] };
    return exclusive(async () => ({ slug: row.slug, configured: true, repos: await refreshRow(conn, row, o) }));
}

// Every project that lists a Gitea repo, one repo at a time.
// { configured, projects, repos, ok, failed, errors: [{ slug, full_name, error }] }
async function refreshAll(conn, opts = {}) {
    const o = options(conn, opts);
    const report = { configured: gitea.configured(o.env), projects: 0, repos: 0, ok: 0, failed: 0, errors: [] };
    if (!report.configured) return report;
    return exclusive(async () => {
        const rows = conn.prepare('SELECT * FROM projects ORDER BY id').all().filter((r) => reposOf(r).length);
        for (let i = 0; i < rows.length; i++) {
            if (i > 0) await sleep(o.delayMs);
            report.projects++;
            for (const r of await refreshRow(conn, rows[i], o)) {
                report.repos++;
                if (r.ok) report.ok++;
                else { report.failed++; report.errors.push({ slug: rows[i].slug, full_name: r.full_name, error: r.error }); }
            }
        }
        return report;
    });
}

/* ---------- reading ---------- */

// Browser links (public address, built by giteaLinks, never Gitea's html_url): the repo, its pulls and issues, each recent commit,
// the latest tag, and the branches in the same order as `branches`.
function withLinks(pub, r, a) {
    const { owner, name } = r;
    const out = { ...a, url: links.repoUrl(pub, owner, name), pulls_url: links.pullsUrl(pub, owner, name), issues_url: links.issuesUrl(pub, owner, name) };
    if (a.last_commit && a.last_commit.sha) out.last_commit = { ...a.last_commit, url: links.commitUrl(pub, owner, name, a.last_commit.sha) };
    if (Array.isArray(a.recent_commits)) out.recent_commits = a.recent_commits.map((c) => (c && c.sha ? { ...c, url: links.commitUrl(pub, owner, name, c.sha) } : c));
    if (Array.isArray(a.branches)) out.branch_urls = a.branches.map((b) => links.branchUrl(pub, owner, name, b));
    if (a.latest_tag) out.tag_url = links.tagUrl(pub, owner, name, a.latest_tag);
    return out;
}

const shapeRow = (a) => ({
    full_name: a.repo_full_name,
    default_branch: a.default_branch,
    last_commit: a.last_commit_at || a.last_commit_sha ? { sha: a.last_commit_sha, message: a.last_commit_message, author: a.last_commit_author, at: a.last_commit_at } : null,
    commit_count_30d: a.commit_count_30d,
    open_issues: a.open_issues,
    open_prs: a.open_prs,
    latest_tag: a.latest_tag,
    latest_release_at: a.latest_release_at,
    branches: parse(a.branches, []),
    recent_commits: parse(a.recent_commits, []),
    fetched_at: a.fetched_at,
    ok_at: a.ok_at,
    error: a.error,
});

// The cached activity of a project row: { configured, last_touched_at, repos } with one entry per Gitea repo the project lists
// (fetched_at null while never fetched), in the project's order. Private: only for admin, REST and MCP `get`.
function activity(conn, row, { env = process.env } = {}) {
    const pub = links.publicOf(conn);
    const have = new Map(conn.prepare('SELECT * FROM project_repo_activity WHERE project_id = ?').all(row.id).map((a) => [a.repo_full_name, a]));
    return {
        configured: gitea.configured(env),
        last_touched_at: row.last_touched_at || null,
        repos: reposOf(row).map((r) => withLinks(pub, r, have.has(r.full_name) ? shapeRow(have.get(r.full_name)) : { full_name: r.full_name, fetched_at: null, error: null })),
    };
}

// The compact form for the conversational `get` (REST and MCP): per repo only the default branch, the last commit's date and first
// line (cut to 100 characters), open PRs and issues and the 30-day commit count; no commit or branch lists, no links. The full
// activity() comes with include_activity=true. A repo never read, or whose last read failed, says so (fetched_at null / error).
const COMPACT_MSG = 100;
const firstLine = (m) => {
    const t = String(m == null ? '' : m).split('\n')[0].trim();
    return t.length > COMPACT_MSG ? `${t.slice(0, COMPACT_MSG - 1)}…` : t;
};
function activitySummary(conn, row, { env = process.env } = {}) {
    const have = new Map(conn.prepare('SELECT * FROM project_repo_activity WHERE project_id = ?').all(row.id).map((a) => [a.repo_full_name, a]));
    return {
        configured: gitea.configured(env),
        last_touched_at: row.last_touched_at || null,
        repos: reposOf(row).map((r) => {
            const a = have.get(r.full_name);
            if (!a || !a.ok_at) return { full_name: r.full_name, fetched_at: a ? a.fetched_at : null, ...(a && a.error ? { error: a.error } : {}) };
            return {
                full_name: r.full_name, default_branch: a.default_branch,
                last_commit: a.last_commit_at || a.last_commit_message ? { at: a.last_commit_at, message: firstLine(a.last_commit_message) } : null,
                open_prs: a.open_prs, open_issues: a.open_issues, commit_count_30d: a.commit_count_30d,
            };
        }),
    };
}

// The tiered card for `get` over REST and MCP: projects.getCard plus the compact activity (the full one with includeActivity).
function card(conn, ref, { includeNotes = false, includePage = false, includeActivity = false, env = process.env } = {}) {
    const row = projects.needKey(conn, ref);
    const c = projects.getCard(conn, row.slug, { includeNotes, includePage });
    return { ...c, activity: includeActivity ? activity(conn, row, { env }) : activitySummary(conn, row, { env }) };
}

// For the admin list: slug -> { open_prs, open_issues } over the project's repos (only projects with a successful fetch).
function badges(conn) {
    const out = {};
    for (const a of conn.prepare(`SELECT p.slug, SUM(a.open_prs) AS prs, SUM(a.open_issues) AS issues, COUNT(a.ok_at) AS ok FROM project_repo_activity a
        JOIN projects p ON p.id = a.project_id GROUP BY p.slug`).all()) {
        if (a.ok) out[a.slug] = { open_prs: a.prs || 0, open_issues: a.issues || 0 };
    }
    return out;
}

// For the Projects home: commits in the last 30 days over every repo read successfully ({ commits_30d, projects: { slug: n }, read_repos }).
function commitStats(conn) {
    const out = { commits_30d: 0, read_repos: 0, projects: {} };
    for (const a of conn.prepare(`SELECT p.slug, SUM(CASE WHEN a.ok_at IS NOT NULL THEN a.commit_count_30d END) AS n, COUNT(a.ok_at) AS ok FROM project_repo_activity a
        JOIN projects p ON p.id = a.project_id GROUP BY p.slug`).all()) {
        if (!a.ok) continue;
        out.projects[a.slug] = a.n || 0;
        out.commits_30d += a.n || 0;
        out.read_repos += a.ok;
    }
    return out;
}

// Active projects untouched for STALE_DAYS or more (last_touched_at known). A project with no repo (none listed, or marked no_repo) is never stale: [{ slug, title, days }], stalest first.
function stale(conn, now = new Date()) {
    // "Untouched" means no commit, no log note and no edit: the newest of the three.
    return conn.prepare(`SELECT slug, title, last_touched_at, updated_at, (SELECT MAX(at) FROM project_log WHERE project_log.project_id = projects.id) AS last_log_at
        FROM projects WHERE status = 'active' AND last_touched_at IS NOT NULL
        AND json_array_length(repos) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(projects.na) je WHERE je.value = 'no_repo')`).all()
        .map((p) => {
            const newest = Math.max(...[p.last_touched_at, p.last_log_at, p.updated_at].map((t) => (t ? Date.parse(t) : NaN)).filter(Number.isFinite));
            return { slug: p.slug, title: p.title, days: Math.floor((now.getTime() - newest) / DAY_MS) };
        })
        .filter((p) => Number.isFinite(p.days) && p.days >= STALE_DAYS)
        .sort((a, b) => b.days - a.days || a.slug.localeCompare(b.slug));
}

/* ---------- scheduler ---------- */

// Refreshes everything when the setting is on, a token is set, some project lists a Gitea repo and the newest attempt is
// older than the interval (or there is none).
async function tick(conn, opts = {}) {
    const cfg = config(conn);
    if (!cfg.hours) return { ran: false, skipped: 'off' };
    const env = opts.env || process.env;
    if (!gitea.configured(env)) return { ran: false, skipped: 'not configured' };
    const now = (typeof opts.now === 'function' ? opts.now() : opts.now) || new Date();
    if (!conn.prepare('SELECT id, repos FROM projects').all().some((r) => reposOf(r).length)) return { ran: false, skipped: 'no repos' };
    const newest = conn.prepare('SELECT MAX(fetched_at) AS t FROM project_repo_activity').get().t;
    if (newest && now.getTime() - Date.parse(newest) < cfg.hours * 3600 * 1000) return { ran: false, skipped: 'not due' };
    try {
        return { ran: true, report: await refreshAll(conn, { ...opts, env, now: () => now }) };
    } catch (e) {
        return { ran: false, error: e.code || 'error' };
    }
}

// Wakes shortly after boot and then every ten minutes; each wake reads the settings again.
function start(getDb) {
    const run = () => tick(getDb()).catch((e) => console.error('Gitea refresh failed:', e.code || e.name));
    setTimeout(run, 90 * 1000).unref();
    setInterval(run, TICK_MS).unref();
}

/* ---------- repo linking help ---------- */

// Words of a name: camelCase and punctuation split, lowercase.
const words = (s) => String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// How well a repo name fits a project (title or slug): 1 same letters, 0.8 one contains the other (4+ letters), else the share of
// words in common. Pure.
function similarity(repoName, label) {
    const a = words(repoName);
    const b = words(label);
    if (!a.length || !b.length) return 0;
    const ca = a.join('');
    const cb = b.join('');
    if (ca === cb) return 1;
    let score = 0;
    if (Math.min(ca.length, cb.length) >= 4 && (ca.includes(cb) || cb.includes(ca))) score = 0.8;
    const shared = a.filter((w) => b.includes(w)).length;
    const jac = shared / new Set([...a, ...b]).size;
    return Math.round(Math.max(score, jac) * 100) / 100;
}

const THRESHOLD = 0.5;

// Up to three projects per repo with score >= 0.5, best first. repos: [{ name }], list: [{ slug, title }]. Pure.
function matchRepos(repos, list) {
    return repos.map((r) => ({
        ...r,
        suggestions: list.map((p) => ({ slug: p.slug, title: p.title, score: Math.max(similarity(r.name, p.title), similarity(r.name, p.slug)) }))
            .filter((s) => s.score >= THRESHOLD).sort((x, y) => y.score - x.score || x.slug.localeCompare(y.slug)).slice(0, 3),
    }));
}

// Gitea repos the token can see that no project lists yet, with proposed projects (never links anything).
// { configured, ok, error, total, unlinked, repos: [{ full_name, owner, name, url, description, updated_at, archived, suggestions }] }
async function suggestRepos(conn, opts = {}) {
    const o = options(conn, opts);
    const out = { configured: gitea.configured(o.env), ok: false, error: null, total: 0, unlinked: 0, repos: [] };
    if (!out.configured) return { ...out, error: 'not_configured' };
    const res = await gitea.listRepos({ fetch: o.fetch, baseUrl: o.baseUrl, env: o.env, timeoutMs: o.timeoutMs });
    if (!res.ok) return { ...out, error: res.error };
    const linked = new Set();
    for (const r of conn.prepare('SELECT repos FROM projects').all()) for (const g of reposOf(r)) linked.add(g.full_name.toLowerCase());
    const list = conn.prepare('SELECT slug, title FROM projects ORDER BY id').all();
    const free = res.repos.filter((r) => !linked.has(r.full_name.toLowerCase()));
    // Gitea's html_url points at the address the hub reaches it at; the link people open is rebuilt from owner and name.
    const pub = links.publicOf(conn);
    const matched = matchRepos(free, list).map(({ html_url, ...r }) => ({ ...r, url: links.repoUrl(pub, r.owner, r.name) }));
    matched.sort((a, b) => (b.suggestions.length ? 1 : 0) - (a.suggestions.length ? 1 : 0) || String(b.updated_at).localeCompare(String(a.updated_at)));
    return { ...out, ok: true, total: res.repos.length, unlinked: free.length, repos: matched.slice(0, SUGGEST_MAX) };
}

module.exports = {
    STALE_DAYS, config, giteaRepos, refreshProject, refreshAll, activity, activitySummary, card, badges, commitStats, stale, tick, start, suggestRepos, matchRepos, similarity,
};
