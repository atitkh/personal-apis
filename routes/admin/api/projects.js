const projects = require('../../../services/projects');
const projectsImport = require('../../../services/projectsImport');
const projectsLint = require('../../../services/projectsLint');
const audit = require('../../../services/audit');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');
const { removal } = require('../../lib/remove');
const { needConfirm } = require('../../../services/lib/remove');

module.exports = (api) => {
    // ---- projects: the dashboard's API. Works while the domain is switched off. The only place that can change `published`
    // (and so the public id), change the public fields of a published project, import the portfolio file or delete.
    // Changes are audited as `admin` with id, rev and field names (projects.auditDetail), never titles, paths or notes. ----
    const projectHandler = adminHandler(projects.ProjectError, 'admin projects error:', { extra: true, async: true });
    const projectChanged = adminChanged(projects.auditDetail);
    const ADMIN = { admin: true };

    api.get('/projects', projectHandler((req, res, conn) => {
        const { status, published, kind, q, limit, offset } = req.query;
        res.json(projects.list(conn, { status, published, kind, q, limit: limit || 500, offset }));
    }));

    api.get('/projects/locate', projectHandler((req, res, conn) => {
        res.json(projects.locate(conn, req.query.q));
    }));

    // Reads the portfolio file (atit.json and md/) and files its projects; { dry_run: true } shows the counts and rolls back.
    // Idempotent (keyed by public_id), never edits the file. Audit: counts only.
    api.post('/projects/import', projectHandler((req, res, conn) => {
        const report = projectsImport.importPortfolio(conn, { dryRun: (req.body || {}).dry_run === true, actor: 'admin' });
        if (!report.dry_run && report.imported > 0) audit.record(conn, 'admin', 'projects_imported', projectsImport.auditDetail(report), req.ip);
        res.json(report);
    }));

    api.post('/projects', projectHandler((req, res, conn) => {
        projectChanged(req, res, conn, 'project_created', projects.create(conn, req.body, 'admin', ADMIN), 201);
    }));

    api.get('/projects/:slug', projectHandler((req, res, conn) => {
        res.json({ ...projects.get(conn, req.params.slug, { rev: req.query.rev }), history: projects.history(conn, req.params.slug) });
    }));

    api.get('/projects/:slug/history', projectHandler((req, res, conn) => {
        res.json({ revisions: projects.history(conn, req.params.slug) });
    }));

    // What publishing (or the public fields as saved) would give away: { findings: [{ kind, label, field, excerpt }] }.
    api.get('/projects/:slug/lint', projectHandler((req, res, conn) => {
        res.json({ findings: projectsLint.lint(projects.get(conn, req.params.slug)) });
    }));

    // Any field, including `published` (a first publish assigns the public id). Publishing, or changing the public fields of a
    // published project, is linted after the change is made: findings roll it back with 409 { code: 'lint', findings } unless
    // the body says confirm: true. Unpublishing and changes that leave the public fields alone never need it.
    // Runs `change` in a transaction and lints its result; findings roll it back with 409.
    const linted = (conn, slug, confirm, change) => conn.transaction(() => {
        const result = change();
        if (confirm === true || result.status === 'unchanged' || result.published === 0) return result;
        const touched = result.published === 1 || (result.fields || []).some((k) => projects.PUBLIC_FIELDS.includes(k));
        const after = touched ? projects.get(conn, slug) : null;
        const findings = after && after.published ? projectsLint.lint(after) : [];
        if (findings.length) throw new projects.ProjectError(409, 'lint', 'The public text of this project gives away private details. Check them, then confirm to go ahead.', { findings });
        return result;
    })();

    api.patch('/projects/:slug', projectHandler((req, res, conn) => {
        const { confirm, ...body } = req.body || {};
        projectChanged(req, res, conn, 'project_updated', linted(conn, req.params.slug, confirm, () => projects.update(conn, req.params.slug, body, 'admin', ADMIN)));
    }));

    api.post('/projects/:slug/note', projectHandler((req, res, conn) => {
        projectChanged(req, res, conn, 'project_updated', projects.addNote(conn, req.params.slug, (req.body || {}).text, 'admin'));
    }));

    api.post('/projects/:slug/restore', projectHandler((req, res, conn) => {
        const { rev, confirm } = req.body || {};
        projectChanged(req, res, conn, 'project_restored', linted(conn, req.params.slug, confirm, () => projects.restore(conn, req.params.slug, rev, 'admin', ADMIN)));
    }));

    // Permanent delete (admin only). Body { confirm: true, backup?: true }. The project's links and revisions go with it.
    const bad = (code, message, status) => new projects.ProjectError(status || 400, code, message);

    api.get('/projects/:slug/delete-preview', projectHandler((req, res, conn) => {
        res.json(projects.removalPreview(conn, req.params.slug));
    }));

    api.delete('/projects/:slug', projectHandler((req, res, conn) => removal(req, res, conn, 'project_deleted', {
        plan: () => { needConfirm(bad, req.body); projects.removalPreview(conn, req.params.slug); },
        run: () => projects.remove(conn, req.params.slug, req.body),
        detail: projects.removedAuditDetail,
    })));
};
