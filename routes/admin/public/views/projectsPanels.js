// The panels of a project's page. Each one is a "section": { el, dirty(), repaint(force) }. A form section saves on its own
// (a PATCH with only its own fields), shows Unsaved changes / Saved at, and is rebuilt after a reload unless it holds edits.
// The page (projectsPage.js) owns the item, the lint result, the registry and the save/reload plumbing; these only draw and ask.
import {
    h, button, plural, when, ago, errorState, toast, confirmDialog, actorName, fact, hidden } from '../ui.js';
import { href as routeHref } from '../router.js';
import {
    HOSTS, STATUS, NA_FACETS, naHas, cap, clip, fieldError, CODE_FIELD, TAB_OF, SECRET_HELP, field, textInput, area, toLines, formState, saveBar, listEditor, mdEditor,
    choiceGroup, healthOf, markableFacet, naPatch, findingsList, projectHref, askLint, repoError, NO_TOKEN, dayCounts, sparkline, chartWorthy, commitLine, shortDate, diffLines, machineChip } from './projectsKit.js';

const tabPanel = (id) => h('div', { class: 'pj-panel', id: `pj-panel-${id}`, role: 'tabpanel', 'aria-labelledby': `pj-tab-${id}`, 'data-panel': id, hidden: true });
// A block under a quiet title; `title` may also be a ready heading row (see head).
const card = (title, ...kids) => h('section', { class: 'pj-card-panel' }, title ? (typeof title === 'string' ? h('h3', { class: 'pj-card-title', text: title }) : title) : null, ...kids);
// The heading row of a block with its action beside it (Edit, Open Activity, Open notes): a quiet text link, never a button.
const head = (title, action) => h('div', { class: 'pj-block-head' }, h('h3', { class: 'pj-card-title', text: title }), action || null);
const textLink = (text, onClick, attrs = {}) => h('button', { type: 'button', class: 'pj-textlink', onclick: onClick, text, ...attrs });
const goLink = (text, to, page) => h('a', { class: 'pj-textlink', href: '#', onclick: (event) => { event.preventDefault(); page.show(to); }, text });
const group = (title, ...kids) => h('fieldset', { class: 'pj-group' }, h('legend', { text: title }), h('div', { class: 'group-grid' }, kids));

// A section that is only read (it is rebuilt on every reload).
function readSection(el, draw) {
    const s = { el, dirty: () => false, repaint: () => draw() };
    draw();
    return s;
}

/* ---------- a form that saves on its own ---------- */

// content(state, bar, touch) returns the nodes above the save bar; owned: { texts, lines, lists } the fields this form edits.
function formSection(page, { id, owned, content, saveLabel, extraBar = [] }) {
    const el = h('div', { class: 'pj-formwrap', 'data-section': id });
    const sec = { el, id, state: null, justSaved: false, dirty: () => Boolean(sec.state && sec.state.dirty()), repaint: (force) => { if (force || !sec.dirty()) mount(); } };

    function mount() {
        const state = formState(page.item, owned);
        const bar = saveBar({ label: saveLabel, key: `save:${id}`, extra: extraBar });
        const touch = () => bar.setDirty(state.dirty());
        const nodes = content(state, touch, page.item);
        const form = h('form', {
            class: 'pj-form', novalidate: true, 'data-key': `form:${id}`, 'aria-label': id,
            oninput: touch, onchange: touch,
            onsubmit: async (event) => {
                event.preventDefault();
                bar.err.textContent = '';
                const body = state.changes();
                if (!Object.keys(body).length) { toast('Nothing changed', { kind: 'info' }); return; }
                bar.busy(true);
                try {
                    if ('title' in body && !body.title) throw fieldError('A project needs a title.', 'title');
                    const res = await page.patch(body);
                    if (!res) { bar.busy(false); return; }
                    toast(res.status === 'unchanged' ? 'Nothing changed' : 'Changes saved', { kind: res.status === 'unchanged' ? 'info' : 'good' });
                    sec.justSaved = true;
                    await page.reload(sec);
                } catch (e) {
                    if (e.status === 401) return;
                    bar.fail(e.message);
                    bar.busy(false);
                    const name = (e.data && e.data.field) || e.field || CODE_FIELD[e.code];
                    if (e.code === 'unknown_host' || name === 'locations' || name === 'deployments') {
                        const bad = (state.f.locations && state.f.locations.firstLegacy && state.f.locations.firstLegacy()) || (state.f.deployments && state.f.deployments.firstLegacy && state.f.deployments.firstLegacy());
                        if (bad) { bad.focus(); return; }
                    }
                    const bad = name && form.querySelector(`[name="${name}"], [data-key="rows:${name}"] input, [data-key="rows:${name}"] select`);
                    if (bad) bad.focus();
                }
            },
        }, ...nodes, bar.el);
        el.replaceChildren(form);
        sec.state = state;
        sec.bar = bar;
        if (sec.justSaved) { bar.saved(); sec.justSaved = false; }
    }
    mount();
    return sec;
}

/* ---------- Overview ---------- */

