process.env.HUB_DB_FILE = ':memory:';

// The projects agent tool. Every project in this file is invented.
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const projects = require('../services/projects');
const links = require('../services/links');
const search = require('../services/search');
const { DATA_NOTE } = require('../services/mcp/util');
const { seedMachines } = require('./fixtures/machines');
const app = require('../app');

const keys = {};
const make = (name, scopes) => { keys[name] = apiKeys.create(db.get(), { name, scopes: `${scopes}, overview:read, briefing:read, search:read` }).key; };

beforeAll(() => {
    make('reader', 'projects:read');
    make('editor', 'projects:read, projects:agent-write');
    make('edit-only', 'projects:agent-write');
    make('other', 'flights:read');
    const conn = db.get();
    seedMachines(conn, ['builder']);
    projects.create(conn, { title: 'Zorblax Console', status: 'active', summary: 'Console for zorblaxes', page_md: '# Zorblax\nthe page', locations: [{ host: 'builder', path: '/srv/zorblax' }],
        commands: [{ label: 'test', command: 'npm test' }], next_step: 'wire the dials' }, 'seed');
    projects.create(conn, { title: 'Published One', summary: 'live', status: 'shipped' }, 'seed');
    projects.update(conn, 'published-one', { published: 1 }, 'seed', { admin: true, file: '/none' });
});
afterAll(() => db.close());
afterEach(() => domains.setMcpMode(db.get(), 'projects', 'read', 'test'));

const rpc = (key, method, params = {}) => request(app).post('/hub/mcp')
    .set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
    .set('Authorization', `Bearer ${keys[key]}`).send({ jsonrpc: '2.0', id: 1, method, params });
const actionsOf = async (key) => {
    const t = (await rpc(key, 'tools/list').expect(200)).body.result.tools.find((x) => x.name === 'projects');
    return t ? [...t.inputSchema.properties.action.enum].sort() : null;
};
const call = async (key, args) => (await rpc(key, 'tools/call', { name: 'projects', arguments: args }).expect(200)).body.result;
const jsonOf = (r) => JSON.parse(r.content[0].text.replace(`${DATA_NOTE}\n`, ''));
const errOf = (r) => { expect(r.isError).toBe(true); return JSON.parse(r.content[0].text).error; };

test('read mode: list, get and locate for a read key; write adds add, edit and note only with agent-write', async () => {
    expect(await actionsOf('reader')).toEqual(['activity', 'categories', 'get', 'list', 'locate', 'log']);
    expect(await actionsOf('edit-only')).toBeNull();
    expect(await actionsOf('other')).toBeNull();
    expect(await actionsOf('editor')).toEqual(['activity', 'categories', 'get', 'list', 'locate', 'log']);
    domains.setMcpMode(db.get(), 'projects', 'write', 'test');
    expect(await actionsOf('editor')).toEqual(['activity', 'add', 'categories', 'edit', 'get', 'list', 'locate', 'log', 'note']);
    expect(await actionsOf('reader')).toEqual(['activity', 'categories', 'get', 'list', 'locate', 'log']);
    domains.setMcpMode(db.get(), 'projects', 'off', 'test');
    expect(await actionsOf('reader')).toBeNull();
});

test('no publish, delete or restore action exists, and the schema has no published field', async () => {
    domains.setMcpMode(db.get(), 'projects', 'write', 'test');
    const t = (await rpc('editor', 'tools/list').expect(200)).body.result.tools.find((x) => x.name === 'projects');
    expect(Object.keys(t.inputSchema.properties)).not.toContain('published');
    expect(Object.keys(t.inputSchema.properties)).not.toContain('public_id');
    expect(t.inputSchema.properties.action.enum.join(' ')).not.toMatch(/delete|remove|publish|restore/);
    const r = await rpc('editor', 'tools/call', { name: 'projects', arguments: { action: 'delete', slug: 'zorblax-console' } }).expect(200);
    expect(r.body.result.isError || r.body.error).toBeTruthy();
});

test('list and get: results carry the data note; the page only on request', async () => {
    const l = await call('reader', { action: 'list', q: 'dials' });
    expect(l.content[0].text.startsWith(DATA_NOTE)).toBe(true);
    expect(jsonOf(l)).toMatchObject({ count: 1, total: 1, projects: [{ slug: 'zorblax-console', status: 'active', has_page: true }] });
    expect(jsonOf(await call('reader', { action: 'list', is_published: 1 })).projects.map((p) => p.slug)).toEqual(['published-one']);
    const g = jsonOf(await call('reader', { action: 'get', slug: 'zorblax-console' }));
    expect(g).toMatchObject({ title: 'Zorblax Console', next_step: 'wire the dials', page_chars: 18, published: 0 });
    expect(g.page_md).toBeUndefined();
    expect(jsonOf(await call('reader', { action: 'get', slug: 'zorblax-console', include_page: true })).page_md).toBe('# Zorblax\nthe page');
    expect(errOf(await call('reader', { action: 'get', slug: 'nope' }))).toBe('not_found');
    expect(errOf(await call('reader', { action: 'get' }))).toBe('bad_request');
});

