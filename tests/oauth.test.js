// OAuth for /hub/mcp (services/oauth.js, routes/oauth.js, routes/admin/api/oauth.js): metadata, registration, the PKCE
// flow through the consent page, tokens on /hub/mcp (never on REST), refresh rotation and reuse, revocation, the
// scope clamp, and that everything is absent while HUB_PUBLIC_URL is unset.
const KEY = 'o'.repeat(40);
process.env.ADMIN_KEY = KEY;
process.env.HUB_PUBLIC_URL = 'http://localhost';
process.env.HUB_SECRET_KEY = process.env.HUB_SECRET_KEY || 'k'.repeat(40);

const crypto = require('crypto');
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const audit = require('../services/audit');
const domains = require('../services/domains');
const keyLimits = require('../middleware/keyLimits');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
const BASE = 'http://localhost';
const RESOURCE = `${BASE}/hub/mcp`;
const REDIRECT = 'http://127.0.0.1:33418/callback';

let admin;
beforeAll(async () => {
    admin = request.agent(app);
    await admin.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => db.close());
afterEach(() => {
    process.env.HUB_PUBLIC_URL = BASE;
    keyLimits.reset();
    for (const name of domains.names()) {
        domains.setEnabled(db.get(), name, true, 'test');
        domains.setMcpMode(db.get(), name, 'read', 'test');
    }
});

const b64url = (buf) => buf.toString('base64url');
const pkce = () => {
    const verifier = b64url(crypto.randomBytes(32));
    return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) };
};

const register = (body = {}) => request(app).post('/register').send({
    client_name: 'Test app', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', ...body,
});

function authorize(clientId, { challenge, state = 'st-1', resource = RESOURCE, extra = {} } = {}) {
    const q = {
        response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge,
        code_challenge_method: 'S256', state, ...(resource ? { resource } : {}), ...extra,
    };
    return request(app).get('/authorize').query(q);
}

// The consent page takes ?req=<id> in the query (classic) or in the hash route (#/consent?req=, the React admin).
const reqIdOf = (location) => { const u = new URL(location); return u.searchParams.get('req') || new URLSearchParams(u.hash.split('?')[1] || '').get('req'); };

const token = (form) => request(app).post('/token').type('form').send(form);

// Register (or reuse one shared client: the SDK allows 20 registrations an hour per address), authorize, approve with
// `scopes` (default: what the page ticks), exchange the code.
let shared = null;
async function connect({ scopes, name } = {}) {
    let client;
    if (name) client = (await register({ client_name: name }).expect(201)).body;
    else client = shared || (shared = (await register().expect(201)).body);
    const p = pkce();
    const auth = await authorize(client.client_id, { challenge: p.challenge }).expect(302);
    const id = reqIdOf(auth.headers.location);
    const pending = (await admin.get(`/admin/api/oauth/pending/${id}`).expect(200)).body;
    const pick = scopes || pending.choices.read.filter((c) => c.checked).map((c) => c.scope);
    const approved = (await admin.post(`/admin/api/oauth/pending/${id}/approve`).set(H).send({ scopes: pick }).expect(200)).body;
    const back = new URL(approved.redirect);
    const code = back.searchParams.get('code');
    const tokens = (await token({ grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: client.client_id, redirect_uri: REDIRECT }).expect(200)).body;
    return { client, tokens, pending, back, code, verifier: p.verifier };
}

const rpc = (bearer, method, params = {}) => {
    const r = request(app).post('/hub/mcp')
        .set('Accept', 'application/json, text/event-stream')
        .set('Content-Type', 'application/json');
    if (bearer) r.set('Authorization', `Bearer ${bearer}`);
    return r.send({ jsonrpc: '2.0', id: 1, method, params });
};
const toolNames = async (bearer) => (await rpc(bearer, 'tools/list').expect(200)).body.result.tools.map((t) => t.name).sort();
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('oauth: off', () => {
    test('without HUB_PUBLIC_URL every OAuth path is absent and /hub/mcp answers as before', async () => {
        delete process.env.HUB_PUBLIC_URL;
        await request(app).get('/.well-known/oauth-authorization-server').expect(404);
        await request(app).get('/.well-known/oauth-protected-resource/hub/mcp').expect(404);
        await request(app).post('/register').send({ redirect_uris: [REDIRECT] }).expect(404);
        await request(app).get('/authorize').expect(404);
        await request(app).post('/token').expect(404);
        const res = await rpc(null, 'tools/list').expect(401);
        expect(res.headers['www-authenticate']).toBeUndefined();
        await admin.get('/admin/api/oauth/pending/x').expect(404);
        expect((await admin.get('/admin/api/oauth/apps').expect(200)).body.enabled).toBe(false);
    });

    test('without ADMIN_KEY OAuth is off too', async () => {
        process.env.ADMIN_KEY = 'short';
        try {
            await request(app).get('/.well-known/oauth-authorization-server').expect(404);
        } finally {
            process.env.ADMIN_KEY = KEY;
        }
    });
});

