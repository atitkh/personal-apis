// The dashboard numbers: overview, the Today card (briefing) and the per-day series.
const stats = require('../../../services/adminStats');
const briefing = require('../../../services/briefing');
const statsPage = require('../../../services/stats');
const today = require('../../../services/today');

module.exports = (api, ctx) => {
    const { db } = ctx;

    api.get('/overview', (req, res) => res.json(stats.overview()));
    api.get('/today', (req, res) => res.json(today.collect(db.get())));
    // The Today card: every domain (the admin sees them all), `days` clamped 1..90.
    api.get('/briefing', (req, res) => res.json(briefing.collect(db.get(), { days: req.query.days })));

    // Numbers for the navigation: per domain, how many things in "needs attention" (all of them, not the capped list) and whether any is urgent.
    api.get('/badges', (req, res) => {
        const badges = {};
        for (const i of briefing.collect(db.get(), { days: 14, cap: Infinity }).attention) {
            const b = badges[i.domain] || (badges[i.domain] = { count: 0, urgent: false });
            b.count += i.count || 1;
            if (i.severity === 'urgent') b.urgent = true;
        }
        res.json({ badges });
    });
    api.get('/series', (req, res) => res.json(stats.series(db.get(), { days: req.query.days })));
    // The Stats page: ?range=30|90|365|all (default 90). Admin only; deadline amounts appear here and nowhere on /hub or MCP.
    api.get('/stats', (req, res) => {
        const range = statsPage.cleanRange(req.query.range);
        if (!range) return res.status(400).json({ error: 'range must be one of 30, 90, 365, all.' });
        res.json(statsPage.collect(db.get(), { range }));
    });
};
