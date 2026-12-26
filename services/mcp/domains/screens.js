// MCP tool `screens`: put a picture or an outfit on the displays that show the hub's live screen. services/liveShows.js decides who may
// and which screen gets it. Nothing here can read a screen, change its settings or approve anything.
const shows = require('../../liveShows');
const uploadLinks = require('../../uploadLinks');
const { ToolError } = require('../util');

const tidy = async (fn) => {
    try { return await fn(); } catch (err) {
        if (typeof err.code === 'string' && err.status < 500) throw new ToolError(err.code, err.message);
        throw err;
    }
};

module.exports = {
    domain: 'screens',
    readScope: 'screens:read',
    description: 'Atit\'s live screens: displays that stay on and show what agents do. Use this to show him something there: a mockup, render or chart, or one of his outfits. It only shows; it cannot read the screen or get an answer back. To talk to him, ask a question or get his attention by voice, use other means.',
    actions: {
        list: { scope: 'screens:read', describe: 'list: the screens, whether each is on right now and whether it shows personal things' },
        outfit: { scope: 'screens:show', audit: true, describe: 'outfit: show one of his outfits (outfit_id from the wardrobe tool); it counts as personal' },
        asset: { scope: 'screens:show', audit: true, describe: 'asset: show a picture the hub already stores, without uploading (group = portfolio, wardrobe or vehicle-photos; file = its stored name, the last part of its address)' },
        picture: { scope: 'screens:show', audit: true, describe: 'picture: get a one-time link to upload a PNG, JPEG or WebP to show (15 MB at most); it is shown when the file arrives' },
        clear: { scope: 'screens:show', audit: true, describe: 'clear: take down what you showed (only your own)' },
    },
    input(z, actions) {
        const shape = {};
        if (actions.some((a) => ['outfit', 'asset', 'picture'].includes(a))) {
            shape.caption = z.string().max(120).optional().describe('one short line under it');
            shape.minutes = z.number().int().min(1).max(shows.MINUTES_MAX).optional().describe(`how long, counted from when a screen has it (default ${shows.MINUTES})`);
            shape.screen = z.string().max(60).optional().describe('a screen name from list; leave out for all of them');
        }
        if (actions.includes('asset')) {
            shape.group = z.enum(['portfolio', 'portfolio-img', 'wardrobe', 'vehicle-photos']).optional().describe('asset: where the picture is kept');
            shape.file = z.string().max(200).optional().describe('asset: its stored file name');
        }
        if (actions.includes('outfit')) shape.outfit_id = z.number().int().positive().optional().describe('outfit: the outfit');
        if (actions.includes('picture')) shape.personal = z.boolean().optional().describe('picture: false only when it holds nothing personal; otherwise it only reaches screens that allow personal things (default true)');
        return shape;
    },
    async run(action, args, { db, key }) {
        if (action === 'list') return { screens: shows.list(db) };
        if (action === 'clear') return shows.clear(db, key.name);
        if (action === 'outfit') {
            if (!args.outfit_id) throw new ToolError('bad_request', 'outfit needs outfit_id (see the wardrobe tool).');
            return tidy(() => shows.outfit(db, key.name, shows.request(db, key.name, args), args.outfit_id));
        }
        if (action === 'asset') {
            if (!args.group || !args.file) throw new ToolError('bad_request', 'asset needs group and file.');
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
