const screens = require('../../../services/liveScreens');
const { HubError } = require('../../../services/errors');

// Settings, Live screens. The token is in the answer of the POST and never again.
module.exports = (api, ctx) => {
    const { db, audit } = ctx;
    const handle = (fn) => (req, res, next) => {
        try { fn(req, res, db.get()); } catch (err) {
            if (err instanceof HubError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.field ? { field: err.field } : {}) });
            next(err);
        }
    };
    api.get('/live-screens', handle((req, res, conn) => res.json({ screens: screens.list(conn), agents: screens.agents(conn) })));
    api.post('/live-screens', handle((req, res, conn) => {
        const made = screens.create(conn, req.body);
        audit.record(conn, 'admin', 'live_screen_created', { id: made.id, name: made.name, approve: made.approve, pin: made.pin, expires_at: made.expires_at }, req.ip);
        res.status(201).json(made);
    }));
    api.patch('/live-screens/:id', handle((req, res, conn) => {
        const s = screens.update(conn, req.params.id, req.body);
        audit.record(conn, 'admin', 'live_screen_updated', { id: s.id, name: s.name, approve: s.approve, pin: s.pin }, req.ip);
        res.json(s);
    }));
    api.delete('/live-screens/:id', handle((req, res, conn) => {
        const s = screens.remove(conn, req.params.id);
        audit.record(conn, 'admin', 'live_screen_removed', s, req.ip);
        res.json({ status: 'removed', ...s });
    }));
    api.put('/live-agents', handle((req, res, conn) => {
        const { key, label, shown } = req.body || {};
        const a = screens.setAgent(conn, key, { label, shown });
        audit.record(conn, 'admin', 'live_agent_updated', { name: a.name, shown: a.shown }, req.ip);
        res.json(a);
    }));
};
