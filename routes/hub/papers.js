// /hub/papers: the papers domain over REST (the index cards; the files are reached with the MCP tool paper_files). Mounted by hub.js, which
// supplies the rate limit, the JSON body parser, no-store and `handle` (turns a PaperError into a JSON error). A paper is addressed by its slug.
//   papers:read       list, locate, status (the clone's state), get, log, history
//   papers:api-write  create, update, note (a log entry), restore (also needs papers:read: the answer is the paper)
// There is no DELETE and the Overleaf link cannot be changed here (403 admin_only). Changes are audited with papers.auditDetail: id, rev and
// field names, never a title, brief or note.
const express = require('express');
const briefing = require('../../services/briefing');
const papers = require('../../services/papers');
const papersGit = require('../../services/papersGit');
const { keyChanged } = require('../lib/changed');
const apiKeys = require('../../services/apiKeys');
const { requireScope } = require('../../middleware/apiKey');
const { requireDomain } = require('../../middleware/domain');

module.exports = (handle) => {
    const router = express.Router();
    const read = [requireScope('papers:read'), requireDomain('papers')];
    const alsoRead = (req, res, next) => (apiKeys.hasScope(req.apiKey.scopes, 'papers:read') ? next()
        : res.status(403).json({ error: 'Forbidden', message: 'This key lacks the "papers:read" scope' }));
    const write = [requireScope('papers:api-write'), alsoRead, requireDomain('papers')];

    const changed = keyChanged(papers.auditDetail);

    router.get('/', read, handle((req, res, conn) => {
        const { status, tag, project, q, limit, offset } = req.query;
        res.json(papers.list(conn, { status, tag, project, q, limit, offset }));
    }));

    // Fixed words before /:slug.
    router.get('/locate', read, handle((req, res, conn) => {
        res.json(papers.locate(conn, req.query.q));
    }));

    router.get('/status', read, handle(async (req, res, conn) => {
        res.json(await papersGit.status(papersGit.config(conn)));
    }));

    router.post('/', write, handle((req, res, conn) => {
        changed(req, res, conn, 'paper_created', papers.create(conn, req.body, req.apiKey.name, { visible: briefing.visibleDomainsFor(conn, req.apiKey) }), 201);
    }));

    router.get('/:slug', read, handle((req, res, conn) => {
        if (req.query.rev != null && req.query.rev !== '') res.json(papers.get(conn, req.params.slug, { rev: req.query.rev }));
        else res.json(papers.getCard(conn, req.params.slug));
    }));

    router.get('/:slug/log', read, handle((req, res, conn) => {
        const { before, limit, type } = req.query;
        res.json(papers.logList(conn, req.params.slug, { before, limit, type }));
    }));

    router.get('/:slug/history', read, handle((req, res, conn) => {
        res.json({ revisions: papers.history(conn, req.params.slug) });
    }));

    router.patch('/:slug', write, handle((req, res, conn) => {
        changed(req, res, conn, 'paper_updated', papers.update(conn, req.params.slug, req.body, req.apiKey.name, { visible: briefing.visibleDomainsFor(conn, req.apiKey) }));
    }));

    router.post('/:slug/note', write, handle((req, res, conn) => {
        changed(req, res, conn, 'paper_logged', papers.logAdd(conn, req.params.slug, req.body, req.apiKey.name));
    }));

    router.post('/:slug/restore', write, handle((req, res, conn) => {
        changed(req, res, conn, 'paper_restored', papers.restore(conn, req.params.slug, (req.body || {}).rev, req.apiKey.name, { visible: briefing.visibleDomainsFor(conn, req.apiKey) }));
    }));

    return router;
};
