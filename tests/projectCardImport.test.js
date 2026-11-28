// scripts/project-card-import.js: the dashboard side of the card converter, run as a child process on a temporary database file.
// Every project here is invented.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'project-card-import.js');
let dir;
let file;
const sha = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
const run = (req) => {
    const r = spawnSync('node', [SCRIPT, '--db', file], { input: JSON.stringify(req), encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } });
    return { status: r.status, out: JSON.parse(r.stdout.trim().split('\n').pop()) };
};

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-import-'));
    file = path.join(dir, 'hub.db');
    const db = require('../db');
    const projects = require('../services/projects');
    const c = db.open(file);
    projects.create(c, { title: 'Card One', slug: 'card-one', status: 'idea', discord_thread_id: '1500000000000000009' }, 'seed');
    c.close();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const entries = [
    { at: '2026-03-01T18:00:00.000Z', type: 'decision', text: '- 2026-03-01 decided x' },
    { at: '2026-03-02T18:00:00.000Z', type: 'note', text: '- 2026-03-02 two\n  lines' },
];

test('resolve finds a project by thread id, then by slug, and says when there is none', () => {
    expect(run({ op: 'resolve', thread_id: '1500000000000000009', slugs: ['other'] }).out).toMatchObject({ slug: 'card-one', via: 'thread_id', project: { status: 'idea', notes_len: 0, log_total: 0 } });
    expect(run({ op: 'resolve', thread_id: '123456789', slugs: ['card-one'] }).out).toMatchObject({ slug: 'card-one', via: 'slug' });
    expect(run({ op: 'resolve', slugs: ['nope'] }).out).toEqual({ slug: null });
});

test('a dry run reports the real counts and the read-back text but writes nothing', () => {
    const r = run({ op: 'import', slug: 'card-one', entries, fields: { notes_md: 'standing', brief: 'short' }, dry: true }).out;
    expect(r).toMatchObject({ added: 2, kept: 0, dry: true, fields: ['notes_md', 'brief'] });
    expect(r.texts).toEqual(entries.map((e) => e.text));
    expect(run({ op: 'resolve', slugs: ['card-one'] }).out.project).toMatchObject({ log_total: 0, notes_len: 0, brief_len: 0 });
});

test('apply writes once, verbatim; a second apply adds nothing and keeps the same text', () => {
    const a = run({ op: 'import', slug: 'card-one', entries, fields: { notes_md: 'standing', brief: 'short' }, actor: 'conv' }).out;
    expect(a).toMatchObject({ added: 2, kept: 0, dry: false });
    expect(sha(a.texts.join('\n'))).toBe(sha(entries.map((e) => e.text).join('\n')));
    const b = run({ op: 'import', slug: 'card-one', entries, fields: { notes_md: 'standing', brief: 'short' } }).out;
    expect(b).toMatchObject({ added: 0, kept: 2, fields: [] });
    expect(run({ op: 'resolve', slugs: ['card-one'] }).out.project).toMatchObject({ log_total: 2, notes_len: 8, brief_len: 5 });
});

test('refuses fields that are not private card fields, an unknown project and an over-long brief', () => {
    expect(run({ op: 'import', slug: 'card-one', entries: [], fields: { title: 'x' } })).toMatchObject({ status: 1, out: { error: 'bad_field' } });
    expect(run({ op: 'import', slug: 'nope', entries: [] }).out.error).toBe('not_found');
    expect(run({ op: 'import', slug: 'card-one', entries: [], fields: { brief: 'x'.repeat(1501) } }).out.error).toBe('brief_too_long');
    expect(run({ op: 'bogus' }).status).toBe(1);
});
