const machines = require('../../../services/machines');
const tailscale = require('../../../services/tailscaleSync');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');

module.exports = (api) => {
    // ---- machines: the dashboard's API. Works while the domain is switched off. Fields, history and restore only: a machine is created
    // with its device or network entity and goes with it (Entities), so there is no create or delete here. Changes are audited as `admin`
    // with id, entity id, rev and field names (machines.auditDetail), never a value. The Tailscale block carries the tailnet addresses and is
    // admin-only: REST, MCP, search and graph never show them. ----
    const machineHandler = adminHandler(machines.MachineError, 'admin machines error:', { extra: true });
    const machineChanged = adminChanged(machines.auditDetail);

    api.get('/machines', machineHandler((req, res, conn) => {
        const { kind, site, online, q, limit, offset } = req.query;
        res.json({ ...machines.list(conn, { kind, site, online, q, limit: limit || 500, offset }), totals: machines.totals(conn) });
    }));

    api.get('/machines/:ref', machineHandler((req, res, conn) => {
        const one = machines.get(conn, req.params.ref, { rev: req.query.rev });
        res.json({ ...one, hosts: machines.hosts(conn, one.id), history: machines.history(conn, one.id), tailscale: tailscale.detail(conn, one.entity_id) });
    }));

    api.get('/machines/:ref/hosts', machineHandler((req, res, conn) => {
        res.json(machines.hosts(conn, req.params.ref));
    }));

    api.get('/machines/:ref/history', machineHandler((req, res, conn) => {
        res.json({ revisions: machines.history(conn, req.params.ref) });
    }));

    api.patch('/machines/:ref', machineHandler((req, res, conn) => {
        machineChanged(req, res, conn, 'machine_updated', machines.update(conn, req.params.ref, req.body, 'admin', { admin: true }));
    }));

    api.post('/machines/:ref/restore', machineHandler((req, res, conn) => {
        machineChanged(req, res, conn, 'machine_restored', machines.restore(conn, req.params.ref, (req.body || {}).rev, 'admin'));
    }));
};
