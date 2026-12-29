// POST /hub/locations: a source sends location points in our own format (services/locations.js). POST /hub/locations/overland: the same from the
// Overland app. Only a loc_ token opens them (services/locationKeys.js), and it can read nothing. Mounted before the body parsers and the request
// log, because what is sent is not to be written anywhere else. The body is read only after the token is checked.
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../../db');
const keyLimits = require('../../middleware/keyLimits');
const locationKeys = require('../../services/locationKeys');
const locations = require('../../services/locations');

const router = express.Router();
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
// Overland's largest batch is 1000 points of about 600 bytes
const body = express.json({ limit: '2mb' });

// Answers with what `answer` makes of the counts, once they are in the database.
const receive = (field, read, answer) => (req, res) => {
    const list = req.body && req.body[field];
    if (!Array.isArray(list)) return fail(res, 400, 'Bad request', `Send { ${field}: [...] }.`);
    try {
        return res.json(answer(locations.store(db.get(), req.locationKey, read(list))));
    } catch (err) {
        console.error('locations failed:', err.code || err.name); // not the message: it is about what was sent
        return fail(res, 503, 'Unavailable', 'The hub is not ready.');
    }
};

router.post('/', requireLocationKey, perToken, body, receive('points', (list) => list, (counts) => counts));
// Overland sends a batch again until it reads exactly this, so points the hub refuses must not change the answer. `current` and `trip` are not
// read: `current` comes again in a later batch.
router.post('/overland', requireLocationKey, perToken, body, receive('locations', locations.fromOverland, () => ({ result: 'ok' })));

// A body that cannot be read. Answered here, because the app's error handler logs, and a parse error quotes the body.
router.use((err, req, res, next) => (err.status === 413 ? fail(res, 413, 'Too large', 'At most 2 MB.') : fail(res, 400, 'Bad request', 'The body is not valid JSON.')));

module.exports = router;
