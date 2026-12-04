// End to end with the MCP SDK's own OAuth client against a listening hub: the client finds the metadata from the 401,
// registers itself, sends the browser to /authorize (followed here by hand, then approved on the consent API as Atit
// would), exchanges the code with PKCE and lists the tools. Then it refreshes on its own once the access token is gone.
const KEY = 's'.repeat(40);
process.env.ADMIN_KEY = KEY;

const crypto = require('crypto');
const request = require('supertest');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { UnauthorizedError } = require('@modelcontextprotocol/sdk/client/auth.js');
const db = require('../db');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
let server;
let base;
let admin;

beforeAll(async () => {
    server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://localhost:${server.address().port}`;
    process.env.HUB_PUBLIC_URL = base;
    admin = request.agent(app);
    await admin.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(async () => {
    await new Promise((r) => server.close(r));
    db.close();
});

// A browser-less OAuthClientProvider that keeps everything in memory.
function memoryProvider() {
    const s = { authUrl: null };
    return {
        s,
        get redirectUrl() { return 'http://127.0.0.1:47011/callback'; },
        get clientMetadata() {
            return { client_name: 'SDK client', redirect_uris: ['http://127.0.0.1:47011/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
        },
        clientInformation: () => s.client,
        saveClientInformation: (c) => { s.client = c; },
        tokens: () => s.tokens,
        saveTokens: (t) => { s.tokens = t; },
        redirectToAuthorization: (url) => { s.authUrl = url; },
        saveCodeVerifier: (v) => { s.verifier = v; },
        codeVerifier: () => s.verifier,
    };
}

const connectClient = async (provider) => {
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/hub/mcp`), { authProvider: provider });
    const client = new Client({ name: 'oauth-e2e', version: '1.0.0' });
    await client.connect(transport);
    return { client, transport };
};

test('the SDK client connects through discovery, registration, consent and PKCE, then refreshes by itself', async () => {
    const provider = memoryProvider();
    let transport;
    try {
        ({ transport } = await connectClient(provider));
        throw new Error('expected the first connect to need authorization');
    } catch (err) {
        if (!(err instanceof UnauthorizedError)) throw err;
    }
    expect(provider.s.client.client_id).toBeTruthy();
    expect(provider.s.client.client_secret).toBeUndefined();
    const authUrl = provider.s.authUrl;
    expect(authUrl.origin + authUrl.pathname).toBe(`${base}/authorize`);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('resource')).toBe(`${base}/hub/mcp`);

    // The "browser": /authorize -> consent page -> approve -> back to the app with a code.
    const consent = await request(app).get(`${authUrl.pathname}${authUrl.search}`).expect(302);
    const loc = new URL(consent.headers.location);
    const reqId = loc.searchParams.get('req') || new URLSearchParams(loc.hash.split('?')[1] || '').get('req');
    const out = (await admin.post(`/admin/api/oauth/pending/${reqId}/approve`).set(H).send({ scopes: ['digests:read', 'overview:read'] }).expect(200)).body;
    const code = new URL(out.redirect).searchParams.get('code');

    transport = new StreamableHTTPClientTransport(new URL(`${base}/hub/mcp`), { authProvider: provider });
    await transport.finishAuth(code);
    expect(provider.s.tokens.access_token).toMatch(/^hat_/);

    const first = await connectClient(provider);
    const names = (await first.client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['digests', 'hub_overview']);
    await first.client.close();

    // The access token dies; the client refreshes with its refresh token and goes on.
    const oldRefresh = provider.s.tokens.refresh_token;
    const hash = crypto.createHash('sha256').update(provider.s.tokens.access_token).digest('hex');
    db.get().prepare('UPDATE oauth_tokens SET expires_at = ? WHERE token_hash = ?').run(new Date(Date.now() - 1000).toISOString(), hash);
    const second = await connectClient(provider);
    expect((await second.client.listTools()).tools.length).toBe(2);
    expect(provider.s.tokens.refresh_token).not.toBe(oldRefresh);
    await second.client.close();
});
