// Location sources (services/locationKeys.js): the write-only token of each. The points, visits and trips get their own routes with the pages.
const locationKeys = require('../../../services/locationKeys');
const { HubError } = require('../../../services/errors');

module.exports = (api, ctx) => {
    const { db, audit } = ctx;
    const handle = (fn) => (req, res, next) => {
        try { fn(req, res, db.get()); } catch (err) {
            if (err instanceof HubError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.field ? { field: err.field } : {}) });
            next(err);
        }
    };
    api.get('/location-keys', handle((req, res, conn) => res.json({ keys: locationKeys.list(conn) })));
    // The token is in this answer and never again. The actions start with key_ like those of API keys: the live screens leave these out.
    api.post('/location-keys', handle((req, res, conn) => {
        const made = locationKeys.create(conn, req.body || {});
        audit.record(conn, 'admin', 'key_location_created', { id: made.id, source: made.source }, req.ip);
        res.status(201).json(made);
    }));
    api.patch('/location-keys/:id', handle((req, res, conn) => {
        if (!req.body || typeof req.body.paused !== 'boolean') throw new HubError(400, 'bad_request', 'Send { paused: true } or { paused: false }.');
        const now = locationKeys.setPaused(conn, req.params.id, req.body.paused);
        audit.record(conn, 'admin', now.paused ? 'key_location_paused' : 'key_location_resumed', { id: now.id, source: now.source }, req.ip);
        res.json(now);
    }));
    api.delete('/location-keys/:id', handle((req, res, conn) => {
        const gone = locationKeys.revoke(conn, req.params.id);
        audit.record(conn, 'admin', 'key_location_revoked', { id: gone.id, source: gone.source }, req.ip);
        res.json({ status: 'revoked', ...gone });
    }));
};