test('locate gives the location and the run commands', async () => {
    const r = jsonOf(await call('reader', { action: 'locate', q: '/srv/zorblax/lib/x.js' }));
    expect(r.projects[0]).toMatchObject({ slug: 'zorblax-console', locations: [{ host: 'builder', path: '/srv/zorblax' }], commands: [{ label: 'test', command: 'npm test' }] });
    expect(jsonOf(await call('reader', { action: 'locate', q: 'nothing-here' }))).toMatchObject({ count: 0 });
});

test('add, edit and note in write mode; agent rules hold', async () => {
    domains.setMcpMode(db.get(), 'projects', 'write', 'test');
    const added = jsonOf(await call('editor', { action: 'add', title: 'Cold Chain', status: 'idea', categories: ['Research'], summary: 'a draft', new_slug: 'cold-chain', repos: [{ url: 'https://github.com/atitkh/cold' }] }));
    expect(added).toMatchObject({ status: 'created', slug: 'cold-chain' });
    expect(jsonOf(await call('editor', { action: 'edit', slug: 'cold-chain', summary: 'second draft', next_step: 'write it', note: 'why' }))).toMatchObject({ status: 'updated', fields: ['summary', 'next_step'] });
    expect(jsonOf(await call('editor', { action: 'edit', slug: 'cold-chain', categories: null, tech: ['Python'] }))).toMatchObject({ status: 'updated', fields: ['tech', 'categories'] });
    expect(jsonOf(await call('editor', { action: 'note', slug: 'cold-chain', text: 'learned a thing' }))).toMatchObject({ status: 'logged', type: 'note' });
    expect(projects.getCard(db.get(), 'cold-chain', { includeNotes: true }).log[0]).toMatchObject({ text: 'learned a thing', type: 'note', actor: 'editor' });
    expect(projects.get(db.get(), 'cold-chain')).toMatchObject({ summary: 'second draft', notes_md: null, published: 0, repos: [{ host: 'github', owner: 'atitkh', name: 'cold' }] });
    // published: private fields and notes yes, public fields no
    expect(jsonOf(await call('editor', { action: 'edit', slug: 'published-one', next_step: 'maintain', status: 'active' })).status).toBe('updated');
    expect(errOf(await call('editor', { action: 'edit', slug: 'published-one', summary: 'rewrite' }))).toBe('published_locked');
    expect(errOf(await call('editor', { action: 'edit', slug: 'published-one', title: 'rewrite' }))).toBe('published_locked');
    expect(jsonOf(await call('editor', { action: 'note', slug: 'published-one', text: 'still fine' })).status).toBe('logged');
    // a secret-looking vault_ref is refused
    expect(errOf(await call('editor', { action: 'edit', slug: 'cold-chain', vault_ref: 'sk-live-abcdefghijklmnop' }))).toBe('secret_like');
    expect(errOf(await call('editor', { action: 'add' }))).toBe('bad_request');
});

test('a read-only key cannot write even in write mode', async () => {
    domains.setMcpMode(db.get(), 'projects', 'write', 'test');
    const r = await rpc('reader', 'tools/call', { name: 'projects', arguments: { action: 'add', title: 'Nope' } }).expect(200);
    expect(r.body.result.isError || r.body.error).toBeTruthy();
    expect(projects.list(db.get(), { q: 'nope' }).total).toBe(0);
});

test('hub_search finds a project by title when the key can read projects, and hides it otherwise', async () => {
    const found = jsonOf(await call('reader', { action: 'list' }));
    expect(found.total).toBeGreaterThan(0);
    const hit = async (key) => {
        const r = (await rpc(key, 'tools/call', { name: 'hub_search', arguments: { q: 'zorblax', mode: 'keyword' } }).expect(200)).body.result;
        return JSON.parse(r.content[0].text.replace(`${DATA_NOTE}\n`, '')).groups.map((g) => g.domain);
    };
    expect(await hit('reader')).toContain('projects');
    expect(await hit('other')).not.toContain('projects');
    expect(search.ADAPTERS.projects(db.get(), ['zorblax'], 5)[0]).toMatchObject({ id: 'zorblax-console' });
});

test('links and graph know projects by slug', () => {
    const conn = db.get();
    const r = links.add(conn, { from: { domain: 'projects', id: 'Zorblax-Console' }, to: { domain: 'projects', id: 'published-one' }, rel: 'related' }, 'test');
    expect(r.from).toBe('projects:zorblax-console');
    const graph = require('../services/graph');
    const g = graph.unlinked(conn, { domain: 'projects' });
    expect(g.counts.projects.total).toBeGreaterThan(0);
});

test('locate by a machine alias; an unknown host in add is refused with the valid names', async () => {
    const entities = require('../services/entities');
    require('../services/machines').create(db.get(), { kind: 'device', name: 'Rack Server', aliases: ['rack-1'] }, 'test');
    domains.setMcpMode(db.get(), 'projects', 'write', 'test');
    expect(jsonOf(await call('editor', { action: 'add', title: 'Rack Thing', new_slug: 'rack-thing', locations: [{ host: 'rack-1', path: '/srv/rack' }] })).status).toBe('created');
    expect(jsonOf(await call('reader', { action: 'locate', q: 'rack-1' })).projects[0]).toMatchObject({ slug: 'rack-thing', locations: [{ host: 'Rack Server' }] });
    const bad = await call('editor', { action: 'add', title: 'Typo', locations: [{ host: 'rakc-1', path: '/p' }] });
    expect(errOf(bad)).toBe('unknown_host');
    expect(JSON.stringify(bad)).toMatch(/Rack Server/);
});
