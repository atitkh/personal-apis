// Seeds a SCRATCH hub with invented projects for the Projects browser flow: a few with full private facts, one whose page text
// has Windows line endings, and 40 published "imported" ones so the list is as long as the real import. Never use on real data.
const db = require('/app/db');
const projects = require('/app/services/projects');

const c = db.get();
const ADMIN = { admin: true };
// Hosts have to be device or network entities (the machine registry): the machines the invented projects live on.
require('/app/services/entities');
for (const name of ['dev box', 'laptop', 'docker host', 'nas', 'edge']) {
    require('/app/services/entities').create(c, { kind: 'device', name }, 'seed');
}
const add = (o) => projects.create(c, o, 'seed', ADMIN);

add({
    title: 'Orbit Tracker', slug: 'orbit-tracker', status: 'active', summary: 'Tracks invented satellites for the demo.', next_step: 'Ship the pass predictor',
    started_on: '2026-03-02', collaborators: ['Sam Example'], card_path: 'memory/projects/orbit.md', vault_ref: 'Orbit server login', discord_thread_id: '123456789012',
    repos: [{ url: 'https://github.com/example/orbit-tracker', role: 'main' }, { url: 'http://gitea.invalid/example/orbit-tracker', host: 'gitea', owner: 'example', name: 'orbit-tracker', role: 'mirror' }],
    locations: [{ host: 'dev box', path: '/srv/invented/orbit-tracker', note: 'main checkout' }, { host: 'laptop', path: '/Users/example/orbit' }],
    deployments: [{ host: 'docker host', url: 'https://orbit.example.test', port: 8081, container: 'orbit-web' }],
    commands: [{ label: 'test', command: 'npm test' }, { label: 'run', command: 'npm start' }],
    stack_notes: 'Node 20, SQLite', gotchas: 'The TLE feed rate limits at 10 per hour.', notes_md: '# Orbit notes\n\nRemember the zebra-cache invalidation bug.',
    tech: ['Node.js', 'SQLite'], categories: ['Webapp', 'ML'], date_text: 'March 2026', page_md: '# Orbit Tracker\n\nThe **public** page text.\n\n- one\n- two\n', published: 1,
});
add({
    title: 'Lunar Notes', slug: 'lunar-notes', status: 'active', categories: ['Webapp'], summary: 'A private note taker.', next_step: 'Fix the search index',
    repos: [{ url: 'https://github.com/example/lunar-notes' }], locations: [{ host: 'dev box', path: '/srv/invented/lunar-notes' }], commands: [{ label: 'build', command: 'make build' }],
});
add({
    title: 'Comet Bot', slug: 'comet-bot', status: 'active', categories: ['Agents & Bots'], summary: 'Posts comet news.', next_step: 'Add the weekly digest',
    page_md: 'Line one\r\n\r\nLine two with CRLF\r\n', tech: ['Python'], published: 1, date_text: '2025',
    repos: [{ url: 'http://gitea.invalid/example/comet-bot', host: 'gitea', owner: 'example', name: 'comet-bot' }],
});
add({ title: 'Nebula Sketches', slug: 'nebula-sketches', status: 'paused', categories: ['Design'], summary: 'Digital paintings, paused for the winter.', next_step: 'Pick the palette' });
add({ title: 'Quasar Game', slug: 'quasar-game', status: 'idea', categories: ['Game'], summary: 'A game idea.', notes_md: 'Maybe a roguelike with gravity.' });
add({ title: 'Pulsar Clock', slug: 'pulsar-clock', status: 'idea', categories: ['Webapp'] });
add({ title: 'Meteor Archive', slug: 'meteor-archive', status: 'shipped', categories: ['Research'], summary: 'Finished study of meteor logs.', date_text: 'October 2024', page_md: '# Meteor Archive\n\nDone.', published: 1 });
add({ title: 'Old Probe', slug: 'old-probe', status: 'archived', categories: ['Webapp'], summary: 'Retired.' });
for (let i = 1; i <= 40; i += 1) {
    add({
        title: `Imported sample ${String(i).padStart(2, '0')}`, slug: `imported-sample-${String(i).padStart(2, '0')}`, status: 'shipped', categories: i % 2 ? ['Research', 'AR/VR'] : ['AR/VR'],
        summary: `Sample project number ${i} filed like the portfolio import does.`, date_text: String(2018 + (i % 8)), tech: ['Unity', 'C#'],
        page_md: i % 3 ? `# Sample ${i}\n\nText of page ${i}.` : null, published: 1,
    });
}
// A project that is art: nothing of it is code, so every facet is marked N/A (it must not count as needing details).
add({ title: 'Pixel Poster', slug: 'pixel-poster', status: 'shipped', categories: ['Design'], na: ['no_repo', 'no_location', 'not_deployed'], summary: 'A printed poster.', published: 1, date_text: '2024', page_md: '# Pixel Poster\n\nPrinted, framed, done.' });
// A legacy project: its location host is free text from before the machine registry (host_id null), so it shows as unlinked.
const legacy = add({ title: 'Legacy Rig', slug: 'legacy-rig', status: 'active', categories: ['Webapp'], summary: 'Still names an old machine.', next_step: 'Move it to the registry',
    repos: [{ url: 'https://github.com/example/legacy-rig' }], locations: [{ host: 'laptop', path: '/srv/invented/legacy-rig' }] });
