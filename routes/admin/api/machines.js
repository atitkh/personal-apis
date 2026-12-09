const machines = require('../../../services/machines');
const tailscale = require('../../../services/tailscaleSync');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');
const { removal } = require('../../lib/remove');

module.exports = (api) => {
    // ---- machines: the dashboard's API. Works while the domain is switched off. Create, edit (name, aliases, kind, description and the
    // fields), history, restore and permanent delete (refused while a project names the machine). Changes are audited as `admin`
    // with id, kind, rev and field names (machines.auditDetail), never a value. The Tailscale block carries the tailnet addresses and is
    // admin-only: REST, MCP, search and graph never show them. ----
    const machineHandler = adminHandler(machines.MachineError, 'admin machines error:', { extra: true });
    const machineChanged = adminChanged(machines.auditDetail);

    api.get('/machines', machineHandler((req, res, conn) => {
        const { kind, site, online, q, limit, offset } = req.query;
        res.json({ ...machines.list(conn, { kind, site, online, q, limit: limit || 500, offset }), totals: machines.totals(conn) });
    }));

    api.post('/machines', machineHandler((req, res, conn) => {
        machineChanged(req, res, conn, 'machine_created', machines.create(conn, req.body, 'admin', { admin: true }), 201);
    }));

    api.get('/machines/:ref', machineHandler((req, res, conn) => {
        const one = machines.get(conn, req.params.ref, { rev: req.query.rev });
        res.json({ ...one, hosts: machines.hosts(conn, one.id), history: machines.history(conn, one.id), tailscale: tailscale.detail(conn, one.id) });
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

    // Permanent delete. Body { confirm: true, backup?: true }. Its links, Tailscale state and revisions go with it.
    api.get('/machines/:ref/delete-preview', machineHandler((req, res, conn) => {
        res.json(machines.removalPreview(conn, req.params.ref));
    }));
    const asyncHandler = adminHandler(machines.MachineError, 'admin machines error:', { extra: true, async: true });
    api.delete('/machines/:ref', asyncHandler((req, res, conn) => removal(req, res, conn, 'machine_deleted', {
        plan: () => {
            if (!req.body || req.body.confirm !== true) throw new machines.MachineError(400, 'confirm_required', 'Send confirm: true to delete permanently.');
            const pre = machines.removalPreview(conn, req.params.ref);
            if (pre.counts.hosts) throw new machines.MachineError(409, 'in_use', 'A project names this machine as a location or deployment host; change it first.');
        },
        run: () => machines.remove(conn, req.params.ref, req.body),
        detail: machines.removedAuditDetail,
    })));
};
