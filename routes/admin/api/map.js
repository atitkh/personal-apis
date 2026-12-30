// The street map (a Protomaps PMTiles file on the NAS) with the fonts and icons it needs, all from our own server.
// Admin only. The page reads the big file in byte ranges; a whole download is refused.
const fs = require('fs');
const path = require('path');
const rateLimit = require('express-rate-limit');

const DEFAULT_FILE = '/backups-nas/maps/world.pmtiles';
const MAX_RANGE = 5 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const MAX_READS = 3; // the NAS being away hangs fs calls in libuv's 4 threads; never take all of them
const ASSETS = path.join(__dirname, '..', 'map-assets');
const PRIVATE_DAY = 'private, max-age=86400, no-transform';

const mapFile = () => process.env.MAP_FILE || DEFAULT_FILE;

let running = 0;
const waiting = [];
function next() {
    while (running < MAX_READS && waiting.length) waiting.shift()();
}

// Runs a file operation in one of the slots. The answer times out; the slot is freed only when the operation
// really ends, so stuck reads cannot pile up.
function limited(op) {
    return new Promise((resolve, reject) => {
        let gaveUp = false;
        const start = () => {
            running++;
            op().then(resolve, reject).finally(() => { clearTimeout(timer); running--; next(); });
        };
        const timer = setTimeout(() => {
            gaveUp = true;
            const i = waiting.indexOf(run);
            if (i >= 0) waiting.splice(i, 1);
            reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
        }, TIMEOUT_MS);
        const run = () => { if (!gaveUp) start(); };
        waiting.push(run);
        next();
    });
}

function refuse(res, err) {
    if (err.code === 'ENOENT') return res.status(404).json({ error: 'The map file is not there.', code: 'map_missing' });
    return res.status(503).json({ error: 'The map cannot be read now.', code: 'map_unavailable' });
}

const etagOf = (st) => `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;

// One "bytes=a-b" or "bytes=a-"; anything else (none, suffix, several) is null.
function parseRange(header) {
    const m = /^bytes=(\d{1,15})-(\d{0,15})$/.exec(header || '');
    if (!m) return null;
    const start = Number(m[1]);
    const end = m[2] === '' ? Infinity : Number(m[2]);
    return end < start ? null : { start, end };
}

async function readRange(file, range) {
    const handle = await fs.promises.open(file, 'r');
    try {
        const st = await handle.stat();
        if (range.start >= st.size) return { st };
        const end = Math.min(range.end, st.size - 1);
        const length = end - range.start + 1;
        if (length > MAX_RANGE) return { st, tooLarge: true };
        const buf = Buffer.allocUnsafe(length);
        let got = 0;
        while (got < length) {
            const { bytesRead } = await handle.read(buf, got, length - got, range.start + got);
            if (!bytesRead) throw new Error('short read');
            got += bytesRead;
        }
        return { st, end, buf };
    } finally {
        await handle.close();
    }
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