c.prepare('UPDATE projects SET locations = ? WHERE id = ?').run(JSON.stringify([{ host: 'old laptop', path: '/srv/invented/legacy-rig', note: null }]), legacy.id);
// Gitea activity as the hub would have cached it (no Gitea is called): Orbit Tracker was touched 3 days ago, Lunar Notes 30 days ago (stale).
const DAY = 86400000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const orbit = projects.need(c, 'orbit-tracker').id;
c.prepare(`INSERT INTO project_repo_activity (project_id, repo_full_name, default_branch, last_commit_sha, last_commit_message, last_commit_author, last_commit_at, commit_count_30d,
    open_issues, open_prs, latest_tag, latest_release_at, branches, recent_commits, fetched_at, ok_at) VALUES (?, 'example/orbit-tracker', 'main', 'abc1234def', 'Wire the dials', 'Pat Example', ?, 12, 4, 2, 'v2.0.1', ?, ?, ?, ?, ?)`)
    .run(orbit, ago(3), ago(10), JSON.stringify(['main', 'dials']), JSON.stringify([{ sha: 'abc1234', message: 'Wire the dials', author: 'Pat Example', at: ago(3) }, { sha: 'bcd2345', message: 'Fix the flange', author: 'Pat Example', at: ago(5) }]), ago(0.01), ago(0.01));
// Comet Bot has a busy repo: 12 commits on 12 different days, enough for the commit strip to be drawn (Orbit's three commits are only said in words).
const comet = projects.need(c, 'comet-bot').id;
c.prepare(`INSERT INTO project_repo_activity (project_id, repo_full_name, default_branch, last_commit_sha, last_commit_message, last_commit_author, last_commit_at, commit_count_30d,
    open_issues, open_prs, latest_tag, latest_release_at, branches, recent_commits, fetched_at, ok_at) VALUES (?, 'example/comet-bot', 'main', 'fed9876cba', 'Post the digest', 'Pat Example', ?, 12, 0, 0, NULL, NULL, ?, ?, ?, ?)`)
    .run(comet, ago(1), JSON.stringify(['main']), JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ sha: `c${i}0000${i}`.slice(0, 7), message: `Commit number ${i + 1}`, author: 'Pat Example', at: ago(i + 1) }))), ago(0.01), ago(0.01));
c.prepare('UPDATE projects SET last_touched_at = ? WHERE slug = ?').run(ago(3), 'orbit-tracker');
c.prepare('UPDATE projects SET last_touched_at = ? WHERE slug = ?').run(ago(30), 'lunar-notes');
console.log('projects seeded', projects.list(c, { limit: 200 }).total);
db.close();
