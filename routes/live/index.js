// The live screen (services/liveFeed.js): a full-screen page for a display that stays on, opened with a view-only link made in Settings.
// The link's token is behind the # of the address, so no server or proxy ever logs it; the page sends it in a header.
// The link only looks, unless its screen may approve tasks: then /live/task/:id gives the text of a waiting one, and a POST approves it.
const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const rateLimit = require('express-rate-limit');
const db = require('../../db');
const screens = require('../../services/liveScreens');
const feed = require('../../services/liveFeed');
const places = require('../../services/livePlaces');
const approvals = require('../../services/liveApprove');
const shows = require('../../services/liveShows');
const { HubError } = require('../../services/errors');
const stream = require('./stream');

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// The script and styles are asked for with their version: a proxy may tell browsers to keep them for hours. The data carries the version too,
// so a screen that has been open for weeks loads the new page by itself.
const PAGE = path.join(__dirname, 'page');
const [html, ...files] = ['screen.html', 'faces.js', 'scene.js', 'map.js', 'layout.js', 'transit.js', 'live.js', 'live.css'].map((f) => fs.readFileSync(path.join(PAGE, f), 'utf8'));
const VERSION = crypto.createHash('sha256').update([html, ...files].join('\0')).digest('hex').slice(0, 12);
const SCREEN = html.replace(/(src|href)="((?:faces|scene|map|layout|transit|live)\.(?:js|css))"/g, `$1="$2?v=${VERSION}"`);
// The page around it, which stays open and is not part of the version: reloading it would let the display sleep (page/shell.js).
const SHELL = fs.readFileSync(path.join(PAGE, 'index.html'), 'utf8')
    .replace(/(src|href)="(shell\.(?:js|css))"/g, (m, attr, f) => `${attr}="${f}?v=${crypto.createHash('sha256').update(fs.readFileSync(path.join(PAGE, f))).digest('hex').slice(0, 12)}"`);

const router = express.Router();

// A screen asks every few seconds; several may share one address.
router.use(rateLimit({ windowMs: 60 * 1000, max: 240, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests.' } }));
router.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
});

router.get('/data', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const conn = db.get();
        const screen = screens.resolve(conn, req.get('x-live-token'));
        if (!screen) return res.status(401).json({ error: 'This link has ended.' });
        const visible = req.get('x-live-visible') === '1';
        if (visible) { shows.saw(screen.id); shows.woke(screen.id, req.get('x-live-awake')); }
        return res.json({ ...feed.current(conn, screen, Date.now(), visible), version: VERSION });
    } catch (err) {
        console.error('live data failed:', err.message);
        return res.status(503).json({ error: 'The hub is not ready.' });
    }
});
router.get('/stream', stream.handler(VERSION));

// The token comes in a header that no other site can set, so a POST cannot be forged from elsewhere.
const withScreen = (fn) => (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const conn = db.get();
        const screen = screens.resolve(conn, req.get('x-live-token'));
        if (!screen) return res.status(401).json({ error: 'This link has ended.' });
        return res.json(fn(conn, screen, req));
    } catch (err) {
        if (err instanceof HubError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.extra || {}) });
        console.error('live task failed:', err.message);
        return res.status(503).json({ error: 'The hub is not ready.' });
    }
};
// The picture of one thing that is shown, for a screen that may have it
router.get('/show/:id', rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false }), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const conn = db.get();
        const screen = screens.resolve(conn, req.get('x-live-token'));
        if (!screen) return res.status(401).json({ error: 'This link has ended.' });
        return res.type('image/webp').sendFile(shows.file(conn, screen, req.params.id), { cacheControl: false, lastModified: false });
    } catch (err) {
        if (err instanceof HubError) return res.status(err.status).json({ error: err.message, code: err.code });
        console.error('live picture failed:', err.message);
        return res.status(503).json({ error: 'The hub is not ready.' });
    }
});
// Everything on the map at its place, for the map view. data.map.rev says when to ask again.
router.get('/places', rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests.' } }), withScreen((conn, screen) => places.view(conn, screen).body));
// One dot of it, for a tap: null when there is nothing
router.get('/places/at', rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests.' } }), withScreen((conn, screen, req) => ({ dot: places.dotAt(conn, screen, req.query) })));
// One agent, for the view a tap on its tile opens
router.get('/agent', rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false }), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const conn = db.get();
        const screen = screens.resolve(conn, req.get('x-live-token'));
        if (!screen) return res.status(401).json({ error: 'This link has ended.' });
        const out = feed.detail(conn, screen, String(req.query.key || ''));
        return out ? res.json(out) : res.status(404).json({ error: 'There is nothing to show.' });
    } catch (err) {
        console.error('live agent failed:', err.message);
        return res.status(503).json({ error: 'The hub is not ready.' });
    }
});
const few = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests.' } });
// A screen saves its own view (tiles or map) when it is swiped. Nothing else of the screen can change from here.
const viewFew = rateLimit({ windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests.' } });
router.post('/view', viewFew, express.json({ limit: '1kb' }), withScreen((conn, screen, req) => screens.setView(conn, screen.id, (req.body || {}).view)));
router.get('/task/:id', few, withScreen((conn, screen, req) => approvals.read(conn, screen, req.params.id)));
router.post('/task/:id/approve', few, express.json({ limit: '2kb' }), withScreen((conn, screen, req) => approvals.approve(conn, screen, req.params.id, req.body || {}, req.ip)));

router.get(['/', '/index.html'], (req, res) => {
    if (req.path === '/' && !req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(`${req.baseUrl}/`); // its files are asked for relative to /live/
    res.setHeader('Content-Security-Policy', `${CSP}; frame-src 'self'`); // the one page that holds a frame
    return res.set('Cache-Control', 'no-cache').type('html').send(SHELL);
});
// Only our own page may hold it in a frame
router.get('/screen.html', (req, res) => {
    res.setHeader('Content-Security-Policy', CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    return res.set('Cache-Control', 'no-cache').type('html').send(SCREEN);
});
router.use(express.static(PAGE, { index: false, maxAge: '5m' }));
router.use((req, res) => res.status(404).json({ error: 'Not found' }));
router.use((err, req, res, next) => (res.headersSent ? next(err) : res.status(err.status || 500).json({ error: 'Bad request.' }))); // JSON that does not parse

module.exports = router;
module.exports.closeStreams = stream.closeAll;
