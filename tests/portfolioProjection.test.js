// The public portfolio generated from the projects domain. Two parts:
//   1. Golden: right after the import (every project published) every public portfolio answer is byte-for-byte what the
//      file-based routes answered before (atit.json, /atit/full, md pages and the assets).
//   2. Leaks: an unpublished project, with private fields full of canaries, shows nowhere public or portfolio-scoped; once
//      published only its public fields show. The canary project is invented; the real file is only read.
const KEY = 'g'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const projects = require('../services/projects');
const links = require('../services/links');
const embeddings = require('../services/embeddings');
const projection = require('../services/portfolioProjection');
const { importPortfolio } = require('../services/projectsImport');
const publicationService = require('../routes/portfolio/publicationService');
const { DATA_NOTE } = require('../services/mcp/util');
const { seedMachines } = require('./fixtures/machines');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
const DIR = path.join(__dirname, '..', 'routes', 'portfolio', 'atit');
const FILE = path.join(DIR, 'atit.json');
const RAW = fs.readFileSync(FILE, 'utf8');
const TODAY = JSON.parse(RAW); // the copy of today's file every golden check compares with

// ORCID is not called: two invented publications, one with the doi of a file entry (de-duped) and one without.
const ownDoi = TODAY.portfolio.find((e) => e.doi).doi;
const PUBS = [
    { title: 'Invented paper with an own entry', metadata: { doi: ownDoi }, projectLink: [] },
    { title: 'Invented generated paper', metadata: { doi: '10.0000/invented.1' }, projectLink: [] },
];
// What /atit/full answered before this change, rebuilt from the copy with the old route's code.
function oldFull(file, pubs) {
    let maxId = Math.max(...file.portfolio.map((p) => p.id || 0));
    const ownDois = new Set(file.portfolio.map((p) => p.doi && String(p.doi).toLowerCase()).filter(Boolean));
    const generated = pubs.filter((pub) => !ownDois.has(String(pub.metadata && pub.metadata.doi).toLowerCase()));
    const enhanced = generated.map((pub) => { maxId++; return { id: maxId, image: 'https://i.imgur.com/cyFcMd7.jpeg', video: '', ...pub }; });
    return { ...file, portfolio: [...file.portfolio, ...enhanced] };
}

// Every asset URL the site can ask for: each md id, each png/gif/pdf on disk (subfolders too), the demo folder.
function filesIn(folder, ext) {
    const out = [];
    const walk = (d, pre) => fs.readdirSync(d, { withFileTypes: true }).forEach((f) => (f.isDirectory() ? walk(path.join(d, f.name), `${pre}${f.name}/`)
        : f.name.endsWith(ext) && out.push(pre + f.name.slice(0, -ext.length))));
    walk(path.join(DIR, folder), '');
    return out;
}
const ASSET_URLS = [
    ...TODAY.portfolio.map((e) => `/portfolio/atit/md?id=${e.id}`),
    ...filesIn('img', '.png').map((n) => `/portfolio/atit/img?id=${n}`),
    ...filesIn('img', '.gif').map((n) => `/portfolio/atit/gif?id=${n}`),
    ...filesIn('pdf', '.pdf').map((n) => `/portfolio/atit/pdf?id=${n}`),
    ...fs.readdirSync(path.join(DIR, 'demo')).map((n) => `/portfolio/atit/demo/${n}/`),
];
const fetchAll = async (urls) => {
    const out = {};
    for (const u of urls) {
        const r = await request(app).get(u).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
        out[u] = { status: r.status, body: r.body.toString('base64'), type: r.headers['content-type'], cors: r.headers['access-control-allow-origin'] || null };
    }
    return out;
};

// The one intended difference: md?id=<id> of a project without a page was a 500 (no file), it is now a 404 ("no page").
// The site never asks for it (such entries have no "more"). Same body ("Error").
const asToday = (assets, projectIds) => {
    const out = JSON.parse(JSON.stringify(assets));
    for (const pid of projectIds) {
        const u = `/portfolio/atit/md?id=${pid}`;
        if (out[u] && out[u].status === 500 && !fs.existsSync(path.join(DIR, 'md', `${pid}.md`))) out[u].status = 404;
    }
    return out;
};
const projectIds = () => projects.list(db.get(), { limit: 200 }).projects.map((p) => p.public_id).filter((x) => x != null);

const keys = {};
const make = (name, scopes) => { keys[name] = apiKeys.create(db.get(), { name, scopes }).key; };
let agent;
let before; // the answers before any project exists (= the file-based routes)

