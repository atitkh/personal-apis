// OAuth 2.1 for /hub/mcp, so MCP clients (custom connectors and the like) can connect with the standard flow instead of a
// pak_ key. The protocol endpoints come from the MCP SDK (routes/oauth.js); this file is the provider behind them:
//   register   public clients only (PKCE S256, no secret); redirect URIs https, or http on a loopback host
//   authorize  stores the request and sends the browser to the dashboard's consent page (/admin/#/consent)
//   consent    Atit picks the scopes (never `*`); approve makes a grant and a 10 minute single-use code
//   token      hat_ access tokens (1 hour) and hrt_ refresh tokens (30 days, rotated; reusing an old one revokes the grant)
// Codes and tokens are random and stored only as SHA-256 hashes. An access token works only on /hub/mcp, where it
// becomes a key-shaped object ({ id: 'oauth:<grant>', name: 'oauth: <app>', scopes }) so the registry, the per-key
// limits and the audit log treat it like any key. It is off unless HUB_PUBLIC_URL and ADMIN_KEY are both set.
const crypto = require('crypto');
const {
    InvalidGrantError, InvalidClientMetadataError, InvalidTargetError, InvalidScopeError, InvalidTokenError, TemporarilyUnavailableError,
} = require('@modelcontextprotocol/sdk/server/auth/errors.js');
const adminAuth = require('./adminAuth');
const apiKeys = require('./apiKeys');
const audit = require('./audit');
const domains = require('./domains');

const ACCESS_PREFIX = 'hat_';
const REFRESH_PREFIX = 'hrt_';
const ACCESS_SECONDS = 60 * 60;
const REFRESH_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_MS = 10 * 60 * 1000;
const PENDING_MS = 10 * 60 * 1000;
const UNUSED_CLIENT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CLIENTS = 50;
const MAX_PENDING = 200;
const TOUCH_EVERY_MS = 60 * 1000;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const GENERAL_LABELS = { 'overview:read': 'Hub overview', 'briefing:read': 'Briefing', 'search:read': 'Search across domains' };

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const random = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const iso = (ms) => new Date(ms).toISOString();

