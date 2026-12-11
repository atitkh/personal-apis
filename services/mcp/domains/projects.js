// MCP tool for the projects domain: Atit's projects with where they live, how to run them and what is next. Reuses
// services/projects.js, so validation, revisions and the agent rules behave exactly as through /hub/projects. Agents may
// read (list, get, locate) and, in write mode with projects:agent-write, add, edit and note. They cannot change the
// publish switch, cannot change the public fields of a published project and cannot delete (a person does that at the
// dashboard). The audit row (mcp_call) never holds arguments or results.
const projects = require('../../projects');
const projectsGitea = require('../../projectsGitea');
const { ToolError, changedSince, sinceShape } = require('../util');

const LIST_MAX = 100;

// What an agent does not need from a row: housekeeping.
const clean = ({ created_at: _c, updated_by: _u, id: _i, ...out }) => out;

const SCALAR = ['title', 'summary', 'page_md', 'date_text', 'date_sort', 'image', 'video', 'doi', 'status', 'stack_notes', 'gotchas', 'notes_md',
    'next_step', 'discord_thread_id', 'card_path', 'vault_ref', 'started_on', 'brief'];
const LISTS = ['tech', 'categories', 'na', 'links', 'repos', 'locations', 'deployments', 'commands', 'collaborators', 'aliases'];

