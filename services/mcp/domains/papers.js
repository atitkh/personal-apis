// MCP tool `papers`: the index card of each paper Atit is writing (status, venue, deadline, co-authors, brief, next step, linked projects, the
// dated log) and get_context, the one call an agent starts a paper with. Files are the other tool, paper_files. Reuses services/papers.js, so
// validation and revisions behave exactly as through /hub/papers. Agents may read and, in write mode with papers:agent-write, edit the facts and
// brief and add log entries. They cannot create or delete a paper or touch its Overleaf link; publish_now works only on papers set to automatic. The audit row (mcp_call) never holds arguments or results.
const papers = require('../../papers');
const papersGit = require('../../papersGit');
const auto = require('../../papersOverleafAuto');
const papersOverleaf = require('../../papersOverleaf');
const { ToolError, changedSince, sinceShape } = require('../util');

const LIST_MAX = 100;
// get_context is the first call an agent makes, so it stays small: the head of each file (PER_FILE), at most CONTEXT_MAX in all; the rest is read with paper_files.
const CONTEXT_MAX = 12 * 1024;
const PER_FILE = 4 * 1024;
const CONTEXT_FILES = [['INSTRUCTIONS.md', 'instructions'], ['outline.md', 'outline'], ['claims.md', 'claims']];
const EDITABLE = ['title', 'aliases', 'status', 'venue', 'deadline', 'co_authors', 'tags', 'brief', 'next_step', 'projects', 'note'];

const WORKFLOW = [
    '1. Read this context first; the brief and INSTRUCTIONS.md say how this paper is written and what to avoid.',
    '2. Find text with paper_files search (or tree/read); a read returns the file with its sha256.',
    '3. Change a file with paper_files edit (small exact replacements) or write, always sending expected_sha256 from your last read. On "file changed" read again and redo the change.',
    '4. Every edit is a git commit under your key name; delete and move are commits too and can be restored. Nothing here pushes to Overleaf.',
    '5. Record decisions, what shipped and blockers with papers note (dated, never edited); keep the brief and next_step current with papers edit.',
    '6. Run paper_files check after touching citations or references.',
].join('\n');

