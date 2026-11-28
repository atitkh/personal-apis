// Shared pieces of the Projects pages (the board in projectsBoard.js, one project's page in projectsPage.js): the vocabulary,
// chips, the health checklist, the editors (lists of small records with the machine picker, markdown with a live preview),
// the save bar (unsaved / saved state), the commit sparkline and the revision compare. Server text only ever goes in as text.
import { tsDot, tsWords } from './tailscaleUi.js';
import { h, svg, button, plural, ago, confirmDialog } from '../ui.js';
import { href } from '../router.js';
import { render as renderMarkdown } from '../markdown.js';

export const STATUSES = [['active', 'Active'], ['paused', 'Paused'], ['idea', 'Idea'], ['shipped', 'Shipped'], ['archived', 'Archived']];
export const STATUS = Object.fromEntries(STATUSES);
export const VIS = [['published', 'Published'], ['private', 'Private']];
export const HOSTS = [['gitea', 'Gitea'], ['github', 'GitHub'], ['other', 'Other']];
export const TEXTS = ['title', 'summary', 'page_md', 'date_text', 'image', 'video', 'doi', 'next_step', 'started_on', 'discord_thread_id', 'card_path',
    'vault_ref', 'stack_notes', 'gotchas', 'notes_md'];
export const LINES = ['tech', 'links', 'collaborators'];
// The facets a project can mark as not applying (migration 029): value, short label, the sentence on the toggle.
export const NA_FACETS = [['no_repo', 'No repo', 'This project has no repo (no git)'], ['no_location', 'No local copy', 'This project has no local copy or code folder'], ['not_deployed', 'Not deployed', 'This project is not deployed: nothing runs anywhere']];
export const naHas = (item, key) => Array.isArray(item && item.na) && item.na.includes(key);
export const LISTS = ['repos', 'locations', 'deployments', 'commands'];
const LONG = new Set(['page_md', 'notes_md']); // sent as typed, never trimmed

// The API names a problem by field (or by code): this is the tab that holds the input.
export const TAB_OF = {
    brief: 'overview', status: 'overview', na: 'overview', categories: 'overview', next_step: 'overview', started_on: 'overview', collaborators: 'overview', discord_thread_id: 'overview', card_path: 'overview', vault_ref: 'overview',
    repos: 'where', locations: 'where', deployments: 'where', commands: 'where',
    stack_notes: 'notes', gotchas: 'notes', notes_md: 'notes',
    title: 'public', summary: 'public', page_md: 'public', tech: 'public', date_text: 'public', date_sort: 'public', image: 'public', video: 'public', links: 'public', doi: 'public', extras: 'public',
};
export const CODE_FIELD = { bad_title: 'title', bad_status: 'status', unknown_category: 'categories', na_conflict: 'na', bad_na: 'na', bad_date: 'started_on', bad_slug: 'slug', bad_discord: 'discord_thread_id', bad_path: 'card_path',
    secret_like: 'vault_ref', bad_repo: 'repos', bad_location: 'locations', bad_deployment: 'deployments', bad_command: 'commands', unknown_host: 'locations' };
export const FIELD_LABEL = { title: 'Title', summary: 'Summary', page_md: 'Page text', tech: 'Tech', categories: 'Categories', date_text: 'Date', image: 'Image', video: 'Video', links: 'Links', doi: 'DOI', extras: 'Extras' };
export const SECRET_HELP = 'The name of the vault item only, like "DataEcho server". Never a password, a number or a key: text that looks like one is refused.';

export const STALE_DAYS = 21;
export const DAY_MS = 86400000;
export const isStale = (p) => p.status === 'active' && Boolean(p.last_touched_at) && Date.now() - Date.parse(p.last_touched_at) >= STALE_DAYS * DAY_MS;

