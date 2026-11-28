// One project as its own page: #/projects/<slug> (deep-linkable; ?tab=where|activity|public|notes|history opens a tab). Header (title, status,
// categories, publish switch with the lint result, last touched, repo and machine chips, Refresh Gitea, an overflow menu with Delete) over
// real panels: Overview (with the Brief), Where it lives, Activity, Public page, Log, Notes, History. Each form panel saves on its own and says so; leaving the
// page with unsaved edits asks first (router guard + beforeunload). Browser back returns to the board with its filters.
import {
    h, icon, button, plural, ago, when, emptyState, toast, confirmDialog, deleteDialog, toggleSwitch } from '../ui.js';
import { href, navigate, setGuard, clearGuard, setQuery } from '../router.js';
import { STATUSES, STATUS, statusDot, askLint, projectHref, clip } from './projectsKit.js';
import { boardHref, closeQuick } from './projectsBoard.js';
import {
    tabPanel, nextSection, detailsSection, briefSection, logSection, healthSection, factsSection, summarySection, previewSection, whereSection, activitySection, publicSection, publishSection, notesSection, historySection } from './projectsPanels.js';

const TABS = [['overview', 'Overview'], ['where', 'Where it lives'], ['activity', 'Activity'], ['public', 'Public page'], ['log', 'Log'], ['notes', 'Notes'], ['history', 'History']];
const SECTION_LABEL = { brief: 'the brief', next: 'the next step', details: 'Overview', where: 'Where it lives', public: 'the Public page', log: 'the new log entry', notes: 'Notes' };
const enc = encodeURIComponent;

