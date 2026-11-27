// Projects: the private source of truth for all of your projects (where the code lives, how to run it, where it runs,
// status, next step, notes) and, for each one, the fields of its public portfolio page.
//   #/projects                       cards grouped by status (?status=active|paused|idea|shipped|archived, ?vis=published|private, ?act=recent|stale, ?q= narrow them)
//   #/projects/data-echo             that project's drawer: Overview, Where it lives, Activity, Public page, Notes, History
//   #/projects?new=1                 the New project drawer (the palette uses it)
// The list never loads page text or notes (the API's list rows are short). Server text goes in as text, never as HTML.
// The Public page tab holds the publish switch. Before it, the check of the saved public text for private details
// (GET /projects/:slug/lint): a clean result, or the findings. Publishing with findings, or saving a public field of a published
// project that would add some, asks for a confirm (the API answers 409 { code: 'lint', findings } until confirm: true is sent).
// Unpublishing is one click.
// Activity: what the hub read from the project's Gitea repos (admin only, private; the public site never gets it). The card shows
// when the project was last touched and its open pull requests; the Activity tab has the commits, branches, tag and counts per repo,
// a Refresh button and the error of a repo that could not be read. "Refresh all" and "Find Gitea repos" (repos no project lists,
// with a proposed project to link each to; nothing links by itself) are in the page header. The access token is never shown here.
import {
    h, icon, button, plural, when, ago, emptyState, errorState, toast, confirmDialog, deleteDialog, openDrawer, chipNav, fact, hidden, actorName, pageHeader,
    formActions, segmented, toggleSwitch } from '../ui.js';
import { href, navigate, parse } from '../router.js';
import { render as renderMarkdown } from '../markdown.js';

const STATUSES = [['active', 'Active'], ['paused', 'Paused'], ['idea', 'Idea'], ['shipped', 'Shipped'], ['archived', 'Archived']];
const STATUS = Object.fromEntries(STATUSES);
const VIS = [['published', 'Published'], ['private', 'Private']];
const HOSTS = [['gitea', 'Gitea'], ['github', 'GitHub'], ['other', 'Other']];
const TABS = [['overview', 'Overview'], ['where', 'Where it lives'], ['activity', 'Activity'], ['public', 'Public page'], ['notes', 'Notes'], ['history', 'History']];
const LINES = ['tech', 'categories', 'links', 'collaborators'];
const TEXTS = ['title', 'summary', 'page_md', 'date_text', 'image', 'video', 'doi', 'kind', 'next_step', 'started_on', 'discord_thread_id', 'card_path',
    'vault_ref', 'stack_notes', 'gotchas', 'notes_md'];
const LISTS = ['repos', 'locations', 'deployments', 'commands'];
// The API names a problem by field (or by code): this is the tab to open and the input to focus.
const TAB_OF = {
    status: 'overview', kind: 'overview', next_step: 'overview', started_on: 'overview', collaborators: 'overview', discord_thread_id: 'overview', card_path: 'overview', vault_ref: 'overview',
    repos: 'where', locations: 'where', deployments: 'where', commands: 'where', stack_notes: 'where', gotchas: 'where',
    title: 'public', summary: 'public', page_md: 'public', tech: 'public', categories: 'public', date_text: 'public', date_sort: 'public', image: 'public', video: 'public', links: 'public', doi: 'public', extras: 'public',
    notes_md: 'notes',
};
const CODE_FIELD = { bad_title: 'title', bad_status: 'status', bad_kind: 'kind', bad_date: 'started_on', bad_slug: 'slug', bad_discord: 'discord_thread_id', bad_path: 'card_path',
    secret_like: 'vault_ref', bad_repo: 'repos', bad_location: 'locations', bad_deployment: 'deployments', bad_command: 'commands' };
const FIELD_LABEL = { title: 'Title', summary: 'Summary', page_md: 'Page text', tech: 'Tech', categories: 'Categories', date_text: 'Date', image: 'Image', video: 'Video', links: 'Links', doi: 'DOI', extras: 'Extras' };
const SECRET_HELP = 'The name of the vault item only, like "DataEcho server". Never a password, a number or a key: text that looks like one is refused.';

const STALE_DAYS = 21;
const DAY_MS = 86400000;
const isStale = (p) => p.status === 'active' && Boolean(p.last_touched_at) && Date.now() - Date.parse(p.last_touched_at) >= STALE_DAYS * DAY_MS;
const ACT = [['recent', 'Recently touched'], ['stale', 'Stale']];
const REPO_ERRORS = {
    not_found: 'Gitea has no such repo, or the token cannot see it.',
    unauthorized: 'Gitea refused the access token.',
    rate_limited: 'Gitea is rate limiting the hub. Try again later.',
    timeout: 'Gitea did not answer in time.',
    network: 'The hub could not reach Gitea. Check the Gitea address in Settings.',
    bad_response: 'Gitea answered with something the hub could not read.',
    no_base_url: 'There is no Gitea address. Set it in Settings.',
    bad_repo: 'The repo has no owner or name.',
    not_configured: 'The hub has no Gitea access token.',
};
const repoError = (code) => REPO_ERRORS[code] || `Gitea answered with an error (${code}).`;
const NO_TOKEN = 'The hub has no Gitea access token: set the environment variable GITEA_ACCESS_TOKEN on the hub and restart it. Until then nothing is read from Gitea.';

