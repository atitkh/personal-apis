// The hub's domains: kinds of data the hub holds. What a domain is (title, sensitivity, where its data
// lives) is declared here in code; the database stores only the operator's on/off choice.
//   public  - may be served without a key (the portfolio)
//   private - only ever served from key-protected /hub routes
const REGISTRY = {
    digests: {
        title: 'Digests',
        sensitivity: 'private',
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./digests').stats(db),
        // Optional: briefing(db, { now, days }) returns { attention, upcoming } (see services/briefing.js).
        briefing: (db, o) => require('./briefingHooks').digests(db, o),
    },
    portfolio: {
        title: 'Portfolio',
        sensitivity: 'public',
        storage: 'files',
        defaultEnabled: true,
        // Turning this off takes the public site down, so the dashboard asks twice.
        confirmOff: 'Your public portfolio site stops loading until this is turned back on.',
        // Counts what the public sees (the projection: highlights + published projects), so a count says nothing about
        // unpublished projects. lastChange is the file's.
        stats: (db) => {
            const p = require('./adminStats').portfolio();
            const n = require('./portfolioProjection').entries(db).length;
            return { records: n, label: n === 1 ? 'entry' : 'entries', lastChange: p.updatedAt };
        },
    },
    places: {
        title: 'Places',
        sensitivity: 'private',   // rule values include the home address
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./places').stats(db),
        briefing: (db, o) => require('./briefingHooks').places(db, o),
    },
    flights: {
        title: 'Flights',
        sensitivity: 'private',   // booking references, where and when Atit travels
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./flights').overview(db),
        briefing: (db, o) => require('./briefingHooks').flights(db, o),
    },
    deadlines: {
        title: 'Deadlines',
        sensitivity: 'private',   // document and policy numbers, what Atit pays for
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./deadlines').stats(db),
        briefing: (db, o) => require('./briefingHooks').deadlines(db, o),
    },
    // Briefing: ongoing trips, trips starting soon and linked deadlines due before a trip starts.
    trips: {
        title: 'Trips',
        sensitivity: 'private',   // where and when Atit travels
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./trips').stats(db),
        briefing: (db, o) => require('./briefingHooks').trips(db, o),
    },
    // No briefing hook: preferences are context for agents, not something that needs attention.
    preferences: {
        title: 'Preferences',
        sensitivity: 'private',   // how Atit likes things; plain facts, never secrets
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./preferences').stats(db),
    },
    // Atit's projects: private working facts (where the code lives, how to run it, status, next step) plus the public fields a
    // published project feeds the portfolio with (services/projects.js). Agent tool services/mcp/domains/projects.js; the
    // briefing hook names active projects untouched for 21+ days (last_touched_at comes from services/projectsGitea.js). The public portfolio is generated from the published projects (services/portfolioProjection.js).
    projects: {
        title: 'Projects',
        sensitivity: 'private',   // code paths, hosts, deployments and working notes
        storage: 'db',
        defaultEnabled: true,
        names: (db) => require('./lib/namehooks').projects(db),
        stats: (db) => require('./projects').stats(db),
        briefing: (db, o) => require('./briefingHooks').projects(db, o),
    },
    // The machine registry (services/machines.js): every device and network with its name, aliases, role and specs, a domain of its
    // own since migration 040. Hosts (the projects on a machine) and the Tailscale state are computed on read. Agent tool
    // services/mcp/domains/machines.js. Briefing hook: a device that hosts something and has been offline too long (Tailscale).
    machines: {
        title: 'Machines',
        sensitivity: 'private',   // what runs where, how to reach a machine
        storage: 'db',
        defaultEnabled: true,
        names: (db) => require('./lib/namehooks').machines(db),
        stats: (db) => require('./machines').stats(db),
        briefing: (db, o) => require('./briefingHooks').machines(db, o),
    },
    // Papers Atit writes (services/papers.js): the index card per paper (status, venue, deadline, brief, log, linked projects); the files live in the
    // Papers-Hub git clone (services/papersGit.js) and are reached with the MCP tool paper_files. SENSITIVE: a "*" key does not reach it
    // (services/apiKeys.js) and the OAuth consent page leaves it unticked. Agent tools services/mcp/domains/papers.js and paperFiles.js.
    // Briefing hook: a deadline within 30 days.
    papers: {
        title: 'Papers',
        sensitivity: 'private',   // unpublished research text, co-authors, deadlines
        storage: 'db',
        defaultEnabled: true,
        names: (db) => require('./lib/namehooks').papers(db),
        stats: (db) => require('./papers').stats(db),
        briefing: (db, o) => require('./briefingHooks').papers(db, o),
    },
    // Links between records of any two domains (services/links.js). Agent tool services/mcp/domains/links.js; no briefing hook.
    links: {
        title: 'Links',
        sensitivity: 'private',
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./links').stats(db),
    },
    // People, projects, organizations and topics that links can point at (services/entities.js). Agent tool
    // services/mcp/domains/entities.js; the briefing hook counts names waiting for review.
    entities: {
        title: 'Entities',
        sensitivity: 'private',   // names of people and what Atit notes about them
        storage: 'db',
        defaultEnabled: true,
        names: (db) => require('./lib/namehooks').entities(db),
        stats: (db) => require('./entities').stats(db),
        briefing: (db, o) => require('./briefingHooks').entities(db, o),
    },
    // Markdown notes with [[wikilinks]] that become links (services/notes.js). Agent tool services/mcp/domains/notes.js; no briefing hook.
    notes: {
        title: 'Notes',
        sensitivity: 'private',   // whatever Atit writes down
        storage: 'db',
        defaultEnabled: true,
        names: (db) => require('./lib/namehooks').notes(db),
        stats: (db) => require('./notes').stats(db),
    },
    // The most private domain: what Atit does, as text from cameras, glasses, sensors and notes. "*" keys do not reach
    // it (services/apiKeys.js SENSITIVE_DOMAINS), so not its briefing hook either, which says when location points stop coming. Agent tool
    // services/mcp/domains/lifelog.js.
    lifelog: {
        title: 'Lifelog',
        sensitivity: 'private',
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./lifelog').stats(db),
        briefing: (db, o) => require('./briefingHooks').lifelog(db, o),
    },
    // Steps, heart rate, sleep (services/health.js), sent by the sources of the locations. SENSITIVE like the lifelog: a "*" key does not reach it.
    // No briefing hook; agent tool services/mcp/domains/health.js, read only.
    health: {
        confirmOff: 'New values from Home Assistant are refused until this is turned back on. After more than two days off, the values of the days in between are missing.',
        title: 'Health',
        sensitivity: 'private',
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./health').stats(db),
    },
    // What is true about Atit at this moment (services/now.js), worked out when asked. Two levels: now:read, and now:where, which "*" does not
    // reach (services/apiKeys.js SENSITIVE_SCOPES). Agent tool services/mcp/domains/now.js. Not a set of records.
    now: {
        title: 'Now',
        sensitivity: 'private',
        storage: 'db',
        defaultEnabled: true,
        stats: () => ({}),
    },
    // Work the agents propose and Atit approves (services/agentTasks.js, migration 041). Agent tool services/mcp/domains/agentTasks.js.
    agent_tasks: {
        title: 'Agent tasks',
        sensitivity: 'private',
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./agentTasks').stats(db),
        briefing: (db, o) => require('./briefingHooks').agentTasks(db, o),
    },
    // The clothes, outfits and wears (services/wardrobe.js; photos in services/wardrobePhotos.js). Agent tool: services/mcp/domains/wardrobe.js.
    // The owner's cars with mileage, fill-ups and service records (services/vehicles.js). Renewal dates live in deadlines.
    vehicles: {
        title: 'Vehicles',
        sensitivity: 'private',
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./vehicles').stats(db),
        briefing: (db, o) => require('./briefingHooks').vehicles(db, o),
    },
    // The live screens (services/liveScreens.js) as agents see them: which are on, and showing something there (services/liveShows.js).
    // Agent tool services/mcp/domains/screens.js. Not a set of records.
    screens: {
        title: 'Live screens',
        sensitivity: 'private',
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => ({ records: require('./liveScreens').list(db).length, label: 'screens' }),
    },
    wardrobe: {
        title: 'Wardrobe',
        sensitivity: 'private',
        storage: 'db',
        defaultEnabled: true,
        stats: (db) => require('./wardrobe').stats(db),
        briefing: (db, o) => require('./briefingHooks').wardrobe(db, o),
    },
};

