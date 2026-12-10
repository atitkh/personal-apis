// The dashboard's agent tasks API: an admin session creates, approves, releases, notes and cancels.
// Every title, brief and note in this file is invented.
const KEY = 'e'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const db = require('../db');
const agentTasks = require('../services/agentTasks');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
let agent;
beforeAll(async () => {
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => db.close());

const task = (extra = {}) => ({ title: 'Tidy the notes export', brief: 'Check the export lists every note.', ...extra });

describe('admin agent tasks: access', () => {
    test('needs a session for reads and the X-Requested-With header for changes', async () => {
        await request(app).get('/admin/api/agent-tasks').expect(401);
        await request(app).post('/admin/api/agent-tasks').set(H).send(task()).expect(401);
        await agent.post('/admin/api/agent-tasks').send(task()).expect(403);
        await agent.post('/admin/api/agent-tasks/1/approve').send({}).expect(403);
        expect((await agent.get('/admin/api/agent-tasks').expect(200)).body.total).toBe(0);
    });
});

describe('admin agent tasks: create, list and get', () => {
    test('an admin creates an open task and gets it with its log', async () => {
        const made = (await agent.post('/admin/api/agent-tasks').set(H).send(task({ assignee: 'builder' })).expect(201)).body;
        expect(made).toMatchObject({ id: 1, status: 'open', assignee: 'builder', created_by: 'admin', stale: false });
        const one = (await agent.get('/admin/api/agent-tasks/1').expect(200)).body;
        expect(one.title).toBe('Tidy the notes export');
        expect(one.log).toEqual([expect.objectContaining({ status: 'open', actor: 'admin' })]);
    });

    test('list filters by status and reports the status words', async () => {
        await agent.post('/admin/api/agent-tasks').set(H).send(task({ title: 'Second' })).expect(201);
        const open = (await agent.get('/admin/api/agent-tasks?status=open').expect(200)).body;
        expect(open.tasks.map((t) => t.id)).toEqual([2, 1]);
        expect(open.statuses).toContain('proposed');
        await agent.get('/admin/api/agent-tasks?status=nope').expect(400);
    });

    test('a missing task answers 404', async () => {
        await agent.get('/admin/api/agent-tasks/999').expect(404);
    });
});

describe('admin agent tasks: approve, note, release, cancel', () => {
    test('approve moves a proposal to open; an open task cannot be approved again', async () => {
        const proposed = agentTasks.create(db.get(), task({ title: 'From an agent' }), { name: 'builder', admin: false });
        expect(proposed.status).toBe('proposed');
        const approved = (await agent.post(`/admin/api/agent-tasks/${proposed.id}/approve`).set(H).send({}).expect(200)).body;
        expect(approved.status).toBe('open');
        await agent.post(`/admin/api/agent-tasks/${proposed.id}/approve`).set(H).send({}).expect(409);
    });

    test('a note on a claimed task is logged; release reopens it; cancel ends it', async () => {
        agentTasks.claim(db.get(), 1, { name: 'builder', admin: false });
        const noted = (await agent.post('/admin/api/agent-tasks/1/note').set(H).send({ text: 'Half way' }).expect(200)).body;
        expect(noted.log.at(-1)).toMatchObject({ actor: 'admin', status: 'claimed', text: 'Half way' });
        const released = (await agent.post('/admin/api/agent-tasks/1/release').set(H).send({ text: 'Back to the pool' }).expect(200)).body;
        expect(released).toMatchObject({ status: 'open', claimed_by: null });
        const cancelled = (await agent.post('/admin/api/agent-tasks/1/cancel').set(H).send({ text: 'Not needed' }).expect(200)).body;
        expect(cancelled.status).toBe('cancelled');
        await agent.post('/admin/api/agent-tasks/1/note').set(H).send({ text: 'Late' }).expect(409);
    });

    test('audit records the id and status only, never the text', async () => {
        const rows = db.get().prepare("SELECT action, detail FROM audit_log WHERE action LIKE 'agent_task_%'").all();
        expect(rows.length).toBeGreaterThan(0);
        for (const r of rows) {
            expect(r.detail).not.toMatch(/Tidy|Half way|Not needed|Back to the pool/);
        }
    });
});
