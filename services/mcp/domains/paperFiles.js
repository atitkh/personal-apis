// MCP tool `paper_files`: the files of a paper in the hub's Papers-Hub clone (services/papersGit.js). A file is { paper: slug (or _shared), path:
// relative to papers/<slug>/ }, like paper/main.tex or context/outline.md. Reads return the content with the sha256 of the file; every write needs
// that hash back (expected_sha256) and is refused when the file changed ("file changed, read again"). Every write is one git commit authored by this
// key; delete and move are commits too and can be restored. Needs papers:read for reading and papers:agent-write (and the domain in write mode)
// for changes. The audit row (mcp_call) never holds paths, arguments or content.
const papers = require('../../papers');
const uploadLinks = require('../../uploadLinks');
const papersGit = require('../../papersGit');
const auto = require('../../papersOverleafAuto');
const papersCheck = require('../../papersCheck');
const papersChanges = require('../../papersChanges');
const { ToolError } = require('../util');

const ANY = 'The paper is a slug from papers list (or _shared for the shared skills and phrase bank).';
const FILES_MAX = 300;

// A git error becomes a tool error that keeps the code and, for a failed match or a changed file, the safe details (candidate lines, new hash).
function wrap(err) {
    if (err instanceof papersGit.PaperGitError || (err && err.code && err.status && err.status < 500 && err.constructor && /Error$/.test(err.constructor.name))) {
        const extra = err.extra && Object.keys(err.extra).length ? ` ${JSON.stringify(err.extra)}` : '';
        return new ToolError(err.code, `${err.message}${extra}`);
    }
    return err;
}

