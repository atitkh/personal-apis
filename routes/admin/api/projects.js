const projects = require('../../../services/projects');
const projectsImport = require('../../../services/projectsImport');
const projectsLint = require('../../../services/projectsLint');
const projectsGitea = require('../../../services/projectsGitea');
const categories = require('../../../services/projectCategories');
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
        const { status, published, kind, category, q, limit, offset } = req.query;
        const out = projects.list(conn, { status, published, kind, category, q, limit: limit || 500, offset });
        const badges = projectsGitea.badges(conn);
        res.json({ ...out, projects: out.projects.map((p) => (badges[p.slug] ? { ...p, ...badges[p.slug] } : p)) });
    }));

    // The Projects home: machines per project, the totals, commits over the last 30 days, stale projects. Read only, admin only.
    api.get('/projects/stats', projectHandler((req, res, conn) => {
        const board = projects.boardStats(conn);
        const commits = projectsGitea.commitStats(conn);
        const stale = projectsGitea.stale(conn);
        for (const [slug, row] of Object.entries(board.projects)) { row.commits_30d = commits.projects[slug] == null ? null : commits.projects[slug]; }
        res.json({
            totals: { ...board.totals, stale: stale.length, commits_30d: commits.commits_30d, read_repos: commits.read_repos },
            stale: stale.map((s) => ({ slug: s.slug, days: s.days })),
            projects: board.projects,
            machines: board.machines,
            stale_days: projectsGitea.STALE_DAYS,
        });
    }));

    // The shared category catalog (the public portfolio's filter bar follows it). Admin only: REST and MCP can only read it.
    // Rename cascades to every project; delete is refused while a project uses the category or it is file_owned.
    const categoryHandler = adminHandler(categories.CategoryError, 'admin project categories error:', { extra: true });
    const categoryChanged = adminChanged(categories.auditDetail);

    api.get('/projects/categories', categoryHandler((req, res, conn) => {
        res.json(categories.list(conn));
    }));

    api.post('/projects/categories', categoryHandler((req, res, conn) => {
        categoryChanged(req, res, conn, 'project_category_created', categories.create(conn, req.body, 'admin'), 201);
    }));

    api.post('/projects/categories/reorder', categoryHandler((req, res, conn) => {
        categoryChanged(req, res, conn, 'project_category_reordered', categories.reorder(conn, req.body));
    }));

    api.get('/projects/categories/:id/projects', categoryHandler((req, res, conn) => {
        const row = conn.prepare('SELECT name FROM project_categories WHERE id = ?').get(Number(req.params.id));
        if (!row) throw new categories.CategoryError(404, 'not_found', 'There is no such category.');
        res.json({ name: row.name, projects: categories.users(conn, row.name) });
    }));

    api.patch('/projects/categories/:id', categoryHandler((req, res, conn) => {
        categoryChanged(req, res, conn, 'project_category_renamed', categories.rename(conn, req.params.id, req.body, 'admin'));
    }));

    api.delete('/projects/categories/:id', categoryHandler((req, res, conn) => {
        categoryChanged(req, res, conn, 'project_category_deleted', categories.remove(conn, req.params.id));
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

    // Gitea activity (read-only calls with the GITEA_ACCESS_TOKEN environment variable; admin only: never over /hub or MCP). A repo that
    // fails stores its error code and the answer says so; without a token nothing is called ({ configured: false }). The audit
    // rows carry counts only.
    api.post('/projects/refresh-all', projectHandler(async (req, res, conn) => {
        const report = await projectsGitea.refreshAll(conn);
        if (report.configured) audit.record(conn, 'admin', 'projects_refreshed', { projects: report.projects, repos: report.repos, failed: report.failed }, req.ip);
        res.json(report);
    }));

    // Gitea repos no project lists yet, with proposed matches by name (never links anything).
    api.post('/projects/suggest-repos', projectHandler(async (req, res, conn) => {
        res.json(await projectsGitea.suggestRepos(conn));
    }));

    api.post('/projects/:slug/refresh', projectHandler(async (req, res, conn) => {
        const out = await projectsGitea.refreshProject(conn, req.params.slug);
        if (out.configured) {
            audit.record(conn, 'admin', 'project_refreshed', { id: projects.need(conn, req.params.slug).id, repos: out.repos.length, failed: out.repos.filter((r) => !r.ok).length }, req.ip);
        }
        res.json({ ...out, activity: projectsGitea.activity(conn, projects.need(conn, req.params.slug)) });
    }));

    api.post('/projects', projectHandler((req, res, conn) => {
        projectChanged(req, res, conn, 'project_created', projects.create(conn, req.body, 'admin', ADMIN), 201);
    }));

    api.get('/projects/:slug', projectHandler((req, res, conn) => {
        const one = projects.get(conn, req.params.slug, { rev: req.query.rev });
        res.json({ ...one, log_total: projects.logList(conn, req.params.slug, { limit: 1 }).total, history: projects.history(conn, req.params.slug), activity: projectsGitea.activity(conn, projects.need(conn, req.params.slug)) });
    }));

    api.get('/projects/:slug/history', projectHandler((req, res, conn) => {
        res.json({ revisions: projects.history(conn, req.params.slug) });
    }));

    // One feed: record versions, log, cached Gitea commits and agent tasks (services/projectsActivity.js). Read only.
    api.get('/projects/:slug/activity', projectHandler((req, res, conn) => {
        res.json(require('../../../services/projectsActivity').feed(conn, req.params.slug, { limit: req.query.limit }));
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

    // The log (migration 031): newest first, paged with before (an entry id), filtered by type; an entry is added, never changed or removed.
    api.get('/projects/:slug/log', projectHandler((req, res, conn) => {
        const { before, limit, type } = req.query;
        res.json(projects.logList(conn, req.params.slug, { before, limit, type }));
    }));

    api.post('/projects/:slug/log', projectHandler((req, res, conn) => {
        projectChanged(req, res, conn, 'project_logged', projects.logAdd(conn, req.params.slug, req.body, 'admin'), 201);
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
