// Every route of the admin API and of /hub refuses a request with no session and no key. The routes are read from the routers
// themselves, so a new one is covered without touching this file.
process.env.ADMIN_KEY = 'route-auth-test-admin-key-0123456789abcdef';
process.env.HUB_DB_FILE = ':memory:';
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('../app');

const table = JSON.parse(fs.readFileSync(path.join(__dirname, '__snapshots__', 'routes.json'), 'utf8'));
// Open on purpose: signing in, asking whether one is signed in, signing out.
const OPEN = new Set(['POST /admin/api/login', 'GET /admin/api/session', 'POST /admin/api/logout']);
const routes = [...table.admin, ...table.hub].filter((l) => /^(GET|POST|PUT|PATCH|DELETE) /.test(l) && !OPEN.has(l));

test('there are routes to check', () => { expect(routes.length).toBeGreaterThan(100); });

test('no route answers without a session or key', async () => {
    const open = [];
    for (const line of routes) {
        const [method, route] = line.split(' ');
        const url = route.replace(/:\w+\??/g, '1').replace(/\*/g, 'x');
        const res = await request(app)[method.toLowerCase()](url).set('X-Requested-With', 'hub-admin').send({});
        if (res.status !== 401 && res.status !== 403) open.push(`${line} -> ${res.status}`);
    }
    expect(open).toEqual([]);
}, 120000);
