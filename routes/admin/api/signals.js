// Work signals (services/signals.js): what each agent reports now, and the tokens it reports with.
const signals = require('../../../services/signals');
const signalKeys = require('../../../services/signalKeys');
const { HubError } = require('../../../services/errors');

const RECENT = 50;

module.exports = (api, ctx) => {
    const { db, audit } = ctx;
    const handle = (fn) => (req, res, next) => {
        try { fn(req, res, db.get()); } catch (err) {
            if (err instanceof HubError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.field ? { field: err.field } : {}) });
            next(err);
        }
    };
    api.get('/signals', (req, res) => {
        const at = Date.now();
        res.json({ at, agents: signals.agents(at).map((agent) => ({ agent, now: signals.now(agent, at), recent: signals.recent(agent, at, RECENT) })) });
    });
    api.get('/signal-keys', handle((req, res, conn) => res.json({ keys: signalKeys.list(conn, req.query.agent) })));
    // The token is in this answer and never again. The actions start with key_ like those of API keys: the live screens leave these out.
    api.post('/signal-keys', handle((req, res, conn) => {
        const made = signalKeys.create(conn, req.body || {});
        audit.record(conn, 'admin', 'key_signal_created', { id: made.id, agent: made.agent }, req.ip);
        res.status(201).json(made);
    }));
    api.delete('/signal-keys/:id', handle((req, res, conn) => {
        const gone = signalKeys.revoke(conn, req.params.id);
        audit.record(conn, 'admin', 'key_signal_revoked', { id: gone.id, agent: gone.agent }, req.ip);
        res.json({ status: 'revoked', ...gone });
    }));
};
