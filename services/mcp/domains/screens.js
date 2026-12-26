// MCP tool `screens`: put a picture or an outfit on the displays that show the hub's live screen. services/liveShows.js decides who may
// and which screen gets it. Nothing here can read a screen, change its settings or approve anything.
const shows = require('../../liveShows');
const uploadLinks = require('../../uploadLinks');
const apiKeys = require('../../apiKeys');
const domains = require('../../domains');
const { ToolError } = require('../util');

const tidy = async (fn) => {
    try { return await fn(); } catch (err) {
        if (typeof err.code === 'string' && err.status < 500) throw new ToolError(err.code, err.message);
        throw err;
    }
};

// Screen access alone shows nothing of the hub: the key must also be able to read that part of it
function needRead(db, key, domain) {
    if (!domains.isEnabled(db, domain) || domains.mcpMode(db, domain) === 'off' || !apiKeys.hasScope(key.scopes, `${domain}:read`)) throw new ToolError('not_allowed', `This key cannot read ${domain}, so it cannot show it.`);
}
const ASSET_DOMAIN = { wardrobe: 'wardrobe', 'vehicle-photos': 'vehicles', portfolio: 'portfolio', 'portfolio-img': 'portfolio' };

module.exports = {
    domain: 'screens',
    readScope: 'screens:read',
    description: 'Atit\'s live screens: displays that stay on and show what agents do. Use this to show him something there: a mockup, render or chart, one of his outfits, a trip, a flight, a project, what is due soon, or a short list you write (steps, a checklist, options). It only shows; it cannot read the screen or get an answer back. To talk to him, ask a question or get his attention by voice, use other means.',
    actions: {
        list: { scope: 'screens:read', describe: 'list: the screens, whether each is on right now and whether it shows personal things' },
        outfit: { scope: 'screens:show', write: true, describe: 'outfit: show one of his outfits (outfit_id from the wardrobe tool); it counts as personal' },
        trip: { scope: 'screens:show', write: true, describe: 'trip: show a trip with its flights and bookings (trip_id from the trips tool); personal' },
        flight: { scope: 'screens:show', write: true, describe: 'flight: show one flight with times, gate and delay (flight_id from the flights tool); personal' },
        note: { scope: 'screens:show', write: true, describe: 'note: show a short list you write (title; items = up to 10 lines, each a string or {text, done} for a checklist; send it again to tick lines off). Personal unless you set personal false' },
        project: { scope: 'screens:show', write: true, describe: 'project: show a project\'s status, next step and last log entries (project = its slug)' },
        deadlines: { scope: 'screens:show', write: true, describe: 'deadlines: show what is overdue or due soon (days, default 30); personal' },
        asset: { scope: 'screens:show', write: true, describe: 'asset: show a picture the hub already stores, without uploading (group = portfolio, wardrobe or vehicle-photos; file = its stored name, the last part of its address)' },
        picture: { scope: 'screens:show', write: true, describe: 'picture: get a one-time link to upload a PNG, JPEG or WebP to show (15 MB at most); it is shown when the file arrives' },
        clear: { scope: 'screens:show', write: true, describe: 'clear: take down what you showed (only your own)' },
    },
    input(z, actions) {
        const shape = {};
        if (actions.some((a) => ['outfit', 'trip', 'flight', 'note', 'project', 'deadlines', 'asset', 'picture'].includes(a))) {
            shape.caption = z.string().max(120).optional().describe('one short line under it');
            shape.minutes = z.number().int().min(1).max(shows.MINUTES_MAX).optional().describe(`how long, counted from when a screen has it (default ${shows.MINUTES})`);
            shape.screen = z.string().max(60).optional().describe('a screen name from list; leave out for all of them');
        }
        if (actions.includes('note')) {
            shape.title = z.string().max(60).optional().describe('note: the heading');
            shape.items = z.array(z.union([z.string().max(70), z.object({ text: z.string().max(70), done: z.boolean().optional() })])).max(10).optional().describe('note: the lines');
        }
        if (actions.includes('project')) shape.project = z.string().max(80).optional().describe('project: its slug');
        if (actions.includes('deadlines')) shape.days = z.number().int().min(1).max(365).optional().describe('deadlines: how far ahead (default 30)');
        if (actions.includes('trip')) shape.trip_id = z.number().int().positive().optional().describe('trip: the trip');
        if (actions.includes('flight')) shape.flight_id = z.number().int().positive().optional().describe('flight: the flight');
        if (actions.includes('asset')) {
            shape.group = z.enum(['portfolio', 'portfolio-img', 'wardrobe', 'vehicle-photos']).optional().describe('asset: where the picture is kept');
            shape.file = z.string().max(200).optional().describe('asset: its stored file name');
        }
        if (actions.includes('outfit')) shape.outfit_id = z.number().int().positive().optional().describe('outfit: the outfit');
        if (actions.includes('picture') || actions.includes('note')) shape.personal = z.boolean().optional().describe('picture, note: false only when it holds nothing personal; otherwise it only reaches screens that allow personal things (default true)');
        return shape;
    },
    async run(action, args, { db, key }) {
        if (action === 'list') return { screens: shows.list(db) };
        if (action === 'clear') return shows.clear(db, key.name);
        if (action === 'outfit') {
            if (!args.outfit_id) throw new ToolError('bad_request', 'outfit needs outfit_id (see the wardrobe tool).');
            needRead(db, key, 'wardrobe');
            return tidy(() => shows.outfit(db, key.name, shows.request(db, key.name, args), args.outfit_id));
        }
        if (action === 'note') return tidy(() => shows.list_(db, key.name, shows.request(db, key.name, args), args));
        if (action === 'project') {
            if (!args.project) throw new ToolError('bad_request', 'project needs project (its slug, see the projects tool).');
            needRead(db, key, 'projects');
            const row = db.prepare('SELECT id FROM projects WHERE slug = ?').get(String(args.project));
            if (!row) throw new ToolError('not_found', 'There is no project with that slug.');
            return tidy(() => shows.projectCard(db, key.name, shows.request(db, key.name, args), row.id));
        }
        if (action === 'deadlines') {
            needRead(db, key, 'deadlines');
            return tidy(() => shows.deadlinesCard(db, key.name, shows.request(db, key.name, args), args.days == null ? 30 : args.days));
        }
        if (action === 'trip' || action === 'flight') {
            const id = args[`${action}_id`];
            if (!id) throw new ToolError('bad_request', `${action} needs ${action}_id (see the ${action}s tool).`);
            needRead(db, key, `${action}s`);
            return tidy(() => shows.card(db, key.name, shows.request(db, key.name, args), action, id));
        }
        if (action === 'asset') {
            if (!args.group || !args.file) throw new ToolError('bad_request', 'asset needs group and file.');
            needRead(db, key, ASSET_DOMAIN[args.group] || args.group);
            return tidy(() => shows.asset(db, key.name, shows.request(db, key.name, args), args.group, args.file));
        }
        const req = await tidy(() => shows.request(db, key.name, args));
        const l = uploadLinks.issueShow(key, req);
        const url = `${require('../../oauth').publicUrl() || 'http://localhost:3000'}/hub/upload`;
        return {
            status: 'unchanged', expires_at: new Date(l.expires).toISOString(),
            curl: `curl -sS -X PUT -H 'X-Upload-Token: ${l.token}' -T '<your file>' '${url}'`,
            note: 'Nothing is shown yet. Replace <your file> with the local path. The link works once and lasts 10 minutes; the answer says which screen has it.',
        };
    },
};
