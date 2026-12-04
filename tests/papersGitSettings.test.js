// Papers git sync settings: token resolution, url rules, the admin routes and the read/write test against a local bare repo.
const KEY = 'g'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_DB_FILE = ':memory:';
process.env.HUB_SECRET_KEY = 'test-secret-key-for-papers-git';

const pg = require('../services/papersGit');
const tokens = require('../services/papersGitToken');
const settings = require('../services/settings');
const { makeHub } = require('./fixtures/papersRepo');
const request = require('supertest');
const hubDb = require('../db');
const app = require('../app');

const TOKEN = 'stored-SECRET-token-123';
const GITEA = 'gitea-SECRET-token-456';
const BASE = 'http://host.docker.internal:9999';

describe('token and remote resolution', () => {
    let db;
    beforeEach(() => { db = hubDb.get(); db.prepare('DELETE FROM hub_settings').run(); });
    const env = { GITEA_ACCESS_TOKEN: GITEA };
    const cfg = (e = env) => pg.config(db, { env: e });

    test('stored, then PAPERS_GIT_TOKEN, then GITEA_ACCESS_TOKEN', () => {
        const both = { ...env, PAPERS_GIT_TOKEN: 'papers-env-token' };
        expect(cfg()).toMatchObject({ remote: `${BASE}/atitkh/Papers-Hub.git`, token: GITEA });
        expect(cfg(both).token).toBe('papers-env-token');
        tokens.set(db, TOKEN);
        expect(cfg(both)).toMatchObject({ token: TOKEN, tokenSource: 'stored' });
    });

    test('the Gitea env token is not sent to a foreign host or over another scheme', () => {
        for (const url of ['https://github.com/o/r.git', 'https://host.docker.internal:9999/o/r.git']) {
            settings.set(db, 'papers.remote_url', url);
            expect(cfg()).toMatchObject({ remote: url, token: null, tokenSource: 'none' });
        }
        settings.set(db, 'papers.remote_url', `${BASE}/o/r.git`);
        expect(cfg().token).toBe(GITEA);
        expect(cfg({ ...env, PAPERS_REMOTE: 'https://elsewhere.example/o/r.git' }).remote).toBe(`${BASE}/o/r.git`);
    });

    test('urls with credentials, other schemes or queries are rejected without echoing them', () => {
        for (const bad of [`https://u:${TOKEN}@github.com/o/r.git`, `https://${TOKEN}@github.com/o/r.git`, 'https://@github.com/o/r', 'ssh://git@github.com/o/r', 'git@github.com:o/r.git', 'file:///tmp/r', `https://github.com/o/r?t=${TOKEN}`, 'https://github.com']) {
            let message = 'accepted';
            try { settings.set(db, 'papers.remote_url', bad); } catch (e) { message = e.message; }
            expect(message).toMatch(/Repository URL/);
            expect(message).not.toContain(TOKEN);
        }
        expect(settings.get(db, 'papers.remote_url')).toBe('');
    });

    test('redact removes the token raw and base64', () => {
        const b64 = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
        expect(pg.redact(`a ${TOKEN} b ${b64}`, { token: TOKEN })).toBe('a *** b ***');
    });
});

describe('admin routes', () => {
    const H = { 'X-Requested-With': 'hub-admin' };
    const URL_ = '/admin/api/settings/papers-git';
    let agent;
    beforeAll(async () => {
        agent = request.agent(app);
        await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
    });
    beforeEach(() => { pg.resetForTests(); hubDb.get().prepare('DELETE FROM hub_settings').run(); });
    afterAll(() => hubDb.close());

    test('needs an admin session and the header; the token is saved, never returned or audited, and can be removed', async () => {
        await request(app).get(URL_).expect(401);
        await agent.put(URL_).send({ push: true }).expect(403);
        const put = await agent.put(URL_).set(H).send({ remote_url: 'https://github.com/o/r.git', push: true, fetch_minutes: 9, token: TOKEN }).expect(200);
        expect(put.body).toMatchObject({ remote_url: 'https://github.com/o/r.git', effective_remote: 'https://github.com/o/r.git', push: true, fetch_minutes: 9, token: { source: 'stored', can_store: true } });
        const got = await agent.get(URL_).expect(200);
        const rows = JSON.stringify(hubDb.get().prepare('SELECT * FROM audit_log').all()) + JSON.stringify(hubDb.get().prepare('SELECT * FROM hub_settings').all());
        for (const text of [put.text, got.text, rows]) expect(text).not.toContain(TOKEN);
        const gone = await agent.delete(`${URL_}/token`).set(H).expect(200);
        expect(gone.body.token.source).not.toBe('stored');
    });

    test('a url with credentials is refused and nothing else in the body is saved', async () => {
        const r = await agent.put(URL_).set(H).send({ push: true, remote_url: `https://u:${TOKEN}@github.com/o/r.git` }).expect(400);
        expect(r.body.field).toBe('remote_url');
        expect(r.text).not.toContain(TOKEN);
        expect((await agent.get(URL_)).body).toMatchObject({ remote_url: '', push: false });
    });
});

describe('testing the remote', () => {
    let hub;
    beforeEach(() => { pg.resetForTests(); hub = makeHub(); });
    afterEach(() => hub.cleanup());
    const cfg = (remote) => pg.config(null, { dir: hub.dir, remote, push: false, env: {} });

    test('a local bare repo reads and writes; a missing one says why', async () => {
        expect(await pg.testRemote(cfg(hub.remote))).toEqual({ read: 'ok', write: 'ok' });
        const r = await pg.testRemote(cfg(`${hub.remote}-missing`));
        expect(r.read).not.toBe('ok');
        expect(r.write).not.toBe('ok');
        expect(await pg.testRemote(cfg(null))).toEqual({ read: 'not_configured', write: 'not_configured' });
    });
});