// The next step: shown big, edited in place, saved with Enter.
export function nextSection(page) {
    const el = h('div', { class: 'pj-nextwrap' });
    let editing = false;
    let input = null;
    const sec = { el, dirty: () => editing && input && input.value.trim() !== (page.item.next_step || ''), repaint: (force) => { if (force || !sec.dirty()) { if (force) editing = false; draw(); } } };

    function draw() {
        const text = page.item.next_step;
        if (!editing) {
            el.replaceChildren(card(head('Next step', textLink(text ? 'Edit' : 'Add a next step', () => { editing = true; draw(); input.focus(); }, { 'data-key': 'next-edit' })),
                text ? h('p', { class: 'pj-next-big', 'data-key': 'next-text', text }) : h('p', { class: 'pj-next-big is-missing', 'data-key': 'next-text', text: page.item.status === 'shipped' || page.item.status === 'archived' ? 'No next step, and none is needed while it is shipped or archived.' : 'No next step yet. Write the one thing to do next: agents read it.' }),));
            return;
        }
        const err = h('p', { class: 'error', role: 'alert' });
        input = h('input', { type: 'text', name: 'next_step', maxlength: '500', autocomplete: 'off', 'aria-label': 'Next step', 'data-key': 'next-input' });
        input.value = text || '';
        const state = h('span', { class: 'pj-state muted', 'aria-live': 'polite' });
        const save = button({ text: 'Save', type: 'submit', size: 'small', 'data-key': 'next-save', disabled: true });
        input.addEventListener('input', () => { const d = sec.dirty(); save.disabled = !d; state.textContent = d ? 'Unsaved changes' : ''; });
        input.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); editing = false; draw(); } });
        const form = h('form', {
            class: 'pj-nextform', novalidate: true,
            onsubmit: async (event) => {
                event.preventDefault();
                err.textContent = '';
                save.disabled = true;
                try {
                    const v = input.value.trim();
                    const res = await page.patch({ next_step: v === '' ? null : v });
                    if (!res) { save.disabled = false; return; }
                    toast('Next step saved', { kind: 'good' });
                    editing = false;
                    await page.reload(sec);
                } catch (e) { if (e.status !== 401) { err.textContent = e.message; save.disabled = false; } }
            },
        }, input, h('div', { class: 'pj-nextbtns' }, save, button({ text: 'Cancel', variant: 'quiet', size: 'small', onClick: () => { editing = false; draw(); } }), state), err);
        el.replaceChildren(card('Next step', form));
    }
    draw();
    return sec;
}

// The brief: the start-here text an agent reads first (at most 1500 characters). Read as a paragraph; Edit swaps in a textarea with a counter.
const BRIEF_MAX = 1500;
export function briefSection(page) {
    const el = h('div', { class: 'pj-briefwrap' });
    let editing = false;
    let input = null;
    const sec = { el, dirty: () => editing && input && input.value.trim() !== (page.item.brief || ''), repaint: (force) => { if (force || !sec.dirty()) { if (force) editing = false; draw(); } } };

    function draw() {
        const text = page.item.brief;
        if (!editing) {
            el.replaceChildren(card(head('Brief', textLink(text ? 'Edit' : 'Write a brief', () => { editing = true; draw(); input.focus(); }, { 'data-key': 'brief-edit' })),
                text ? h('p', { class: 'pj-brief-text', 'data-key': 'brief-text', text })
                    : h('p', { class: 'pj-brief-text is-missing', 'data-key': 'brief-text', text: 'No brief yet. Agents read this first: what the project is, where it stands and what to watch for.' })));
            return;
        }
        const err = h('p', { class: 'error', role: 'alert' });
        input = h('textarea', { name: 'brief', rows: '7', maxlength: String(BRIEF_MAX), 'aria-label': 'Brief', 'data-key': 'brief-input' });
        input.value = text || '';
        const count = h('span', { class: 'pj-state muted', 'aria-live': 'polite', 'data-key': 'brief-count' });
        const save = button({ text: 'Save', type: 'submit', size: 'small', 'data-key': 'brief-save', disabled: true });
        const paint = () => { const d = sec.dirty(); save.disabled = !d; count.textContent = `${input.value.length} / ${BRIEF_MAX}${d ? ', unsaved changes' : ''}`; };
        input.addEventListener('input', paint);
        input.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); editing = false; draw(); } });
        const form = h('form', {
            class: 'pj-nextform', novalidate: true,
            onsubmit: async (event) => {
                event.preventDefault();
                err.textContent = '';
                save.disabled = true;
                try {
                    const v = input.value.trim();
                    const res = await page.patch({ brief: v === '' ? null : v });
                    if (!res) { save.disabled = false; return; }
                    toast('Brief saved', { kind: 'good' });
                    editing = false;
                    await page.reload(sec);
                } catch (e) { if (e.status !== 401) { err.textContent = e.message; save.disabled = false; } }
            },
        }, input, h('div', { class: 'pj-nextbtns' }, save, button({ text: 'Cancel', variant: 'quiet', size: 'small', onClick: () => { editing = false; draw(); } }), count), err);
        paint();
        el.replaceChildren(card('Brief', form));
    }
    draw();
    return sec;
}

