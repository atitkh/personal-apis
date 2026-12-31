// A calendar by its private link (a file in iCalendar format), read on a schedule. The link is the secret: whoever has it reads the calendar. So it is
// stored like a token, only the host is shown, and no error or log has a part of it, a title or a name.
//
// What was read is kept in memory with the coming two days, so that an event is filed soon after it ends, and not only at the next read.
const https = require('https');
const dns = require('dns');
const net = require('net');
const { HubError } = require('../errors');
const { guard, isPublic } = require('./address');
const calendarEpisodes = require('../calendarEpisodes');
const ics = require('./ics');

const DAY_MS = 86400000;
const BACK_MS = 60 * DAY_MS;   // further back than what is filed: an event that was moved to an earlier day is still found
const AHEAD_MS = 2 * DAY_MS;
const limits = { time: 20000, bytes: 20 * 1024 * 1024, redirects: 5, settle: 2000 }; // tests make them smaller
const wire = { request: https.request }; // tests answer here

const problem = (code, message) => new HubError(502, code, message);
const ERRORS = {
    address_refused: () => problem('address_refused', 'The name in the link points to an address that is not public.'),
    redirect: () => problem('redirect', 'The link sends on to another place. Give the final link.'),
    refused: () => problem('refused', 'The link does not work (any more). Copy it again from the calendar’s settings.'),
    busy: () => problem('busy', 'The calendar’s server has no answer right now.'),
    too_big: () => problem('too_big', 'The calendar file is larger than 20 MB.'),
    timeout: () => problem('timeout', 'The calendar took longer than 20 seconds to arrive.'),
    unreachable: () => problem('unreachable', 'The calendar’s server cannot be reached.'),
    not_calendar: () => problem('not_calendar', 'What the link gives is not a whole calendar file.'),
};
const bad = (code, message) => Object.assign(new HubError(400, code, message), { extra: { field: 'token' } });
const hostOf = (u) => u.hostname.replace(/^\[|\]$/g, '');

