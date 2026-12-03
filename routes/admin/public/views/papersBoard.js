// The Papers home: a line of figures, the clone's state in one quiet line, a toolbar (search, tag) and the board by status. A card opens the
// paper's page (#/papers/<slug>). Nothing is marked missing: a paper without a deadline or venue just does not show one.
//   #/papers?tag=cci & q=words
import { h, icon, plural, ago, emptyState, button, toast } from '../ui.js';
import { href, navigate } from '../router.js';
import { cap, clip, field, textInput } from './projectsKit.js';

export const STATUSES = [['drafting', 'Drafting'], ['revision', 'Revision'], ['submitted', 'Submitted'], ['idea', 'Idea'], ['accepted', 'Accepted'], ['published', 'Published'], ['archived', 'Archived']];
export const STATUS = Object.fromEntries(STATUSES);
let lastQuery = {};
export const boardHref = () => href('papers', [], lastQuery);
export const paperHref = (slug, tab) => href('papers', [slug], tab && tab !== 'overview' ? { tab } : null);
export const paperDot = (status) => h('span', { class: `pj-dot is-paper-${status}`, 'aria-hidden': 'true' });

export function deadlineWords(p) {
    if (!p.deadline) return null;
    const left = p.days_left;
    if (left == null) return p.deadline;
    if (left < 0) return `Deadline passed ${plural(-left, 'day')} ago`;
    return left === 0 ? 'Deadline today' : `Deadline in ${plural(left, 'day')} (${p.deadline})`;
}

function card(p) {
    const link = h('a', { class: 'row-link pj-title', href: paperHref(p.slug), 'data-key': `paper:${p.slug}` }, p.title);
    const soon = p.deadline && p.days_left != null && p.days_left <= 30 && ['idea', 'drafting', 'revision'].includes(p.status);
    const meta = [
        p.venue ? h('span', { 'data-key': 'venue', text: clip(p.venue, 40) }) : null,
        p.deadline ? h('span', { 'data-key': 'deadline', class: soon ? 'pp-soon' : null, text: deadlineWords(p) }) : null,
        p.co_authors ? h('span', { 'data-key': 'co-authors', text: plural(p.co_authors, 'co-author') }) : null,
    ].filter(Boolean);
    return h('li', { class: 'pj-card', 'data-slug': p.slug, onclick: (event) => { if (!event.target.closest('a, button')) link.click(); } },
        h('div', { class: 'pj-card-head' }, link),
        p.next_step ? h('p', { class: 'pj-context', 'data-key': 'next-step', text: clip(p.next_step, 120) }) : null,
        meta.length ? h('p', { class: 'pj-meta' }, meta.flatMap((el, i) => (i ? [' · ', el] : [el]))) : null,
        p.tags.length ? h('p', { class: 'pj-meta pp-tags', 'data-key': 'tags', text: p.tags.map((t) => `#${t}`).join(' ') }) : null);
}

function column(key, label, rows) {
    return h('section', { class: `pj-col is-${key}`, 'data-status': key, 'aria-labelledby': `pp-g-${key}` },
        h('h2', { id: `pp-g-${key}`, class: 'pj-col-head' }, paperDot(key), h('span', { text: label }), h('span', { class: 'pj-col-n', text: String(rows.length) })),
        h('ul', { class: 'pj-col-body' }, rows.map(card)));
}

function openCreate(ctx) {
    const title = textInput('title', '', { required: true, maxlength: '160' });
    const slug = textInput('slug', '', { maxlength: '40', placeholder: 'made from the title' });
    const err = h('p', { class: 'error', role: 'alert', 'data-key': 'create-error' });
    const dlg = h('dialog', { class: 'dialog', 'data-key': 'create-paper' });
    const submit = button({ text: 'Add paper', type: 'submit', 'data-key': 'create-submit' });
    const form = h('form', {
        method: 'dialog', class: 'pj-form', novalidate: true,
        onsubmit: async (event) => {
            event.preventDefault();
            err.textContent = '';
            submit.disabled = true;
            try {
                const body = { title: title.value.trim() };
                if (slug.value.trim()) body.slug = slug.value.trim();
                const res = await ctx.api('/papers', { method: 'POST', body });
                dlg.close();
                dlg.remove();
                toast('Paper added', { kind: 'good' });
                navigate(paperHref(res.slug));
            } catch (e) { if (e.status !== 401) err.textContent = e.message; submit.disabled = false; }
        },
    }, h('h3', { text: 'Add a paper' }), field('Title', title), field('Slug', slug, 'Lowercase letters, numbers and dashes. It never changes once filed.'), err,
    h('div', { class: 'dialog-actions' }, button({ text: 'Cancel', variant: 'ghost', onClick: () => { dlg.close(); dlg.remove(); } }), submit));
    dlg.append(form);
    document.body.append(dlg);
    dlg.showModal();
    title.focus();
}