// Key facts read as a short list; Edit swaps it for the form in place (Cancel or a save puts the list back).
export function detailsSection(page) {
    const el = h('div', { class: 'pj-detailswrap' });
    let editing = false;
    const cancel = button({ text: 'Cancel', variant: 'quiet', 'data-key': 'details-cancel', onClick: () => { editing = false; form.repaint(true); draw(); } });
    const form = formSection(page, {
        id: 'details', extraBar: [cancel], owned: { texts: ['started_on', 'discord_thread_id', 'card_path', 'vault_ref'], lines: ['collaborators'], lists: ['categories', 'na'] },
        content(state) {
            const f = state.f;
            const item = page.item;
            f.categories = choiceGroup({ name: 'categories', legend: 'Categories', selected: item.categories, options: (page.categories || []).map((c) => ({ value: c.name, label: c.name })),
                hint: 'Pick every one that fits. The list is shared with the public portfolio and is edited with Manage categories on the Projects page.' });
            const have = { no_repo: item.repos.length, no_location: item.locations.length, not_deployed: item.deployments.length };
            const noun = { no_repo: 'repo', no_location: 'location', not_deployed: 'deployment' };
            f.na = choiceGroup({ name: 'na', legend: 'What does not apply', selected: item.na || [], key: 'na',
                hint: 'Tick what this project does not have or does not need. Nothing is assumed: an unticked box means the project is expected to have it. Ticked facets are left out of Needs details, health, stale and the briefing.',
                options: NA_FACETS.map(([value, , sentence]) => ({ value, label: sentence, disabled: Boolean(have[value]), help: have[value] && !naHas(item, value) ? `It lists ${plural(have[value], noun[value])}: remove them first.` : null })) });
            f.started_on = textInput('started_on', item.started_on, { type: 'date' });
            f.collaborators = area('collaborators', toLines(item.collaborators), 2);
            f.discord_thread_id = textInput('discord_thread_id', item.discord_thread_id, { inputmode: 'numeric', maxlength: '30' });
            f.card_path = textInput('card_path', item.card_path, { maxlength: '200', placeholder: 'memory/projects/dataecho.md' });
            f.vault_ref = textInput('vault_ref', item.vault_ref, { maxlength: '120' });
            return [card('Key facts',
                h('div', { class: 'pj-fields' },
                    h('div', { class: 'wide-field' }, f.categories),
                    h('div', { class: 'wide-field' }, f.na),
                    field('Started', f.started_on, 'Optional.'),
                    h('div', { class: 'wide-field' }, field('Collaborators', f.collaborators, 'One name per line.')),
                    field('Discord thread id', f.discord_thread_id, 'Digits only: the thread where this project is discussed.'),
                    field('Card path', f.card_path, 'A relative path, never starting with a slash.'),
                    h('div', { class: 'wide-field' }, field('Vault item name', f.vault_ref, SECRET_HELP))))];
        },
    });
    const sec = {
        el, id: 'details', dirty: () => editing && form.dirty(),
        repaint(force) {
            if (editing && form.justSaved) { editing = false; form.justSaved = false; form.repaint(true); }
            if (editing) form.repaint(force); else draw();
        },
    };

    function draw() {
        if (editing) { el.replaceChildren(form.el); return; }
        const it = page.item;
        const rows = [
            it.started_on ? ['Started', it.started_on, 'started'] : null,
            (it.collaborators || []).length ? ['Collaborators', it.collaborators.join(', '), 'collaborators'] : null,
            it.discord_thread_id ? ['Discord thread', String(it.discord_thread_id), 'thread'] : null,
            it.card_path ? ['Card path', it.card_path, 'card'] : null,
            it.vault_ref ? ['Vault item', it.vault_ref, 'vault'] : null,
            (it.na || []).length ? ['Does not apply', NA_FACETS.filter(([v]) => naHas(it, v)).map(([, label]) => label.toLowerCase()).join(', '), 'na'] : null,
        ].filter(Boolean);
        el.replaceChildren(card(head('Key facts', textLink('Edit', () => { editing = true; form.repaint(true); draw(); const first = form.el.querySelector('input, textarea, select'); if (first) first.focus(); }, { 'data-key': 'details-edit' })),
            rows.length ? h('dl', { class: 'pj-dl', 'data-key': 'details-read' }, rows.flatMap(([k, v, key]) => [h('dt', { text: k }), h('dd', { 'data-key': `fact:${key}`, text: v })]))
                : h('p', { class: 'muted pj-none', text: 'Nothing set yet: a start date, collaborators, the Discord thread, the card path.' })));
    }
    draw();
    return sec;
}

export function healthSection(page) {
    const el = h('div', { class: 'pj-healthwrap' });
    // The same PATCH the Key facts form sends (the existing na values plus this one), then the page reloads: the row shows as N/A.
    async function markNa(button, facet) {
        button.disabled = true;
        try {
            const res = await page.patch(naPatch(page.item, facet));
            if (res) toast(res.status === 'unchanged' ? 'Nothing changed' : 'Marked as not applicable', { kind: res.status === 'unchanged' ? 'info' : 'good' });
            await page.reload();
        } catch (e) {
            if (e.status !== 401) toast(e.message, { kind: 'bad' });
            button.disabled = false;
        }
    }
    return readSection(el, () => {
        const it = page.item;
        const counted = [...(naHas(it, 'no_location') ? [] : it.locations), ...(naHas(it, 'not_deployed') ? [] : it.deployments)];
        const items = healthOf({ repos: it.repos.length, locations: it.locations.length, unlinked: counted.filter((x) => x.unlinked).length, next_step: it.next_step, status: it.status, published: it.published, has_page: Boolean(it.page_md), na: it.na });
        // Nothing missing: one line (what is N/A by design is under Key facts). Otherwise only what is missing and what the project marked N/A on purpose.
        const missing = items.filter((i) => !i.ok && !i.na);
        const byDesign = items.filter((i) => i.na && i.why && i.why !== 'not needed');
        if (!missing.length) {
            el.replaceChildren(h('section', { class: 'pj-fact is-ok', 'data-key': 'health' },
                h('div', { class: 'pj-health-line' }, h('h3', { class: 'pj-fact-title', text: 'Health' }), h('span', { class: 'pj-health-sum', 'data-key': 'health-sum', text: 'All set' }))));
            return;
        }
        el.replaceChildren(h('section', { class: 'pj-fact', 'data-key': 'health' },
            h('div', { class: 'pj-health-line' }, h('h3', { class: 'pj-fact-title', text: 'Health' }), h('span', { class: 'pj-health-sum is-bad', 'data-key': 'health-sum', text: missing.length === 1 ? 'One thing missing' : `${missing.length} things missing` })),
            h('ul', { class: 'pj-checks', 'data-key': 'health-list' }, [...missing, ...byDesign].map((i) => h('li', { class: `pj-check ${i.na ? 'is-na' : 'is-bad'}`, 'data-check': i.id },
                h('span', { class: 'pj-dot', 'aria-hidden': 'true' }),
                h('span', { class: 'pj-check-text' }, h('strong', { text: i.label }), i.na ? h('span', { class: 'muted', 'data-key': `na:${i.id}`, text: ` (N/A: ${i.why})` }) : h('span', { class: 'muted', text: ` ${i.fix}` })),
                !i.na ? h('span', { class: 'pj-check-acts' },
                    h('a', { class: 'pj-check-go', href: '#', onclick: (event) => { event.preventDefault(); page.show(i.tab); }, text: 'Fix' }),
                    markableFacet(it, i.id) ? textLink('Mark N/A', (event) => markNa(event.currentTarget, markableFacet(it, i.id)), { 'data-key': `na-mark:${i.id}`, title: 'This project does not have one: leave it out of the checks' }) : null) : null)))));
    });
}

function activityTotals(a) {
    const ok = (a.repos || []).filter((r) => r.ok_at);
    const sum = (k) => ok.reduce((s, r) => s + (r[k] || 0), 0);
    return { ok, commits: sum('commit_count_30d'), prs: sum('open_prs'), issues: sum('open_issues') };
}