module.exports = {
    domain: 'papers',
    readScope: 'papers:read',
    untrusted: true,
    maxResultChars: 120000, // get_context carries up to 12 KB of files, JSON-escaped
    description: "Atit's papers: each has a slug (its id), a status (" + papers.STATUSES.join(', ') + '), venue, deadline, co-authors, tags, linked projects, a brief, a next step and a dated log. '
        + 'Start with get_context for the paper you work on: it returns the instructions, outline and claims, status, deadline, open items, sync health and how to work. '
        + 'The paper files themselves (text, bib, figures list, notes) are read and edited with the paper_files tool.',
    actions: {
        list: { scope: 'papers:read', describe: `list: papers, drafting first (optional status, tag, project = a project slug, q = words in title, slug, venue, brief, next step or tags; limit 1-${LIST_MAX}). Rows are short` },
        get: { scope: 'papers:read', describe: 'get: one paper by slug: brief, status, venue, deadline (days_left), co-authors, tags, next_step, linked projects, entity, for a published paper its doi, pub_authors, abstract, pub_venue, publisher, pages, pub_date and citation_count (read only: Atit or the daily publications sync writes them), and the last 6 log entries cut to 300 characters (log_total says how many; the log action has the full text)' },
        get_context: { scope: 'papers:read', describe: 'get_context: start here for a paper (slug): the card plus INSTRUCTIONS.md, outline.md and claims.md (12 KB in all, the head of each, with truncation notes), open items (next step, recent blockers), the sync health of the files and a short how-to-work workflow' },
        activity: { scope: 'papers:read', describe: 'activity: everything that happened to a paper in one newest-first feed (slug; limit 1-100, default 50): file commits for paper/ and context/ (who, message, touched files, areas), edits to the paper record, and log entries. Each entry has kind files, record or log. Use it to see what other agents or Atit changed' },
        log: { scope: 'papers:read', describe: `log: the paper's dated log, newest first (slug; limit 1-100, default 20; before = an entry id, next_before from the previous page; type = ${papers.LOG_TYPES.join(', ')}). Entries cannot be changed or removed here` },
        locate: { scope: 'papers:read', describe: 'locate: which paper is it? A title, slug, venue, tag or co-author fragment (q) -> matching papers, best first' },
        sync_status: { scope: 'papers:read', describe: 'sync_status: the Overleaf pull state of one paper that has an Overleaf link (slug): last pull, Overleaf commit, branch, ahead/behind main, last error, conflicts (where Overleaf overrode a hub edit, with the branch that keeps the old main)' },
        sync: { scope: 'papers:agent-write', write: true, describe: 'sync: pull from Overleaf and merge it into main (slug; papers with an allowed Overleaf link only). Hub edits that do not clash are kept; on a clash Overleaf wins, the old main is kept as a proposal/ branch and the paper is flagged. Never pushes to Overleaf' },
        publish_now: { scope: 'papers:agent-write', write: true, describe: 'publish_now: send the hub\'s paper/ changes to Overleaf now (slug). Only for papers Atit set to automatic publishing (others answer not_automatic: ask Atit). It pulls first and sends nothing when there are open conflicts, pulls are paused or fail, the change deletes a file, or it is more than 10 files or 500 changed lines (needs_approval: Atit publishes those himself). There is no preview, force or delete option' },
        note: { scope: 'papers:agent-write', write: true, describe: `note: append an entry to the paper's log (slug, text up to ${papers.LOG_TEXT_MAX} characters, type = ${papers.LOG_TYPES.join(', ')}, default note); stamped now and by this key, never edited or removed. Use it for decisions, what shipped and what is blocked` },
        edit: { scope: 'papers:agent-write', write: true, describe: `edit: change the facts of one paper (slug; only the fields sent change, null clears; optional note = why): ${EDITABLE.filter((k) => k !== 'note').join(', ')}. status is one of ${papers.STATUSES.join(', ')}; deadline is a date like 2027-03-01 and is never guessed; brief is at most ${papers.BRIEF_MAX} characters; projects are project slugs. Earlier versions are kept` },
    },

    input(z, actions) {
        const shape = {};
        if (actions.includes('list')) shape.since = sinceShape(z);
        const has = (...names) => names.some((n) => actions.includes(n));
        if (has('list')) {
            shape.limit = z.number().int().min(1).max(LIST_MAX).optional().describe('list: how many');
            shape.tag = z.string().max(30).optional().describe('list: only papers with this tag');
            shape.project = z.string().max(40).optional().describe('list: only papers linked to this project slug');
        }
        if (has('list', 'edit')) shape.status = z.enum(papers.STATUSES).optional().describe(`${papers.STATUSES.join(', ')}`);
        if (has('list', 'locate')) shape.q = z.string().max(200).optional().describe('list: words in title, slug, venue, brief, next step or tags; locate: a name, slug, venue, tag or co-author fragment');
        if (has('get', 'get_context', 'log', 'activity', 'note', 'edit', 'sync_status', 'sync', 'publish_now')) shape.slug = z.string().max(40).optional().describe('the paper slug');
        if (has('log')) {
            shape.before = z.number().int().min(1).optional().describe('log: only entries older than this entry id (next_before of the previous page)');
            if (!shape.limit) shape.limit = z.number().int().min(1).max(100).optional().describe('log: how many (default 20)');
        }
        if (has('activity') && !shape.limit) shape.limit = z.number().int().min(1).max(100).optional().describe('activity: how many entries (default 50)');
        if (has('log', 'note')) shape.type = z.enum(papers.LOG_TYPES).optional().describe('log: only this type; note: the entry type (default note)');
        if (has('note')) shape.text = z.string().max(papers.LOG_TEXT_MAX).optional().describe('note: the text to add');
        if (has('edit')) {
            const str = (n, d) => z.string().max(n).nullable().optional().describe(d);
            shape.title = z.string().max(160).optional().describe('edit: the title');
            shape.aliases = z.array(z.string().max(60)).max(10).nullable().optional().describe('edit: other names the paper goes by (replaces the list)');
            shape.venue = str(120, 'edit: venue, like "CHI 2027"');
            shape.deadline = str(10, 'edit: submission deadline YYYY-MM-DD (never guessed; null clears)');
            shape.co_authors = z.array(z.string().max(80)).max(30).nullable().optional().describe('edit: co-author names');
            shape.tags = z.array(z.string().max(30)).max(20).nullable().optional().describe('edit: tags (lowercased)');
            shape.brief = str(papers.BRIEF_MAX, `edit: what the paper is, where it stands, what to watch for (at most ${papers.BRIEF_MAX} characters)`);
            shape.next_step = str(500, 'edit: what to do next');
            shape.projects = z.array(z.string().max(120)).max(30).nullable().optional().describe('edit: slugs (or exact titles) of the linked projects (replaces the list)');
            shape.note = z.string().max(200).optional().describe('edit: why it changed');
        }
        return shape;
    },

    async run(action, args, { db, key }) {
        const need = (v, what) => { if (v == null || v === '') throw new ToolError('bad_request', `The ${action} action needs ${what}.`); return v; };
        switch (action) {
        case 'list': {
            const r = papers.list(db, { status: args.status, tag: args.tag, project: args.project, q: args.q, limit: args.since ? LIST_MAX : args.limit || LIST_MAX });
            const c = changedSince(r.papers, args.since, args.limit || LIST_MAX);
            return { count: c.rows.length, total: c.total == null ? r.total : c.total, papers: c.rows };
        }
        case 'get':
            return papers.getCard(db, need(args.slug, 'a slug'));
        case 'get_context':
            return context(db, need(args.slug, 'a slug'));
        case 'activity':
            return require('../../papersActivity').feed(db, require('../../papersGit').config(db), need(args.slug, 'a slug'), { limit: args.limit });
        case 'log':
            return papers.logList(db, need(args.slug, 'a slug'), { before: args.before, limit: args.limit, type: args.type });
        case 'locate':
            return papers.locate(db, need(args.q, 'q (a name, slug, venue, tag or co-author fragment)'));
        case 'sync_status':
        case 'sync':
        case 'publish_now': {
            const slug = need(args.slug, 'a slug');
            const link = papersOverleaf.rowProject(db, slug);
            if (!link.found) throw new ToolError('not_found', 'There is no paper with that slug.');
            if (!link.id) throw new ToolError('bad_request', 'That paper has no Overleaf link.');
            const cfg = papersGit.config(db);
            if (action === 'sync') { const r = await papersOverleaf.pull(cfg, slug, { db }); auto.manual(slug, r); return r; }
            if (action === 'publish_now') {
                const r = await papersOverleaf.autoPublish(cfg, slug, { db, actor: key.name, log: (text) => papers.logAdd(db, slug, { type: 'shipped', text }, key.name) });
                if (r.state === 'not_automatic') r.message = 'This paper is not set to automatic publishing; ask Atit to publish it or to change the setting.';
                return r;
            }
            return papersOverleaf.state(cfg, slug, { db });
        }
        case 'note':
            return papers.logAdd(db, need(args.slug, 'a slug'), { text: need(args.text, 'text'), type: args.type }, key.name);
        case 'edit': {
            const input = {};
            for (const k of EDITABLE) if (args[k] !== undefined) input[k] = args[k];
            return papers.update(db, need(args.slug, 'a slug'), input, key.name, { visible: require('../../briefing').visibleDomainsFor(db, key) });
        }
        default:
            throw new ToolError('bad_action', `Unknown action "${action}".`);
        }
    },
};