const projectHref = (slug) => href('projects', [slug]);
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
const fieldError = (message, name) => Object.assign(new Error(message), { field: name });
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const slugify = (title) => String(title || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');

let drawer = null;        // { slug, handle, fromList } the project drawer that matches the URL
let side = null;          // the New project drawer (not in the URL)
let lastWasList = false;  // the previous render was the plain list (closing the drawer can go back)
let focusAfter = null;    // a data-key to focus once the next render is on screen
let drawerTab = 'overview';
let fieldId = 0;

/* ---------- small pieces ---------- */

const statusChip = (status) => h('span', { class: `chip status-chip pj-status is-${status}` }, h('span', { text: STATUS[status] || status }));
const publishedChip = (p) => (p.published
    ? h('span', { class: 'chip pj-pub is-published' }, icon('check'), h('span', { text: 'Published' }))
    : h('span', { class: 'chip pj-pub' }, icon('lock'), h('span', { text: 'Private' })));

function findingsList(findings) {
    return h('ul', { class: 'pj-findings', 'data-key': 'lint-findings' }, findings.map((x) => h('li', { 'data-key': 'lint-finding' },
        h('strong', { text: x.label || x.kind }), h('span', { text: ` in ${FIELD_LABEL[x.field] || x.field}: ` }), h('code', { text: x.excerpt }))));
}

// Resolves true when the admin goes ahead despite the findings.
const askLint = (findings, confirm) => confirmDialog({
    title: 'The public text gives away private details',
    body: ['These would be visible on the public site:', findingsList(findings), 'Go ahead only if each of them is meant to be public.'],
    confirm, danger: true,
});

function field(label, input, help) {
    const id = input.id || `pf-${++fieldId}`;
    input.id = id;
    const helpId = help ? `${id}-help` : null;
    if (helpId) input.setAttribute('aria-describedby', helpId);
    return h('div', { class: 'field' }, h('label', { for: id, text: label }), input, help ? h('p', { class: 'help', id: helpId, text: help }) : null);
}

const textInput = (name, value, attrs = {}) => h('input', { type: 'text', name, autocomplete: 'off', spellcheck: 'false', value: value == null ? '' : String(value), 'data-key': `f-${name}`, ...attrs });

function area(name, value, rows, attrs = {}) {
    const el = h('textarea', { name, rows: String(rows), class: 'plain', spellcheck: 'false', 'data-key': `f-${name}`, ...attrs });
    el.value = value == null ? '' : String(value);
    return el;
}

const toLines = (v) => (Array.isArray(v) ? v.join('\n') : '');
const fromLines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const crlf = (s) => String(s == null ? '' : s).replace(/\r\n?/g, '\n');

/* ---------- a list of small records (repos, locations, deployments, commands) ---------- */

// cols: [{ key, label, options?, wide?, placeholder?, attrs? }]. get() gives the records with blank rows dropped and blank
// keys left out; canon() is what is compared to see whether anything changed.
function listEditor({ name, label, hint, cols, items, addText, max, keep, onChange }) {
    const rows = [];
    const list = h('div', { class: 'pj-rows', 'data-key': `rows:${name}` });
    const none = h('p', { class: 'muted pj-none', text: 'None yet.' });
    const canonOf = (arr) => arr.map((it) => cols.map((c) => String(it[c.key] == null ? '' : it[c.key]).trim())).filter((r) => r.some((v, i) => v && !cols[i].options));
    const paint = () => { none.hidden = rows.length > 0; add.disabled = rows.length >= max; };

    function addRow(item) {
        const inputs = {};
        const cells = cols.map((c) => {
            const id = `pf-${++fieldId}`;
            let el;
            if (c.options) {
                el = h('select', { name: `${name}-${c.key}`, id, 'data-key': `f-${name}-${c.key}` }, c.options.map(([k, text]) => h('option', { value: k, text })));
                el.value = item[c.key] == null ? '' : String(item[c.key]);
            } else {
                el = textInput(`${name}-${c.key}`, item[c.key], { id, placeholder: c.placeholder || null, ...(c.attrs || {}) });
            }
            inputs[c.key] = el;
            return h('div', { class: `pj-cell${c.wide ? ' wide' : ''}` }, h('label', { for: id, text: c.label }), el);
        });
        const rec = { inputs, item };
        const remove = button({
            text: 'Remove', variant: 'quiet-danger', size: 'small', iconName: 'trash', label: `Remove this ${label.toLowerCase()} entry`,
            onClick: () => { rows.splice(rows.indexOf(rec), 1); rec.el.remove(); paint(); onChange(); add.focus(); },
        });
        rec.el = h('div', { class: 'pj-row', role: 'group', 'aria-label': `${label} ${rows.length + 1}` }, h('div', { class: 'pj-row-grid' }, cells), h('div', { class: 'pj-row-side' }, remove));
        rows.push(rec);
        list.append(rec.el);
        paint();
        return rec;
    }

    const add = button({
        text: addText, variant: 'quiet', size: 'small', iconName: 'plus', 'data-key': `add:${name}`,
        onClick: () => { const rec = addRow({}); onChange(); const first = rec.el.querySelector('input, select'); if (first) first.focus(); },
    });
    for (const it of items) addRow(it);
    paint();

    const get = () => rows.map((r) => {
        const out = {};
        for (const c of cols) { const v = r.inputs[c.key].value.trim(); if (v) out[c.key] = v; }
        if (keep && r.item && out.url && out.url === r.item.url) for (const k of keep) if (r.item[k]) out[k] = r.item[k];
        return out;
    }).filter((o) => cols.some((c) => !c.options && o[c.key]));
    return {
        el: h('fieldset', { class: 'flight-group pj-group' }, h('legend', { text: label }),
            hint ? h('p', { class: 'help', text: hint }) : null, none, list, h('div', { class: 'pj-add' }, add)),
        get,
        canon: () => JSON.stringify(canonOf(get())),
        baseCanon: JSON.stringify(canonOf(items)),
    };
}

/* ---------- the markdown editor (page text, notes) ---------- */

function mdEditor({ name, label, value, rows, help, onChange }) {
    const ta = area(name, value, rows, { class: 'plain pj-md', 'aria-label': label });
    const preview = h('div', { class: 'pj-preview', 'data-key': `preview:${name}`, hidden: true, tabindex: '0', role: 'region', 'aria-label': `${label}, preview` });
    const seg = segmented({
        options: [{ value: 'write', label: 'Write' }, { value: 'preview', label: 'Preview' }], value: 'write', label: `${label} view`, pressed: true, key: `md:${name}`,
        onChange: (v) => {
            const on = v === 'preview';
            if (on) preview.replaceChildren(ta.value.trim() ? renderMarkdown(ta.value) : h('p', { class: 'muted', text: 'Nothing to preview yet.' }));
            ta.hidden = on;
            preview.hidden = !on;
            seg.setValue(v);
        },
    });
    seg.setValue('write');
    const count = h('span', { class: 'muted pj-count', 'aria-live': 'off' });
    const paintCount = () => { count.textContent = ta.value ? `${ta.value.length.toLocaleString()} characters` : 'Empty'; };
    ta.addEventListener('input', () => { paintCount(); if (onChange) onChange(); });
    paintCount();
    const id = `pf-${++fieldId}`;
    ta.id = id;
    return {
        ta,
        el: h('div', { class: 'field pj-mdfield' },
            h('div', { class: 'pj-mdbar' }, h('label', { for: id, text: label }), seg, count),
            ta, preview, help ? h('p', { class: 'help', text: help }) : null),
    };
}

/* ---------- compare two revisions ---------- */

function sum(s) { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return (x >>> 0).toString(36); }
const long = (s) => (s ? `${String(s).length} characters (${sum(crlf(s))})` : 'none');
const list = (v) => (Array.isArray(v) && v.length ? v.join(', ') : 'none');
const recs = (v, f) => (Array.isArray(v) && v.length ? v.map(f).join(' | ') : 'none');

function snapshotLines(p) {
    return [
        `Title: ${p.title || 'none'}`,
        `Summary: ${p.summary ? clip(p.summary, 200) : 'none'}`,
        `Page text: ${long(p.page_md)}`,
        `Tech: ${list(p.tech)}`,
        `Categories: ${list(p.categories)}`,
        `Date text: ${p.date_text || 'none'}`,
        `Image: ${p.image || 'none'}`,
        `Video: ${p.video || 'none'}`,
        `Links: ${list(p.links)}`,
        `DOI: ${p.doi || 'none'}`,
        `Status: ${STATUS[p.status] || p.status}`,
        `Kind: ${p.kind || 'none'}`,
        `Next step: ${p.next_step || 'none'}`,
        `Started: ${p.started_on || 'none'}`,
        `Collaborators: ${list(p.collaborators)}`,
        `Discord thread: ${p.discord_thread_id || 'none'}`,
        `Card path: ${p.card_path || 'none'}`,
        `Vault item: ${p.vault_ref || 'none'}`,
        `Repos: ${recs(p.repos, (r) => `${r.host} ${r.url}${r.role ? ` (${r.role})` : ''}`)}`,
        `Locations: ${recs(p.locations, (l) => `${l.host}: ${l.path}`)}`,
        `Deployments: ${recs(p.deployments, (d) => [d.host, d.url, d.port, d.container].filter((x) => x != null && x !== '').join(' '))}`,
        `Commands: ${recs(p.commands, (c) => `${c.label}: ${c.command}`)}`,
        `Stack notes: ${long(p.stack_notes)}`,
        `Gotchas: ${long(p.gotchas)}`,
        `Notes: ${long(p.notes_md)}`,
    ];
}

function diffLines(older, newer) {
    const a = snapshotLines(older);
    const b = snapshotLines(newer);
    return [...a.filter((l) => !b.includes(l)).map((l) => ['del', l]), ...b.map((l) => [a.includes(l) ? 'same' : 'add', l])];
}

/* ---------- the edit form: one form for the four editing tabs ---------- */

function projectForm(ctx, { item, lint, onSave, onDirty, onPublish }) {
    const f = {};
    const err = h('p', { class: 'error', role: 'alert' });
    const dirtyHook = () => { if (onDirty) onDirty(); };

    const status = h('select', { name: 'status', 'data-key': 'f-status' }, STATUSES.map(([k, label]) => h('option', { value: k, text: label })));
    status.value = item.status;
    f.status = status;
    const tx = (name, label, attrs, help) => { f[name] = textInput(name, item[name], attrs); return field(label, f[name], help); };
    const lines = (name, label, rows, help) => { f[name] = area(name, toLines(item[name]), rows, { placeholder: '' }); return field(label, f[name], help); };
    const grp = (title, ...kids) => h('fieldset', { class: 'flight-group' }, h('legend', { text: title }), h('div', { class: 'group-grid' }, kids));

    // Overview
    const overview = h('div', { class: 'pj-panel', id: 'pj-panel-overview', role: 'tabpanel', 'aria-labelledby': 'pj-tab-overview', 'data-panel': 'overview' },
        grp('Where it stands',
            field('Status', status, 'Idea, Active, Paused, Shipped or Archived.'),
            tx('kind', 'Kind', { maxlength: '30', placeholder: 'research, product, tool, art, bot, game' }, 'A short word that groups projects.'),
            h('div', { class: 'wide-field' }, tx('next_step', 'Next step', { maxlength: '500' }, 'The one thing to do next. Agents read this.')),
            tx('started_on', 'Started', { type: 'date' }, 'Optional.')),
        grp('People and places to look',
            h('div', { class: 'wide-field' }, lines('collaborators', 'Collaborators', 2, 'One name per line.')),
            tx('discord_thread_id', 'Discord thread id', { inputmode: 'numeric', maxlength: '30' }, 'Digits only: the thread where this project is discussed.'),
            tx('card_path', 'Card path', { maxlength: '200', placeholder: 'memory/projects/dataecho.md' }, 'A relative path, never starting with a slash.'),
            h('div', { class: 'wide-field' }, tx('vault_ref', 'Vault item name', { maxlength: '120' }, SECRET_HELP))));

    // Where it lives
    const repos = listEditor({
        name: 'repos', label: 'Repos', hint: 'Where the code is hosted. The owner and name are read from the address.', addText: 'Add a repo', max: 10, keep: ['owner', 'name'], onChange: dirtyHook, items: item.repos,
        cols: [{ key: 'url', label: 'Address', wide: true, placeholder: 'https://github.com/owner/name', attrs: { maxlength: '300' } }, { key: 'host', label: 'Host', options: [['', 'Detect'], ...HOSTS] }, { key: 'role', label: 'Role', attrs: { maxlength: '40' }, placeholder: 'main' }],
    });
    const locations = listEditor({
        name: 'locations', label: 'Locations', hint: 'Where the code sits on each machine.', addText: 'Add a location', max: 20, onChange: dirtyHook, items: item.locations,
        cols: [{ key: 'host', label: 'Machine', attrs: { maxlength: '60' }, placeholder: 'docker host' }, { key: 'path', label: 'Path', wide: true, attrs: { maxlength: '300' }, placeholder: '/media/…' }, { key: 'note', label: 'Note', attrs: { maxlength: '200' } }],
    });
    const deployments = listEditor({
        name: 'deployments', label: 'Deployments', hint: 'Where it runs. Each needs a machine, an address or a container.', addText: 'Add a deployment', max: 20, onChange: dirtyHook, items: item.deployments,
        cols: [{ key: 'host', label: 'Machine', attrs: { maxlength: '60' } }, { key: 'url', label: 'Address', wide: true, attrs: { maxlength: '300' } },
            { key: 'port', label: 'Port', attrs: { inputmode: 'numeric', maxlength: '5' } }, { key: 'container', label: 'Container', attrs: { maxlength: '80' } }, { key: 'note', label: 'Note', attrs: { maxlength: '200' } }],
    });
    const commands = listEditor({
        name: 'commands', label: 'Commands', hint: 'Run, test, build and deploy commands, as you would type them.', addText: 'Add a command', max: 30, onChange: dirtyHook, items: item.commands,
        cols: [{ key: 'label', label: 'Label', attrs: { maxlength: '60' }, placeholder: 'test' }, { key: 'command', label: 'Command', wide: true, attrs: { maxlength: '500' }, placeholder: 'npm test' }],
    });
    f.repos = repos; f.locations = locations; f.deployments = deployments; f.commands = commands;
    f.stack_notes = area('stack_notes', item.stack_notes, 3, { maxlength: '4000' });
    f.gotchas = area('gotchas', item.gotchas, 4, { maxlength: '4000' });
    const where = h('div', { class: 'pj-panel', id: 'pj-panel-where', role: 'tabpanel', 'aria-labelledby': 'pj-tab-where', 'data-panel': 'where', hidden: true },
        repos.el, locations.el, deployments.el, commands.el,
        grp('Stack and gotchas', h('div', { class: 'wide-field' }, field('Stack notes', f.stack_notes, 'Frameworks, versions, services it depends on.')),
            h('div', { class: 'wide-field' }, field('Gotchas', f.gotchas, 'What bites when you come back to it.'))));

    // Public page
    const page = mdEditor({ name: 'page_md', label: 'Page text (markdown)', value: item.page_md, rows: 16, help: 'The long text of the project page. Empty means the project has no page.', onChange: dirtyHook });
    f.page_md = page.ta;
    f.title = textInput('title', item.title, { maxlength: '120' });
    f.summary = area('summary', item.summary, 4, { maxlength: '2000' });
    f.tech = area('tech', toLines(item.tech), 3);
    f.categories = area('categories', toLines(item.categories), 2);
    f.links = area('links', toLines(item.links), 3);
    const pubSwitch = toggleSwitch({
        checked: Boolean(item.published), label: item.published ? 'Published: switch off to unpublish' : 'Publish to the public site', key: 'publish-switch',
        onChange: async (to) => {
            pubSwitch.disabled = true;
            try { await onPublish(to ? 1 : 0, lint); } finally { pubSwitch.disabled = false; }
        },
    });
    const lintText = lint == null ? 'The check for private details could not run. Publishing asks you to confirm.'
        : lint.length ? `The check found ${plural(lint.length, 'private detail')} in the saved public text.` : 'Clean: no private addresses, hosts, paths or keys in the saved public text.';
    const lintBox = h('div', { class: `pj-lint ${lint && !lint.length ? 'is-clean' : 'is-found'}`, 'data-key': 'lint', 'aria-live': 'polite' },
        h('p', { class: 'pj-lint-state', 'data-key': 'lint-state', text: lintText }),
        lint && lint.length ? findingsList(lint) : null);
    const pubState = h('div', { class: 'pj-publish', 'data-key': 'publish' },
        h('div', { class: 'pj-publish-main' },
            h('p', { class: 'pj-publish-state', 'data-key': 'published-state' }, publishedChip(item), item.public_id != null ? h('span', { class: 'muted', text: ` Public id ${item.public_id}` }) : null),
            lintBox,
            h('div', { class: 'pj-switch-row' }, pubSwitch, h('span', { class: 'pj-switch-text', 'data-key': 'switch-text', text: item.published ? 'Published on the public site. Switch off to unpublish.' : lint && !lint.length ? 'Switch on to publish.' : 'Switch on to publish; you will be asked to confirm.' }))),
        h('p', { class: 'note', text: `Publishing reads the saved text, so save your changes first. ${item.published ? 'Agents cannot change the public fields of a published project; you can, and changes to them are checked again.' : 'Agents may draft the public fields while the project is unpublished.'}` }));
    const pub = h('div', { class: 'pj-panel', id: 'pj-panel-public', role: 'tabpanel', 'aria-labelledby': 'pj-tab-public', 'data-panel': 'public', hidden: true },
        pubState,
        grp('The page',
            h('div', { class: 'wide-field' }, field('Title', f.title)),
            h('div', { class: 'wide-field' }, field('Summary', f.summary, 'The short description shown on the portfolio.')),
            tx('date_text', 'Date as shown', { maxlength: '40', placeholder: 'October 2024' }, 'Shown as written. The sort order is worked out from it.'),
            tx('doi', 'DOI', { maxlength: '120' }),
            h('div', { class: 'wide-field' }, field('Tech', f.tech, 'One per line.')),
            h('div', { class: 'wide-field' }, field('Categories', f.categories, 'One per line.')),
            tx('image', 'Image', { maxlength: '500' }, 'A file name or address.'),
            tx('video', 'Video', { maxlength: '500' }),
            h('div', { class: 'wide-field' }, field('Links', f.links, 'One address per line.'))),
        page.el);

    // Notes
    const notes = mdEditor({ name: 'notes_md', label: 'Working notes (markdown)', value: item.notes_md, rows: 18, help: 'Private. Never part of the public page.', onChange: dirtyHook });
    f.notes_md = notes.ta;
    const notesPanel = h('div', { class: 'pj-panel', id: 'pj-panel-notes', role: 'tabpanel', 'aria-labelledby': 'pj-tab-notes', 'data-panel': 'notes', hidden: true }, notes.el);

    const base = () => ({ ...Object.fromEntries(TEXTS.map((k) => [k, crlf(item[k])])), ...Object.fromEntries(LINES.map((k) => [k, JSON.stringify((item[k] || []).map((x) => String(x).trim()).filter(Boolean))])), status: item.status });
    const was = base();
    const now = () => ({
        ...Object.fromEntries(TEXTS.map((k) => [k, crlf(f[k].value)])),
        ...Object.fromEntries(LINES.map((k) => [k, JSON.stringify(fromLines(crlf(f[k].value)))])),
        status: status.value,
    });
    // The fields that differ from what was loaded, as the body of a PATCH.
    const changes = () => {
        const cur = now();
        const body = {};
        for (const k of TEXTS) if (cur[k] !== was[k]) body[k] = cur[k].trim() === '' ? null : (k === 'page_md' || k === 'notes_md' ? cur[k] : cur[k].trim());
        for (const k of LINES) if (cur[k] !== was[k]) body[k] = fromLines(crlf(f[k].value));
        if (cur.status !== was.status) body.status = cur.status;
        for (const k of LISTS) if (f[k].canon() !== f[k].baseCanon) body[k] = f[k].get();
        return body;
    };

    const form = h('form', {
        class: 'place-form pj-form', novalidate: true, 'data-key': 'pj-form',
        oninput: dirtyHook, onchange: dirtyHook,
        onsubmit: async (event) => {
            event.preventDefault();
            err.replaceChildren();
            save.disabled = true;
            try {
                const body = changes();
                if ('title' in body && !body.title) throw fieldError('A project needs a title.', 'title');
                await onSave(body);
            } catch (e) {
                err.textContent = e.message;
                const name = (e.data && e.data.field) || e.field || CODE_FIELD[e.code];
                const tab = TAB_OF[name];
                if (tab) form.dispatchEvent(new CustomEvent('opentab', { detail: tab }));
                const bad = name && form.querySelector(`[name="${name}"], [data-key="rows:${name}"] input`);
                if (bad && !bad.closest('[hidden]')) bad.focus();
                save.disabled = false;
            }
        },
    });
    const save = button({ text: 'Save changes', type: 'submit', 'data-key': 'pj-save' });
    form.append(overview, where, pub, notesPanel);
    return { el: form, panels: { overview, where, public: pub, notes: notesPanel }, err, save, changes, dirty: () => Object.keys(changes()).length > 0 };
}

/* ---------- the project drawer ---------- */

function closeDrawerTo(fromList) {
    if (fromList && history.length > 1) history.back();
    else navigate(href('projects'), { replace: true });
}

function projectDrawer(ctx, slug, fromList, mark) {
    let item = null;
    let lint = null;
    let form = null;

    const handle = openDrawer({
        title: 'Project',
        subtitle: 'Loading…',
        content: h('p', { class: 'muted', text: 'Loading…' }),
        wide: true,
        beforeClose: async () => !(form && form.dirty()) || confirmDialog({ title: 'Discard your changes?', body: 'The project keeps what was last saved.', confirm: 'Discard', danger: true }),
        onClose: () => {
            const mine = drawer && drawer.handle === handle;
            if (mine) { drawer = null; closeDrawerTo(fromList); }
        },
        returnFocus: () => document.querySelector(`[data-key="project:${slug}"]`) || document.querySelector('[data-key="new-project"]'),
    });

    async function changed(key) {
        await load(key);
        ctx.rerender();
    }

    async function load(key) {
        const top = handle.body.scrollTop;
        try {
            item = await ctx.api(`/projects/${encodeURIComponent(slug)}`);
            lint = await ctx.api(`/projects/${encodeURIComponent(slug)}/lint`).then((r) => r.findings, () => null);
        } catch (e) {
            if (e.status === 401) return;
            if (e.status === 404) {
                toast('That project is gone or never existed.', { kind: 'info' });
                drawer = null;
                handle.close(true);
                closeDrawerTo(fromList);
                return;
            }
            handle.setTitle('Project', '');
            handle.setContent(errorState({ err: e, what: 'This project', retry: () => load(key) }));
            return;
        }
        handle.setTitle(item.title, `${item.slug}, ${STATUS[item.status] || item.status}, ${item.published ? 'published' : 'private'}, revision ${item.rev}`);
        handle.setContent(content());
        handle.body.scrollTop = top;
        if (key) { const el = handle.body.querySelector(`[data-key="${key}"]`); if (el) el.focus(); }
    }

    // The switch. Unpublish: one call. Publish: the findings (if any) are confirmed first; the API checks again and may
    // answer 409 when the text changed since, which is confirmed the same way.
    async function setPublished(to) {
        if (form && form.dirty()) { toast('Save or discard your changes first: publishing reads the saved text.', { kind: 'info' }); return; }
        const send = (confirm) => ctx.api(`/projects/${encodeURIComponent(item.slug)}`, { method: 'PATCH', body: { published: to, ...(confirm ? { confirm: true } : {}) } });
        try {
            if (to === 1 && lint && lint.length) {
                if (!(await askLint(lint, 'Publish anyway'))) return;
                await send(true);
            } else {
                try { await send(false); } catch (e) {
                    if (to !== 1 || e.status !== 409 || e.code !== 'lint') throw e;
                    if (!(await askLint(e.data.findings, 'Publish anyway'))) { form = null; await changed('publish-switch'); return; }
                    await send(true);
                }
            }
        } catch (e) {
            if (e.status === 401) return;
            toast(e.message, { kind: 'bad' });
            return;
        }
        toast(to ? 'Published' : 'Unpublished', { kind: 'good' });
        form = null;
        await changed('publish-switch');
    }

    async function restore(rev) {
        const ok = await confirmDialog({
            title: `Restore revision ${rev}?`,
            body: `The fields of revision ${rev} become current, as a new revision. What you see now stays in the history. Whether it is published does not change.`,
            confirm: 'Restore',
        });
        if (!ok) return;
        try {
            let res;
            try {
                res = await ctx.api(`/projects/${encodeURIComponent(item.slug)}/restore`, { method: 'POST', body: { rev } });
            } catch (e) {
                if (e.status !== 409 || e.code !== 'lint') throw e;
                if (!(await askLint(e.data.findings, 'Restore anyway'))) return;
                res = await ctx.api(`/projects/${encodeURIComponent(item.slug)}/restore`, { method: 'POST', body: { rev, confirm: true } });
            }
            toast(res.status === 'unchanged' ? 'That revision is the same as the current one' : `Revision ${rev} restored`, { kind: res.status === 'unchanged' ? 'info' : 'good' });
            form = null;
            drawerTab = 'history';
            changed('tab:history');
        } catch (e) {
            toast(`Could not restore. ${e.message}`, { kind: 'bad' });
        }
    }

    async function compare(rev) {
        handle.setContent(h('p', { class: 'muted', text: 'Loading…' }));
        try {
            const older = await ctx.api(`/projects/${encodeURIComponent(item.slug)}?rev=${rev}`);
            const parts = diffLines(older, item);
            const n = parts.filter(([k]) => k !== 'same').length;
            const back = button({ text: 'Back to the project', variant: 'ghost', size: 'small', iconName: 'prev', 'data-key': 'compare-back', onClick: () => { form = null; drawerTab = 'history'; load('tab:history'); } });
            handle.setTitle(item.title, `Revision ${rev} and the current one`);
            handle.setContent(
                h('div', { class: 'compare-top' }, back, button({ text: `Restore revision ${rev}`, variant: 'quiet', size: 'small', onClick: () => restore(rev) })),
                h('p', { class: 'note', text: n ? `${plural(n, 'line')} differ. Lines only in revision ${rev} are struck through; lines added since are marked with a plus. Long text is compared by length and a checksum.` : 'Revision and current are the same.' }),
                h('div', { class: 'diff diff-plain' }, parts.map(([k, text]) => h('p', { class: k }, k === 'add' ? hidden('Added: ') : k === 'del' ? hidden('Removed: ') : null, text))));
            back.focus();
        } catch (e) {
            if (e.status !== 401) handle.setContent(errorState({ err: e, what: 'That revision', retry: () => compare(rev) }));
        }
    }

    async function deleteIt() {
        let pre;
        try { pre = await ctx.api(`/projects/${encodeURIComponent(item.slug)}/delete-preview`); } catch (e) { if (e.status !== 401) toast(`Could not check what a delete would take. ${e.message}`, { kind: 'bad' }); return; }
        const out = await deleteDialog({
            title: `Delete ${pre.label}?`,
            goes: [`The project ${pre.label}${pre.published ? ' (it is marked published)' : ''}`, plural(pre.counts.revisions, 'revision'), plural(pre.counts.links, 'link')],
            stays: ['Anything outside this hub: the repos, the files on your machines and the portfolio file itself'],
            run: (o) => ctx.api(`/projects/${encodeURIComponent(item.slug)}`, { method: 'DELETE', body: { confirm: true, backup: o.backup } }),
        });
        if (!out) return;
        toast(`Deleted ${out.label}`);
        form = null;
        drawer = null;
        handle.close(true);
        closeDrawerTo(fromList);
        ctx.rerender();
    }

    function historySection() {
        return h('div', { class: 'pj-panel', id: 'pj-panel-history', role: 'tabpanel', 'aria-labelledby': 'pj-tab-history', 'data-panel': 'history', hidden: true },
            h('section', { class: 'drawer-section', 'aria-labelledby': 'pj-history-title' },
                h('h3', { id: 'pj-history-title', text: `History, ${plural(item.history.length, 'revision')}` }),
                h('p', { class: 'note', text: 'Every change is kept. Restoring adds a new revision, so nothing is lost.' }),
                h('ol', { class: 'rev-list', reversed: true }, item.history.map((r) => h('li', { class: `rev${r.current ? ' current' : ''}`, 'data-rev': String(r.rev) },
                    h('div', { class: 'rev-main' },
                        h('p', { class: 'rev-title' }, `Revision ${r.rev}`, r.current ? h('span', { class: 'chip', text: 'Current' }) : null),
                        h('p', { class: 'rev-what', text: `${{ create: 'Created', edit: 'Edited', restore: 'Restored', publish: 'Publish changed', import: 'Imported' }[r.source] || cap(r.source)} by ${actorName(r.actor)}${r.note ? `: ${r.note}` : ''}` }),
                        h('p', { class: 'rev-when' }, h('time', { datetime: r.at, text: when(r.at) }), ` (${ago(r.at)})`)),
                    r.current ? null : h('div', { class: 'rev-actions' },
                        button({ text: 'Compare', variant: 'quiet', size: 'small', label: `Compare revision ${r.rev} with the current one`, onClick: () => compare(r.rev) }),
                        button({ text: 'Restore', variant: 'quiet', size: 'small', label: `Restore revision ${r.rev}`, onClick: () => restore(r.rev) })))))),
            h('dl', { class: 'facts' },
                fact('Added', when(item.created_at)),
                fact('Last changed', `${ago(item.updated_at)} by ${actorName(item.updated_by)}`),
                item.last_touched_at ? fact('Last touched', when(item.last_touched_at)) : null));
    }

    // What the hub last read from the project's Gitea repos. Refresh replaces this panel only (an open form keeps its edits).
    function activityPanel() {
        const panel = h('div', { class: 'pj-panel', id: 'pj-panel-activity', role: 'tabpanel', 'aria-labelledby': 'pj-tab-activity', 'data-panel': 'activity', hidden: true });
        const refresh = button({ text: 'Refresh', variant: 'quiet', size: 'small', iconName: 'retry', 'data-key': 'refresh-activity', onClick: async () => {
            refresh.disabled = true;
            try {
                const r = await ctx.api(`/projects/${encodeURIComponent(item.slug)}/refresh`, { method: 'POST', body: {} });
                item.activity = r.activity;
                item.last_touched_at = r.activity.last_touched_at;
                paint();
                const bad = r.repos.filter((x) => !x.ok).length;
                toast(!r.configured ? 'The hub has no Gitea token' : bad ? `Refreshed, ${plural(bad, 'repo')} could not be read` : 'Refreshed', { kind: !r.configured || bad ? 'info' : 'good' });
            } catch (e) {
                if (e.status !== 401) toast(`Could not refresh. ${e.message}`, { kind: 'bad' });
            } finally { refresh.disabled = false; }
        } });
        function repoBlock(r) {
            const listed = (item.repos || []).find((x) => x.host === 'gitea' && `${x.owner}/${x.name}`.toLowerCase() === r.full_name.toLowerCase());
            const c = r.last_commit;
            return h('section', { class: 'pj-repo', 'data-repo': r.full_name, 'aria-label': r.full_name },
                h('h4', {}, listed && listed.url ? h('a', { href: listed.url, target: '_blank', rel: 'noopener noreferrer', text: r.full_name }) : r.full_name),
                r.error ? h('p', { class: 'error pj-repo-error', role: 'status', 'data-key': 'repo-error' }, repoError(r.error), r.ok_at ? ` Showing what was read ${ago(r.ok_at)}.` : null) : null,
                !r.fetched_at ? h('p', { class: 'note', text: 'Not read yet. Use Refresh.' }) : null,
                r.ok_at ? h('dl', { class: 'facts' },
                    fact('Last commit', c && c.at ? `${ago(c.at)}${c.author ? ` by ${c.author}` : ''}` : 'No commits'),
                    fact('Commits, last 30 days', r.commit_count_30d == null ? 'Unknown' : String(r.commit_count_30d)),
                    fact('Open pull requests', r.open_prs == null ? 'Unknown' : String(r.open_prs)),
                    fact('Open issues', r.open_issues == null ? 'Unknown' : String(r.open_issues)),
                    fact('Default branch', r.default_branch || 'Unknown'),
                    fact('Latest tag', r.latest_tag ? `${r.latest_tag}${r.latest_release_at ? ` (released ${ago(r.latest_release_at)})` : ''}` : 'None'),
                    fact('Branches', r.branches && r.branches.length ? r.branches.slice(0, 8).join(', ') + (r.branches.length > 8 ? ` +${r.branches.length - 8}` : '') : 'None'),
                    fact('Read', ago(r.ok_at))) : null,
                r.recent_commits && r.recent_commits.length ? h('ol', { class: 'pj-commits', 'aria-label': `Recent commits in ${r.full_name}` }, r.recent_commits.map((k) => h('li', { 'data-key': 'commit' },
                    h('code', { text: k.sha }), ' ', h('span', { text: k.message || '(no message)' }),
                    h('span', { class: 'muted', text: ` ${k.author ? `${k.author}, ` : ''}${k.at ? ago(k.at) : ''}` })))) : null);
        }
        function paint() {
            const a = item.activity || { configured: false, repos: [] };
            panel.replaceChildren(h('section', { class: 'drawer-section', 'aria-labelledby': 'pj-activity-title' },
                h('div', { class: 'section-head' }, h('h3', { id: 'pj-activity-title', text: 'Gitea activity' }), a.configured && a.repos.length ? refresh : null),
                h('p', { class: 'note', text: 'Read from Gitea by the hub (read only). Private: it is not part of the public page.' }),
                !a.configured ? h('p', { class: 'note', 'data-key': 'activity-not-configured', text: NO_TOKEN }) : null,
                !a.repos.length ? h('p', { class: 'note', 'data-key': 'activity-no-repos', text: 'No Gitea repo is listed for this project. Add one under Where it lives (host Gitea, with its owner and name), or use Find Gitea repos on the Projects page.' }) : null,
                item.last_touched_at ? h('dl', { class: 'facts' }, fact('Last touched', `${when(item.last_touched_at)} (${ago(item.last_touched_at)})`)) : null,
                ...a.repos.map(repoBlock)));
        }
        paint();
        return panel;
    }

    function content() {
        form = projectForm(ctx, {
            item,
            lint,
            onDirty: () => paintDirty(),
            onPublish: setPublished,
            onSave: async (body) => {
                if (!Object.keys(body).length) { toast('Nothing changed', { kind: 'info' }); form.save.disabled = false; return; }
                let res;
                try {
                    res = await ctx.api(`/projects/${encodeURIComponent(item.slug)}`, { method: 'PATCH', body });
                } catch (e) {
                    if (e.status !== 409 || e.code !== 'lint') throw e;
                    if (!(await askLint(e.data.findings, 'Save anyway'))) { form.save.disabled = false; return; }
                    res = await ctx.api(`/projects/${encodeURIComponent(item.slug)}`, { method: 'PATCH', body: { ...body, confirm: true } });
                }
                toast(res.status === 'unchanged' ? 'Nothing changed' : 'Changes saved', { kind: res.status === 'unchanged' ? 'info' : 'good' });
                form = null;
                await changed('pj-save');
            },
        });
        const hist = historySection();
        const act = activityPanel();
        const panels = { ...form.panels, history: hist, activity: act };
        const tabEls = TABS.map(([id, label]) => h('button', {
            type: 'button', role: 'tab', class: 'vtab', id: `pj-tab-${id}`, 'data-key': `tab:${id}`, 'aria-controls': `pj-panel-${id}`, tabindex: '-1', 'aria-selected': 'false',
            onclick: () => show(id),
        }, h('span', { text: label }), id === 'history' ? h('span', { class: 'vcount', text: String(item.history.length) }) : null));
        const tabs = h('div', { class: 'vtabs pj-tabs', role: 'tablist', 'aria-label': 'Project sections' }, tabEls);
        tabs.addEventListener('keydown', (event) => {
            const i = tabEls.indexOf(document.activeElement);
            const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabEls.length - 1 }[event.key];
            if (i < 0 || j === undefined) return;
            event.preventDefault();
            const target = tabEls[(j + tabEls.length) % tabEls.length];
            target.focus();
            target.click();
        });
        function show(id) {
            drawerTab = id;
            TABS.forEach(([k], i) => {
                const on = k === id;
                tabEls[i].setAttribute('aria-selected', String(on));
                tabEls[i].tabIndex = on ? 0 : -1;
                panels[k].hidden = !on;
            });
            saveBtn.hidden = id === 'history' || id === 'activity';
        }
        form.el.addEventListener('opentab', (event) => show(event.detail));

        const saveBtn = form.save;
        const dirtyNote = h('span', { class: 'muted pj-dirty', 'aria-live': 'polite' });
        function paintDirty() { dirtyNote.textContent = form && form.dirty() ? 'Unsaved changes' : ''; }
        const del = button({ text: 'Delete permanently', variant: 'quiet-danger', iconName: 'trash', 'data-key': 'drawer-delete', onClick: deleteIt });
        form.el.append(hist, act, form.err, formActions(saveBtn, dirtyNote, del));
        show(TABS.some(([k]) => k === drawerTab) ? drawerTab : 'overview');
        return [tabs, form.el];
    }

    mark.handle = handle;
    load();
}