export async function renderPage(ctx, slug) {
    closeQuick();
    const api = ctx.api;
    const base = `/projects/${enc(slug)}`;
    let item;
    try {
        item = await api(base);
    } catch (e) {
        if (e.status !== 404) throw e;
        return h('div', { class: 'view projects pj-page' }, emptyState({
            title: 'That project is gone or never existed.', text: `There is no project called ${slug}.`, iconName: 'projects',
            action: h('a', { class: 'btn quiet small', href: boardHref(), text: 'Back to the projects' }),
        }));
    }
    const [lint, ents, catalog, ts] = await Promise.all([
        api(`${base}/lint`).then((r) => r.findings, () => null),
        api('/entities?limit=200').then((r) => r.entities, () => null),
        api('/projects/categories').then((r) => r.categories, () => []),
        api('/entities/tailscale').then((r) => r.devices, () => []),
    ]);
    const tsOf = new Map((ts || []).map((d) => [d.id, { online: d.online, last_seen: d.last_seen }]));

    const page = {
        item, lint, api, categories: catalog,
        reg: (ents || []).filter((e) => e.kind === 'device' || e.kind === 'network').map((e) => ({ id: e.id, kind: e.kind, name: e.name, aliases: e.aliases || [], ...(tsOf.has(e.id) ? tsOf.get(e.id) : {}) })),
        sections: [],
        anyDirty: () => page.sections.some((s) => s.dirty()),
    };
    let tab = TABS.some(([k]) => k === ctx.route.query.get('tab')) ? ctx.route.query.get('tab') : 'overview';

    /* ---- saving ---- */

    // A PATCH of the fields one panel owns. Findings in the public text ask for a confirm (the API answers 409 until confirm is sent).
    page.patch = async (body) => {
        try {
            return await api(base, { method: 'PATCH', body });
        } catch (e) {
            if (e.status !== 409 || e.code !== 'lint') throw e;
            if (!(await askLint(e.data.findings, 'Save anyway'))) return null;
            return api(base, { method: 'PATCH', body: { ...body, confirm: true } });
        }
    };

    let reloading = null;
    // Fetches the project again and redraws: `force` (a section, or 'all') is rebuilt even with edits, the others only when clean.
    page.reload = async (force) => {
        const run = async () => {
            try {
                const [fresh, l] = await Promise.all([api(base), api(`${base}/lint`).then((r) => r.findings, () => null)]);
                page.item = fresh; page.lint = l;
            } catch (e) {
                if (e.status === 404) { toast('That project is gone.', { kind: 'info' }); release(); navigate(boardHref(), { replace: true }); return; }
                if (e.status !== 401) toast(`Could not reload the project. ${e.message}`, { kind: 'bad' });
                return;
            }
            for (const s of page.sections) s.repaint(force === 'all' || s === force);
            paintTabs();
            paintUnsaved();
        };
        reloading = (reloading || Promise.resolve()).then(run);
        return reloading;
    };

    page.show = (id, { focus = false } = {}) => {
        tab = TABS.some(([k]) => k === id) ? id : 'overview';
        TABS.forEach(([k], i) => {
            const on = k === tab;
            tabEls[i].setAttribute('aria-selected', String(on));
            tabEls[i].tabIndex = on ? 0 : -1;
            panels[k].hidden = !on;
        });
        setQuery({ tab: tab === 'overview' ? '' : tab });
        if (focus) tabEls[TABS.findIndex(([k]) => k === tab)].focus();
    };

    page.refresh = async (btn) => {
        if (btn) btn.disabled = true;
        try {
            const r = await api(`${base}/refresh`, { method: 'POST', body: {} });
            const bad = r.repos.filter((x) => !x.ok).length;
            toast(!r.configured ? 'The hub has no Gitea token' : bad ? `Refreshed, ${plural(bad, 'repo')} could not be read` : 'Refreshed', { kind: !r.configured || bad ? 'info' : 'good' });
            await page.reload();
        } catch (e) {
            if (e.status !== 401) toast(`Could not refresh. ${e.message}`, { kind: 'bad' });
        } finally { if (btn) btn.disabled = false; }
    };

    // The switch. Unpublish: one call. Publish: the findings (if any) are confirmed first; the API checks again and may answer 409
    // when the text changed since, which is confirmed the same way.
    async function setPublished(to) {
        if (sectionOf('public').dirty()) { toast('Save or discard your changes to the public page first: publishing reads the saved text.', { kind: 'info' }); await page.reload(); return; }
        const send = (confirm) => api(base, { method: 'PATCH', body: { published: to, ...(confirm ? { confirm: true } : {}) } });
        const lintNow = page.lint;
        try {
            if (to === 1 && lintNow && lintNow.length) {
                if (!(await askLint(lintNow, 'Publish anyway'))) { await page.reload(); return; }
                await send(true);
            } else {
                try { await send(false); } catch (e) {
                    if (to !== 1 || e.status !== 409 || e.code !== 'lint') throw e;
                    if (!(await askLint(e.data.findings, 'Publish anyway'))) { await page.reload(); return; }
                    await send(true);
                }
            }
        } catch (e) {
            if (e.status === 401) return;
            toast(e.message, { kind: 'bad' });
            await page.reload();
            return;
        }
        toast(to ? 'Published' : 'Unpublished', { kind: 'good' });
        await page.reload();
    }
    page.publishSwitch = (key) => {
        const sw = toggleSwitch({
            checked: Boolean(page.item.published), label: page.item.published ? 'Published: switch off to unpublish' : 'Publish to the public site', key,
            onChange: async (to) => { sw.disabled = true; try { await setPublished(to ? 1 : 0); } finally { sw.disabled = false; } },
        });
        return sw;
    };

    async function deleteIt() {
        let pre;
        try { pre = await api(`${base}/delete-preview`); } catch (e) { if (e.status !== 401) toast(`Could not check what a delete would take. ${e.message}`, { kind: 'bad' }); return; }
        const out = await deleteDialog({
            title: `Delete ${pre.label}?`,
            goes: [`The project ${pre.label}${pre.published ? ' (it is marked published)' : ''}`, plural(pre.counts.revisions, 'revision'), plural(pre.counts.links, 'link')],
            stays: ['Anything outside this hub: the repos, the files on your machines and the portfolio file itself'],
            run: (o) => api(base, { method: 'DELETE', body: { confirm: true, backup: o.backup } }),
        });
        if (!out) return;
        toast(`Deleted ${out.label}`);
        release();
        navigate(boardHref(), { replace: true });
    }

    /* ---- the header ---- */

    const sectionOf = (id) => page.sections.find((s) => s.id === id);
    const head = h('header', { class: 'pj-hero', 'data-key': 'project-header' });
    const unsaved = h('p', { class: 'pj-unsaved', role: 'status', 'aria-live': 'polite', 'data-key': 'unsaved' });
    function paintUnsaved() {
        const names = page.sections.filter((s) => s.dirty()).map((s) => SECTION_LABEL[s.id]).filter(Boolean);
        unsaved.textContent = names.length ? `Unsaved changes in ${names.join(', ')}.` : '';
        unsaved.hidden = !names.length;
    }

    const menuClose = (event) => { if (!menu.contains(event.target)) menu.open = false; };
    const menu = h('details', { class: 'pj-menu', 'data-key': 'project-menu' });
    function buildMenu() {
        const summary = h('summary', { class: 'btn quiet icon-only', 'aria-label': 'More actions for this project', 'data-key': 'project-menu-button' }, icon('more'));
        const item = (text, iconName, onClick, extra = {}) => button({ text, variant: 'ghost', iconName, onClick: () => { menu.open = false; onClick(); }, ...extra });
        menu.replaceChildren(summary, h('div', { class: 'pj-menu-list', role: 'group', 'aria-label': 'Project actions' },
            item('Copy link to this page', 'copy', async () => {
                try { await navigator.clipboard.writeText(`${location.origin}${location.pathname}${projectHref(page.item.slug)}`); toast('Link copied', { kind: 'good' }); } catch (e) { toast('Could not copy the link', { kind: 'bad' }); }
            }),
            item('Open the history', 'history', () => page.show('history', { focus: true })),
            h('hr', { class: 'pj-menu-sep' }),
            item('Delete permanently…', 'trash', deleteIt, { 'data-key': 'project-delete' })));
    }
    menu.addEventListener('keydown', (event) => { if (event.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); } });
    document.addEventListener('click', menuClose);
    buildMenu();

    const headSection = {
        el: head, dirty: () => false,
        repaint() {
            const it = page.item;
            const status = h('select', {
                class: `pj-status-select is-${it.status}`, name: 'status', 'aria-label': 'Status', 'data-key': 'status-select',
                onchange: async (event) => {
                    const to = event.target.value;
                    try { await api(base, { method: 'PATCH', body: { status: to } }); toast(`Status: ${STATUS[to]}`, { kind: 'good' }); } catch (e) { if (e.status !== 401) toast(`Could not change the status. ${e.message}`, { kind: 'bad' }); }
                    await page.reload();
                },
            }, STATUSES.map(([k, label]) => h('option', { value: k, text: label })));
            status.value = it.status;
            const lint = page.lint;
            // The lint result is a quiet line: only a finding (or a check that could not run) is coloured.
            const lintChip = lint == null ? h('span', { class: 'pj-lintchip is-found', 'data-key': 'lint-chip', title: 'The check for private details could not run', text: 'Check unavailable' })
                : lint.length ? h('span', { class: 'pj-lintchip is-found', 'data-key': 'lint-chip', text: plural(lint.length, 'private detail') })
                    : h('span', { class: 'pj-lintchip is-clean', 'data-key': 'lint-chip', title: 'No private addresses, hosts, paths or keys in the saved public text', text: 'Public text clean' });
            head.replaceChildren(
                h('nav', { class: 'pj-crumbs', 'aria-label': 'Breadcrumb' }, h('a', { class: 'pj-back', href: boardHref(), 'data-key': 'back-to-board' }, icon('prev'), h('span', { text: 'All projects' }))),
                h('div', { class: 'pj-hero-row' },
                    h('div', { class: 'pj-hero-main' },
                        h('h2', { class: 'pj-h1', 'data-key': 'project-title', text: it.title }),
                        h('p', { class: 'pj-hero-line' },
                            h('span', { class: 'pj-statuswrap' }, statusDot(it.status), status),
                            h('span', { class: 'pj-pubbox', 'data-key': 'publish-head' }, page.publishSwitch('publish-switch'), h('span', { class: 'pj-switch-text', text: it.published ? 'Published' : 'Private' })),
                            h('span', { class: 'muted pj-hero-touched', 'data-key': 'touched', title: it.last_touched_at ? when(it.last_touched_at) : '', text: it.last_touched_at ? `Touched ${ago(it.last_touched_at)}` : `Edited ${ago(it.updated_at)}` }),
                            lintChip),
                        it.summary ? h('p', { class: 'pj-hero-summary', 'data-key': 'hero-summary', text: clip(it.summary, 220) }) : null),
                    h('div', { class: 'pj-hero-actions' },
                        button({ text: 'Refresh Gitea', variant: 'ghost', size: 'small', 'data-key': 'refresh-project', onClick: (event) => page.refresh(event.currentTarget) }), menu)),
                unsaved);
        },
    };
    page.sections.push(headSection);
    headSection.repaint();

    /* ---- the tabs and panels ---- */

    const panels = Object.fromEntries(TABS.map(([k]) => [k, tabPanel(k)]));
    const add = (s) => { page.sections.push(s); return s; };
    const brief = add(Object.assign(briefSection(page), { id: 'brief' }));
    const next = add(Object.assign(nextSection(page), { id: 'next' }));
    const details = add(Object.assign(detailsSection(page), { id: 'details' }));
    const health = add(healthSection(page));
    const facts = add(factsSection(page));
    const summary = add(summarySection(page));
    const preview = add(previewSection(page));
    const where = add(Object.assign(whereSection(page), { id: 'where' }));
    const activity = add(activitySection(page));
    const publish = add(publishSection(page));
    const pub = add(Object.assign(publicSection(page), { id: 'public' }));
    const log = add(Object.assign(logSection(page), { id: 'log' }));
    const notes = add(Object.assign(notesSection(page), { id: 'notes' }));
    const history = add(historySection(page));
    // One calm column: the next step, health, activity, where and when, notes, and the key facts (read, with Edit).
    panels.overview.append(h('div', { class: 'pj-overview' }, brief.el, next.el, health.el, summary.el, h('aside', { class: 'pj-rail', 'aria-label': 'Facts', 'data-key': 'rail' }, facts.el), preview.el, details.el));
    panels.where.append(where.el);
    panels.activity.append(activity.el);
    panels.public.append(publish.el, pub.el);
    panels.log.append(log.el);
    panels.notes.append(notes.el);
    panels.history.append(history.el);

    const countOf = { where: () => page.item.locations.length + page.item.deployments.length, activity: () => page.item.repos.length, history: () => page.item.history.length, log: () => page.item.log_total || 0 };
    const tabEls = TABS.map(([id, label]) => h('button', {
        type: 'button', role: 'tab', class: 'vtab', id: `pj-tab-${id}`, 'data-key': `tab:${id}`, 'aria-controls': `pj-panel-${id}`, tabindex: '-1', 'aria-selected': 'false',
        onclick: () => page.show(id),
    }, h('span', { text: label }), countOf[id] ? h('span', { class: 'vcount', 'data-count': id }) : null));
    function paintTabs() { for (const [id, fn] of Object.entries(countOf)) { const el = tabEls[TABS.findIndex(([k]) => k === id)].querySelector('.vcount'); if (el) el.textContent = String(fn()); } }
    page.paintTabs = paintTabs;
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
    void [brief, log, next, details, health, facts, summary, preview, where, activity, publish, pub, notes, history];

    const root = h('div', { class: 'view projects pj-page', 'data-slug': page.item.slug }, head, h('div', { class: 'pj-body' }, tabs, h('div', { class: 'pj-panels' }, Object.values(panels))));
    paintTabs();
    paintUnsaved();
    page.show(tab);

    // Unsaved edits: any input marks the page; leaving asks first.
    let tick = 0;
    const mark = () => { clearTimeout(tick); tick = setTimeout(paintUnsaved, 0); };
    for (const type of ['input', 'change', 'click']) root.addEventListener(type, mark);
    const guard = async (to) => {
        if (!page.anyDirty()) return true;
        if (to.name === 'projects' && to.parts[0] && to.parts[0].toLowerCase() === page.item.slug) return true;
        return confirmDialog({ title: 'Leave without saving?', body: `You have unsaved changes on this page (${page.sections.filter((s) => s.dirty()).map((s) => SECTION_LABEL[s.id]).filter(Boolean).join(', ')}). They are lost if you leave.`, confirm: 'Leave', cancel: 'Stay', danger: true });
    };
    const onUnload = (event) => { if (page.anyDirty()) { event.preventDefault(); event.returnValue = ''; } };
    function release() { clearGuard(guard); window.removeEventListener('beforeunload', onUnload); document.removeEventListener('click', menuClose); }
    setGuard(guard);
    window.addEventListener('beforeunload', onUnload);
    ctx.onCleanup(() => { release(); clearTimeout(tick); });
    return root;
}

export { href };
