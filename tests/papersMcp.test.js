process.env.HUB_DB_FILE = ':memory:';

// The papers and paper_files agent tools on a temp Papers-Hub clone. Every paper here is invented.
const request = require('supertest');
const fs = require('fs');
const path = require('path');
const { makeHub } = require('./fixtures/papersRepo');
const hub = makeHub();
process.env.PAPERS_DIR = hub.dir;
process.env.PAPERS_REMOTE = hub.remote;
delete process.env.GITEA_ACCESS_TOKEN;

const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const papers = require('../services/papers');
const papersGit = require('../services/papersGit');
const oauth = require('../services/oauth');
const { DATA_NOTE } = require('../services/mcp/util');
const app = require('../app');

const keys = {};
const make = (name, scopes) => { keys[name] = apiKeys.create(db.get(), { name, scopes: `${scopes}, overview:read, briefing:read, search:read` }).key; };

beforeAll(() => {
    make('reader', 'papers:read');
    make('editor', 'papers:read, papers:agent-write');
    make('star', '*');
    make('write-only', 'papers:agent-write');
    make('other', 'flights:read');
    papers.create(db.get(), { title: 'Demo Paper', slug: 'demo', status: 'drafting', brief: 'A demo paper about demos.', deadline: '2099-01-01', tags: ['demo'] }, 'seed');
    papers.create(db.get(), { title: 'Other Paper', slug: 'other', status: 'idea' }, 'seed');
});
afterAll(async () => { await papersGit.idle(papersGit.config(db.get())); db.close(); hub.cleanup(); });
afterEach(() => domains.setMcpMode(db.get(), 'papers', 'read', 'test'));

const rpc = (key, method, params = {}) => request(app).post('/hub/mcp')
    .set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
    .set('Authorization', `Bearer ${keys[key]}`).send({ jsonrpc: '2.0', id: 1, method, params });
const toolsOf = async (key) => (await rpc(key, 'tools/list').expect(200)).body.result.tools;
const actionsOf = async (key, name) => { const t = (await toolsOf(key)).find((x) => x.name === name); return t ? [...t.inputSchema.properties.action.enum].sort() : null; };
const call = async (key, name, args) => (await rpc(key, 'tools/call', { name, arguments: args }).expect(200)).body.result;
const jsonOf = (r) => JSON.parse(r.content[0].text.replace(`${DATA_NOTE}\n`, ''));
const errOf = (r) => { expect(r.isError).toBe(true); return JSON.parse(r.content[0].text); };
const files = (args) => call('editor', 'paper_files', args);

