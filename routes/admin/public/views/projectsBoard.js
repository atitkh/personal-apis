// The Projects home: stats on top (counts, published vs private, stale, commits over 30 days, what needs details, machines not in the
// registry), the status strip that doubles as the status filter, filter chips, search, sort, quick add, and the board: one column per
// status with a rich card per project. A card opens the project's own page (#/projects/<slug>).
//   #/projects?status=active|paused|idea|shipped|archived & vis=published|private & act=recent|stale|needs|unlinked & cat=<category name> & sort=touched|name|edited & q=words
//   #/projects?new=1   opens the quick add form (the palette uses it)
// The list rows carry no notes or page text; the stats endpoint adds the machine names and commits per project (admin only, no private text).
import {
    h, icon, button, plural, ago, when, emptyState, toast, openDrawer } from '../ui.js';
import { href, navigate } from '../router.js';
import { manageCategories } from './projectsCategories.js';
import {
    STATUSES, STATUS, VIS, STALE_DAYS, isStale, machineChip, healthOf, projectHref, slugify, fieldError, CODE_FIELD,
    field, textInput, choiceGroup, naHas, repoError, NO_TOKEN } from './projectsKit.js';

const ACT = [['recent', 'Recently touched'], ['stale', `Stale ${STALE_DAYS}+ days`], ['needs', 'Needs details'], ['unlinked', 'Unlinked machines']];
const SORTS = [['touched', 'Recently touched'], ['edited', 'Recently edited'], ['name', 'Name']];
// A missing repo or location is a gap only when it applies (the project's `na` list says what does not).
const needsDetails = (p) => (!p.repo_count && !naHas(p, 'no_repo')) || (!p.location_count && !naHas(p, 'no_location'));

// What the project page's "All projects" link and back button return to: the board as it was left (filters kept).
let lastQuery = {};
export const boardHref = () => href('projects', [], lastQuery);
let quickOpen = false;
export const closeQuick = () => { quickOpen = false; };
let side = null; // the Find Gitea repos drawer
let archivedOpen = false; // the Archived section under the board stays open across re-renders

