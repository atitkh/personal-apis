// POST /hub/health: a source sends { hours: [...], days: [...] } (services/health.js), with its loc_ token, the one it sends positions with. The
// token can read nothing. Mounted before the body parsers and the request log, like routes/hub/locations.js: what is sent is written nowhere else.
//   hours: { at (the start of the hour, with its zone), measure, value (the amount inside the hour), unit? }
//   days:  { date (local), measure, value, low?, high?, unit? }
const express = require('express');
const db = require('../../db');
const { requireDomain } = require('../../middleware/domain');
const { requireLocationKey, perToken, badBody } = require('../../middleware/locationKey');
const health = require('../../services/health');

const router = express.Router();
const fail = (res, status, error, message) => res.status(status).json({ error, message });

router.post('/', requireLocationKey, perToken, requireDomain('health'), express.json({ limit: '2mb' }), (req, res) => {
    const { hours = [], days = [] } = req.body || {};
    if (!Array.isArray(hours) || !Array.isArray(days) || !(req.body?.hours || req.body?.days)) return fail(res, 400, 'Bad request', 'Send { hours: [...], days: [...] }.');
    try {
        return res.json(health.store(db.get(), req.locationKey, { hours, days }));
    } catch (err) {
        console.error('health failed:', err.code || err.name); // not the message: it is about what was sent
        return fail(res, 503, 'Unavailable', 'The hub is not ready.');
    }
});
router.use(badBody);

module.exports = router;