// The public base URL (no trailing slash), or null when unset or not an http(s) URL. Read on every call, like ADMIN_KEY.
function publicUrl() {
    const raw = String(process.env.HUB_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    if (!raw) return null;
    try {
        const u = new URL(raw);
        if (!['https:', 'http:'].includes(u.protocol) || u.search || u.hash) return null;
        return u.href.replace(/\/+$/, '');
    } catch (err) {
        return null;
    }
}

const isEnabled = () => publicUrl() !== null && adminAuth.isEnabled();
const resourceUrl = () => `${publicUrl()}/hub/mcp`;
const resourceMetadataUrl = () => `${publicUrl()}/.well-known/oauth-protected-resource/hub/mcp`;

// Where /authorize sends the browser to answer. OAUTH_CONSENT_UI=classic keeps the old page (/admin-classic/consent.html);
// anything else uses the React admin (/admin, #/consent), unless that has not been built. Read on every call.
function consentUiChoice() {
    if (String(process.env.OAUTH_CONSENT_UI || '').trim().toLowerCase() === 'classic') return 'classic';
    return require('../routes/admin/nextUi').isBuilt() ? 'next' : 'classic';
}
function consentUrl(id) {
    const req = encodeURIComponent(id);
    return consentUiChoice() === 'classic' ? `${publicUrl()}/admin-classic/consent.html?req=${req}` : `${publicUrl()}/admin/#/consent?req=${req}`;
}

function redirectUriAllowed(uri) {
    let u;
    try { u = new URL(uri); } catch (err) { return false; }
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}

// A resource the client named must be this hub's MCP endpoint (a trailing slash is fine).
function checkResource(resource) {
    if (!resource) return;
    const want = resourceUrl().replace(/\/+$/, '');
    const got = String(resource.href || resource).replace(/\/+$/, '');
    if (got !== want) throw new InvalidTargetError('This server only issues tokens for its /hub/mcp endpoint');
}

const cleanName = (v) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Unnamed app';

// Expired requests, codes and tokens go; so do grants nothing can use any more and clients nobody approved in 7 days.
function purge(conn, now = Date.now()) {
    const t = iso(now);
    conn.prepare('DELETE FROM oauth_pending WHERE expires_at <= ?').run(t);
    conn.prepare('DELETE FROM oauth_codes WHERE expires_at <= ?').run(t);
    conn.prepare('DELETE FROM oauth_tokens WHERE expires_at <= ?').run(t);
    conn.prepare(`DELETE FROM oauth_grants WHERE created_at <= ?
        AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id = oauth_grants.id)
        AND NOT EXISTS (SELECT 1 FROM oauth_codes c WHERE c.grant_id = oauth_grants.id)`).run(iso(now - CODE_MS));
    conn.prepare(`DELETE FROM oauth_clients WHERE created_at <= ?
        AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = oauth_clients.client_id)
        AND NOT EXISTS (SELECT 1 FROM oauth_pending p WHERE p.client_id = oauth_clients.client_id)`).run(iso(now - UNUSED_CLIENT_MS));
}

function clientRow(conn, clientId) {
    return conn.prepare('SELECT client_id, name, metadata, created_at FROM oauth_clients WHERE client_id = ?').get(String(clientId));
}

function clientsStore(getDb) {
    return {
        getClient(clientId) {
            const row = clientRow(getDb(), clientId);
            return row ? JSON.parse(row.metadata) : undefined;
        },
        // The SDK has already checked the metadata's shape. Clients are made public here whatever they asked for: no
        // secret is kept or returned, PKCE protects the code.
        registerClient(info) {
            const conn = getDb();
            purge(conn);
            const uris = Array.isArray(info.redirect_uris) ? info.redirect_uris.map(String) : [];
            if (uris.length === 0 || uris.length > 10) throw new InvalidClientMetadataError('Give between 1 and 10 redirect_uris');
            const bad = uris.find((u) => !redirectUriAllowed(u));
            if (bad) throw new InvalidClientMetadataError('redirect_uris must use https, or http on localhost, 127.0.0.1 or [::1]');
            const n = conn.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get().n;
            if (n >= MAX_CLIENTS) throw new InvalidClientMetadataError('Too many registered clients. Remove unused apps in the dashboard first.');
            const clientId = info.client_id || crypto.randomUUID();
            const name = cleanName(info.client_name);
            const client = {
                ...info,
                client_id: clientId,
                client_id_issued_at: info.client_id_issued_at || Math.floor(Date.now() / 1000),
                client_name: name,
                redirect_uris: uris,
                token_endpoint_auth_method: 'none',
                grant_types: ['authorization_code', 'refresh_token'],
                response_types: ['code'],
            };
            delete client.client_secret;
            delete client.client_secret_expires_at;
            delete client.scope;
            conn.prepare('INSERT INTO oauth_clients (client_id, name, redirect_uris, metadata, created_at) VALUES (?, ?, ?, ?, ?)')
                .run(clientId, name, JSON.stringify(uris), JSON.stringify(client), new Date().toISOString());
            audit.record(conn, 'oauth', 'oauth_client_registered', { client_id: clientId, name }, null);
            return client;
        },
    };
}

function issueTokens(conn, grant, now = Date.now()) {
    const access = ACCESS_PREFIX + random();
    const refresh = REFRESH_PREFIX + random();
    const ins = conn.prepare('INSERT INTO oauth_tokens (token_hash, kind, grant_id, client_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)');
    ins.run(hash(access), 'access', grant.id, grant.client_id, iso(now), iso(now + ACCESS_SECONDS * 1000));
    ins.run(hash(refresh), 'refresh', grant.id, grant.client_id, iso(now), iso(now + REFRESH_MS));
    return {
        access_token: access,
        token_type: 'Bearer',
        expires_in: ACCESS_SECONDS,
        refresh_token: refresh,
        scope: apiKeys.storedScopes(grant.scopes).join(' '),
    };
}

function revokeGrantRow(conn, grantId, now = Date.now()) {
    const t = iso(now);
    const changed = conn.prepare('UPDATE oauth_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(t, grantId).changes;
    conn.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL').run(t, grantId);
    const app = changed && conn.prepare('SELECT c.name FROM oauth_grants g JOIN oauth_clients c ON c.client_id = g.client_id WHERE g.id = ?').get(grantId);
    if (app) require('./signalKeys').endFor(conn, `oauth: ${app.name}`);
    conn.prepare('DELETE FROM oauth_codes WHERE grant_id = ?').run(grantId);
    return changed > 0;
}

const liveGrant = (conn, id) => conn.prepare('SELECT * FROM oauth_grants WHERE id = ? AND revoked_at IS NULL').get(id);

function createProvider(getDb) {
    const store = clientsStore(getDb);
    const badCode = () => new InvalidGrantError('Invalid or expired authorization code');

    const codeRow = (conn, client, code) => {
        const row = conn.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?').get(hash(String(code)));
        if (!row || row.client_id !== client.client_id || Date.parse(row.expires_at) <= Date.now()) return null;
        return row;
    };

    return {
        get clientsStore() { return store; },

        async authorize(client, params, res) {
            checkResource(params.resource);
            const conn = getDb();
            purge(conn);
            const n = conn.prepare('SELECT COUNT(*) AS n FROM oauth_pending').get().n;
            if (n >= MAX_PENDING) throw new TemporarilyUnavailableError('Too many sign-in requests waiting. Try again in a few minutes.');
            const id = random();
            const now = Date.now();
            conn.prepare(`INSERT INTO oauth_pending (id, client_id, redirect_uri, code_challenge, state, scopes, resource, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, client.client_id, params.redirectUri, params.codeChallenge,
                params.state == null ? null : String(params.state), JSON.stringify((params.scopes || []).slice(0, 50)),
                params.resource ? params.resource.href : null, iso(now), iso(now + PENDING_MS));
            res.redirect(302, consentUrl(id));
        },

        async challengeForAuthorizationCode(client, code) {
            const conn = getDb();
            const row = codeRow(conn, client, code);
            if (!row) throw badCode();
            if (row.used_at) {
                // A code used twice: someone else may hold it. End everything it gave out. (The SDK asks for the
                // challenge before the exchange, so a replay ends here.)
                revokeGrantRow(conn, row.grant_id);
                throw badCode();
            }
            return row.code_challenge;
        },

        async exchangeAuthorizationCode(client, code, codeVerifier, redirectUri, resource) {
            const conn = getDb();
            checkResource(resource);
            return conn.transaction(() => {
                const row = codeRow(conn, client, code);
                if (!row) throw badCode();
                if (row.used_at) {
                    // A code used twice: someone else may hold it. End everything it gave out.
                    revokeGrantRow(conn, row.grant_id);
                    throw badCode();
                }
                if (redirectUri !== undefined && redirectUri !== row.redirect_uri) throw new InvalidGrantError('redirect_uri does not match');
                conn.prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?').run(new Date().toISOString(), row.code_hash);
                const grant = liveGrant(conn, row.grant_id);
                if (!grant) throw badCode();
                return issueTokens(conn, grant);
            })();
        },

        async exchangeRefreshToken(client, refreshToken, scopes, resource) {
            const conn = getDb();
            checkResource(resource);
            const bad = () => new InvalidGrantError('Invalid or expired refresh token');
            let reused = null;
            const out = conn.transaction(() => {
                const token = String(refreshToken || '');
                if (!token.startsWith(REFRESH_PREFIX)) throw bad();
                const row = conn.prepare("SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'").get(hash(token));
                if (!row || row.client_id !== client.client_id || row.revoked_at || Date.parse(row.expires_at) <= Date.now()) throw bad();
                const grant = liveGrant(conn, row.grant_id);
                if (!grant) throw bad();
                if (row.used_at) {
                    revokeGrantRow(conn, grant.id);
                    reused = grant;
                    return null;
                }
                // What the owner removed may still be named (the new token leaves it out); anything never granted may not.
                const known = [...apiKeys.storedScopes(grant.scopes), ...JSON.parse(grant.removed_scopes || '[]')];
                if (Array.isArray(scopes) && scopes.some((s) => !known.includes(apiKeys.normaliseScope(s)))) {
                    throw new InvalidScopeError('A refresh cannot add scopes');
                }
                conn.prepare('UPDATE oauth_tokens SET used_at = ? WHERE token_hash = ?').run(new Date().toISOString(), row.token_hash);
                return issueTokens(conn, grant);
            })();
            if (reused) {
                audit.record(conn, 'oauth', 'oauth_revoke', { grant_id: reused.id, client_id: reused.client_id, reason: 'refresh_reuse' }, null);
                throw bad();
            }
            return out;
        },

        async verifyAccessToken(token) {
            const key = keyForAccessToken(getDb(), token);
            if (!key) throw new InvalidTokenError('Invalid or expired access token');
            return { token, clientId: key.oauth.clientId, scopes: key.scopes, expiresAt: key.oauth.expiresAt };
        },

        // RFC 7009: unknown tokens are not an error. A known one ends its whole grant (access and refresh).
        async revokeToken(client, request) {
            const conn = getDb();
            const row = conn.prepare('SELECT grant_id, client_id FROM oauth_tokens WHERE token_hash = ?').get(hash(String(request.token || '')));
            if (!row || row.client_id !== client.client_id) return;
            if (revokeGrantRow(conn, row.grant_id)) {
                audit.record(conn, 'oauth', 'oauth_revoke', { grant_id: row.grant_id, client_id: row.client_id, reason: 'client' }, null);
            }
        },
    };
}

// The key-shaped object for a live hat_ token, or null.
function keyForAccessToken(conn, token) {
    if (typeof token !== 'string' || !token.startsWith(ACCESS_PREFIX)) return null;
    const row = conn.prepare(`SELECT t.grant_id, t.expires_at, g.scopes, g.client_id, g.last_used_at, c.name
        FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN oauth_clients c ON c.client_id = g.client_id
        WHERE t.token_hash = ? AND t.kind = 'access' AND t.revoked_at IS NULL AND g.revoked_at IS NULL`).get(hash(token));
    if (!row || Date.parse(row.expires_at) <= Date.now()) return null;
    const last = row.last_used_at ? Date.parse(row.last_used_at) : 0;
    if (Date.now() - last > TOUCH_EVERY_MS) {
        conn.prepare('UPDATE oauth_grants SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.grant_id);
    }
    return {
        id: `oauth:${row.grant_id}`,
        name: `oauth: ${row.name}`,
        scopes: apiKeys.storedScopes(row.scopes),
        oauth: { grantId: row.grant_id, clientId: row.client_id, expiresAt: Math.floor(Date.parse(row.expires_at) / 1000) },
    };
}

// ---- consent (the dashboard) ----

// What the consent page offers: read scopes of every domain an agent can see now (ticked, except sensitive domains),
// and the write scopes of the same domains (never ticked). `*` is never offered.
function choices(conn) {
    const registry = require('./mcp/registry');
    const read = Object.values(registry.GENERAL).map((scope) => ({ scope, label: GENERAL_LABELS[scope] || scope, domain: null, checked: true }));
    const write = [];
    const offered = new Set(read.map((r) => r.scope));
    for (const def of registry.TOOLS) {
        if (!domains.isEnabled(conn, def.domain) || domains.mcpMode(conn, def.domain) === 'off') continue;
        const title = domains.REGISTRY[def.domain].title;
        const sensitive = apiKeys.SENSITIVE_DOMAINS.includes(def.domain);
        const reads = new Set([def.readScope]);
        const writes = new Set();
        for (const a of Object.values(def.actions)) (a.write ? writes : reads).add(apiKeys.normaliseScope(a.scope));
        for (const scope of reads) if (!offered.has(scope)) { offered.add(scope); read.push({ scope, label: `${title}: ${scope.split(':')[1]}`, domain: def.domain, checked: !sensitive }); }
        for (const scope of writes) if (!reads.has(scope) && !offered.has(scope)) { offered.add(scope); write.push({ scope, label: `${title}: ${scope.split(':')[1]}`, domain: def.domain, checked: false }); }
    }
    // Connectors (the MCP relay): one read and one write scope each, offered while the connector is on. Never ticked by default:
    // they reach other people's servers, and "*" does not cover them.
    const connectors = require('./connectors');
    for (const c of connectors.list(conn)) {
        if (c.mode === 'off') continue;
        const name = c.title || c.name;
        read.push({ scope: `${c.scope}:read`, label: `${name} (connector): read tools`, domain: c.scope, checked: false });
        if (c.mode === 'write') write.push({ scope: `${c.scope}:agent-write`, label: `${name} (connector): tools that change things`, domain: c.scope, checked: false });
    }
    return { read, write };
}

class ConsentError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function pendingRow(conn, id) {
    const row = typeof id === 'string' && id ? conn.prepare('SELECT * FROM oauth_pending WHERE id = ?').get(id) : null;
    if (!row || Date.parse(row.expires_at) <= Date.now()) throw new ConsentError(404, 'This sign-in request has expired or was already answered. Start again from the app.');
    return row;
}

function pending(conn, id) {
    const row = pendingRow(conn, id);
    const client = clientRow(conn, row.client_id);
    const meta = JSON.parse(client.metadata);
    return {
        id: row.id,
        client: { id: client.client_id, name: client.name, uri: typeof meta.client_uri === 'string' ? meta.client_uri : null, registeredAt: client.created_at },
        redirect: { uri: row.redirect_uri, host: new URL(row.redirect_uri).host },
        requested: JSON.parse(row.scopes),
        expiresAt: row.expires_at,
        choices: choices(conn),
    };
}

function redirectWith(uri, params) {
    const u = new URL(uri);
    for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
    return u.href;
}

// Approve: the scopes picked, kept to what the page offered. Returns the URL to send the browser back to, with the code.
function approve(conn, id, scopes, ip) {
    const offered = choices(conn);
    const allowed = new Set([...offered.read, ...offered.write].map((c) => c.scope));
    const picked = [...new Set((Array.isArray(scopes) ? scopes : []).map((s) => apiKeys.normaliseScope(String(s))))];
    const outside = picked.filter((s) => !allowed.has(s));
    if (outside.length) throw new ConsentError(400, `These scopes cannot be granted here: ${outside.join(', ')}`);
    if (picked.length === 0) throw new ConsentError(400, 'Tick at least one thing the app may use.');
    const result = conn.transaction(() => {
        const row = pendingRow(conn, id);
        conn.prepare('DELETE FROM oauth_pending WHERE id = ?').run(row.id);
        const now = Date.now();
        const grantId = Number(conn.prepare('INSERT INTO oauth_grants (client_id, scopes, created_at) VALUES (?, ?, ?)')
            .run(row.client_id, JSON.stringify(picked), iso(now)).lastInsertRowid);
        const code = random();
        conn.prepare(`INSERT INTO oauth_codes (code_hash, grant_id, client_id, redirect_uri, code_challenge, resource, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(hash(code), grantId, row.client_id, row.redirect_uri, row.code_challenge, row.resource, iso(now + CODE_MS));
        return { grantId, clientId: row.client_id, redirect: redirectWith(row.redirect_uri, { code, state: row.state }) };
    })();
    const client = clientRow(conn, result.clientId);
    audit.record(conn, 'admin', 'oauth_grant', { grant_id: result.grantId, client_id: result.clientId, name: client.name, scopes: picked }, ip);
    return { redirect: result.redirect, grantId: result.grantId };
}

function deny(conn, id) {
    const row = pendingRow(conn, id);
    conn.prepare('DELETE FROM oauth_pending WHERE id = ?').run(row.id);
    return { redirect: redirectWith(row.redirect_uri, { error: 'access_denied', error_description: 'The request was declined', state: row.state }) };
}

// ---- connected apps (the dashboard) ----

function apps(conn) {
    purge(conn);
    const rows = conn.prepare(`SELECT g.id, g.client_id, g.scopes, g.created_at, g.last_used_at, c.name, c.redirect_uris,
            (SELECT MAX(expires_at) FROM oauth_tokens t WHERE t.grant_id = g.id AND t.kind = 'refresh' AND t.revoked_at IS NULL AND t.used_at IS NULL) AS refresh_until
        FROM oauth_grants g JOIN oauth_clients c ON c.client_id = g.client_id
        WHERE g.revoked_at IS NULL ORDER BY g.id DESC`).all();
    const grants = rows.map((r) => ({
        id: r.id,
        clientId: r.client_id,
        name: r.name,
        redirectHosts: [...new Set(JSON.parse(r.redirect_uris).map((u) => { try { return new URL(u).host; } catch (e) { return null; } }).filter(Boolean))],
        scopes: apiKeys.storedScopes(r.scopes),
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at,
        refreshUntil: r.refresh_until,
    }));
    const clients = conn.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get().n;
    return { enabled: isEnabled(), resource: isEnabled() ? resourceUrl() : null, grants, clients, maxClients: MAX_CLIENTS };
}

// The owner changes what a connected app may use. It takes effect on the app's next call: scopes are read from the grant
// each time. Only what the consent page offers can be added; what the grant already holds may stay, even while its
// domain is switched off. Returns { id, scopes, added, removed }.
function updateGrant(conn, id, scopes, ip) {
    const out = conn.transaction(() => {
        const grant = Number.isInteger(id) ? liveGrant(conn, id) : null;
        if (!grant) throw new ConsentError(404, 'No connected app with that id.');
        const before = apiKeys.storedScopes(grant.scopes);
        const offered = choices(conn);
        const allowed = new Set([...offered.read, ...offered.write].map((c) => c.scope).concat(before));
        const picked = [...new Set((Array.isArray(scopes) ? scopes : []).map((s) => apiKeys.normaliseScope(String(s))))];
        const outside = picked.filter((s) => s === '*' || !allowed.has(s));
        if (outside.length) throw new ConsentError(400, `These scopes cannot be granted here: ${outside.join(', ')}`);
        if (picked.length === 0) throw new ConsentError(400, 'Tick at least one thing the app may use, or revoke the app.');
        const added = picked.filter((s) => !before.includes(s));
        const removed = before.filter((s) => !picked.includes(s));
        const gone = [...new Set([...JSON.parse(grant.removed_scopes || '[]'), ...removed])].filter((s) => !picked.includes(s));
        conn.prepare('UPDATE oauth_grants SET scopes = ?, removed_scopes = ? WHERE id = ?').run(JSON.stringify(picked), JSON.stringify(gone), grant.id);
        return { id: grant.id, clientId: grant.client_id, scopes: picked, added, removed };
    })();
    if (out.added.length || out.removed.length) {
        const client = clientRow(conn, out.clientId);
        audit.record(conn, 'admin', 'oauth_grant_updated', { grant_id: out.id, client_id: out.clientId, name: client ? client.name : null, added: out.added, removed: out.removed }, ip);
    }
    return { id: out.id, scopes: out.scopes, added: out.added, removed: out.removed };
}

function revokeGrant(conn, id, ip) {
    const grant = Number.isInteger(id) ? liveGrant(conn, id) : null;
    if (!grant) return false;
    revokeGrantRow(conn, grant.id);
    const client = clientRow(conn, grant.client_id);
    audit.record(conn, 'admin', 'oauth_revoke', { grant_id: grant.id, client_id: grant.client_id, name: client ? client.name : null, reason: 'admin' }, ip);
    return true;
}

module.exports = {
    isEnabled, publicUrl, resourceUrl, resourceMetadataUrl, consentUrl, consentUiChoice, redirectUriAllowed, createProvider, keyForAccessToken, choices,
    pending, approve, deny, apps, updateGrant, revokeGrant, purge, ConsentError, ACCESS_PREFIX, REFRESH_PREFIX, MAX_CLIENTS,
};
