process.env.HUB_DB_FILE = ':memory:';

const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const app = require('../app');

const key = (scopes) => { const k = apiKeys.create(db.get(), { name: `k${Math.random()}`, scopes }); return k.token || k.key; };
const ask = (token, q = '') => request(app).get(`/hub/timezone${q}`).set('Authorization', `Bearer ${token}`);

test('answers the zone, and leaves nothing in the activity log', async () => {
    const token = key(['lifelog:read']);
    const before = db.get().prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
    const r = await ask(token).expect(200);
    expect(r.body).toEqual({ timezone: 'America/Chicago', home: 'America/Chicago' });
    await ask(token, '?date=2027-03-01').expect(200);
    await ask(token, '?date=soon').expect(400);
    expect(db.get().prepare('SELECT COUNT(*) AS n FROM audit_log').get().n).toBe(before);
});

test('refuses no key and a key that may not read where he is', async () => {
    await request(app).get('/hub/timezone').expect(401);
    await ask(key(['digests:read'])).expect(403);
});
