// The hub's MCP tools. `hub_overview` and `hub_briefing` (scopes overview:read and briefing:read) plus one tool per domain, each
// with a small `action` enum.
// Each domain declares its tool in services/mcp/domains/<domain>.js:
//   domain     the name in services/domains.js (must exist there)
//   tool       the MCP tool name (default: the domain). A second tool of one domain (paper_files next to papers) sets `tool` and
//              `secondary: true`; it shares the domain's mode and scopes and is not listed again in hub_overview
//   readScope  needed to see the tool at all
//   actions    { name: { scope, write?, audit?, describe } }; write actions also need the domain's mcp_mode = write;
//              audit: true records an audit row like a write but needs no write mode (a proposal changes nothing until approved)
//   levels      optional { name: scope }: scopes that open more of the same answer instead of an action. They are offered, shown and edited
//              like the scopes of actions; run() looks at key.scopes itself
//   defaultAction  optional: the action when none is given
//   input(z, actions)  zod fields besides `action` (actions = what this key may use)
//   run(action, args, { db, key })  returns a plain object
//   maxResultChars  optional bigger cap for a tool that returns whole files (default util.MAX_RESULT_CHARS)
//   untrusted  results carry outside text: prefix them with util.DATA_NOTE
//   brief(db)  optional, short items for hub_overview
// What a key sees is worked out per request; a tool or action the key cannot use is not listed, and every
// call is checked again when it runs.
const fs = require('fs');
const path = require('path');
const z = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const db = require('../../db');
const domains = require('../domains');
const briefing = require('../briefing');
const search = require('../search');
const { instructionsFor } = require('./instructions');
const apiKeys = require('../apiKeys');
const { version } = require('../../package.json');
const { DATA_NOTE, MAX_RESULT_CHARS, ToolError, truncMarker } = require('./util');
const mcpAudit = require('../mcpAudit');
const relay = require('./relay');

const OVERVIEW_MAX_CHARS = 6000;

function load() {
    const dir = path.join(__dirname, 'domains');
    return fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort().map((f) => {
        const def = require(path.join(dir, f));
        if (!domains.exists(def.domain)) throw new Error(`MCP tool ${f} is for "${def.domain}", which is not a hub domain`);
        return def;
    });
}
const TOOLS = load();

// The actions of one domain tool this key may use right now; empty = the tool is not offered.
function visibleActions(conn, def, key) {
    if (!domains.isEnabled(conn, def.domain)) return [];
    const mode = domains.mcpMode(conn, def.domain);
    if (mode === 'off' || !apiKeys.hasScope(key.scopes, def.readScope)) return [];
    return Object.entries(def.actions)
        .filter(([, a]) => (!a.write || mode === 'write') && apiKeys.hasScope(key.scopes, a.scope))
        .map(([name]) => name);
}

// The two general tools have their own scopes, so an agent that already gets the same changes another way can be
// kept from pulling it. `*` includes both; a domain wildcard such as digests:* does not.
const GENERAL = { hub_overview: 'overview:read', hub_briefing: 'briefing:read', hub_search: 'search:read' };
const mayUseGeneral = (key, tool) => apiKeys.hasScope(key.scopes, GENERAL[tool]);

function visibleTools(conn, key) {
    return TOOLS.map((def) => ({ def, actions: visibleActions(conn, def, key) })).filter((t) => t.actions.length > 0);
}

function capResult(text, max = MAX_RESULT_CHARS) {
    if (text.length <= max) return text;
    return `${text.slice(0, max)}\n${truncMarker(max, text.length)}`;
}

// `max`: a tool that returns whole files (papers) declares its own cap (def.maxResultChars); the others keep MAX_RESULT_CHARS.
const textResult = (data, untrusted, max) => ({
    content: [{ type: 'text', text: capResult(`${untrusted ? `${DATA_NOTE}\n` : ''}${JSON.stringify(data, null, 1)}`, max) }],
});

const errorResult = (code, message, extra) => ({
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: code, message, ...extra }) }],
});

