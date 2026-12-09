const entities = require('../../../services/entities');
const suggestions = require('../../../services/entitySuggestions');
const bridge = require('../../../services/entityBridge');
const tailscale = require('../../../services/tailscaleSync');
const settings = require('../../../services/settings');
const audit = require('../../../services/audit');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');
const { removal } = require('../../lib/remove');
const { needConfirm } = require('../../../services/lib/remove');

module.exports = (api) => {
    // ---- entities: the dashboard's API. Works while the domain is switched off. Changes are audited as `admin` with
    // id, kind, rev and field names (entities.auditDetail), never the name, aliases or notes. ----
    const entityHandler = adminHandler(entities.EntityError, 'admin entities error:', { extra: true, async: true });
    const entityChanged = adminChanged(entities.auditDetail);

    // The review queue ("Suggested" tab). Counts and ids in the audit, never a name.
    const suggestChanged = adminChanged(suggestions.auditDetail);
    api.get('/entities/suggestions', entityHandler((req, res, conn) => {
        const status = req.query.status || 'pending';
        res.json({ status, suggestions: suggestions.list(conn, { status, limit: req.query.limit || 200 }), counts: suggestions.counts(conn) });
    }));
    api.post('/entities/suggestions/dismiss-all', entityHandler((req, res, conn) => {
        const result = suggestions.dismissAllPending(conn, 'admin');
        if (result.status !== 'unchanged') audit.record(conn, 'admin', 'entity_suggestions_dismissed', { count: result.count }, req.ip);
        res.json({ ...result, counts: suggestions.counts(conn) });
    }));
    api.delete('/entities/suggestions', entityHandler((req, res, conn) => removal(req, res, conn, 'entity_suggestion_deleted', {
        plan: () => { needConfirm(bad, req.body); },
        run: () => suggestions.removeWhere(conn, (req.body || {}).status, req.body),
        detail: suggestions.auditDetail,
    })));
    api.post('/entities/suggestions/:id/accept', entityHandler((req, res, conn) => {
        suggestChanged(req, res, conn, 'entity_suggestion_accepted', suggestions.accept(conn, req.params.id, req.body, 'admin'));
    }));
    api.post('/entities/suggestions/:id/dismiss', entityHandler((req, res, conn) => {
        suggestChanged(req, res, conn, 'entity_suggestion_dismissed', suggestions.dismiss(conn, req.params.id, 'admin'));
    }));
    api.delete('/entities/suggestions/:id', entityHandler((req, res, conn) => removal(req, res, conn, 'entity_suggestion_deleted', {
        plan: () => { needConfirm(bad, req.body); },
        run: () => suggestions.remove(conn, req.params.id, req.body),
        detail: suggestions.auditDetail,
    })));

    // Tailscale sync (admin only). Unavailable is a normal answer, never an error. Audit rows: counts and ids only (a prune is audited by the service).
    // HubError: an Add can also be refused by the machines service (a name another machine has).
    const tsHandler = adminHandler(require('../../../services/errors').HubError, 'admin tailscale error:', { extra: true, async: true });
    const tsPayload = (conn) => ({
        ...tailscale.state(conn),
        settings: Object.fromEntries(['sync', 'refresh_minutes', 'ignore_mobile', 'stale_days', 'offline_alert_hours', 'auto_prune', 'socket'].map((k) => [k, settings.get(conn, `tailscale_${k}`)])),
        devices: [...tailscale.statusMap(conn)].map(([id, v]) => ({ id, ...v })),
        suggestions: tailscale.suggestions(conn),
    });
    api.get('/entities/tailscale', tsHandler((req, res, conn) => res.json(tsPayload(conn))));
    api.post('/entities/tailscale/sync', tsHandler(async (req, res, conn) => {
        const out = await tailscale.sync(conn);
        res.json({ result: out, ...tsPayload(conn) });
    }));
    api.post('/entities/tailscale/suggestions/:id/accept', tsHandler((req, res, conn) => {
        const r = tailscale.accept(conn, req.params.id, 'admin');
        audit.record(conn, 'admin', 'machine_suggestion_accepted', tailscale.auditDetail(r), req.ip);
        res.json({ ...r, ...tsPayload(conn) });
    }));
    api.post('/entities/tailscale/suggestions/:id/dismiss', tsHandler((req, res, conn) => {
        const r = tailscale.dismiss(conn, req.params.id);
        if (r.status !== 'unchanged') audit.record(conn, 'admin', 'machine_suggestion_dismissed', tailscale.auditDetail(r), req.ip);
        res.json({ ...r, ...tsPayload(conn) });
    }));

    api.get('/entities', entityHandler((req, res, conn) => {
        const { kind, q, limit, offset } = req.query;
        res.json(entities.list(conn, { kind, q, limit: limit || 200, offset }));
    }));

    api.post('/entities', entityHandler((req, res, conn) => {
        entityChanged(req, res, conn, 'entity_created', entities.create(conn, req.body, 'admin'), 201);
    }));

    api.get('/entities/:id', entityHandler((req, res, conn) => {
        res.json({ ...entities.get(conn, req.params.id, { rev: req.query.rev }), history: entities.history(conn, req.params.id), project_record: bridge.recordOf(conn, Number(req.params.id)) });
    }));

    api.get('/entities/:id/history', entityHandler((req, res, conn) => {
        res.json({ revisions: entities.history(conn, req.params.id) });
    }));

    api.patch('/entities/:id', entityHandler((req, res, conn) => {
        entityChanged(req, res, conn, 'entity_updated', entities.update(conn, req.params.id, req.body, 'admin'));
    }));

    api.post('/entities/:id/restore', entityHandler((req, res, conn) => {
        entityChanged(req, res, conn, 'entity_restored', entities.restore(conn, req.params.id, (req.body || {}).rev, 'admin'));
    }));

    // Permanent delete (admin only). Body { confirm: true, backup?: true }. The entity's links go with it.
    const bad = (code, message, status) => new entities.EntityError(status || 400, code, message);

    api.get('/entities/:id/delete-preview', entityHandler((req, res, conn) => {
        res.json(entities.removalPreview(conn, req.params.id));
    }));

    // Merge (admin only): GET previews, POST { into, confirm: true, backup? } folds this entity into `into` (services/entityBridge.js).
    const bridgeHandler = adminHandler(bridge.BridgeError, 'admin entity merge error:', { extra: true, async: true });
    api.get('/entities/:id/merge-preview', bridgeHandler((req, res, conn) => {
        res.json(bridge.mergePreview(conn, req.params.id, req.query.into));
    }));
    api.post('/entities/:id/merge', bridgeHandler((req, res, conn) => removal(req, res, conn, 'entity_merged', {
        plan: () => {
            if ((req.body || {}).confirm !== true) throw new bridge.BridgeError(400, 'confirm_required', 'Merging is permanent. Send confirm: true to apply.');
            const pre = bridge.mergePreview(conn, req.params.id, (req.body || {}).into);
            if (pre.blockers.length) throw new bridge.BridgeError(409, 'merge_blocked', bridge.REFUSALS[pre.blockers[0]], { blockers: pre.blockers });
        },
        run: () => bridge.merge(conn, req.params.id, (req.body || {}).into, 'admin', { confirm: true }),
        detail: bridge.mergeAuditDetail,
    })));

    api.delete('/entities/:id', entityHandler((req, res, conn) => removal(req, res, conn, 'entity_deleted', {
        plan: () => { needConfirm(bad, req.body); entities.removalPreview(conn, req.params.id); },
        run: () => entities.remove(conn, req.params.id, req.body),
        detail: entities.removedAuditDetail,
    })));
};
