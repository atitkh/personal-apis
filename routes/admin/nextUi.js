// Serves the built React admin (admin-ui/, output routes/admin/dist-next) at /admin, only when it has been built.
// The shell is plain static assets; every data call goes to /admin/api, which needs the admin session cookie.
const express = require('express');
const fs = require('fs');
const path = require('path');

const DIST_DIR = path.join(__dirname, 'dist-next');

// As strict as the app allows: its own scripts only (no inline script, no eval). Mantine sets style attributes and
// a <style> tag for its CSS variables, so styles need 'unsafe-inline'. frame-src 'self' is the PDF preview of a
// paper's context documents (/admin/api/papers/:slug/raw). Nothing may frame these pages (the OAuth consent is here).
const CSP = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "frame-src 'self'",
    "manifest-src 'self'",
    "connect-src 'self' blob:",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
].join('; ');

function securityHeaders(req, res, next) {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
}

const isBuilt = (dir = DIST_DIR) => fs.existsSync(path.join(dir, 'index.html'));

function createNextUiRouter(dir = DIST_DIR) {
    if (!isBuilt(dir)) return null;
    const router = express.Router();
    router.use(securityHeaders);
    router.use(express.static(dir, { index: 'index.html', maxAge: '1h' }));
    router.get('*', (req, res, next) => (/^\/api(\/|$)/i.test(req.path) ? next() : res.sendFile(path.join(dir, 'index.html'))));
    return router;
}

module.exports = { createNextUiRouter, isBuilt, CSP };