beforeAll(async () => {
    jest.spyOn(publicationService, 'getPublications').mockImplementation(async () => PUBS.map((p) => ({ ...p })));
    jest.spyOn(publicationService, 'getCacheStatus').mockImplementation(() => ({ cached: false }));
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
    make('portfolio-only', 'portfolio:read, links:read, search:read, overview:read');
    seedMachines(db.get(), ['canaryhost-feldspar']);
    before = {
        atit: (await request(app).get('/portfolio/atit').expect(200)).text,
        full: (await request(app).get('/portfolio/atit/full').expect(200)).text,
        assets: await fetchAll(ASSET_URLS),
    };
});
afterAll(() => { jest.restoreAllMocks(); db.close(); });

const rpc = (key, method, params = {}) => request(app).post('/hub/mcp')
    .set('Accept', 'application/json, text/event-stream').set('Content-Type', 'application/json')
    .set('Authorization', `Bearer ${keys[key]}`).send({ jsonrpc: '2.0', id: 1, method, params });
const tool = async (name, args) => {
    const r = (await rpc('portfolio-only', 'tools/call', { name, arguments: args }).expect(200)).body.result;
    return r.content.map((c) => c.text.replace(`${DATA_NOTE}\n`, '')).join('\n');
};
const slugOf = (publicId) => projects.list(db.get(), { limit: 200 }).projects.find((p) => p.public_id === publicId).slug;
const publish = (slug, on) => agent.patch(`/admin/api/projects/${slug}`).set(H).send({ published: on ? 1 : 0 }).expect(200);

describe('golden: the generated portfolio is today\'s', () => {
    test('before the import (no projects) the answers are the file\'s', () => {
        expect(before.atit).toBe(JSON.stringify(TODAY));
        expect(before.full).toBe(JSON.stringify(oldFull(TODAY, PUBS)));
        for (const e of TODAY.portfolio) {
            const md = path.join(DIR, 'md', `${e.id}.md`);
            const a = before.assets[`/portfolio/atit/md?id=${e.id}`];
            if (fs.existsSync(md)) expect(Buffer.from(a.body, 'base64').equals(fs.readFileSync(md))).toBe(true);
        }
    });

    test('after the import, every project published: /atit, /atit/full and every asset answer exactly as before', async () => {
        const r = importPortfolio(db.get(), { file: FILE, actor: 'test' });
        expect(r.imported).toBeGreaterThan(40);
        expect(projects.list(db.get(), { limit: 200 }).projects.every((p) => p.published === 1)).toBe(true);
        const atit = await request(app).get('/portfolio/atit').expect(200);
        expect(atit.body).toEqual(TODAY);
        expect(atit.text).toBe(JSON.stringify(TODAY)); // key order and value types (int dates) included
        expect(atit.text).toBe(before.atit);
        // The projects really come from the db now: the file's project entries are not what is served.
        const built = projection.build(db.get());
        expect(built.owned.size).toBe(r.imported);
        const full = await request(app).get('/portfolio/atit/full').expect(200);
        expect(full.text).toBe(JSON.stringify(oldFull(TODAY, PUBS)));
        expect(await fetchAll(ASSET_URLS)).toEqual(asToday(before.assets, projectIds()));
        expect(publicationService.getPublications).toHaveBeenCalled();
    });

    test('an edit of a published project shows on the next request (no stale copy)', async () => {
        const slug = slugOf(3);
        projects.update(db.get(), slug, { summary: 'edited in the db' }, 'admin', { admin: true });
        const e = (await request(app).get('/portfolio/atit').expect(200)).body.portfolio.find((x) => x.id === 3);
        expect(e.description).toBe('edited in the db');
        expect(Object.keys(e)).toEqual(Object.keys(TODAY.portfolio.find((x) => x.id === 3)));
        projects.update(db.get(), slug, { summary: TODAY.portfolio.find((x) => x.id === 3).description }, 'admin', { admin: true });
        expect((await request(app).get('/portfolio/atit').expect(200)).text).toBe(before.atit);
    });

    test('the db cannot be read: the file is served exactly as it is', async () => {
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        projection.useDb(() => { throw new Error('database is locked'); });
        try {
            expect((await request(app).get('/portfolio/atit').expect(200)).text).toBe(JSON.stringify(TODAY));
            expect((await request(app).get('/portfolio/atit/full').expect(200)).text).toBe(JSON.stringify(oldFull(TODAY, PUBS)));
            expect((await request(app).get('/portfolio/atit/img?id=dataecho').expect(200)).headers['access-control-allow-origin']).toBe('*');
            expect(spy).toHaveBeenCalledWith(expect.stringContaining('Portfolio projection failed'));
        } finally {
            projection.useDb(() => db.get());
            spy.mockRestore();
        }
        // A broken projects table (a throw inside the projection) falls back too.
        const conn = db.get();
        const broken = { prepare: () => { throw new Error('no such table: projects'); } };
        const err = jest.spyOn(console, 'error').mockImplementation(() => {});
        expect(JSON.stringify(projection.atit(broken))).toBe(JSON.stringify(TODAY));
        err.mockRestore();
        expect(JSON.stringify(projection.atit(conn))).toBe(JSON.stringify(TODAY));
    });
});

