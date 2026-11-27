// The dashboard's projects API: an admin session. Every project in this file is invented.
const KEY = 'p'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const db = require('../db');
const links = require('../services/links');
const { seedMachines } = require('./fixtures/machines');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
const TITLE = 'Zorblax Console';
let agent;
beforeAll(async () => {
    seedMachines(db.get(), ['vortexbox']);
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => db.close());

const proj = (extra = {}) => ({ title: TITLE, summary: 'canary-summary-sandstone', status: 'active', notes_md: 'canary-notes-granite', ...extra });

test('needs a session for reads and the X-Requested-With header for changes', async () => {
    await request(app).get('/admin/api/projects').expect(401);
    await request(app).post('/admin/api/projects').set(H).send(proj()).expect(401);
    await agent.post('/admin/api/projects').send(proj()).expect(403);
    await agent.delete('/admin/api/projects/x').send({ confirm: true }).expect(403);
});

test('create, list, get with history, patch, note, restore', async () => {
    expect((await agent.post('/admin/api/projects').set(H).send(proj()).expect(201)).body).toEqual({ status: 'created', id: 1, slug: 'zorblax-console', rev: 1 });
    await agent.post('/admin/api/projects').set(H).send(proj({ slug: 'zorblax-console' })).expect(409);
    await agent.post('/admin/api/projects').set(H).send(proj({ title: 'Hub', status: 'idea' })).expect(201);
    expect((await agent.get('/admin/api/projects?status=idea').expect(200)).body.projects.map((p) => p.title)).toEqual(['Hub']);
    expect((await agent.get('/admin/api/projects?q=granite').expect(200)).body.total).toBe(2);
    const one = (await agent.get('/admin/api/projects/zorblax-console').expect(200)).body;
    expect(one).toMatchObject({ title: TITLE, revisions: 1, published: 0, public_id: null });
    expect(one.history).toEqual([expect.objectContaining({ rev: 1, source: 'create', current: true })]);
    expect((await agent.patch('/admin/api/projects/zorblax-console').set(H).send({ next_step: 'go' }).expect(200)).body).toMatchObject({ status: 'updated', rev: 2, fields: ['next_step'] });
    expect((await agent.patch('/admin/api/projects/zorblax-console').set(H).send({ next_step: 'go' }).expect(200)).body.status).toBe('unchanged');
    expect((await agent.post('/admin/api/projects/zorblax-console/note').set(H).send({ text: 'more' }).expect(200)).body.fields).toEqual(['notes_md']);
    await agent.post('/admin/api/projects/zorblax-console/restore').set(H).send({ rev: 1 }).expect(200);
    expect((await agent.get('/admin/api/projects/zorblax-console').expect(200)).body).toMatchObject({ next_step: null, notes_md: 'canary-notes-granite' });
    await agent.get('/admin/api/projects/nope').expect(404);
    await agent.post('/admin/api/projects').set(H).send({ summary: 'no title' }).expect(400);
    expect((await agent.get('/admin/api/projects/locate?q=zorblax').expect(200)).body.projects[0].slug).toBe('zorblax-console');
});

test('only the admin API publishes; a published project keeps its public id; admin can edit public fields', async () => {
    const pub = (await agent.patch('/admin/api/projects/zorblax-console').set(H).send({ published: true }).expect(200)).body;
    expect(pub).toMatchObject({ status: 'updated', fields: ['published'], published: 1 });
    const p = (await agent.get('/admin/api/projects/zorblax-console').expect(200)).body;
    expect(p.published).toBe(1);
    expect(Number.isInteger(p.public_id) && p.public_id > 60).toBe(true);
    expect((await agent.patch('/admin/api/projects/zorblax-console').set(H).send({ summary: 'edited by the admin' }).expect(200)).body.status).toBe('updated');
    expect((await agent.patch('/admin/api/projects/zorblax-console').set(H).send({ published: 0 }).expect(200)).body).toMatchObject({ published: 0 });
    expect((await agent.get('/admin/api/projects/zorblax-console').expect(200)).body).toMatchObject({ published: 0, public_id: p.public_id });
    await agent.patch('/admin/api/projects/zorblax-console').set(H).send({ slug: 'renamed', next_step: 'x' }).expect(400);
    await agent.patch('/admin/api/projects/zorblax-console').set(H).send({ published: 'maybe' }).expect(400);
});

test('publishing is linted: findings answer 409 and change nothing unless confirm is sent; unpublishing never needs it', async () => {
    const A = '/admin/api/projects/leaky-demo';
    const rowCount = () => db.get().prepare('SELECT COUNT(*) AS n FROM project_revisions').get().n;
    const auditCount = () => db.get().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'project_%'").get().n;
    await agent.post('/admin/api/projects').set(H).send({
        title: 'Leaky Demo', summary: 'Runs at 192.168.4.20 for now', locations: [{ host: 'vortexbox', path: '/srv/x' }], page_md: 'Token pak_abcdefghij1234567890 here',
    }).expect(201);
    const lintOut = (await agent.get(`${A}/lint`).expect(200)).body;
    expect(lintOut.findings.map((f) => `${f.kind}:${f.field}`).sort()).toEqual(['private_ip:summary', 'token:page_md']);
    expect(JSON.stringify(lintOut)).not.toContain('abcdefghij1234567890');
    await agent.get('/admin/api/projects/nope/lint').expect(404);
    const revs = rowCount();
    const audits = auditCount();
    const refused = await agent.patch(A).set(H).send({ published: 1 }).expect(409);
    expect(refused.body).toMatchObject({ code: 'lint', findings: expect.any(Array) });
    expect(refused.body.findings).toHaveLength(2);
    expect(JSON.stringify(refused.body)).not.toContain('abcdefghij1234567890');
    expect((await agent.get(A).expect(200)).body).toMatchObject({ published: 0, public_id: null });
    expect(rowCount()).toBe(revs);
    expect(auditCount()).toBe(audits);
    await agent.patch(A).set(H).send({ published: 1, confirm: 'yes' }).expect(409);
    expect((await agent.patch(A).set(H).send({ published: 1, confirm: true }).expect(200)).body).toMatchObject({ published: 1, fields: ['published'] });
    expect((await agent.get(A).expect(200)).body).toMatchObject({ published: 1 });
    // a published project: a change to a public field is linted, one to a private field is not
    await agent.patch(A).set(H).send({ next_step: 'ssh 10.0.0.5' }).expect(200);
    expect((await agent.patch(A).set(H).send({ summary: 'Now at 10.0.0.9' }).expect(409)).body.findings.length).toBeGreaterThan(0);
    expect((await agent.get(A).expect(200)).body.summary).toBe('Runs at 192.168.4.20 for now');
    await agent.patch(A).set(H).send({ summary: 'Clean summary' }).expect(409);
    await agent.patch(A).set(H).send({ summary: 'Clean summary', page_md: 'Clean page', locations: [] }).expect(200);
    // restoring an older revision that brings the findings back is linted too
    const dirtyRev = (await agent.get(A).expect(200)).body.history.find((r) => r.source === 'create').rev;
    expect((await agent.post(`${A}/restore`).set(H).send({ rev: dirtyRev }).expect(409)).body.code).toBe('lint');
    expect((await agent.get(A).expect(200)).body.summary).toBe('Clean summary');
    await agent.post(`${A}/restore`).set(H).send({ rev: dirtyRev, confirm: true }).expect(200);
    await agent.patch(A).set(H).send({ summary: 'Clean summary', page_md: 'Clean page', locations: [] }).expect(200);
    // unpublish is one step, even while the text is dirty
    await agent.patch(A).set(H).send({ summary: 'again 10.0.0.9', confirm: true }).expect(200);
    expect((await agent.patch(A).set(H).send({ published: 0 }).expect(200)).body).toMatchObject({ published: 0 });
    // an unpublished project's public fields are not linted until it is published
    await agent.patch(A).set(H).send({ summary: 'draft 10.0.0.8' }).expect(200);
    await agent.delete(A).set(H).send({ confirm: true }).expect(200);
});

test('delete needs confirm, previews the links, takes them with it and audits without the title', async () => {
    links.add(db.get(), { from: { domain: 'projects', id: 'zorblax-console' }, to: { domain: 'projects', id: 'hub' } }, 't');
    expect((await agent.get('/admin/api/projects/zorblax-console/delete-preview').expect(200)).body).toMatchObject({ label: TITLE, counts: { links: 1 } });
    await agent.delete('/admin/api/projects/zorblax-console').set(H).expect(400);
    expect((await agent.get('/admin/api/projects/zorblax-console').expect(200)).body.title).toBe(TITLE);
    const out = (await agent.delete('/admin/api/projects/zorblax-console').set(H).send({ confirm: true }).expect(200)).body;
    expect(out).toMatchObject({ status: 'deleted', counts: { links: 1 }, backup: null });
    expect(db.get().prepare('SELECT COUNT(*) AS n FROM links').get().n).toBe(0);
    await agent.delete('/admin/api/projects/zorblax-console').set(H).send({ confirm: true }).expect(404);
    const rows = JSON.stringify(db.get().prepare("SELECT action, detail FROM audit_log WHERE action LIKE 'project_%'").all());
    expect(rows).toContain('project_deleted');
    expect(rows).toContain('project_created');
    expect(rows).toContain('published');
    expect(rows).not.toMatch(/zorblax|canary/i);
});

test('import: dry run changes nothing, a real run files the portfolio projects once (counts only in the audit)', async () => {
    const dry = (await agent.post('/admin/api/projects/import').set(H).send({ dry_run: true }).expect(200)).body;
    expect(dry.dry_run).toBe(true);
    expect(dry.imported).toBeGreaterThan(40);
    expect(dry.skipped_highlights).toBeGreaterThan(0);
    expect(dry.imported + dry.skipped_highlights + dry.invalid).toBe(dry.entries);
    const before = (await agent.get('/admin/api/projects?limit=500').expect(200)).body.total;
    const real = (await agent.post('/admin/api/projects/import').set(H).send({}).expect(200)).body;
    expect(real).toMatchObject({ dry_run: false, imported: dry.imported, skipped_highlights: dry.skipped_highlights, already_present: 0 });
    expect((await agent.get('/admin/api/projects?limit=500').expect(200)).body.total).toBe(before + dry.imported);
    const again = (await agent.post('/admin/api/projects/import').set(H).send({}).expect(200)).body;
    expect(again).toMatchObject({ imported: 0, already_present: dry.imported });
    const rows = db.get().prepare("SELECT detail FROM audit_log WHERE action = 'projects_imported'").all();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].detail)).toMatchObject({ imported: dry.imported, skipped_highlights: dry.skipped_highlights });
    expect(rows[0].detail).not.toMatch(/nft|viewer|http/i);
});
