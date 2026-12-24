const express = require('express');
const assets = require('../../../services/assets');
const media = require('../../../services/portfolioMedia');
const { HubError } = require('../../../services/errors');
const { adminHandler } = require('../../lib/handle');

module.exports = (api) => {
    // ---- stored files: one list over every file store, and changes to portfolio media, behind the admin session guard in admin.js. ----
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

    // Portfolio media. The file is the raw body.
    const raw = express.raw({ type: () => true, limit: media.MAX_BYTES });
    api.post('/assets/portfolio', raw, asyncHandler(async (req, res, conn) => {
        res.status(201).json(await media.upload(conn, req.body, { title: req.query.title, actor: 'admin' }));
    }));
    api.put('/assets/portfolio/:name', raw, asyncHandler(async (req, res, conn) => { res.json(await media.replace(conn, req.params.name, req.body, 'admin')); }));
    api.patch('/assets/portfolio/:name', handler((req, res, conn) => { res.json(media.rename(conn, req.params.name, (req.body || {}).title, 'admin')); }));
    api.delete('/assets/file', handler((req, res, conn) => { res.json(assets.remove(conn, req.query.group, req.query.name, 'admin')); }));
};
