// The hub as an MCP client of one upstream server (Streamable HTTP only). One connection per operation; a small circuit
// breaker per connector keeps a dead upstream from making every call wait. Errors are cut short and never carry the credential.
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { HubError } = require('./errors');

const CONNECT_MS = 10000;
const LIST_MS = 15000;
const CALL_MS = 60000;
const TOOLS_MAX = 200;
const PAGES_MAX = 5;
const BREAKER_FAILS = 3;
const BREAKER_MS = 60000;

class UpstreamError extends HubError {
    constructor(code, message, status = 502) { super(status, code, message); }
}

const state = new Map(); // connector id -> { fails, openUntil }
const resetBreaker = (id) => (id == null ? state.clear() : state.delete(id));

function checkBreaker(id) {
    const s = state.get(id);
    if (s && s.openUntil > Date.now()) throw new UpstreamError('connector_unavailable', 'This connector failed several times in a row; it is paused for a minute.', 503);
}
function record(id, ok) {
    if (ok) { state.delete(id); return; }
    const s = state.get(id) || { fails: 0, openUntil: 0 };
    s.fails += 1;
    if (s.fails >= BREAKER_FAILS) { s.openUntil = Date.now() + BREAKER_MS; s.fails = 0; }
    state.set(id, s);
}

const headersOf = (c, secret) => {
    if (c.auth_kind === 'bearer' && secret) return { Authorization: `Bearer ${secret}` };
    if (c.auth_kind === 'header' && secret) return { [c.auth_header || 'Authorization']: secret };
    return {};
};

// Short, one-line, credential-free.
function clean(err, secret) {
    let m = String((err && err.message) || err || 'failed').replace(/\s+/g, ' ');
    if (secret) m = m.split(secret).join('***');
    return m.slice(0, 200);
}

// Runs fn(client) against the connector, then closes the connection. `secret` is the decrypted credential or null.
async function use(connector, secret, fn, { timeout = LIST_MS } = {}) {
    checkBreaker(connector.id);
    const client = new Client({ name: 'personal-hub', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(connector.url), { requestInit: { headers: headersOf(connector, secret), redirect: 'manual' } });
    try {
        await client.connect(transport, { timeout: CONNECT_MS });
        const out = await fn(client, { timeout });
        record(connector.id, true);
        return out;
    } catch (err) {
        if (err instanceof UpstreamError) throw err;
        record(connector.id, false);
        throw new UpstreamError('upstream_failed', clean(err, secret));
    } finally {
        try { await client.close(); } catch (e) { /* already closed */ }
    }
}

// Every tool the upstream lists (a few pages at most).
async function listTools(connector, secret) {
    return use(connector, secret, async (client, { timeout }) => {
        const tools = [];
        let cursor;
        for (let page = 0; page < PAGES_MAX; page++) {
            const r = await client.listTools(cursor ? { cursor } : undefined, { timeout });
            tools.push(...r.tools);
            cursor = r.nextCursor;
            if (!cursor || tools.length >= TOOLS_MAX) break;
        }
        return tools.slice(0, TOOLS_MAX);
    });
}

async function callTool(connector, secret, name, args) {
    return use(connector, secret, (client, { timeout }) => client.callTool({ name, arguments: args || {} }, undefined, { timeout }), { timeout: CALL_MS });
}

module.exports = { UpstreamError, listTools, callTool, resetBreaker, clean, TOOLS_MAX };
