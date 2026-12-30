// The text of a calendar file as events, with repeating ones written out. A thread does the work and is stopped when it takes too long.
//   read(text, { from, to, zone, owners }) -> { name, count, events: [{ event, title, place, start, end }], unsure, complete }, or null when the text
//   is not a whole calendar. `event` stands for the UID, and for one of a series its original start. Left out: all-day, cancelled, declined by one of
//   `owners` (email addresses), longer than a day. `unsure`: events that could not be read or walked to the end; their absence says nothing.
const path = require('path');
const { Worker } = require('worker_threads');

const times = { parse: 30000, event: 3000, look: 250 }; // tests make it shorter
const MAX_SKIPS = 5;

function once(data) {
    return new Promise((resolve) => {
        const seen = new Int32Array(new SharedArrayBuffer(4));
        const worker = new Worker(path.join(__dirname, 'icsWorker.js'), { workerData: { ...data, seen: seen.buffer }, resourceLimits: { maxOldGenerationSizeMb: 512 }, stdout: true, stderr: true });
        let at = 0;
        let since = Date.now();
        let timer = null;
        const done = (result) => { clearInterval(timer); worker.terminate(); resolve(result); };
        timer = setInterval(() => {
            const now = Atomics.load(seen, 0);
            if (now !== at) { at = now; since = Date.now(); }
            else if (Date.now() - since > (at ? times.event : times.parse)) done({ stuck: at });
        }, times.look);
        worker.once('message', done);
        worker.once('error', () => done({ ok: false }));
        worker.once('exit', () => done({ ok: false }));
    });
}

async function read(text, options) {
    const skip = [];
    for (;;) {
        const got = await once({ text, skip, ...options });
        if (got.ok) { const { ok, ...rest } = got; return rest; }
        if (!got.stuck || skip.length >= MAX_SKIPS) return null;
        skip.push(got.stuck);
    }
}

module.exports = { read, times };