module.exports = {
    domain: 'projects',
    readScope: 'projects:read',
    // Titles, notes and commands are free text written by people and agents, so results are marked as data.
    untrusted: true,
    description: "Atit's projects: what he works on, where the code lives per machine, where it runs, how to run, test and deploy it, status, next step and notes. "
        + `Each has a slug (its id here), a status (${projects.STATUSES.join(', ')}) and a published flag for the public portfolio (only a person changes that). `
        + 'Use locate to find the project for a name, a path or a repo, then get for everything about it.',
    actions: {
        list: { scope: 'projects:read', describe: `list: projects, active first (optional status, is_published 0 or 1, category = a catalog name, q = part of the title, slug, summary or notes; limit 1-${LIST_MAX}). Rows are short: no page, no notes` },
        categories: { scope: 'projects:read', describe: 'categories: the shared category list (the same one the public portfolio uses) with how many projects, published projects and portfolio highlights use each. Projects may only hold these names; the list is edited by a person in the dashboard' },
        get: { scope: 'projects:read', describe: 'get: one project by slug or Discord thread id (slug takes either), the start-here read: brief first, then status, next_step, gotchas and every fact (repos, locations, deployments, commands, stack notes, categories, entity_id/entity_name), the last 6 log entries cut to 300 characters (log_total says how many there are; the log action has the full text), notes_chars. The long working notes only with include_notes=true, the public page only with include_page=true. Plus a compact Gitea activity summary per repo (default branch, last commit, open PRs and issues, commits in 30 days; full lists with include_activity=true; cached, read-only, refreshing happens in the dashboard only)' },
        activity: { scope: 'projects:read', describe: `activity: one feed of the project, newest first: record versions, log entries (clipped), Gitea commits the hub already holds (cached, no network call) and agent task status changes. Pass since (an ISO time, e.g. your last look) to get only what changed after it: the way to start a session on a project. Read only (slug; limit 1-200, default 50; since optional)` },
        log: { scope: 'projects:read', describe: `log: the project\'s timeline, newest first (slug or thread id; limit 1-100, default 20; before = an entry id, next_before from the previous page; type = ${projects.LOG_TYPES.join(', ')}). Entries cannot be changed or removed here` },
        locate: { scope: 'projects:read', describe: 'locate: where is it? A title, slug, path (a file inside the folder works), repo or container fragment, or a machine name or alias (q) -> matching projects with their locations, repos, deployments and run commands' },
        add: { scope: 'projects:agent-write', write: true, describe: 'add: file a project (title required; the slug is made from it unless given; optional status, categories (catalog names), na, repos [{url, host, owner, name, role}], locations [{host, path, note}; host is a device or network from Entities, by name or alias], deployments [{host (a device or network from Entities), url, port, container, note}], commands [{label, command}], stack_notes, gotchas, notes_md, next_step, collaborators, aliases, discord_thread_id, card_path, vault_ref (the vault item NAME, never a secret), started_on, and public draft fields summary, page_md, tech, categories, date_text, date_sort, image, video, links, doi). It starts unpublished' },
        edit: { scope: 'projects:agent-write', write: true, describe: 'edit: change one project (slug; only the fields sent change, null clears; optional note = why). Private fields, status, next_step and notes change freely; public fields (title, summary, page_md, tech, categories, date, image, video, links, doi) only while it is unpublished. Earlier versions are kept' },
        note: { scope: 'projects:agent-write', write: true, describe: `note: append an entry to the project's log (slug or thread id, text up to ${projects.NOTE_APPEND_MAX} characters, type = ${projects.LOG_TYPES.join(', ')}, default note); stamped now and by this key, never edited or removed. Use it for decisions, what shipped and what is blocked. The brief is set with edit` },
    },

    input(z, actions) {
        const shape = {};
        if (actions.includes('list')) shape.since = sinceShape(z);
        const has = (...names) => names.some((n) => actions.includes(n));
        if (has('activity')) shape.since = z.string().max(40).optional().describe('activity and list: only what changed after this ISO time (for example your last look); leave out for the newest');
        if (has('activity')) shape.limit = z.number().int().min(1).max(200).optional().describe('activity: how many (default 50, max 200)');
        if (has('list')) {
            shape.is_published = z.number().int().min(0).max(1).optional().describe('list: 1 only published projects, 0 only private ones (a filter; agents cannot publish)');
            shape.limit = z.number().int().min(1).max(LIST_MAX).optional().describe('list: how many');
        }
        if (has('list', 'add', 'edit')) shape.status = z.string().max(20).optional().describe(`${projects.STATUSES.join(', ')}`);
        if (has('list')) shape.category = z.string().max(40).optional().describe('list: only projects holding this category (a name from the categories action)');
        if (has('list', 'locate')) shape.q = z.string().max(200).optional().describe('list: words in the title, slug, summary, next step or notes; locate: a name, path, repo or container fragment');
        if (has('get', 'edit', 'note', 'log')) shape.slug = z.string().max(40).optional().describe('get/edit/note/log: the project slug (get, log and note also take the Discord thread id)');
        if (has('log')) {
            shape.before = z.number().int().min(1).optional().describe('log: only entries older than this entry id (next_before of the previous page)');
            if (!shape.limit) shape.limit = z.number().int().min(1).max(100).optional().describe('log: how many (default 20)');
        }
        if (has('log', 'note')) shape.type = z.enum(projects.LOG_TYPES).optional().describe('log: only this type; note: the entry type (default note)');
        if (has('add')) shape.new_slug = z.string().max(40).optional().describe('add: the slug (default: made from the title)');
        if (has('get')) shape.include_notes = z.boolean().optional().describe('get: include notes_md (the long working notes)');
        if (has('get')) shape.include_activity = z.boolean().optional().describe('get: the full Gitea activity (recent commits, branches, links) instead of the compact per-repo summary');
        if (has('get')) shape.include_page = z.boolean().optional().describe('get: include page_md (the public page text)');
        if (has('add', 'edit')) {
            const str = (n, d) => z.string().max(n).nullable().optional().describe(d);
            shape.title = z.string().max(120).optional().describe('add/edit: the title (public field)');
            shape.summary = str(2000, 'add/edit: one or two sentences (public field)');
            shape.page_md = str(100000, 'add/edit: the public page, markdown (public field)');
            shape.tech = z.array(z.string().max(60)).max(40).nullable().optional().describe('add/edit: technologies (public field)');
            shape.categories = z.array(z.string().max(40)).max(20).nullable().optional().describe('add/edit: categories, names from the shared catalog only (see the categories action; an unknown name is refused). Public field');
            shape.na = z.array(z.enum(projects.NA_VALUES)).max(3).nullable().optional().describe('add/edit: facets that do not apply to this project: no_repo (no git), no_location (no local copy), not_deployed (nothing runs anywhere). Only set what is true; do not ask for a path or a repo for a facet listed here. A facet cannot be listed while the project has that data');
            shape.date_text = str(40, 'add/edit: the date as shown, like "October 2024" (public field)');
            shape.date_sort = str(10, 'add/edit: sort date 2024, 2024-10 or 2024-10-05; derived from date_text when not sent');
            shape.image = str(500, 'add/edit: image url (public field)');
            shape.video = str(500, 'add/edit: video url (public field)');
            shape.links = z.array(z.string().max(500)).max(20).nullable().optional().describe('add/edit: public links (public field)');
            shape.doi = str(120, 'add/edit: DOI (public field)');
            shape.repos = z.array(z.object({ url: z.string().max(300), host: z.string().max(10).optional(), owner: z.string().max(80).nullable().optional(), name: z.string().max(80).nullable().optional(), role: z.string().max(40).nullable().optional() })).max(10).nullable().optional().describe('add/edit: repos; host gitea, github or other (guessed from the url)');
            shape.locations = z.array(z.object({ host: z.string().max(60), path: z.string().max(300), note: z.string().max(200).nullable().optional() })).max(20).nullable().optional().describe('add/edit: where the code lives per machine; host must be the name or an alias of a machine (machines tool) (an unknown one is refused with the valid names)');
            shape.deployments = z.array(z.object({ host: z.string().max(60).nullable().optional(), url: z.string().max(300).nullable().optional(), port: z.number().int().min(1).max(65535).nullable().optional(), container: z.string().max(80).nullable().optional(), note: z.string().max(200).nullable().optional() })).max(20).nullable().optional().describe('add/edit: where it runs; host, when given, must be a machine (name or alias)');
            shape.commands = z.array(z.object({ label: z.string().max(60), command: z.string().max(500) })).max(30).nullable().optional().describe('add/edit: run, test, build and deploy commands');
            shape.stack_notes = str(4000, 'add/edit: stack notes');
            shape.gotchas = str(4000, 'add/edit: things that bite');
            shape.notes_md = str(100000, 'add/edit: working notes, markdown (standing sections; dated decisions and progress go in the log with the note action)');
            shape.brief = str(1500, 'add/edit: the brief an agent reads first: what the project is, where it stands, what to watch for (at most 1500 characters)');
            shape.next_step = str(500, 'add/edit: what to do next');
            shape.aliases = z.array(z.string().max(60)).max(10).nullable().optional().describe('add/edit: other names the project goes by (replaces the list)');
            shape.collaborators = z.array(z.string().max(80)).max(20).nullable().optional().describe('add/edit: names');
            shape.discord_thread_id = str(30, 'add/edit: the Discord thread id (digits)');
            shape.card_path = str(200, 'add/edit: the memory card path, like memory/projects/dataecho.md');
            shape.vault_ref = str(120, 'add/edit: the NAME of the Bitwarden item (never a password, number or key; those are refused)');
            shape.started_on = str(10, 'add/edit: start date 2026-11-27');
            shape.note = z.string().max(200).optional().describe('edit: why it changed');
        }
        if (has('note')) shape.text = z.string().max(projects.NOTE_APPEND_MAX).optional().describe('note: the text to add');
        return shape;
    },

    run(action, args, { db, key }) {
        const need = (v, what) => { if (v == null || v === '') throw new ToolError('bad_request', `The ${action} action needs ${what}.`); return v; };
        // Fields as sent: undefined = not sent (leave), null = clear.
        const fields = () => {
            const input = {};
            for (const k of [...SCALAR, ...LISTS, 'note']) if (args[k] !== undefined) input[k] = args[k];
            return input;
        };
        switch (action) {
        case 'list': {
            const r = projects.list(db, { status: args.status, published: args.is_published, category: args.category, q: args.q, limit: args.since ? LIST_MAX : args.limit || LIST_MAX });
            const c = changedSince(r.projects, args.since, args.limit || LIST_MAX);
            return { count: c.rows.length, total: c.total == null ? r.total : c.total, projects: c.rows.map(({ id: _i, ...p }) => p) };
        }
        case 'categories':
            return require('../../projectCategories').list(db);
        case 'get':
            return clean(projectsGitea.card(db, need(args.slug, 'a slug or thread id'), { includeNotes: args.include_notes === true, includePage: args.include_page === true, includeActivity: args.include_activity === true }));
        case 'activity':
            return require('../../projectsActivity').feed(db, need(args.slug, 'a slug or thread id'), { limit: args.limit, since: args.since });
        case 'log':
            return projects.logList(db, need(args.slug, 'a slug or thread id'), { before: args.before, limit: args.limit, type: args.type });
        case 'locate':
            return projects.locate(db, need(args.q, 'q (a name, path, repo or container fragment)'));
        case 'add': {
            need(args.title, 'a title');
            const input = fields();
            if (args.new_slug) input.slug = args.new_slug;
            delete input.note;
            return projects.create(db, input, key.name, { visible: require('../../briefing').visibleDomainsFor(db, key) });
        }
        case 'edit':
            return projects.update(db, need(args.slug, 'a slug'), fields(), key.name, { visible: require('../../briefing').visibleDomainsFor(db, key) });
        case 'note':
            return projects.logAdd(db, need(args.slug, 'a slug or thread id'), { text: need(args.text, 'text'), type: args.type }, key.name);
        default:
            throw new ToolError('bad_action', `Unknown action "${action}".`);
        }
    },
};