describe('oauth: metadata and challenge', () => {
    test('authorization server metadata comes from the SDK, with S256 and the root endpoints', async () => {
        const m = (await request(app).get('/.well-known/oauth-authorization-server').expect(200)).body;
        expect(m.issuer).toBe(`${BASE}/`);
        expect(m.authorization_endpoint).toBe(`${BASE}/authorize`);
        expect(m.token_endpoint).toBe(`${BASE}/token`);
        expect(m.registration_endpoint).toBe(`${BASE}/register`);
        expect(m.revocation_endpoint).toBe(`${BASE}/revoke`);
        expect(m.code_challenge_methods_supported).toEqual(['S256']);
        expect(m.scopes_supported).not.toContain('*');
        expect(m.scopes_supported).toContain('digests:read');
    });

    test('protected resource metadata, path-aware and plain, names /hub/mcp', async () => {
        for (const path of ['/.well-known/oauth-protected-resource/hub/mcp', '/.well-known/oauth-protected-resource']) {
            const m = (await request(app).get(path).expect(200)).body;
            expect(m.resource).toBe(RESOURCE);
            expect(m.authorization_servers).toEqual([`${BASE}/`]);
        }
    });

    test('a 401 from /hub/mcp points at the resource metadata', async () => {
        const res = await rpc(null, 'tools/list').expect(401);
        expect(res.headers['www-authenticate']).toBe(`Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/hub/mcp"`);
        const bad = await rpc('hat_nope', 'tools/list').expect(401);
        expect(bad.headers['www-authenticate']).toMatch(/^Bearer error="invalid_token".*resource_metadata=/);
        const badKey = await rpc('pak_nope', 'tools/list').expect(401);
        expect(badKey.headers['www-authenticate']).toMatch(/resource_metadata=/);
    });

    test('pak_ keys keep working on /hub/mcp, without the challenge header', async () => {
        const k = apiKeys.create(db.get(), { name: 'oauth-era-key', scopes: 'digests:read, overview:read' });
        const res = await rpc(k.key, 'tools/list').expect(200);
        expect(res.headers['www-authenticate']).toBeUndefined();
        expect(res.body.result.tools.map((t) => t.name)).toContain('digests');
    });
});

