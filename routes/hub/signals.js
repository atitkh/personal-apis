// POST /hub/signals: an agent's own tools say what kind of work is going on (services/signals.js). Only a sig_ token opens it
// (services/signalKeys.js). Mounted before the body parsers and the request log: agents send up to twice a second, and what they send is not
// to be written anywhere. The body is read only after the token is checked.
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../../db');
const keyLimits = require('../../middleware/keyLimits');
const signalKeys = require('../../services/signalKeys');
const signals = require('../../services/signals');

const router = express.Router();
const fail = (res, status, error, message) => res.status(status).json({ error, message });

function requireSignalKey(req, res, next) {
    res.setHeader('Cache-Control', 'no-store');
    const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
    if (!m) return fail(res, 401, 'Unauthorized', 'A signal token is required');
    // The same count as wrong API keys, so that trying both does not give twice the guesses
    const wait = keyLimits.blockedFor(req.ip);
    if (wait) {
        res.set('Retry-After', String(wait));
        return fail(res, 429, 'Too many requests', 'Too many invalid keys from this address. Try again later.');
    }
    try {
        req.signalKey = signalKeys.verify(db.get(), m[1].trim());
    } catch (err) {
        return fail(res, 503, 'Unavailable', 'Key store unavailable');
    }
    if (!req.signalKey || req.signalKey.ended) {
        // A forgotten token that goes on sending must not lock the other agents of its address out
        if (!req.signalKey) keyLimits.recordFailure(req.ip);
        return fail(res, 401, 'Unauthorized', 'Invalid or revoked signal token');
    }
    next();
}

// About two calls a second, counted per minute so that a short burst is fine
const perToken = rateLimit({ windowMs: 60 * 1000, max: 120, keyGenerator: (req) => `signal:${req.signalKey.id}`, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests', message: 'At most 120 calls a minute.' } });

router.post('/', requireSignalKey, perToken, express.json({ limit: '16kb' }), (req, res) => {
    try {
        if (!signals.record(db.get(), req.signalKey, req.body)) return fail(res, 400, 'Bad request', `Send { machine, events } with 1 to ${signals.EVENTS_MAX} events.`);
        return res.status(204).end();
    } catch (err) {
        console.error('signals failed:', err.message);
        return fail(res, 503, 'Unavailable', 'The hub is not ready.');
    }
});
// A body that cannot be read. Answered here, because the app's error handler logs, and a parse error quotes the body.
router.use((err, req, res, next) => (err.status === 413 ? fail(res, 413, 'Too large', 'At most 16 KB.') : fail(res, 400, 'Bad request', 'The body is not valid JSON.')));

module.exports = router;
