// GET /admin/api/badges: what needs attention, counted per domain for the navigation.
process.env.ADMIN_KEY = 'badges-test-admin-key-0123456789abcdef';
process.env.HUB_DB_FILE = ':memory:';
const request = require('supertest');
const db = require('../db');
const app = require('../app');
const tasks = require('../services/agentTasks');
const deadlines = require('../services/deadlines');

test('counts every waiting thing per domain and flags urgent; needs a session', async () => {
    await request(app).get('/admin/api/badges').expect(401);
    const agent = request.agent(app);
    await agent.post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY }).expect(200);
    expect((await agent.get('/admin/api/badges').expect(200)).body).toEqual({ badges: {} });
    for (const title of ['a', 'b', 'c']) tasks.create(db.get(), { title }, { name: 'bot', admin: false });
    deadlines.create(db.get(), { title: 'Overdue thing', kind: 'document', due_date: '2020-01-01' }, 'seed');
    const { badges } = (await agent.get('/admin/api/badges').expect(200)).body;
    expect(badges.agent_tasks).toEqual({ count: 3, urgent: false });
    expect(badges.deadlines).toMatchObject({ count: 1, urgent: true });
});
