// One paper as its own page: #/papers/<slug> (?tab=overview|files|log|history). A header (title, status, venue, deadline) over real panels:
//   Overview  the brief and the facts as a form (status, venue, deadline, co-authors, tags, linked projects, next step), plus the linked projects
//   Files     the paper's folder in the Papers-Hub clone: a tree and a read-only viewer (agents edit files through MCP, never this page)
//   Log       the dated decision log (add an entry; entries are never edited or removed)
//   History   every change of the facts, with Compare and Restore
// Leaving the Overview form with unsaved edits asks first. Server text goes in as text, never as HTML.
import { h, icon, button, plural, ago, when, emptyState, errorState, toast, confirmDialog, actorName, hidden } from '../ui.js';
import { href, navigate, setGuard, clearGuard, setQuery } from '../router.js';
import { field, textInput, area, formState, saveBar, cap, clip } from './projectsKit.js';
import { boardHref, STATUSES, STATUS, paperDot, deadlineWords } from './papersBoard.js';

const TABS = [['overview', 'Overview'], ['files', 'Files'], ['log', 'Log'], ['history', 'History']];
const LOG_TYPES = [['note', 'Note'], ['decision', 'Decision'], ['shipped', 'Shipped'], ['blocker', 'Blocker']];
const WHAT = { create: 'Created', edit: 'Edited', restore: 'Restored', import: 'Imported' };
const FIELD_LABEL = { title: 'Title', status: 'Status', venue: 'Venue', deadline: 'Deadline', co_authors: 'Co-authors', tags: 'Tags', brief: 'Brief', next_step: 'Next step', projects: 'Projects' };
const enc = encodeURIComponent;
const sizeWords = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const toList = (v) => (Array.isArray(v) ? v : []);

const panel = (id) => h('div', { class: 'pj-panel', id: `pp-panel-${id}`, role: 'tabpanel', 'aria-labelledby': `pp-tab-${id}`, 'data-panel': id, hidden: true });
const block = (title, ...kids) => h('section', { class: 'pj-card-panel' }, h('div', { class: 'pj-block-head' }, h('h3', { class: 'pj-card-title', text: title })), ...kids);