// Opens, keeps or closes the drawer so it matches the URL.
function syncDrawer(ctx) {
    const raw = ctx.route.parts[0];
    const slug = raw && /^[a-z0-9]+(-[a-z0-9]+)*$/i.test(raw) && raw.length <= 40 ? raw.toLowerCase() : null;
    if (raw && !slug) { navigate(href('projects'), { replace: true }); return; }
    if ((drawer ? drawer.slug : null) === slug) return;
    if (drawer) { const d = drawer; drawer = null; if (d.handle) d.handle.close(true); }
    if (!slug) return;
    // Claim the slug at once: a second render before the timer fires must not open a second drawer.
    const mark = { slug, handle: null, fromList: lastWasList };
    drawer = mark;
    drawerTab = 'overview';
    setTimeout(() => { if (drawer === mark) projectDrawer(ctx, slug, mark.fromList, mark); }, 0);
}

/* ---------- New project ---------- */

function closeSide(force = true) {
    if (side) { const s = side; side = null; s.close(force); }
}

function addProject(ctx) {
    if (side) return;
    const title = textInput('title', '', { maxlength: '120', placeholder: 'My new project' });
    const slugIn = textInput('slug', '', { maxlength: '40', placeholder: 'made from the title' });
    const kind = textInput('kind', '', { maxlength: '30', placeholder: 'research, product, tool…' });
    const status = h('select', { name: 'status', 'data-key': 'f-status' }, STATUSES.map(([k, label]) => h('option', { value: k, text: label })));
    status.value = 'idea';
    const next = textInput('next_step', '', { maxlength: '500' });
    const err = h('p', { class: 'error', role: 'alert' });
    const slugHelp = h('p', { class: 'help', 'data-key': 'slug-help', 'aria-live': 'polite' });
    const paintSlug = () => { slugHelp.textContent = `The address of the project in the hub: ${slugIn.value.trim() || slugify(title.value) || 'made from the title'}. It cannot be changed later.`; };
    title.addEventListener('input', paintSlug);
    slugIn.addEventListener('input', paintSlug);
    paintSlug();
    const save = button({ text: 'Add project', type: 'submit', 'data-key': 'pj-create' });
    const dirty = () => Boolean(title.value.trim() || slugIn.value.trim() || kind.value.trim() || next.value.trim());
    const form = h('form', {
        class: 'place-form pj-form', novalidate: true,
        onsubmit: async (event) => {
            event.preventDefault();
            err.replaceChildren();
            save.disabled = true;
            try {
                if (!title.value.trim()) throw fieldError('Give it a title.', 'title');
                const body = { title: title.value.trim(), status: status.value };
                if (slugIn.value.trim()) body.slug = slugIn.value.trim();
                if (kind.value.trim()) body.kind = kind.value.trim();
                if (next.value.trim()) body.next_step = next.value.trim();
                const res = await ctx.api('/projects', { method: 'POST', body });
                toast('Project added');
                side = null;
                handle.close(true);
                navigate(projectHref(res.slug));
            } catch (e) {
                err.textContent = e.message;
                const name = (e.data && e.data.field) || e.field || CODE_FIELD[e.code];
                const bad = name && form.querySelector(`[name="${name}"]`);
                if (bad) bad.focus();
                save.disabled = false;
            }
        },
    },
    h('fieldset', { class: 'flight-group' }, h('legend', { text: 'What' }), h('div', { class: 'group-grid' },
        h('div', { class: 'wide-field' }, field('Title', title)),
        h('div', { class: 'wide-field' }, field('Slug (optional)', slugIn), slugHelp),
        field('Status', status), field('Kind (optional)', kind),
        h('div', { class: 'wide-field' }, field('Next step (optional)', next)))),
    err,
    formActions(save, button({ text: 'Cancel', variant: 'quiet', onClick: () => handle.close() })));
    const handle = openDrawer({
        title: 'New project',
        subtitle: 'Start with the basics. Where it lives, notes and the public page come after.',
        content: form,
        beforeClose: async () => !dirty() || confirmDialog({ title: 'Discard this project?', body: 'Nothing has been saved yet.', confirm: 'Discard', danger: true }),
        onClose: () => { if (side === handle) side = null; },
        returnFocus: () => document.querySelector('[data-key="new-project"]') || document.querySelector('[data-key="empty-new"]'),
    });
    side = handle;
    title.focus();
}

