// The Machines home: a line of figures (machines, online, per site), the kind tabs that double as the kind filter, a quiet toolbar (search,
// site, online) and one card per machine: the online dot, the name, the role, the site, the OS and how many projects live or run on it.
// A card opens the machine's page (#/machines/<slug>). Fields a machine does not have are simply not drawn: nothing is marked missing.
//   #/machines?kind=device|network & site=home|lab|cloud|portable|none & online=1|0 & q=words
import { h, icon, plural, ago, emptyState } from '../ui.js';
import { href, navigate } from '../router.js';
import { tsDot, tsWords } from './tailscaleUi.js';
import { cap, clip } from './projectsKit.js';

export const SITES = [['home', 'Home'], ['lab', 'Lab'], ['cloud', 'Cloud'], ['portable', 'Portable']];
export const SITE = Object.fromEntries(SITES);
const KINDS = [['device', 'Devices'], ['network', 'Networks']];
const ONLINE = [['1', 'Online'], ['0', 'Offline']];

// What the machine page's "All machines" link returns to: the board as it was left.
let lastQuery = {};
export const boardHref = () => href('machines', [], lastQuery);

// The address of a machine's page: its slug while no other machine has it, else its id.
export const machineHref = (m, all = [], tab) => href('machines', [all.filter((x) => x.slug === m.slug).length > 1 ? String(m.id) : m.slug], tab && tab !== 'hosts' ? { tab } : null);

function card(m, all) {
    const link = h('a', { class: 'row-link pj-title', href: machineHref(m, all), 'data-key': `machine:${m.id}` }, m.name);
    const meta = [
        m.site ? h('span', { 'data-key': 'site', text: SITE[m.site] }) : null,
        h('span', { 'data-key': 'kind', text: cap(m.kind) }),
        m.os ? h('span', { 'data-key': 'os', text: clip(m.os, 40) }) : null,
        h('span', { 'data-key': 'host-count', title: 'Projects with a location or deployment on this machine', text: m.host_count ? plural(m.host_count, 'project') : 'No projects' }),
        m.online === false && m.last_seen ? h('span', { 'data-key': 'last-seen', text: `Last seen ${ago(m.last_seen)}` }) : null,
    ].filter(Boolean);
    return h('li', { class: `pj-card mc-card${m.online === false ? ' is-offline' : ''}`, 'data-id': String(m.id), onclick: (event) => { if (!event.target.closest('a, button')) link.click(); } },
        h('div', { class: 'pj-card-head' }, h('span', { class: 'mc-name' }, m.online === null ? null : tsDot(m.online, m.last_seen), link)),
        m.role ? h('p', { class: 'pj-context', 'data-key': 'role', text: m.role }) : null,
        h('p', { class: 'pj-meta' }, meta.flatMap((el, i) => (i ? [' · ', el] : [el]))));
}

function figure({ value, label, sub, to, current, key }) {
    const body = [h('span', { class: 'stat-value', text: String(value) }), h('span', { class: 'stat-label', text: label })];
    return h('li', { class: 'stat-tile pj-tile', 'data-key': key },
        to ? h('a', { class: 'pj-tile-link', href: to, title: sub || null, 'aria-current': current ? 'true' : null }, body) : h('div', { class: 'pj-tile-link', title: sub || null }, body));
}