// Errors meant for the caller (bad input, not found, edited) carry a code; anything else is a bug.
// What the caller should do next, so it does not guess or repeat the same call.
function nextStep(code, extra) {
    if (code === 'exists' && extra && extra.id != null) return { existing_id: extra.id, hint: 'It is already there: get it by existing_id and edit that record. Do not add it again.' };
    if (code === 'not_found') return { hint: 'Do not guess names or slugs: find the right one with list, locate/find or hub_search.' };
    return undefined;
}

function toError(err) {
    if (err instanceof ToolError) return errorResult(err.code, err.message, nextStep(err.code, err.extra));
    if (typeof err.code === 'string' && typeof err.status === 'number' && err.status < 500) return errorResult(err.code, err.message, nextStep(err.code, err.extra));
    console.error('mcp tool error:', err);
    return errorResult('server_error', 'Something went wrong.');
}

// What this key can reach, plus a short brief, under OVERVIEW_MAX_CHARS.
function overview(conn, key) {
    const tools = visibleTools(conn, key);
    const out = {
        key: key.name,
        domains: tools.filter(({ def }) => !def.secondary).map(({ def, actions }) => {
            const decl = domains.REGISTRY[def.domain];
            let stats = {};
            try { stats = decl.stats(conn) || {}; } catch (err) { stats = {}; }
            return {
                name: def.domain,
                title: decl.title,
                sensitivity: decl.sensitivity,
                mcpMode: domains.mcpMode(conn, def.domain),
                records: stats.records == null ? null : stats.records,
                actions,
            };
        }),
        brief: [],
        truncated: false,
    };
    let untrusted = false;
    for (const { def } of tools) {
        if (!def.brief || def.secondary) continue;
        const items = def.brief(conn);
        if (items.length && def.untrusted) untrusted = true;
        out.brief.push(...items.map((i) => ({ domain: def.domain, ...i })));
    }
    const render = () => `${untrusted ? `${DATA_NOTE}\n` : ''}${JSON.stringify(out, null, 1)}`;
    let text = render();
    while (text.length > OVERVIEW_MAX_CHARS && out.brief.length > 0) {
        out.brief.pop();
        out.truncated = true;
        out.truncatedNote = `Shortened to stay under ${OVERVIEW_MAX_CHARS} characters; use the domain tools for the full text.`;
        text = render();
    }
    if (text.length > OVERVIEW_MAX_CHARS) text = `${text.slice(0, OVERVIEW_MAX_CHARS)}\n${truncMarker(OVERVIEW_MAX_CHARS, text.length)}`;
    return { content: [{ type: 'text', text }] };
}

function describe(def, actions) {
    return `${def.description}\nActions:\n${actions.map((a) => `- ${def.actions[a].describe}`).join('\n')}`;
}

