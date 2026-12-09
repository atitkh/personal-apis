process.env.HUB_DB_FILE = ':memory:';

// /hub/projects. Every project in this file is invented.
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const projects = require('../services/projects');
const { seedMachines } = require('./fixtures/machines');
const app = require('../app');

let reader;
let writer;
let writeOnly;
let other;
beforeAll(() => {
    const conn = db.get();
    seedMachines(conn, ['builder']);
    reader = apiKeys.create(conn, { name: 'proj-reader', scopes: 'projects:read' }).key;
    writer = apiKeys.create(conn, { name: 'proj-editor', scopes: 'projects:read, projects:api-write' }).key;
    writeOnly = apiKeys.create(conn, { name: 'proj-blind', scopes: 'projects:api-write' }).key;
    other = apiKeys.create(conn, { name: 'trips-only', scopes: 'trips:read' }).key;
});
afterAll(() => db.close());

const auth = (key) => ({ Authorization: `Bearer ${key}` });
const TITLE = 'Zorblax Console';

test('scopes: read lists, api-write needs read too, other keys get nothing', async () => {
    await request(app).get('/hub/projects').expect(401);
    await request(app).get('/hub/projects').set(auth(other)).expect(403);
    await request(app).post('/hub/projects').set(auth(reader)).send({ title: TITLE }).expect(403);
    await request(app).post('/hub/projects').set(auth(writeOnly)).send({ title: TITLE }).expect(403);
    const made = await request(app).post('/hub/projects').set(auth(writer))
        .send({ title: TITLE, status: 'active', locations: [{ host: 'builder', path: '/srv/zorblax' }], commands: [{ label: 'run', command: 'npm start' }] }).expect(201);
    expect(made.body).toEqual({ status: 'created', id: 1, slug: 'zorblax-console', rev: 1 });
    expect((await request(app).get('/hub/projects?q=zorblax').set(auth(reader)).expect(200)).body.projects[0]).toMatchObject({ slug: 'zorblax-console', status: 'active', published: 0 });
    expect((await request(app).get('/hub/projects/zorblax-console').set(auth(reader)).expect(200)).body).toMatchObject({ title: TITLE, locations: [{ host: 'builder', path: '/srv/zorblax' }] });
    await request(app).get('/hub/projects/nope').set(auth(reader)).expect(404);
    await request(app).post('/hub/projects').set(auth(writer)).send({}).expect(400);
});

test('locate answers where it is and how to run it', async () => {
    const r = (await request(app).get('/hub/projects/locate').query({ q: '/srv/zorblax/src/app.js' }).set(auth(reader)).expect(200)).body;
    expect(r.projects[0]).toMatchObject({ slug: 'zorblax-console', locations: [{ path: '/srv/zorblax' }], commands: [{ label: 'run', command: 'npm start' }] });
    await request(app).get('/hub/projects/locate').set(auth(reader)).expect(400);
});

test('patch, note, history and restore work; there is no DELETE; the audit rows have no content', async () => {
    await request(app).patch('/hub/projects/zorblax-console').set(auth(writer)).send({ next_step: 'canary-next-step-sandstone' }).expect(200);
    await request(app).post('/hub/projects/zorblax-console/note').set(auth(writer)).send({ text: 'canary-note-granite' }).expect(200);
    expect((await request(app).get('/hub/projects/zorblax-console/history').set(auth(reader)).expect(200)).body.revisions).toHaveLength(2);
    expect((await request(app).post('/hub/projects/zorblax-console/restore').set(auth(writer)).send({ rev: 1 }).expect(200)).body.rev).toBe(3);
    expect((await request(app).get('/hub/projects/zorblax-console').set(auth(reader)).expect(200)).body).toMatchObject({ next_step: null, notes_chars: 0 });
    expect((await request(app).get('/hub/projects/zorblax-console?include_notes=true').set(auth(reader)).expect(200)).body.notes_md).toBeNull();
    expect([404, 405]).toContain((await request(app).delete('/hub/projects/zorblax-console').set(auth(writer))).status);
    expect((await request(app).get('/hub/projects/zorblax-console').set(auth(reader)).expect(200)).body.title).toBe(TITLE);
    const rows = JSON.stringify(db.get().prepare("SELECT actor, action, detail FROM audit_log WHERE action LIKE 'project_%'").all());
    expect(rows).toContain('proj-editor');
    expect(rows).toContain('project_updated');
    expect(rows).not.toMatch(/zorblax|canary|srv|npm/i);
});

