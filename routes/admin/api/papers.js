const fs = require('fs');
const papers = require('../../../services/papers');
const papersGit = require('../../../services/papersGit');
const papersChanges = require('../../../services/papersChanges');
const papersDocs = require('../../../services/papersDocs');
const express = require('express');
const auto = require('../../../services/papersOverleafAuto');
const papersOverleaf = require('../../../services/papersOverleaf');
const paperFolder = require('../../../services/papersScaffold');
const audit = require('../../../services/audit');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');
const { removal } = require('../../lib/remove');
const { needConfirm } = require('../../../services/lib/remove');

module.exports = (api) => {
    // ---- papers: the dashboard's API. Works while the domain is switched off. The only place that can set the Overleaf link or delete a paper
    // RECORD (the files stay in git). File writes here are limited to paper/ and context/ (each one git commit by `admin`).
    // Changes are audited as `admin` with id, rev and field names (papers.auditDetail), never titles, briefs or text. ----
    const handler = adminHandler(papers.PaperError, 'admin papers error:', { extra: true, async: true });
    const changed = adminChanged(papers.auditDetail);
    const ADMIN = { admin: true };
    const gitHandler = adminHandler(papersGit.PaperGitError, 'admin papers files error:', { extra: true, async: true });

    api.get('/papers', handler((req, res, conn) => {
        const { status, tag, project, q, limit, offset } = req.query;
        const out = papers.list(conn, { status, tag, project, q, limit: limit || 500, offset });
        for (const row of out.papers || []) {
            row.open_conflicts = papersOverleaf.conflictsOf(conn, row.slug).length; // saved state only, no git
            row.has_overleaf = !!papers.get(conn, row.slug).overleaf?.project_id;
        }
        res.json({ ...out, totals: papers.boardStats(conn).totals });
    }));

    api.get('/papers/stats', handler((req, res, conn) => {
        res.json(papers.boardStats(conn));
    }));

    // The state of the Papers-Hub clone (branch, head, ahead and behind, last fetch, push state); never a token.
    api.get('/papers/:slug/overleaf', gitHandler(async (req, res, conn) => {
        res.json(await papersOverleaf.state(papersGit.config(conn), papers.get(conn, req.params.slug).slug, { db: conn }));
    }));

    // One open conflict: per clashing file the Overleaf text now and the hub text on the proposal branch (branch is base64url).
    api.get('/papers/:slug/overleaf/conflicts/:branchB64', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const branch = Buffer.from(String(req.params.branchB64), 'base64url').toString('utf8');
        const d = await papersOverleaf.conflictDetail(papersGit.config(conn), slug, branch, { db: conn });
        if (!d) return res.status(404).json({ error: 'not_found', message: 'There is no conflict with that branch.' });
        res.json(d);
    }));

    // Resolves a conflict with one decision per file; admin only (no MCP route reaches this). Hub text stays in the hub (not pushed).
    api.post('/papers/:slug/overleaf/resolve', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const body = req.body || {};
        const r = await papersOverleaf.resolve(papersGit.config(conn), slug, String(body.branch || ''), body.decisions, {
            db: conn, log: (text) => papers.logAdd(conn, slug, { type: 'decision', text }, 'admin'),
        });
        if (r.state === 'not_found') return res.status(404).json({ error: 'not_found', message: 'There is no conflict with that branch.' });
        if (r.state === 'invalid') return res.status(400).json({ error: 'bad_request', message: r.error });
        if (r.state === 'blocked') return res.status(409).json({ error: 'blocked', message: r.error });
        if (r.state === 'error') return res.status(500).json({ error: 'resolve_failed', message: r.error });
        audit.record(conn, 'admin', 'papers_conflict_resolved', { files: (body.decisions || []).length, applied: r.applied }, req.ip);
        res.json(r);
    }));

    // Context documents (papers/<slug>/context/docs): never part of paper/, so never sent to Overleaf.
    api.get('/papers/:slug/docs', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const cfg = papersGit.config(conn);
        res.json(await papersDocs.list(cfg, papersGit.paperDir(cfg, slug)));
    }));

    // Preview bytes of an image or PDF under context/docs only (no SVG or HTML). The admin pages may frame it.
    api.get('/papers/:slug/raw', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const cfg = papersGit.config(conn);
        const file = papersDocs.raw(cfg, papersGit.paperDir(cfg, slug), req.query.path);
        res.setHeader('Content-Type', file.type);
        res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
        res.send(fs.readFileSync(file.abs));
    }));

    // base64 of 25 MB is about 34 MB.
    api.post('/papers/:slug/docs', express.json({ limit: '35mb' }), gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const cfg = papersGit.config(conn);
        const out = await papersDocs.upload(cfg, papersGit.paperDir(cfg, slug), req.body || {}, 'admin');
        if (out.status !== 'unchanged') audit.record(conn, 'admin', 'papers_doc_uploaded', { size: out.size, kind: out.kind, replaced: out.status === 'replaced' }, req.ip);
        res.status(out.status === 'created' ? 201 : 200).json(out);
    }));

    api.post('/papers/:slug/docs/reconcile', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const cfg = papersGit.config(conn);
        const out = await papersDocs.fixIndex(cfg, papersGit.paperDir(cfg, slug), 'admin');
        if (out.commit) audit.record(conn, 'admin', 'papers_doc_index_fixed', { added: out.added, removed: out.removed }, req.ip);
        res.json(out);
    }));

    // Discards the hub version of one conflict: the flag goes and the proposal branch is deleted (files are logged first).
    api.post('/papers/:slug/overleaf/dismiss', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const left = await papersOverleaf.dismiss(papersGit.config(conn), slug, String((req.body || {}).branch || ''), {
            db: conn, log: (text) => papers.logAdd(conn, slug, { type: 'decision', text }, 'admin'),
        });
        if (!left) return res.status(404).json({ error: 'not_found', message: 'There is no conflict with that branch.' });
        audit.record(conn, 'admin', 'papers_conflict_dismissed', { left: left.length }, req.ip);
        res.json({ conflicts: left });
    }));

    api.get('/papers/repo', handler(async (req, res, conn) => {
        res.json(await papersGit.status(papersGit.config(conn)));
    }));

    // Fetch now (and clone when there is no clone yet). Idle and quiet without a remote. Audit: counts only.
    api.post('/papers/repo/sync', handler(async (req, res, conn) => {
        const cfg = papersGit.config(conn);
        const out = await papersGit.sync(cfg);
        audit.record(conn, 'admin', 'papers_synced', { state: out.state, updated: !!(out.fetch && out.fetch.updated) }, req.ip);
        res.json({ ...out, status: await papersGit.status(cfg) });
    }));

    api.post('/papers', handler(async (req, res, conn) => {
        const made = papers.create(conn, req.body, 'admin', ADMIN);
        const folder = await paperFolder.scaffold(papersGit.config(conn), made.slug, papers.get(conn, made.slug).title);
        changed(req, res, conn, 'paper_created', { ...made, folder }, 201);
    }));

    api.get('/papers/:slug', handler((req, res, conn) => {
        const one = papers.get(conn, req.params.slug, { rev: req.query.rev });
        res.json({ ...one, open_conflicts: papersOverleaf.conflictsOf(conn, req.params.slug).length, log_total: papers.logList(conn, req.params.slug, { limit: 1 }).total, history: papers.history(conn, req.params.slug) });
    }));

    // The paper's Overleaf link. Body { project_id: URL | 24-hex id | null, push_mode?: 'approve'|'auto' }; null clears.
    // Saving an id here is what allows that project to be pulled. Agents cannot write this field.
    const PUSH = { approve: 'approval', auto: 'automatic' };
    const linkOf = (o) => ({ project_id: (o && o.project_id) || null, push_mode: o && o.project_id ? (o.push_mode === 'automatic' ? 'auto' : 'approve') : null });
    api.put('/papers/:slug/overleaf', handler((req, res, conn) => {
        const body = req.body || {};
        const { slug } = papers.get(conn, req.params.slug);
        const clearing = body.project_id === null;
        const id = clearing ? null : papersOverleaf.parseProjectId(body.project_id);
        if (!clearing && !id) throw new papers.PaperError(400, 'bad_overleaf', 'project_id is an Overleaf project URL, its 24-character id, or null.');
        const mode = body.push_mode == null ? 'approve' : body.push_mode;
        if (!clearing && !Object.prototype.hasOwnProperty.call(PUSH, mode)) throw new papers.PaperError(400, 'bad_overleaf', 'push_mode is approve or auto.');
        let result;
        conn.transaction(() => {
            const was = papersOverleaf.rowProject(conn, slug).id;
            result = papers.update(conn, slug, { overleaf: clearing ? null : { project_id: id, push_mode: PUSH[mode] } }, 'admin', ADMIN);
            papersOverleaf.setLink(conn, was, id);
        })();
        if (result.status !== 'unchanged') audit.record(conn, 'admin', 'paper_updated', papers.auditDetail(result), req.ip);
        res.json({ slug, overleaf: linkOf(papers.get(conn, slug).overleaf) });
    }));

    api.post('/papers/:slug/overleaf/test', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const { id } = papersOverleaf.rowProject(conn, slug);
        res.json(id ? await papersOverleaf.testAccess(conn, id) : { ok: false, reason: 'no_overleaf_link' });
    }));

    api.post('/papers/:slug/overleaf/pull', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const out = await papersOverleaf.pull(papersGit.config(conn), slug, { db: conn });
        auto.manual(slug, out);
        audit.record(conn, 'admin', 'papers_overleaf_pull', { state: out.state }, req.ip);
        res.json(out);
    }));

    // Publish to Overleaf: admin only, never through MCP. Preview pulls first and lists what would be sent; publish needs the base and head the
    // preview showed (approved_base, approved_head) and refuses with state 'stale' if either moved. Deletions only with allow_deletes: true.
    api.post('/papers/:slug/overleaf/publish-preview', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const out = await papersOverleaf.publishPreview(papersGit.config(conn), slug, { db: conn });
        audit.record(conn, 'admin', 'papers_overleaf_publish_preview', { state: out.state, files: (out.files || []).length }, req.ip);
        res.json(out);
    }));

    api.post('/papers/:slug/overleaf/publish', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        const body = req.body || {};
        const out = await papersOverleaf.publish(papersGit.config(conn), slug, {
            db: conn, approvedBase: String(body.approved_base || ''), approvedHead: String(body.approved_head || ''), allowDeletes: body.allow_deletes === true,
            log: (text) => papers.logAdd(conn, slug, { type: 'shipped', text }, 'admin'),
        });
        papersOverleaf.autoClear(conn, slug); // the user acted: the timer may look again
        audit.record(conn, 'admin', 'papers_overleaf_publish', { state: out.state, files: typeof out.files === 'number' ? out.files : 0, allow_deletes: body.allow_deletes === true }, req.ip);
        res.json(out);
    }));

    // Lets the automatic pulls try again after they parked a paper (3 errors in a row).
    api.post('/papers/:slug/overleaf/resume', gitHandler(async (req, res, conn) => {
        const { slug } = papers.get(conn, req.params.slug);
        auto.resume(slug);
        papersOverleaf.autoHold(conn, slug, null);
        res.json(await papersOverleaf.state(papersGit.config(conn), slug, { db: conn }));
    }));

    // Everything that happened to a paper in one feed: file commits (paper/ and context/), record edits and the log.
    api.get('/papers/:slug/activity', handler(async (req, res, conn) => {
        res.json(await require('../../../services/papersActivity').feed(conn, papersGit.config(conn), req.params.slug, { limit: req.query.limit }));
    }));
    api.get('/papers/:slug/history', handler((req, res, conn) => {
        res.json({ revisions: papers.history(conn, req.params.slug) });
    }));

    api.patch('/papers/:slug', handler((req, res, conn) => {
        changed(req, res, conn, 'paper_updated', papers.update(conn, req.params.slug, req.body, 'admin', ADMIN));
    }));

    api.get('/papers/:slug/log', handler((req, res, conn) => {
        const { before, limit, type } = req.query;
        res.json(papers.logList(conn, req.params.slug, { before, limit, type }));
    }));

    api.post('/papers/:slug/log', handler((req, res, conn) => {
        changed(req, res, conn, 'paper_logged', papers.logAdd(conn, req.params.slug, req.body, 'admin'), 201);
    }));

    api.post('/papers/:slug/restore', handler((req, res, conn) => {
        changed(req, res, conn, 'paper_restored', papers.restore(conn, req.params.slug, (req.body || {}).rev, 'admin', ADMIN));
    }));

    // Files (read only): the tree of papers/<slug>/ (?path= a subfolder, ?depth=) and one file (?path=). No paths or text go to the audit log.
    api.get('/papers/:slug/files', gitHandler(async (req, res, conn) => {
        const cfg = papersGit.config(conn);
        const warnings = await papersGit.precheck(cfg);
        const base = papersGit.paperDir(cfg, papers.need(conn, req.params.slug).slug);
        const depth = req.query.depth ? Math.min(Math.max(parseInt(req.query.depth, 10) || 0, 0), 20) : 0;
        const t = papersGit.listFiles(cfg, base, { depth, sub: req.query.path || undefined });
        res.json({ slug: req.params.slug, count: t.files.length, files: t.files.slice(0, 1500), truncated: t.truncated || t.files.length > 1500, warnings });
    }));

    // File writes: paper/ and context/ only, single files, one commit each. Audited with the operation, area and size, never paths or text.
    const fileJson = express.json({ limit: '3mb' });
    const editable = (p) => {
        const s = typeof p === 'string' ? p.trim() : '';
        // glob characters are refused: git would read them as a pattern and touch other files
        if (!/^(paper|context)\/./.test(s) || /[*?[\]]/.test(s) || /(^|\/)claude\.md\/*$/i.test(s)) {
            throw new papersGit.PaperGitError(400, 'bad_path', 'path must be a file under paper/ or context/ (not CLAUDE.md, no * ? [ ]).');
        }
        return s;
    };
    const fileWrite = (op, run) => [fileJson, gitHandler(async (req, res, conn) => {
        const { slug } = papers.need(conn, req.params.slug);
        const cfg = papersGit.config(conn);
        await papersGit.precheck(cfg);
        const base = papersGit.paperDir(cfg, slug);
        const body = req.body || {};
        const target = editable(body.path);
        const { abs } = papersGit.guard(cfg, base, target);
        const stat = fs.existsSync(abs) ? fs.statSync(abs) : null;
        if (stat && !stat.isFile()) throw new papersGit.PaperGitError(400, 'not_a_file', 'path is a folder.');
        const out = await run({ cfg, base, target, body, abs, stat });
        if (out.status !== 'unchanged') {
            audit.record(conn, 'admin', 'papers_file_changed', { slug, op, kind: target.split('/')[0], ...(typeof body.content === 'string' ? { size: Buffer.byteLength(body.content) } : {}) }, req.ip);
        }
        res.status(out.status === 'created' ? 201 : 200).json(out);
    })];
    api.post('/papers/:slug/file', ...fileWrite('create', ({ cfg, base, target, body }) =>
        papersGit.writeFile(cfg, base, target, { content: body.content, create: true }, 'admin')));
    api.put('/papers/:slug/file', ...fileWrite('edit', ({ cfg, base, target, body, abs, stat }) => {
        if (stat && papersGit.looksBinary(fs.readFileSync(abs))) throw new papersGit.PaperGitError(400, 'binary_file', 'Binary files are not written here.');
        return papersGit.writeFile(cfg, base, target, { content: body.content, expected_sha256: body.expected_sha256 }, 'admin');
    }));
    api.post('/papers/:slug/file/move', ...fileWrite('move', ({ cfg, base, target, body }) =>
        papersGit.moveFile(cfg, base, target, editable(body.to), undefined, 'admin')));
    api.delete('/papers/:slug/file', ...fileWrite('delete', ({ cfg, base, target }) =>
        papersGit.deleteFile(cfg, base, target, { confirm: true }, 'admin')));
    // the file as it was in a commit from its history, saved as a new commit
    api.post('/papers/:slug/file/restore', ...fileWrite('restore', ({ cfg, base, target, body }) =>
        papersGit.restoreFile(cfg, base, target, { commit: body.commit }, 'admin')));

    // Changed files and per-file diffs against the Overleaf mirror or a commit; recent commits for the picker. Read only; nothing goes to the audit log.
    api.get('/papers/:slug/changes', gitHandler(async (req, res, conn) => {
        res.json(await papersChanges.changes(papersGit.config(conn), conn, papers.need(conn, req.params.slug).slug, { against: req.query.against }));
    }));
    api.get('/papers/:slug/diff', gitHandler(async (req, res, conn) => {
        res.json(await papersChanges.diff(papersGit.config(conn), conn, papers.need(conn, req.params.slug).slug, { against: req.query.against, path: req.query.path }));
    }));
    api.get('/papers/:slug/commits', gitHandler(async (req, res, conn) => {
        const cfg = papersGit.config(conn);
        const { slug } = papers.need(conn, req.params.slug);
        // ?path= gives the history of one file, deleted ones included
        if (req.query.path !== undefined) return res.json(await papersGit.history(cfg, papersGit.paperDir(cfg, slug), editable(req.query.path), { limit: req.query.limit }));
        res.json(await papersChanges.commits(cfg, slug, { limit: req.query.limit }));
    }));

    api.get('/papers/:slug/file', gitHandler(async (req, res, conn) => {
        const cfg = papersGit.config(conn);
        await papersGit.precheck(cfg);
        const base = papersGit.paperDir(cfg, papers.need(conn, req.params.slug).slug);
        res.json({ slug: req.params.slug, ...papersGit.readFile(cfg, base, req.query.path, { from_line: req.query.from_line, lines: req.query.lines, max_bytes: req.query.max_bytes }) });
    }));

    // Permanent delete of the RECORD (admin only). Body { confirm: true, backup?: true }. Its log, revisions and links go; the files stay in git.
    const bad = (code, message, status) => new papers.PaperError(status || 400, code, message);

    api.get('/papers/:slug/delete-preview', handler((req, res, conn) => {
        res.json(papers.removalPreview(conn, req.params.slug));
    }));

    api.delete('/papers/:slug', handler((req, res, conn) => removal(req, res, conn, 'paper_deleted', {
        plan: () => { needConfirm(bad, req.body); papers.removalPreview(conn, req.params.slug); },
        run: () => papers.remove(conn, req.params.slug, req.body),
        detail: papers.removedAuditDetail,
    })));
};
