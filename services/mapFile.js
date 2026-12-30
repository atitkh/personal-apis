// Reading the world map file (Protomaps PMTiles, on the NAS): for the page (routes/admin/api/map.js) and for names (services/mapNames.js).
const fs = require('fs');

const DEFAULT_FILE = '/backups-nas/maps/world.pmtiles';
const MAX_RANGE = 5 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const MAX_READS = 3; // the NAS being away hangs fs calls in libuv's 4 threads; never take all of them

const mapFile = () => process.env.MAP_FILE || DEFAULT_FILE;
const etagOf = (st) => `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;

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

module.exports = { MAX_RANGE, mapFile, limited, readRange, etagOf };
