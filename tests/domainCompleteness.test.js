// A domain is only half there until agents, search, links and semantic search all know it. This lists every domain in the registry
// and fails when one is missing from a surface, unless the gap is written down below with its reason. New domains start here.
process.env.HUB_DB_FILE = ':memory:';
const domains = require('../services/domains');
const links = require('../services/links');
const search = require('../services/search');
const embeddings = require('../services/embeddings');
const registry = require('../services/mcp/registry');

const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
// The dashboard and graph surfaces are checked in their source: a domain name has to appear there (a key or a quoted word).
const mentions = (text, d) => new RegExp(`['"]${d}['"]|\\b${d}\\b\\s*:`).test(text);
const SRC = {
    link: read('admin-ui/src/shell/links.ts') + read('admin-ui/src/components/notes.tsx'),
    graph: read('admin-ui/src/pages/Graph.tsx'),
    board: read('admin-ui/src/components/channels.tsx'),
    notice: read('admin-ui/src/shell/DomainNotice.tsx'),
    lister: read('services/graph.js'),
};

const SURFACES = {
    'links (services/links.js DESCRIBE)': (d) => Boolean(links.DESCRIBE[d]),
    'search (services/search.js ADAPTERS)': (d) => Boolean(search.ADAPTERS[d]),
    'semantic search (services/embeddings.js SOURCES)': (d) => Boolean(embeddings.SOURCES[d]),
    'MCP tool (services/mcp/domains)': (d) => registry.TOOLS.some((t) => t.domain === d),
    'record link in the dashboard (shell/links.ts, components/notes.tsx)': (d) => mentions(SRC.link, d),
    'graph colours and filters (pages/Graph.tsx DOMAINS)': (d) => mentions(SRC.graph, d),
    'graph "not linked yet" list (services/graph.js LISTERS)': (d) => mentions(SRC.lister, d),
    'Agents > Access board (components/channels.tsx)': (d) => mentions(SRC.board, d),
    'switched-off notice (shell/DomainNotice.tsx)': (d) => mentions(SRC.notice, d),
};

// Domain -> surfaces it is allowed to lack, and why. Keep this short.
const EXEMPT = {
    links: { reason: 'it is the link store itself, not a set of records', lacks: ['links (services/links.js DESCRIBE)', 'search (services/search.js ADAPTERS)', 'semantic search (services/embeddings.js SOURCES)', 'switched-off notice (shell/DomainNotice.tsx)'] },
    portfolio: { reason: 'portfolio entries are a file, not database rows', lacks: ['graph "not linked yet" list (services/graph.js LISTERS)'] },
    screens: { reason: 'displays, not a set of records', lacks: ['links (services/links.js DESCRIBE)', 'search (services/search.js ADAPTERS)', 'semantic search (services/embeddings.js SOURCES)', 'record link in the dashboard (shell/links.ts, components/notes.tsx)', 'graph colours and filters (pages/Graph.tsx DOMAINS)', 'graph "not linked yet" list (services/graph.js LISTERS)', 'switched-off notice (shell/DomainNotice.tsx)'] },
    health: { reason: 'numbers per hour and day, not records to link or search', lacks: ['links (services/links.js DESCRIBE)', 'search (services/search.js ADAPTERS)', 'semantic search (services/embeddings.js SOURCES)', 'record link in the dashboard (shell/links.ts, components/notes.tsx)', 'graph colours and filters (pages/Graph.tsx DOMAINS)', 'graph "not linked yet" list (services/graph.js LISTERS)'] },
    now: { reason: 'an answer worked out when asked, not a set of records', lacks: ['links (services/links.js DESCRIBE)', 'search (services/search.js ADAPTERS)', 'semantic search (services/embeddings.js SOURCES)', 'record link in the dashboard (shell/links.ts, components/notes.tsx)', 'graph colours and filters (pages/Graph.tsx DOMAINS)', 'graph "not linked yet" list (services/graph.js LISTERS)', 'switched-off notice (shell/DomainNotice.tsx)'] },
    agent_tasks: { reason: 'dashboard surfaces for agent tasks are not built yet (task list page and graph only); their record link works', lacks: ['Agents > Access board (components/channels.tsx)', 'switched-off notice (shell/DomainNotice.tsx)'] },
};

test('every domain is on every surface, or its gap is written down', () => {
    const missing = [];
    for (const d of Object.keys(domains.REGISTRY)) {
        for (const [surface, has] of Object.entries(SURFACES)) {
            const allowed = (EXEMPT[d] && EXEMPT[d].lacks) || [];
            if (!has(d) && !allowed.includes(surface)) missing.push(`${d}: not in ${surface}`);
        }
    }
    expect(missing).toEqual([]);
});

test('an exemption that is no longer needed is removed', () => {
    for (const [d, e] of Object.entries(EXEMPT)) {
        for (const surface of e.lacks) expect({ d, surface, has: SURFACES[surface](d) }).toEqual({ d, surface, has: false });
    }
});