export async function renderBoard(ctx) {
    const q = ctx.route.query;
    const f = {
        kind: KINDS.some(([k]) => k === q.get('kind')) ? q.get('kind') : '',
        site: SITES.some(([k]) => k === q.get('site')) || q.get('site') === 'none' ? q.get('site') : '',
        online: ONLINE.some(([k]) => k === q.get('online')) ? q.get('online') : '',
        q: (q.get('q') || '').trim().slice(0, 80),
    };
    lastQuery = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
    const query = (patch) => ({ ...lastQuery, ...patch });
    const to = (patch) => href('machines', [], query(patch));

    const data = await ctx.api('/machines?limit=200');
    const all = data.machines;
    const t = data.totals;
    const needle = f.q.toLowerCase();
    const shown = all.filter((m) => (!f.kind || m.kind === f.kind)
        && (!f.site || (f.site === 'none' ? !m.site : m.site === f.site))
        && (!f.online || (f.online === '1' ? m.online === true : m.online === false))
        && (!needle || [m.name, m.slug, m.kind, ...m.aliases, m.role, m.os, m.cpu, m.gpu, m.owner, m.site].some((x) => x && String(x).toLowerCase().includes(needle))));
    const filtered = Boolean(f.kind || f.site || f.online || f.q);

    const strip = h('nav', { class: 'pj-strip', 'aria-label': 'Filter by kind' }, h('ul', {},
        h('li', {}, h('a', { class: 'pj-strip-link', href: to({ kind: '' }), 'data-key': 'chip:', 'aria-current': f.kind === '' ? 'true' : null }, h('span', { text: 'All' }), h('span', { class: 'pj-strip-n', text: String(t.machines) }))),
        KINDS.map(([k, label]) => h('li', {}, h('a', { class: 'pj-strip-link', href: to({ kind: k }), 'data-key': `chip:${k}`, 'aria-current': f.kind === k ? 'true' : null },
            h('span', { text: label }), h('span', { class: 'pj-strip-n', text: String(k === 'device' ? t.devices : t.networks) }))))));
    const only = (patch) => to({ kind: '', site: '', online: '', q: '', ...patch });
    const figures = h('ul', { class: 'stat-grid pj-stats', 'data-key': 'stats' },
        figure({ value: t.machines, label: 'Machines', sub: `${t.devices} devices, ${t.networks} networks`, key: 'stat:total', to: only({}) }),
        t.tracked ? figure({ value: t.online, label: 'Online', sub: `of ${t.tracked} Tailscale knows`, key: 'stat:online', to: only({ online: '1' }), current: f.online === '1' }) : null,
        SITES.filter(([k]) => t.by_site[k]).map(([k, label]) => figure({ value: t.by_site[k], label, key: `stat:${k}`, to: only({ site: k }), current: f.site === k })));

    const pick = (key, label, options, current) => {
        const el = h('select', { name: key, 'aria-label': label, 'data-key': `f-${key}`, onchange: (event) => navigate(href('machines', [], query({ [key]: event.target.value }))) },
            [['', label], ...options].map(([k, text]) => h('option', { value: k, text })));
        el.value = current;
        return el;
    };
    const search = h('input', { type: 'search', name: 'q', value: f.q, placeholder: 'Search machines', 'aria-label': 'Search machines', autocomplete: 'off', 'data-key': 'f-q' });
    const searchForm = h('form', { class: 'search-form', role: 'search', onsubmit: (event) => { event.preventDefault(); navigate(href('machines', [], query({ q: search.value.trim() }))); } }, search);
    const form = h('div', { class: 'pj-toolbar mc-toolbar' }, searchForm,
        h('div', { class: 'pj-filters' }, pick('site', 'Any site', [...SITES, ['none', 'No site']], f.site), pick('online', 'Any state', ONLINE, f.online)),
        filtered ? h('a', { class: 'pj-clear', href: href('machines'), 'data-key': 'clear-filters', text: 'Clear filters' }) : null);

    let body;
    if (!all.length) body = emptyState({ title: 'No machines yet.', text: 'A machine appears here when a device or a network is added in Entities (or accepted from Tailscale).', iconName: 'device', action: h('a', { class: 'btn quiet small', href: href('entities'), text: 'Open Entities' }) });
    else if (!shown.length) body = emptyState({ title: 'No machine matches.', text: 'Try other words or clear a filter.', iconName: 'search', action: h('a', { class: 'btn quiet small', href: href('machines'), text: 'Show every machine' }) });
    else body = h('ul', { class: 'pj-grid', 'data-key': 'machines' }, shown.map((m) => card(m, all)));

    return h('div', { class: 'view projects pj-home machines' },
        h('header', { class: 'page-header pj-topbar' },
            h('div', { class: 'page-header-main' }, strip),
            h('div', { class: 'page-header-actions' }, h('a', { class: 'btn quiet', href: href('entities'), 'data-key': 'open-entities', title: 'Machines are made with their device or network entity' }, h('span', { text: 'Entities' }), icon('next')))),
        all.length ? h('div', { class: 'pj-figrow' }, figures, h('p', { class: 'note pj-count', 'aria-live': 'polite', 'data-key': 'm-count', text: `${filtered ? `${shown.length} of ` : ''}${plural(all.length, 'machine')}` })) : null,
        all.length ? form : null,
        body);
}

export { tsWords };
