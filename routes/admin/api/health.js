// Health values for the dashboard (services/health.js): one day with its hours, and the days of a week. Read only, and not in the activity log.
const health = require('../../../services/health');
const { HubError } = require('../../../services/errors');

module.exports = (api, ctx) => {
    const { db } = ctx;
    const handle = (fn) => (req, res, next) => {
        try { res.set('Cache-Control', 'no-store').json(fn(db.get(), req.query)); } catch (err) {
            if (err instanceof HubError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.field ? { field: err.field } : {}) });
            next(err);
        }
    };
    api.get('/health/day', handle((conn, q) => health.dayOf(conn, q.date)));
    api.get('/health/range', handle((conn, q) => health.range(conn, q.from, q.to)));
};
