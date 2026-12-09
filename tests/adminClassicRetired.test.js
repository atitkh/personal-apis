// The classic /admin pages are retired: they redirect to /admin-next/. /admin/api stays; ADMIN_CLASSIC_UI=on brings the pages back.
process.env.ADMIN_KEY = 'retired-test-admin-key-0123456789abcdef';
process.env.HUB_DB_FILE = ':memory:';
delete process.env.ADMIN_CLASSIC_UI;
delete process.env.OAUTH_CONSENT_UI;

const request = require('supertest');
const app = require('../app');

test('classic pages redirect to /admin-next/', async () => {
    for (const p of ['/admin', '/admin/', '/admin/app.js', '/admin/consent.html']) {
        await request(app).get(p).expect(302).expect('Location', '/admin-next/');
    }
});
test('the API the new UI uses is untouched', async () => {
    const r = await request(app).get('/admin/api/session');
    expect(r.status).not.toBe(302);
});
test('rollback: ADMIN_CLASSIC_UI=on serves the classic page, and classic consent keeps its page', async () => {
    process.env.ADMIN_CLASSIC_UI = 'on';
    await request(app).get('/admin/').expect(200);
    delete process.env.ADMIN_CLASSIC_UI;
    await request(app).get('/admin/').expect(302);
    process.env.OAUTH_CONSENT_UI = 'classic';
    await request(app).get('/admin/consent.html').expect(200);
    delete process.env.OAUTH_CONSENT_UI;
});