// Touched = the newest of the last Gitea commit, the last log note and the last edit of the record.
const stamp = (p) => Math.max(...[p.last_touched_at, p.last_log_at, p.updated_at].map((t) => Date.parse(t) || 0));
function sorter(sort) {
    if (sort === 'name') return (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    if (sort === 'edited') return (a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0);
    return (a, b) => stamp(b) - stamp(a) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
}

/* ---------- the pieces of a card ---------- */

// What is missing, in a few words, for the card's one quiet meta row. Gaps the project marked N/A are not gaps (healthOf knows).
// The next step has its own line and an unregistered machine shows in warning text, so neither is repeated here.
const SHORT = { repo: 'repo', location: 'location', page: 'public page' };
function missingOf(p) {
    const items = healthOf({ repos: p.repo_count, locations: p.location_count, unlinked: p.unlinked_hosts || 0, next_step: p.next_step, status: p.status, published: p.published, has_page: p.has_page, na: p.na });
    return items.filter((i) => !i.ok && !i.na && SHORT[i.id]).map((i) => SHORT[i.id]);
}

// A card: the title, one line of what matters (the next step, else the summary), one quiet meta row. The link to the Where it lives tab
// only shows on hover or focus; the whole card opens the project.
function card(p, hosts, showNeeds) {
    const link = h('a', { class: 'row-link pj-title', href: projectHref(p.slug), 'data-key': `project:${p.slug}` }, p.title);
    const stale = isStale(p);
    const shown = hosts.slice(0, 2);
    const missing = showNeeds ? missingOf(p) : [];
    const cats = (p.categories || []).slice(0, 2);
    const context = p.next_step ? h('p', { class: 'pj-context', 'data-key': 'next-step' }, h('span', { class: 'pj-context-label', text: 'Next: ' }), p.next_step)
        : p.summary ? h('p', { class: 'pj-context', 'data-key': 'summary', text: p.summary })
            : (p.status === 'active' || p.status === 'paused' ? h('p', { class: 'pj-context is-missing', text: 'No next step yet' }) : null);
    const meta = [
        ...cats.map((c) => h('span', { class: 'pj-cat', 'data-key': 'category-chip', text: c })),
        (p.categories || []).length > 2 ? h('span', { title: p.categories.slice(2).join(', '), text: `+${p.categories.length - 2}` }) : null,
        p.last_touched_at ? h('span', { class: `pj-touched${stale ? ' is-stale' : ''}`, 'data-key': 'touched', title: when(p.last_touched_at), text: `Touched ${ago(p.last_touched_at)}` })
            : h('span', { class: 'pj-touched', text: `Edited ${ago(p.updated_at)}`, title: when(p.updated_at) }),
        p.open_prs ? h('span', { 'data-key': 'open-prs', title: 'Open pull requests in its Gitea repos', text: plural(p.open_prs, 'open PR') }) : null,
        hosts.length ? h('span', { class: 'pj-machines', 'data-key': 'machines' },
            shown.map((m) => machineChip(m)).flatMap((el, i) => (i ? [', ', el] : [el])), hosts.length > shown.length ? ` +${hosts.length - shown.length}` : null) : null,
        missing.length ? h('span', { class: 'pj-needs', 'data-key': 'needs', text: `Needs ${missing.join(', ')}` }) : null,
        !p.published ? h('span', { class: 'pj-private', 'data-key': 'private-mark', title: 'Not on the public site', text: 'Private' }) : null,
    ].filter(Boolean);
    return h('li', { class: `pj-card is-${p.status}${stale ? ' is-stale' : ''}`, 'data-slug': p.slug, onclick: (event) => { if (!event.target.closest('a, button')) link.click(); } },
        h('div', { class: 'pj-card-head' }, link,
            h('a', { class: 'pj-quick-link', href: projectHref(p.slug, 'where'), 'data-key': 'card-where', 'aria-label': `Where ${p.title} lives`, text: 'Where it lives' })),
        context,
        h('p', { class: 'pj-meta' }, meta.flatMap((el, i) => (i ? [' · ', el] : [el]))));
}

/* ---------- stats ---------- */

// A figure: a large number with a small caption under it. No box; a figure that filters the board is a link.
// The longer caption is the tooltip, so a figure is one short line: a number and its name.
function figure({ value, label, sub, to, current, key, tone, minor }) {
    const body = [h('span', { class: 'stat-value', text: String(value) }), h('span', { class: 'stat-label', text: label })];
    return h('li', { class: `stat-tile pj-tile${tone ? ` is-${tone}` : ''}${minor ? ' is-minor' : ''}`, 'data-key': key },
        to ? h('a', { class: 'pj-tile-link', href: to, title: sub || null, 'aria-current': current ? 'true' : null }, body) : h('div', { class: 'pj-tile-link', title: sub || null }, body));
}

function statsHeader(all, stats, f, query) {
    const t = stats ? stats.totals : null;
    const count = (pred) => all.filter(pred).length;
    const n = {
        projects: t ? t.projects : all.length,
        active: t ? t.by_status.active : count((p) => p.status === 'active'),
        published: t ? t.published : count((p) => p.published),
        stale: t ? t.stale : count(isStale),
        needs: t ? t.needs_details : count(needsDetails),
        unlinked: t ? t.unlinked_hosts : all.reduce((s, p) => s + (p.unlinked_hosts || 0), 0),
    };
    const commits = t ? t.commits_30d : null;
    const machines = stats ? stats.machines : [];
    const to = (patch) => href('projects', [], query(patch));
    const only = (patch) => to({ status: '', vis: '', act: '', q: '', ...patch }); // a figure is a view of its own: it drops the other filters
    // The figures are one line: a number and its name each; the two quieter ones (commits, machines) trail them in muted type.
    const figures = h('ul', { class: 'stat-grid pj-stats', 'data-key': 'stats' },
        figure({ value: n.projects, label: 'Projects', sub: `${n.active} active`, key: 'stat:total', to: only({}) }),
        figure({ value: n.published, label: 'Published', sub: `${n.projects - n.published} private`, key: 'stat:published', to: only({ vis: 'published' }), current: f.vis === 'published' }),
        figure({ value: n.needs, label: 'Needs details', sub: 'a repo or location missing', key: 'stat:needs', to: only({ act: 'needs' }), current: f.act === 'needs', tone: '' }),
        figure({ value: n.stale, label: 'Stale', sub: `active, untouched ${STALE_DAYS}+ days`, key: 'stat:stale', to: only({ act: 'stale' }), current: f.act === 'stale', tone: n.stale ? 'warn' : '' }),
        figure({ value: commits == null ? '-' : commits, label: 'Commits, 30 days', sub: t && t.read_repos ? `${plural(t.read_repos, 'repo')} read from Gitea` : 'Gitea not read yet', key: 'stat:commits', minor: true }),
        figure({ value: n.unlinked, label: 'Unlinked machines', sub: machines.length ? `of ${plural(machines.length, 'registered machine')}` : 'legacy host text', key: 'stat:unlinked', to: only({ act: 'unlinked' }), current: f.act === 'unlinked', tone: n.unlinked ? 'warn' : '', minor: true }));

    // The status filter: plain text links with a dot, the current one underlined. Same hooks as before (strip, chip:<status>).
    const counts = Object.fromEntries(STATUSES.map(([k]) => [k, count((p) => p.status === k)]));
    const strip = h('nav', { class: 'pj-strip', 'aria-label': 'Filter by status' }, h('ul', {},
        h('li', {}, h('a', { class: 'pj-strip-link', href: to({ status: '' }), 'data-key': 'chip:', 'aria-current': f.status === '' ? 'true' : null },
            h('span', { text: 'All' }), h('span', { class: 'pj-strip-n', text: String(all.length) }))),
        STATUSES.map(([k, label]) => h('li', {}, h('a', { class: `pj-strip-link is-${k}`, href: to({ status: k }), 'data-key': `chip:${k}`, 'aria-current': f.status === k ? 'true' : null },
            h('span', { class: `pj-dot is-${k}`, 'aria-hidden': 'true' }), h('span', { text: label }), h('span', { class: 'pj-strip-n', text: String(counts[k]) }))))));
    return { figures, strip };
}

/* ---------- the toolbar ---------- */

// One quiet row: search, three filters and the sort as plain selects (each keeps its place in the URL), a Clear link when a filter is on.
function toolbar(f, all, query, cats) {
    const n = (pred) => all.filter(pred).length;
    const pick = (key, label, options, current, param) => {
        const el = h('select', { name: key, 'aria-label': label, 'data-key': `f-${key}`, onchange: (event) => navigate(href('projects', [], query({ [param]: event.target.value }))) },
            options.map(([k, text]) => h('option', { value: k, text })));
        el.value = current;
        return el;
    };
    const counts = { recent: n((p) => p.last_touched_at), stale: n(isStale), needs: n(needsDetails), unlinked: n((p) => p.unlinked_hosts > 0) };
    const vis = pick('vis', 'Filter by visibility', [['', 'Any visibility'], ...VIS.map(([k, label]) => [k, `${label}, ${n((p) => (k === 'published') === Boolean(p.published))}`])], f.vis, 'vis');
    const act = pick('act', 'Filter by state', [['', 'Any state'], ...ACT.map(([k, label]) => [k, `${label}, ${counts[k]}`])], f.act, 'act');
    const cat = cats.length ? pick('cat', 'Filter by category', [['', 'Any category'], ...cats.map((c) => [c.name, `${c.name}, ${n((p) => (p.categories || []).includes(c.name))}`])], f.cat, 'cat') : null;
    const sort = pick('sort', 'Sort projects', SORTS.map(([k, label]) => [k, `Sort: ${label}`]), f.sort, 'sort');
    sort.dataset.key = 'p-sort';
    sort.onchange = (event) => navigate(href('projects', [], query({ sort: event.target.value === 'touched' ? '' : event.target.value })));
    const search = h('input', { type: 'search', name: 'q', value: f.q, placeholder: 'Search projects', 'aria-label': 'Search projects by title, summary, category, next step or notes', 'data-key': 'p-search', enterkeyhint: 'search', autocomplete: 'off' });
    const searchForm = h('form', { class: 'search-form', role: 'search', onsubmit: (event) => { event.preventDefault(); navigate(href('projects', [], query({ q: search.value.trim() }))); } },
        icon('search', 'search-icon'), search);
    const any = Boolean(f.vis || f.act || f.cat || f.q);
    return h('div', { class: 'pj-toolbar' },
        searchForm, h('div', { class: 'pj-filters' }, vis, act, cat, sort),
        any ? h('a', { class: 'pj-clear', href: href('projects', [], query({ vis: '', act: '', cat: '', q: '' })), 'data-key': 'clear-filters', text: 'Clear filters' }) : null);
}

/* ---------- quick add ---------- */

function quickAdd(ctx, cats) {
    const title = textInput('title', '', { maxlength: '120', placeholder: 'Project title', 'aria-label': 'Title' });
    const picked = choiceGroup({ name: 'categories', legend: 'Categories (optional)', options: cats.map((c) => ({ value: c.name, label: c.name })), key: 'qa-cat' });
    const status = h('select', { name: 'status', 'data-key': 'f-status' }, STATUSES.map(([k, label]) => h('option', { value: k, text: label })));
    status.value = 'idea';
    const next = textInput('next_step', '', { maxlength: '500', placeholder: 'The one thing to do next' });
    const slugIn = textInput('slug', '', { maxlength: '40', placeholder: 'made from the title' });
    const slugHelp = h('p', { class: 'help', 'data-key': 'slug-help', 'aria-live': 'polite' });
    const paintSlug = () => { slugHelp.textContent = `The address of the project in the hub: ${slugIn.value.trim() || slugify(title.value) || 'made from the title'}. It cannot be changed later.`; };
    title.addEventListener('input', paintSlug);
    slugIn.addEventListener('input', paintSlug);
    paintSlug();
    const err = h('p', { class: 'error', role: 'alert' });
    const save = button({ text: 'Add project', type: 'submit', iconName: 'plus', 'data-key': 'pj-create' });
    const form = h('form', {
        class: 'pj-quick', novalidate: true, 'data-key': 'quick-add', 'aria-label': 'New project',
        onsubmit: async (event) => {
            event.preventDefault();
            err.replaceChildren();
            save.disabled = true;
            try {
                if (!title.value.trim()) throw fieldError('Give it a title.', 'title');
                const body = { title: title.value.trim(), status: status.value };
                if (slugIn.value.trim()) body.slug = slugIn.value.trim();
                if (picked.get().length) body.categories = picked.get();
                if (next.value.trim()) body.next_step = next.value.trim();
                const res = await ctx.api('/projects', { method: 'POST', body });
                toast('Project added');
                quickOpen = false;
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
    h('div', { class: 'pj-quick-grid' }, field('Title', title), field('Status', status), field('Next step (optional)', next), field('Slug (optional)', slugIn)),
    cats.length ? picked : null,
    slugHelp, err,
    h('div', { class: 'pj-quick-actions' }, save, button({ text: 'Cancel', variant: 'quiet', onClick: () => { quickOpen = false; form.remove(); } })));
    return { form, focus: () => title.focus() };
}

/* ---------- Gitea: find repos, refresh all ---------- */

// Gitea repos no project lists yet, each with the projects its name looks like. Linking adds the repo to that project's repos
// (host Gitea, owner, name); nothing links by itself and nothing is written to Gitea.
function findRepos(ctx) {
    if (side) return;
    const body = h('div', {}, h('p', { class: 'muted', text: 'Asking Gitea…' }));
    // Linking several repos in a row keeps the drawer open; the board behind it refreshes once, when the drawer closes.
    let linkedAny = false;
    const handle = openDrawer({
        title: 'Find Gitea repos', subtitle: 'Repos that no project lists yet', content: body, wide: true,
        onClose: () => { if (side === handle) side = null; if (linkedAny) ctx.rerender(); },
        returnFocus: () => document.querySelector('[data-key="board-menu-button"]'),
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
            linkedAny = true;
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

/* ---------- the board ---------- */

function column(key, label, rows, hostsOf, showNeeds, bare) {
    return h('section', { class: `pj-col is-${key}${bare ? ' is-bare' : ''}`, 'data-status': key, 'aria-labelledby': `pj-g-${key}` },
        h('h2', { id: `pj-g-${key}`, class: 'pj-col-head' }, h('span', { class: `pj-dot is-${key}`, 'aria-hidden': 'true' }), h('span', { text: label }), h('span', { class: 'pj-col-n', text: String(rows.length) })),
        h('ul', { class: 'pj-col-body' }, rows.map((p) => card(p, hostsOf(p), showNeeds))));
}

export async function renderBoard(ctx) {
    const q = ctx.route.query;
    const f = {
        status: STATUS[q.get('status')] ? q.get('status') : '',
        vis: VIS.some(([k]) => k === q.get('vis')) ? q.get('vis') : '',
        act: ACT.some(([k]) => k === q.get('act')) ? q.get('act') : '',
        cat: (q.get('cat') || '').slice(0, 40),
        sort: SORTS.some(([k]) => k === q.get('sort')) ? q.get('sort') : 'touched',
        q: (q.get('q') || '').trim().slice(0, 80),
    };
    lastQuery = Object.fromEntries(Object.entries(f).filter(([k, v]) => v && !(k === 'sort' && v === 'touched')));
    const query = (patch) => ({ ...lastQuery, ...patch });

    // Words typed in the search also look in the notes and the next step on the server, so a project is found by what is written in it.
    const [data, stats, matched, catalog] = await Promise.all([
        ctx.api('/projects?limit=200'),
        ctx.api('/projects/stats').catch((e) => { if (e.status === 401) throw e; return null; }),
        f.q ? ctx.api(`/projects?limit=200&q=${encodeURIComponent(f.q)}`).then((r) => new Set(r.projects.map((p) => p.slug)), () => null) : null,
        ctx.api('/projects/categories').then((r) => r.categories, (e) => { if (e.status === 401) throw e; return []; }),
    ]);
    const extra = stats ? stats.projects : {};
    const rows = data.projects.map((p) => ({ ...p, commits_30d: extra[p.slug] ? extra[p.slug].commits_30d : null }));
    const hostsOf = (p) => (extra[p.slug] ? extra[p.slug].hosts : []);

    const needle = f.q.toLowerCase();
    const shown = rows.filter((p) => (!f.status || p.status === f.status)
        && (!f.vis || (f.vis === 'published') === Boolean(p.published))
        && (f.act !== 'recent' || p.last_touched_at) && (f.act !== 'stale' || isStale(p)) && (f.act !== 'needs' || needsDetails(p)) && (f.act !== 'unlinked' || p.unlinked_hosts > 0)
        && (!f.cat || (p.categories || []).includes(f.cat))
        && (!needle || (matched ? matched.has(p.slug) : [p.title, p.slug, p.summary, (p.categories || []).join(' '), p.next_step].some((t) => t && String(t).toLowerCase().includes(needle)))))
        .sort(sorter(f.sort));
    const filtered = Boolean(f.status || f.vis || f.act || f.cat || f.q);

    const addButton = button({ text: 'New project', iconName: 'plus', 'data-key': 'new-project', onClick: () => openQuick() });
    // The less used actions sit in one overflow menu next to the primary button.
    const menu = h('details', { class: 'pj-menu', 'data-key': 'board-menu' });
    const item = (text, key, onClick) => button({ text, variant: 'ghost', 'data-key': key, onClick: (event) => { menu.open = false; onClick(event); } });
    menu.append(h('summary', { class: 'btn quiet', 'aria-label': 'More actions', 'data-key': 'board-menu-button' }, h('span', { text: 'More' }), icon('more')),
        h('div', { class: 'pj-menu-list', role: 'group', 'aria-label': 'Projects actions' },
            item('Manage categories', 'manage-categories', () => manageCategories(ctx, { onChange: () => ctx.rerender() })),
            item('Find Gitea repos', 'find-repos', () => findRepos(ctx)),
            item('Refresh Gitea', 'refresh-all', (event) => refreshAll(ctx, event.currentTarget))));
    menu.addEventListener('keydown', (event) => { if (event.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); } });
    const menuClose = (event) => { if (!menu.contains(event.target)) menu.open = false; };
    document.addEventListener('click', menuClose);
    ctx.onCleanup(() => document.removeEventListener('click', menuClose));

    const quickSlot = h('div', { class: 'pj-quick-slot' });
    function openQuick() {
        if (quickSlot.firstChild) { quickSlot.querySelector('input').focus(); return; }
        quickOpen = true;
        const qa = quickAdd(ctx, catalog);
        quickSlot.append(qa.form);
        qa.focus();
    }

    let body;
    if (!rows.length) {
        body = emptyState({ title: 'No projects yet.', text: 'Add one, or have the portfolio file imported from the hub (it files each portfolio project here).', iconName: 'projects', action: button({ text: 'New project', size: 'small', iconName: 'plus', 'data-key': 'empty-new', onClick: () => openQuick() }) });
    } else if (!shown.length) {
        body = emptyState({ title: 'No project matches.', text: 'Try other words or clear a filter.', iconName: 'search', action: h('a', { class: 'btn quiet small', href: href('projects'), text: 'Show every project' }) });
    } else if (f.status) {
        body = h('section', { class: `pj-flat is-${f.status}`, 'data-status': f.status, 'aria-label': STATUS[f.status] },
            h('ul', { class: 'pj-grid' }, shown.map((p) => card(p, hostsOf(p), f.act === 'needs'))));
    } else {
        // The first four statuses are the board; Archived is a collapsed section under it, so the columns always fit the page.
        const cols = STATUSES.filter(([k]) => k !== 'archived' && shown.some((p) => p.status === k));
        const old = shown.filter((p) => p.status === 'archived');
        const archived = old.length ? h('details', { class: 'pj-archived', 'data-key': 'archived-toggle', open: archivedOpen || null, ontoggle: (event) => { archivedOpen = event.currentTarget.open; } },
            h('summary', {}, h('span', { text: 'Archived' }), h('span', { class: 'pj-strip-n', text: String(old.length) })),
            h('div', { class: 'pj-archived-body' }, column('archived', 'Archived', old, hostsOf, f.act === 'needs', true))) : null;
        body = h('div', { class: 'pj-board-wrap' },
            cols.length ? h('div', { class: 'pj-board', 'data-key': 'board' }, cols.map(([k, label]) => column(k, label, shown.filter((p) => p.status === k), hostsOf, f.act === 'needs'))) : null,
            archived);
    }

    // The header row: the status filter on the left, the primary action, the overflow menu and (from the shell) Switch off on the right.
    const top = rows.length ? statsHeader(rows, stats, f, query) : null;
    const countEl = h('p', { class: 'note pj-count', 'aria-live': 'polite', 'data-key': 'p-count', text: `${filtered ? `${shown.length} of ` : ''}${plural(rows.length, 'project')}${data.total > rows.length ? `, the first ${rows.length} of ${data.total}` : ''}.` });
    const node = h('div', { class: 'view projects pj-home' },
        h('header', { class: 'page-header pj-topbar' },
            h('div', { class: 'page-header-main' }, top ? top.strip : null),
            h('div', { class: 'page-header-actions' }, addButton, menu)),
        top ? h('div', { class: 'pj-figrow' }, top.figures, countEl) : null,
        quickSlot,
        rows.length ? toolbar(f, rows, query, catalog) : null,
        body);

    ctx.onCleanup(() => { if (side) { const s = side; side = null; s.close(true); } });
    if (q.get('new') === '1') { quickOpen = true; navigate(href('projects'), { replace: true }); } else if (quickOpen) setTimeout(openQuick, 0);
    return node;
}
