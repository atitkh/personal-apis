// POST /hub/locations: a source sends location points in our own format (services/locations.js). POST /hub/locations/overland: the same from the
// Overland app. Only a loc_ token opens them (services/locationKeys.js), and it can read nothing. Mounted before the body parsers and the request
// log, because what is sent is not to be written anywhere else. The body is read only after the token is checked.
const express = require('express');
const db = require('../../db');
const { requireLocationKey, perToken, badBody } = require('../../middleware/locationKey');
const locations = require('../../services/locations');
const { watch } = require('../../services/locationQuiet');

const router = express.Router();
const fail = (res, status, error, message) => res.status(status).json({ error, message });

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

router.post('/', watch('locations'), requireLocationKey, perToken, body, receive('points', (list) => list, (counts) => counts));
// Overland sends a batch again until it reads exactly this, so points the hub refuses must not change the answer. `current` and `trip` are not
// read: `current` comes again in a later batch.
router.post('/overland', watch('overland'), requireLocationKey, perToken, body, receive('locations', locations.fromOverland, () => ({ result: 'ok' })));

router.use(badBody);

module.exports = router;
