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
    expect(r.body).toEqual({ timezone: 'America/Chicago', why: 'home', since: null });
    await ask(token, '?date=2026-03-01').expect(200);
    await ask(token, '?date=2026-02-30').expect(400);
    await ask(token, '?date=soon').expect(400);
    expect(db.get().prepare('SELECT COUNT(*) AS n FROM audit_log').get().n).toBe(before);
});

test('a future date takes the trips scope, and a domain that is off gives nothing', async () => {
    await ask(key(['lifelog:read']), '?date=2099-03-01').expect(403);
    await ask(key(['trips:read']), '?date=2099-03-01').expect(200);
    const domains = require('../services/domains');
    domains.setEnabled(db.get(), 'lifelog', false);
    await ask(key(['lifelog:read'])).expect(503);
    await ask(key(['trips:read'])).expect(200);
    domains.setEnabled(db.get(), 'lifelog', true);
});

test('refuses no key and a key that may not read where he is', async () => {
    await request(app).get('/hub/timezone').expect(401);
    await ask(key(['digests:read'])).expect(403);
});
