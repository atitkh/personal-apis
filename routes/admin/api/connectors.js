const connectors = require('../../../services/connectors');
const audit = require('../../../services/audit');
const { HubError } = require('../../../services/errors');
const { adminHandler } = require('../../lib/handle');

const ADMIN = 'admin';

module.exports = (api) => {
    // ---- MCP relay connectors: the dashboard's API, behind the admin session guard. Writes are audited with ids, the connector
    // name (a plain word), field names and counts: never the url (it can carry a token), the credential, tool text or arguments. ----
    const handler = adminHandler(HubError, 'admin connectors error:', { extra: true });
    const asyncHandler = adminHandler(HubError, 'admin connectors error:', { extra: true, async: true });
    const body = (req) => req.body || {};
    const note = (req, conn, action, detail) => audit.record(conn, ADMIN, action, detail, req.ip);

    api.get('/connectors', handler((req, res, conn) => { res.json({ connectors: connectors.list(conn) }); }));

    api.post('/connectors', handler((req, res, conn) => {
        const out = connectors.add(conn, body(req), ADMIN);
        note(req, conn, 'connector_added', { id: out.id, name: out.name });
        res.status(201).json(out);
    }));

    // Tool routes first: /connectors/tools/:toolId/... never collides with /connectors/:id/...
    api.post('/connectors/tools/:toolId/approve', handler((req, res, conn) => {
        const out = connectors.approveTool(conn, req.params.toolId, { access: body(req).access, enabled: body(req).enabled });
        note(req, conn, 'connector_tool_approved', { tool_id: out.id, access: out.access, enabled: out.enabled });
        res.json(out);
    }));
    api.post('/connectors/tools/:toolId/disable', handler((req, res, conn) => {
        const out = connectors.disableTool(conn, req.params.toolId);
        note(req, conn, 'connector_tool_disabled', { tool_id: out.id });
        res.json(out);
    }));

    api.post('/connectors/:id/approve-new', handler((req, res, conn) => {
        const out = connectors.approveNew(conn, req.params.id, body(req).which);
        note(req, conn, 'connector_tools_approved', { id: Number(req.params.id), count: out.approved.length, read: out.read, write: out.write });
        res.json(out);
    }));

    api.get('/connectors/:id', handler((req, res, conn) => { res.json({ ...connectors.get(conn, req.params.id), tool_list: connectors.tools(conn, req.params.id) }); }));

    api.patch('/connectors/:id', handler((req, res, conn) => {
        const out = connectors.edit(conn, req.params.id, body(req), ADMIN);
        note(req, conn, 'connector_updated', { id: out.id, fields: Object.keys(body(req)).slice(0, 10) });
        res.json(out);
    }));

    api.post('/connectors/:id/mode', handler((req, res, conn) => {
        const out = connectors.setMode(conn, req.params.id, body(req).mode, ADMIN);
        note(req, conn, 'connector_mode_set', { id: out.id, mode: out.mode });
        res.json(out);
    }));

    api.post('/connectors/:id/test', asyncHandler(async (req, res, conn) => { res.json(await connectors.test(conn, req.params.id)); }));

    api.post('/connectors/:id/discover', asyncHandler(async (req, res, conn) => {
        const out = await connectors.discover(conn, req.params.id);
        note(req, conn, 'connector_discovered', { id: Number(req.params.id), added: out.added.length, changed: out.changed.length, gone: out.gone.length });
        res.json(out);
    }));

    api.delete('/connectors/:id', handler((req, res, conn) => {
        const out = connectors.remove(conn, req.params.id);
        note(req, conn, 'connector_removed', { id: out.id, name: out.name });
        res.json(out);
    }));
};
