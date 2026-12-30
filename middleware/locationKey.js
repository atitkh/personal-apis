// The way in for the write-only tokens of services/locationKeys.js (POST /hub/locations and /hub/health): req.locationKey is { id, source, paused }.
const rateLimit = require('express-rate-limit');
const db = require('../db');
const keyLimits = require('./keyLimits');
const locationKeys = require('../services/locationKeys');

const fail = (res, status, error, message) => res.status(status).json({ error, message });

function requireLocationKey(req, res, next) {
    res.setHeader('Cache-Control', 'no-store');
    const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
    if (!m) return fail(res, 401, 'Unauthorized', 'A location token is required');
    // The same count as wrong API keys, so that trying both does not give twice the guesses
    const wait = keyLimits.blockedFor(req.ip);
    if (wait) {
        res.set('Retry-After', String(wait));
        return fail(res, 429, 'Too many requests', 'Too many invalid keys from this address. Try again later.');
    }
    try {
        req.locationKey = locationKeys.verify(db.get(), m[1].trim());
    } catch (err) {
        return fail(res, 503, 'Unavailable', 'Key store unavailable');
    }
    if (!req.locationKey || req.locationKey.ended) {
        // A phone that goes on sending with an old token must not lock the others of its address out
        if (!req.locationKey) keyLimits.recordFailure(req.ip);
        return fail(res, 401, 'Unauthorized', 'Invalid or revoked location token');
    }
    next();
}

// Enough for a phone that empties its queue after days without a connection
const perToken = rateLimit({ windowMs: 60 * 1000, max: 120, keyGenerator: (req) => `location:${req.locationKey.id}`, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests', message: 'At most 120 calls a minute.' } });

// A body that cannot be read. Answered here, because the app's error handler logs, and a parse error quotes the body.
const badBody = (err, req, res, next) => (err.status === 413 ? fail(res, 413, 'Too large', 'At most 2 MB.') : fail(res, 400, 'Bad request', 'The body is not valid JSON.')); // eslint-disable-line no-unused-vars

module.exports = { requireLocationKey, perToken, badBody };
