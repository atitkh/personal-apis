// GET /hub/picture/:token: shows the one picture a one-time picture link was made for (services/pictureLinks.js), once.
const express = require('express');
const rateLimit = require('express-rate-limit');
const links = require('../../services/pictureLinks');

const router = express.Router();
router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false }));

router.get('/:token', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const grant = links.consume(req.params.token);
    if (!grant) return res.status(404).json({ error: 'bad_link', message: 'This picture link is unknown, used or expired. Ask for a new one.' });
    res.set({ 'Content-Type': grant.mime, 'X-Content-Type-Options': 'nosniff' });
    return res.send(grant.buffer);
});

module.exports = router;