export function summarySection(page) {
    const el = h('div', { class: 'pj-sumwrap' });
    return readSection(el, () => {
        const a = page.item.activity || { configured: false, repos: [] };
        const t = activityTotals(a);
        const body = [];
        if (!a.repos.length) body.push(h('p', { class: 'muted', 'data-key': 'summary-no-repos', text: naHas(page.item, 'no_repo') ? 'No repo by design, so there is no activity to show.' : 'No Gitea repo is listed for this project, so there is no activity to show.' }));
        else if (!t.ok.length) body.push(h('p', { class: 'muted', text: a.configured ? 'Nothing read from Gitea yet. Use Refresh Gitea.' : 'The hub has no Gitea access token, so nothing is read.' }));
        else {
            const commits = t.ok.flatMap((r) => r.recent_commits || []);
            const last = t.ok.map((r) => r.last_commit && r.last_commit.at).filter(Boolean).sort().pop();
            body.push(h('p', { class: 'pj-activity-line', 'data-key': 'activity-line' }, commitLine(t.commits, last),
                h('span', { class: 'muted', text: ` · ${plural(t.prs, 'open PR')} · ${plural(t.issues, 'open issue')}` })));
            if (chartWorthy(commits)) body.push(sparkline(dayCounts(commits), { label: 'Latest commits by day over the last 30 days' }));
        }
        if (page.item.last_touched_at) body.push(h('p', { class: 'muted pj-touched-line', text: `Last touched ${ago(page.item.last_touched_at)}` }));
        el.replaceChildren(card(head('Recent activity', a.repos.length ? goLink('Open Activity', 'activity', page) : null), ...body));
    });
}