describe('scopes and modes', () => {
    test('read key: papers and paper_files read actions; write needs agent-write AND write mode; no key without papers:read', async () => {
        expect(await actionsOf('reader', 'papers')).toEqual(['activity', 'get', 'get_context', 'list', 'locate', 'log', 'sync_status']);
        expect(await actionsOf('reader', 'paper_files')).toEqual(['changes', 'check', 'diff', 'history', 'read', 'search', 'status', 'tree', 'view']);
        expect(await actionsOf('editor', 'paper_files')).toEqual(['changes', 'check', 'diff', 'history', 'read', 'search', 'status', 'tree', 'view']);
        domains.setMcpMode(db.get(), 'papers', 'write', 'test');
        expect(await actionsOf('editor', 'papers')).toEqual(['activity', 'edit', 'get', 'get_context', 'list', 'locate', 'log', 'note', 'publish_now', 'sync', 'sync_status']);
        expect(await actionsOf('editor', 'paper_files')).toEqual(['changes', 'check', 'delete', 'diff', 'edit', 'history', 'move', 'read', 'restore', 'search', 'status', 'tree', 'upload_url', 'view', 'write']);
        expect(await actionsOf('reader', 'paper_files')).toEqual(['changes', 'check', 'diff', 'history', 'read', 'search', 'status', 'tree', 'view']);
        expect(await actionsOf('write-only', 'papers')).toBeNull();
        expect(await actionsOf('other', 'papers')).toBeNull();
        domains.setMcpMode(db.get(), 'papers', 'off', 'test');
        expect(await actionsOf('reader', 'papers')).toBeNull();
    });

    test('a "*" key does not reach papers (sensitive domain), papers:* does', async () => {
        expect(apiKeys.SENSITIVE_DOMAINS).toContain('papers');
        expect(await actionsOf('star', 'papers')).toBeNull();
        expect(await actionsOf('star', 'paper_files')).toBeNull();
        expect(apiKeys.hasScope(['*'], 'papers:read')).toBe(false);
        expect(apiKeys.hasScope(['papers:*'], 'papers:agent-write')).toBe(true);
        const names = (await toolsOf('star')).map((t) => t.name);
        expect(names).not.toContain('papers');
        const ov = await call('star', 'hub_overview', {}).catch(() => null);
        expect(JSON.stringify(ov)).not.toMatch(/"name": "papers"/);
    });

    test('hub_overview lists papers once (paper_files is secondary) and the record count', async () => {
        const r = await (await rpc('reader', 'tools/call', { name: 'hub_overview', arguments: {} })).body.result;
        const o = JSON.parse(r.content[0].text.replace(`${DATA_NOTE}\n`, ''));
        expect(o.domains.filter((d) => d.name === 'papers')).toHaveLength(1);
        expect(o.domains.find((d) => d.name === 'papers').records).toBe(2);
    });

    test('OAuth consent leaves papers unticked, offered once; writes unticked', () => {
        const c = oauth.choices(db.get());
        const reads = c.read.filter((x) => x.scope.startsWith('papers:'));
        expect(reads).toEqual([expect.objectContaining({ scope: 'papers:read', checked: false })]);
        expect(c.write.filter((x) => x.scope.startsWith('papers:'))).toEqual([expect.objectContaining({ scope: 'papers:agent-write', checked: false })]);
        expect(c.read.find((x) => x.scope === 'lifelog:read').checked).toBe(false);
        expect(c.read.find((x) => x.scope === 'projects:read').checked).toBe(true);
    });
});