describe('oauth: registration', () => {
    test('clients are public: no secret is kept or returned, even when one is asked for', async () => {
        const c = (await register({ token_endpoint_auth_method: 'client_secret_post' }).expect(201)).body;
        expect(c.client_id).toBeTruthy();
        expect(c.client_secret).toBeUndefined();
        expect(c.token_endpoint_auth_method).toBe('none');
        const row = db.get().prepare('SELECT metadata FROM oauth_clients WHERE client_id = ?').get(c.client_id);
        expect(row.metadata).not.toMatch(/client_secret"/);
        expect(audit.recent(db.get(), 20).some((e) => e.action === 'oauth_client_registered' && e.detail.client_id === c.client_id)).toBe(true);
    });

    test.each([
        ['http on a public host', 'http://evil.example/cb'],
        ['a custom scheme', 'myapp://cb'],
        ['a fragment', 'https://ok.example/cb#x'],
    ])('a redirect URI with %s is refused', async (what, uri) => {
        const res = await register({ redirect_uris: [uri] }).expect(400);
        expect(res.body.error).toBe('invalid_client_metadata');
    });

    test('https and loopback http redirect URIs are accepted', async () => {
        await register({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback', 'http://localhost:6274/cb', 'http://[::1]/cb'] }).expect(201);
    });

    test('at most 50 clients; ones never approved go after 7 days', async () => {
        const conn = db.get();
        const old = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
        const have = conn.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get().n;
        const ins = conn.prepare("INSERT INTO oauth_clients (client_id, name, redirect_uris, metadata, created_at) VALUES (?, 'filler', '[]', '{}', ?)");
        for (let i = have; i < 50; i += 1) ins.run(`filler-${i}`, new Date().toISOString());
        expect((await register().expect(400)).body.error_description).toMatch(/Too many/);
        conn.prepare("UPDATE oauth_clients SET created_at = ? WHERE client_id LIKE 'filler-%'").run(old);
        await register().expect(201);
        expect(conn.prepare("SELECT COUNT(*) AS n FROM oauth_clients WHERE client_id LIKE 'filler-%'").get().n).toBe(0);
    });
});

describe('oauth: authorize and consent', () => {
    let client;
    beforeAll(async () => { client = (await register().expect(201)).body; });

    test('authorize sends the browser to the new consent view by default', async () => {
        delete process.env.OAUTH_CONSENT_UI;
        const res = await authorize(client.client_id, { challenge: pkce().challenge }).expect(302);
        expect(res.headers.location).toMatch(new RegExp(`^${BASE}/admin/#/consent\\?req=[^&]+$`));
        expect(reqIdOf(res.headers.location)).toBeTruthy();
    });

    test('OAUTH_CONSENT_UI=classic sends it to the old consent page', async () => {
        process.env.OAUTH_CONSENT_UI = 'classic';
        try {
            const res = await authorize(client.client_id, { challenge: pkce().challenge }).expect(302);
            expect(res.headers.location).toMatch(new RegExp(`^${BASE}/admin-classic/consent\\.html\\?req=`));
        } finally {
            delete process.env.OAUTH_CONSENT_UI;
        }
    });

    test('the new admin is served with framing and content-type protection', async () => {
        for (const path of ['/admin/', '/admin/index.html']) {
            const res = await request(app).get(path).expect(200);
            expect(res.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
            expect(res.headers['content-security-policy']).toMatch(/frame-src 'self'/);
            expect(res.headers['content-security-policy']).not.toMatch(/unsafe-eval|https?:/);
            expect(res.headers['x-frame-options']).toBe('DENY');
            expect(res.headers['x-content-type-options']).toBe('nosniff');
            expect(res.headers['referrer-policy']).toBe('no-referrer');
        }
    });

    test('the consent page itself is served by the dashboard', async () => {
        process.env.OAUTH_CONSENT_UI = 'classic';
        const res = await request(app).get('/admin-classic/consent.html').expect(200);
        expect(res.text).toMatch(/consent\.js/);
        await request(app).get('/admin-classic/consent.js').expect(200);
        delete process.env.OAUTH_CONSENT_UI;
    });

    test('PKCE is required (S256)', async () => {
        const res = await request(app).get('/authorize').query({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, state: 's' }).expect(302);
        expect(new URL(res.headers.location).searchParams.get('error')).toBe('invalid_request');
        const plain = await authorize(client.client_id, { challenge: 'abc', extra: { code_challenge_method: 'plain' } }).expect(302);
        expect(new URL(plain.headers.location).searchParams.get('error')).toBe('invalid_request');
    });

    test('an unregistered redirect URI or a foreign resource is refused', async () => {
        await request(app).get('/authorize').query({
            response_type: 'code', client_id: client.client_id, redirect_uri: 'https://evil.example/cb', code_challenge: 'x', code_challenge_method: 'S256',
        }).expect(400);
        const res = await authorize(client.client_id, { challenge: pkce().challenge, resource: 'https://other.example/mcp' }).expect(302);
        expect(new URL(res.headers.location).searchParams.get('error')).toBe('invalid_target');
    });

    test('the consent calls need the admin session and the CSRF header', async () => {
        const id = reqIdOf((await authorize(client.client_id, { challenge: pkce().challenge }).expect(302)).headers.location);
        await request(app).get(`/admin/api/oauth/pending/${id}`).expect(401);
        await request(app).post(`/admin/api/oauth/pending/${id}/approve`).set(H).send({ scopes: ['digests:read'] }).expect(401);
        await admin.post(`/admin/api/oauth/pending/${id}/approve`).send({ scopes: ['digests:read'] }).expect(403);
        await admin.get(`/admin/api/oauth/pending/${id}`).expect(200);
    });

    test('defaults: reads ticked except lifelog, writes never ticked, no `*`, domains agents cannot see left out', async () => {
        domains.setMcpMode(db.get(), 'places', 'off', 'test');
        const id = reqIdOf((await authorize(client.client_id, { challenge: pkce().challenge }).expect(302)).headers.location);
        const p = (await admin.get(`/admin/api/oauth/pending/${id}`).expect(200)).body;
        expect(p.client.name).toBe('Test app');
        expect(p.redirect.host).toBe('127.0.0.1:33418');
        const all = [...p.choices.read, ...p.choices.write];
        expect(all.map((c) => c.scope)).not.toContain('*');
        expect(all.some((c) => c.domain === 'places')).toBe(false);
        expect(p.choices.read.find((c) => c.scope === 'lifelog:read').checked).toBe(false);
        expect(p.choices.read.find((c) => c.scope === 'health:read').checked).toBe(false);
        expect(p.choices.read.find((c) => c.scope === 'digests:read').checked).toBe(true);
        expect(p.choices.write.length).toBeGreaterThan(0);
        expect(p.choices.write.every((c) => !c.checked)).toBe(true);
        expect(p.choices.write.map((c) => c.scope)).toContain('digests:agent-write');
    });

    test('approve keeps to what the page offered: `*` and hidden domains are refused, nothing picked is refused', async () => {
        domains.setMcpMode(db.get(), 'places', 'off', 'test');
        const id = reqIdOf((await authorize(client.client_id, { challenge: pkce().challenge }).expect(302)).headers.location);
        for (const scopes of [['*'], ['digests:*'], ['places:read'], ['digests:read', 'lifelog:*'], []]) {
            await admin.post(`/admin/api/oauth/pending/${id}/approve`).set(H).send({ scopes }).expect(400);
        }
        await admin.get(`/admin/api/oauth/pending/${id}`).expect(200); // still waiting
    });

    test('deny sends access_denied with the state, and the request is gone', async () => {
        const id = reqIdOf((await authorize(client.client_id, { challenge: pkce().challenge, state: 'keep-me' }).expect(302)).headers.location);
        const out = (await admin.post(`/admin/api/oauth/pending/${id}/deny`).set(H).expect(200)).body;
        const u = new URL(out.redirect);
        expect(u.origin + u.pathname).toBe(REDIRECT);
        expect(u.searchParams.get('error')).toBe('access_denied');
        expect(u.searchParams.get('state')).toBe('keep-me');
        await admin.get(`/admin/api/oauth/pending/${id}`).expect(404);
    });

    test('an expired request cannot be approved', async () => {
        const id = reqIdOf((await authorize(client.client_id, { challenge: pkce().challenge }).expect(302)).headers.location);
        db.get().prepare('UPDATE oauth_pending SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
        await admin.post(`/admin/api/oauth/pending/${id}/approve`).set(H).send({ scopes: ['digests:read'] }).expect(404);
    });
});

describe('oauth: tokens', () => {
    test('the full flow: approve, code, tokens, tools/list through /hub/mcp, audited like a key', async () => {
        const { tokens, back, client } = await connect({ scopes: ['digests:read', 'overview:read'], name: 'Flow app' });
        expect(back.searchParams.get('state')).toBe('st-1');
        expect(tokens.access_token).toMatch(/^hat_/);
        expect(tokens.refresh_token).toMatch(/^hrt_/);
        expect(tokens.token_type).toBe('Bearer');
        expect(tokens.expires_in).toBe(3600);
        expect(tokens.scope).toBe('digests:read overview:read');
        expect(await toolNames(tokens.access_token)).toEqual(['digests', 'hub_overview']);

        await rpc(tokens.access_token, 'tools/call', { name: 'digests', arguments: { action: 'recent' } }).expect(200);
        await settle();
        const row = audit.recent(db.get(), 50).find((e) => e.action === 'mcp_call' && e.actor === 'oauth: Flow app');
        expect(row).toBeTruthy();
        expect(row.detail.key_id).toMatch(/^oauth:\d+$/);
        expect(audit.keyIdOf(row.detail)).toBeNull();

        // Only hashes at rest.
        const raw = JSON.stringify(db.get().prepare('SELECT * FROM oauth_tokens WHERE client_id = ?').all(client.client_id));
        expect(raw).not.toContain(tokens.access_token);
        expect(raw).not.toContain(tokens.refresh_token);
        const grant = audit.recent(db.get(), 50).find((e) => e.action === 'oauth_grant' && e.detail.name === 'Flow app');
        expect(grant.detail.scopes).toEqual(['digests:read', 'overview:read']);
    });

    test('write tools appear only when the write scope was ticked and the domain allows writes', async () => {
        domains.setMcpMode(db.get(), 'digests', 'write', 'test');
        const reader = await connect({ scopes: ['digests:read'] });
        const writer = await connect({ scopes: ['digests:read', 'digests:agent-write'] });
        const actions = async (t) => (await rpc(t, 'tools/list').expect(200)).body.result.tools.find((x) => x.name === 'digests').inputSchema.properties.action.enum;
        expect(await actions(reader.tokens.access_token)).not.toContain('edit');
        expect(await actions(writer.tokens.access_token)).toEqual(expect.arrayContaining(['edit']));
    });

    test('lifelog needs its read scope ticked on purpose', async () => {
        const plain = await connect();
        expect(await toolNames(plain.tokens.access_token)).not.toContain('lifelog');
        const withLife = await connect({ scopes: ['lifelog:read'] });
        expect(await toolNames(withLife.tokens.access_token)).toContain('lifelog');
    });

    test('a wrong verifier fails; a code works once, and a second use revokes what it gave', async () => {
        const client = (await register().expect(201)).body;
        const p = pkce();
        const id = reqIdOf((await authorize(client.client_id, { challenge: p.challenge }).expect(302)).headers.location);
        const code = new URL((await admin.post(`/admin/api/oauth/pending/${id}/approve`).set(H).send({ scopes: ['digests:read'] }).expect(200)).body.redirect).searchParams.get('code');
        const form = { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: REDIRECT };
        expect((await token({ ...form, code_verifier: pkce().verifier }).expect(400)).body.error).toBe('invalid_grant');
        const first = (await token({ ...form, code_verifier: p.verifier }).expect(200)).body;
        await rpc(first.access_token, 'tools/list').expect(200);
        expect((await token({ ...form, code_verifier: p.verifier }).expect(400)).body.error).toBe('invalid_grant');
        await rpc(first.access_token, 'tools/list').expect(401);
    });

    test('a code is bound to its client and redirect URI', async () => {
        const other = (await register().expect(201)).body;
        const client = (await register().expect(201)).body;
        const p = pkce();
        const id = reqIdOf((await authorize(client.client_id, { challenge: p.challenge }).expect(302)).headers.location);
        const code = new URL((await admin.post(`/admin/api/oauth/pending/${id}/approve`).set(H).send({ scopes: ['digests:read'] }).expect(200)).body.redirect).searchParams.get('code');
        await token({ grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: other.client_id }).expect(400);
        await token({ grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: client.client_id, redirect_uri: 'http://127.0.0.1:1/other' }).expect(400);
    });

    test('refresh rotates; reusing an old refresh token revokes the whole grant', async () => {
        const { tokens, client } = await connect({ scopes: ['digests:read'] });
        const r1 = (await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id }).expect(200)).body;
        expect(r1.refresh_token).not.toBe(tokens.refresh_token);
        expect(r1.scope).toBe('digests:read');
        await rpc(r1.access_token, 'tools/list').expect(200);
        // A refresh cannot widen the grant.
        expect((await token({ grant_type: 'refresh_token', refresh_token: r1.refresh_token, client_id: client.client_id, scope: 'digests:read flights:read' }).expect(400)).body.error).toBe('invalid_scope');
        // The old one again: everything ends.
        expect((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id }).expect(400)).body.error).toBe('invalid_grant');
        await rpc(r1.access_token, 'tools/list').expect(401);
        await token({ grant_type: 'refresh_token', refresh_token: r1.refresh_token, client_id: client.client_id }).expect(400);
        expect(audit.recent(db.get(), 20).some((e) => e.action === 'oauth_revoke' && e.detail.reason === 'refresh_reuse')).toBe(true);
    });

    test('a refresh token belongs to its client', async () => {
        const { tokens } = await connect({ scopes: ['digests:read'] });
        const other = (await register().expect(201)).body;
        await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: other.client_id }).expect(400);
    });

    test('an expired access token is refused', async () => {
        const { tokens } = await connect({ scopes: ['digests:read'] });
        const hash = crypto.createHash('sha256').update(tokens.access_token).digest('hex');
        db.get().prepare('UPDATE oauth_tokens SET expires_at = ? WHERE token_hash = ?').run(new Date(Date.now() - 1000).toISOString(), hash);
        await rpc(tokens.access_token, 'tools/list').expect(401);
    });

    test('access tokens never work on the REST routes', async () => {
        const { tokens } = await connect({ scopes: ['digests:read'] });
        await request(app).get('/hub/digests').set('Authorization', `Bearer ${tokens.access_token}`).expect(401);
        await request(app).get('/hub/digests').set('x-api-key', tokens.access_token).expect(401);
    });

    test('the client can revoke its own tokens (RFC 7009)', async () => {
        const { tokens, client } = await connect({ scopes: ['digests:read'] });
        await request(app).post('/revoke').type('form').send({ token: tokens.access_token, client_id: client.client_id }).expect(200);
        await rpc(tokens.access_token, 'tools/list').expect(401);
        await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id }).expect(400);
        // Unknown tokens are not an error.
        await request(app).post('/revoke').type('form').send({ token: 'hat_unknown', client_id: client.client_id }).expect(200);
    });
});

