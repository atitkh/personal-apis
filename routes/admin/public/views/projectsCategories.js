// Manage categories: the ONE category list the projects and the public portfolio share (migration 029). A drawer on the Projects home:
// add, rename (every project that holds it follows), reorder (the public filter bar follows), delete (only a category no project and
// no entry kept in the portfolio file uses). The list comes from /admin/api/projects/categories; nothing here is cached.
import { h, icon, button, plural, toast, confirmDialog, openDrawer } from '../ui.js';
import { field, textInput } from './projectsKit.js';

// onChange is called once, when the drawer closes after something changed (the board behind it refreshes then).
export function manageCategories(ctx, { onChange } = {}) {
    const body = h('div', { class: 'pj-cats', 'data-key': 'categories-panel' }, h('p', { class: 'muted', text: 'Loading…' }));
    let changed = false;
    let renaming = null; // id of the row being renamed
    let data = null;
    const handle = openDrawer({
        title: 'Manage categories', subtitle: 'One list for projects and the public portfolio', content: body, wide: true,
        onClose: () => { if (changed && onChange) onChange(); },
        returnFocus: () => document.querySelector('[data-key="manage-categories"]'),
    });

    const fail = (e) => { if (e.status !== 401) toast(e.message, { kind: 'bad' }); };
    async function run(fn, done) {
        try {
            const r = await fn();
            changed = true;
            if (done) toast(done(r), { kind: 'good' });
            renaming = null;
            await load();
        } catch (e) { fail(e); await load(); }
    }

    async function load() {
        try { data = await ctx.api('/projects/categories'); } catch (e) { if (e.status !== 401) body.replaceChildren(h('p', { class: 'error', role: 'status', text: e.message })); return; }
        paint();
    }

    function row(c, i, all) {
        const used = [plural(c.projects, 'project'), c.published ? `${c.published} published` : null, c.highlights ? plural(c.highlights, 'portfolio entry', 'portfolio entries') : null].filter(Boolean).join(', ');
        const name = renaming === c.id ? renameForm(c) : h('strong', { class: 'pj-cat-name', text: c.name });
        const lock = c.file_owned ? h('span', { class: 'chip pj-cat-file', title: 'Entries kept in the portfolio file use this name, so it cannot be renamed or deleted here', 'data-key': 'file-owned' }, icon('lock'), h('span', { text: 'In the portfolio file' })) : null;
        return h('li', { class: 'pj-cat-row', 'data-key': `cat:${c.name}`, 'data-id': String(c.id) },
            h('div', { class: 'pj-cat-main' }, name, lock, h('span', { class: 'muted pj-cat-use', text: used || 'Not used yet' })),
            h('div', { class: 'pj-cat-actions' },
                button({ iconName: 'up', variant: 'ghost', size: 'small', label: `Move ${c.name} up`, 'data-key': `cat-up:${c.name}`, disabled: i === 0, onClick: () => move(all, i, -1) }),
                button({ iconName: 'down', variant: 'ghost', size: 'small', label: `Move ${c.name} down`, 'data-key': `cat-down:${c.name}`, disabled: i === all.length - 1, onClick: () => move(all, i, 1) }),
                button({ text: 'Rename', variant: 'quiet', size: 'small', iconName: 'edit', 'data-key': `cat-rename:${c.name}`, disabled: Boolean(c.file_owned), title: c.file_owned ? 'The portfolio file keeps this name' : undefined, onClick: () => { renaming = c.id; paint(); } }),
                button({ text: 'Delete', variant: 'quiet', size: 'small', iconName: 'trash', 'data-key': `cat-delete:${c.name}`, disabled: Boolean(c.file_owned), title: c.file_owned ? 'The portfolio file uses this name' : undefined, onClick: () => remove(c) })));
    }

    function renameForm(c) {
        const input = textInput('name', c.name, { maxlength: '40', 'aria-label': `New name for ${c.name}`, 'data-key': 'cat-rename-input' });
        const form = h('form', {
            class: 'pj-cat-rename', novalidate: true,
            onsubmit: (event) => {
                event.preventDefault();
                const v = input.value.trim();
                if (!v || v === c.name) { renaming = null; paint(); return; }
                run(() => ctx.api(`/projects/categories/${c.id}`, { method: 'PATCH', body: { name: v } }), (r) => (r.projects ? `Renamed. ${plural(r.projects, 'project')} follow.` : 'Renamed'));
            },
        }, input, button({ text: 'Save', size: 'small', type: 'submit', 'data-key': 'cat-rename-save' }), button({ text: 'Cancel', size: 'small', variant: 'quiet', onClick: () => { renaming = null; paint(); } }));
        form.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); renaming = null; paint(); } });
        setTimeout(() => { input.focus(); input.select(); }, 0);
        return form;
    }

    function move(all, i, d) {
        const order = all.map((c) => c.id);
        [order[i], order[i + d]] = [order[i + d], order[i]];
        run(() => ctx.api('/projects/categories/reorder', { method: 'POST', body: { order } }));
    }

    async function remove(c) {
        if (c.projects) {
            // The server lists who uses it; nothing is changed.
            try { await ctx.api(`/projects/categories/${c.id}`, { method: 'DELETE', body: {} }); } catch (e) { toast(e.message, { kind: 'bad' }); }
            return;
        }
        const ok = await confirmDialog({ title: `Delete ${c.name}?`, body: 'No project uses it. It leaves the list for good.', confirm: 'Delete', danger: true });
        if (ok) run(() => ctx.api(`/projects/categories/${c.id}`, { method: 'DELETE', body: {} }), () => `${c.name} deleted`);
    }

    function addForm() {
        const input = textInput('new-category', '', { maxlength: '40', placeholder: 'A new category', 'aria-label': 'New category name', 'data-key': 'cat-new' });
        return h('form', {
            class: 'pj-cat-add', novalidate: true, 'data-key': 'cat-add-form',
            onsubmit: (event) => {
                event.preventDefault();
                const v = input.value.trim();
                if (!v) { input.focus(); return; }
                run(() => ctx.api('/projects/categories', { method: 'POST', body: { name: v } }), (r) => `${r.name} added`);
            },
        }, field('Add a category', input, 'It joins the end of the list. It shows on the public site once a published project uses it.'), button({ text: 'Add', iconName: 'plus', type: 'submit', 'data-key': 'cat-add' }));
    }

    function paint() {
        const all = data.categories;
        body.replaceChildren(
            h('p', { class: 'note', text: 'Projects hold names from this list only. The public site\'s filter bar is generated from it: the same order, and only categories with a published project or an entry in the portfolio file. All is always first and is not part of the list.' }),
            h('ol', { class: 'pj-cat-list', 'data-key': 'cat-list' }, all.map((c, i) => row(c, i, all))),
            addForm());
    }

    load();
    return handle;
}
