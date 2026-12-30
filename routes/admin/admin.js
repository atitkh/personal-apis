// The admin dashboard: static page at /admin and its JSON API at /admin/api.
// Sign in with ADMIN_KEY (from .env) -> a 12 hour cookie session. If ADMIN_KEY is unset or shorter than
// 32 characters the whole section answers 404, so it is off by default.
const express = require('express');
const path = require('path');
const rateLimit = require('express-rate-limit');
const db = require('../../db');
const adminAuth = require('../../services/adminAuth');
const audit = require('../../services/audit');

const COOKIE = 'hub_admin';
const PUBLIC_DIR = path.join(__dirname, 'public');
const CSP = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "frame-src 'self'", // the PDF preview of a paper's context documents
    "font-src 'self'",
    "manifest-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
].join('; ');

function readCookie(req, name) {
    for (const part of (req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === name) {
            try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { return null; }
        }
    }
    return null;
}

// One router serves both mounts: /admin (the API; the React admin is served after it) and /admin-classic (the old pages and their
// API calls). The cookie is scoped to the mount that signed in.
const isClassic = (req) => String(req.baseUrl || '').toLowerCase().startsWith('/admin-classic');
// /admin-classic exists only when asked for: ADMIN_CLASSIC_UI=on, or OAUTH_CONSENT_UI=classic (its consent page lives there).
const classicEnabled = () => ['on', '1', 'true', 'yes'].includes(String(process.env.ADMIN_CLASSIC_UI || '').trim().toLowerCase())
    || String(process.env.OAUTH_CONSENT_UI || '').trim().toLowerCase() === 'classic';

