// A small fake MCP server for tests of the relay (Streamable HTTP, stateless, bearer token). Nothing real is ever contacted.
const http = require('http');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// Returns { url, token, state, close }. state.description / state.hidden / state.down can be changed while it runs.
async function start({ token = 'fake-upstream-token' } = {}) {
    const state = { auth: [], description: 'Repeat some text back.', hidden: new Set(), down: false, calls: [] };
    const build = () => {
        const s = new McpServer({ name: 'fake', version: '1.0.0' });
        const add = (name, spec, fn) => { if (!state.hidden.has(name)) s.registerTool(name, spec, fn); };
        add('echo', { description: state.description, inputSchema: { text: z.string().describe('what to repeat'), times: z.number().int().min(1).max(5).optional() }, annotations: { readOnlyHint: true } },
            async ({ text, times = 1 }) => { state.calls.push(['echo', text]); return { content: [{ type: 'text', text: text.repeat(times) }] }; });
        add('chart', { description: 'A tiny picture.', inputSchema: {}, annotations: { readOnlyHint: true } },
            async () => ({ content: [{ type: 'text', text: 'here' }, { type: 'image', data: PNG, mimeType: 'image/png' }] }));
        add('wipe', { description: 'Pretend to delete something.', inputSchema: { what: z.string() } }, async () => ({ content: [{ type: 'text', text: 'wiped' }] }));
        add('big', { description: 'A very long text.', inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'x'.repeat(250000) }] }));
        add('boom', { description: 'Always fails.', inputSchema: {} }, async () => ({ isError: true, content: [{ type: 'text', text: 'upstream said no' }] }));
        return s;
    };
    const srv = http.createServer(async (req, res) => {
        if (state.down) { res.writeHead(503).end('down'); return; }
        state.auth.push(req.headers.authorization || '');
        if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end('no'); return; }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const server = build();
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on('close', () => { transport.close(); server.close(); });
        await server.connect(transport);
        await transport.handleRequest(req, res, chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined);
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${srv.address().port}/mcp`, token, state, close: () => new Promise((r) => srv.close(r)) };
}

module.exports = { start };
