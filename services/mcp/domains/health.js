// MCP tool for the health domain, read only and as sensitive as the lifelog: a key with "*" never sees it (apiKeys.SENSITIVE_DOMAINS), only
// health:read / health:* do. Reads services/health.js. The audit row (mcp_call) never holds arguments or results.
const health = require('../../health');
const { hubTz, todayIn } = require('../../lib/tz');
const { ToolError } = require('../util');

const iso = (ms) => new Date(ms).toISOString();

module.exports = {
    domain: 'health',
    readScope: 'health:read',
    description: "Atit's health values as his phone or watch counted them: steps, distance (metres) and floors per hour, and per day also heart rate, energy, sleep and whatever else a source sends. "
        + 'Dates are LOCAL dates (YYYY-MM-DD) in the zone he was in. A measure that is missing was not measured that day (heart rate and energy mostly come from workouts): do not read it as zero. '
        + 'day says how a value was made: sum of the hours, last one measured, or range (low to high).',
    actions: {
        day: { scope: 'health:read', describe: 'day: one local date (date, default today): the value of each measure, what is usual (median of the 28 days before, null when too few are known) and the hours that have something' },
        range: { scope: 'health:read', describe: 'range: the values of each date from from to to (at most 31 days), without hours' },
    },

    input(z, actions) {
        const shape = {};
        const date = (text) => z.string().max(10).optional().describe(text);
        if (actions.includes('day')) shape.date = date('day: a local date, like 2026-11-08 (default today)');
        if (actions.includes('range')) {
            shape.from = date('range: the first local date');
            shape.to = date('range: the last local date');
        }
        return shape;
    },

    run(action, args, { db }) {
        switch (action) {
        case 'day': {
            const { start_at, end_at, hours, ...d } = health.dayOf(db, args.date || todayIn(hubTz(db)));
            return { ...d, start_at: iso(start_at), end_at: iso(end_at), hours: hours.filter((h) => Object.keys(h.values).length).map((h) => ({ ...h, at: iso(h.at) })) };
        }
        case 'range':
            if (!args.from || !args.to) throw new ToolError('bad_request', 'The range action needs from and to.');
            return health.range(db, args.from, args.to);
        default:
            throw new ToolError('bad_action', `Unknown action "${action}".`);
        }
    },
};
