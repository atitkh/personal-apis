const papers = require('../../../services/papers');
const publications = require('../../../services/publications');
const bibtex = require('../../../services/bibtex');
const papersGit = require('../../../services/papersGit');
const paperFolder = require('../../../services/papersScaffold');
const audit = require('../../../services/audit');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');

module.exports = (api) => {
    // ---- publications: the sync with ORCID, CrossRef, OpenAlex and Semantic Scholar (services/publications.js), its suggestions and the source
    // values of a paper. Admin only. The ORCID iD and the schedule are in PUT /settings { publications }. Audit rows carry ids, field names and
    // counts, never titles or text. ----
    const handler = adminHandler(papers.PaperError, 'admin publications error:', { extra: true, async: true });
    const changed = adminChanged(papers.auditDetail);

    api.get('/publications', handler((req, res, conn) => {
        res.json({ ...publications.status(conn), ...publications.suggestions(conn, { status: req.query.status || 'pending' }) });
    }));

    // BibTeX of one paper (?slug=) or of every published one.
    api.get('/publications/bibtex', handler((req, res, conn) => {
        res.json(bibtex.exportOf(conn, req.query.slug));
    }));

    // Sync now. Body { dry_run: true } asks the sources and says what would change, saving nothing.
    api.post('/publications/sync', handler(async (req, res, conn) => {
        const out = await publications.sync(conn, { dryRun: !!req.body && req.body.dry_run === true });
        if (out.status !== 'dry_run') {
            audit.record(conn, 'admin', 'publications_synced', { papers: out.papers.length, filled: out.papers.filter((p) => p.filled.length).length, suggestions: out.suggestions.filter((s) => s.new).length, failed: Object.keys(out.errors) }, req.ip);
        }
        res.json(out);
    }));

    // Body { slug } links the work to that paper; { create: true } makes a new one; show: true also puts it on the website. The paper then gets its folder and is
    // filled from the sources: when either fails the approval stands, the answer says so, and the next sync fills it.
    api.post('/publications/suggestions/:id/approve', handler(async (req, res, conn) => {
        const { slug, create } = req.body || {};
        if ((typeof slug === 'string' && slug.trim() !== '') === (create === true)) throw new papers.PaperError(400, 'bad_request', 'Send slug (the paper to link) or create: true.');
        const out = publications.approve(conn, req.params.id, { ...(create === true ? {} : { slug }), show: req.body.show === true }, 'admin');
        audit.record(conn, 'admin', 'publication_approved', { id: out.id, suggestion_id: out.suggestion_id, created: out.created, shown: req.body.show === true }, req.ip);
        if (out.created) out.folder = await paperFolder.scaffold(papersGit.config(conn), out.slug, papers.get(conn, out.slug).title)
            .catch((err) => { console.error('publication approve: no folder:', err.code || err.name); return { status: 'failed', code: err.code || 'error' }; });
        if (papers.get(conn, out.slug).doi) out.sync = await publications.sync(conn, { slug: out.slug }).catch((err) => ({ status: 'failed', code: err.code || 'error' }));
        res.json(out);
    }));

    api.post('/publications/suggestions/:id/dismiss', handler((req, res, conn) => {
        const out = publications.dismiss(conn, req.params.id);
        audit.record(conn, 'admin', 'publication_dismissed', { suggestion_id: out.suggestion_id }, req.ip);
        res.json(out);
    }));

    // Source values that differ from the saved ones, and the citation history.
    api.get('/papers/:slug/publication', handler((req, res, conn) => {
        res.json(publications.details(conn, req.params.slug));
    }));

    api.post('/papers/:slug/publication/sync', handler(async (req, res, conn) => {
        const out = await publications.sync(conn, { slug: req.params.slug });
        audit.record(conn, 'admin', 'publications_synced', { papers: out.papers.length, filled: out.papers.filter((p) => p.filled.length).length, suggestions: 0, failed: Object.keys(out.errors) }, req.ip);
        res.json(out);
    }));

    // The "Show on website" switch: body { show: true | false }. No API key or agent reaches this.
    api.put('/papers/:slug/website', handler((req, res, conn) => {
        changed(req, res, conn, 'paper_updated', papers.setShown(conn, req.params.slug, (req.body || {}).show, 'admin'));
    }));

    // "Use this": body { field }.
    api.post('/papers/:slug/publication/use', handler((req, res, conn) => {
        changed(req, res, conn, 'paper_updated', publications.useValue(conn, req.params.slug, (req.body || {}).field, 'admin'));
    }));
};