describe('papers tool', () => {
    test('list, get, locate carry the data note', async () => {
        const l = await call('reader', 'papers', { action: 'list' });
        expect(l.content[0].text.startsWith(DATA_NOTE)).toBe(true);
        expect(jsonOf(l)).toMatchObject({ count: 2, papers: [{ slug: 'demo' }, { slug: 'other' }] });
        expect(jsonOf(await call('reader', 'papers', { action: 'get', slug: 'demo' }))).toMatchObject({ brief: 'A demo paper about demos.', status: 'drafting', log_total: 0 });
        expect(jsonOf(await call('reader', 'papers', { action: 'locate', q: 'demo' })).matches[0].slug).toBe('demo');
        expect(errOf(await call('reader', 'papers', { action: 'get', slug: 'nope' })).error).toBe('not_found');
    });

    test('get_context: card, instructions, outline, claims, workflow, sync health; capped', async () => {
        const c = jsonOf(await call('reader', 'papers', { action: 'get_context', slug: 'demo' }));
        expect(c.brief).toMatch(/demo paper/);
        expect(c.files.instructions.content).toMatch(/studies demos/);
        expect(c.files.outline.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(c.files.claims.content).toMatch(/# Claims/);
        expect(c.workflow).toMatch(/expected_sha256/);
        expect(c.sync).toMatchObject({ state: 'ok', branch: 'main' });
        expect(c.open_items).toEqual([]);
        const big = path.join(hub.repo, 'papers/other/context/INSTRUCTIONS.md');
        fs.mkdirSync(path.dirname(big), { recursive: true });
        fs.writeFileSync(big, 'x'.repeat(60 * 1024));
        const o = jsonOf(await call('reader', 'papers', { action: 'get_context', slug: 'other' }));
        expect(o.files.instructions.truncated).toBe(true);
        expect(o.files.instructions.note).toMatch(/Cut at/);
        expect(Buffer.byteLength(o.files.instructions.content)).toBeLessThanOrEqual(40 * 1024);
        fs.rmSync(big);
    });

    test('edit and note need write mode; facts change, log appends; overleaf and delete are not offered', async () => {
        domains.setMcpMode(db.get(), 'papers', 'write', 'test');
        const t = (await toolsOf('editor')).find((x) => x.name === 'papers');
        expect(Object.keys(t.inputSchema.properties)).not.toContain('overleaf');
        expect(t.inputSchema.properties.action.enum.join(' ')).not.toMatch(/delete|remove|create|restore/);
        expect(jsonOf(await call('editor', 'papers', { action: 'edit', slug: 'demo', next_step: 'Write section 2', venue: 'CHI 2099' }))).toMatchObject({ status: 'updated', fields: ['venue', 'next_step'] });
        expect(jsonOf(await call('editor', 'papers', { action: 'note', slug: 'demo', text: 'Decided on a user study', type: 'decision' }))).toMatchObject({ status: 'logged', type: 'decision' });
        const log = jsonOf(await call('reader', 'papers', { action: 'log', slug: 'demo' }));
        expect(log.entries[0]).toMatchObject({ text: 'Decided on a user study', actor: 'editor' });
        expect(papers.history(db.get(), 'demo')[0].actor).toBe('editor');
        const c = jsonOf(await call('reader', 'papers', { action: 'get_context', slug: 'demo' }));
        expect(c.open_items).toEqual([{ kind: 'next_step', text: 'Write section 2' }]);
        const bogus = await call('editor', 'papers', { action: 'edit', slug: 'demo', status: 'bogus' });
        expect(bogus.isError).toBe(true); // refused by the tool schema (status is an enum)
    });
});

describe('paper_files tool', () => {
    test('tree, read, search, check, status (read mode)', async () => {
        const tree = jsonOf(await call('reader', 'paper_files', { action: 'tree', paper: 'demo' }));
        expect(tree.files.map((f) => f.path)).toContain('paper/main.tex');
        const read = jsonOf(await call('reader', 'paper_files', { action: 'read', paper: 'demo', path: 'paper/main.tex' }));
        expect(read.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(read.content).toMatch(/intro/);
        expect(jsonOf(await call('reader', 'paper_files', { action: 'read', paper: 'demo', path: 'paper/fig.png' }))).toMatchObject({ kind: 'binary', content: null });
        const s = jsonOf(await call('reader', 'paper_files', { action: 'search', query: 'text' }));
        expect(s.results.map((r) => r.paper)).toContain('other');
        const ck = jsonOf(await call('reader', 'paper_files', { action: 'check', paper: 'demo' }));
        expect(ck.ok).toBe(true);
        expect(ck.unused_bib_entries.map((x) => x.key)).toEqual(['unused2019']);
        expect(jsonOf(await call('reader', 'paper_files', { action: 'status' }))).toMatchObject({ repo_present: true, branch: 'main' });
        expect(errOf(await call('reader', 'paper_files', { action: 'read', paper: 'demo', path: '../other/paper/main.tex' })).error).toBe('bad_path');
        expect(errOf(await call('reader', 'paper_files', { action: 'read', paper: 'ghost', path: 'x' })).error).toBe('not_found');
        expect(jsonOf(await call('reader', 'paper_files', { action: 'tree', paper: '_shared' })).files[0].path).toBe('phrases.md');
    });

    test('writes: edit with hash, mismatch refused with a clear message, candidates on no_match, commit by the key', async () => {
        domains.setMcpMode(db.get(), 'papers', 'write', 'test');
        const r = jsonOf(await files({ action: 'read', paper: 'demo', path: 'paper/main.tex' }));
        const e = jsonOf(await files({ action: 'edit', paper: 'demo', path: 'paper/main.tex', expected_sha256: r.sha256, replacements: [{ old: 'Hello world', new: 'Greetings' }], message: 'Rephrase' }));
        expect(e).toMatchObject({ status: 'edited' });
        expect(hub.git('log', '-1', '--format=%an|%ae|%s').trim()).toBe('editor|editor@papers.hub.invalid|Rephrase');
        const stale = errOf(await files({ action: 'edit', paper: 'demo', path: 'paper/main.tex', expected_sha256: r.sha256, replacements: [{ old: 'Greetings', new: 'x' }] }));
        expect(stale.error).toBe('file_changed');
        expect(stale.message).toMatch(/read it again/);
        const miss = errOf(await files({ action: 'edit', paper: 'demo', path: 'paper/main.tex', expected_sha256: e.sha256, replacements: [{ old: 'Second lime about citations', new: 'x' }] }));
        expect(miss.error).toBe('no_match');
        expect(miss.message).toMatch(/Second line about citations/);
        const w = jsonOf(await files({ action: 'write', paper: 'demo', path: 'context/docs/notes/idea.md', content: 'an idea\n', create: true }));
        expect(w.status).toBe('created');
        const h = jsonOf(await files({ action: 'history', paper: 'demo', path: 'paper/main.tex' }));
        expect(h.commits[0]).toMatchObject({ author: 'editor', subject: 'Rephrase' });
        expect(jsonOf(await files({ action: 'diff', paper: 'demo', path: 'paper/main.tex' })).diff).toMatch(/\+Greetings/);
        expect(errOf(await files({ action: 'delete', paper: 'demo', path: 'context/docs/notes/idea.md' })).error).toBe('confirm_required');
        expect(jsonOf(await files({ action: 'delete', paper: 'demo', path: 'context/docs/notes/idea.md', confirm: true })).status).toBe('deleted');
    });

    test('a reader cannot write even if it sends the action; the audit row has no paths or content', async () => {
        domains.setMcpMode(db.get(), 'papers', 'write', 'test');
        const before = hub.git('rev-list', '--count', 'HEAD');
        const r = await rpc('reader', 'tools/call', { name: 'paper_files', arguments: { action: 'write', paper: 'demo', path: 'paper/z.tex', content: 'SECRETTEXT', create: true } }).expect(200);
        expect(r.body.result.isError || r.body.error).toBeTruthy();
        expect(hub.git('rev-list', '--count', 'HEAD')).toBe(before);
        const rows = db.get().prepare("SELECT detail FROM audit_log WHERE action = 'mcp_call'").all().map((x) => x.detail).join('\n');
        expect(rows).not.toMatch(/SECRETTEXT|main\.tex|Greetings/);
        expect(rows).toMatch(/paper_files/);
    });

    test('a diverged remote shows as a warning on reads and edits still work', async () => {
        hub.commit('papers/demo/context/docs/remote.md', 'remote\n');
        await papersGit.sync(papersGit.config(db.get()));
        const t = jsonOf(await call('reader', 'paper_files', { action: 'tree', paper: 'demo' }));
        expect(t.warnings[0]).toMatch(/diverged/);
        expect(t.files.map((f) => f.path)).not.toContain('context/docs/remote.md');
        domains.setMcpMode(db.get(), 'papers', 'write', 'test');
        const r = jsonOf(await files({ action: 'read', paper: 'demo', path: 'context/outline.md' }));
        expect(jsonOf(await files({ action: 'edit', paper: 'demo', path: 'context/outline.md', expected_sha256: r.sha256, replacements: [{ old: '1. Intro', new: '1. Opening' }] })).status).toBe('edited');
        expect(jsonOf(await call('reader', 'paper_files', { action: 'status' }))).toMatchObject({ state: 'needs_merge' });
    });

    test('no clone and no token: the tools say so quietly, nothing throws', async () => {
        const keep = process.env.PAPERS_DIR;
        const keepRemote = process.env.PAPERS_REMOTE;
        const keepToken = process.env.GITEA_ACCESS_TOKEN;
        process.env.PAPERS_DIR = path.join(hub.root, 'missing');
        delete process.env.PAPERS_REMOTE;
        delete process.env.GITEA_ACCESS_TOKEN; // a .env in the sandbox may carry the real one: never let a test see it
        try {
            expect(errOf(await call('reader', 'paper_files', { action: 'tree', paper: 'demo' })).error).toBe('no_repo');
            expect(jsonOf(await call('reader', 'paper_files', { action: 'status' }))).toMatchObject({ configured: false, repo_present: false, state: 'idle' });
            const c = jsonOf(await call('reader', 'papers', { action: 'get_context', slug: 'demo' }));
            expect(c.brief).toMatch(/demo/);
            expect(c.files.note).toMatch(/not set up/);
        } finally {
            process.env.PAPERS_DIR = keep; process.env.PAPERS_REMOTE = keepRemote;
            if (keepToken !== undefined) process.env.GITEA_ACCESS_TOKEN = keepToken;
        }
    });
});

describe('/hub/papers REST', () => {
    const get = (key, url) => request(app).get(url).set('Authorization', `Bearer ${keys[key]}`);
    test('read with papers:read; a "*" key is refused; api-write needs its scope; no delete', async () => {
        expect((await get('reader', '/hub/papers').expect(200)).body.total).toBe(2);
        expect((await get('reader', '/hub/papers/demo').expect(200)).body).toMatchObject({ slug: 'demo' });
        expect((await get('reader', '/hub/papers/status').expect(200)).body.repo_present).toBe(true);
        await get('star', '/hub/papers').expect(403);
        await request(app).patch('/hub/papers/demo').set('Authorization', `Bearer ${keys.reader}`).send({ venue: 'x' }).expect(403);
        make('rest-writer', 'papers:read, papers:api-write');
        const p = await request(app).patch('/hub/papers/demo').set('Authorization', `Bearer ${keys['rest-writer']}`).send({ venue: 'REST Venue' }).expect(200);
        expect(p.body).toMatchObject({ status: 'updated', fields: ['venue'] });
        await request(app).patch('/hub/papers/demo').set('Authorization', `Bearer ${keys['rest-writer']}`).send({ overleaf: { project_id: 'abcdef123456' } }).expect(403);
        await request(app).delete('/hub/papers/demo').set('Authorization', `Bearer ${keys['rest-writer']}`).expect(404);
        const row = db.get().prepare("SELECT detail FROM audit_log WHERE action = 'paper_updated'").get();
        expect(row.detail).not.toMatch(/REST Venue/);
        const c = await request(app).post('/hub/papers').set('Authorization', `Bearer ${keys['rest-writer']}`).send({ title: 'Brand New' }).expect(201);
        expect(c.body.slug).toBe('brand-new');
    });
});

describe('briefing, search, links', () => {
    test('a deadline within 30 days is a briefing item with a stable id; later ones are quiet', () => {
        const briefing = require('../services/briefing');
        const c = db.get();
        papers.create(c, { title: 'Soon Paper', slug: 'soon', status: 'drafting', deadline: '2030-01-10' }, 'seed');
        papers.create(c, { title: 'Far Paper', slug: 'far', status: 'drafting', deadline: '2030-06-10' }, 'seed');
        papers.create(c, { title: 'Done Paper', slug: 'done', status: 'submitted', deadline: '2030-01-12' }, 'seed');
        const out = briefing.collect(c, { now: new Date('2030-01-01T12:00:00Z'), days: 30, domains: ['papers'], visibleDomains: ['papers'] });
        const all = [...out.attention, ...out.upcoming];
        expect(all.map((i) => i.id)).toEqual(['papers:soon:deadline-2030-01-10']);
        expect(all[0]).toMatchObject({ severity: 'attention', ref: { domain: 'papers', id: 'soon' } });
        expect(all[0].text).toBe('Soon Paper: deadline in 9 days (2030-01-10)');
    });

    test('search finds a paper by brief once (entity folded in) and not for a key without papers', async () => {
        const search = require('../services/search');
        const r = search.search(db.get(), 'demos');
        const g = r.groups.find((x) => x.domain === 'papers');
        expect(g.results[0]).toMatchObject({ id: 'demo', kind: 'drafting' });
        expect(r.groups.find((x) => x.domain === 'entities')).toBeUndefined();
        const hidden = search.search(db.get(), 'demos', { visible: ['projects'] });
        expect(hidden.groups.find((x) => x.domain === 'papers')).toBeUndefined();
    });

    test('links reach a paper by slug; a [[wikilink]] to its title links the record (no mirror entity)', () => {
        const links = require('../services/links');
        const graph = require('../services/graph');
        const demo = papers.get(db.get(), 'demo');
        expect(links.DESCRIBE.papers(db.get(), 'demo')).toMatchObject({ id: 'demo', title: 'Demo Paper' });
        const n = require('../services/notes').create(db.get(), { title: 'Mention', body: `About [[${demo.title}]]` }, 't');
        expect(n).toBeTruthy();
        const nb = graph.neighborhood(db.get(), { domain: 'papers', id: 'demo', depth: 1 });
        expect(nb.nodes.map((x) => x.key || x.id)).toEqual(expect.arrayContaining(['papers:demo']));
        expect(nb.nodes.some((x) => /Mention/.test(x.title))).toBe(true);
        expect(graph.unlinked(db.get()).counts.papers).toBeDefined();
    });
});

describe('view: an agent looks at an image', () => {
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    const put = (rel, buf) => { const f = require('path').join(hub.repo, 'papers/demo', rel); require('fs').mkdirSync(require('path').dirname(f), { recursive: true }); require('fs').writeFileSync(f, buf); };
    const view = (path) => call('reader', 'paper_files', { action: 'view', paper: 'demo', path });
    test('returns the image block with its size and hash, from paper/ and context/docs', async () => {
        put('paper/figs/a.png', PNG); put('context/docs/b.png', PNG);
        for (const path of ['paper/figs/a.png', 'context/docs/b.png']) {
            const r = await view(path);
            expect(r.isError).toBeUndefined();
            expect(r.content).toHaveLength(2);
            expect(JSON.parse(r.content[0].text)).toMatchObject({ paper: 'demo', path, size: PNG.length, mime: 'image/png' });
            expect(r.content[1]).toEqual({ type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' });
        }
    });
    test('refuses non-images, fake images, oversize files and paths outside the paper', async () => {
        put('context/docs/n.txt', Buffer.from('hello')); put('context/docs/fake.png', Buffer.from('this is not a png at all, just text')); put('context/docs/big.png', Buffer.alloc(4 * 1024 * 1024 + 1, 1));
        expect(errOf(await view('context/docs/n.txt')).error).toBe('not_an_image');
        expect(errOf(await view('context/docs/fake.png')).error).toBe('not_an_image');
        expect(errOf(await view('context/docs/big.png')).error).toBe('too_large');
        expect(errOf(await view('../other/paper/x.png')).error).toBeTruthy();
        expect(errOf(await view('context/docs/missing.png')).error).toBeTruthy();
    });
    test('read of an image points to view', async () => {
        put('context/docs/c.png', PNG);
        expect(jsonOf(await call('reader', 'paper_files', { action: 'read', paper: 'demo', path: 'context/docs/c.png' })).note).toContain('view');
    });
});

describe('activity: an agent reads what happened to a paper', () => {
    test('returns the merged feed for a read key; unknown paper and missing slug are errors', async () => {
        papers.logAdd(db.get(), 'demo', { type: 'decision', text: 'Feed check.' }, 'tester');
        const r = jsonOf(await call('reader', 'papers', { action: 'activity', slug: 'demo', limit: 5 }));
        expect(r.slug).toBe('demo');
        expect(r.entries.length).toBeGreaterThan(0);
        expect(r.entries.length).toBeLessThanOrEqual(5);
        expect(r.entries.find((e) => e.kind === 'log' && e.text === 'Feed check.')).toMatchObject({ actor: 'tester', type: 'decision' });
        expect(errOf(await call('reader', 'papers', { action: 'activity', slug: 'nope' })).error).toBeTruthy();
        expect(errOf(await call('reader', 'papers', { action: 'activity' })).error).toBe('bad_request');
    });
});
