// The OAuth router and its rate limiters are built at startup, never inside a request (express-rate-limit ERR_ERL_CREATED_IN_REQUEST_HANDLER).
process.env.ADMIN_KEY = 'oauth-startup-test-admin-key-0123456789abcdef';
process.env.HUB_DB_FILE = ':memory:';
process.env.HUB_PUBLIC_URL = 'https://hub.example.test';
const request = require('supertest');

test('no rate limiter is created while a request is handled', async () => {
    const said = [];
    const spies = ['error', 'warn'].map((m) => jest.spyOn(console, m).mockImplementation((...a) => said.push(a.map(String).join(' '))));
    const app = require('../app');
    await request(app).get('/.well-known/oauth-authorization-server').expect(200);
    await request(app).post('/token').type('form').send({});
    spies.forEach((s) => s.mockRestore());
    expect(said.filter((l) => l.includes('ERR_ERL'))).toEqual([]);
});
