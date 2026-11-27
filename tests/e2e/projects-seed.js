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
    title: 'Orbit Tracker', slug: 'orbit-tracker', status: 'active', kind: 'product', summary: 'Tracks invented satellites for the demo.', next_step: 'Ship the pass predictor',
    started_on: '2026-03-02', collaborators: ['Sam Example'], card_path: 'memory/projects/orbit.md', vault_ref: 'Orbit server login', discord_thread_id: '123456789012',
    repos: [{ url: 'https://github.com/example/orbit-tracker', role: 'main' }],
    locations: [{ host: 'dev box', path: '/srv/invented/orbit-tracker', note: 'main checkout' }, { host: 'laptop', path: '/Users/example/orbit' }],
    deployments: [{ host: 'docker host', url: 'https://orbit.example.test', port: 8081, container: 'orbit-web' }],
    commands: [{ label: 'test', command: 'npm test' }, { label: 'run', command: 'npm start' }],
    stack_notes: 'Node 20, SQLite', gotchas: 'The TLE feed rate limits at 10 per hour.', notes_md: '# Orbit notes\n\nRemember the zebra-cache invalidation bug.',
    tech: ['Node.js', 'SQLite'], categories: ['Web'], date_text: 'March 2026', page_md: '# Orbit Tracker\n\nThe **public** page text.\n\n- one\n- two\n', published: 1,
});
add({
    title: 'Lunar Notes', slug: 'lunar-notes', status: 'active', kind: 'tool', summary: 'A private note taker.', next_step: 'Fix the search index',
    locations: [{ host: 'dev box', path: '/srv/invented/lunar-notes' }], commands: [{ label: 'build', command: 'make build' }],
});
add({
    title: 'Comet Bot', slug: 'comet-bot', status: 'active', kind: 'bot', summary: 'Posts comet news.', next_step: 'Add the weekly digest',
    page_md: 'Line one\r\n\r\nLine two with CRLF\r\n', tech: ['Python'], published: 1, date_text: '2025',
});
add({ title: 'Nebula Sketches', slug: 'nebula-sketches', status: 'paused', kind: 'art', summary: 'Digital paintings, paused for the winter.', next_step: 'Pick the palette' });
add({ title: 'Quasar Game', slug: 'quasar-game', status: 'idea', kind: 'game', summary: 'A game idea.', notes_md: 'Maybe a roguelike with gravity.' });
add({ title: 'Pulsar Clock', slug: 'pulsar-clock', status: 'idea', kind: 'tool' });
add({ title: 'Meteor Archive', slug: 'meteor-archive', status: 'shipped', kind: 'research', summary: 'Finished study of meteor logs.', date_text: 'October 2024', page_md: '# Meteor Archive\n\nDone.', published: 1 });
add({ title: 'Old Probe', slug: 'old-probe', status: 'archived', kind: 'tool', summary: 'Retired.' });
for (let i = 1; i <= 40; i += 1) {
    add({
        title: `Imported sample ${String(i).padStart(2, '0')}`, slug: `imported-sample-${String(i).padStart(2, '0')}`, status: 'shipped', kind: i % 2 ? 'research' : 'ar-vr',
        summary: `Sample project number ${i} filed like the portfolio import does.`, date_text: String(2018 + (i % 8)), tech: ['Unity', 'C#'], categories: ['AR/VR'],
        page_md: i % 3 ? `# Sample ${i}\n\nText of page ${i}.` : null, published: 1,
    });
}
console.log('projects seeded', projects.list(c, { limit: 200 }).total);
db.close();