describe('asset gating by ownership', () => {
    test('unpublishing a real project hides its entry, its page and the assets only it points at; publishing brings them back', async () => {
        const slug = slugOf(59); // VorteX Axis: image gif vortex-axis, page with the state gifs and the demo
        await publish(slug, false);
        const atit = (await request(app).get('/portfolio/atit').expect(200)).body;
        expect(atit.portfolio.map((e) => e.id)).not.toContain(59);
        expect(atit.portfolio.length).toBe(TODAY.portfolio.length - 1);
        await request(app).get('/portfolio/atit/md?id=59').expect(404);
        await request(app).get('/portfolio/atit/md?id=./59').expect(404); // spelled another way, same file
        for (const g of ['vortex-axis', 'vortex-axis-idle', 'vortex-axis-states', './vortex-axis-thinking']) await request(app).get(`/portfolio/atit/gif?id=${g}`).expect(404);
        await request(app).get('/portfolio/atit/demo/axis/').expect(404);
        await request(app).get('/portfolio/atit/demo/./axis/index.html').expect(404);
        await request(app).get('/portfolio/atit/demo/%61xis/').expect(404);
        // Not pointed at by 59: unchanged.
        await request(app).get('/portfolio/atit/img?id=vortex-axis').expect(200);
        await request(app).get('/portfolio/atit/img?id=dataecho').expect(200);
        // The path guards are still there.
        await request(app).get('/portfolio/atit/md?id=../atit').expect(400);
        await request(app).get('/portfolio/atit/gif?id=../../x').expect(400);
        await publish(slug, true);
        expect((await request(app).get('/portfolio/atit').expect(200)).text).toBe(before.atit);
        expect(await fetchAll(ASSET_URLS)).toEqual(asToday(before.assets, projectIds()));
    });

    test('an asset shared with a published project or a highlight stays; one owned by no project behaves as today', async () => {
        const slug = slugOf(60); // DataEcho: img dataecho, page pointing at the paper pdfs/images and the expo poster (also on another published project here)
        const page59 = db.get().prepare('SELECT page_md FROM projects WHERE public_id = 59').get().page_md;
        const setPage = (t) => db.get().prepare('UPDATE projects SET page_md = ? WHERE public_id = 59').run(t);
        setPage(`${page59}\n[poster](https://api.atitkharel.com.np/portfolio/atit/pdf?id=2025_expo_poster)`);
        await publish(slug, false);
        await request(app).get('/portfolio/atit/img?id=dataecho').expect(404);
        await request(app).get('/portfolio/atit/img?id=10.1109/vrw70859.2026.00057').expect(404);
        await request(app).get('/portfolio/atit/pdf?id=10.1109/vrw66409.2025.00028').expect(404);
        await request(app).get('/portfolio/atit/md?id=60').expect(404);
        expect((await request(app).get('/portfolio/atit/pdf?id=2025_expo_poster').expect(200)).headers['content-type']).toMatch(/pdf/); // project 59 too
        await request(app).get('/portfolio/atit/pdf?id=10.1109/vrw70859.2026.00159').expect(200); // nobody points at it
        await request(app).get('/portfolio/atit/img?id=no-such-image').expect(500); // today's answer for a missing file
        // /atit/full: the entry is gone, so its paper is no longer de-duped (an ORCID card, ORCID's own data).
        const full = (await request(app).get('/portfolio/atit/full').expect(200)).body;
        const title60 = TODAY.portfolio.find((e) => e.id === 60).title;
        expect(full.portfolio.filter((e) => e.title === title60)).toEqual([]);
        setPage(page59);
        await publish(slug, true);
        expect(await fetchAll(ASSET_URLS)).toEqual(asToday(before.assets, projectIds()));
    });
});

