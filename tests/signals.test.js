process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'signals-test-admin-key-0123456789abcdef';
process.env.HUB_PUBLIC_URL = 'https://hub.example.test';

// Work signals: who may send them, what is kept of a folder, and what is given away. Every name in this file is invented.
const request = require('supertest');
const app = require('../app');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const keyLimits = require('../middleware/keyLimits');
const machines = require('../services/machines');
const oauth = require('../services/oauth');
const projects = require('../services/projects');
const signals = require('../services/signals');
const signalKeys = require('../services/signalKeys');

const conn = () => db.get();
const MIN = 60000;
const T = Date.now();
const ME = { id: 1, agent: 'quill' };
const ev = (id, more = {}) => ({ id, state: 'start', ago: 0, kind: 'testing', folder: null, sub: false, ...more });
const send = (events, now = T, machine = 'fernbox', key = ME) => signals.record(conn(), key, { machine, events }, now);
const at = (folder, machine = 'fernbox') => { signals.reset(); send([ev('a', { folder })], T, machine); return signals.recent('quill', T)[0]; };
let star;

beforeAll(() => {
    machines.create(conn(), { name: 'Fernbox', kind: 'device', aliases: ['fern-lan'] }, 'seed');
    machines.create(conn(), { name: 'Mossbox', kind: 'device' }, 'seed');
    projects.create(conn(), { title: 'Quillfern Tools', status: 'active', locations: [{ host: 'Fernbox', path: '/srv/a/personal-apis/' }] }, 'seed');
    projects.create(conn(), { title: 'Inner Moss', status: 'active', locations: [{ host: 'Fernbox', path: '/srv/a/personal-apis/plugins/moss' }] }, 'seed');
    projects.create(conn(), { title: 'Root Trap', status: 'active', locations: [{ host: 'Fernbox', path: '/' }] }, 'seed');
    star = apiKeys.create(conn(), { name: 'quill', scopes: ['*', 'lifelog:*', 'papers:*'] }).key;
});
beforeEach(() => { signals.reset(); keyLimits.reset(); conn().exec('DELETE FROM signal_keys; DELETE FROM audit_log; DELETE FROM live_agents;'); });

const post = (token, body = { machine: 'fernbox', events: [ev('a')] }) => {
    const r = request(app).post('/hub/signals');
    if (token) r.set('Authorization', `Bearer ${token}`);
    return r.send(body);
};
const make = () => signalKeys.create(conn(), { agent: 'quill', label: 'fernbox' });
function appToken() { // a signed-in app with everything granted
    const now = new Date();
    const hash = require('crypto').createHash('sha256').update('hat_invented').digest('hex');
    conn().prepare("INSERT OR IGNORE INTO oauth_clients (client_id, name, redirect_uris, metadata, created_at) VALUES ('c1', 'Mossy', '[]', '{}', ?)").run(now.toISOString());
    if (!conn().prepare('SELECT 1 FROM oauth_tokens WHERE token_hash = ?').get(hash)) {
        const grant = Number(conn().prepare("INSERT INTO oauth_grants (client_id, scopes, created_at) VALUES ('c1', '[\"*\"]', ?)").run(now.toISOString()).lastInsertRowid);
        conn().prepare("INSERT INTO oauth_tokens (token_hash, kind, grant_id, client_id, created_at, expires_at) VALUES (?, 'access', ?, 'c1', ?, ?)").run(hash, grant, now.toISOString(), new Date(now.getTime() + 3600000).toISOString());
    }
    return 'hat_invented';
}