/* ---------- the list ---------- */

function card(p) {
    const link = h('a', { class: 'row-link pj-title', href: projectHref(p.slug), 'data-key': `project:${p.slug}` }, p.title);
    const chips = [publishedChip(p), p.kind ? h('span', { class: 'chip kind-chip' }, h('span', { text: p.kind })) : null,
        p.date_text ? h('span', { class: 'muted pj-date', text: p.date_text }) : null,
        p.open_prs ? h('span', { class: 'chip pj-prs', 'data-key': 'open-prs', title: 'Open pull requests in its Gitea repos' }, h('span', { text: plural(p.open_prs, 'open PR') })) : null,
        p.last_touched_at ? h('span', { class: `muted pj-touched${isStale(p) ? ' is-stale' : ''}`, 'data-key': 'touched', title: when(p.last_touched_at), text: `Touched ${ago(p.last_touched_at)}` }) : null];
    const tech = (p.tech || []).slice(0, 4);
    return h('li', { class: `pj-card is-${p.status}`, 'data-slug': p.slug, onclick: (event) => { if (!event.target.closest('a, button')) link.click(); } },
        h('div', { class: 'pj-card-head' }, link, statusChip(p.status)),
        h('p', { class: 'pj-chips' }, chips),
        p.summary ? h('p', { class: 'pj-summary', text: p.summary }) : null,
        p.next_step ? h('p', { class: 'pj-next' }, h('strong', { text: 'Next: ' }), p.next_step) : null,
        tech.length || p.repo_count || p.location_count ? h('p', { class: 'pj-meta muted' },
            tech.length ? tech.join(', ') + ((p.tech || []).length > tech.length ? ` +${(p.tech || []).length - tech.length}` : '') : null,
            tech.length && (p.repo_count || p.location_count) ? ' · ' : null,
            p.repo_count ? plural(p.repo_count, 'repo') : null, p.repo_count && p.location_count ? ', ' : null, p.location_count ? plural(p.location_count, 'location') : null) : null);
}

