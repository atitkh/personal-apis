// The street map (a Protomaps PMTiles file on the NAS) with the fonts and icons it needs, all from our own server.
// Admin only. The page reads the big file in byte ranges; a whole download is refused.
const fs = require('fs');
const path = require('path');
const rateLimit = require('express-rate-limit');
const { MAX_RANGE, mapFile, limited, readRange, etagOf } = require('../../../services/mapFile');

const ASSETS = path.join(__dirname, '..', 'map-assets');
const PRIVATE_DAY = 'private, max-age=86400, no-transform';

function refuse(res, err) {
    if (err.code === 'ENOENT') return res.status(404).json({ error: 'The map file is not there.', code: 'map_missing' });
    return res.status(503).json({ error: 'The map cannot be read now.', code: 'map_unavailable' });
}

// One "bytes=a-b" or "bytes=a-"; anything else (none, suffix, several) is null.
function parseRange(header) {
    const m = /^bytes=(\d{1,15})-(\d{0,15})$/.exec(header || '');
    if (!m) return null;
    const start = Number(m[1]);
    const end = m[2] === '' ? Infinity : Number(m[2]);
    return end < start ? null : { start, end };
}

module.exports = (api) => {
    // Panning the map asks for many small ranges and glyphs; admin.js leaves them out of its own budget.
    api.use('/map', rateLimit({ windowMs: 15 * 60 * 1000, max: 20000, standardHeaders: true, legacyHeaders: false }));

    api.get('/map/status', async (req, res) => {
        try {
            const st = await limited(() => fs.promises.stat(mapFile()));
            if (!st.isFile()) return res.json({ present: false });
            res.json({ present: true, size: st.size, date: st.mtime.toISOString() });
        } catch (err) {
            res.json({ present: false, ...(err.code === 'ENOENT' ? {} : { code: 'map_unavailable' }) });
        }
    });

    api.get('/map/world.pmtiles', async (req, res) => {
        const range = parseRange(req.get('range'));
        if (!range) return res.status(400).json({ error: 'Ask for one byte range.', code: 'range_required' });
        if (range.end !== Infinity && range.end - range.start + 1 > MAX_RANGE) {
            return res.status(413).json({ error: 'That range is too large.', code: 'range_too_large' });
        }
        try {
            const out = await limited(() => readRange(mapFile(), range));
            if (out.tooLarge) return res.status(413).json({ error: 'That range is too large.', code: 'range_too_large' });
            if (!out.buf) {
                res.setHeader('Content-Range', `bytes */${out.st.size}`);
                return res.status(416).end();
            }
            res.writeHead(206, {
                'Content-Type': 'application/octet-stream',
                'Content-Length': out.buf.length,
                'Content-Range': `bytes ${range.start}-${out.end}/${out.st.size}`,
                'Accept-Ranges': 'bytes',
                'Cache-Control': PRIVATE_DAY,
                ETag: etagOf(out.st),
            });
            res.end(out.buf);
        } catch (err) {
            refuse(res, err);
        }
    });

    api.get('/map/fonts/:stack/:range.pbf', (req, res) => {
        const { stack, range } = req.params;
        if (!/^\d{1,5}-\d{1,5}$/.test(range) || !/^[A-Za-z0-9 ,]{1,100}$/.test(stack)) return res.status(404).json({ error: 'Not found' });
        res.setHeader('Cache-Control', PRIVATE_DAY);
        res.type('application/x-protobuf');
        // A range we do not ship is answered empty: an error would drop every label of the tile.
        res.sendFile(path.join(ASSETS, 'fonts', stack, `${range}.pbf`), { cacheControl: false }, (err) => {
            if (err && !res.headersSent) res.end();
        });
    });

    api.get('/map/sprites/:file', (req, res) => {
        if (!/^dark(@2x)?\.(json|png)$/.test(req.params.file)) return res.status(404).json({ error: 'Not found' });
        res.setHeader('Cache-Control', PRIVATE_DAY);
        res.sendFile(path.join(ASSETS, 'sprites', req.params.file), { cacheControl: false });
    });
};