describe('who may send', () => {
    test('a signal token sends, and an API key, an app token or none does not', async () => {
        expect((await post(make().token)).status).toBe(204);
        expect(oauth.keyForAccessToken(conn(), appToken()).name).toBe('oauth: Mossy');
        expect(apiKeys.verify(conn(), star)).toBeTruthy();
        for (const t of [null, star, 'hat_invented', 'sig_wrong']) expect((await post(t)).status).toBe(401);
        expect((await request(app).post('/hub/signals').set('x-api-key', make().token).send({})).status).toBe(401);
        expect(signals.recent('quill')).toHaveLength(1);
    });
    test('a signal token opens nothing else', async () => {
        const { token } = make();
        const tries = [['get', '/hub/timezone'], ['post', '/hub/mcp'], ['get', '/hub/digests'], ['put', '/hub/upload'], ['get', '/admin/api/signals'], ['get', '/live/data'], ['get', '/kerkarcreations/attendance/get']];
        for (const [method, url] of tries) {
            keyLimits.reset();
            const res = await request(app)[method](url).set('Authorization', `Bearer ${token}`).set('X-Requested-With', 'hub-admin').send(method === 'get' ? undefined : {});
            expect([url, res.status]).toEqual([url, 401]);
        }
        expect(apiKeys.verify(conn(), token)).toBeNull();
        expect(oauth.keyForAccessToken(conn(), token)).toBeNull();
    });
    test('a token follows its key: renamed with it, over when it ends, and an ended one never locks the address out', async () => {
        const k = apiKeys.create(conn(), { name: 'lark', scopes: ['notes:read'] });
        const { token } = signalKeys.create(conn(), { agent: 'lark', label: 'fernbox' });
        apiKeys.update(conn(), k.id, { name: 'lark two' });
        await post(token).expect(204);
        expect(signals.agents()).toEqual(['lark two']);
        apiKeys.revoke(conn(), k.id);
        for (let i = 0; i < 25; i += 1) await post(token).expect(401);
        await post(make().token).expect(204);
    });
    test('the tokens of a key or an app that ended stay ended when the name comes back', async () => {
        const k = apiKeys.create(conn(), { name: 'wren', scopes: ['notes:read'] });
        const { token } = signalKeys.create(conn(), { agent: 'wren', label: 'fernbox' });
        const mine = make().token;
        apiKeys.revoke(conn(), k.id);
        apiKeys.create(conn(), { name: 'wren', scopes: ['notes:read'] });
        await post(token).expect(401);
        expect(signalKeys.list(conn(), 'wren')[0].revoked_at).toBeTruthy();
        await post(mine).expect(204); // the others go on
        conn().prepare("INSERT INTO oauth_clients (client_id, name, redirect_uris, metadata, created_at) VALUES ('c9', 'Thrush', '[]', '{}', 'x')").run();
        const signIn = () => Number(conn().prepare("INSERT INTO oauth_grants (client_id, scopes, created_at) VALUES ('c9', '[]', 'x')").run().lastInsertRowid);
        const [one, two] = [signIn(), signIn()];
        const app_ = signalKeys.create(conn(), { agent: 'oauth: Thrush', label: 'fernbox' }).token;
        oauth.revokeGrant(conn(), two);
        await post(app_).expect(204); // still signed in once
        oauth.revokeGrant(conn(), one);
        signIn();
        await post(app_).expect(401);
    });
    test('a revoked token stops at once', async () => {
        const k = make();
        expect((await post(k.token)).status).toBe(204);
        signalKeys.revoke(conn(), k.id);
        expect((await post(k.token)).status).toBe(401);
        expect(() => signalKeys.revoke(conn(), k.id)).toThrow('No active token');
    });
    test('wrong tokens count with wrong API keys, and then a right one waits too', async () => {
        const k = make();
        for (let i = 0; i < 10; i++) await post('sig_wrong');
        for (let i = 0; i < 10; i++) await request(app).get('/hub/timezone').set('x-api-key', 'pak_wrong');
        const res = await post(k.token);
        expect(res.status).toBe(429);
        expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    });
    test('one token sends 120 calls a minute, another is not held up by it', async () => {
        const [a, b] = [make(), make()];
        for (let i = 0; i < 120; i++) expect((await post(a.token)).status).toBe(204);
        expect((await post(a.token)).status).toBe(429);
        expect((await post(b.token)).status).toBe(204);
    });
});

