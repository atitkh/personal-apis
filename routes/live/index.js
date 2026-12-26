// The live screen (services/liveFeed.js): a full-screen page for a display that stays on, opened with a view-only link made in Settings.
// The link's token is behind the # of the address, so no server or proxy ever logs it; the page sends it in a header, and only to /live/data.
const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const rateLimit = require('express-rate-limit');
const db = require('../../db');
const screens = require('../../services/liveScreens');
const feed = require('../../services/liveFeed');
const stream = require('./stream');

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// The script and styles are asked for with their version: a proxy may tell browsers to keep them for hours. The data carries the version too,
// so a screen that has been open for weeks loads the new page by itself.
const PAGE = path.join(__dirname, 'page');
const [html, ...files] = ['index.html', 'live.js', 'live.css'].map((f) => fs.readFileSync(path.join(PAGE, f), 'utf8'));
const VERSION = crypto.createHash('sha256').update([html, ...files].join('\0')).digest('hex').slice(0, 12);
const INDEX = html.replace(/(src|href)="(live\.(?:js|css))"/g, `$1="$2?v=${VERSION}"`);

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
        return res.json({ ...feed.current(conn, screen), version: VERSION });
    } catch (err) {
        console.error('live data failed:', err.message);
        return res.status(503).json({ error: 'The hub is not ready.' });
    }
});
router.get('/stream', stream.handler(VERSION));
router.get(['/', '/index.html'], (req, res) => {
    if (req.path === '/' && !req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(`${req.baseUrl}/`); // its files are asked for relative to /live/
    return res.set('Cache-Control', 'no-cache').type('html').send(INDEX);
});
router.use(express.static(PAGE, { index: false, maxAge: '5m' }));
router.use((req, res) => res.status(404).json({ error: 'Not found' }));

module.exports = router;
module.exports.closeStreams = stream.closeAll;
