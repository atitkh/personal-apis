// Automatic Overleaf pulls, and (autoTick) automatic publishes of 'automatic' papers. A timer pulls every paper with an allowed Overleaf link, one at a time (papersOverleaf.pull takes the git mutex),
// with jitter between papers. 3 errors in a row park a slug (auto_paused) until a manual pull / resume / restart; 'blocked' backs off. A pull that changes
// nothing writes no commit and no log line (papersOverleaf.pull only saves the state row). freshen() is the best-effort before-read pull for agents.
const settings = require('./settings');
const pg = require('./papersGit');
const ol = require('./papersOverleaf');

const TICK_MS = 30 * 1000;
const MAX_ERRORS = 3;
const FRESH_MS = 2 * 60 * 1000;
const FRESH_TIMEOUT_MS = 15 * 1000;
const BLOCK_BACKOFF_MS = 5 * 60 * 1000;
const JITTER_MS = 5000;

const mem = new Map(); // slug -> { errors, paused, reason, next_at, running }
const slot = (slug) => { if (!mem.has(slug)) mem.set(slug, { errors: 0, paused: false, reason: null, next_at: null, running: false }); return mem.get(slug); };
let lastTick = 0;

const minutes = (db) => { try { return settings.get(db, 'papers.overleaf_pull_minutes'); } catch (e) { return 0; } };

// Slugs with a link that target() allows.
function linked(db) {
    return db.prepare('SELECT slug FROM papers').all().map((r) => r.slug).filter((s) => { try { return !ol.target(db, s).skip; } catch (e) { return false; } });
}

// Fold one pull result into the slug's memory. Returns the slot.
function record(slug, r, now) {
    const m = slot(slug);
    if (r.state === 'error') {
        m.errors += 1;
        if (m.errors >= MAX_ERRORS) { const was = m.paused; m.paused = true; m.reason = `${m.errors} errors in a row: ${r.error || 'error'}`.slice(0, 300); if (!was) ol.notify(); }
    } else if (r.state === 'blocked') {
        m.next_at = now + BLOCK_BACKOFF_MS;
    } else if (r.state !== 'skipped') {
        if (m.paused) ol.notify();
        m.errors = 0; m.paused = false; m.reason = null;
    }
    return m;
}

function resume(slug) { const m = slot(slug); if (m.paused) ol.notify(); m.errors = 0; m.paused = false; m.reason = null; m.next_at = null; return m; }

// One scheduler pass: pulls the due papers one after another. opts: now(), sleep(ms), pull(cfg, slug, {db}), jitter().
async function tick(db, opts = {}) {
    const mins = minutes(db);
    if (!mins) return { ran: [], skipped: 'off' };
    const now = (opts.now || Date.now)();
    if (lastTick && now - lastTick < mins * 60 * 1000) return { ran: [], skipped: 'not due' };
    lastTick = now;
    const pull = opts.pull || ol.pull;
    const cfg = pg.config(db);
    const ran = [];
    for (const slug of linked(db)) {
        const m = slot(slug);
        if (m.paused || m.running || (m.next_at && m.next_at > now)) continue;
        m.running = true;
        try {
            const r = await pull(cfg, slug, { db });
            record(slug, r, now);
            // Only a pull that brought files in is a record change; identifiers only, never the files' content.
            const files = Array.isArray(r.changed_files) ? r.changed_files.length : Number(r.changed_files) || 0;
            if (files > 0) { try { require('./audit').record(db, 'system', 'papers_overleaf_auto_pull', { slug, state: r.state, files }); } catch (e) { /* best effort: the pull stands */ } }
            ran.push({ slug, state: r.state });
        } catch (e) {
            record(slug, { state: 'error', error: String(e && e.message) }, now);
            ran.push({ slug, state: 'error' });
        } finally { m.running = false; }
        const j = opts.jitter ? opts.jitter() : Math.floor(Math.random() * JITTER_MS);
        if (j > 0 && opts.sleep !== null) await (opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))))(j);
    }
    return { ran };
}

const quietMinutes = (db) => { try { return settings.get(db, 'papers.overleaf_autopublish_minutes'); } catch (e) { return 0; } };
let publishing = false;