describe('oauth: connected apps', () => {
    test('editing access applies at once, removed scopes still refresh, and nothing outside the page can be added', async () => {
        const { tokens, client } = await connect({ scopes: ['digests:read', 'flights:read'], name: 'Edited app' });
        const app1 = () => admin.get('/admin/api/oauth/apps').expect(200).then((r) => r.body.grants.find((g) => g.clientId === client.client_id));
        const { id } = await app1();
        await request(app).patch(`/admin/api/oauth/apps/${id}`).set(H).send({ scopes: ['digests:read'] }).expect(401);
        await admin.patch(`/admin/api/oauth/apps/${id}`).set(H).send({ scopes: ['*'] }).expect(400);
        await admin.patch(`/admin/api/oauth/apps/${id}`).set(H).send({ scopes: [] }).expect(400);
        const before = await toolNames(tokens.access_token);
        expect(before).toContain('flights');
        const out = (await admin.patch(`/admin/api/oauth/apps/${id}`).set(H).send({ scopes: ['digests:read'] }).expect(200)).body;
        expect(out).toMatchObject({ removed: ['flights:read'], added: [] });
        expect(await toolNames(tokens.access_token)).not.toContain('flights');
        // The client still asks for what it had: it gets the smaller set, but cannot name one it never had.
        const next = (await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id, scope: 'digests:read flights:read' }).expect(200)).body;
        expect(next.scope).toBe('digests:read');
        expect((await token({ grant_type: 'refresh_token', refresh_token: next.refresh_token, client_id: client.client_id, scope: 'digests:read places:read' }).expect(400)).body.error).toBe('invalid_scope');
        await admin.patch('/admin/api/oauth/apps/999999').set(H).send({ scopes: ['digests:read'] }).expect(404);
        const log = db.get().prepare("SELECT * FROM audit_log WHERE action = 'oauth_grant_updated'").all();
        expect(log).toHaveLength(1);
        expect(JSON.stringify(log)).toContain('flights:read');
    });

    test('a connected app reaches a connector only with its own scope: offered while on, never ticked, applied by Edit access', async () => {
        const connectors = require('../services/connectors');
        const upstream = require('../services/connectorClient');
        const { start } = require('./fixtures/fakeMcpServer');
        const fake = await start();
        try {
            upstream.resetBreaker();
            const conn = db.get();
            const cid = connectors.add(conn, { name: 'fake', url: fake.url, secret: fake.token }, 'test').id;
            await connectors.discover(conn, cid);
            const echo = connectors.tools(conn, cid).find((t) => t.name === 'echo');
            connectors.approveTool(conn, echo.id, { access: 'read' });
            const offered = async () => (await admin.get('/admin/api/oauth/choices').expect(200)).body;
            expect([...(await offered()).read, ...(await offered()).write].map((c) => c.scope)).not.toContain('mcp-fake:read');
            connectors.setMode(conn, cid, 'read', 'test');
            const o = await offered();
            expect(o.read.find((c) => c.scope === 'mcp-fake:read')).toMatchObject({ checked: false });
            expect(o.write.map((c) => c.scope)).not.toContain('mcp-fake:agent-write');
            connectors.setMode(conn, cid, 'write', 'test');
            expect((await offered()).write.map((c) => c.scope)).toContain('mcp-fake:agent-write');
            // Not ticked by default, and the app only gets the tool when it was given the scope.
            const plain = await connect({ name: 'No connector app' });
            expect(plain.tokens.scope).not.toContain('mcp-fake');
            expect(await toolNames(plain.tokens.access_token)).not.toContain('fake_echo');
            const { tokens, client } = await connect({ scopes: ['digests:read', 'mcp-fake:read'], name: 'Connector app' });
            expect(await toolNames(tokens.access_token)).toContain('fake_echo');
            const { id } = (await admin.get('/admin/api/oauth/apps').expect(200)).body.grants.find((g) => g.clientId === client.client_id);
            await admin.patch(`/admin/api/oauth/apps/${id}`).set(H).send({ scopes: ['digests:read'] }).expect(200);
            expect(await toolNames(tokens.access_token)).not.toContain('fake_echo');
            await admin.patch(`/admin/api/oauth/apps/${id}`).set(H).send({ scopes: ['digests:read', 'mcp-fake:read'] }).expect(200);
            expect(await toolNames(tokens.access_token)).toContain('fake_echo');
            // Switching the connector off hides it at once, and it is no longer offered.
            connectors.setMode(conn, cid, 'off', 'test');
            expect(await toolNames(tokens.access_token)).not.toContain('fake_echo');
            expect((await offered()).read.map((c) => c.scope)).not.toContain('mcp-fake:read');
        } finally { await fake.close(); }
    });

    test('lists live grants and revokes one with all its tokens', async () => {
        const { tokens } = await connect({ scopes: ['digests:read', 'overview:read'], name: 'Listed app' });
        await rpc(tokens.access_token, 'tools/list').expect(200);
        const apps = (await admin.get('/admin/api/oauth/apps').expect(200)).body;
        expect(apps.enabled).toBe(true);
        expect(apps.resource).toBe(RESOURCE);
        const g = apps.grants.find((x) => x.name === 'Listed app');
        expect(g.scopes).toEqual(['digests:read', 'overview:read']);
        expect(g.redirectHosts).toEqual(['127.0.0.1:33418']);
        expect(g.lastUsedAt).toBeTruthy();
        expect(JSON.stringify(apps)).not.toMatch(/hat_|hrt_/);

        await admin.delete(`/admin/api/oauth/apps/${g.id}`).expect(403); // no CSRF header
        await admin.delete(`/admin/api/oauth/apps/${g.id}`).set(H).expect(200);
        await rpc(tokens.access_token, 'tools/list').expect(401);
        expect((await admin.get('/admin/api/oauth/apps').expect(200)).body.grants.some((x) => x.id === g.id)).toBe(false);
        await admin.delete(`/admin/api/oauth/apps/${g.id}`).set(H).expect(404);
        expect(audit.recent(db.get(), 20).some((e) => e.action === 'oauth_revoke' && e.detail.grant_id === g.id && e.actor === 'admin')).toBe(true);
    });

    test('the activity filter for keys includes the OAuth events', async () => {
        const res = (await admin.get('/admin/api/activity').query({ type: 'keys' }).expect(200)).body;
        const actions = new Set((res.events || res.entries || res.rows || []).map((e) => e.action));
        expect([...actions].some((a) => a.startsWith('oauth_'))).toBe(true);
    });
});
