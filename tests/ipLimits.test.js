// The limits per address see through other ways to write an address: IPv4-mapped IPv6, and many addresses of one IPv6 network.
process.env.ADMIN_KEY = 'ip-limits-test-admin-key-0123456789abcdef';
process.env.HUB_DB_FILE = ':memory:';
process.env.HUB_PUBLIC_URL = 'https://hub.example.test';
process.env.HUB_FAILED_KEY_MAX = '3';

const request = require('supertest');
const db = require('../db');
const app = require('../app');

afterAll(() => db.close());

const V4 = ['203.0.113.7', '::ffff:203.0.113.7', '::ffff:cb00:7107', '0:0:0:0:0:ffff:203.0.113.7'];
const V6 = (i) => `2001:db8:5:1:${(i + 1).toString(16)}::${(i + 1).toString(16)}`;

const login = (ip) => request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').set('X-Forwarded-For', ip).send({ key: 'wrong' });
const register = (ip) => request(app).post('/register').set('X-Forwarded-For', ip).send({});
const badKey = (ip) => request(app).get('/hub/digests').set('X-Forwarded-For', ip).set('Authorization', 'Bearer pak_wrong');

// Calls until the first 429, with another address each time; null when none came.
async function until429(call, addressAt, max = 60) {
    for (let i = 0; i < max; i += 1) if ((await call(addressAt(i))).status === 429) return i;
    return null;
}

describe.each([['sign-in', login], ['OAuth', register], ['API keys', badKey]])('%s', (name, call) => {
    test('IPv4-mapped forms share one count', async () => {
        const at = await until429(call, () => V4[0]);
        expect(at).toBeGreaterThan(0);
        for (const ip of V4) expect([ip, (await call(ip)).status]).toEqual([ip, 429]);
        expect((await call('198.51.100.1')).status).not.toBe(429);
    });

    test('addresses of one IPv6 network share one count', async () => {
        expect(await until429(call, V6)).toBeGreaterThan(0);
        expect((await call('2001:db8:9:1::1')).status).not.toBe(429);
    });

    test('an address put in front of the real one changes nothing', async () => {
        expect(await until429(call, (i) => `198.51.100.${i + 10}, 203.0.113.99`)).toBeGreaterThan(0);
    });
});
