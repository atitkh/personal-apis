// /hub/mcp: the hub as an MCP server for agents (streamable HTTP, stateless: a fresh server per request).
// Auth is the same API key as the rest of /hub, or an OAuth access token (services/oauth.js); which tools a key sees is decided per request in
// services/mcp/registry.js. One audit row per tool call, never with its content. Not listed in /api.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const db = require('../../db');
const audit = require('../../services/audit');
const { itemOf } = require('../../services/connectors');
const relay = require('../../services/mcp/relay');
const registry = require('../../services/mcp/registry');
const { requireMcpKey } = require('../../middleware/apiKey');

const router = express.Router();
router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 1000, standardHeaders: true, legacyHeaders: false }));
router.use(express.json({ limit: '256kb' }));
router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});
router.use(requireMcpKey());

// Names and actions go into the audit log, so only short plain words are kept.
// Tool names of connectors can hold capitals, hyphens and dots.
const toolWord = (v) => (typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(v) ? v : null);
const word = (v) => (typeof v === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(v) ? v : null);

// Which record a call looked at: numeric ids, slugs and the period of a digest only (never search words, text or paths), so the Activity page can say
// "wardrobe.view #5" without storing what was asked or written.
const REF_NUMBERS = ['id', 'item_id', 'outfit_id', 'trip_id', 'task_id'];
const REF_WORDS = ['slug', 'paper'];
function refOf(args, tool) {
    if (!args || typeof args !== 'object') return null;
    const ref = {};
    for (const k of REF_NUMBERS) if (Number.isSafeInteger(args[k]) && args[k] > 0) ref[k] = args[k];
    for (const k of REF_WORDS) if (typeof args[k] === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(args[k])) ref[k] = args[k];
    // A digest goes by its kind (daily when not said) and period
    if (tool === 'digests' && typeof args.period === 'string' && /^\d{4}-(\d{2}-\d{2}|W\d{2})$/.test(args.period) && [undefined, null, 'daily', 'weekly'].includes(args.kind)) Object.assign(ref, { kind: args.kind || 'daily', period: args.period });
    return Object.keys(ref).length ? ref : null;
}

// The tools/call messages in a request body (one message, or a batch).
// relayPairs: [{prefix, name, inputs}] from relay.connectorPairs, longest prefix first.
function toolCalls(body, relayPairs = []) {
    const messages = Array.isArray(body) ? body : [body];
    return messages
        .filter((m) => m && m.method === 'tools/call' && m.id != null)
        .map((m) => {
            const name = m.params && m.params.name;
            const pair = typeof name === 'string' ? relayPairs.find((p) => name.startsWith(p.prefix)) : null;
            const relayed = !!pair;
            // A relayed call is logged by tool name, connector name, outcome, and the item named by the inputs the owner chose for that connector.
            return {
                id: String(m.id),
                tool: toolWord(name),
                action: relayed ? null : word(m.params && m.params.arguments && m.params.arguments.action),
                ref: relayed ? itemOf(pair.inputs, m.params && m.params.arguments) : refOf(m.params && m.params.arguments, name),
                connector: relayed && connectorName(pair.name) ? pair.name : null,
            };
        });
}
const connectorName = (v) => typeof v === 'string' && /^[a-z][a-z0-9-]{1,29}$/.test(v);

router.post('/', async (req, res) => {
    const key = req.apiKey;
    let relayPairs = [];
    try { relayPairs = relay.connectorPairs(db.get()); } catch (err) { /* the log still works without it */ }
    const calls = toolCalls(req.body, relayPairs);
    const outcomes = new Map();
    let server;
    let transport;
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        // A call that never reached its handler (unknown tool, an action this key is not offered, bad
        // arguments) is logged as not ok.
        for (const c of calls) {
            const o = outcomes.get(c.id) || { ok: false, error: 'rejected' };
            const detail = { key: key.name, tool: c.tool, action: c.action, ok: o.ok === true };
            if (c.ref) detail.ref = c.ref;
            if (c.connector) detail.connector = c.connector;
            if (!detail.ok) detail.error = o.error;
            try { audit.recordKey(db.get(), key, 'mcp_call', detail, req.ip); } catch (err) { console.error('mcp audit failed:', err.message); }
        }
        if (transport) transport.close().catch(() => {});
        if (server) server.close().catch(() => {});
    };
    res.on('finish', finish);
    res.on('close', finish);
    try {
        server = registry.buildServer(db.get(), key, (id, outcome) => outcomes.set(String(id), outcome), req.ip);
        transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    } catch (err) {
        console.error('mcp request failed:', err);
        if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
});

// Stateless: no server-sent event stream to open (GET) and no session to end (DELETE).
router.all('/', (req, res) => {
    res.set('Allow', 'POST').status(405).json({
        jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. This MCP endpoint is stateless; send JSON-RPC with POST.' }, id: null,
    });
});

module.exports = router;