function filterBar(f, all, base) {
    const query = (patch) => ({ status: f.status, vis: f.vis, act: f.act, q: f.q, ...patch });
    const n = (pred) => all.filter(pred).length;
    const statusItems = [{ id: '', label: `All, ${all.length}`, href: href('projects', [], query({ status: '' })) },
        ...STATUSES.map(([k, label]) => ({ id: k, label: `${label}, ${n((p) => p.status === k)}`, href: href('projects', [], query({ status: k })) }))];
    const visItems = [{ id: '', label: 'Any visibility', href: href('projects', [], query({ vis: '' })) },
        ...VIS.map(([k, label]) => ({ id: k, label: `${label}, ${n((p) => (k === 'published') === Boolean(p.published))}`, href: href('projects', [], query({ vis: k })) }))];
    const actItems = [{ id: '', label: 'Any activity', href: href('projects', [], query({ act: '' })) },
        { id: 'recent', label: `Recently touched, ${n((p) => p.last_touched_at)}`, href: href('projects', [], query({ act: 'recent' })) },
        { id: 'stale', label: `Stale ${STALE_DAYS}+ days, ${n(isStale)}`, href: href('projects', [], query({ act: 'stale' })) }];
    const search = h('input', { type: 'search', name: 'q', value: f.q, placeholder: 'Search projects', 'aria-label': 'Search projects by title, summary, kind, next step or notes', 'data-key': 'p-search', enterkeyhint: 'search' });
    const searchForm = h('form', { class: 'search-form', role: 'search', onsubmit: (event) => { event.preventDefault(); navigate(href('projects', [], query({ q: search.value.trim() }))); } },
        icon('search', 'search-icon'), search,
        f.q ? h('a', { class: 'btn ghost small', href: href('projects', [], query({ q: '' })), text: 'Clear' }) : null);
    return h('div', { class: 'toolbar filter-bar' },
        h('div', { class: 'filters' }, chipNav({ label: 'Filter by status', items: statusItems, current: f.status }), chipNav({ label: 'Filter by visibility', items: visItems, current: f.vis }), chipNav({ label: 'Filter by activity', items: actItems, current: f.act })),
        searchForm);
}