describe('leaks: an unpublished project shows nowhere public', () => {
    const PUBLIC = ['Quillfeather Relay', 'canary-summary-basalt', 'canary-page-obsidian', 'canary-tech-pumice', 'canary-img-tuff', 'canary-link-scoria'];
    const PRIVATE = ['canaryhost-feldspar', 'canary-path-gneiss', '10.77.88.99', 'canary-container-schist', 'canary-cmd-marble', 'canary-notes-quartz',
        'canary-gotcha-slate', 'canary-vault-mica', 'canary-next-shale', 'canary-stack-chert', 'canary-collab-flint'];
    const canary = {
        title: 'Quillfeather Relay', summary: 'canary-summary-basalt words', page_md: '# Relay\n\ncanary-page-obsidian text\n', tech: ['canary-tech-pumice'], categories: ['Webapp'],
        date_text: '2026', image: 'https://api.atitkharel.com.np/portfolio/atit/img?id=canary-img-tuff', links: ['https://example.com/canary-link-scoria'], status: 'active',
        locations: [{ host: 'canaryhost-feldspar', path: '/home/voltex/canary-path-gneiss', note: 'here' }],
        deployments: [{ host: 'canaryhost-feldspar', url: 'http://10.77.88.99:8123', port: 8123, container: 'canary-container-schist' }],
        commands: [{ label: 'run', command: 'canary-cmd-marble --serve' }], notes_md: 'canary-notes-quartz', gotchas: 'canary-gotcha-slate', vault_ref: 'canary-vault-mica',
        next_step: 'canary-next-shale', stack_notes: 'canary-stack-chert', collaborators: ['canary-collab-flint'],
    };
    let id; // its public id, once published

    // Everything public or portfolio-scoped, as one text.
    async function surfaces() {
        const parts = [];
        const get = async (u) => { const r = await request(app).get(u); parts.push(`${r.status} ${r.text}`); return r; }; // not the URL: it holds a canary
        await get('/portfolio/atit');
        await get('/portfolio/atit/full');
        await get('/portfolio/atit/publications');
        await get('/api/v1/portfolio/atit');
        if (id != null) await get(`/portfolio/atit/md?id=${id}`);
        await get('/portfolio/atit/img?id=canary-img-tuff');
        parts.push(await tool('portfolio', { action: 'list' }));
        if (id != null) parts.push(await tool('portfolio', { action: 'get', id }));
        for (const q of ['Quillfeather', 'basalt', 'canary']) {
            parts.push(await tool('hub_search', { q }));
            parts.push((await request(app).get(`/hub/search?q=${q}`).set('Authorization', `Bearer ${keys['portfolio-only']}`)).text);
        }
        parts.push(await tool('hub_overview', {}));
        parts.push(await tool('links', { action: 'related', domain: 'portfolio', id: 44 }));
        parts.push(await tool('links', { action: 'neighbors', domain: 'portfolio', id: 44, depth: 2 }));
        parts.push(await tool('links', { action: 'hubs' }));
        if (id != null) parts.push(await tool('links', { action: 'related', domain: 'portfolio', id }));
        parts.push((await request(app).get('/hub/links?domain=portfolio&id=44').set('Authorization', `Bearer ${keys['portfolio-only']}`)).text);
        parts.push(JSON.stringify(embeddings.SOURCES.portfolio(db.get())));
        return parts.join('\n');
    }
    const absent = (text, words) => { for (const w of words) expect([w, text.includes(w)]).toEqual([w, false]); };
    const present = (text, words) => { for (const w of words) expect([w, text.includes(w)]).toEqual([w, true]); };

    test('created unpublished: nowhere', async () => {
        await agent.post('/admin/api/projects').set(H).send(canary).expect(201);
        expect(projects.get(db.get(), 'quillfeather-relay')).toMatchObject({ published: 0, public_id: null });
        absent(await surfaces(), [...PUBLIC, ...PRIVATE]);
    });

    test('published through PATCH: the public fields show on the next request, the private ones never', async () => {
        await publish('quillfeather-relay', true);
        id = projects.get(db.get(), 'quillfeather-relay').public_id;
        expect(id).toBe(Math.max(...TODAY.portfolio.map((e) => e.id)) + 1);
        // A link from a highlight, so the graph has a path to it.
        links.add(db.get(), { from: { domain: 'portfolio', id: '44' }, to: { domain: 'portfolio', id: String(id) }, rel: 'related' }, 'test');
        const text = await surfaces();
        present(text, PUBLIC);
        absent(text, PRIVATE);
        const entry = (await request(app).get('/portfolio/atit').expect(200)).body.portfolio.find((e) => e.id === id);
        expect(Object.keys(entry)).toEqual(['id', 'image', 'video', 'title', 'description', 'more', 'projectLink', 'categories', 'date', 'mainCategory']);
        expect(entry).toMatchObject({ title: 'Quillfeather Relay', more: true, date: '2026', projectLink: canary.links, categories: canary.tech, mainCategory: ['Webapp'] });
        expect((await request(app).get(`/portfolio/atit/md?id=${id}`).expect(200)).text).toBe(projects.get(db.get(), 'quillfeather-relay').page_md);
        expect((await request(app).get('/portfolio/atit').expect(200)).body.portfolio.length).toBe(TODAY.portfolio.length + 1);
    });

    test('unpublished again through PATCH: gone on the next request, its page 404, its link hidden', async () => {
        await publish('quillfeather-relay', false);
        absent(await surfaces(), [...PUBLIC, ...PRIVATE]);
        await request(app).get(`/portfolio/atit/md?id=${id}`).expect(404);
        expect((await request(app).get('/portfolio/atit').expect(200)).body).toEqual(TODAY);
        expect((await request(app).get('/portfolio/atit').expect(200)).text).toBe(before.atit);
        // The private projects domain still has it, for a key that may read projects.
        make('projects-reader', 'projects:read');
        const r = (await rpc('projects-reader', 'tools/call', { name: 'projects', arguments: { action: 'get', slug: 'quillfeather-relay' } }).expect(200)).body.result;
        expect(r.content[0].text).toContain('canary-next-shale');
    });

    test('a page written for an imported project gets "more"; an explicit value is kept', () => {
        const row = (page_md, extras) => ({ public_id: 15, published: 1, title: 'T', summary: 's', page_md, tech: '[]', categories: '[]', date_text: '2020', image: null, video: null,
            links: '[]', doi: null, extras: JSON.stringify({ _legacy: { key_order: ['id', 'title'] }, ...extras }) });
        expect(projection.entryOf(row('# Page', {})).more).toBe(true);
        expect(projection.entryOf(row('# Page', { more: false })).more).toBe(false);
        expect(projection.entryOf(row('', {}))).not.toHaveProperty('more');
    });

    test('extras cannot replace a public key or smuggle the _legacy block out', () => {
        const row = { public_id: 99, published: 1, title: 'T', summary: 's', page_md: null, tech: '[]', categories: '[]', date_text: '2020', image: null, video: null,
            links: '[]', doi: null, extras: JSON.stringify({ id: 1, title: 'other', _legacy: { key_order: ['id', 'title'] }, _x: 1, lensID: 'L' }) };
        const e = projection.entryOf(row);
        expect(e).toMatchObject({ id: 99, title: 'T', lensID: 'L' });
        expect(Object.keys(e)).toEqual(['id', 'title', 'description', 'image', 'video', 'projectLink', 'categories', 'mainCategory', 'date', 'lensID']);
        expect(JSON.stringify(e)).not.toContain('_legacy');
        expect(e).not.toHaveProperty('more'); // no page, no "more"
    });

    test('semantic search: a vector stored while published does not answer once unpublished, and the next pass drops it', async () => {
        const bucket = (w) => [...w].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 64;
        const vec = (t) => { const v = new Array(64).fill(0); (String(t).toLowerCase().match(/[a-z0-9]+/g) || []).forEach((w) => { v[bucket(w)] += 1; }); return v; };
        const fetchImpl = async (url, opts) => ({ status: 200, json: async () => ({ data: JSON.parse(opts.body).input.map((t, index) => ({ index, embedding: vec(t) })) }) });
        const conn = db.get();
        embeddings.saveConfig(conn, { base_url: 'http://10.0.0.5:11434/v1', model: 'toy-embed', enabled: true });
        await publish('quillfeather-relay', true);
        for (let i = 0; i < 20; i += 1) { const t = await embeddings.tick(conn, { fetchImpl }); if (!t.embedded) break; }
        const rowFor = () => conn.prepare("SELECT title FROM embeddings WHERE domain = 'portfolio' AND record_id = ?").get(String(id));
        expect(rowFor()).toMatchObject({ title: 'Quillfeather Relay' });
        expect(JSON.stringify(await embeddings.query(conn, 'Quillfeather Relay canary summary basalt', { visible: ['portfolio'], fetchImpl }))).toContain('Quillfeather');
        await publish('quillfeather-relay', false);
        expect(JSON.stringify(await embeddings.query(conn, 'Quillfeather Relay canary summary basalt', { visible: ['portfolio'], fetchImpl }))).not.toContain('Quillfeather');
        await embeddings.tick(conn, { fetchImpl });
        expect(rowFor()).toBeUndefined();
        embeddings.saveConfig(conn, { enabled: false });
    });
});
