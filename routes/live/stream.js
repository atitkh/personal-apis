// GET /live/stream: the same data as /live/data, sent when something changed. One line of JSON per message; the page reads it with fetch,
// because EventSource cannot send the token in a header. One clock looks for changes for all screens, so scripts that write to the database
// are seen too. It also checks each link again, so one that is switched off or expires ends at once.
const db = require('../../db');
const screens = require('../../services/liveScreens');
const feed = require('../../services/liveFeed');
const shows = require('../../services/liveShows');

const LOOK_MS = 700;
const OPEN_MAX = 40; // all screens together
const PER_SCREEN_MAX = 6; // a link that is open in more places than this asks /live/data instead
const BEHIND_MAX = 2 * 1024 * 1024; // a screen that does not read what it is sent

const open = new Set();
let clock = null;

function look() {
    if (!open.size) { clearInterval(clock); clock = null; return; }
    let conn;
    try { conn = db.get(); } catch (err) { return; }
    for (const c of [...open]) {
        try {
            const screen = screens.resolve(conn, c.token);
            if (!screen) { c.res.write(`${JSON.stringify({ ended: true })}\n`); end(c); continue; }
            const kept = feed.peek(conn, screen);
            if (c.visible) { shows.saw(screen.id); shows.woke(screen.id, c.awake); }
            const shown = shows.forScreen(conn, screen, c.visible);
            const may = `${screen.approve}${screen.pin}${screen.locked}${screen.view}${shown.map((s) => `,${s.id}:${s.until}`).join('')}`; // not in what is kept: that is shared by screens
            if (kept === c.sent && may === c.may) continue;
            if (c.res.writableLength > BEHIND_MAX) { c.res.destroy(); end(c); continue; }
            c.res.write(`${JSON.stringify({ ...feed.present(kept, screen, Date.now(), shown), version: c.version })}\n`);
            c.sent = kept;
            c.may = may;
        } catch (err) {
            console.error('live stream failed:', err.message);
            end(c); // the page connects again
        }
    }
}
function end(c) { open.delete(c); c.res.end(); }

const handler = (version) => (req, res) => {
    const token = req.get('x-live-token');
    let screen;
    try { screen = screens.resolve(db.get(), token); } catch (err) { return res.status(503).json({ error: 'The hub is not ready.' }); }
    if (!screen) return res.status(401).json({ error: 'This link has ended.' });
    if (open.size >= OPEN_MAX || [...open].filter((c) => c.id === screen.id).length >= PER_SCREEN_MAX) return res.status(429).json({ error: 'Too many open screens.' });
    // no-transform: compression would hold the lines back
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const c = { id: screen.id, token, res, version, sent: null, visible: req.get('x-live-visible') === '1', awake: req.get('x-live-awake') };
    open.add(c);
    res.on('close', () => open.delete(c));
    res.on('error', () => open.delete(c));
    if (!clock) clock = setInterval(look, LOOK_MS);
    look();
};

// Ends every stream; the pages connect again
function closeAll() { for (const c of [...open]) end(c); clearInterval(clock); clock = null; }

module.exports = { handler, closeAll, count: () => open.size, PER_SCREEN_MAX };
