const entries = require('../../../services/portfolioEntries');
const { HubError } = require('../../../services/errors');
const audit = require('../../../services/audit');
const { board, setFeatured } = require('../../../services/portfolioBoard');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');
const { removal } = require('../../lib/remove');

module.exports = (api) => {
    // ---- portfolio entries that are neither a project nor a paper (press, talks, events). Works while the domain is switched off. Audit rows
    // carry ids and field names, never titles or text. ----
    const handler = adminHandler(entries.EntryError, 'admin portfolio entries error:', { extra: true, async: true });
    const changed = adminChanged(entries.auditDetail);
    const base = '/portfolio/entries';

    // The Portfolio page: projects, papers and entries together. Each is changed through its own routes.
    api.get('/portfolio/board', handler((req, res, conn) => res.json(board(conn))));

    // The featured list, whole and in order: body { ids: [public id, ...] }.
    api.put('/portfolio/featured', adminHandler(HubError, 'admin portfolio featured error:')((req, res, conn) => {
        const out = setFeatured(conn, (req.body || {}).ids);
        if (out.status !== 'unchanged') audit.record(conn, 'admin', 'portfolio_featured_changed', { count: out.featured.length }, req.ip);
        res.json(out);
    }));

    api.get(base, handler((req, res, conn) => res.json({ entries: entries.list(conn) })));
    api.post(base, handler((req, res, conn) => changed(req, res, conn, 'portfolio_entry_created', entries.create(conn, req.body, 'admin'), 201)));
    api.get(`${base}/:id`, handler((req, res, conn) => {
        res.json(req.query.rev ? entries.revision(conn, req.params.id, req.query.rev) : entries.get(conn, req.params.id));
    }));
    api.patch(`${base}/:id`, handler((req, res, conn) => changed(req, res, conn, 'portfolio_entry_updated', entries.update(conn, req.params.id, req.body, 'admin'))));
    // The "Show on website" switch: body { show: true | false }.
    api.put(`${base}/:id/website`, handler((req, res, conn) => changed(req, res, conn, 'portfolio_entry_updated', entries.setShown(conn, req.params.id, (req.body || {}).show, 'admin'))));
    api.post(`${base}/:id/restore`, handler((req, res, conn) => changed(req, res, conn, 'portfolio_entry_restored', entries.restore(conn, req.params.id, (req.body || {}).rev, 'admin'))));
    api.get(`${base}/:id/delete-preview`, handler((req, res, conn) => res.json(entries.removalPreview(conn, req.params.id))));
    api.delete(`${base}/:id`, handler((req, res, conn) => removal(req, res, conn, 'portfolio_entry_deleted', {
        plan: () => entries.removalPreview(conn, req.params.id),
        run: () => entries.remove(conn, req.params.id, req.body),
        detail: entries.removedAuditDetail,
    })));
};
