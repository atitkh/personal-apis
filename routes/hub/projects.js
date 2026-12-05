// /hub/projects: the projects domain over REST. Mounted by hub.js, which supplies the rate limit, the JSON body parser,
// no-store and `handle` (turns a ProjectError into a JSON error). A project is addressed by its slug.
//   projects:read       list, locate, get, history
//   projects:api-write  create, update, note (a log entry), restore (also needs projects:read: the answer is the project)
// get, log and note also take the Discord thread id in place of the slug. The log (migration 031) is append-only: GET /:slug/log pages it
// (before = an entry id, limit, type) and POST /:slug/note adds an entry {text, type}; no entry can be changed or removed here.
// There is no DELETE and no way to change `published` or `public_id` here: the publish switch and deleting are the
// dashboard's (403 admin_only). The public fields of a published project cannot be changed here either (403 published_locked).
// Changes are audited with projects.auditDetail: id, rev and field names, never titles, paths or notes.
const express = require('express');
const briefing = require('../../services/briefing');
const projects = require('../../services/projects');
const projectsGitea = require('../../services/projectsGitea');
const { keyChanged } = require('../lib/changed');
const apiKeys = require('../../services/apiKeys');
const { requireScope } = require('../../middleware/apiKey');
const { requireDomain } = require('../../middleware/domain');

module.exports = (handle) => {
    const router = express.Router();
    const read = [requireScope('projects:read'), requireDomain('projects')];
    // One requireScope only: each one counts the call against the key's limit.
    const alsoRead = (req, res, next) => (apiKeys.hasScope(req.apiKey.scopes, 'projects:read') ? next()
        : res.status(403).json({ error: 'Forbidden', message: 'This key lacks the "projects:read" scope' }));
    const write = [requireScope('projects:api-write'), alsoRead, requireDomain('projects')];

    const changed = keyChanged(projects.auditDetail);

    router.get('/', read, handle((req, res, conn) => {
        const { status, published, kind, category, q, limit, offset } = req.query;
        res.json(projects.list(conn, { status, published, kind, category, q, limit, offset }));
    }));

    // Before /:slug: "where is it".
    router.get('/locate', read, handle((req, res, conn) => {
        res.json(projects.locate(conn, req.query.q));
    }));

    router.post('/', write, handle((req, res, conn) => {
        changed(req, res, conn, 'project_created', projects.create(conn, req.body, req.apiKey.name, { visible: briefing.visibleDomainsFor(conn, req.apiKey) }), 201);
    }));

    router.get('/:slug', read, handle((req, res, conn) => {
        const q = req.query;
        const on = (v) => v === 'true' || v === '1';
        // A named revision is the full old snapshot; otherwise the tiered card (brief, facts, last log entries, compact activity).
        if (q.rev != null && q.rev !== '') res.json({ ...projects.get(conn, req.params.slug, { rev: q.rev }), activity: projectsGitea.activity(conn, projects.needKey(conn, req.params.slug)) });
        else res.json(projectsGitea.card(conn, req.params.slug, { includeNotes: on(q.include_notes), includePage: on(q.include_page), includeActivity: on(q.include_activity) }));
    }));

    router.get('/:slug/log', read, handle((req, res, conn) => {
        const { before, limit, type } = req.query;
        res.json(projects.logList(conn, req.params.slug, { before, limit, type }));
    }));

    router.get('/:slug/history', read, handle((req, res, conn) => {
        res.json({ revisions: projects.history(conn, req.params.slug) });
    }));

    router.patch('/:slug', write, handle((req, res, conn) => {
        changed(req, res, conn, 'project_updated', projects.update(conn, req.params.slug, req.body, req.apiKey.name, { visible: briefing.visibleDomainsFor(conn, req.apiKey) }));
    }));

    router.post('/:slug/note', write, handle((req, res, conn) => {
        changed(req, res, conn, 'project_logged', projects.logAdd(conn, req.params.slug, req.body, req.apiKey.name));
    }));

    router.post('/:slug/restore', write, handle((req, res, conn) => {
        changed(req, res, conn, 'project_restored', projects.restore(conn, req.params.slug, (req.body || {}).rev, req.apiKey.name, { visible: briefing.visibleDomainsFor(conn, req.apiKey) }));
    }));

    return router;
};
