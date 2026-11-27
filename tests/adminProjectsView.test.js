// The dashboard Projects page: it is wired in everywhere a page must be, every API call it makes names a real admin route,
// and the pieces the brief asks for are present. Parsing and served-as-JavaScript for the new module is covered by
// "every admin module parses" in admin.test.js (it lists the views folder).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../routes/admin/public');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const view = read('views/projects.js');

describe('Projects page: wiring', () => {
    test('is registered with a nav entry, a free shortcut, an icon, a skeleton and palette entries', () => {
        const app = read('app.js');
        expect(app).toMatch(/router\.register\('projects', \{ title: 'Projects', icon: 'projects', nav: true, group: 'data', load: \(\) => import\('\.\/views\/projects\.js'\) \}\)/);
        const shortcuts = read('shortcuts.js');
        expect(shortcuts).toContain("['j', 'projects', 'Projects']");
        const letters = [...shortcuts.matchAll(/^\s+\['(\w)', '\w+', '[^']+'\],$/gm)].map((m) => m[1]);
        expect(new Set(letters).size).toBe(letters.length);
        expect(read('ui.js')).toMatch(/^\s+projects: \[/m);
        expect(read('skeletons.js')).toMatch(/^\s+projects: \(\) => wrap\('view projects'/m);
        expect(app).toContain("id: 'act:project'");
        expect(app).toContain("router.href('projects', [], { new: '1' })");
        expect(app).toContain('`project:${p.slug}`');
    });

    test('the page belongs to the projects domain, so the rail, palette and notice follow the domain switch', () => {
        expect(read('domainState.js')).toMatch(/^\s+projects: 'projects',$/m);
    });

    test('the palette lists a project by title, slug, kind and status only', () => {
        const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
        const block = src.slice(src.indexOf('...projectList.projects.map'), src.indexOf('...entityList.entities.map'));
        expect(block).toContain('p.title');
        for (const field of ['locations', 'repos', 'commands', 'deployments', 'notes_md', 'vault_ref', 'page_md']) expect(block).not.toContain(field);
    });

    test('the activity page words every project action and has the Projects filter', () => {
        const activity = read('views/activity.js');
        for (const a of ['project_created', 'project_updated', 'project_restored', 'project_deleted', 'projects_imported']) {
            expect(activity).toContain(`case '${a}':`);
            expect(activity).toContain(`${a}:`);
        }
        expect(activity).toContain("['projects', 'Projects']");
    });

    test('the Overview write warning for projects says what agents may and may not do', () => {
        const overview = read('views/overview.js');
        const line = overview.split('\n').find((l) => l.startsWith('WRITE_WARNING.projects'));
        expect(line).toBeTruthy();
        expect(line).toMatch(/only while a project is unpublished/);
        expect(line).toMatch(/never publish/);
        expect(line).not.toMatch(/publish scope/);
    });
});

describe('Projects page: calls and content', () => {
    test('every API call names an admin projects route with the right method', () => {
        const routes = new Set([...fs.readFileSync(path.join(__dirname, '../routes/admin/api/projects.js'), 'utf8')
            .matchAll(/api\.(get|post|patch|delete)\('(\/projects[^']*)'/g)].map((m) => `${m[1].toUpperCase()} ${m[2].replace(/:\w+/g, ':x')}`));
        const calls = [...view.matchAll(/ctx\.api\((['`])(\/projects[^'`]*)\1(?:,\s*\{\s*method:\s*'(\w+)')?/g)]
            .map((m) => `${m[3] || 'GET'} ${m[2].replace(/\?.*$/, '').replace(/\$\{[^}]*\}/g, ':x')}`);
        expect(calls.length).toBeGreaterThanOrEqual(8);
        for (const call of new Set(calls)) expect({ call, known: routes.has(call) }).toEqual({ call, known: true });
        for (const must of ['GET /projects', 'GET /projects/:x', 'POST /projects', 'PATCH /projects/:x', 'POST /projects/:x/restore', 'GET /projects/:x/delete-preview', 'DELETE /projects/:x', 'GET /projects/:x/lint']) {
            expect(calls).toContain(must);
        }
    });

    test('has the filter chips, the five tabs, the editors and the plain-words copy', () => {
        for (const text of ["['active', 'Active']", "['paused', 'Paused']", "['idea', 'Idea']", "['shipped', 'Shipped']", "['archived', 'Archived']",
            "['published', 'Published']", "['private', 'Private']", "['overview', 'Overview']", "['where', 'Where it lives']", "['public', 'Public page']",
            "['notes', 'Notes']", "['history', 'History']", 'Add a repo', 'Add a location', 'Add a deployment', 'Add a command', 'Stack notes', 'Gotchas',
            'Page text (markdown)', 'Working notes (markdown)', 'Preview', 'Vault item name', 'Discord thread id', 'Card path', 'Collaborators',
            'toggleSwitch(', 'Delete permanently', 'deleteDialog(', 'Compare', 'Restore',
            'New project', 'Discard your changes?']) {
            expect(view).toContain(text);
        }
    });

    test('the publish switch is live: lint shown before it, a confirm when there are findings, unpublish is one call', () => {
        expect(view).not.toContain('Publishing arrives in stage 3');
        expect(view).not.toMatch(/disabled: true, key: 'publish-switch'/);
        // the lint result states: clean, findings (a list), could not run
        for (const text of ["'Clean: no private addresses, hosts, paths or keys in the saved public text.'", 'The check found ', 'could not run', "'data-key': 'lint-state'", "'data-key': 'lint-findings'", "'data-key': 'lint-finding'"]) {
            expect(view).toContain(text);
        }
        const fn = view.slice(view.indexOf('async function setPublished(to)'), view.indexOf('async function restore(rev)'));
        // publish with known findings asks first, then sends confirm; a 409 from the server is confirmed the same way
        expect(fn).toMatch(/to === 1 && lint && lint\.length/);
        expect(fn).toMatch(/askLint\(lint, 'Publish anyway'\)/);
        expect(fn).toMatch(/e\.status !== 409 \|\| e\.code !== 'lint'/);
        expect(fn).toMatch(/published: to, \.\.\.\(confirm \? \{ confirm: true \} : \{\}\)/);
        // unpublishing never asks and never sends confirm: only the publish branch (to === 1) calls askLint
        expect(fn.split('askLint(').length - 1).toBe(2);
        expect(fn).not.toMatch(/to === 0/);
        // the switch reads the saved text, so unsaved edits stop it
        expect(fn).toContain('form.dirty()');
        // the lint is fetched with the project
        expect(view).toMatch(/ctx\.api\(`\/projects\/\$\{encodeURIComponent\(slug\)\}\/lint`\)/);
        expect(view).toContain("'Save anyway'");
        expect(view).toContain("'Restore anyway'");
    });

    test('Save changes never sends published: the PATCH body is built from the form fields only', () => {
        const patchBody = view.slice(view.indexOf('const changes = () =>'), view.indexOf('const form = h(\'form\''));
        expect(patchBody).not.toContain('published');
        expect(patchBody).not.toContain('confirm');
        const publishCalls = [...view.matchAll(/published\s*:\s*to\b/g)];
        expect(publishCalls).toHaveLength(1);
    });

    test('a list row never loads page text or notes, and the list asks for at most the API maximum', () => {
        expect(view).toContain('/projects?limit=200');
        const cardFn = view.slice(view.indexOf('function card('), view.indexOf('function filterBar'));
        expect(cardFn).not.toMatch(/page_md|notes_md|locations|commands|deployments|vault_ref/);
    });

    test('untouched imported text is never sent back (line endings are compared, not rewritten)', () => {
        expect(view).toContain('const crlf =');
        expect(view).toMatch(/cur\[k\] !== was\[k\]/);
    });

    test('server text goes in as text: no innerHTML and no inline style attribute', () => {
        expect(view).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
        expect(view).not.toMatch(/style\s*[:=]\s*['"`]/);
        expect(view).not.toMatch(/\.setAttribute\('style'/);
    });
});

describe('Portfolio page: wording after projects moved to the database', () => {
    test('no longer says that saving the file is publishing; points to the Projects page', () => {
        const portfolio = read('views/portfolio.js');
        expect(portfolio).not.toMatch(/saving the file is publishing|reads atit\.json and its files directly/);
        expect(portfolio).toContain('Projects publish from the Projects page');
        const stats = fs.readFileSync(path.join(__dirname, '../services/adminStats.js'), 'utf8');
        expect(stats).toMatch(/file-only numbers, by design/);
    });
});
