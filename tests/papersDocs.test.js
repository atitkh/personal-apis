// Context document upload (services/papersDocs.js) through the admin API.
const KEY = 'docs-test-admin-key-0123456789abcdef';
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { makeHub } = require('./fixtures/papersRepo');
const hub = makeHub();
process.env.PAPERS_DIR = hub.dir;
process.env.PAPERS_REMOTE = hub.remote;

const db = require('../db');
const papers = require('../services/papers');
const papersGit = require('../services/papersGit');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
const URL = '/admin/api/papers/demo/docs';
const DOCS = 'papers/demo/context/docs';
const b64 = (s) => Buffer.from(s).toString('base64');
const read = (rel) => fs.readFileSync(path.join(hub.repo, rel), 'utf8');
let agent;
const post = (body) => agent.post(URL).set(H).send(body);

beforeAll(async () => {
    papers.create(db.get(), { title: 'Demo', slug: 'demo', status: 'drafting' }, 'seed');
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(async () => { await papersGit.idle(papersGit.config(db.get())); hub.cleanup(); });

test('needs a session and the X-Requested-With header', async () => {
    await request(app).post(URL).set(H).send({ name: 'a.txt', data: b64('a') }).expect(401);
    await agent.post(URL).send({ name: 'a.txt', data: b64('a') }).expect(403);
});

test('a text file is committed by admin with its INDEX.md line; a png is listed', async () => {
    const r = await post({ name: 'my notes.txt', data: b64('hello'), description: 'first\nnotes' }).expect(201);
    expect(r.body).toMatchObject({ status: 'created', path: 'context/docs/my-notes.txt', size: 5, kind: 'text', warnings: [] });
    expect(read(`${DOCS}/my-notes.txt`)).toBe('hello');
    expect(hub.git('log', '-1', '--format=%an').trim()).toBe('admin');
    await post({ name: 'fig.png', data: Buffer.from([0x89, 0x50, 0, 1]).toString('base64') }).expect(201);
    expect(read(`${DOCS}/INDEX.md`)).toBe('- my-notes.txt — first notes\n- fig.png — (no description)\n');
    const list = (await agent.get(URL).expect(200)).body;
    expect(list.find((f) => f.path === 'context/docs/fig.png')).toMatchObject({ size: 4, kind: 'image', added_at: expect.any(String) });
    expect(hub.git('status', '--porcelain')).toBe('');
});

test('rejects bad types and names, writing nothing outside context/docs', async () => {
    const head = hub.git('rev-parse', 'HEAD');
    for (const name of ['../x.txt', '../../paper/main.tex', 'a/b.txt', 'a\\b.txt', '.hidden.txt', 'index.md']) {
        await post({ name, data: b64('x'), overwrite: true }).expect(400);
    }
    expect(hub.git('rev-parse', 'HEAD')).toBe(head);
    expect(hub.git('status', '--porcelain')).toBe('');
    const touched = hub.git('log', '--author=admin', '--name-only', '--format=').split('\n').filter(Boolean);
    expect(touched.every((f) => f.startsWith(`${DOCS}/`))).toBe(true);
});

test('a duplicate needs overwrite, which keeps one INDEX.md line', async () => {
    expect((await post({ name: 'my notes.txt', data: b64('new') }).expect(409)).body.code).toBe('exists');
    const r = await post({ name: 'my notes.txt', data: b64('new'), description: 'second', overwrite: true }).expect(200);
    expect(r.body.status).toBe('replaced');
    expect(read(`${DOCS}/INDEX.md`).match(/my-notes\.txt/g)).toHaveLength(1);
});

test('takes a body over the global limit and warns about participant data', async () => {
    const r = await post({ name: 'participant_data.csv', data: Buffer.alloc(11 * 1024 * 1024, 'a').toString('base64') }).expect(201);
    expect(r.body.warnings[0]).toMatch(/participant data/);
    await post({ name: 'big.txt', data: Buffer.alloc(25 * 1024 * 1024 + 1, 'a').toString('base64') }).expect(413);
});

test('a PDF is stored; a missing text tool is reported, not fatal', async () => {
    const r = await post({ name: 'paper.pdf', data: b64('%PDF-1.4 not really') }).expect(201);
    expect(['ok', 'unavailable', 'failed', 'empty']).toContain(r.body.text_status);
    expect(read(`${DOCS}/paper.pdf`)).toContain('%PDF');
});

test('a Word file is stored with its text copy and INDEX.md lines in one commit', async () => {
    const zip = require('./fixtures/miniZip');
    const docx = zip({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Interview protocol v2</w:t></w:r></w:p></w:body></w:document>' });
    const r = await post({ name: 'protocol.docx', data: docx.toString('base64'), description: 'the protocol' }).expect(201);
    expect(r.body).toMatchObject({ kind: 'office', text_status: 'ok', text_copy: 'context/docs/protocol.docx.txt' });
    expect(read(`${DOCS}/protocol.docx.txt`)).toBe('Interview protocol v2\n');
    expect(read(`${DOCS}/INDEX.md`)).toContain('- protocol.docx — the protocol\n');
    expect(hub.git('status', '--porcelain')).toBe('');
});

test('raw serves images and PDFs from context/docs only, to a signed-in admin', async () => {
    await post({ name: 'dot.png', data: b64('png-bytes') }).expect(201);
    const raw = (p) => agent.get('/admin/api/papers/demo/raw').query({ path: p });
    const r = await raw('context/docs/dot.png').expect(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['content-disposition']).toMatch(/^inline/);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(r.body.toString()).toBe('png-bytes');
    await raw('context/docs/INDEX.md').expect(400);
    await raw('paper/main.tex').expect(400);
    await raw('context/docs/../../paper/main.tex').expect(400);
    await raw('context/docs/missing.png').expect(404);
    await request(app).get('/admin/api/papers/demo/raw').query({ path: 'context/docs/dot.png' }).expect(401);
});

describe('INDEX.md and PDF text copies follow file changes', () => {
    const cfg = () => papersGit.config(db.get());
    const base = () => papersGit.paperDir(cfg(), 'demo');
    const index = () => read(`${DOCS}/INDEX.md`);
    const exists = (n) => fs.existsSync(path.join(hub.repo, DOCS, n));
    const clean = () => expect(hub.git('status', '--porcelain')).toBe('');
    const create = (n, content = 'x') => papersGit.writeFile(cfg(), base(), `context/docs/${n}`, { content, create: true }, 'admin');
    const move = (a, b) => papersGit.moveFile(cfg(), base(), a, b, undefined, 'admin');
    const del = (n) => papersGit.deleteFile(cfg(), base(), `context/docs/${n}`, { confirm: true }, 'admin');
    const restore = (n, commit) => papersGit.restoreFile(cfg(), base(), `context/docs/${n}`, { commit }, 'admin');
    const head = () => hub.git('rev-parse', 'HEAD').trim();
    const HAND = '# Hand notes\n\n- see r.pdf for details\n';

    test('create adds a line in the same commit; hand-written lines stay', async () => {
        const r = await post({ name: 'r.pdf', data: b64('%PDF junk'), description: 'the report' }).expect(201);
        expect(r.body.text_copy).toBeNull();
        const old = index();
        await papersGit.writeFile(cfg(), base(), 'context/docs/INDEX.md', { content: HAND + old, expected_sha256: papersGit.sha256(Buffer.from(old)) }, 'admin');
        await create('r.pdf.txt', 'text');
        expect(index()).toContain('- r.pdf.txt — (no description)\n');
        expect(hub.git('show', '--name-only', '--format=', 'HEAD')).toContain(`${DOCS}/INDEX.md`);
        expect(index().startsWith(HAND)).toBe(true);
        clean();
    });

    test('rename keeps the description and renames the text copy', async () => {
        await move('context/docs/r.pdf', 'context/docs/s.pdf');
        expect(index()).toContain('- s.pdf — the report\n');
        expect(index()).toContain('- s.pdf.txt — (no description)\n');
        expect(index()).not.toContain('- r.pdf');
        expect([exists('s.pdf.txt'), exists('r.pdf.txt')]).toEqual([true, false]);
        expect(index().startsWith(HAND)).toBe(true);
        clean();
    });

    test('delete removes lines and the copy; restore brings them back', async () => {
        const before = head();
        await del('s.pdf');
        expect(index()).not.toContain('- s.pdf');
        expect(exists('s.pdf.txt')).toBe(false);
        expect(index().startsWith(HAND)).toBe(true);
        clean();
        await restore('s.pdf', before);
        expect(index()).toContain('- s.pdf — the report\n');
        expect(index()).toContain('- s.pdf.txt — (no description)\n');
        expect(exists('s.pdf.txt')).toBe(true);
        clean();
    });

    test('a text copy deleted alone keeps its line; moving out and in updates lines', async () => {
        await del('s.pdf.txt');
        expect(index()).toContain('- s.pdf.txt — ');
        await create('m.md');
        await move('context/docs/m.md', 'context/m.md');
        expect(index()).not.toContain('- m.md');
        await move('context/m.md', 'context/docs/m.md');
        expect(index()).toContain('- m.md — (no description)\n');
        clean();
    });

    test('the MCP delete path updates the index too; GET docs reports mismatches without writing', async () => {
        const apiKeys = require('../services/apiKeys');
        const { key } = apiKeys.create(db.get(), { name: 'docs-agent', scopes: 'papers:read, papers:agent-write' });
        require('../services/domains').setMcpMode(db.get(), 'papers', 'write', 'test');
        const res = await request(app).post('/hub/mcp').set('Accept', 'application/json, text/event-stream').set('Authorization', `Bearer ${key}`)
            .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'paper_files', arguments: { action: 'delete', paper: 'demo', path: 'context/docs/s.pdf', confirm: true } } }).expect(200);
        expect(res.body.result.isError).toBeFalsy();
        expect(index()).not.toContain('- s.pdf — ');
        clean();

        fs.writeFileSync(path.join(hub.repo, DOCS, 'stray.md'), 'x');
        const was = index();
        const list = (await agent.get(URL).expect(200)).body;
        expect(list.find((f) => f.path === 'context/docs/stray.md').missing_from_index).toBe(true);
        expect(list.find((f) => f.path === 'context/docs/INDEX.md').index_without_file).toContain('s.pdf.txt');
        expect(index()).toBe(was);
        fs.rmSync(path.join(hub.repo, DOCS, 'stray.md'));
    });
});

describe('fixing the index', () => {
    const FIX = `${URL}/reconcile`;
    const indexFile = () => path.join(hub.repo, DOCS, 'INDEX.md');

    test('needs a session and the header; adds and removes lines in one commit, keeping hand text', async () => {
        await request(app).post(FIX).set(H).expect(401);
        await agent.post(FIX).expect(403);
        await agent.post(FIX).set(H).expect(200);
        const hand = `# Docs\n\nHand written - keep me.\n${read(`${DOCS}/INDEX.md`)}`;
        fs.writeFileSync(indexFile(), `${hand}- gone.txt — old\n`);
        fs.writeFileSync(path.join(hub.repo, DOCS, 'loose.md'), 'x');
        hub.git('add', DOCS);
        hub.git('commit', '-m', 'by hand');
        const r = await agent.post(FIX).set(H).expect(200);
        expect(r.body).toMatchObject({ status: 'fixed', added: 1, removed: 1 });
        expect(read(`${DOCS}/INDEX.md`)).toBe(`${hand}- loose.md — (no description)\n`);
        expect(hub.git('status', '--porcelain')).toBe('');
        expect((await agent.post(FIX).set(H).expect(200)).body).toMatchObject({ status: 'unchanged', commit: null });
    });

    test('replacing a PDF with one that yields no text removes the old .pdf.txt', async () => {
        await post({ name: 'old.pdf', data: b64('%PDF-1.4 v1') }).expect(201);
        fs.writeFileSync(path.join(hub.repo, DOCS, 'old.pdf.txt'), 'old text');
        hub.git('add', DOCS);
        hub.git('commit', '-m', 'old copy');
        const was = process.env.PATH;
        const bin = fs.mkdtempSync(path.join(require('os').tmpdir(), 'nopdf-'));
        // PATH holds git only, so pdftotext cannot be found.
        fs.symlinkSync(require('child_process').execFileSync('which', ['git']).toString().trim(), path.join(bin, 'git'));
        try {
            process.env.PATH = bin;
            const r = await post({ name: 'old.pdf', data: b64('%PDF-1.4 v2'), overwrite: true }).expect(200);
            expect(r.body.text_status).toBe('unavailable');
        } finally {
            process.env.PATH = was;
            fs.rmSync(bin, { recursive: true, force: true });
        }
        expect(fs.existsSync(path.join(hub.repo, DOCS, 'old.pdf.txt'))).toBe(false);
        expect(read(`${DOCS}/INDEX.md`)).not.toContain('- old.pdf.txt');
        expect(hub.git('status', '--porcelain')).toBe('');
    });
});

test('any plain-text file is accepted whatever its extension; binary content and invalid UTF-8 are refused', async () => {
    const r = await post({ name: 'runs.jsonl', data: b64('{"a":1}\n{"a":2}\n') }).expect(201);
    expect(r.body).toMatchObject({ path: 'context/docs/runs.jsonl', kind: 'text' });
    expect(read(`${DOCS}/runs.jsonl`)).toBe('{"a":1}\n{"a":2}\n');
    await post({ name: 'notes.weirdext', data: b64('plain words') }).expect(201);
    await post({ name: 'noext', data: b64('plain words') }).expect(201);
    const list = (await agent.get(URL).expect(200)).body;
    expect(list.find((f) => f.path === 'context/docs/runs.jsonl')).toMatchObject({ kind: 'text' });
    const head = hub.git('rev-parse', 'HEAD');
    await post({ name: 'run.exe', data: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]).toString('base64') }).expect(400);
    await post({ name: 'archive.zip', data: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]).toString('base64') }).expect(400);
    await post({ name: 'latin.dat', data: Buffer.from([0xff, 0xfe, 0xfa, 0x41]).toString('base64') }).expect(400);
    expect(hub.git('rev-parse', 'HEAD')).toBe(head);
});
