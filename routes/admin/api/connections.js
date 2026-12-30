// Connections: apps that bring data in (services/connections). GET also lists the MCP connectors as `tools`, so that one page can show both; they
// are changed through /connectors as before. The token is never in an answer. Audited with the id and type, never the address, a name or an item.
const connections = require('../../../services/connections');
const connectors = require('../../../services/connectors');
const audit = require('../../../services/audit');
const { HubError } = require('../../../services/errors');
const { adminHandler } = require('../../lib/handle');

module.exports = (api) => {
    const handler = adminHandler(HubError, 'admin connections error:', { extra: true, async: true });
    const note = (req, conn, action, c) => audit.record(conn, 'admin', action, { id: c.id, type: c.type }, req.ip);
    const toolsOf = (c) => ({
        id: c.id, name: c.name, title: c.title, mode: c.mode, tools: c.tools, allowed: c.mode === 'off' ? 0 : c.exposed, changed: c.changed,
        last_status: c.last_status, last_checked_at: c.last_checked_at, last_call_at: c.last_call_at,
    });

    api.get('/connections', handler((req, res, conn) => {
        res.set('Cache-Control', 'no-store').json({ connections: connections.list(conn), tools: connectors.list(conn).map(toolsOf), types: connections.types() });
    }));
    api.post('/connections', handler(async (req, res, conn) => {
        const c = await connections.create(conn, req.body || {});
        note(req, conn, 'connection_added', c);
        res.status(201).json(c);
    }));
    api.get('/connections/:id', handler((req, res, conn) => { res.set('Cache-Control', 'no-store').json(connections.get(conn, req.params.id)); }));
    // Title, address or token
    api.patch('/connections/:id', handler(async (req, res, conn) => {
        const c = await connections.edit(conn, req.params.id, req.body || {});
        note(req, conn, 'connection_updated', c);
        res.json(c);
    }));
    api.post('/connections/:id/test', handler(async (req, res, conn) => { res.json(await connections.test(conn, req.params.id)); }));
    // Names and kinds of what the app offers, no values
    api.post('/connections/:id/discover', handler(async (req, res, conn) => { res.set('Cache-Control', 'no-store').json(await connections.discover(conn, req.params.id)); }));
    api.put('/connections/:id/feeds', handler((req, res, conn) => {
        const c = connections.setFeeds(conn, req.params.id, req.body?.feeds);
        note(req, conn, 'connection_feeds_set', c);
        res.json(c);
    }));
    for (const [path, paused, action] of [['pause', true, 'connection_paused'], ['resume', false, 'connection_resumed']]) {
        api.post(`/connections/:id/${path}`, handler((req, res, conn) => {
            const c = connections.setPaused(conn, req.params.id, paused);
            note(req, conn, action, c);
            res.json(c);
        }));
    }
    api.delete('/connections/:id', handler((req, res, conn) => {
        const gone = connections.remove(conn, req.params.id);
        note(req, conn, 'connection_removed', gone);
        res.json({ status: 'removed', id: gone.id });
    }));
};