describe('what is sent', () => {
    test('a wrong body is 400 and a large one 413', async () => {
        const { token } = make();
        for (const body of [{}, { machine: 'x' }, { machine: '', events: [ev('a')] }, { machine: 'x', events: [] }, { machine: 'x', events: Array.from({ length: 41 }, (_, i) => ev(`e${i}`)) }, [1]]) expect((await post(token, body)).status).toBe(400);
        const raw = await request(app).post('/hub/signals').set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/json').send('{"machine": /secret/place');
        expect(raw.status).toBe(400);
        expect(raw.text).not.toContain('secret');
        expect((await post(token, { machine: 'x', events: [ev('a', { folder: `/${'x'.repeat(17000)}` })] })).status).toBe(413);
    });
    test('wrong events are skipped, the others count', () => {
        send([null, 3, ev('a b'), ev('x'.repeat(41)), ev('k', { kind: 'cooking' }), ev('s', { state: 'pause' }), ev('n', { ago: -1 }), ev('o', { ago: 3600001 }), ev('t', { ago: '5' }), ev('good', { sub: true })]);
        expect(signals.recent('quill', T)).toEqual([{ n: expect.any(Number), kind: 'testing', project: null, folder: null, sub: true, at: T, ms: null, running: true }]);
    });
    test('the mark of a helper is kept for the feed only, and a wrong one is dropped without its event', () => {
        const wrong = ['', 'x'.repeat(17), 'ABCD', 'a-b', 'a b', 'ab\n', 7, null, { a: 1 }, ['ab']];
        send([ev('good', { sub: true, by: 'cafe1234' }), ev('own', { by: 'beef5678' }), ...wrong.map((by, i) => ev(`w${i}`, { sub: true, by }))], Date.now());
        const by = signals.steps('quill').map((e) => e.by);
        expect(by).toHaveLength(12);
        expect(by.filter(Boolean)).toEqual(['cafe1234']); // `by` without sub is nobody's mark
        const screen = { titles: true, notes: true, personal: true };
        const out = JSON.stringify([signals.recent('quill'), signals.now('quill'), signals.forScreen(conn(), screen)]);
        expect(out).toContain('"sub":true');
        expect(out).not.toMatch(/cafe1234|beef5678|"by"/);
    });
    test('an end joins its start, by token', () => {
        send([ev('a', { ago: 5000 })]);
        send([ev('a', { state: 'end', ago: 1000 })], T, 'fernbox', { id: 2, agent: 'quill' });
        expect(signals.recent('quill', T).filter((e) => e.running)).toHaveLength(1);
        send([ev('a', { state: 'end', ago: 2000 }), ev('a', { state: 'end', ago: 0 })]);
        expect(signals.recent('quill', T).find((e) => e.at === T - 5000)).toMatchObject({ ms: 3000, running: false });
        expect(signals.now('quill', T)).toBeNull();
    });
    test('an end alone has no length, and gets it when its start comes late', () => {
        send([ev('a', { state: 'end', ago: 1000 })]);
        expect(signals.recent('quill', T)).toMatchObject([{ ms: null, running: false }]);
        send([ev('a', { ago: 4000 })]);
        expect(signals.recent('quill', T)).toMatchObject([{ ms: 3000, running: false }]);
    });
    test('a start is over after 15 minutes, a late end still gives the length, and all is gone after an hour', () => {
        send([ev('a')]);
        expect(signals.now('quill', T + 15 * MIN - 1)).toMatchObject({ kind: 'testing' });
        expect(signals.now('quill', T + 15 * MIN)).toBeNull();
        expect(signals.recent('quill', T + 15 * MIN)).toMatchObject([{ ms: null, running: false }]);
        send([ev('a', { state: 'end' })], T + 20 * MIN);
        expect(signals.recent('quill', T + 20 * MIN)).toMatchObject([{ ms: 20 * MIN }]);
        expect(signals.recent('quill', T + 80 * MIN)).toHaveLength(1);
        expect(signals.recent('quill', T + 80 * MIN + 1)).toEqual([]);
        expect(signals.agents(T + 80 * MIN + 1)).toEqual([]);
    });
    test('at most 600 entries of an agent and 50 agents, the oldest go', () => {
        for (let i = 0; i < 16; i++) send(Array.from({ length: 40 }, (_, j) => ev(`e${i}-${j}`)), T + i);
        expect(signals.recent('quill', T + 20)).toHaveLength(600);
        expect(signals.recent('quill', T + 20)[599].at).toBe(T + 1);
        for (let i = 0; i < 50; i++) send([ev('a')], T + 100 + i, 'fernbox', { id: 9, agent: `agent ${i}` });
        expect(signals.agents(T + 200)).toHaveLength(50);
        expect(signals.recent('quill', T + 200)).toEqual([]);
    });
});

describe('folders', () => {
    const known = { slug: 'quillfern-tools', title: 'Quillfern Tools' };
    test('a folder in a project keeps the project and three folders inside', () => {
        expect(at('/srv/a/personal-apis')).toMatchObject({ project: known, folder: null });
        expect(at('/srv/a/personal-apis/services/mcp/x/y')).toMatchObject({ project: known, folder: 'services/mcp/x' });
        expect(at('/srv//a/./personal-apis/ser\u0007vi\u202eces/')).toMatchObject({ project: known, folder: 'services' });
    });
    test('the longest location wins', () => {
        expect(at('/srv/a/personal-apis/plugins/moss/src')).toMatchObject({ project: { title: 'Inner Moss' }, folder: 'src' });
        expect(at('/srv/a/personal-apis/plugins/mossy')).toMatchObject({ project: known, folder: 'plugins/mossy' });
    });
    test('the machine goes by name or alias, in any case', () => {
        for (const m of ['FERNBOX', 'Fern-LAN']) expect(at('/srv/a/personal-apis', m).project).toEqual(known);
        for (const m of ['mossbox', 'nowhere', '1']) expect(at('/srv/a/personal-apis', m).project).toBeNull();
    });
    test('any other path leaves only the kind', () => {
        for (const f of ['/srv/a/personal-apis-old', '/srv/a', '/home/hidden/diary', '/srv/a/personal-apis/../hidden', '/srv/a/personal-apis/.\u0000./hidden', 'srv/a/personal-apis', '/', 7, { a: 1 }, `/srv/a/personal-apis/${'x'.repeat(1000)}`]) expect(at(f)).toEqual({ n: expect.any(Number), kind: 'testing', project: null, folder: null, sub: false, at: T, ms: null, running: true });
    });
});

describe('what comes out', () => {
    let cookie;
    const admin = (method, url) => request(app)[method](`/admin/api${url}`).set('Cookie', cookie).set('X-Requested-With', 'hub-admin');
    beforeAll(async () => {
        const res = await request(app).post('/admin/api/login').set('X-Requested-With', 'hub-admin').send({ key: process.env.ADMIN_KEY });
        cookie = res.headers['set-cookie'][0].split(';')[0];
    });

    test('no answer holds an unknown path, and a signal writes nothing but last_used_at, once a minute', async () => {
        const { token, id } = make();
        const tables = conn().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name);
        const dump = () => Object.fromEntries(tables.map((t) => [t, JSON.stringify(conn().prepare(`SELECT * FROM "${t}"`).all())]));
        const before = dump();
        const sent = await post(token, { machine: 'fernbox', events: [ev('a', { folder: '/home/hidden/diary' }), ev('b', { folder: '/srv/a/personal-apis/services' })] });
        expect(sent.status).toBe(204);
        expect(sent.text).toBe('');
        const after = dump();
        expect(tables.filter((t) => before[t] !== after[t])).toEqual(['signal_keys']);
        expect({ ...JSON.parse(after.signal_keys)[0], last_used_at: null }).toEqual(JSON.parse(before.signal_keys)[0]);
        await post(token);
        expect(dump()).toEqual(after);
        const used = () => conn().prepare('SELECT last_used_at FROM signal_keys WHERE id = ?').get(id).last_used_at;
        const first = used();
        signalKeys.verify(conn(), token, Date.parse(first) + MIN);
        expect(used()).toBe(first);
        signalKeys.verify(conn(), token, Date.parse(first) + MIN + 1);
        expect(used()).not.toBe(first);

        const res = await admin('get', '/signals');
        expect(res.body.agents).toMatchObject([{ agent: 'quill', now: { running: true } }]);
        expect(res.body.agents[0].recent.map((e) => e.folder).sort()).toEqual([null, 'services'].sort());
        expect(res.text).not.toMatch(/hidden|diary|srv/);
    });
    test('the admin answer has no marks of helpers', async () => {
        send([ev('a', { sub: true, by: 'cafe1234' })], Date.now());
        const { body } = await admin('get', '/signals');
        expect(body.agents[0].recent[0].sub).toBe(true);
        expect(JSON.stringify(body)).not.toMatch(/cafe1234|"by"/);
    });
    test('the admin answer has the last 50', async () => {
        send(Array.from({ length: 40 }, (_, j) => ev(`a${j}`)), Date.now());
        send(Array.from({ length: 40 }, (_, j) => ev(`b${j}`)), Date.now());
        expect((await admin('get', '/signals')).body.agents[0].recent).toHaveLength(50);
    });
    test('tokens are made for an agent that exists, shown once, and the log has ids and the agent', async () => {
        appToken();
        const made = await admin('post', '/signal-keys').send({ agent: 'oauth: Mossy', label: ' the  laptop ' });
        expect(made.status).toBe(201);
        expect(made.body).toMatchObject({ agent: 'oauth: Mossy', label: 'the laptop' });
        expect(made.body.token).toMatch(/^sig_/);
        expect((await admin('post', '/signal-keys').send({ agent: 'nobody', label: 'x' })).status).toBe(400);
        expect((await admin('post', '/signal-keys').send({ agent: 'quill', label: ' ' })).status).toBe(400);
        const list = await admin('get', `/signal-keys?agent=${encodeURIComponent('oauth: Mossy')}`);
        expect(list.body.keys).toHaveLength(1);
        expect((await admin('get', '/signal-keys?agent=quill')).body.keys).toEqual([]);
        expect((await admin('delete', `/signal-keys/${made.body.id}`)).status).toBe(200);
        expect((await admin('delete', `/signal-keys/${made.body.id}`)).status).toBe(404);
        const rows = conn().prepare('SELECT action, detail FROM audit_log ORDER BY id').all();
        expect(rows.map((r) => [r.action, JSON.parse(r.detail)])).toEqual(['key_signal_created', 'key_signal_revoked'].map((a) => [a, { id: made.body.id, agent: 'oauth: Mossy' }]));
        const stored = JSON.stringify([rows, conn().prepare('SELECT * FROM signal_keys').all(), list.body]);
        expect(stored).not.toContain(made.body.token);
        expect(stored.match(/key_hash/g)).toHaveLength(1); // the table's own column, not in the list
    });
    test('at most ten live tokens for one agent', () => {
        for (let i = 0; i < 10; i++) make();
        expect(make).toThrow('10 tokens already');
    });

    test('a live screen gets no names without titles, and never an agent that is switched off', () => {
        send([ev('a', { folder: '/srv/a/personal-apis/services' })]);
        send([ev('a')], T, 'fernbox', { id: 2, agent: 'oauth: Mossy' });
        const all = { titles: true, notes: true, personal: true };
        const open = signals.forScreen(conn(), all, T);
        expect(open.map((a) => a.name)).toEqual(['Mossy', 'Quill']);
        expect(open[1]).toMatchObject({ key: 'quill', now: { project: { title: 'Quillfern Tools' }, folder: 'services' }, recent: [{ folder: 'services' }] });
        const closed = signals.forScreen(conn(), { ...all, titles: false }, T);
        expect(closed[1]).toMatchObject({ now: { kind: 'testing', project: null, folder: null } });
        expect(JSON.stringify(closed)).not.toMatch(/quillfern|services/i);
        expect(conn().prepare('SELECT COUNT(*) AS n FROM live_agents').get().n).toBe(0); // looking writes nothing
        conn().prepare("INSERT INTO live_agents (key_name, colour, shown) VALUES ('quill', 0, 0)").run();
        expect(signals.forScreen(conn(), all, T).map((a) => a.key)).toEqual(['oauth: Mossy']);
    });
});

test('a folder that comes only with a late start still counts, and a drive letter may be written either way', () => {
    signals.reset();
    send([ev('late', { state: 'end' })]);
    send([ev('late', { folder: '/srv/a/personal-apis/services', ago: 500 })]);
    expect(signals.recent('quill', T)[0]).toMatchObject({ project: { title: 'Quillfern Tools' }, folder: 'services', ms: 500 });
    projects.create(conn(), { title: 'Drive Moss', status: 'active', locations: [{ host: 'Fernbox', path: 'C:\\Moss' }] }, 'seed');
    expect(at('c:\\Moss\\src')).toMatchObject({ project: { title: 'Drive Moss' }, folder: 'src' });
});

test('a short step that lost its end is not believed for long, a test is', () => {
    signals.reset();
    send([ev('a', { kind: 'editing' }), ev('b', { kind: 'testing' })]);
    const running = (min) => signals.recent('quill', T + min * MIN).filter((e) => e.running).map((e) => e.kind).sort();
    expect([running(1), running(3), running(16)]).toEqual([['editing', 'testing'], ['testing'], []]);
});