// Publishes 'automatic' papers whose paper/ has hub edits that have been quiet long enough, one at a time, through
// ol.autoPublish (all the checks live there). Anything but 'published' holds that paper/ tree (an error only after its third
// attempt, minutes apart): no retry until it changes, or the user resumes or publishes. Never throws. opts: now(), publish(cfg, slug, {...}), remoteUrl.
async function autoTick(db, opts = {}) {
    const ran = [];
    if (publishing) return { ran, skipped: 'busy' };
    publishing = true;
    try {
        const mins = quietMinutes(db);
        if (!mins) return { ran, skipped: 'off' };
        const cfg = opts.cfg || pg.config(db);
        for (const slug of linked(db)) {
            const m = slot(slug);
            if (m.paused || m.running) continue;
            m.running = true; // keeps the pull timer and freshen() off this paper
            try {
                const s = await ol.autoStatus(cfg, slug, { db });
                const now = (opts.now || Date.now)();
                if (!s || s.hold === s.tree || now - s.editedAt < mins * 60 * 1000 || (s.retryAt && now < s.retryAt)) continue;
                const log = (text) => require('./papers').logAdd(db, slug, { type: 'shipped', text }, 'system');
                const r = await (opts.publish || ol.autoPublish)(cfg, slug, { db, log, now, remoteUrl: opts.remoteUrl });
                // The attempt pulls first, so remember the tree as it is afterwards.
                const after = r.state === 'published' ? null : await ol.autoStatus(cfg, slug, { db });
                // A retryable error (retryAt set) is not held yet.
                ol.autoHold(db, slug, after && !after.retryAt ? after.tree : null);
                ran.push({ slug, state: r.state });
            } catch (e) { /* best effort: the next tick looks again */ } finally { m.running = false; }
        }
    } catch (e) { /* best effort */ } finally { publishing = false; }
    return { ran };
}

// A manual pull (admin or agent sync) clears the park.
function manual(slug, r) { const m = slot(slug); if (m.paused) ol.notify(); m.paused = false; m.reason = null; m.errors = r && r.state === 'error' ? 1 : 0; }

// Before-read freshness: never throws, never waits longer than timeoutMs.
async function freshen(db, slug, opts = {}) {
    try {
        const t = ol.target(db, slug);
        if (t.skip) return null;
        const now = (opts.now || Date.now)();
        const s = ol.state ? await ol.state(pg.config(db), slug, { db }) : {};
        const last = s.last_pull_at ? Date.parse(s.last_pull_at) : null;
        if (last && now - last < FRESH_MS) return { sync: 'pulled', last_pull_at: s.last_pull_at, fresh: true };
        const m = slot(slug);
        if (m.running) return { sync: 'stale', last_pull_at: s.last_pull_at || null };
        m.running = true;
        let timer;
        try {
            const pull = opts.pull || ol.pull;
            const r = await Promise.race([
                Promise.resolve(pull(pg.config(db), slug, { db })),
                new Promise((res) => { timer = setTimeout(() => res({ state: 'timeout' }), opts.timeoutMs || FRESH_TIMEOUT_MS); }),
            ]);
            if (r.state === 'timeout') return { sync: 'stale', last_pull_at: s.last_pull_at || null };
            if (r.state === 'error' || r.state === 'blocked') return { sync: 'error', last_pull_at: s.last_pull_at || null };
            return { sync: 'pulled', last_pull_at: (await ol.state(pg.config(db), slug, { db })).last_pull_at };
        } finally { clearTimeout(timer); m.running = false; }
    } catch (e) { return { sync: 'error', last_pull_at: null }; }
}

// For sync_status / admin state: next scheduled pull and the park.
function info(db, slug) {
    const m = slot(slug);
    const mins = minutes(db);
    return { auto_paused: m.paused, auto_paused_reason: m.reason, pull_minutes: mins, next_pull_at: mins && !m.paused && lastTick ? new Date(Math.max(lastTick + mins * 60 * 1000, m.next_at || 0)).toISOString() : null };
}

let started = false;
function start(getDb) {
    if (started) return;
    started = true;
    setTimeout(() => { setInterval(() => { try { tick(getDb()).catch(() => {}).then(() => autoTick(getDb())).catch(() => {}); } catch (e) { /* best effort */ } }, TICK_MS).unref(); }, 45 * 1000).unref();
}

const resetForTests = () => { mem.clear(); lastTick = 0; started = false; publishing = false; };

module.exports = { tick, autoTick, freshen, info, resume, manual, record, start, linked, resetForTests, MAX_ERRORS };
