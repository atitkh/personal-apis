// Health values for the dashboard (services/health.js): one day with its hours, and the days of a week. Read only, and not in the activity log.
const health = require('../../../services/health');
const tz = require('../../../services/lib/tz');
const { HubError } = require('../../../services/errors');

module.exports = (api, ctx) => {
    const { db } = ctx;
    const handle = (fn) => (req, res, next) => {
        try { res.set('Cache-Control', 'no-store').json(fn(db.get(), req.query)); } catch (err) {
            if (err instanceof HubError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.field ? { field: err.field } : {}) });
            next(err);
        }
    };
    // Without a date: today, where Atit is. The page also needs to know which day that is, and how far it has come.
    api.get('/health/day', handle((conn, q) => {
        const now = Date.now();
        const today = tz.todayIn(tz.hubTz(conn, new Date(now)), new Date(now));
        return { ...health.dayOf(conn, q.date ?? today, now), today, now };
    }));
    api.get('/health/range', handle((conn, q) => health.range(conn, q.from, q.to)));
};
