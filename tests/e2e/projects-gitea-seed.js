// Seeds a SCRATCH hub for the Projects > Gitea activity browser flow: four invented projects, two of them with Gitea repos
// and ready-made activity rows (one repo read fine, one with an error). Dates are relative to now. No Gitea is called; the
// scratch hub has no GITEA_ACCESS_TOKEN. Never use on real data.
const db = require('/app/db');
const projects = require('/app/services/projects');

const c = db.get();
const ADMIN = { admin: true };
const DAY = 86400000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const gitea = (owner, name) => ({ url: `http://gitea.invalid/${owner}/${name}`, host: 'gitea', owner, name });
const add = (o) => projects.create(c, o, 'seed', ADMIN);
const touch = (slug, d) => c.prepare('UPDATE projects SET last_touched_at = ? WHERE slug = ?').run(ago(d), slug);
const activity = (slug, repo, f) => {
    const id = c.prepare('SELECT id FROM projects WHERE slug = ?').get(slug).id;
    c.prepare(`INSERT INTO project_repo_activity (project_id, repo_full_name, default_branch, last_commit_sha, last_commit_message, last_commit_author, last_commit_at,
        commit_count_30d, open_issues, open_prs, latest_tag, latest_release_at, branches, recent_commits, fetched_at, ok_at, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, repo, f.branch || null, f.sha || null, f.msg || null, f.author || null, f.at || null, f.count == null ? null : f.count, f.issues == null ? null : f.issues, f.prs == null ? null : f.prs,
            f.tag || null, f.tagAt || null, JSON.stringify(f.branches || []), JSON.stringify(f.commits || []), ago(0.01), f.ok === false ? null : ago(0.01), f.error || null);
};

add({ title: 'Orbit Probe', slug: 'orbit-probe', status: 'active', categories: ['Webapp'], summary: 'Probes invented orbits.', repos: [gitea('example', 'orbit-probe'), gitea('example', 'orbit-docs')] });
add({ title: 'Dusty Tool', slug: 'dusty-tool', status: 'active', categories: ['Webapp'], summary: 'Nobody has touched it.', repos: [gitea('example', 'dusty-tool')] });
add({ title: 'Old Idea', slug: 'old-idea', status: 'idea', categories: ['Webapp'], summary: 'An old idea.' });
add({ title: 'No Repo Project', slug: 'no-repo-project', status: 'active', categories: ['Webapp'], summary: 'Lists no repo.' });
touch('orbit-probe', 3);
touch('dusty-tool', 45);
touch('old-idea', 100);
activity('orbit-probe', 'example/orbit-probe', {
    branch: 'main', sha: 'abc1234def', msg: 'Wire the dials', author: 'Pat Example', at: ago(3), count: 12, issues: 4, prs: 2, tag: 'v2.0.1', tagAt: ago(10), branches: ['main', 'dials'],
    commits: [{ sha: 'abc1234', message: 'Wire the dials', author: 'Pat Example', at: ago(3) }, { sha: 'bcd2345', message: 'Fix the flange', author: 'Pat Example', at: ago(5) }],
});
activity('orbit-probe', 'example/orbit-docs', { ok: false, error: 'not_found' });
activity('dusty-tool', 'example/dusty-tool', { branch: 'main', sha: 'fff0000aaa', msg: 'Old commit', author: 'Lee Example', at: ago(45), count: 0, issues: 1, prs: 0, branches: ['main'], commits: [{ sha: 'fff0000', message: 'Old commit', author: 'Lee Example', at: ago(45) }] });
console.log('seeded', projects.list(c, { limit: 200 }).total);
db.close();