module.exports = {
    domain: 'papers',
    tool: 'paper_files',
    secondary: true,
    title: 'Paper files',
    readScope: 'papers:read',
    untrusted: true,
    maxResultChars: 1200000, // a read is 200 KB by default and at most READ_MAX, JSON-escaped
    description: 'The files of a paper in the hub (the working clone of Papers-Hub): paper/ (the LaTeX project) and context/ (INSTRUCTIONS.md, outline.md, claims.md, docs/, notes/), plus _shared. '
        + 'Paths are relative to the paper folder. WORKFLOW: read a file (you get its content and sha256), change it with edit (exact old/new replacements, each must match exactly once) or write, '
        + 'and send that sha256 back as expected_sha256; if the file changed meanwhile you get "file changed": read again and redo. Every change is a git commit under your key name; '
        + 'nothing is pushed to Overleaf. Binary files (images, pdf) are listed with size and hash but never returned. Files are text; large reads are cut with a note (use from_line and lines).',
    actions: {
        status: { scope: 'papers:read', describe: 'status: the state of the Papers-Hub clone (branch, head commit, ahead/behind the remote, last fetch, needs_merge, push state). Say this to Atit when edits do not seem to arrive' },
        tree: { scope: 'papers:read', describe: `tree: the files of a paper (paper) with sizes and kinds (text or binary); optional path = a subfolder, depth = how deep (default all). ${ANY}` },
        read: { scope: 'papers:read', describe: 'read: one file (paper, path): content and sha256 of the whole file; optional from_line and lines for a window, max_bytes (default 200 KB, at most 1 MB). Binary files return size and hash only' },
        view: { scope: 'papers:read', describe: 'view: look at an image of a paper (paper, path to a png, jpg, gif or webp, at most 4 MB): the image itself comes back, plus its size and hash. Works for figures in paper/ and pictures in context/docs. PDFs are read through their .txt copy instead' },
        search: { scope: 'papers:read', describe: 'search: find text in one paper (paper) or in all papers (no paper): query literal or regex = true, optional path (a folder or file inside the paper), context (0-5 lines), max_results (default 50, at most 200), ignore_case (default true)' },
        check: { scope: 'papers:read', describe: 'check: citation and reference check of a paper\'s paper/ folder (paper): \\cite keys vs .bib entries (missing, unused, placeholder TODO/FIXME/XXX, duplicates), \\ref vs \\label (undefined, unused, duplicate). No TeX needed' },
        changes: { scope: 'papers:read', describe: 'changes: the files of a paper that differ (paper, against = unpublished (hub vs the Overleaf mirror) | commit:<sha> | last, default last): path, status added/modified/deleted, binary, size, additions, deletions, last_author, last_at' },
        history: { scope: 'papers:read', describe: 'history: the git commits that touched a file (paper, path; limit 1-100, default 20): commit, author, time, subject' },
        diff: { scope: 'papers:read', describe: 'diff: with against (unpublished | commit:<sha> | last) the unified diff of one file (paper, path) against the Overleaf mirror or a commit; otherwise what changed in a file (paper, path) between two commits (from, to; to defaults to the working version) or, with neither, in the last commit that touched it' },
        edit: { scope: 'papers:agent-write', write: true, describe: 'edit: change a text file with exact replacements (paper, path, expected_sha256 from read, replacements [{old, new}], optional message = the commit message). Each old text must match exactly once or nothing is written (the error lists candidates); one commit by your key' },
        upload_url: { scope: 'papers:agent-write', write: true, describe: 'upload_url: add or replace a binary file without sending it through this tool (paper, path = context/docs/<name> or paper/<folder>/<image or pdf>; optional description for context/docs, overwrite). Returns a one-time curl command (10 minutes, 25 MB): run it with your file. context/docs takes png, jpg, gif, webp, pdf, docx, pptx, xlsx and text files; paper/ takes images and PDFs, which reach Overleaf with the next publish' },
        write: { scope: 'papers:agent-write', write: true, describe: 'write: create a file (create = true) or replace a whole file (expected_sha256 from read) with content (text, at most 2 MB); optional message. One commit by your key' },
        move: { scope: 'papers:agent-write', write: true, describe: 'move: rename or move a file inside the paper folder (paper, path, to); git mv, one commit' },
        delete: { scope: 'papers:agent-write', write: true, describe: 'delete: remove a file or folder (paper, path, confirm = true). It is a git commit: history finds the version before it and restore brings it back' },
        restore: { scope: 'papers:agent-write', write: true, describe: 'restore: put a file back to how it was in a commit from history (paper, path, commit); one new commit' },
    },

    input(z, actions) {
        const shape = {};
        const has = (...names) => names.some((n) => actions.includes(n));
        const files = ['upload_url', 'tree', 'read', 'view', 'search', 'check', 'changes', 'history', 'diff', 'edit', 'write', 'move', 'delete', 'restore'];
        if (has(...files)) shape.paper = z.string().max(40).optional().describe('the paper slug (or _shared); search without it covers all papers');
        if (has(...files)) shape.slug = z.string().max(40).optional().describe('same as paper (the name the papers tool uses)');
        if (has('upload_url', 'tree', 'read', 'view', 'search', 'history', 'diff', 'edit', 'write', 'move', 'delete', 'restore')) shape.path = z.string().max(400).optional().describe('path relative to the paper folder, like paper/main.tex (tree/search: a folder or file inside it)');
        if (has('upload_url')) {
            shape.description = z.string().max(300).optional().describe('upload_url: the INDEX.md line for a context/docs file');
            shape.overwrite = z.boolean().optional().describe('upload_url: replace the file if it exists');
        }
        if (has('tree')) shape.depth = z.number().int().min(1).max(20).optional().describe('tree: how many levels (default all)');
        if (has('read')) {
            shape.from_line = z.number().int().min(1).optional().describe('read: first line of the window');
            shape.lines = z.number().int().min(1).max(5000).optional().describe('read: number of lines in the window');
            shape.max_bytes = z.number().int().min(1024).max(papersGit.READ_MAX).optional().describe('read: cut after this many bytes (default 200 KB)');
        }
        if (has('search')) {
            shape.query = z.string().max(300).optional().describe('search: the text (literal unless regex)');
            shape.regex = z.boolean().optional().describe('search: query is a regular expression');
            shape.context = z.number().int().min(0).max(5).optional().describe('search: lines of context around a hit');
            shape.max_results = z.number().int().min(1).max(200).optional().describe('search: at most this many hits (default 50)');
            shape.ignore_case = z.boolean().optional().describe('search: ignore case (default true)');
        }
        if (has('changes', 'diff')) shape.against = z.string().max(60).optional().describe('changes/diff: unpublished, commit:<sha> or last (default last)');
        if (has('history')) shape.limit = z.number().int().min(1).max(100).optional().describe('history: how many commits (default 20)');
        if (has('diff')) {
            shape.from = z.string().max(40).optional().describe('diff: the older commit (hash from history)');
            shape.to = z.string().max(40).optional().describe('diff: the newer commit (default: the working version)');
        }
        if (has('edit', 'write')) shape.expected_sha256 = z.string().max(64).optional().describe('edit/write (replace): the sha256 returned by your last read of this file');
        if (has('edit')) shape.replacements = z.array(z.object({ old: z.string().max(200000), new: z.string().max(200000) })).max(50).optional().describe('edit: [{old, new}] exact text; old must match exactly once in the file');
        if (has('write')) {
            shape.content = z.string().max(papersGit.WRITE_MAX).optional().describe('write: the whole file as text');
            shape.create = z.boolean().optional().describe('write: true to create a new file');
        }
        if (has('move')) shape.to_path = z.string().max(400).optional().describe('move: the new path (relative to the paper folder)');
        if (has('delete')) shape.confirm = z.boolean().optional().describe('delete: must be true');
        if (has('restore')) shape.commit = z.string().max(40).optional().describe('restore: the commit hash from history');
        if (has('edit', 'write', 'move', 'delete', 'restore')) shape.message = z.string().max(500).optional().describe('the commit message (default: a short description of the change)');
        return shape;
    },

    async run(action, args, { db, key }) {
        const need = (v, what) => { if (v == null || v === '') throw new ToolError('bad_request', `The ${action} action needs ${what}.`); return v; };
        if (args.paper == null && args.slug != null) args = { ...args, paper: args.slug }; // `slug` is the name the papers tool uses; accept both
        const cfg = papersGit.config(db);
        try {
            if (action === 'status') return await papersGit.status(cfg);
            if (['tree', 'read', 'view', 'search'].includes(action) && args.paper && String(args.paper).toLowerCase() !== '_shared') {
                try { await auto.freshen(db, papers.need(db, args.paper).slug); } catch (e) { /* the read goes on */ }
            }
            const warnings = await papersGit.precheck(cfg);
            const withWarnings = (o) => (warnings.length ? { ...o, warnings } : o);
            const baseOf = (slug) => {
                const s = need(slug, 'a paper (slug)');
                if (String(s).toLowerCase() === '_shared') return papersGit.paperDir(cfg, '_shared');
                return papersGit.paperDir(cfg, papers.need(db, s).slug);
            };
            const author = key.name;
            switch (action) {
            case 'tree': {
                const r = papersGit.listFiles(cfg, baseOf(args.paper), { depth: args.depth, sub: args.path });
                const shown = r.files.slice(0, FILES_MAX);
                return withWarnings({ paper: args.paper, count: r.files.length, files: shown, ...(r.files.length > FILES_MAX ? { truncated: true, note: `Showing ${FILES_MAX} of ${r.files.length}: pass path (a subfolder) or depth.` } : r.truncated ? { truncated: true } : {}) });
            }
            case 'read':
                return withWarnings({ paper: args.paper, ...papersGit.readFile(cfg, baseOf(args.paper), need(args.path, 'a path'), { from_line: args.from_line, lines: args.lines, max_bytes: args.max_bytes }) });
            case 'upload_url': {
                const slug = papers.need(db, need(args.paper, 'a paper (slug)')).slug;
                const l = uploadLinks.issue(key, { slug, path: need(args.path, 'a path'), description: args.description, overwrite: args.overwrite });
                const url = `${require('../../oauth').publicUrl() || 'http://localhost:3000'}/hub/upload`;
                return withWarnings({ paper: slug, path: l.path, expires_at: new Date(l.expires).toISOString(), max_mb: uploadLinks.FILE_MAX / 1024 / 1024,
                    curl: `curl -sS -X PUT -H 'X-Upload-Token: ${l.token}' -T '<your file>' '${url}'`,
                    note: 'Replace <your file> with the local path. The link works once; the answer is JSON with the commit.' });
            }
            case 'view': {
                const v = papersGit.viewImage(cfg, baseOf(args.paper), need(args.path, 'a path'));
                const { data, ...meta } = v;
                return { __mcpContent: [{ type: 'text', text: JSON.stringify({ paper: args.paper, ...meta }) }, { type: 'image', data, mimeType: v.mime }] };
            }
            case 'search': {
                if (args.paper) return withWarnings(papersGit.searchFiles(cfg, [baseOf(args.paper)], { query: args.query, regex: args.regex, context: args.context, max_results: args.max_results, ignore_case: args.ignore_case !== false, sub: args.path }));
                const bases = papers.list(db, {}).papers.map((p) => { try { return papersGit.paperDir(cfg, p.slug); } catch (e) { return null; } }).filter(Boolean);
                try { bases.push(papersGit.paperDir(cfg, '_shared')); } catch (e) { /* no shared folder yet */ }
                return withWarnings(papersGit.searchFiles(cfg, bases, { query: args.query, regex: args.regex, context: args.context, max_results: args.max_results, ignore_case: args.ignore_case !== false }));
            }
            case 'check': {
                const base = baseOf(args.paper);
                const listing = papersGit.listFiles(cfg, base, { sub: 'paper' });
                const targets = listing.files.filter((f) => f.kind === 'text' && /\.(tex|bib)$/i.test(f.path)).slice(0, 300);
                const files = targets.map((f) => ({ path: f.path, text: papersGit.readFile(cfg, base, f.path, { max_bytes: papersGit.READ_MAX }).content || '' }));
                return withWarnings({ paper: args.paper, ...papersCheck.check(files) });
            }
            case 'changes':
                return withWarnings({ paper: args.paper, ...(await papersChanges.changes(cfg, db, papers.need(db, need(args.paper, 'a paper (slug)')).slug, { against: args.against })) });
            case 'history':
                return withWarnings({ paper: args.paper, ...(await papersGit.history(cfg, baseOf(args.paper), need(args.path, 'a path'), { limit: args.limit })) });
            case 'diff':
                if (args.against) return withWarnings({ paper: args.paper, ...(await papersChanges.diff(cfg, db, papers.need(db, need(args.paper, 'a paper (slug)')).slug, { against: args.against, path: need(args.path, 'a path') })) });
                return withWarnings({ paper: args.paper, ...(await papersGit.diffFile(cfg, baseOf(args.paper), need(args.path, 'a path'), { from: args.from, to: args.to })) });
            case 'edit':
                return withWarnings({ paper: args.paper, ...(await papersGit.editFile(cfg, baseOf(args.paper), need(args.path, 'a path'), { expected_sha256: args.expected_sha256, replacements: args.replacements, message: args.message }, author)) });
            case 'write':
                return withWarnings({ paper: args.paper, ...(await papersGit.writeFile(cfg, baseOf(args.paper), need(args.path, 'a path'), { content: args.content, expected_sha256: args.expected_sha256, create: args.create, message: args.message }, author)) });
            case 'move':
                return withWarnings({ paper: args.paper, ...(await papersGit.moveFile(cfg, baseOf(args.paper), need(args.path, 'a path'), need(args.to_path, 'to_path'), args.message, author)) });
            case 'delete':
                return withWarnings({ paper: args.paper, ...(await papersGit.deleteFile(cfg, baseOf(args.paper), need(args.path, 'a path'), { confirm: args.confirm, message: args.message }, author)) });
            case 'restore':
                return withWarnings({ paper: args.paper, ...(await papersGit.restoreFile(cfg, baseOf(args.paper), need(args.path, 'a path'), { commit: args.commit, message: args.message }, author)) });
            default:
                throw new ToolError('bad_action', `Unknown action "${action}".`);
            }
        } catch (err) {
            throw wrap(err);
        }
    },
};