export async function renderPage(ctx, ref) {
    const api = ctx.api;
    let item;
    try {
        item = await api(`/papers/${enc(ref)}`);
    } catch (e) {
        if (e.status !== 404) throw e;
        return h('div', { class: 'view projects pj-page papers' }, emptyState({ title: 'That paper is gone or never existed.', text: `There is no paper called ${ref}.`, iconName: 'papers', action: h('a', { class: 'btn quiet small', href: boardHref(), text: 'Back to the papers' }) }));
    }
    const base = `/papers/${enc(item.slug)}`;
    const page = { item, state: null, bar: null, justSaved: false };
    let tab = TABS.some(([k]) => k === ctx.route.query.get('tab')) ? ctx.route.query.get('tab') : 'overview';
    const dirty = () => Boolean(page.state && page.state.dirty());

    page.reload = async () => {
        try { page.item = await api(base); } catch (e) {
            if (e.status === 404) { toast('That paper is gone.', { kind: 'info' }); release(); navigate(boardHref(), { replace: true }); return; }
            if (e.status !== 401) toast(`Could not reload the paper. ${e.message}`, { kind: 'bad' });
            return;
        }
        paintHead(); paintRail(); paintHistory(); paintTabs();
        if (!dirty()) mountOverview();
    };

    /* ---- header and rail ---- */
    const head = h('header', { class: 'pj-hero', 'data-key': 'paper-header' });
    const rail = h('aside', { class: 'pj-rail', 'aria-label': 'Facts', 'data-key': 'rail' });
    const unsaved = h('p', { class: 'pj-unsaved', role: 'status', 'aria-live': 'polite', 'data-key': 'unsaved' });

    function paintHead() {
        const it = page.item;
        head.replaceChildren(
            h('nav', { class: 'pj-crumbs', 'aria-label': 'Breadcrumb' }, h('a', { class: 'pj-back', href: boardHref(), 'data-key': 'back-to-board' }, icon('prev'), h('span', { text: 'All papers' }))),
            h('div', { class: 'pj-hero-row' }, h('div', { class: 'pj-hero-main' },
                h('h2', { class: 'pj-h1', 'data-key': 'paper-title', text: it.title }),
                h('p', { class: 'pj-hero-line' }, h('span', { 'data-key': 'status' }, paperDot(it.status), h('span', { text: STATUS[it.status] || it.status })),
                    it.venue ? h('span', { class: 'muted', 'data-key': 'venue', text: it.venue }) : null,
                    it.deadline ? h('span', { class: 'muted', 'data-key': 'deadline', text: deadlineWords(it) }) : null),
                it.next_step ? h('p', { class: 'pj-hero-summary', 'data-key': 'hero-next', text: `Next: ${clip(it.next_step, 200)}` }) : null)),
            unsaved);
    }

    function paintRail() {
        const it = page.item;
        const rows = [
            it.co_authors.length ? ['Co-authors', it.co_authors.join(', ')] : null,
            it.tags.length ? ['Tags', it.tags.map((t) => `#${t}`).join(' ')] : null,
            ['Edited', ago(it.updated_at), when(it.updated_at)], ['Revision', String(it.rev)],
        ].filter(Boolean);
        rail.replaceChildren(h('section', { class: 'pj-fact', 'data-key': 'rail-facts' },
            h('dl', { class: 'pj-dl' }, rows.flatMap(([k, v, tip]) => [h('dt', { text: k }), h('dd', { title: tip || null, text: v })])),
            it.projects.length ? h('p', { class: 'pj-inline' }, it.projects.map((p) => h('a', { class: 'pj-textlink', href: href('projects', [p.slug]), 'data-key': 'linked-project', text: p.title || p.slug }))) : null,
            it.entity_id ? h('p', { class: 'pj-inline' }, h('a', { class: 'pj-textlink', href: href('entities', [String(it.entity_id)]), 'data-key': 'entity-link', title: 'The entity that stands for this paper in links and the graph', text: 'Entity' })) : null));
    }

    /* ---- Overview ---- */
    const overviewEl = h('div', { class: 'pj-formwrap', 'data-section': 'overview' });
    function mountOverview() {
        const it = page.item;
        const state = formState({ ...it, co_authors: toList(it.co_authors), tags: toList(it.tags), projects: it.projects.map((p) => p.slug) }, { texts: ['title', 'status', 'venue', 'deadline', 'next_step', 'brief'], lines: ['co_authors', 'tags', 'projects'] });
        const bar = saveBar({ label: 'Save changes', key: 'save:overview' });
        const touch = () => { bar.setDirty(state.dirty()); paintUnsaved(); };
        const line = (name, help, attrs = {}) => { const el = textInput(name, it[name], attrs); state.f[name] = el; return field(FIELD_LABEL[name], el, help); };
        const status = h('select', { name: 'status', 'data-key': 'f-status' }, STATUSES.map(([k, text]) => h('option', { value: k, text })));
        status.value = it.status;
        state.f.status = status;
        const brief = area('brief', it.brief, 6, { maxlength: '1500' });
        state.f.brief = brief;
        const lines = (name, help, rows = 3) => { const el = area(name, toList(name === 'projects' ? it.projects.map((p) => p.slug) : it[name]).join('\n'), rows); state.f[name] = el; return field(FIELD_LABEL[name], el, help); };
        const form = h('form', {
            class: 'pj-form', novalidate: true, 'data-key': 'form:overview', 'aria-label': 'Overview', oninput: touch, onchange: touch,
            onsubmit: async (event) => {
                event.preventDefault();
                bar.err.textContent = '';
                const body = state.changes();
                if (!Object.keys(body).length) { toast('Nothing changed', { kind: 'info' }); return; }
                bar.busy(true);
                try {
                    const res = await api(base, { method: 'PATCH', body });
                    toast(res.status === 'unchanged' ? 'Nothing changed' : 'Changes saved', { kind: res.status === 'unchanged' ? 'info' : 'good' });
                    page.justSaved = true; page.state = null;
                    await page.reload();
                } catch (e) {
                    if (e.status === 401) return;
                    bar.fail(e.message); bar.busy(false);
                    const bad = e.data && e.data.field && form.querySelector(`[name="${e.data.field}"]`);
                    if (bad) bad.focus();
                }
            },
        },
        field('Brief', brief, 'What the paper is, where it stands, what to watch for. At most 1500 characters: an agent reads it first.'),
        h('div', { class: 'group-grid' }, line('title', null), field('Status', status), line('venue', 'Like "CHI 2027".'), line('deadline', 'A date like 2027-03-01. Never guessed: leave empty if unknown.', { placeholder: 'YYYY-MM-DD' })),
        line('next_step', 'What to do next.'),
        h('div', { class: 'group-grid' }, lines('co_authors', 'One name per line.'), lines('tags', 'One per line (lowercased).'), lines('projects', 'One project slug per line (see Projects).')),
        bar.el);
        overviewEl.replaceChildren(form);
        page.state = state; page.bar = bar;
        if (page.justSaved) { bar.saved(); page.justSaved = false; }
        paintUnsaved();
    }
    function paintUnsaved() { unsaved.textContent = dirty() ? 'Unsaved changes in Overview.' : ''; unsaved.hidden = !dirty(); }

    /* ---- Files (read only) ---- */
    const filesEl = h('div', { 'data-key': 'files' });
    const viewer = h('div', { class: 'pp-viewer', 'data-key': 'file-view', 'aria-live': 'polite' });
    let filesLoaded = false;
    async function loadFiles() {
        if (filesLoaded) return;
        filesLoaded = true;
        filesEl.replaceChildren(h('p', { class: 'muted', text: 'Loading…' }));
        try {
            const t = await api(`${base}/files`);
            const list = h('ul', { class: 'pp-tree pj-plain', 'data-key': 'tree' }, t.files.map((f) => {
                const depth = f.path.replace(/\/$/, '').split('/').length - 1;
                const name = f.path.replace(/\/$/, '').split('/').pop();
                if (f.kind === 'dir') return h('li', { class: `pp-dir pp-d${Math.min(depth, 6)}`, text: `${name}/` });
                return h('li', { class: `pp-file-row pp-d${Math.min(depth, 6)}` }, h('button', { type: 'button', class: 'pp-open', 'data-path': f.path, 'data-key': 'open-file', onclick: () => openFile(f.path) }, h('span', { text: name }), h('span', { class: 'muted', text: ` ${sizeWords(f.size)}${f.kind === 'binary' ? ' · binary' : ''}` })));
            }));
            filesEl.replaceChildren(block(`Files, ${plural(t.count, 'entry', 'entries')}`,
                h('p', { class: 'muted pj-hist-note', text: 'The paper folder in the hub\'s Papers-Hub clone. Read only here: agents change files through the paper_files tool, and every change is a git commit.' }),
                ...(t.warnings || []).map((w) => h('p', { class: 'error', text: w })), list, viewer));
        } catch (e) {
            filesLoaded = false;
            if (e.status === 401) return;
            filesEl.replaceChildren(e.status === 503 || e.status === 404
                ? emptyState({ title: 'No files to show.', text: e.message, iconName: 'info' })
                : errorState({ err: e, what: 'The files', retry: loadFiles }));
        }
    }
    async function openFile(path) {
        viewer.replaceChildren(h('p', { class: 'muted', text: 'Loading…' }));
        try {
            const r = await api(`${base}/file?path=${enc(path)}`);
            viewer.replaceChildren(h('h4', { class: 'pp-file-name', text: path }),
                h('p', { class: 'muted pj-hist-note', text: `${sizeWords(r.size)}${r.total_lines != null ? ` · ${plural(r.total_lines, 'line')}` : ''} · sha256 ${r.sha256.slice(0, 12)}` }),
                r.content == null ? h('p', { class: 'muted', text: r.note }) : h('pre', { class: 'pp-file', 'data-key': 'file-content', tabindex: '0', text: r.content }),
                r.truncated ? h('p', { class: 'muted', text: r.note || 'Cut: the file is longer.' }) : null);
        } catch (e) { if (e.status !== 401) viewer.replaceChildren(h('p', { class: 'error', text: e.message })); }
    }

    /* ---- Log ---- */
    const logEl = h('div', { 'data-key': 'log' });
    let logLoaded = false;
    async function loadLog() {
        try {
            const data = await api(`${base}/log?limit=50`);
            const type = h('select', { name: 'type', 'aria-label': 'Entry type', 'data-key': 'log-type' }, LOG_TYPES.map(([k, text]) => h('option', { value: k, text })));
            const text = area('text', '', 3, { 'aria-label': 'Log entry', placeholder: 'A decision, what shipped, what is blocked…', maxlength: '5000' });
            const err = h('p', { class: 'error', role: 'alert', 'data-key': 'log-error' });
            const add = button({ text: 'Add entry', type: 'submit', 'data-key': 'log-add' });
            const form = h('form', {
                class: 'pj-form', novalidate: true,
                onsubmit: async (event) => {
                    event.preventDefault();
                    err.textContent = '';
                    if (!text.value.trim()) { err.textContent = 'Write something first.'; return; }
                    add.disabled = true;
                    try { await api(`${base}/log`, { method: 'POST', body: { text: text.value, type: type.value } }); toast('Entry added', { kind: 'good' }); await page.reload(); await loadLog(); } catch (e) { if (e.status !== 401) err.textContent = e.message; add.disabled = false; }
                },
            }, h('div', { class: 'group-grid' }, field('Type', type)), field('Entry', text, 'Stamped now and by you; it can never be edited or removed.'), err, add);
            logEl.replaceChildren(block(`Log, ${plural(data.total, 'entry', 'entries')}`, form,
                data.entries.length ? h('ol', { class: 'rev-list pj-timeline' }, data.entries.map((e) => h('li', { class: 'rev', 'data-id': String(e.id) }, h('span', { class: 'pj-tl-dot', 'aria-hidden': 'true' }),
                    h('div', { class: 'rev-main' }, h('p', { class: 'rev-title' }, h('span', { text: cap(e.type) }), h('span', { class: 'rev-when' }, h('time', { datetime: e.at, title: when(e.at), text: ago(e.at) }))),
                        h('p', { class: 'rev-what pp-logtext', text: e.text }), h('p', { class: 'muted', text: `by ${actorName(e.actor)}` }))))) : h('p', { class: 'muted pj-none', 'data-key': 'no-log', text: 'Nothing logged yet.' })));
            logLoaded = true;
        } catch (e) { if (e.status !== 401) logEl.replaceChildren(errorState({ err: e, what: 'The log', retry: loadLog })); }
    }

    /* ---- History ---- */
    const histEl = h('div', { class: 'pj-histwrap', 'data-key': 'history' });
    let comparing = null;
    function paintHistory() {
        if (comparing) return;
        const it = page.item;
        histEl.replaceChildren(h('section', { class: 'pj-card-panel', 'aria-labelledby': 'pp-history-title' },
            h('div', { class: 'pj-block-head' }, h('h3', { id: 'pp-history-title', class: 'pj-card-title', text: `History, ${plural(it.history.length, 'revision')}` })),
            h('p', { class: 'muted pj-hist-note', text: `Every change is kept; restoring adds a new revision. Added ${when(it.created_at)}, last changed ${ago(it.updated_at)} by ${actorName(it.updated_by)}.` }),
            h('ol', { class: 'rev-list pj-timeline', reversed: true }, it.history.map((r) => h('li', { class: `rev${r.current ? ' current' : ''}`, 'data-rev': String(r.rev) },
                h('span', { class: 'pj-tl-dot', 'aria-hidden': 'true' }),
                h('div', { class: 'rev-main' },
                    h('p', { class: 'rev-title' }, h('span', { text: `Revision ${r.rev}` }), r.current ? h('span', { class: 'pj-tl-current', text: 'Current' }) : null, h('span', { class: 'rev-when' }, h('time', { datetime: r.at, title: when(r.at), text: ago(r.at) }))),
                    h('p', { class: 'rev-what', text: `${WHAT[r.source] || cap(r.source)} by ${actorName(r.actor)}${r.note ? `: ${r.note}` : ''}` })),
                r.current ? null : h('div', { class: 'rev-actions' },
                    button({ text: 'Compare', variant: 'ghost', size: 'small', label: `Compare revision ${r.rev} with the current one`, onClick: () => compare(r.rev) }),
                    button({ text: 'Restore', variant: 'ghost', size: 'small', label: `Restore revision ${r.rev}`, onClick: () => restore(r.rev) })))))));
    }
    async function restore(rev) {
        if (dirty()) { toast('Save or discard your changes first: restoring replaces the fields.', { kind: 'info' }); return; }
        if (!(await confirmDialog({ title: `Restore revision ${rev}?`, body: `The facts of revision ${rev} become current, as a new revision. What you see now stays in the history.`, confirm: 'Restore' }))) return;
        try {
            const res = await api(`${base}/restore`, { method: 'POST', body: { rev } });
            toast(res.status === 'unchanged' ? 'That revision is the same as the current one' : `Revision ${rev} restored`, { kind: res.status === 'unchanged' ? 'info' : 'good' });
            comparing = null; page.state = null;
            await page.reload();
        } catch (e) { if (e.status !== 401) toast(`Could not restore. ${e.message}`, { kind: 'bad' }); }
    }
    async function compare(rev) {
        comparing = rev;
        histEl.replaceChildren(h('p', { class: 'muted', text: 'Loading…' }));
        try {
            const older = await api(`${base}?rev=${rev}`);
            const cur = page.item;
            const show = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'object' ? x.slug : x)).join(', ') : v == null ? '' : String(v));
            const lines = Object.keys(FIELD_LABEL).flatMap((k) => {
                const a = show(older[k]); const b = show(cur[k]);
                if (a === b) return [];
                return [...(a ? [['del', `${FIELD_LABEL[k]}: ${a}`]] : []), ...(b ? [['add', `${FIELD_LABEL[k]}: ${b}`]] : [])];
            });
            const back = button({ text: 'Back to the history', variant: 'ghost', size: 'small', iconName: 'prev', 'data-key': 'compare-back', onClick: () => { comparing = null; paintHistory(); } });
            histEl.replaceChildren(h('section', { class: 'pj-card-panel' },
                h('div', { class: 'compare-top' }, back, button({ text: `Restore revision ${rev}`, variant: 'quiet', size: 'small', onClick: () => restore(rev) })),
                h('h3', { text: `Revision ${rev} and the current one` }),
                h('div', { class: 'diff diff-plain' }, lines.length ? lines.map(([k, text]) => h('p', { class: k }, k === 'add' ? hidden('Added: ') : hidden('Removed: '), text)) : h('p', { class: 'note', text: 'This revision and the current one hold the same facts.' }))));
            back.focus();
        } catch (e) { comparing = null; if (e.status !== 401) histEl.replaceChildren(errorState({ err: e, what: 'That revision', retry: () => compare(rev) })); }
    }

    /* ---- delete (menu) ---- */
    const menu = h('details', { class: 'pj-menu', 'data-key': 'paper-menu' });
    const menuClose = (event) => { if (!menu.contains(event.target)) menu.open = false; };
    document.addEventListener('click', menuClose);
    async function removePaper() {
        menu.open = false;
        try {
            const pre = await api(`${base}/delete-preview`);
            const c = pre.counts;
            const ok = await confirmDialog({ title: 'Delete this paper record?', body: `The record, its ${plural(c.log, 'log entry', 'log entries')}, ${plural(c.revisions, 'revision')} and ${plural(c.links, 'link')} go for good. The files stay in git.`, confirm: 'Delete the record', danger: true });
            if (!ok) return;
            await api(base, { method: 'DELETE', body: { confirm: true } });
            toast('Paper record deleted', { kind: 'good' });
            release(); navigate(boardHref());
        } catch (e) { if (e.status !== 401) toast(`Could not delete. ${e.message}`, { kind: 'bad' }); }
    }
    menu.append(h('summary', { class: 'btn quiet icon-only', 'aria-label': 'More actions for this paper', 'data-key': 'paper-menu-button' }, icon('more')),
        h('div', { class: 'pj-menu-list', role: 'group', 'aria-label': 'Paper actions' },
            button({ text: 'Delete the record', variant: 'ghost', iconName: 'trash', 'data-key': 'delete-paper', onClick: removePaper })));

    /* ---- tabs ---- */
    const panels = Object.fromEntries(TABS.map(([k]) => [k, panel(k)]));
    panels.overview.append(overviewEl); panels.files.append(filesEl); panels.log.append(logEl); panels.history.append(histEl);
    const countOf = { log: () => page.item.log_total, history: () => page.item.history.length };
    const tabEls = TABS.map(([id, label]) => h('button', {
        type: 'button', role: 'tab', class: 'vtab', id: `pp-tab-${id}`, 'data-key': `tab:${id}`, 'aria-controls': `pp-panel-${id}`, tabindex: '-1', 'aria-selected': 'false', onclick: () => show(id),
    }, h('span', { text: label }), countOf[id] ? h('span', { class: 'vcount', 'data-count': id }) : null));
    function paintTabs() { for (const [id, fn] of Object.entries(countOf)) { const el = tabEls[TABS.findIndex(([k]) => k === id)].querySelector('.vcount'); if (el) el.textContent = String(fn()); } }
    function show(id, { focus = false } = {}) {
        tab = TABS.some(([k]) => k === id) ? id : 'overview';
        TABS.forEach(([k], i) => { const on = k === tab; tabEls[i].setAttribute('aria-selected', String(on)); tabEls[i].tabIndex = on ? 0 : -1; panels[k].hidden = !on; });
        setQuery({ tab: tab === 'overview' ? '' : tab });
        if (tab === 'files') loadFiles();
        if (tab === 'log' && !logLoaded) loadLog();
        if (focus) tabEls[TABS.findIndex(([k]) => k === tab)].focus();
    }
    const tabs = h('div', { class: 'vtabs pj-tabs', role: 'tablist', 'aria-label': 'Paper sections' }, tabEls, h('span', { class: 'pp-menuwrap' }, menu));
    tabs.addEventListener('keydown', (event) => {
        const i = tabEls.indexOf(document.activeElement);
        const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabEls.length - 1 }[event.key];
        if (i < 0 || j === undefined) return;
        event.preventDefault();
        const target = tabEls[(j + tabEls.length) % tabEls.length];
        target.focus(); target.click();
    });

    paintHead(); paintRail(); mountOverview(); paintHistory(); paintTabs();
    const root = h('div', { class: 'view projects pj-page papers', 'data-slug': item.slug }, head, rail, h('div', { class: 'pj-body' }, tabs, h('div', { class: 'pj-panels' }, Object.values(panels))));
    show(tab);

    const guard = async (to) => {
        if (!dirty()) return true;
        if (to.name === 'papers' && to.parts[0] && to.parts[0].toLowerCase() === page.item.slug) return true;
        return confirmDialog({ title: 'Leave without saving?', body: 'You have unsaved changes in the Overview of this paper. They are lost if you leave.', confirm: 'Leave', cancel: 'Stay', danger: true });
    };
    const onUnload = (event) => { if (dirty()) { event.preventDefault(); event.returnValue = ''; } };
    function release() { clearGuard(guard); window.removeEventListener('beforeunload', onUnload); document.removeEventListener('click', menuClose); }
    setGuard(guard);
    window.addEventListener('beforeunload', onUnload);
    ctx.onCleanup(release);
    return root;
}
