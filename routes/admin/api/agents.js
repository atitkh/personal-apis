// Agent access (/hub/mcp): tools, what each key sees now, recent calls.
const agents = require('../../../services/mcp/agents');
const board = require('../../../services/agentsBoard');
const { HubError } = require('../../../services/errors');

module.exports = (api, ctx) => {
    const { db } = ctx;

    // ---- agent access (/hub/mcp): tools, what each key sees now, recent calls ----
    api.get('/agents', (req, res) => res.json(agents.summary(db.get())));

    // ---- who works on what (services/agentsBoard.js): ?span=day|week|month&date=YYYY-MM-DD ----
    const handle = (fn) => (req, res, next) => {
        try { res.json(fn(db.get(), req)); } catch (err) {
            if (err instanceof HubError) return res.status(err.status).json({ error: err.message, code: err.code });
            next(err);
        }
    };
    api.get('/agents/board', handle((conn, req) => board.all(conn, req.query)));
    api.get('/agents/board/:agent', handle((conn, req) => board.one(conn, req.params.agent, req.query)));
};