// Gitea repos no project lists yet, each with the projects its name looks like. Linking adds the repo to that project's repos
// (host Gitea, owner, name); nothing links by itself and nothing is written to Gitea.
function findRepos(ctx) {
    if (side) return;
    const body = h('div', {}, h('p', { class: 'muted', text: 'Asking Gitea…' }));
    const handle = openDrawer({
        title: 'Find Gitea repos', subtitle: 'Repos that no project lists yet', content: body, wide: true,
        onClose: () => { if (side === handle) side = null; },
        returnFocus: () => document.querySelector('[data-key="find-repos"]'),
    });
    side = handle;

    async function link(r, sug, btn) {
        btn.disabled = true;
        try {
            const cur = await ctx.api(`/projects/${encodeURIComponent(sug.slug)}`);
            const repos = (cur.repos || []).map(({ url, host, owner, name, role }) => ({ url, host, owner, name, role }));
            repos.push({ url: r.url || `${r.owner}/${r.name}`, host: 'gitea', owner: r.owner, name: r.name });
            await ctx.api(`/projects/${encodeURIComponent(sug.slug)}`, { method: 'PATCH', body: { repos } });
            toast(`${r.full_name} linked to ${sug.title}`, { kind: 'good' });
            const row = btn.closest('li');
            if (row) { row.dataset.linked = 'true'; row.replaceChildren(h('span', { class: 'muted', text: `${r.full_name} linked to ${sug.title}.` })); }
            ctx.rerender();
        } catch (e) {
            btn.disabled = false;
            if (e.status !== 401) toast(`Could not link. ${e.message}`, { kind: 'bad' });
        }
    }

    function paint(res) {
        if (!res.configured) return [h('p', { class: 'note', 'data-key': 'finder-not-configured', text: NO_TOKEN })];
        if (!res.ok) return [h('p', { class: 'error', role: 'status', 'data-key': 'finder-error', text: repoError(res.error) })];
        if (!res.repos.length) return [h('p', { class: 'note', 'data-key': 'finder-empty', text: `Every one of the ${plural(res.total, 'repo')} Gitea shows is already listed by a project.` })];
        return [
            h('p', { class: 'note', text: `${res.unlinked} of ${plural(res.total, 'repo')} not listed by any project. A proposal is only a guess from the names.` }),
            h('ul', { class: 'pj-finder' }, res.repos.map((r) => h('li', { 'data-repo': r.full_name },
                h('p', {}, h('strong', { text: r.full_name }), r.archived ? h('span', { class: 'chip', text: 'Archived' }) : null,
                    r.updated_at ? h('span', { class: 'muted', text: ` updated ${ago(r.updated_at)}` }) : null),
                r.description ? h('p', { class: 'muted', text: r.description }) : null,
                r.suggestions.length ? h('p', { class: 'pj-sugg' }, r.suggestions.map((sug) => {
                    const b = button({ text: `Link to ${sug.title}`, variant: 'quiet', size: 'small', 'data-key': `link:${r.full_name}:${sug.slug}`, label: `Link ${r.full_name} to ${sug.title}` });
                    b.addEventListener('click', () => link(r, sug, b));
                    return b;
                })) : h('p', { class: 'muted', text: 'No project looks like it. Add the repo to a project under Where it lives.' })))),
        ];
    }
    ctx.api('/projects/suggest-repos', { method: 'POST', body: {} }).then(
        (res) => body.replaceChildren(...paint(res)),
        (e) => body.replaceChildren(h('p', { class: 'error', role: 'status', text: e.message })));
}

