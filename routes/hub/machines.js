// /hub/machines: the machines domain over REST. Mounted by hub.js, which supplies the rate limit, the JSON body parser, no-store and
// `handle` (turns a MachineError into a JSON error). A machine is addressed by its id, its entity id, its name, an alias or the slug of
// its name (a name two machines share is a 409).
//   machines:read       list, locate, hosts, get, history
//   machines:api-write  update the fields, restore (also needs machines:read: the answer is the machine)
// There is no POST and no DELETE: a machine is made with its device or network entity and goes with it. Name, kind and aliases are
// the entity's (Entities). hosts is computed from the projects on every read; the Tailscale state is online and last_seen only, never an
// address. Changes are audited with machines.auditDetail: id, entity id, rev and field names, never a value.
const express = require('express');
const briefing = require('../../services/briefing');
const machines = require('../../services/machines');
const { keyChanged } = require('../lib/changed');
const apiKeys = require('../../services/apiKeys');
const { requireScope } = require('../../middleware/apiKey');
const { requireDomain } = require('../../middleware/domain');

module.exports = (handle) => {
    const router = express.Router();
    const read = [requireScope('machines:read'), requireDomain('machines')];
    // One requireScope only: each one counts the call against the key's limit.
    const alsoRead = (req, res, next) => (apiKeys.hasScope(req.apiKey.scopes, 'machines:read') ? next()
        : res.status(403).json({ error: 'Forbidden', message: 'This key lacks the "machines:read" scope' }));
    const write = [requireScope('machines:api-write'), alsoRead, requireDomain('machines')];

    const changed = keyChanged(machines.auditDetail);

    router.get('/', read, handle((req, res, conn) => {
        const { kind, site, online, q, limit, offset } = req.query;
        res.json(machines.list(conn, { kind, site, online, q, limit, offset }));
    }));

    // Fixed words before /:ref.
    router.get('/hosts', read, handle((req, res, conn) => {
        res.json(machines.hostsAll(conn));
    }));

    router.get('/locate', read, handle((req, res, conn) => {
        res.json(machines.locate(conn, req.query.q));
    }));

    router.get('/:ref', read, handle((req, res, conn) => {
        res.json(machines.get(conn, req.params.ref, { rev: req.query.rev }));
    }));

    router.get('/:ref/hosts', read, handle((req, res, conn) => {
        res.json(machines.hosts(conn, req.params.ref));
    }));

    router.get('/:ref/history', read, handle((req, res, conn) => {
        res.json({ revisions: machines.history(conn, req.params.ref) });
    }));

    router.patch('/:ref', write, handle((req, res, conn) => {
        changed(req, res, conn, 'machine_updated', machines.update(conn, req.params.ref, req.body, req.apiKey.name, { visible: briefing.visibleDomainsFor(conn, req.apiKey) }));
    }));

    router.post('/:ref/restore', write, handle((req, res, conn) => {
        changed(req, res, conn, 'machine_restored', machines.restore(conn, req.params.ref, (req.body || {}).rev, req.apiKey.name, { visible: briefing.visibleDomainsFor(conn, req.apiKey) }));
    }));

    return router;
};
