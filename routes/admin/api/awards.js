const awards = require('../../../services/awards');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');
const { removal } = require('../../lib/remove');

module.exports = (api) => {
    // ---- awards (services/awards.js), the Awards tab of the Portfolio page. Audit rows carry ids and field names, never titles. ----
    const handler = adminHandler(awards.AwardError, 'admin awards error:', { extra: true, async: true });
    const changed = adminChanged(awards.auditDetail);
    const base = '/portfolio/awards';

    api.get(base, handler((req, res, conn) => res.json({ awards: awards.list(conn) })));
    api.post(base, handler((req, res, conn) => changed(req, res, conn, 'award_created', awards.create(conn, req.body, 'admin'), 201)));
    api.get(`${base}/:id`, handler((req, res, conn) => res.json(req.query.rev ? awards.revision(conn, req.params.id, req.query.rev) : awards.get(conn, req.params.id))));
    api.patch(`${base}/:id`, handler((req, res, conn) => changed(req, res, conn, 'award_updated', awards.update(conn, req.params.id, req.body, 'admin'))));
    // The "Show on website" switch: body { show: true | false }.
    api.put(`${base}/:id/website`, handler((req, res, conn) => changed(req, res, conn, 'award_updated', awards.setShown(conn, req.params.id, (req.body || {}).show, 'admin'))));
    api.post(`${base}/:id/restore`, handler((req, res, conn) => changed(req, res, conn, 'award_restored', awards.restore(conn, req.params.id, (req.body || {}).rev, 'admin'))));
    api.delete(`${base}/:id`, handler((req, res, conn) => removal(req, res, conn, 'award_deleted', {
        plan: () => awards.removalPreview(conn, req.params.id),
        run: () => awards.remove(conn, req.params.id, req.body),
        detail: awards.removedAuditDetail,
    })));
};