const names = () => Object.keys(REGISTRY);
const exists = (name) => Object.prototype.hasOwnProperty.call(REGISTRY, name);

// Adds a row for every declared domain that has none. Existing choices are never touched.
function sync(db) {
    const insert = db.prepare('INSERT OR IGNORE INTO hub_domains (name, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?)');
    const now = new Date().toISOString();
    for (const name of names()) insert.run(name, REGISTRY[name].defaultEnabled ? 1 : 0, now, 'default');
}

// If the database cannot be read the declared default applies, so a database problem alone never takes
// the public portfolio down.
function isEnabled(db, name) {
    if (!exists(name)) return false;
    try {
        const row = db.prepare('SELECT enabled FROM hub_domains WHERE name = ?').get(name);
        return row ? row.enabled === 1 : REGISTRY[name].defaultEnabled;
    } catch (err) {
        return REGISTRY[name].defaultEnabled;
    }
}

function setEnabled(db, name, enabled, actor) {
    if (!exists(name)) throw new Error(`Unknown domain "${name}"`);
    db.prepare(`INSERT INTO hub_domains (name, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?)
                ON CONFLICT (name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
        .run(name, enabled ? 1 : 0, new Date().toISOString(), actor || null);
}

// How agents may reach the domain through /hub/mcp: off, read or write (see migration 004).
const MCP_MODES = ['off', 'read', 'write'];
const DEFAULT_MCP_MODE = 'read';

function mcpMode(db, name) {
    if (!exists(name)) return 'off';
    try {
        const row = db.prepare('SELECT mcp_mode FROM hub_domains WHERE name = ?').get(name);
        return row && MCP_MODES.includes(row.mcp_mode) ? row.mcp_mode : DEFAULT_MCP_MODE;
    } catch (err) {
        return DEFAULT_MCP_MODE;
    }
}

function setMcpMode(db, name, mode, actor) {
    if (!exists(name)) throw new Error(`Unknown domain "${name}"`);
    if (!MCP_MODES.includes(mode)) throw new Error(`MCP mode must be one of: ${MCP_MODES.join(', ')}`);
    const def = REGISTRY[name];
    db.prepare(`INSERT INTO hub_domains (name, enabled, mcp_mode, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (name) DO UPDATE SET mcp_mode = excluded.mcp_mode, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
        .run(name, def.defaultEnabled ? 1 : 0, mode, new Date().toISOString(), actor || null);
}

function list(db) {
    return names().map((name) => {
        const def = REGISTRY[name];
        const row = db.prepare('SELECT enabled, mcp_mode, updated_at, updated_by FROM hub_domains WHERE name = ?').get(name);
        let stats = {};
        try { stats = def.stats(db) || {}; } catch (err) { stats = { error: err.message }; }
        return {
            name,
            title: def.title,
            sensitivity: def.sensitivity,
            storage: def.storage,
            enabled: row ? row.enabled === 1 : def.defaultEnabled,
            changedAt: row ? row.updated_at : null,
            changedBy: row ? row.updated_by : null,
            confirmOff: def.confirmOff || null,
            mcpMode: row && MCP_MODES.includes(row.mcp_mode) ? row.mcp_mode : DEFAULT_MCP_MODE,
            records: stats.records == null ? null : stats.records,
            recordLabel: stats.label || 'records',
            lastChange: stats.lastChange || null,
        };
    });
}

module.exports = { REGISTRY, names, exists, sync, isEnabled, setEnabled, list, MCP_MODES, mcpMode, setMcpMode };
