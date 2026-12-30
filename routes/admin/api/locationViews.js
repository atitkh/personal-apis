// The map over a week, a month or all time (services/locationViews.js): heat, habits and explored. Positions, so for the admin only.
const locationViews = require('../../../services/locationViews');
const { HubError } = require('../../../services/errors');

const wrong = (field, message) => Object.assign(new HubError(400, 'bad_request', message), { field });

function asked({ range = 'month', date }) {
    if (!locationViews.RANGES.includes(range)) throw wrong('range', `Send range as one of ${locationViews.RANGES.join(', ')}.`);
    if (date === undefined) return { range };
    const at = typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
    if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== date) throw wrong('date', 'Send date as YYYY-MM-DD.');
    return { range, date };
}

module.exports = (api, ctx) => {
    for (const view of ['heat', 'habits', 'explored']) {
        api.get(`/locations/${view}`, async (req, res, next) => {
            try {
                const { range, date } = asked(req.query);
                res.set('Cache-Control', 'no-store').json(await locationViews[view](ctx.db.get(), range, date));
            } catch (err) {
                if (err instanceof HubError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.field ? { field: err.field } : {}) });
                next(err);
            }
        });
    }
};