function setSessionCookie(req, res, token, maxAgeSeconds) {
    const parts = [`${COOKIE}=${encodeURIComponent(token)}`, `Path=${isClassic(req) ? '/admin-classic' : '/admin'}`, 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSeconds}`];
    if (req.secure) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
}

function createAdminRouter({ loginMax = 5, loginWindowMs = 15 * 60 * 1000 } = {}) {
    const router = express.Router();

    router.use((req, res, next) => {
        if (!adminAuth.isEnabled()) return res.status(404).json({ error: 'Not found' });
        if (isClassic(req) && !classicEnabled()) return res.status(404).json({ error: 'Not found' });
        // Outside the API, /admin belongs to the React admin (routes/admin/nextUi.js).
        if (!isClassic(req) && !/^\/api(\/|$)/i.test(req.path)) return next('router');
        res.removeHeader('Access-Control-Allow-Origin'); // the global CORS rule must not apply here
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Content-Security-Policy', CSP);
        next();
    });

    // Only API calls count: one page load fetches about 30 static files, which would use the budget up fast.
    // '/api/' with the slash: the page's own script is /api.js, and refusing that one leaves a blank page.
    // The budget is per 15 minutes and a single bulk clean-up (delete 50 episodes: preview, delete and refresh each) used up 600.
    router.use(rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 3000,
        standardHeaders: true,
        legacyHeaders: false,
        skip: (req) => !req.path.startsWith('/api/') || req.path.startsWith('/api/map/'), // the map has its own budget (api/map.js)
    }));

    // The page uses relative URLs, so /admin must become /admin/ first.
    router.use((req, res, next) => {
        if (req.path === '/' && !req.originalUrl.split('?')[0].endsWith('/')) {
            return res.redirect(302, `${req.baseUrl}/`);
        }
        next();
    });
    router.use(express.static(PUBLIC_DIR, {
        index: 'index.html',
        setHeaders: (res, file) => {
            if (file.endsWith('.webmanifest')) res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        },
    }));

    const api = express.Router();
    router.use('/api', api);
    const smallJson = express.json({ limit: '20kb' });
    // The paper doc upload, file writes and wardrobe photo have their own larger parsers, behind the session check (routes/admin/api/papers.js, routes/admin/api/wardrobe.js).
    const ownParser = (req) => (req.method === 'POST' && /^\/papers\/[^/]+\/docs\/?$/i.test(req.path)) || (req.method !== 'GET' && /^\/papers\/[^/]+\/file(\/move)?\/?$/i.test(req.path)) || (req.method === 'PUT' && /^\/(wardrobe\/items|vehicles)\/[^/]+\/photo\/?$/i.test(req.path));
    api.use((req, res, next) => (ownParser(req) ? next() : smallJson(req, res, next)));

    // Cookies are SameSite=Strict already; requiring a custom header on every change adds a second lock.
    api.use((req, res, next) => {
        if (['GET', 'HEAD'].includes(req.method)) return next();
        if (req.get('x-requested-with') !== 'hub-admin') {
            return res.status(403).json({ error: 'Missing X-Requested-With header' });
        }
        next();
    });

    const loginLimiter = rateLimit({
        windowMs: loginWindowMs,
        max: loginMax,
        skipSuccessfulRequests: true, // only wrong keys count
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Too many wrong keys. Try again in a few minutes.' },
    });

    api.post('/login', loginLimiter, (req, res) => {
        const conn = db.get();
        if (!adminAuth.checkKey(req.body && req.body.key)) {
            audit.record(conn, 'anonymous', 'login_failed', null, req.ip);
            return res.status(401).json({ error: 'That key is not right.' });
        }
        const session = adminAuth.createSession(conn, { ip: req.ip, userAgent: req.get('user-agent') });
        audit.record(conn, 'admin', 'login', null, req.ip);
        setSessionCookie(req, res, session.token, session.maxAgeSeconds);
        res.json({ ok: true, expiresAt: session.expiresAt });
    });

    api.get('/session', (req, res) => {
        const session = adminAuth.getSession(db.get(), readCookie(req, COOKIE));
        res.json(session ? { authenticated: true, expiresAt: session.expiresAt } : { authenticated: false });
    });

    api.post('/logout', (req, res) => {
        const conn = db.get();
        const token = readCookie(req, COOKIE);
        if (adminAuth.getSession(conn, token)) audit.record(conn, 'admin', 'logout', null, req.ip);
        adminAuth.destroySession(conn, token);
        setSessionCookie(req, res, '', 0);
        res.json({ ok: true });
    });

    // Everything below needs a live session.
    api.use((req, res, next) => {
        if (!adminAuth.getSession(db.get(), readCookie(req, COOKIE))) {
            return res.status(401).json({ error: 'Sign in first.' });
        }
        next();
    });

    // The routes, one module per domain. The order is the order they were registered in before the split: fixed words
    // come before params inside a module (/flights/sources before /flights/:id), and modules do not share paths.
    const ctx = { db, audit };
    require('./api/overview')(api, ctx);
    require('./api/backups')(api, ctx);
    require('./api/settings')(api, ctx);
    require('./api/activity')(api, ctx);
    require('./api/keys')(api, ctx);
    require('./api/domains')(api, ctx);
    require('./api/agents')(api, ctx);
    require('./api/oauth')(api, ctx);
    require('./api/digests')(api, ctx);
    require('./api/places')(api, ctx);
    require('./api/flights')(api, ctx);
    require('./api/deadlines')(api, ctx);
    require('./api/preferences')(api, ctx);
    require('./api/entities')(api, ctx);
    require('./api/notes')(api, ctx);
    require('./api/webhooks')(api, ctx);
    require('./api/search')(api, ctx);
    require('./api/links')(api, ctx);
    require('./api/graph')(api, ctx);
    require('./api/trips')(api, ctx);
    require('./api/projects')(api, ctx);
    require('./api/machines')(api, ctx);
    require('./api/papers')(api, ctx);
    require('./api/publications')(api, ctx);
    require('./api/portfolioEntries')(api, ctx);
    require('./api/awards')(api, ctx);
    require('./api/names')(api, ctx);
    require('./api/lifelog')(api, ctx);
    require('./api/agentTasks')(api, ctx);
    require('./api/wardrobe')(api, ctx);
    require('./api/vehicles')(api, ctx);
    require('./api/connectors')(api, ctx);
    require('./api/connections')(api, ctx);
    require('./api/assets')(api, ctx);
    require('./api/live')(api, ctx);
    require('./api/signals')(api, ctx);
    require('./api/locations')(api, ctx);
    require('./api/locationViews')(api, ctx);
    require('./api/health')(api, ctx);
    require('./api/map')(api, ctx);

    api.use((req, res) => res.status(404).json({ error: 'Not found' }));
    return router;
}

module.exports = { createAdminRouter, COOKIE };
