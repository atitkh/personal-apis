// The dashboard Papers page: wired in everywhere a page must be, every API call names a real admin route, and no view source sets an inline
// style or innerHTML. (Parsing is covered by "every admin module parses" in admin.test.js.)
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../routes/admin/public');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const MODULES = ['papers', 'papersBoard', 'papersPage'];
const src = Object.fromEntries(MODULES.map((m) => [m, read(`views/${m}.js`)]));
const view = MODULES.map((m) => src[m]).join('\n');

describe('Papers page: wiring', () => {
    test('registered with a nav entry, a free shortcut, an icon, a skeleton and palette entries', () => {
        const app = read('app.js');
        expect(app).toMatch(/router\.register\('papers', \{ title: 'Papers', icon: 'papers', nav: true, group: 'data', load: \(\) => import\('\.\/views\/papers\.js'\) \}\)/);
        const shortcuts = read('shortcuts.js');
        expect(shortcuts).toContain("['b', 'papers', 'Papers']");
        const letters = [...shortcuts.matchAll(/^\s+\['(\w)', '\w+', '[^']+'\],$/gm)].map((m) => m[1]);
        expect(new Set(letters).size).toBe(letters.length);
        expect(read('ui.js')).toMatch(/^\s+papers: \[/m);
        expect(read('skeletons.js')).toMatch(/^\s+papers: \(\) => wrap\(/m);
        expect(read('domainState.js')).toMatch(/^\s+papers: 'papers',$/m);
        expect(app).toContain('`paper:${p.slug}`');
    });

    test('the palette lists a paper by title, slug, status and tags only', () => {
        const app = read('app.js');
        const block = app.slice(app.indexOf('...paperList.papers.map'), app.indexOf('...entityList.entities.map'));
        expect(block).toContain('p.title');
        for (const f of ['brief', 'next_step', 'co_authors', 'venue', 'deadline']) expect(block).not.toContain(f);
    });

    test('activity words every paper action; Overview warns about agent file writes; scopes catalogue and "*" rule agree', () => {
        const activity = read('views/activity.js');
        for (const a of ['paper_created', 'paper_updated', 'paper_logged', 'paper_restored', 'paper_deleted', 'papers_synced']) { expect(activity).toContain(`case '${a}':`); expect(activity).toContain(`${a}:`); }
        expect(read('views/overview.js').split('\n').find((l) => l.startsWith('WRITE_WARNING.papers'))).toMatch(/git commit/);
        expect(read('scopes.js')).toContain("scope: 'papers:agent-write'");
        expect(read('views/agents.js')).toContain("['lifelog', 'health', 'papers'].includes(domain)");
    });
});

describe('Papers page: calls and content', () => {
    test('every API call names an admin papers route with the right method', () => {
        const routes = new Set([...fs.readFileSync(path.join(__dirname, '../routes/admin/api/papers.js'), 'utf8')
            .matchAll(/api\.(get|post|patch|delete)\('(\/papers[^']*)'/g)].map((m) => `${m[1].toUpperCase()} ${m[2].replace(/:\w+/g, ':x')}`));
        const calls = [];
        for (const m of view.matchAll(/\b(?:ctx\.)?api\((['`])(\/papers[^'`]*)\1(?:,\s*\{\s*method:\s*'(\w+)')?/g)) calls.push(`${m[3] || 'GET'} ${m[2].replace(/\?.*$/, '').replace(/\$\{[^}]*\}/g, ':x')}`);
        for (const m of view.matchAll(/\bapi\((['`])(\$\{base\}[^'`]*)\1(?:,\s*\{\s*method:\s*'(\w+)')?/g)) calls.push(`${m[3] || 'GET'} ${m[2].replace(/\?.*$/, '').replace(/\$\{base\}/g, '/papers/:x')}`);
        for (const m of view.matchAll(/\bapi\(base(?:,\s*\{\s*method:\s*'(\w+)')?/g)) calls.push(`${m[1] || 'GET'} /papers/:x`);
        for (const call of new Set(calls)) expect({ call, known: routes.has(call) }).toEqual({ call, known: true });
        for (const must of ['GET /papers', 'GET /papers/:x', 'PATCH /papers/:x', 'POST /papers', 'POST /papers/:x/log', 'GET /papers/:x/files', 'GET /papers/:x/file', 'POST /papers/:x/restore', 'DELETE /papers/:x', 'GET /papers/:x/delete-preview', 'GET /papers/:x/log']) expect(calls).toContain(must);
        expect(view).not.toMatch(/method:\s*'PUT'/);
    });

    test('the board by status, the repo line and search/tag filters; the page has Overview, Files, Log, History and a read-only viewer', () => {
        const b = src.papersBoard;
        for (const key of ["'stats'", "'f-q'", "'f-tag'", "'clear-filters'", '`paper:${p.slug}`', "'board'", "'repo-state'", "'add-paper'"]) expect(b).toContain(key);
        expect(b).toContain("['drafting', 'Drafting'], ['revision', 'Revision'], ['submitted', 'Submitted'], ['idea', 'Idea'], ['accepted', 'Accepted'], ['published', 'Published'], ['archived', 'Archived']");
        const p = src.papersPage;
        expect(p).toContain("const TABS = [['overview', 'Overview'], ['files', 'Files'], ['log', 'Log'], ['history', 'History']]");
        for (const key of ["'paper-header'", "'form:overview'", "'save:overview'", "'tree'", "'file-view'", "'file-content'", '`tab:${id}`', "'back-to-board'"]) expect(p).toContain(key);
        expect(p).toContain("ctx.route.query.get('tab')");
        expect(src.papers).toContain('ref ? renderPage(ctx, ref) : renderBoard(ctx)');
        // the file viewer never writes
        expect(p).not.toMatch(/\/file[`'][^)]*method/);
    });

    test('server text goes in as text: no inline style, no innerHTML, no eval', () => {
        expect(view).not.toMatch(/\.innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(|new Function/);
        expect(view).not.toMatch(/\bstyle:|setAttribute\(['"]style|\.style\./);
        expect(read('style.css').slice(read('style.css').indexOf('Papers: status dots'))).not.toMatch(/style=/);
    });
});