// The narrow rail beside the Overview: where it lives and when, as plain lists. Everything here is also editable elsewhere; this only reads.
const isWeb = (u) => /^https?:\/\//i.test(String(u || ''));
const repoLabel = (r) => (r.owner && r.name ? `${r.owner}/${r.name}` : String(r.url || '').replace(/^https?:\/\//, '').slice(0, 40));
const hostOnly = (u) => String(u || '').replace(/^https?:\/\//i, '').replace(/\/$/, '').slice(0, 48);

export function factsSection(page) {
    const el = h('div', { class: 'pj-facts' });
    const block = (title, key, ...kids) => h('section', { class: 'pj-fact', 'data-key': key }, h('h3', { class: 'pj-fact-title', text: title }), ...kids);
    const external = (href, text, attrs = {}) => (isWeb(href) ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text, ...attrs }) : h('span', { text }));
    return readSection(el, () => {
        const it = page.item;
        const seen = new Map();
        for (const x of [...it.locations, ...it.deployments]) if (x.host && !seen.has(x.host.toLowerCase())) seen.set(x.host.toLowerCase(), x);
        const machines = [...seen.values()];
        const where = projectHref(it.slug, 'where');
        const none = (text) => h('p', { class: 'muted pj-none', text });
        const links = [...(it.links || []).filter(isWeb).map((u) => ({ href: u, text: hostOnly(u) })), ...it.deployments.filter((d) => isWeb(d.url)).map((d) => ({ href: d.url, text: hostOnly(d.url), note: 'deployed' }))];
        const dates = [
            it.last_touched_at ? ['Touched', ago(it.last_touched_at), when(it.last_touched_at)] : null,
            it.started_on ? ['Started', it.started_on] : null,
            ['Added', ago(it.created_at), when(it.created_at)],
            ['Edited', ago(it.updated_at), when(it.updated_at)],
            ['Revision', String(it.rev)],
            it.public_id != null ? ['Public id', String(it.public_id)] : null,
        ].filter(Boolean);
        el.replaceChildren(...[
            block('Categories', 'rail-categories', (it.categories || []).length
                ? h('p', { class: 'pj-inline' }, (it.categories || []).flatMap((c, i) => (i ? [', ', h('span', { 'data-key': 'category-chip', text: c })] : [h('span', { 'data-key': 'category-chip', text: c })])))
                : none('None picked')),
            it.entity_id != null ? block('Entity', 'rail-entity', h('p', { class: 'pj-inline' }, h('a', { href: routeHref('entities', [String(it.entity_id)]), 'data-key': 'entity-link', title: 'The project entity this record stands for: links and mentions of it are shared', text: it.entity_name || `Entity ${it.entity_id}` }))) : null,
            block('Machines', 'rail-machines', machines.length
                ? h('ul', { class: 'pj-plain' }, machines.map((m) => h('li', {}, machineChip(m, { link: where }), m.unlinked ? h('span', { class: 'muted', text: ' not in the registry' }) : null)))
                : none(naHas(it, 'no_location') && naHas(it, 'not_deployed') ? 'Not on any machine, by design' : 'None listed')),
            block('Repos', 'rail-repos', it.repos.length
                ? h('ul', { class: 'pj-plain' }, it.repos.map((r) => h('li', {}, external(r.url, repoLabel(r), { title: `Open the repo${r.role ? ` (${r.role})` : ''}` }), r.role ? h('span', { class: 'muted', text: ` ${r.role}` }) : null)))
                : none(naHas(it, 'no_repo') ? 'No repo, by design' : 'None listed')),
            links.length ? block('Links', 'rail-links', h('ul', { class: 'pj-plain' }, links.slice(0, 8).map((l) => h('li', {}, external(l.href, l.text), l.note ? h('span', { class: 'muted', text: ` ${l.note}` }) : null)))) : null,
            block('Dates', 'rail-dates', h('dl', { class: 'pj-dl' }, dates.flatMap(([k, v, tip]) => [h('dt', { text: k }), h('dd', { title: tip || null, text: v })])))].filter(Boolean));
    });
}

export function previewSection(page) {
    const el = h('div', { class: 'pj-prevwrap' });
    return readSection(el, () => {
        const it = page.item;
        const has = it.notes_md || it.gotchas || it.stack_notes;
        el.replaceChildren(card(head('Notes', goLink(has ? 'Open notes' : 'Write notes', 'notes', page)),
            has ? h('div', { class: 'pj-notes-prev' },
                it.notes_md ? h('p', { 'data-key': 'notes-preview', text: clip(it.notes_md.replace(/[#*_`>]/g, ''), 360) }) : null,
                it.gotchas ? h('p', {}, h('strong', { text: 'Gotchas: ' }), clip(it.gotchas, 160)) : null,
                it.stack_notes ? h('p', {}, h('strong', { text: 'Stack: ' }), clip(it.stack_notes, 160)) : null) : h('p', { class: 'muted', text: 'No notes yet.' })));
    });
}

/* ---------- Where it lives ---------- */

export function whereSection(page) {
    const lists = ['repos', 'locations', 'deployments', 'commands'];
    return formSection(page, {
        id: 'where', owned: { lists },
        content(state, touch) {
            const f = state.f;
            const item = page.item;
            const reg = page.reg;
            f.repos = listEditor({
                name: 'repos', label: 'Repos', hint: 'Where the code is hosted. The owner and name are read from the address.', addText: 'Add a repo', max: 10, keep: ['owner', 'name'], onChange: touch, items: item.repos,
                cols: [{ key: 'url', label: 'Address', wide: true, placeholder: 'https://gitea.example/owner/name', attrs: { maxlength: '300' } }, { key: 'host', label: 'Host', options: [['', 'Detect'], ...HOSTS] }, { key: 'role', label: 'Role', attrs: { maxlength: '40' }, placeholder: 'main, fork, docs' }],
            });
            f.locations = listEditor({
                name: 'locations', label: 'Locations', hint: 'Where the code sits on each machine. The machine comes from the registry (Entities, kind device or network).', addText: 'Add a location', max: 20, onChange: touch, items: item.locations, reg,
                cols: [{ key: 'host', label: 'Machine', machine: true }, { key: 'path', label: 'Path', wide: true, attrs: { maxlength: '300' }, placeholder: '/media/…' }, { key: 'note', label: 'Note', attrs: { maxlength: '200' } }],
            });
            f.deployments = listEditor({
                name: 'deployments', label: 'Deployments', hint: 'Where it runs. Each needs a machine, an address or a container.', addText: 'Add a deployment', max: 20, onChange: touch, items: item.deployments, reg,
                cols: [{ key: 'host', label: 'Machine', machine: true }, { key: 'url', label: 'Address', wide: true, attrs: { maxlength: '300' } },
                    { key: 'port', label: 'Port', attrs: { inputmode: 'numeric', maxlength: '5' } }, { key: 'container', label: 'Container', attrs: { maxlength: '80' } }, { key: 'note', label: 'Note', attrs: { maxlength: '200' } }],
            });
            f.commands = listEditor({
                name: 'commands', label: 'Run, test and build', hint: 'Commands as you would type them: run, test, build, deploy.', addText: 'Add a command', max: 30, onChange: touch, items: item.commands,
                cols: [{ key: 'label', label: 'Label', attrs: { maxlength: '60' }, placeholder: 'test' }, { key: 'command', label: 'Command', wide: true, attrs: { maxlength: '500' }, placeholder: 'npm test' }],
            });
            const unlinked = [...item.locations, ...item.deployments].filter((x) => x.unlinked);
            const intro = h('div', { class: `pj-where-intro${unlinked.length ? ' has-warning' : ''}`, 'data-key': 'where-intro' },
                unlinked.length
                    ? [h('p', {}, h('strong', { text: `${plural(unlinked.length, 'machine')} not in the registry. ` }), 'These rows still hold free text from before the registry. Pick the machine each one means (or use Link to) and save.')]
                      : [h('p', { text: reg.length ? `Machines are kept in the registry: ${plural(reg.length, 'device or network', 'devices and networks')}. Add a new one under Entities first.` : 'The registry has no devices or networks yet. Add them under Entities (kind device or network).' })]);
            return [intro, f.repos.el, f.locations.el, f.deployments.el, f.commands.el];
        },
    });
}

/* ---------- Activity ---------- */

export function activitySection(page) {
    const el = h('div', { class: 'pj-actwrap' });
    const refresh = button({ text: 'Refresh', variant: 'quiet', size: 'small', iconName: 'retry', 'data-key': 'refresh-activity', onClick: () => page.refresh(refresh) });

    function repoBlock(r) {
        const item = page.item;
        const listed = (item.repos || []).find((x) => x.host === 'gitea' && `${x.owner}/${x.name}`.toLowerCase() === r.full_name.toLowerCase());
        // Links come from the hub (public Gitea address); they are never built from a stored localhost address.
        const repoLink = r.url || (listed && listed.url) || null;
        const ext = (href, text, attrs = {}) => (href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text, ...attrs }) : h('span', { text }));
        const c = r.last_commit;
        const days = dayCounts(r.recent_commits || []);
        return h('section', { class: 'pj-repo pj-card-panel', 'data-repo': r.full_name, 'aria-label': r.full_name },
            h('div', { class: 'pj-repo-head' },
                h('h4', {}, repoLink ? h('a', { href: repoLink, target: '_blank', rel: 'noopener noreferrer', text: r.full_name }) : r.full_name),
                h('span', { class: 'muted pj-repo-meta' }, r.default_branch ? `Default branch ${r.default_branch}` : null, r.default_branch && r.ok_at ? ' · ' : null, r.ok_at ? `Read ${ago(r.ok_at)}` : null)),
            r.error ? h('p', { class: 'error pj-repo-error', role: 'status', 'data-key': 'repo-error' }, repoError(r.error), r.ok_at ? ` Showing what was read ${ago(r.ok_at)}.` : null) : null,
            !r.fetched_at ? h('p', { class: 'note', text: 'Not read yet. Use Refresh.' }) : null,
            r.ok_at ? h('div', { class: 'pj-repo-body' },
                h('ul', { class: 'pj-numbers' }, [['Commits, 30 days', r.commit_count_30d, 'commits'], ['Open pull requests', r.open_prs, 'prs'], ['Open issues', r.open_issues, 'issues'], ['Latest tag', r.latest_tag || 'None', 'tag']]
                    .map(([label, v, k]) => h('li', { 'data-key': `num:${k}` }, h('span', { class: 'pj-num', text: v == null ? '?' : String(v) }), k === 'prs' || k === 'issues' || (k === 'tag' && r.latest_tag) ? ext(k === 'prs' ? r.pulls_url : k === 'issues' ? r.issues_url : r.tag_url, label, { class: 'muted', 'data-key': `link:${k}` }) : h('span', { class: 'muted', text: label })))),
                // A few commits are better said than drawn: the strip only appears with enough of them.
                chartWorthy(r.recent_commits || [])
                    ? h('div', { class: 'pj-sparkbox' }, sparkline(days, { label: `${r.full_name}: latest commits by day over the last 30 days` }),
                        h('p', { class: 'muted pj-spark-cap' }, `Last 30 days, from the latest ${plural((r.recent_commits || []).length, 'commit')} the hub stored.`, c && c.at ? ` Last commit ${ago(c.at)}${c.author ? ` by ${c.author}` : ''}.` : ' No commits.'))
                    : h('p', { class: 'pj-commit-line', 'data-key': 'commit-line' }, c && c.at ? `Last commit on ${shortDate(c.at)}${c.author ? ` by ${c.author}` : ''}, ${ago(c.at)}.` : 'No commits read.'),
                r.latest_release_at ? h('p', { class: 'muted', text: `Latest release ${ago(r.latest_release_at)}.` }) : null,
                r.branches && r.branches.length ? h('p', { class: 'pj-branches', 'aria-label': 'Branches' }, r.branches.slice(0, 10).map((b, i) => h('span', { class: 'pj-branch' }, ext((r.branch_urls || [])[i], b))), r.branches.length > 10 ? h('span', { class: 'muted', text: `+${r.branches.length - 10}` }) : null) : null,
                r.recent_commits && r.recent_commits.length ? h('ol', { class: 'pj-commits', 'aria-label': `Recent commits in ${r.full_name}` }, r.recent_commits.map((k) => h('li', { 'data-key': 'commit' },
                    k.url ? h('a', { class: 'pj-sha', href: k.url, target: '_blank', rel: 'noopener noreferrer' }, h('code', { text: k.sha })) : h('code', { text: k.sha }), ' ', h('span', { text: k.message || '(no message)' }),
                    h('span', { class: 'muted', text: ` ${k.author ? `${k.author}, ` : ''}${k.at ? ago(k.at) : ''}` })))) : null,
                null) : null);
    }

    const sec = readSection(el, () => {
        const a = page.item.activity || { configured: false, repos: [] };
        const t = activityTotals(a);
        el.replaceChildren(...[
            h('div', { class: 'section-head' }, h('h3', { text: 'Gitea activity' }), a.configured && a.repos.length ? refresh : null),
            h('p', { class: 'muted pj-act-note', text: 'Read from Gitea by the hub (read only). Private: not part of the public page.' }),
            !a.configured ? h('p', { class: 'muted pj-act-note', 'data-key': 'activity-not-configured', text: NO_TOKEN }) : null,
            !a.repos.length && naHas(page.item, 'no_repo') ? h('p', { class: 'note', 'data-key': 'activity-no-repo-by-design', text: 'No repo by design: this project is marked as having no repo, so there is no activity to read and it is never counted as stale. Untick it on the Overview if that changes.' })
                : !a.repos.length ? h('p', { class: 'note', 'data-key': 'activity-no-repos', text: 'No Gitea repo is listed for this project. Add one under Where it lives (host Gitea, with its owner and name), or use Find Gitea repos on the Projects page.' }) : null,
            page.item.last_touched_at ? h('dl', { class: 'facts' }, fact('Last touched', `${when(page.item.last_touched_at)} (${ago(page.item.last_touched_at)})`),
                t.ok.length ? fact('Over all repos', `${plural(t.commits, 'commit')} in 30 days, ${plural(t.prs, 'open pull request')}, ${plural(t.issues, 'open issue')}`) : null) : null,
            ...a.repos.map(repoBlock)].filter(Boolean));
    });
    return sec;
}

/* ---------- Public page ---------- */

export function publicSection(page) {
    return formSection(page, {
        id: 'public', owned: { texts: ['title', 'summary', 'date_text', 'doi', 'image', 'video', 'page_md'], lines: ['tech', 'links'] },
        content(state, touch) {
            const f = state.f;
            const item = page.item;
            const tx = (name, label, attrs, help) => { f[name] = textInput(name, item[name], attrs); return field(label, f[name], help); };
            f.title = textInput('title', item.title, { maxlength: '120' });
            f.summary = area('summary', item.summary, 4, { maxlength: '2000' });
            f.tech = area('tech', toLines(item.tech), 3);
            f.links = area('links', toLines(item.links), 3);
            const md = mdEditor({ name: 'page_md', label: 'Page text (markdown)', value: item.page_md, rows: 18, help: 'The long text of the project page. Empty means the project has no page.', onChange: touch });
            f.page_md = md.ta;
            return [
                h('p', { class: 'help', 'data-key': 'public-categories', text: `Categories: ${(item.categories || []).join(', ') || 'none'}. Change them on the Overview tab.` }),
                group('The page',
                    h('div', { class: 'wide-field' }, field('Title', f.title)),
                    h('div', { class: 'wide-field' }, field('Summary', f.summary, 'The short description shown on the portfolio.')),
                    tx('date_text', 'Date as shown', { maxlength: '40', placeholder: 'October 2024' }, 'Shown as written. The sort order is worked out from it.'),
                    tx('doi', 'DOI', { maxlength: '120' }),
                    h('div', { class: 'wide-field' }, field('Tech', f.tech, 'One per line.')),
                    tx('image', 'Image', { maxlength: '500' }, 'A file name or address.'),
                    tx('video', 'Video', { maxlength: '500' }),
                    h('div', { class: 'wide-field' }, field('Links', f.links, 'One address per line.'))),
                md.el];
        },
    });
}

// The publish card of the Public page tab: state, the lint result (before the switch), the switch. `control` builds a switch.
export function publishSection(page) {
    const el = h('div', { class: 'pj-pubwrap' });
    return readSection(el, () => {
        const it = page.item;
        const lint = page.lint;
        const lintText = lint == null ? 'The check for private details could not run. Publishing asks you to confirm.'
            : lint.length ? `The check found ${plural(lint.length, 'private detail')} in the saved public text.` : 'Clean: no private addresses, hosts, paths or keys in the saved public text.';
        const lintBox = h('div', { class: `pj-lint ${lint && !lint.length ? 'is-clean' : 'is-found'}`, 'data-key': 'lint', 'aria-live': 'polite' },
            h('p', { class: 'pj-lint-state', 'data-key': 'lint-state' }, h('span', { text: lintText })),
            lint && lint.length ? findingsList(lint) : null);
        el.replaceChildren(h('div', { class: 'pj-publish', 'data-key': 'publish' },
            h('div', { class: 'pj-publish-main' },
                h('p', { class: 'pj-publish-state', 'data-key': 'published-state' }, h('strong', { text: it.published ? 'Published' : 'Private' }),
                    it.public_id != null ? h('span', { class: 'muted', text: ` Public id ${it.public_id}` }) : null),
                lintBox,
                h('div', { class: 'pj-switch-row' }, page.publishSwitch('publish-switch-panel'),
                    h('span', { class: 'pj-switch-text', 'data-key': 'switch-text', text: it.published ? 'Published on the public site. Switch off to unpublish.' : lint && !lint.length ? 'Switch on to publish.' : 'Switching on asks you to confirm.' }))),
            h('p', { class: 'note', text: `Publishing reads the saved text, so save your changes first. ${it.published ? 'Agents cannot change the public fields of a published project; you can, and changes to them are checked again.' : 'Agents may draft the public fields while the project is private.'}` })));
    });
}

/* ---------- Notes ---------- */

export function notesSection(page) {
    return formSection(page, {
        id: 'notes', owned: { texts: ['notes_md', 'stack_notes', 'gotchas'] },
        content(state, touch) {
            const f = state.f;
            const item = page.item;
            const md = mdEditor({ name: 'notes_md', label: 'Working notes (markdown)', value: item.notes_md, rows: 18, help: 'Private. Never part of the public page.', onChange: touch });
            f.notes_md = md.ta;
            f.stack_notes = area('stack_notes', item.stack_notes, 4, { maxlength: '4000' });
            f.gotchas = area('gotchas', item.gotchas, 4, { maxlength: '4000' });
            return [md.el, group('Stack and gotchas',
                h('div', { class: 'wide-field' }, field('Stack notes', f.stack_notes, 'Frameworks, versions, services it depends on.')),
                h('div', { class: 'wide-field' }, field('Gotchas', f.gotchas, 'What bites when you come back to it.')))];
        },
    });
}

/* ---------- Log ---------- */

const LOG_TYPES = [['decision', 'Decision'], ['shipped', 'Shipped'], ['blocker', 'Blocker'], ['note', 'Note']];
const LOG_PAGE = 20;
const LOG_MAX = 5000;
// An imported entry keeps its dated "- 2026-11-02 14:30 ..." lead; the timeline already shows the time, so the lead is not repeated.
export const logText = (t) => String(t || '').replace(/^-\s+\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2})?\s*[:\u2013\u2014-]?\s*/, '');

export function logSection(page) {
    const logUrl = `/projects/${encodeURIComponent(page.item.slug)}/log`;
    const el = h('div', { class: 'pj-logwrap' });
    const st = { type: '', entries: [], total: 0, next: null, loading: false, failed: '' };
    const input = h('textarea', { name: 'text', rows: '3', maxlength: String(LOG_MAX), 'aria-label': 'New log entry', 'data-key': 'log-input', placeholder: 'A decision, what shipped, what is blocked, or a note' });
    const kind = h('select', { name: 'type', 'aria-label': 'Entry type', 'data-key': 'log-type' }, LOG_TYPES.map(([k, label]) => h('option', { value: k, text: label })));
    kind.value = 'note';
    const add = button({ text: 'Add entry', type: 'submit', size: 'small', 'data-key': 'log-add', disabled: true });
    const err = h('p', { class: 'error', role: 'alert' });
    input.addEventListener('input', () => { add.disabled = !input.value.trim(); });
    const form = h('form', {
        class: 'pj-nextform pj-logform', novalidate: true, 'data-key': 'log-form',
        onsubmit: async (event) => {
            event.preventDefault();
            err.textContent = '';
            add.disabled = true;
            try {
                await page.api(logUrl, { method: 'POST', body: { text: input.value, type: kind.value } });
                input.value = '';
                toast('Entry added', { kind: 'good' });
                await load(true);
            } catch (e) { if (e.status !== 401) { err.textContent = e.message; add.disabled = !input.value.trim(); } }
        },
    }, input, h('div', { class: 'pj-nextbtns' }, kind, add), err);
    const filter = h('select', { name: 'filter', 'aria-label': 'Show only', 'data-key': 'log-filter', onchange: () => { st.type = filter.value; load(true); } },
        [['', 'All types'], ...LOG_TYPES.map(([k, label]) => [k, `${label}s`])].map(([k, label]) => h('option', { value: k, text: label })));
    const listEl = h('div', { class: 'pj-loglist', 'data-key': 'log-list' });
    el.append(card(head('Log', filter), form), card(null, listEl));
    const sec = { el, dirty: () => input.value.trim() !== '', repaint: () => {} };

    async function load(fresh) {
        if (st.loading) return;
        st.loading = true;
        try {
            const q = new URLSearchParams({ limit: String(LOG_PAGE), ...(st.type ? { type: st.type } : {}), ...(!fresh && st.next ? { before: String(st.next) } : {}) });
            const r = await page.api(`${logUrl}?${q}`);
            st.entries = fresh ? r.entries : st.entries.concat(r.entries);
            st.total = r.total;
            st.next = r.next_before;
            st.failed = '';
            if (!st.type) page.item.log_total = r.total;
            if (page.paintTabs) page.paintTabs();
        } catch (e) { if (e.status !== 401) st.failed = e.message; } finally { st.loading = false; }
        draw();
    }

    function draw() {
        if (st.failed) { listEl.replaceChildren(h('p', { class: 'error', role: 'alert', text: `Could not read the log. ${st.failed}` })); return; }
        if (!st.entries.length) {
            listEl.replaceChildren(h('p', { class: 'muted', 'data-key': 'log-empty', text: st.loading ? 'Loading' : st.type ? 'No entries of this type.' : 'Nothing logged yet. Decisions, releases and blockers go here, newest first.' }));
            return;
        }
        listEl.replaceChildren(
            h('ol', { class: 'rev-list pj-timeline pj-logtl' }, st.entries.map((e) => h('li', { class: 'rev', 'data-entry': String(e.id), 'data-type': e.type },
                h('span', { class: 'pj-tl-dot', 'aria-hidden': 'true' }),
                h('div', { class: 'rev-main' },
                    h('p', { class: 'rev-title' }, h('span', { class: 'pj-log-type', 'data-type': e.type, text: cap(e.type) }),
                        h('span', { class: 'rev-when' }, h('time', { datetime: e.at, title: when(e.at), text: ago(e.at) }), h('span', { text: ` by ${actorName(e.actor)}` }))),
                    h('p', { class: 'pj-log-text', text: logText(e.text) }))))),
            h('p', { class: 'muted pj-hist-note', text: `Showing ${st.entries.length} of ${st.total}.` }),
            st.next ? button({ text: 'Load older', variant: 'quiet', size: 'small', 'data-key': 'log-more', onClick: () => load(false) }) : null);
    }
    draw();
    load(true);
    return sec;
}

/* ---------- History ---------- */

const WHAT = { create: 'Created', edit: 'Edited', restore: 'Restored', publish: 'Publish changed', import: 'Imported' };

export function historySection(page) {
    const el = h('div', { class: 'pj-histwrap' });
    let comparing = null;
    const sec = readSection(el, () => (comparing ? null : list()));
    sec.repaint = () => { if (!comparing) list(); };

    // A timeline: one line per revision on a thin rail, newest first. Compare and Restore show on hover or focus.
    function list() {
        const it = page.item;
        el.replaceChildren(h('section', { class: 'pj-card-panel', 'aria-labelledby': 'pj-history-title' },
            h('div', { class: 'pj-block-head' }, h('h3', { id: 'pj-history-title', class: 'pj-card-title', text: `History, ${plural(it.history.length, 'revision')}` })),
            h('p', { class: 'muted pj-hist-note', text: `Every change is kept; restoring adds a new revision, so nothing is lost. Added ${when(it.created_at)}, last changed ${ago(it.updated_at)} by ${actorName(it.updated_by)}.` }),
            h('ol', { class: 'rev-list pj-timeline', reversed: true }, it.history.map((r) => h('li', { class: `rev${r.current ? ' current' : ''}`, 'data-rev': String(r.rev) },
                h('span', { class: 'pj-tl-dot', 'aria-hidden': 'true' }),
                h('div', { class: 'rev-main' },
                    h('p', { class: 'rev-title' }, h('span', { text: `Revision ${r.rev}` }), r.current ? h('span', { class: 'pj-tl-current', text: 'Current' }) : null,
                        h('span', { class: 'rev-when' }, h('time', { datetime: r.at, title: when(r.at), text: ago(r.at) }))),
                    h('p', { class: 'rev-what', text: `${WHAT[r.source] || cap(r.source)} by ${actorName(r.actor)}${r.note ? `: ${r.note}` : ''}` })),
                r.current ? null : h('div', { class: 'rev-actions' },
                    button({ text: 'Compare', variant: 'ghost', size: 'small', label: `Compare revision ${r.rev} with the current one`, onClick: () => compare(r.rev) }),
                    button({ text: 'Restore', variant: 'ghost', size: 'small', label: `Restore revision ${r.rev}`, onClick: () => restore(r.rev) })))))));
    }

    async function restore(rev) {
        if (page.anyDirty()) { toast('Save or discard your changes first: restoring replaces the fields.', { kind: 'info' }); return; }
        const ok = await confirmDialog({
            title: `Restore revision ${rev}?`,
            body: `The fields of revision ${rev} become current, as a new revision. What you see now stays in the history. Whether it is published does not change.`,
            confirm: 'Restore',
        });
        if (!ok) return;
        const slug = encodeURIComponent(page.item.slug);
        try {
            let res;
            try {
                res = await page.api(`/projects/${slug}/restore`, { method: 'POST', body: { rev } });
            } catch (e) {
                if (e.status !== 409 || e.code !== 'lint') throw e;
                if (!(await askLint(e.data.findings, 'Restore anyway'))) return;
                res = await page.api(`/projects/${slug}/restore`, { method: 'POST', body: { rev, confirm: true } });
            }
            toast(res.status === 'unchanged' ? 'That revision is the same as the current one' : `Revision ${rev} restored`, { kind: res.status === 'unchanged' ? 'info' : 'good' });
            comparing = null;
            await page.reload('all');
        } catch (e) {
            if (e.status !== 401) toast(`Could not restore. ${e.message}`, { kind: 'bad' });
        }
    }

    async function compare(rev) {
        comparing = rev;
        el.replaceChildren(h('p', { class: 'muted', text: 'Loading…' }));
        try {
            const older = await page.api(`/projects/${encodeURIComponent(page.item.slug)}?rev=${rev}`);
            const parts = diffLines(older, page.item);
            const n = parts.filter(([k]) => k !== 'same').length;
            const back = button({ text: 'Back to the history', variant: 'ghost', size: 'small', iconName: 'prev', 'data-key': 'compare-back', onClick: () => { comparing = null; list(); } });
            el.replaceChildren(h('section', { class: 'pj-card-panel' },
                h('div', { class: 'compare-top' }, back, button({ text: `Restore revision ${rev}`, variant: 'quiet', size: 'small', onClick: () => restore(rev) })),
                h('h3', { text: `Revision ${rev} and the current one` }),
                h('p', { class: 'note', text: n ? `${plural(n, 'line')} differ. Lines only in revision ${rev} are struck through; lines added since are marked with a plus. Long text is compared by length and a checksum.` : 'Revision and current are the same.' }),
                h('div', { class: 'diff diff-plain' }, parts.map(([k, text]) => h('p', { class: k }, k === 'add' ? hidden('Added: ') : k === 'del' ? hidden('Removed: ') : null, text)))));
            back.focus();
        } catch (e) {
            comparing = null;
            if (e.status !== 401) el.replaceChildren(errorState({ err: e, what: 'That revision', retry: () => compare(rev) }));
        }
    }
    return sec;
}

export { tabPanel, card, machineChip, STATUS, TAB_OF };
