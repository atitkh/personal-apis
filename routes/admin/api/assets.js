const assets = require('../../../services/assets');
const { HubError } = require('../../../services/errors');
const { adminHandler } = require('../../lib/handle');

module.exports = (api) => {
    // ---- stored files: one read-only list over every file store, behind the admin session guard in admin.js. ----
    const handler = adminHandler(HubError, 'admin assets error:', { extra: true });
    const asyncHandler = adminHandler(HubError, 'admin assets error:', { extra: true, async: true });

    api.get('/assets', handler((req, res, conn) => { res.json({ files: assets.list(conn) }); }));

    // ?group= and ?name= (a name in the older folders can hold a slash). ?thumb=1 answers a small still picture.
    api.get('/assets/file', asyncHandler(async (req, res, conn) => {
        const { group, name } = req.query;
        if (req.query.thumb === '1') {
            const small = await assets.thumb(conn, group, name);
            return res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=604800' }).send(small);
        }
        const { file, mime } = assets.open(conn, group, name);
        res.set({ 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400' });
        return res.sendFile(file);
    }));
};
