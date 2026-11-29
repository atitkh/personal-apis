// One machine as its own page: #/machines/<id | name | alias | slug> (?tab=hosts|specs|tailscale|history opens a tab). A header (name, the
// online dot in words, kind, site, the role) and a facts rail (the fields it has, aliases, its entity) over real panels:
//   Hosts      the projects with a location or a deployment on this machine (computed from the projects, never stored)
//   Specs      the fields as a form: role, OS, CPU, RAM, GPU, storage, site, owner, access notes, vault item name. Any may stay empty.
//   Tailscale  admin only: what the sync knows (state, last seen, hostname, tailnet name, OS, exit node, tailnet addresses)
//   History    every change, with Compare and Restore (restoring adds a new revision)
// The name, aliases, kind and description belong to the entity (Entities). Leaving the Specs form with unsaved edits asks first.
import { h, icon, button, plural, ago, when, emptyState, errorState, toast, confirmDialog, actorName, hidden } from '../ui.js';
import { href, navigate, setGuard, clearGuard, setQuery } from '../router.js';
import { tsDot, tsWords } from './tailscaleUi.js';
import { field, textInput, area, formState, saveBar, fieldError, cap, clip, statusDot, SECRET_HELP, STATUS } from './projectsKit.js';
import { boardHref, SITES, SITE } from './machinesBoard.js';