async function refreshAll(ctx, btn) {
    btn.disabled = true;
    try {
        const r = await ctx.api('/projects/refresh-all', { method: 'POST', body: {} });
        if (!r.configured) toast('The hub has no Gitea token (GITEA_ACCESS_TOKEN)', { kind: 'info' });
        else toast(r.failed ? `Refreshed ${plural(r.projects, 'project')}, ${plural(r.failed, 'repo')} could not be read` : `Refreshed ${plural(r.projects, 'project')}`, { kind: r.failed ? 'info' : 'good' });
        ctx.rerender();
    } catch (e) {
        if (e.status !== 401) toast(`Could not refresh. ${e.message}`, { kind: 'bad' });
    } finally { btn.disabled = false; }
}

function listView(ctx, data, extra) {
    const q = ctx.route.query;
    const f = { status: STATUS[q.get('status')] ? q.get('status') : '', vis: VIS.some(([k]) => k === q.get('vis')) ? q.get('vis') : '', act: ACT.some(([k]) => k === q.get('act')) ? q.get('act') : '', q: (q.get('q') || '').trim().slice(0, 80) };
    const all = data.projects;
    const needle = f.q.toLowerCase();
    // The API searches the notes as well; the list rows carry no notes, so this search covers what a row shows (the server-side search is used when words are typed).
    const matches = extra.matched;
    const shown = all.filter((p) => (!f.status || p.status === f.status)
        && (!f.vis || (f.vis === 'published') === Boolean(p.published))
        && (f.act !== 'recent' || p.last_touched_at) && (f.act !== 'stale' || isStale(p))
        && (!needle || (matches ? matches.has(p.slug) : [p.title, p.slug, p.summary, p.kind, p.next_step].some((t) => t && String(t).toLowerCase().includes(needle)))));
    const filtered = Boolean(f.status || f.vis || f.act || f.q);

    const addButton = button({ text: 'New project', size: 'small', iconName: 'plus', 'data-key': 'empty-new', onClick: () => addProject(ctx) });
    let body;
    if (!all.length) {
        body = emptyState({ title: 'No projects yet.', text: 'Add one, or have the portfolio file imported from the hub (it files each portfolio project here).', iconName: 'projects', action: addButton });
    } else if (!shown.length) {
        body = emptyState({ title: 'No project matches.', text: 'Try other words or clear a filter.', iconName: 'search', action: h('a', { class: 'btn quiet small', href: href('projects'), text: 'Show every project' }) });
    } else {
        const groups = STATUSES.filter(([k]) => shown.some((p) => p.status === k));
        // Recently touched is one flat list, newest first; stale keeps the groups (they are all active), stalest first.
        if (f.act === 'recent') {
            const rows = [...shown].sort((a, b) => Date.parse(b.last_touched_at) - Date.parse(a.last_touched_at));
            body = h('section', { class: 'pj-group', 'data-status': 'recent', 'aria-labelledby': 'pj-g-recent' },
                h('h2', { id: 'pj-g-recent', class: 'section-title', text: `Recently touched, ${rows.length}` }), h('ul', { class: 'pj-grid' }, rows.map(card)));
        } else body = groups.map(([k, label]) => {
            const rows = shown.filter((p) => p.status === k);
            if (f.act === 'stale') rows.sort((a, b) => Date.parse(a.last_touched_at) - Date.parse(b.last_touched_at));
            return h('section', { class: 'pj-group', 'data-status': k, 'aria-labelledby': `pj-g-${k}` },
                h('h2', { id: `pj-g-${k}`, class: 'section-title', text: `${label}, ${rows.length}` }),
                h('ul', { class: 'pj-grid' }, rows.map(card)));
        });
    }
    return h('div', { class: 'projects-list' },
        all.length ? filterBar(f, all) : null,
        all.length ? h('p', { class: 'note', 'aria-live': 'polite', 'data-key': 'p-count', text: `${filtered ? `${shown.length} of ` : ''}${plural(all.length, 'project')}${data.total > all.length ? `, the first ${all.length} of ${data.total.toLocaleString()}` : ''}` }) : null,
        body);
}