// The link as it is stored, and the host as the address that is shown.
async function secret(link) {
    let u;
    try { u = new URL(link.replace(/^webcal:\/\//i, 'https://')); } catch (e) { throw bad('bad_link', 'That is not a link. It starts with https:// or webcal://.'); }
    if (u.protocol !== 'https:') throw bad('bad_link', 'The link must start with https:// or webcal://.');
    if (u.username || u.password) throw bad('bad_link', 'The link cannot have a user name in it.');
    u.hash = '';
    const host = hostOf(u);
    // A name that is not found now may be found later; every read checks it again
    const ips = net.isIP(host) ? [host] : (await dns.promises.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!ips.every(isPublic)) throw bad('bad_link', 'Only a public address on the internet can be read.');
    return { token: u.href, address: u.host };
}

/* ---------- fetching ---------- */

// One request. Resolves to { status, headers, text }, the text only of a 200.
function ask(u, headers, signal) {
    return new Promise((resolve, reject) => {
        let lookup;
        try { lookup = guard(u.href, { publicOnly: true }); } catch (err) { reject(ERRORS.address_refused()); return; }
        const req = wire.request(u, { method: 'GET', agent: false, lookup, signal, headers: { Accept: 'text/calendar, */*;q=0.1', 'Accept-Encoding': 'identity', 'User-Agent': 'calendar-reader', ...headers } }, (res) => {
            const fail = (err) => { reject(err); req.destroy(); };
            res.on('error', () => reject(ERRORS.unreachable())); // also when it broke off half-way
            if (res.statusCode !== 200) { resolve({ status: res.statusCode, headers: res.headers }); req.destroy(); return; }
            if (!/^(identity)?$/i.test(res.headers['content-encoding'] || '')) { fail(ERRORS.not_calendar()); return; }
            if (Number(res.headers['content-length']) > limits.bytes) { fail(ERRORS.too_big()); return; }
            const parts = [];
            let size = 0;
            res.on('data', (part) => {
                size += part.length;
                if (size > limits.bytes) fail(ERRORS.too_big()); else parts.push(part);
            });
            res.on('end', () => (res.complete ? resolve({ status: 200, headers: res.headers, text: Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/, '') }) : reject(ERRORS.unreachable())));
        });
        req.on('error', (err) => reject((ERRORS[err.code] || ERRORS.unreachable)()));
        req.end();
    });
}

// { text, etag, modified }, or null when nothing changed since `known`. `stopped` ends it early.
async function fetchFile(link, known = {}, stopped = null) {
    const time = AbortSignal.timeout(limits.time);
    const signal = stopped ? AbortSignal.any([time, stopped]) : time;
    const headers = {};
    if (known.etag) headers['If-None-Match'] = known.etag;
    if (known.modified) headers['If-Modified-Since'] = known.modified;
    let u = new URL(link);
    try {
        for (let i = 0; i <= limits.redirects; i++) {
            const res = await ask(u, headers, signal);
            if (res.status === 200) return { text: res.text, etag: res.headers.etag || null, modified: res.headers['last-modified'] || null };
            if (res.status === 304 && (known.etag || known.modified)) return null;
            if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
                let to;
                try { to = new URL(res.headers.location, u); } catch (e) { throw ERRORS.redirect(); }
                if (to.protocol !== 'https:' || to.host !== u.host || to.username || to.password) throw ERRORS.redirect();
                u = to;
                continue;
            }
            throw [401, 403, 404, 410].includes(res.status) ? ERRORS.refused() : ERRORS.busy();
        }
        throw ERRORS.redirect();
    } catch (err) {
        if (time.aborted) throw ERRORS.timeout();
        throw err;
    }
}

/* ---------- reading ---------- */

// Google has the address of the calendar's owner in the link: /calendar/ical/<address>/private-.../basic.ics
function ownersOf(link) {
    return new URL(link).pathname.split('/').map((s) => { try { return decodeURIComponent(s).toLowerCase(); } catch (e) { return ''; } }).filter((s) => /^[^@\s]+@[^@\s]+$/.test(s));
}

async function understand(link, text, zone, now = Date.now()) {
    const got = await ics.read(text, { from: now - BACK_MS, to: now + AHEAD_MS, zone, owners: ownersOf(link) });
    if (!got) throw ERRORS.not_calendar();
    return got;
}

async function test({ token, zone }) {
    const { text } = await fetchFile(token);
    const { name, count } = await understand(token, text, zone);
    return { name, events: count };
}

// ctx is described in index.js. { ended, stop } as with every type: `ended` rejects when a read fails, and the runner tries again.
function start(ctx) {
    const stopper = new AbortController();
    const { signal } = stopper;
    const m = ctx.memory; // { events, unsure, complete, readAt, checkedAt, etag, modified }
    const sleep = (ms) => new Promise((resolve) => {
        const wake = () => { clearTimeout(timer); signal.removeEventListener('abort', wake); resolve(); };
        const timer = setTimeout(wake, ms);
        timer.unref();
        signal.addEventListener('abort', wake);
    });
    const file = () => { if (m.events) ctx.file(m.events, { unsure: m.unsure, complete: m.complete }); };

    async function follow() {
        file(); // after a read that failed
        while (!signal.aborted) {
            // Halfway through the days that were read ahead the whole file is asked for, changed or not
            const fresh = m.readAt && Date.now() - m.readAt < AHEAD_MS / 2;
            const got = await fetchFile(ctx.token, fresh ? { etag: m.etag, modified: m.modified } : {}, signal);
            if (signal.aborted) return;
            m.checkedAt = Date.now();
            if (got) {
                const readAt = Date.now();
                const { events, unsure, complete } = await understand(ctx.token, got.text, ctx.zone(), readAt);
                if (signal.aborted) return;
                Object.assign(m, { events, unsure, complete, readAt, etag: got.etag, modified: got.modified });
            }
            file();
            ctx.connected();
            const next = Date.now() + ctx.every * 1000;
            while (!signal.aborted && Date.now() < next) {
                const now = Date.now();
                const ends = m.events.reduce((min, e) => (e.end > now - limits.settle && e.end < min ? e.end : min), Infinity) + limits.settle;
                await sleep(Math.max(Math.min(next, ends) - now, 10));
                if (!signal.aborted && ends < next) file();
            }
        }
    }
    const ended = follow().catch((err) => { if (!signal.aborted) throw err; });
    return { ended, stop: () => { stopper.abort(); return ended; } };
}

// What is in memory, for services/now.js: { readAt (the last read that worked, null before the first), events: [{ start, end, title }] }
const reading = (m) => ({ readAt: (m?.events && m.checkedAt) || null, events: (m?.events || []).map(({ start: from, end, title }) => ({ start: from, end, title })) });

module.exports = {
    title: 'Calendar',
    live: false,
    every: { default: 900, min: 300, max: DAY_MS / 1000 },
    settings: { token: 'The private link of the calendar in iCal format (https:// or webcal://)' },
    roles: {},
    secret, test, start, counted: calendarEpisodes.counted,
    fetchFile, reading, limits, wire,
};