export const REPO_ERRORS = {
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
export const repoError = (code) => REPO_ERRORS[code] || `Gitea answered with an error (${code}).`;
export const NO_TOKEN = 'The hub has no Gitea access token: set the environment variable GITEA_ACCESS_TOKEN on the hub and restart it. Until then nothing is read from Gitea.';

export const projectHref = (slug, tab) => href('projects', [slug], tab && tab !== 'overview' ? { tab } : null);
export const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
export const fieldError = (message, name) => Object.assign(new Error(message), { field: name });
export const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
export const slugify = (title) => String(title || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
export const toLines = (v) => (Array.isArray(v) ? v.join('\n') : '');
export const fromLines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
export const crlf = (s) => String(s == null ? '' : s).replace(/\r\n?/g, '\n');

/* ---------- chips ---------- */

// Status is a small dot and the word (never a pill); published state and machines are plain text. Colour only where it means something:
// the dot of a status, and the warning text of a machine the registry does not know.
export const statusDot = (status) => h('span', { class: `pj-dot is-${status}`, 'aria-hidden': 'true' });
export const statusChip = (status) => h('span', { class: `pj-status is-${status}` }, statusDot(status), h('span', { text: STATUS[status] || status }));
export const publishedChip = (p) => h('span', { class: `pj-pub${p.published ? ' is-published' : ''}`, text: p.published ? 'Published' : 'Private' });

// A machine a project uses, as text; one the registry does not know (legacy free text) is drawn as a warning.
export function machineChip(m, { link = false } = {}) {
    // A device the Tailscale sync knows carries a small dot (green online, grey offline, hollow unknown) and its last seen in the tooltip.
    const online = m.online !== undefined ? m.online : m.host_online;
    const seen = m.last_seen !== undefined ? m.last_seen : m.host_last_seen;
    const known = !m.unlinked && online !== undefined;
    const el = h('span', {
        class: `pj-machine${m.unlinked ? ' is-unlinked' : ''}`, 'data-key': m.unlinked ? 'machine-unlinked' : 'machine',
        title: m.unlinked ? `"${m.host}" is not a registered machine. Link it on the Where it lives tab.` : `${cap(m.kind || m.host_kind || 'device')}: ${m.host}${known ? ` (${tsWords(online, seen)})` : ''}`,
    }, known ? tsDot(online, seen) : null, m.host);
    return link ? h('a', { class: 'pj-machine-link', href: link }, el) : el;
}

/* ---------- health ---------- */

// What is missing from a project, as a checklist. `na` items do not count: a next step on a shipped project, a public page on a private one,
// and the facets the project says do not apply (f.na: no_repo, no_location). `why` says which kind of not-applicable it is.
// f: { repos, locations, unlinked, next_step, status, published, has_page, na }
export function healthOf(f) {
    const active = f.status === 'active' || f.status === 'paused' || f.status === 'idea';
    const na = Array.isArray(f.na) ? f.na : [];
    const noRepo = na.includes('no_repo');
    const noLoc = na.includes('no_location');
    return [
        { id: 'repo', label: 'Has a repo', ok: f.repos > 0 || noRepo, na: noRepo, why: noRepo ? 'no repo by design' : '', tab: 'where', fix: 'Add the repo under Where it lives, or mark the project as having no repo on the Overview.' },
        { id: 'location', label: 'Has a location', ok: f.locations > 0 || noLoc, na: noLoc, why: noLoc ? 'no local copy by design' : '', tab: 'where', fix: 'Say where the code sits on a machine, or mark the project as having no local copy on the Overview.' },
        { id: 'hosts', label: 'Machines are in the registry', ok: (f.locations > 0 || noLoc) && f.unlinked === 0, na: noLoc && f.unlinked === 0, why: noLoc ? 'no local copy by design' : '', tab: 'where', fix: f.unlinked ? `${plural(f.unlinked, 'machine')} to link to the registry.` : 'Pick the machine for a location.' },
        { id: 'next', label: 'Has a next step', ok: Boolean(f.next_step), na: !active, why: 'not needed', tab: 'overview', fix: 'Write the one thing to do next.' },
        { id: 'page', label: 'Public page present', ok: Boolean(f.has_page), na: !f.published, why: 'not needed', tab: 'public', fix: 'A published project with no page text shows only its summary.' },
    ];
}
// "Mark N/A" on the Health rows of the repo and the location: only these two facets, only while the facet holds no data (the server
// refuses with na_conflict otherwise). naPatch is the PATCH body the Key facts form would send: the existing na values plus the facet.
const NA_MARKABLE = { repo: ['no_repo', 'repos'], location: ['no_location', 'locations'] };
export const markableFacet = (item, checkId) => {
    const m = NA_MARKABLE[checkId];
    return m && !(Array.isArray(item[m[1]]) && item[m[1]].length) && !naHas(item, m[0]) ? m[0] : null;
};
export const naPatch = (item, facet) => ({ na: [...new Set([...(Array.isArray(item.na) ? item.na : []), facet])] });
export const healthScore = (items) => { const live = items.filter((i) => !i.na); return { ok: live.filter((i) => i.ok).length, of: live.length }; };

/* ---------- lint ---------- */

export function findingsList(findings) {
    return h('ul', { class: 'pj-findings', 'data-key': 'lint-findings' }, findings.map((x) => h('li', { 'data-key': 'lint-finding' },
        h('strong', { text: x.label || x.kind }), h('span', { text: ` in ${FIELD_LABEL[x.field] || x.field}: ` }), h('code', { text: x.excerpt }))));
}

// Resolves true when the admin goes ahead despite the findings.
export const askLint = (findings, confirm) => confirmDialog({
    title: 'The public text gives away private details',
    body: ['These would be visible on the public site:', findingsList(findings), 'Go ahead only if each of them is meant to be public.'],
    confirm, danger: true,
});

/* ---------- form fields ---------- */

let fieldId = 0;
export const nextFieldId = () => `pf-${++fieldId}`;

export function field(label, input, help) {
    const id = input.id || nextFieldId();
    input.id = id;
    const helpId = help ? `${id}-help` : null;
    if (helpId) input.setAttribute('aria-describedby', helpId);
    return h('div', { class: 'field' }, h('label', { for: id, text: label }), input, help ? h('p', { class: 'help', id: helpId, text: help }) : null);
}
// A group of checkboxes (categories, the N/A facets). options: [{ value, label, help? }]; selected: values. get() answers the picked values in
// option order and canon() their JSON, so formState compares it with baseCanon like a list editor.
export function choiceGroup({ name, legend, options, selected = [], hint, key }) {
    const set = new Set(selected);
    const known = new Set(options.map((o) => o.value));
    const all = [...options, ...selected.filter((v) => !known.has(v)).map((v) => ({ value: v, label: v, stale: true }))];
    const boxes = all.map((o) => {
        const box = h('input', { type: 'checkbox', name, value: o.value, 'data-key': `${key || name}:${o.value}` });
        box.checked = set.has(o.value);
        if (o.disabled && !box.checked) box.disabled = true;
        return { o, box, label: h('label', { class: `pj-choice${o.stale ? ' is-stale' : ''}` }, box, h('span', { class: 'pj-choice-text' }, h('span', { text: o.label }), o.help ? h('span', { class: 'muted pj-choice-help', text: o.help }) : null)) };
    });
    const el = h('fieldset', { class: 'pj-choices', 'data-key': `choices:${key || name}` }, h('legend', { text: legend }), hint ? h('p', { class: 'help', text: hint }) : null, h('div', { class: 'pj-choice-list' }, boxes.map((b) => b.label)));
    const get = () => boxes.filter((b) => b.box.checked).map((b) => b.o.value);
    el.get = get;
    el.canon = () => JSON.stringify(get());
    el.baseCanon = JSON.stringify(all.map((o) => o.value).filter((v) => set.has(v)));
    return el;
}
export const textInput = (name, value, attrs = {}) => h('input', { type: 'text', name, autocomplete: 'off', spellcheck: 'false', value: value == null ? '' : String(value), 'data-key': `f-${name}`, ...attrs });
export function area(name, value, rows, attrs = {}) {
    const el = h('textarea', { name, rows: String(rows), class: 'plain', spellcheck: 'false', 'data-key': `f-${name}`, ...attrs });
    el.value = value == null ? '' : String(value);
    return el;
}

// Tracks which of a panel's fields differ from what was loaded. The caller fills `f` (name -> input, or list editor for LISTS);
// changes() is the body of a PATCH with only what changed. Lists are compared as the records they would send.
export function formState(item, { texts = [], lines = [], lists = [] }) {
    const f = {};
    const was = {
        ...Object.fromEntries(texts.map((k) => [k, crlf(item[k])])),
        ...Object.fromEntries(lines.map((k) => [k, JSON.stringify((item[k] || []).map((x) => String(x).trim()).filter(Boolean))])),
    };
    const changes = () => {
        const body = {};
        for (const k of texts) {
            const cur = crlf(f[k].value);
            if (cur !== was[k]) body[k] = cur.trim() === '' ? null : (LONG.has(k) ? cur : cur.trim());
        }
        for (const k of lines) { const v = JSON.stringify(fromLines(crlf(f[k].value))); if (v !== was[k]) body[k] = fromLines(crlf(f[k].value)); }
        for (const k of lists) if (f[k].canon() !== f[k].baseCanon) body[k] = f[k].get();
        return body;
    };
    return { f, changes, dirty: () => Object.keys(changes()).length > 0 };
}

// The bar under a panel's form: Save (enabled only while something changed), the state in words, the last error.
// state: Unsaved changes | Saved at 14:02 | nothing.
export function saveBar({ label = 'Save changes', key, extra = [] }) {
    const err = h('p', { class: 'error pj-bar-error', role: 'alert', 'data-key': `${key}-error` });
    const state = h('span', { class: 'pj-state muted', 'aria-live': 'polite', 'data-key': `${key}-state` });
    const btn = button({ text: label, type: 'submit', 'data-key': key, disabled: true });
    const bar = {
        el: h('div', { class: 'pj-savebar' }, h('div', { class: 'pj-savebar-row' }, btn, state, ...extra), err),
        btn, err,
        setDirty(on) {
            btn.disabled = !on;
            bar.dirty = on;
            if (on) { state.textContent = 'Unsaved changes'; state.classList.add('is-dirty'); } else if (state.classList.contains('is-dirty')) { state.textContent = ''; state.classList.remove('is-dirty'); }
        },
        saved() { bar.setDirty(false); state.classList.remove('is-dirty'); state.textContent = `Saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`; err.textContent = ''; },
        fail(msg) { err.textContent = msg; },
        busy(on) { btn.disabled = on || !bar.dirty; btn.setAttribute('aria-busy', String(on)); },
        dirty: false,
    };
    return bar;
}

/* ---------- a list of small records (repos, locations, deployments, commands) ---------- */

// The machine named by `text` among the registry (exact, any case, name or alias; else one that contains or is contained). For "Link to".
export function matchLegacy(reg, text) {
    const n = String(text || '').trim().toLowerCase();
    if (!n) return null;
    const exact = reg.find((m) => m.name.toLowerCase() === n || (m.aliases || []).some((a) => a.toLowerCase() === n));
    if (exact) return exact;
    return reg.find((m) => n.length >= 3 && (m.name.toLowerCase().includes(n) || (n.includes(m.name.toLowerCase()) && m.name.length >= 3))) || null;
}

// cols: [{ key, label, options?, machine?, wide?, placeholder?, attrs? }]. A `machine` column is a picker over the registry (`reg`: device and
// network entities); a stored host the registry does not know stays selectable as "not registered" and says so with a Link to <machine> action.
// get() gives the records with blank rows dropped and blank keys left out; canon() is what is compared to see whether anything changed.
export function listEditor({ name, label, hint, cols, items, addText, max, keep, onChange, reg = [] }) {
    const rows = [];
    const list = h('div', { class: 'pj-rows', 'data-key': `rows:${name}` });
    const none = h('p', { class: 'muted pj-none', text: 'None yet.' });
    const canonOf = (arr) => arr.map((it) => cols.map((c) => String(it[c.key] == null ? '' : it[c.key]).trim())).filter((r) => r.some((v, i) => v && !cols[i].options));
    const paint = () => { none.hidden = rows.length > 0; add.disabled = rows.length >= max; };

    function machineSelect(id, item) {
        const el = h('select', { name: `${name}-host`, id, 'data-key': `f-${name}-host` }, h('option', { value: '', text: 'Choose a machine…' }));
        const groups = [['device', 'Devices'], ['network', 'Networks']];
        for (const [kind, text] of groups) {
            const ms = reg.filter((m) => m.kind === kind);
            if (ms.length) el.append(h('optgroup', { label: text }, ms.map((m) => h('option', { value: m.name, text: m.online === undefined ? m.name : `${m.name} ${m.online === true ? '(online)' : m.online === false ? '(offline)' : ''}`.trim(), title: [(m.aliases || []).length ? `Also: ${m.aliases.join(', ')}` : '', m.online === undefined ? '' : tsWords(m.online, m.last_seen)].filter(Boolean).join('. ') || null }))));
        }
        const cur = item.host == null ? '' : String(item.host);
        const known = cur && reg.some((m) => m.name.toLowerCase() === cur.toLowerCase());
        if (cur && !known) el.append(h('option', { value: cur, text: `${cur} (not registered)` }));
        el.value = known ? reg.find((m) => m.name.toLowerCase() === cur.toLowerCase()).name : cur;
        return { el, legacy: cur && !known ? cur : null };
    }

    function addRow(item) {
        const inputs = {};
        let legacy = null;
        const cells = cols.map((c) => {
            const id = nextFieldId();
            let el;
            if (c.machine) {
                const m = machineSelect(id, item);
                el = m.el; legacy = m.legacy;
            } else if (c.options) {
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
            text: 'Remove', variant: 'quiet-danger', size: 'small', label: `Remove this ${label.toLowerCase()} entry`,
            onClick: () => { rows.splice(rows.indexOf(rec), 1); rec.el.remove(); paint(); onChange(); add.focus(); },
        });
        const notice = h('div', { class: 'pj-legacy', 'data-key': 'legacy-host', hidden: !legacy, role: 'status' });
        if (legacy) {
            const sel = inputs.host;
            const near = matchLegacy(reg, legacy);
            notice.append(h('p', {}, h('strong', { text: `"${legacy}" is not a registered machine. ` }),
                reg.length ? 'Pick the machine it means, or add it in Entities (kind device or network) first.' : 'There are no devices or networks yet: add the machine in Entities (kind device or network) first.'),
            near ? button({ text: `Link to ${near.name}`, variant: 'quiet', size: 'small', 'data-key': `link-machine:${near.name}`, onClick: () => { sel.value = near.name; notice.hidden = true; onChange(); } }) : null,
            h('a', { class: 'btn quiet small', href: href('entities'), text: 'Open Entities' }));
            sel.addEventListener('change', () => { notice.hidden = sel.value !== legacy; });
        }
        rec.el = h('div', { class: `pj-row${legacy ? ' has-legacy' : ''}`, role: 'group', 'aria-label': `${label} ${rows.length + 1}` },
            h('div', { class: 'pj-row-grid' }, cells), h('div', { class: 'pj-row-side' }, remove), notice);
        rows.push(rec);
        list.append(rec.el);
        paint();
        return rec;
    }

    const add = button({
        text: addText, variant: 'quiet', size: 'small', 'data-key': `add:${name}`,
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
        el: h('fieldset', { class: 'pj-group', 'data-key': `group:${name}` }, h('legend', { text: label }),
            hint ? h('p', { class: 'help', text: hint }) : null, none, list, h('div', { class: 'pj-add' }, add)),
        get,
        canon: () => JSON.stringify(canonOf(get())),
        baseCanon: JSON.stringify(canonOf(items)),
        firstLegacy: () => { const r = rows.find((x) => x.el.classList.contains('has-legacy') && !x.el.querySelector('[data-key="legacy-host"]').hidden); return r ? r.inputs.host : null; },
    };
}

/* ---------- the markdown editor (page text, notes): write on the left, the rendered text on the right ---------- */

export function mdEditor({ name, label, value, rows, help, onChange }) {
    const ta = area(name, value, rows, { class: 'plain pj-md', 'aria-label': label });
    const preview = h('div', { class: 'pj-preview', 'data-key': `preview:${name}`, tabindex: '0', role: 'region', 'aria-label': `${label}, preview` });
    const paintPreview = () => preview.replaceChildren(ta.value.trim() ? renderMarkdown(ta.value) : h('p', { class: 'muted', text: 'Nothing to preview yet.' }));
    const count = h('span', { class: 'muted pj-count', 'aria-live': 'off' });
    const paintCount = () => { count.textContent = ta.value ? `${ta.value.length.toLocaleString()} characters` : 'Empty'; };
    let timer = null;
    ta.addEventListener('input', () => {
        paintCount();
        clearTimeout(timer);
        timer = setTimeout(paintPreview, 120);
        if (onChange) onChange();
    });
    paintCount();
    paintPreview();
    const id = nextFieldId();
    ta.id = id;
    return {
        ta,
        el: h('div', { class: 'field pj-mdfield' },
            h('div', { class: 'pj-mdbar' }, h('label', { for: id, text: label }), h('span', { class: 'muted', text: 'Live preview' }), count),
            h('div', { class: 'pj-md-split' }, ta, preview), help ? h('p', { class: 'help', text: help }) : null),
    };
}

/* ---------- Gitea activity: a 30 day commit strip ---------- */

const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Commits per local day for the last `n` days, oldest first, counted from the commit dates the hub stored (the newest few per repo).
export function dayCounts(commits, n = 30, now = new Date()) {
    const days = [];
    for (let i = n - 1; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i); days.push({ key: dayKey(d), date: d, n: 0 }); }
    const at = new Map(days.map((d) => [d.key, d]));
    for (const c of commits) { const t = c && c.at ? new Date(c.at) : null; if (t && !Number.isNaN(t.getTime())) { const d = at.get(dayKey(t)); if (d) d.n++; } }
    return days;
}

// A bar chart only earns its place with enough data: 10 or more commits on 5 or more different days. Less is said in words (commitLine).
export function chartWorthy(commits, now = new Date()) {
    const days = dayCounts(commits, 30, now);
    return days.reduce((s, d) => s + d.n, 0) >= 10 && days.filter((d) => d.n).length >= 5;
}

// 'Nov 24', with the year when it is not this one.
export function shortDate(iso, now = new Date()) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString([], d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
}

// The plain sentence that stands in for a chart: '12 commits in 30 days, last on Nov 24'.
export function commitLine(count, lastAt) {
    const last = lastAt ? shortDate(lastAt) : '';
    if (!count) return last ? `No commits in 30 days, last on ${last}` : 'No commits in 30 days';
    return `${count === 1 ? '1 commit' : `${count} commits`} in 30 days${last ? `, last on ${last}` : ''}`;
}

// A small bar chart as SVG (classes only, no inline style). days: [{ date, n }]. The label says it in words for a screen reader.
export function sparkline(days, { label, w = 300, hgt = 44 } = {}) {
    const max = Math.max(1, ...days.map((d) => d.n));
    const step = w / days.length;
    const bars = days.map((d, i) => {
        const bh = d.n ? Math.max(4, Math.round((d.n / max) * (hgt - 4))) : 2;
        return svg('rect', { class: `pj-bar${d.n ? '' : ' is-zero'}`, x: (i * step + 1).toFixed(1), y: String(hgt - bh), width: Math.max(1, step - 2).toFixed(1), height: String(bh), rx: '1.5' },
            svg('title', {}, `${d.date.toLocaleDateString([], { month: 'short', day: 'numeric' })}: ${plural(d.n, 'commit')}`));
    });
    return svg('svg', { class: 'pj-spark', viewBox: `0 0 ${w} ${hgt}`, role: 'img', 'aria-label': label || 'Commits per day over the last 30 days', preserveAspectRatio: 'none' }, bars);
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
        `Does not apply: ${list(p.na)}`,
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

export function diffLines(older, newer) {
    const a = snapshotLines(older);
    const b = snapshotLines(newer);
    return [...a.filter((l) => !b.includes(l)).map((l) => ['del', l]), ...b.map((l) => [a.includes(l) ? 'same' : 'add', l])];
}

export { ago };