export async function renderBoard(ctx) {
    const q = ctx.route.query;
    const f = { tag: (q.get('tag') || '').trim().toLowerCase().slice(0, 30), q: (q.get('q') || '').trim().slice(0, 80) };
    lastQuery = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
    const query = (patch) => ({ ...lastQuery, ...patch });
    const data = await ctx.api('/papers?limit=200');
    const repo = await ctx.api('/papers/repo').catch(() => null);
    const all = data.papers;
    const tags = [...new Set(all.flatMap((p) => p.tags))].sort();
    const needle = f.q.toLowerCase();
    const shown = all.filter((p) => (!f.tag || p.tags.includes(f.tag)) && (!needle || [p.title, p.slug, p.venue, p.next_step, ...p.tags].some((x) => x && String(x).toLowerCase().includes(needle))));
    const filtered = Boolean(f.tag || f.q);
    const t = data.totals;

    const figures = h('ul', { class: 'stat-grid pj-stats', 'data-key': 'stats' }, [
        ['Papers', t.papers, 'total'], ...STATUSES.filter(([k]) => t.by_status[k]).map(([k, label]) => [label, t.by_status[k], k]),
    ].map(([label, value, key]) => h('li', { class: 'stat-tile pj-tile', 'data-key': `stat:${key}` }, h('div', { class: 'pj-tile-link' }, h('span', { class: 'stat-value', text: String(value) }), h('span', { class: 'stat-label', text: label })))));

    const search = h('input', { type: 'search', name: 'q', value: f.q, placeholder: 'Search papers', 'aria-label': 'Search papers', autocomplete: 'off', 'data-key': 'f-q' });
    const tagSel = h('select', { name: 'tag', 'aria-label': 'Tag', 'data-key': 'f-tag', onchange: (event) => navigate(href('papers', [], query({ tag: event.target.value }))) }, [['', 'Any tag'], ...tags.map((x) => [x, `#${x}`])].map(([k, text]) => h('option', { value: k, text })));
    tagSel.value = f.tag;
    const form = h('div', { class: 'pj-toolbar' },
        h('form', { class: 'search-form', role: 'search', onsubmit: (event) => { event.preventDefault(); navigate(href('papers', [], query({ q: search.value.trim() }))); } }, search),
        tags.length ? h('div', { class: 'pj-filters' }, tagSel) : null,
        filtered ? h('a', { class: 'pj-clear', href: href('papers'), 'data-key': 'clear-filters', text: 'Clear filters' }) : null);

    let body;
    if (!all.length) body = emptyState({ title: 'No papers yet.', text: 'Add one here, or run scripts/papers-import.js to file the papers of the Papers-Hub repo.', iconName: 'papers' });
    else if (!shown.length) body = emptyState({ title: 'No paper matches.', text: 'Try other words or clear a filter.', iconName: 'search', action: h('a', { class: 'btn quiet small', href: href('papers'), text: 'Show every paper' }) });
    else body = h('div', { class: 'pj-board-wrap' }, h('div', { class: 'pj-board', 'data-key': 'board' }, STATUSES.filter(([k]) => k !== 'archived' || shown.some((p) => p.status === k)).map(([k, label]) => column(k, label, shown.filter((p) => p.status === k)))));

    const repoLine = repo ? h('p', { class: 'note pp-repo', 'data-key': 'repo-state' },
        !repo.repo_present ? (repo.configured ? 'Files: the Papers-Hub clone is not on the volume yet.' : 'Files: not set up on this hub (no clone and no Gitea token).')
            : `Files: ${repo.state === 'needs_merge' ? 'the remote has diverged, needs a merge' : repo.dirty ? 'uncommitted changes in the clone' : 'in sync'} · ${repo.branch || 'no branch'}${repo.head ? ` @ ${repo.head}` : ''}${repo.last_fetch_at ? ` · fetched ${ago(repo.last_fetch_at)}` : ''}`) : null;

    return h('div', { class: 'view projects pj-home papers' },
        h('header', { class: 'page-header pj-topbar' },
            h('div', { class: 'page-header-main' }, h('h2', { class: 'pj-h1', text: 'Papers' })),
            h('div', { class: 'page-header-actions' }, button({ text: 'Add paper', variant: 'quiet', iconName: 'plus', 'data-key': 'add-paper', onClick: () => openCreate(ctx) }))),
        all.length ? h('div', { class: 'pj-figrow' }, figures, h('p', { class: 'note pj-count', 'aria-live': 'polite', 'data-key': 'p-count', text: `${filtered ? `${shown.length} of ` : ''}${plural(all.length, 'paper')}` })) : null,
        repoLine, all.length ? form : null, body);
}

export { cap, icon };