// The card, the three context files (the head of each, 12 KB in all, each cut with a note), open items, sync health and the workflow.
async function context(db, slug) {
    const card = papers.getCard(db, slug);
    const cfg = papersGit.config(db);
    const fresh = await auto.freshen(db, card.slug); // best effort, before the files are read
    const out = { ...card, workflow: WORKFLOW, files: {}, open_items: [] };
    if (card.next_step) out.open_items.push({ kind: 'next_step', text: card.next_step });
    for (const e of papers.logList(db, slug, { type: 'blocker', limit: 3 }).entries) out.open_items.push({ kind: 'blocker', at: e.at, text: papers.clip(e.text, 300) });
    if (card.deadline && card.days_left != null && card.days_left <= 30) out.open_items.push({ kind: 'deadline', text: card.days_left < 0 ? `deadline ${card.deadline} passed ${-card.days_left} day(s) ago` : `deadline ${card.deadline} in ${card.days_left} day(s)` });
    let budget = CONTEXT_MAX;
    try {
        const warnings = await papersGit.precheck(cfg);
        const base = papersGit.paperDir(cfg, card.slug);
        for (const [name, label] of CONTEXT_FILES) {
            let rel = `context/${name}`;
            // Papers written before the hub layout keep their outline in docs/.
            if (label === 'outline') {
                const peek = (r) => { try { return papersGit.readFile(cfg, base, r, { max_bytes: 1024 }); } catch (e) { return e.code === 'not_found' ? null : {}; } };
                const own = peek(rel);
                // Missing, or only a short note pointing at the real one.
                const pointer = own && own.size < 300 && String(own.content || '').includes('docs/paper_outline.md');
                if ((!own || pointer) && peek('context/docs/paper_outline.md')) rel = 'context/docs/paper_outline.md';
            }
            try {
                const r = papersGit.readFile(cfg, base, rel, { max_bytes: Math.max(1024, Math.min(budget, PER_FILE)) });
                if (budget <= 0) { out.files[label] = { path: rel, size: r.size, content: null, note: 'Not included: the context budget is used up; read it with paper_files.' }; continue; }
                const text = r.content == null ? '' : r.content;
                const used = Buffer.byteLength(text);
                budget -= used;
                out.files[label] = { path: rel, size: r.size, sha256: r.sha256, content: text, ...(r.truncated || used < r.size ? { truncated: true, note: `Cut at ${used} of ${r.size} bytes: read the rest with paper_files read (from_line, lines).` } : {}) };
            } catch (err) {
                out.files[label] = { path: rel, content: null, note: err.code === 'not_found' ? 'This file does not exist yet.' : 'Could not be read.' };
            }
        }
        if (warnings.length) out.warnings = warnings;
    } catch (err) {
        out.files = { note: err.code === 'no_repo' || err.code === 'no_paper_folder' ? err.message : 'The files could not be read.' };
    }
    try {
        const s = await papersGit.status(cfg);
        out.sync = { state: s.state, branch: s.branch, head: s.head, ahead: s.ahead, behind: s.behind, push: s.push, last_fetch_at: s.last_fetch_at, last_error: s.last_error, needs_merge: s.needs_merge };
    } catch (err) { out.sync = { state: 'unknown' }; }
    if (fresh) { out.sync.overleaf = fresh.sync; out.sync.last_pull_at = fresh.last_pull_at; }
    const conflicts = papersOverleaf.conflictsOf(db, card.slug);
    if (conflicts.length) out.sync.conflicts = conflicts;
    for (const c of conflicts) out.open_items.push({ kind: 'overleaf_conflict', at: c.at, text: papers.clip(`Overleaf overrode hub edits in ${c.files.join(', ')}; the old version is on branch ${c.branch}`, 300) });
    return out;
}