// A fresh server for one request, holding only what `key` may use. `report(requestId, outcome)` hears how
// each call ended, for the audit log.
function buildServer(conn, key, report = () => {}, ip = null) {
    const visible = new Map(visibleTools(conn, key).map(({ def, actions }) => [def.tool || def.domain, actions]));
    const server = new McpServer({ name: 'personal-hub', version }, { instructions: instructionsFor(visible) });

    if (mayUseGeneral(key, 'hub_overview')) server.registerTool('hub_overview', {
        title: 'Hub overview',
        description: 'What this hub holds that you can reach (domains, record counts, allowed actions) and a short brief of the latest daily digests. Call this first.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    }, async (extra) => {
        try {
            const result = overview(db.get(), key);
            report(extra.requestId, { ok: true });
            return result;
        } catch (err) {
            report(extra.requestId, { ok: false, error: 'server_error' });
            return toError(err);
        }
    });

    if (mayUseGeneral(key, 'hub_briefing')) server.registerTool('hub_briefing', {
        title: 'Hub briefing',
        description: 'What needs attention now and what is coming up in the next days, from the domains you can read (flights, places, digests, ...). Items carry a stable id, a severity (urgent, attention, info) and a plain one-line text; never sensitive detail. Call it for a morning briefing.',
        inputSchema: {
            days: z.number().int().min(1).max(briefing.MAX_DAYS).optional().describe(`Look-ahead in days (default ${briefing.DEFAULT_DAYS}, at most ${briefing.MAX_DAYS})`),
            domains: z.array(z.string().max(40)).max(20).optional().describe('Only these domains (default: all you can read)'),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    }, async (args, extra) => {
        try {
            const live = db.get();
            const out = briefing.collect(live, { days: args.days, domains: args.domains, visibleDomains: briefing.visibleDomainsFor(live, key) });
            report(extra.requestId, { ok: true });
            return textResult(out, true);
        } catch (err) {
            report(extra.requestId, { ok: false, error: 'server_error' });
            return toError(err);
        }
    });

    if (mayUseGeneral(key, 'hub_search')) server.registerTool('hub_search', {
        title: 'Hub search',
        description: 'Look up anything across the domains you can read (digests, deadlines, preferences, places, flights, trips, lifelog episodes, entities, notes, projects, portfolio): every word of q must appear. Results are grouped by domain with short snippets and ids; call that domain\'s tool with get for the full record. Raw lifelog lines are not searched here. When semantic search is on, results can also match by meaning (match: keyword, semantic or both).',
        inputSchema: {
            q: z.string().min(1).max(search.MAX_Q).describe('Words to look for (all of them must appear)'),
            domains: z.array(z.string().max(40)).max(20).optional().describe('Only these domains (default: all you can read)'),
            mode: z.enum(['auto', 'keyword']).optional().describe('auto (default): keywords plus meaning-based matches when the hub has semantic search on; keyword: exact words only'),
            per_domain: z.number().int().min(1).max(search.MAX_PER).optional().describe(`Results per domain (default ${search.DEFAULT_PER}, at most ${search.MAX_PER})`),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    }, async (args, extra) => {
        try {
            const live = db.get();
            const out = await search.searchHybrid(live, args.q, { domains: args.domains, perDomain: args.per_domain, mode: args.mode, visible: briefing.visibleDomainsFor(live, key) });
            report(extra.requestId, { ok: true });
            return textResult(out, true);
        } catch (err) {
            const result = toError(err);
            report(extra.requestId, { ok: false, error: JSON.parse(result.content[0].text).error });
            return result;
        }
    });

    for (const { def, actions } of visibleTools(conn, key)) {
        const writes = actions.some((a) => def.actions[a].write || def.actions[a].audit);
        server.registerTool(def.tool || def.domain, {
            title: def.title || domains.REGISTRY[def.domain].title,
            description: describe(def, actions),
            inputSchema: { action: (def.defaultAction ? z.enum(actions).default(def.defaultAction) : z.enum(actions)).describe('What to do'), ...def.input(z, actions) },
            annotations: { readOnlyHint: !writes, destructiveHint: false, idempotentHint: !writes, openWorldHint: false },
        }, async (args, extra) => {
            try {
                // Checked again at run time: the operator may have changed the domain since the list was made.
                const live = db.get();
                if (!visibleActions(live, def, key).includes(args.action)) {
                    throw new ToolError('not_allowed', `The ${args.action} action of ${def.domain} is not available to this key.`);
                }
                const data = await def.run(args.action, args, { db: live, key });
                report(extra.requestId, { ok: true });
                try { mcpAudit.afterWrite({ db: live, key, def, action: args.action, args, data, ip }); } catch (err) { console.error('mcp write audit failed:', err.message); }
                if (data && data.__mcpContent) return { content: data.__mcpContent }; // a tool that returns an image
                return textResult(data, def.untrusted, def.maxResultChars);
            } catch (err) {
                const result = toError(err);
                report(extra.requestId, { ok: false, error: JSON.parse(result.content[0].text).error });
                return result;
            }
        });
    }
    // Tools of the connectors (MCP relay). A failure here never takes the hub's own tools down with it.
    try {
        const taken = new Set(['hub_overview', 'hub_briefing', 'hub_search', ...visible.keys()]);
        relay.register(server, { conn, key, report, fail: toError, taken });
    } catch (err) {
        console.error('mcp relay failed:', err.message);
    }
    return server;
}

module.exports = { TOOLS, GENERAL, mayUseGeneral, visibleActions, visibleTools, buildServer, overview, OVERVIEW_MAX_CHARS };
