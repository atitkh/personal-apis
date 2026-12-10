// /admin is the React admin; the old pages live at /admin-classic and only when enabled in the environment.
process.env.ADMIN_KEY = 'retired-test-admin-key-0123456789abcdef';
process.env.HUB_DB_FILE = ':memory:';
delete process.env.ADMIN_CLASSIC_UI;
delete process.env.OAUTH_CONSENT_UI;

const request = require('supertest');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
const signIn = (base) => request(app).post(`${base}/api/login`).set(H).send({ key: process.env.ADMIN_KEY });

test('/admin-classic is off by default, pages and API alike', async () => {
    await request(app).get('/admin-classic/').expect(404);
    await signIn('/admin-classic').expect(404);
});
test('the old /admin-next address redirects', async () => {
    for (const p of ['/admin-next', '/admin-next/', '/admin-next/x']) await request(app).get(p).expect(302).expect('Location', '/admin/');
});
test('the /admin API works, an unknown API path is not the app shell, and the classic scripts are not served there', async () => {
    const r = await signIn('/admin').expect(200);
    expect(r.headers['set-cookie'][0]).toContain('Path=/admin;');
    const miss = await request(app).get('/admin/api/nope').set('Cookie', r.headers['set-cookie'][0].split(';')[0]);
    expect(miss.status).toBe(404);
    const js = await request(app).get('/admin/app.js');
    expect(js.text || '').not.toContain('domainState');
});
test('enabled: classic pages and their own cookie work; classic consent alone also enables it', async () => {
    process.env.ADMIN_CLASSIC_UI = 'on';
    await request(app).get('/admin-classic/').expect(200);
    await request(app).get('/admin-classic').expect(302).expect('Location', '/admin-classic/');
    const r = await signIn('/admin-classic').expect(200);
    expect(r.headers['set-cookie'][0]).toContain('Path=/admin-classic;');
    delete process.env.ADMIN_CLASSIC_UI;
    process.env.OAUTH_CONSENT_UI = 'classic';
    await request(app).get('/admin-classic/consent.html').expect(200);
    delete process.env.OAUTH_CONSENT_UI;
});
