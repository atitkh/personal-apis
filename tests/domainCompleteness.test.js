// A domain is only half there until agents, search, links and semantic search all know it. This lists every domain in the registry
// and fails when one is missing from a surface, unless the gap is written down below with its reason. New domains start here.
process.env.HUB_DB_FILE = ':memory:';
const domains = require('../services/domains');
const links = require('../services/links');
const search = require('../services/search');
const embeddings = require('../services/embeddings');
const registry = require('../services/mcp/registry');

const SURFACES = {
    'links (services/links.js DESCRIBE)': (d) => Boolean(links.DESCRIBE[d]),
    'search (services/search.js ADAPTERS)': (d) => Boolean(search.ADAPTERS[d]),
    'semantic search (services/embeddings.js SOURCES)': (d) => Boolean(embeddings.SOURCES[d]),
    'MCP tool (services/mcp/domains)': (d) => registry.TOOLS.some((t) => t.domain === d),
};

// Domain -> surfaces it is allowed to lack, and why. Keep this short.
const EXEMPT = {
    links: { reason: 'it is the link store itself, not a set of records', lacks: ['links (services/links.js DESCRIBE)', 'search (services/search.js ADAPTERS)', 'semantic search (services/embeddings.js SOURCES)'] },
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
