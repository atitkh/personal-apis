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
        for (const must of ['GET /projects', 'GET /projects/:x', 'POST /projects', 'PATCH /projects/:x', 'POST /projects/:x/restore', 'GET /projects/:x/delete-preview', 'DELETE /projects/:x']) {
            expect(calls).toContain(must);
        }
    });

    test('has the filter chips, the five tabs, the editors and the plain-words copy', () => {
        for (const text of ["['active', 'Active']", "['paused', 'Paused']", "['idea', 'Idea']", "['shipped', 'Shipped']", "['archived', 'Archived']",
            "['published', 'Published']", "['private', 'Private']", "['overview', 'Overview']", "['where', 'Where it lives']", "['public', 'Public page']",
            "['notes', 'Notes']", "['history', 'History']", 'Add a repo', 'Add a location', 'Add a deployment', 'Add a command', 'Stack notes', 'Gotchas',
            'Page text (markdown)', 'Working notes (markdown)', 'Preview', 'Vault item name', 'Discord thread id', 'Card path', 'Collaborators',
            'Publishing arrives in stage 3', 'toggleSwitch(', 'disabled: true', 'Delete permanently', 'deleteDialog(', 'Compare', 'Restore',
            'New project', 'Discard your changes?']) {
            expect(view).toContain(text);
        }
    });

    test('the publish switch is shown but cannot send published', () => {
        expect(view).not.toMatch(/published\s*:\s*(true|false|1|0)\b[^,)]*\}/);
        expect(view).not.toMatch(/body\.published|'published' in body/);
        const patchBody = view.slice(view.indexOf('const changes = () =>'), view.indexOf('const form = h(\'form\''));
        expect(patchBody).not.toContain('published');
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