export async function render(ctx) {
    const idRaw = ctx.route.parts[0];
    const q = ctx.route.query;
    const data = await ctx.api('/projects?limit=200');
    // Words typed in the search also look in the notes and the next step on the server, so a project is found by what is written in it.
    const words = (q.get('q') || '').trim().slice(0, 80);
    let matched = null;
    if (words) {
        try { matched = new Set((await ctx.api(`/projects?limit=200&q=${encodeURIComponent(words)}`)).projects.map((p) => p.slug)); } catch (e) { matched = null; }
    }

    syncDrawer(ctx);
    lastWasList = !idRaw;
    ctx.onCleanup(() => {
        if (drawer && parse().name !== 'projects') { const d = drawer; drawer = null; if (d.handle) d.handle.close(true); }
        if (side && parse().name !== 'projects') closeSide();
    });
    if (q.get('new') === '1' && !idRaw) {
        navigate(href('projects'), { replace: true });
        setTimeout(() => addProject(ctx), 0);
    }
    if (focusAfter) {
        const key = focusAfter;
        focusAfter = null;
        setTimeout(() => { const el = document.querySelector(`[data-key="${key}"]`); if (el) el.focus(); }, 0);
    }

    const published = data.projects.filter((p) => p.published).length;
    const add = button({ text: 'New project', iconName: 'plus', 'data-key': 'new-project', onClick: () => addProject(ctx) });
    const find = button({ text: 'Find Gitea repos', variant: 'quiet', iconName: 'search', 'data-key': 'find-repos', onClick: () => findRepos(ctx) });
    const all = button({ text: 'Refresh Gitea', variant: 'quiet', iconName: 'retry', 'data-key': 'refresh-all', onClick: (event) => refreshAll(ctx, event.currentTarget) });
    return h('div', { class: 'view projects' },
        pageHeader({
            lede: `Every project in one place: where the code lives, how to run it, where it runs, what is next. ${plural(data.total, 'project')}, ${published} marked published. Agents can read all of it and edit the private parts; publishing stays with you.`,
            actions: [find, all, add],
        }),
        listView(ctx, data, { matched }));
}