const TABS = [['hosts', 'Hosts'], ['specs', 'Specs'], ['tailscale', 'Tailscale'], ['history', 'History']];
const FIELD_LABEL = { role: 'Role', os: 'Operating system', cpu: 'CPU', ram: 'RAM', gpu: 'GPU', storage: 'Storage', site: 'Site', owner: 'Owner', access_notes: 'Access notes', vault_ref: 'Vault item' };
const SPEC_TEXTS = ['role', 'os', 'cpu', 'ram', 'gpu', 'storage', 'site', 'owner', 'access_notes', 'vault_ref'];
const WHAT = { create: 'Created', edit: 'Edited', restore: 'Restored', import: 'Filled from the entity notes' };
const enc = encodeURIComponent;
const isWeb = (u) => /^https?:\/\//i.test(String(u || ''));
const hostOnly = (u) => String(u || '').replace(/^https?:\/\//i, '').replace(/\/$/, '').slice(0, 60);

const panel = (id) => h('div', { class: 'pj-panel', id: `mc-panel-${id}`, role: 'tabpanel', 'aria-labelledby': `mc-tab-${id}`, 'data-panel': id, hidden: true });
const block = (title, ...kids) => h('section', { class: 'pj-card-panel' }, h('div', { class: 'pj-block-head' }, h('h3', { class: 'pj-card-title', text: title })), ...kids);

export async function renderPage(ctx, ref) {
    const api = ctx.api;
    let item;
    try {
        item = await api(`/machines/${enc(ref)}`);
    } catch (e) {
        if (e.status !== 404 && e.status !== 409) throw e;
        return h('div', { class: 'view projects pj-page machines' }, emptyState({
            title: e.status === 409 ? 'More than one machine has that name.' : 'That machine is gone or never existed.',
            text: e.status === 409 ? 'Open it from the list.' : `There is no machine called ${ref}.`, iconName: 'device',
            action: h('a', { class: 'btn quiet small', href: boardHref(), text: 'Back to the machines' }),
        }));
    }
    const base = `/machines/${item.id}`;
    const page = { item, state: null, bar: null, justSaved: false };
    let tab = TABS.some(([k]) => k === ctx.route.query.get('tab')) ? ctx.route.query.get('tab') : 'hosts';
    const dirty = () => Boolean(page.state && page.state.dirty());

    page.reload = async () => {
        try { page.item = await api(base); } catch (e) {
            if (e.status === 404) { toast('That machine is gone.', { kind: 'info' }); release(); navigate(boardHref(), { replace: true }); return; }
            if (e.status !== 401) toast(`Could not reload the machine. ${e.message}`, { kind: 'bad' });
            return;
        }
        paintHead(); paintRail(); paintHosts(); paintTailscale(); paintHistory(); paintTabs();
        if (!dirty()) mountSpecs();
    };

    /* ---- header and rail ---- */

    const head = h('header', { class: 'pj-hero', 'data-key': 'machine-header' });
    const rail = h('aside', { class: 'pj-rail mc-rail', 'aria-label': 'Facts', 'data-key': 'rail' });
    const unsaved = h('p', { class: 'pj-unsaved', role: 'status', 'aria-live': 'polite', 'data-key': 'unsaved' });
    const menu = h('details', { class: 'pj-menu', 'data-key': 'machine-menu' });
    const menuClose = (event) => { if (!menu.contains(event.target)) menu.open = false; };
    document.addEventListener('click', menuClose);
    menu.addEventListener('keydown', (event) => { if (event.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); } });

    function paintHead() {
        const it = page.item;
        const item2 = (text, iconName, onClick, extra = {}) => button({ text, variant: 'ghost', iconName, onClick: () => { menu.open = false; onClick(); }, ...extra });
        menu.replaceChildren(h('summary', { class: 'btn quiet icon-only', 'aria-label': 'More actions for this machine', 'data-key': 'machine-menu-button' }, icon('more')),
            h('div', { class: 'pj-menu-list', role: 'group', 'aria-label': 'Machine actions' },
                item2('Open the entity', 'next', () => navigate(href('entities', [String(it.entity_id)])), { 'data-key': 'open-entity' }),
                item2('Open the history', 'history', () => show('history', { focus: true }))));
        head.replaceChildren(
            h('nav', { class: 'pj-crumbs', 'aria-label': 'Breadcrumb' }, h('a', { class: 'pj-back', href: boardHref(), 'data-key': 'back-to-board' }, icon('prev'), h('span', { text: 'All machines' }))),
            h('div', { class: 'pj-hero-row' },
                h('div', { class: 'pj-hero-main' },
                    h('h2', { class: 'pj-h1', 'data-key': 'machine-name', text: it.name }),
                    h('p', { class: 'pj-hero-line' },
                        it.online === null && !it.last_seen ? h('span', { class: 'muted', 'data-key': 'ts-words', text: 'Not tracked by Tailscale' }) : h('span', { 'data-key': 'ts-words' }, tsDot(it.online, it.last_seen), h('span', { text: tsWords(it.online, it.last_seen) })),
                        h('span', { class: 'muted', text: cap(it.kind) }),
                        it.site ? h('span', { class: 'muted', 'data-key': 'site', text: SITE[it.site] }) : null),
                    it.role ? h('p', { class: 'pj-hero-summary', 'data-key': 'hero-role', text: clip(it.role, 220) }) : null),
                h('div', { class: 'pj-hero-actions' }, menu)),
            unsaved);
    }

    function paintRail() {
        const it = page.item;
        const rows = [
            ...['os', 'cpu', 'ram', 'gpu', 'storage', 'owner'].filter((k) => it[k]).map((k) => [FIELD_LABEL[k], it[k]]),
            it.aliases.length ? ['Also called', it.aliases.join(', ')] : null,
            ['Projects', plural(it.hosts ? it.hosts.count : it.host_count, 'project')],
            ['Edited', ago(it.updated_at), when(it.updated_at)],
            ['Revision', String(it.rev)],
        ].filter(Boolean);
        rail.replaceChildren(h('section', { class: 'pj-fact', 'data-key': 'rail-facts' },
            h('dl', { class: 'pj-dl' }, rows.flatMap(([k, v, tip]) => [h('dt', { text: k }), h('dd', { title: tip || null, text: v })])),
            it.description ? h('p', { class: 'muted mc-desc', 'data-key': 'entity-notes', text: it.description }) : null,
            h('p', { class: 'pj-inline' }, h('a', { class: 'pj-textlink', href: href('entities', [String(it.entity_id)]), 'data-key': 'entity-link', title: 'The name, other names and description are kept on the entity', text: 'Entity' }))));
    }

    /* ---- Hosts ---- */

    const hostsEl = h('div', { 'data-key': 'hosts' });
    function paintHosts() {
        const hs = page.item.hosts;
        const projects = hs.projects;
        hostsEl.replaceChildren(block(`Hosts, ${plural(hs.count, 'project')}`,
            h('p', { class: 'muted pj-hist-note', text: 'Worked out from the projects whose locations or deployments name this machine. Change them on the project page.' }),
            projects.length ? h('ul', { class: 'pj-plain mc-hostlist' }, projects.map((p) => h('li', { class: 'mc-host', 'data-slug': p.slug },
                h('p', { class: 'mc-host-title' }, statusDot(p.status), h('a', { class: 'row-link', href: href('projects', [p.slug], p.deployments.length && !p.locations.length ? null : { tab: 'where' }), 'data-key': 'host-project', text: p.title }),
                    h('span', { class: 'muted', text: ` ${STATUS[p.status] || p.status} · ${p.uses.map((u) => (u === 'location' ? 'code' : 'runs')).join(' and ')}` })),
                p.locations.map((l) => h('p', { class: 'mc-host-line', 'data-key': 'host-path' }, h('code', { text: l.path }), l.note ? h('span', { class: 'muted', text: ` ${l.note}` }) : null)),
                p.deployments.map((d) => h('p', { class: 'mc-host-line', 'data-key': 'host-deployment' },
                    d.url ? (isWeb(d.url) ? h('a', { href: d.url, target: '_blank', rel: 'noopener noreferrer', text: hostOnly(d.url) }) : h('span', { text: d.url })) : null,
                    d.port != null ? h('span', { class: 'muted', text: ` port ${d.port}` }) : null,
                    d.container ? h('span', { class: 'muted', text: ` container ${d.container}` }) : null,
                    d.note ? h('span', { class: 'muted', text: ` ${d.note}` }) : null))))) : h('p', { class: 'muted pj-none', 'data-key': 'no-hosts', text: 'No project has a location or deployment on this machine yet.' })));
    }

    /* ---- Specs ---- */

    const specsEl = h('div', { class: 'pj-formwrap', 'data-section': 'specs' });
    function mountSpecs() {
        const it = page.item;
        const state = formState(it, { texts: SPEC_TEXTS });
        const bar = saveBar({ label: 'Save changes', key: 'save:specs' });
        const touch = () => { bar.setDirty(state.dirty()); paintUnsaved(); };
        const line = (name, help, attrs = {}) => { const el = textInput(name, it[name], attrs); state.f[name] = el; return field(FIELD_LABEL[name], el, help); };
        const site = h('select', { name: 'site', 'data-key': 'f-site' }, h('option', { value: '', text: 'Not stated' }), SITES.map(([k, text]) => h('option', { value: k, text })));
        site.value = it.site || '';
        state.f.site = site;
        const notes = area('access_notes', it.access_notes, 3);
        state.f.access_notes = notes;
        const form = h('form', {
            class: 'pj-form', novalidate: true, 'data-key': 'form:specs', 'aria-label': 'Specs', oninput: touch, onchange: touch,
            onsubmit: async (event) => {
                event.preventDefault();
                bar.err.textContent = '';
                const body = state.changes();
                if (!Object.keys(body).length) { toast('Nothing changed', { kind: 'info' }); return; }
                bar.busy(true);
                try {
                    const res = await api(base, { method: 'PATCH', body });
                    toast(res.status === 'unchanged' ? 'Nothing changed' : 'Changes saved', { kind: res.status === 'unchanged' ? 'info' : 'good' });
                    page.justSaved = true;
                    page.state = null;
                    await page.reload();
                } catch (e) {
                    if (e.status === 401) return;
                    bar.fail(e.message);
                    bar.busy(false);
                    const bad = e.data && e.data.field && form.querySelector(`[name="${e.data.field}"]`);
                    if (bad) bad.focus();
                }
            },
        },
        h('p', { class: 'muted pj-hist-note', text: 'Every field is optional: leave what does not apply empty.' }),
        h('div', { class: 'group-grid' },
            line('role', 'What it is for, in a few words.'), line('os', null), line('cpu', null), line('ram', null), line('gpu', null), line('storage', null),
            field(FIELD_LABEL.site, site), line('owner', 'Who owns or looks after it.')),
        field(FIELD_LABEL.access_notes, notes, 'How to reach it, in plain words. Never a password, key or number: text that looks like one is refused.'),
        line('vault_ref', SECRET_HELP), bar.el);
        specsEl.replaceChildren(form);
        page.state = state;
        page.bar = bar;
        if (page.justSaved) { bar.saved(); page.justSaved = false; }
        paintUnsaved();
    }
    function paintUnsaved() { unsaved.textContent = dirty() ? 'Unsaved changes in Specs.' : ''; unsaved.hidden = !dirty(); }

    /* ---- Tailscale (admin only) ---- */

    const tsEl = h('div', { 'data-key': 'tailscale' });
    function paintTailscale() {
        const t = page.item.tailscale;
        const rows = t ? [
            ['State', tsWords(t.online, t.last_seen)], ['Last seen', t.last_seen ? when(t.last_seen) : 'never'], ['Last synced', when(t.synced_at)],
            ['Tailscale name', t.hostname || null], ['Tailnet name', t.dns_name || null], ['System', t.os || null], ['Exit node', t.exit_node ? 'Yes' : 'No'],
            ['Still listed', t.in_peer_list ? 'Yes' : 'No, not in the last peer list'], ['Tailnet addresses', t.ips.length ? t.ips.join(', ') : null],
        ].filter(([, v]) => v) : [];
        tsEl.replaceChildren(block('Tailscale',
            h('p', { class: 'muted pj-hist-note', text: 'Only this page shows the tailnet addresses: the API for agents, search and the graph carry the online state and last seen only.' }),
            t ? h('dl', { class: 'pj-dl mc-ts-dl' }, rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]))
                : h('p', { class: 'muted pj-none', 'data-key': 'ts-none', text: 'Tailscale does not know this machine: no sync has matched it (the sync is off, Tailscale is not on the host, or the name does not match a tailnet node).' })));
    }

    /* ---- History ---- */

    const histEl = h('div', { class: 'pj-histwrap', 'data-key': 'history' });
    let comparing = null;
    function paintHistory() {
        if (comparing) return;
        const it = page.item;
        histEl.replaceChildren(h('section', { class: 'pj-card-panel', 'aria-labelledby': 'mc-history-title' },
            h('div', { class: 'pj-block-head' }, h('h3', { id: 'mc-history-title', class: 'pj-card-title', text: `History, ${plural(it.history.length, 'revision')}` })),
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
        if (dirty()) { toast('Save or discard your changes first: restoring replaces the fields.', { kind: 'info' }); return; }
        if (!(await confirmDialog({ title: `Restore revision ${rev}?`, body: `The fields of revision ${rev} become current, as a new revision. What you see now stays in the history.`, confirm: 'Restore' }))) return;
        try {
            const res = await api(`${base}/restore`, { method: 'POST', body: { rev } });
            toast(res.status === 'unchanged' ? 'That revision is the same as the current one' : `Revision ${rev} restored`, { kind: res.status === 'unchanged' ? 'info' : 'good' });
            comparing = null;
            page.state = null;
            await page.reload();
        } catch (e) { if (e.status !== 401) toast(`Could not restore. ${e.message}`, { kind: 'bad' }); }
    }
    async function compare(rev) {
        comparing = rev;
        histEl.replaceChildren(h('p', { class: 'muted', text: 'Loading…' }));
        try {
            const older = await api(`${base}?rev=${rev}`);
            const cur = page.item;
            const lines = Object.keys(FIELD_LABEL).flatMap((k) => {
                const a = older[k] == null ? '' : String(older[k]);
                const b = cur[k] == null ? '' : String(cur[k]);
                if (a === b) return [];
                return [...(a ? [['del', `${FIELD_LABEL[k]}: ${a}`]] : []), ...(b ? [['add', `${FIELD_LABEL[k]}: ${b}`]] : [])];
            });
            const back = button({ text: 'Back to the history', variant: 'ghost', size: 'small', iconName: 'prev', 'data-key': 'compare-back', onClick: () => { comparing = null; paintHistory(); } });
            histEl.replaceChildren(h('section', { class: 'pj-card-panel' },
                h('div', { class: 'compare-top' }, back, button({ text: `Restore revision ${rev}`, variant: 'quiet', size: 'small', onClick: () => restore(rev) })),
                h('h3', { text: `Revision ${rev} and the current one` }),
                h('p', { class: 'note', text: lines.length ? 'Fields only in revision ' + rev + ' are struck through; values added since are marked with a plus.' : 'This revision and the current one hold the same fields.' }),
                h('div', { class: 'diff diff-plain' }, lines.map(([k, text]) => h('p', { class: k }, k === 'add' ? hidden('Added: ') : hidden('Removed: '), text)))));
            back.focus();
        } catch (e) {
            comparing = null;
            if (e.status !== 401) histEl.replaceChildren(errorState({ err: e, what: 'That revision', retry: () => compare(rev) }));
        }
    }

    /* ---- tabs ---- */

    const panels = Object.fromEntries(TABS.map(([k]) => [k, panel(k)]));
    panels.hosts.append(hostsEl);
    panels.specs.append(specsEl);
    panels.tailscale.append(tsEl);
    panels.history.append(histEl);
    const countOf = { hosts: () => page.item.hosts.count, history: () => page.item.history.length };
    const tabEls = TABS.map(([id, label]) => h('button', {
        type: 'button', role: 'tab', class: 'vtab', id: `mc-tab-${id}`, 'data-key': `tab:${id}`, 'aria-controls': `mc-panel-${id}`, tabindex: '-1', 'aria-selected': 'false', onclick: () => show(id),
    }, h('span', { text: label }), countOf[id] ? h('span', { class: 'vcount', 'data-count': id }) : null));
    function paintTabs() { for (const [id, fn] of Object.entries(countOf)) { const el = tabEls[TABS.findIndex(([k]) => k === id)].querySelector('.vcount'); if (el) el.textContent = String(fn()); } }
    function show(id, { focus = false } = {}) {
        tab = TABS.some(([k]) => k === id) ? id : 'hosts';
        TABS.forEach(([k], i) => { const on = k === tab; tabEls[i].setAttribute('aria-selected', String(on)); tabEls[i].tabIndex = on ? 0 : -1; panels[k].hidden = !on; });
        setQuery({ tab: tab === 'hosts' ? '' : tab });
        if (focus) tabEls[TABS.findIndex(([k]) => k === tab)].focus();
    }
    const tabs = h('div', { class: 'vtabs pj-tabs', role: 'tablist', 'aria-label': 'Machine sections' }, tabEls);
    tabs.addEventListener('keydown', (event) => {
        const i = tabEls.indexOf(document.activeElement);
        const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabEls.length - 1 }[event.key];
        if (i < 0 || j === undefined) return;
        event.preventDefault();
        const target = tabEls[(j + tabEls.length) % tabEls.length];
        target.focus();
        target.click();
    });

    paintHead(); paintRail(); paintHosts(); mountSpecs(); paintTailscale(); paintHistory(); paintTabs();
    const root = h('div', { class: 'view projects pj-page machines', 'data-id': String(item.id) }, head, rail, h('div', { class: 'pj-body' }, tabs, h('div', { class: 'pj-panels' }, Object.values(panels))));
    show(tab);

    const guard = async (to) => {
        if (!dirty()) return true;
        if (to.name === 'machines' && to.parts[0] && [String(page.item.id), page.item.slug].includes(to.parts[0].toLowerCase())) return true;
        return confirmDialog({ title: 'Leave without saving?', body: 'You have unsaved changes in the Specs of this machine. They are lost if you leave.', confirm: 'Leave', cancel: 'Stay', danger: true });
    };
    const onUnload = (event) => { if (dirty()) { event.preventDefault(); event.returnValue = ''; } };
    function release() { clearGuard(guard); window.removeEventListener('beforeunload', onUnload); document.removeEventListener('click', menuClose); }
    setGuard(guard);
    window.addEventListener('beforeunload', onUnload);
    ctx.onCleanup(release);
    return root;
}