test('a key cannot publish, set a public id, or change public fields of a published project', async () => {
    const at = (body) => request(app).patch('/hub/projects/zorblax-console').set(auth(writer)).send(body);
    expect((await at({ published: 1 }).expect(403)).body.error).toBe('admin_only');
    expect((await at({ published: 0 }).expect(403)).body.error).toBe('admin_only');
    expect((await at({ public_id: 5 }).expect(403)).body.error).toBe('admin_only');
    expect((await request(app).post('/hub/projects').set(auth(writer)).send({ title: 'Sneaky', published: 1 }).expect(403)).body.error).toBe('admin_only');
    // unpublished: public fields may be drafted
    await at({ summary: 'a draft', page_md: '# draft' }).expect(200);
    // the dashboard publishes (service, as the admin API does)
    projects.update(db.get(), 'zorblax-console', { published: 1 }, 'admin', { admin: true, file: '/none' });
    expect((await at({ summary: 'changed after publish' }).expect(403)).body.error).toBe('published_locked');
    expect((await at({ title: 'New title' }).expect(403)).body.error).toBe('published_locked');
    expect((await request(app).post('/hub/projects/zorblax-console/restore').set(auth(writer)).send({ rev: 1 }).expect(403)).body.error).toBe('published_locked');
    // private fields still change
    await at({ status: 'paused', next_step: 'x', notes_md: 'n' }).expect(200);
    await at({ summary: 'a draft' }).expect(200);
    expect((await request(app).get('/hub/projects/zorblax-console').set(auth(reader)).expect(200)).body).toMatchObject({ published: 1, public_id: 1, status: 'paused', summary: 'a draft' });
});

test('vault_ref that looks like a secret is refused over REST too', async () => {
    const r = await request(app).patch('/hub/projects/zorblax-console').set(auth(writer)).send({ vault_ref: 'pak_abcdef1234567890' }).expect(400);
    expect(r.body.error).toBe('secret_like');
    expect(JSON.stringify(r.body)).not.toContain('pak_abcdef');
});

test('the domain switch: off answers 503 on /hub', async () => {
    domains.setEnabled(db.get(), 'projects', false, 'test');
    try {
        const res = await request(app).get('/hub/projects').set(auth(reader));
        expect(res.status).toBe(503);
        expect(res.body.error).toBe('domain_disabled');
    } finally {
        domains.setEnabled(db.get(), 'projects', true, 'test');
    }
    await request(app).get('/hub/projects').set(auth(reader)).expect(200);
});

test('machine hosts: locate by an alias, and an unknown host is a 400 that lists the valid names', async () => {
    const entities = require('../services/entities');
    require('../services/machines').create(db.get(), { kind: 'device', name: 'Rack Server', aliases: ['rack-1'] }, 'test');
    await request(app).post('/hub/projects').set(auth(writer)).send({ title: 'Rack Thing', locations: [{ host: 'RACK-1', path: '/srv/rack' }] }).expect(201);
    const found = (await request(app).get('/hub/projects/locate').query({ q: 'rack-1' }).set(auth(reader)).expect(200)).body;
    expect(found.projects[0]).toMatchObject({ slug: 'rack-thing', locations: [{ host: 'Rack Server', host_kind: 'device', host_aliases: ['rack-1'] }] });
    const bad = (await request(app).post('/hub/projects').set(auth(writer)).send({ title: 'Typo', locations: [{ host: 'rakc-1', path: '/p' }] }).expect(400)).body;
    expect(JSON.stringify(bad)).toMatch(/unknown_host/);
    expect(JSON.stringify(bad)).toMatch(/Rack Server/);
    expect(JSON.stringify(bad)).toMatch(/added in Machines first/);
});
