// The dashboard Projects page: it is wired in everywhere a page must be, every API call it makes names a real admin route,
// and the pieces the brief asks for are present. Parsing and served-as-JavaScript for the new module is covered by
// "every admin module parses" in admin.test.js (it lists the views folder).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../routes/admin/public');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
// The page is several modules: projects.js (route), projectsBoard.js (home), projectsPage.js + projectsPanels.js (one project), projectsKit.js (shared).
const MODULES = ['projects', 'projectsKit', 'projectsBoard', 'projectsPage', 'projectsPanels', 'projectsCategories'];
const src = Object.fromEntries(MODULES.map((m) => [m, read(`views/${m}.js`)]));
const view = MODULES.map((m) => src[m]).join('\n');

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

    test('the palette lists a project by title, slug, categories and status only', () => {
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
        const norm = (u) => u.replace(/\?.*$/, '').replace(/\$\{base\}/g, '/projects/:x').replace(/\$\{[^}]*\}/g, ':x');
        const calls = [...view.matchAll(/\b(?:ctx\.api|page\.api|api)\((['`])((?:\/projects|\$\{base\})[^'`]*)\1(?:,\s*\{\s*method:\s*'(\w+)')?/g)].map((m) => `${m[3] || 'GET'} ${norm(m[2])}`);
        // the page's own base address: api(base) reads, api(base, { method: 'PATCH' | 'DELETE' }) writes
        for (const m of view.matchAll(/\bapi\(base(?:,\s*\{\s*method:\s*'(\w+)')?/g)) calls.push(`${m[1] || 'GET'} /projects/:x`);
        expect(calls.length).toBeGreaterThanOrEqual(8);
        for (const call of new Set(calls)) expect({ call, known: routes.has(call) }).toEqual({ call, known: true });
        for (const must of ['GET /projects', 'GET /projects/stats', 'GET /projects/:x', 'POST /projects', 'PATCH /projects/:x', 'POST /projects/:x/restore', 'GET /projects/:x/delete-preview', 'DELETE /projects/:x', 'GET /projects/:x/lint']) {
            expect(calls).toContain(must);
        }
    });

    test('has the filter chips, the six tabs, the editors and the plain-words copy', () => {
        for (const text of ["['active', 'Active']", "['paused', 'Paused']", "['idea', 'Idea']", "['shipped', 'Shipped']", "['archived', 'Archived']",
            "['published', 'Published']", "['private', 'Private']", "['overview', 'Overview']", "['where', 'Where it lives']", "['activity', 'Activity']", "['public', 'Public page']",
            "['notes', 'Notes']", "['history', 'History']", 'Add a repo', 'Add a location', 'Add a deployment', 'Add a command', 'Stack notes', 'Gotchas',
            'Page text (markdown)', 'Working notes (markdown)', 'Live preview', 'Vault item name', 'Discord thread id', 'Card path', 'Collaborators',
            'toggleSwitch(', 'Delete permanently', 'deleteDialog(', 'Compare', 'Restore',
            'New project', 'Leave without saving?']) {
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
        const fn = src.projectsPage.slice(src.projectsPage.indexOf('async function setPublished(to)'), src.projectsPage.indexOf('page.publishSwitch = '));
        // publish with known findings asks first, then sends confirm; a 409 from the server is confirmed the same way
        expect(fn).toMatch(/to === 1 && lintNow && lintNow\.length/);
        expect(fn).toMatch(/askLint\(lintNow, 'Publish anyway'\)/);
        expect(fn).toMatch(/e\.status !== 409 \|\| e\.code !== 'lint'/);
        expect(fn).toMatch(/published: to, \.\.\.\(confirm \? \{ confirm: true \} : \{\}\)/);
        // unpublishing never asks and never sends confirm: only the publish branch (to === 1) calls askLint
        expect(fn.split('askLint(').length - 1).toBe(2);
        expect(fn).not.toMatch(/to === 0/);
        // the switch reads the saved text, so unsaved edits stop it
        expect(fn).toContain("sectionOf('public').dirty()");
        // the lint is fetched with the project
        expect(src.projectsPage).toContain('api(`${base}/lint`)');
        expect(view).toContain("'Save anyway'");
        expect(view).toContain("'Restore anyway'");
    });

    test('Save changes never sends published: the PATCH body is built from the form fields only', () => {
        const patchBody = src.projectsKit.slice(src.projectsKit.indexOf('export function formState'), src.projectsKit.indexOf('export function saveBar'));
        expect(patchBody).not.toContain('published');
        expect(patchBody).not.toContain('confirm');
        const publishCalls = [...view.matchAll(/published\s*:\s*to\b/g)];
        expect(publishCalls).toHaveLength(1);
    });

    test('a list row never loads page text or notes, and the list asks for at most the API maximum', () => {
        expect(view).toContain('/projects?limit=200');
        const cardFn = src.projectsBoard.slice(src.projectsBoard.indexOf('function card('), src.projectsBoard.indexOf('/* ---------- stats'));
        expect(cardFn).not.toMatch(/page_md|notes_md|locations|commands|deployments|vault_ref/);
    });

    test('untouched imported text is never sent back (line endings are compared, not rewritten)', () => {
        expect(view).toContain('const crlf =');
        expect(view).toMatch(/cur !== was\[k\]/);
    });

    test('server text goes in as text: no innerHTML and no inline style attribute', () => {
        expect(view).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
        expect(view).not.toMatch(/style\s*[:=]\s*['"`]/);
        expect(view).not.toMatch(/\.setAttribute\('style'/);
    });
});

describe('Projects page: Gitea activity', () => {
    test('calls the three admin Gitea routes with POST, and nothing of Gitea is ever written from here', () => {
        expect(view).toContain("api(`${base}/refresh`, { method: 'POST'");
        expect(view).toContain("ctx.api('/projects/refresh-all', { method: 'POST'");
        expect(view).toContain("ctx.api('/projects/suggest-repos', { method: 'POST'");
    });

    test('the card shows last touched and open pull requests; the filter has Recently touched and Stale 21+ days', () => {
        const cardFn = src.projectsBoard.slice(src.projectsBoard.indexOf('function card('), src.projectsBoard.indexOf('/* ---------- stats'));
        expect(cardFn).toContain('open-prs');
        expect(cardFn).toContain('Touched ${ago(p.last_touched_at)}');
        expect(view).toContain('export const STALE_DAYS = 21;');
        expect(view).toContain("p.status === 'active' && Boolean(p.last_touched_at)");
        expect(view).toContain("['recent', 'Recently touched']");
        expect(view).toContain('Stale ${STALE_DAYS}+ days');
        expect(view).toContain("q.get('act')");
    });

    test('the Activity tab names the repo, its errors in words, the token as an environment variable and never a token value', () => {
        for (const text of ["'refresh-activity'", "'activity-not-configured'", "'activity-no-repos'", 'Gitea activity', 'Commits, 30 days', 'Open pull requests', 'Latest tag',
            'GITEA_ACCESS_TOKEN', "'Find Gitea repos'", "'Refresh Gitea'", 'Link to ${sug.title}', 'REPO_ERRORS']) expect(view).toContain(text);
        for (const code of ['not_found', 'unauthorized', 'rate_limited', 'timeout', 'network']) expect(view).toMatch(new RegExp(`\\b${code}: '`));
        // the refresh reloads the project and repaints clean sections only: unsaved edits survive
        const reload = src.projectsPage.slice(src.projectsPage.indexOf('page.reload = async'), src.projectsPage.indexOf('page.show = '));
        expect(reload).toContain("s.repaint(force === 'all' || s === force)");
        expect(src.projectsPanels).toContain('repaint: (force) => { if (force || !sec.dirty()) mount(); }');
    });

    test('linking sends the repo to the project as a normal repos edit (host Gitea) and never auto-links', () => {
        const fn = view.slice(view.indexOf('function findRepos'), view.indexOf('async function refreshAll'));
        expect(fn).toContain("host: 'gitea'");
        expect(fn).toContain("method: 'PATCH', body: { repos }");
        expect(fn.match(/PATCH/g)).toHaveLength(1);
        expect(fn).toContain("addEventListener('click'"); // only on a click
    });

    test('the Settings page has the Gitea section (address, interval), says whether the token is set, and cannot enter one', () => {
        const forms = read('views/settingsForms.js');
        const g = forms.slice(forms.indexOf('export function giteaSection'), forms.indexOf('export function backupSection'));
        expect(g).toContain("name: 'gitea_base_url'");
        expect(g).toContain("name: 'gitea_refresh_hours'");
        expect(g).toContain('gitea_token_set');
        expect(g).toContain('GITEA_ACCESS_TOKEN');
        expect(g).not.toMatch(/type: 'password'|name: '[^']*token/i);
        expect(read('views/settings.js')).toContain('giteaSection(ctx, conf)');
        const activity = read('views/activity.js');
        for (const a of ['project_refreshed', 'projects_refreshed', 'gitea_base_url', 'gitea_refresh_hours']) expect(activity).toContain(a);
    });
});

describe('Projects pages: board home and a project as its own page (stage 5b)', () => {
    test('the route sends #/projects to the board and #/projects/<slug> to a full page; no project drawer is left', () => {
        expect(src.projects).toContain('return renderBoard(ctx);');
        expect(src.projects).toContain('return renderPage(ctx, raw.toLowerCase());');
        for (const m of ['projectsPage', 'projectsPanels', 'projectsKit']) expect(src[m]).not.toContain('openDrawer(');
        expect(src.projectsBoard.match(/openDrawer\(/g)).toHaveLength(1); // only the Find Gitea repos list
        expect(src.projectsBoard).not.toContain('Project drawer');
    });

    test('the board: stats tiles from the stats endpoint, a status strip that filters, chips, sort, search, quick add, columns by status', () => {
        for (const text of ["'stat:total'", "'stat:published'", "'stat:stale'", "'stat:commits'", "'stat:needs'", "'stat:unlinked'", 'Needs details', 'Unlinked machines', 'Commits, 30 days',
            "['touched', 'Recently touched']", "['edited', 'Recently edited']", "['name', 'Name']", "'p-sort'", "'quick-add'", "'pj-create'", 'pj-board', 'pj-col', "'chip:'", 'q.get(\'sort\')', 'lastQuery']) {
            expect(src.projectsBoard).toContain(text);
        }
        expect(src.projectsBoard).toContain("ctx.api('/projects/stats')");
        // the cards: machine chips (unlinked ones as a warning), open PRs, last touched, health
        expect(src.projectsBoard).toContain('machineChip(m)');
        expect(src.projectsKit).toContain("'machine-unlinked'");
        expect(src.projectsKit).toContain('is-unlinked');
    });

    test('a project page: header with status select, publish switch and lint chip, Refresh Gitea, overflow menu with Delete; six tabs; deep link by ?tab=', () => {
        for (const text of ["'status-select'", "'publish-switch'", "'lint-chip'", "'refresh-project'", "'project-menu'", "'project-delete'", "'back-to-board'", "ctx.route.query.get('tab')", "setQuery({ tab:",
            "['overview', 'Overview']", "['where', 'Where it lives']", "['activity', 'Activity']", "['public', 'Public page']", "['notes', 'Notes']", "['history', 'History']"]) {
            expect(src.projectsPage).toContain(text);
        }
        expect(src.projectsPage).toContain('deleteDialog(');
        expect(src.projectsPage).toContain("api(`${base}/delete-preview`)");
    });

    test('each form panel saves on its own with a dirty and saved state, and leaving with unsaved edits asks first', () => {
        for (const id of ['details', 'where', 'public', 'notes']) expect(src.projectsPanels).toContain(`id: '${id}'`);
        expect(src.projectsKit).toContain("'Unsaved changes'");
        expect(src.projectsKit).toContain('Saved at ');
        expect(src.projectsPage).toContain('setGuard(guard)');
        expect(src.projectsPage).toContain("'beforeunload'");
        expect(src.projectsPage).toContain('Leave without saving?');
        expect(src.projectsPage).toContain('clearGuard(guard)');
    });

    test('where it lives: the machine picker is filled from the registry (device and network entities); legacy hosts are marked and can be linked; an unknown host error is shown', () => {
        expect(src.projectsPage).toContain("api('/entities?limit=200')");
        expect(src.projectsPage).toMatch(/e\.kind === 'device' \|\| e\.kind === 'network'/);
        expect(src.projectsKit).toContain('if (c.machine)');
        expect(src.projectsPanels).toContain('machine: true');
        expect(src.projectsKit).toContain('(not registered)');
        expect(src.projectsKit).toContain('Link to ${near.name}');
        expect(src.projectsKit).toContain('is not a registered machine');
        expect(src.projectsKit).toContain("unknown_host: 'locations'");
        expect(src.projectsPanels).toContain("e.code === 'unknown_host'");
    });

    test('overview has the inline next step, the health checklist (five checks) and the activity summary; the Activity tab draws the 30 day strip as SVG with classes only', () => {
        for (const text of ["'next-edit'", "'next-input'", "'next-save'", "'health-list'", "'health-sum'", 'Recent activity', 'Open Activity']) expect(src.projectsPanels).toContain(text);
        for (const id of ["'repo'", "'location'", "'hosts'", "'next'", "'page'"]) expect(src.projectsKit).toContain(`id: ${id}`);
        expect(src.projectsKit).toContain('export function sparkline');
        expect(src.projectsKit).toContain("svg('rect', { class: `pj-bar");
        expect(src.projectsKit).toContain('export function dayCounts');
    });

    test('CSS: dynamic widths go through the CSSOM, never an inline style attribute; the new classes exist in the stylesheet', () => {
        for (const [name, text] of Object.entries(src)) expect([name, /['"]style['"]\s*:/.test(text)]).toEqual([name, false]);
        const css = read('style.css');
        for (const cls of ['.pj-board', '.pj-col', '.pj-card', '.pj-hero', '.pj-tabs', '.pj-overview', '.pj-savebar', '.pj-md-split', '.pj-spark', '.pj-machine.is-unlinked', '.pj-legacy', '.pj-menu', '.pj-strip', '.pj-tile']) {
            expect(css).toContain(cls);
        }
        expect(css).toMatch(/@media \(max-width: 800px\)[^}]*\.pj-board/s);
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

describe('Projects pages: shared categories and not-applicable facets (stage 6a)', () => {
    test('kind is gone from the screens: no kind field, no kind in the quick add, the card or the filters', () => {
        expect(src.projectsPanels).not.toMatch(/textInput\('kind'/);
        expect(src.projectsBoard).not.toMatch(/textInput\('kind'|body\.kind|p\.kind|Kind \(optional\)/);
        expect(src.projectsKit).not.toContain("'kind',");
        expect(src.projectsPage).not.toMatch(/it\.kind/);
        expect(read('app.js')).not.toMatch(/p\.kind \|\|/);
    });

    test('categories are a multi-select from the catalog on the Overview, in the quick add, as board chips and a filter (cat=)', () => {
        expect(src.projectsPanels).toContain("choiceGroup({ name: 'categories'");
        expect(src.projectsPanels).toContain("lists: ['categories', 'na']");
        expect(src.projectsBoard).toContain("choiceGroup({ name: 'categories'");
        expect(src.projectsBoard).toContain("'Filter by category'");
        expect(src.projectsBoard).toContain("q.get('cat')");
        expect(src.projectsBoard).toContain("'category-chip'");
        expect(src.projectsPage).toContain("api('/projects/categories')");
        expect(src.projectsKit).toContain('export function choiceGroup');
        expect(src.projectsKit).toContain("unknown_category: 'categories'");
    });

    test('Manage categories: add, rename, reorder, delete against the five catalog routes; file-owned ones are locked; the board refreshes on close', () => {
        const m = src.projectsCategories;
        for (const call of ["'/projects/categories'", '`/projects/categories/${c.id}`', "'/projects/categories/reorder'"]) expect(m).toContain(call);
        for (const method of ["method: 'PATCH'", "method: 'DELETE'", "method: 'POST'"]) expect(m).toContain(method);
        expect(m).toContain('c.file_owned');
        expect(m).toContain('In the portfolio file');
        expect(m).toContain('onChange');
        expect(src.projectsBoard).toContain("'manage-categories'");
        expect(m).not.toMatch(/innerHTML|style=/);
    });

    test('the N/A toggles sit on the Overview, are plain checkboxes with sentences, and the health checklist shows N/A as neutral', () => {
        for (const text of ['This project has no repo (no git)', 'This project has no local copy or code folder', 'This project is not deployed: nothing runs anywhere', 'Nothing is assumed']) expect(view).toContain(text);
        expect(src.projectsKit).toContain('NA_FACETS');
        expect(src.projectsKit).toMatch(/na: noRepo/);
        expect(src.projectsKit).toMatch(/na: noLoc/);
        expect(src.projectsPanels).toContain("'All set'");
        expect(src.projectsPanels).toContain("`na:${i.id}`");
    });

    test('Health: a quiet Mark N/A next to Fix on the repo and location rows only; it sends the Key facts PATCH with the existing na values added', async () => {
        const p = src.projectsPanels;
        expect(p).toContain("textLink('Mark N/A'");
        expect(p).toContain('`na-mark:${i.id}`');
        expect(p).toContain('page.patch(naPatch(page.item, facet))');
        const health = p.slice(p.indexOf('export function healthSection'), p.indexOf('function activityTotals'));
        expect(health).not.toMatch(/style:|\.style\./); // no inline styles: the existing quiet link class
        expect(health).toContain("textLink('Mark N/A', (event) => markNa(");
        expect(read('style.css')).toContain('.pj-check-acts');
        const kit = src.projectsKit;
        const { markableFacet, naPatch } = new Function(`const naHas = (item, key) => Array.isArray(item && item.na) && item.na.includes(key);
            ${kit.slice(kit.indexOf('const NA_MARKABLE'), kit.indexOf('export const healthScore')).replace(/export /g, '')}; return { markableFacet, naPatch };`)();
        const bare = { repos: [], locations: [], na: ['not_deployed'] };
        expect(markableFacet(bare, 'repo')).toBe('no_repo');
        expect(markableFacet(bare, 'location')).toBe('no_location');
        expect(markableFacet(bare, 'hosts')).toBeNull(); // only the repo and location rows
        expect(markableFacet(bare, 'next')).toBeNull();
        expect(markableFacet({ ...bare, repos: [{ url: 'x' }] }, 'repo')).toBeNull(); // it holds data: the server would answer na_conflict
        expect(markableFacet({ ...bare, locations: [{ host: 'x' }] }, 'location')).toBeNull();
        expect(markableFacet({ ...bare, na: ['no_repo'] }, 'repo')).toBeNull();
        expect(naPatch(bare, 'no_repo')).toEqual({ na: ['not_deployed', 'no_repo'] });
        expect(naPatch({ repos: [] }, 'no_location')).toEqual({ na: ['no_location'] });
        expect(naPatch({ na: ['no_repo'] }, 'no_repo')).toEqual({ na: ['no_repo'] });
    });

    test('Needs details, the card foot, the Activity tab and the summary respect N/A', () => {
        expect(src.projectsBoard).toMatch(/needsDetails = \(p\) => \(!p\.repo_count && !naHas\(p, 'no_repo'\)\) \|\| \(!p\.location_count && !naHas\(p, 'no_location'\)\)/);
        expect(src.projectsBoard).toContain('missingOf');
        expect(src.projectsBoard).toMatch(/healthOf\(\{[^}]*na: p\.na/);
        expect(src.projectsPanels).toContain("'activity-no-repo-by-design'");
        expect(src.projectsPanels).toContain('No repo by design');
    });

    test('the portfolio page lists the same catalog, and the activity page words the category actions', () => {
        expect(read('views/portfolio.js')).toContain('p.catalog');
        const activity = read('views/activity.js');
        for (const a of ['project_category_created', 'project_category_renamed', 'project_category_reordered', 'project_category_deleted']) expect(activity).toContain(`case '${a}':`);
    });

    test('CSS: the new classes exist and nothing sets an inline style attribute', () => {
        const css = read('style.css');
        for (const cls of ['.pj-choices', '.pj-choice', '.pj-cat-list', '.pj-cat-row', '.pj-cat-add']) expect(css).toContain(cls);
        expect(view).not.toMatch(/style:\s*['"`{]|setAttribute\('style'/);
    });
});

describe('Projects pages: second design round (stage 6c)', () => {
    // the pure helpers of the commit strip, taken out of the browser module so they can run here
    const kit = src.projectsKit;
    const { chartWorthy, commitLine, shortDate } = new Function(`${kit.slice(kit.indexOf('const dayKey'), kit.indexOf('// A small bar chart as SVG')).replace(/export /g, '')}; return { chartWorthy, commitLine, shortDate };`)();
    const NOW = new Date(2026, 10, 27, 12);
    const at = (daysAgo) => new Date(2026, 10, 27 - daysAgo, 9).toISOString();

    test('a commit chart needs 10 commits on 5 different days; otherwise a plain sentence says it', () => {
        expect(chartWorthy([], NOW)).toBe(false);
        expect(chartWorthy([{ at: at(1) }, { at: at(3) }], NOW)).toBe(false);
        expect(chartWorthy(Array.from({ length: 12 }, () => ({ at: at(2) })), NOW)).toBe(false); // many commits, one day
        expect(chartWorthy(Array.from({ length: 9 }, (_, i) => ({ at: at(i) })), NOW)).toBe(false); // many days, too few
        expect(chartWorthy(Array.from({ length: 12 }, (_, i) => ({ at: at(i) })), NOW)).toBe(true);
        expect(chartWorthy(Array.from({ length: 12 }, (_, i) => ({ at: at(40 + i) })), NOW)).toBe(false); // outside the 30 days
        expect(commitLine(12, at(3))).toMatch(/^12 commits in 30 days, last on \w{3} \d{1,2}$/);
        expect(commitLine(1, null)).toBe('1 commit in 30 days');
        expect(commitLine(0, null)).toBe('No commits in 30 days');
        expect(shortDate(new Date(2025, 0, 5, 12).toISOString(), NOW)).toMatch(/2025/);
    });

    test('board: one header row, the less used actions in a More menu, Archived behind a toggle, hooks kept', () => {
        const b = src.projectsBoard;
        for (const text of ["'board-menu-button'", "'board-menu'", "'manage-categories'", "'find-repos'", "'refresh-all'", "'archived-toggle'", "'new-project'", 'pj-topbar', 'pj-figrow', "'p-count'"]) expect(b).toContain(text);
        expect(b).not.toContain('pageHeader(');
        expect(b).not.toContain('Where each project lives, how to run it');
        expect(b).toMatch(/k !== 'archived'/);
        expect(b).toContain("document.addEventListener('click', menuClose)");
        expect(b).toContain("document.removeEventListener('click', menuClose)");
    });

    test('Overview: one column, Key facts read with an Edit link, quiet text links beside the headings', () => {
        const p = src.projectsPanels;
        for (const text of ["'details-edit'", "'details-cancel'", "'details-read'", "'next-edit'", "goLink('Open Activity'", "goLink(has ? 'Open notes' : 'Write notes'", "textLink('Edit'", 'class: \'pj-textlink\'']) expect(p).toContain(text);
        expect(p).not.toMatch(/variant: 'ghost', size: 'small', 'data-key': 'next-edit'/);
        expect(p).not.toContain("class: 'btn ghost small', href: '#'");
        const page = src.projectsPage;
        expect(page).toMatch(/pj-overview'\s*\},\s*brief\.el,\s*next\.el, health\.el, summary\.el,/);
        expect(page).not.toContain('pj-col-main');
    });

    test('Health: All set on one line; otherwise only what is missing or N/A by design', () => {
        const p = src.projectsPanels;
        expect(p).toContain("'All set'");
        expect(p).toMatch(/things missing/);
        expect(p).toMatch(/i\.why !== 'not needed'/);
    });

    test('Activity lists repos with a commit list; History is a timeline with Compare and Restore on hover', () => {
        const p = src.projectsPanels;
        for (const text of ['chartWorthy(r.recent_commits', "'commit-line'", 'pj-timeline', 'pj-tl-dot', "'Compare'", "'Restore'"]) expect(p).toContain(text);
        const css = read('style.css');
        for (const text of ['.pj-timeline', '.pj-tl-dot', '.pj-commits li', '.pj-textlink', '.pj-health-line', '.pj-archived', '.pj-figrow', '.pj-topbar']) expect(css).toContain(text);
        expect(css).toMatch(/@media \(hover: hover\)[^@]*\.pj-timeline \.rev-actions \{ opacity: 0/);
        expect(css).toMatch(/\.pj-topbar \.page-header-actions > \.domain-off-btn \{ border-color: transparent/);
        // the sparkline's bar class and the header class must not share a name
        expect(css).not.toMatch(/\.pj-bar \.page-header/);
    });
});

describe('Projects page: the log and the brief (stage 7b)', () => {
    const css = read('style.css');

    test('Log tab sits between Public page and Notes; Notes keeps notes_md; the Brief editor is on the Overview', () => {
        expect(src.projectsPage).toContain("['public', 'Public page'], ['log', 'Log'], ['notes', 'Notes']");
        expect(src.projectsPage).toMatch(/pj-overview' \}, brief\.el, next\.el/);
        expect(src.projectsPage).toContain('panels.log.append(log.el)');
        expect(src.projectsPanels).toContain("texts: ['notes_md', 'stack_notes', 'gotchas']");
        expect(src.projectsPanels).toContain("export function briefSection");
        for (const key of ['brief-edit', 'brief-input', 'brief-save', 'brief-count']) expect(src.projectsPanels).toContain(`'${key}'`);
        expect(src.projectsPanels).toContain('const BRIEF_MAX = 1500');
        expect(src.projectsPanels).toContain("maxlength: String(BRIEF_MAX)");
        expect(src.projectsPanels).toContain('page.patch({ brief: v === \'\' ? null : v })');
        expect(src.projectsKit).toContain("brief: 'overview'");
    });

    test('Log: add entry, type filter, timeline, load older; every call names a real admin route', () => {
        const p = src.projectsPanels;
        for (const key of ['log-input', 'log-type', 'log-add', 'log-filter', 'log-list', 'log-more', 'log-empty']) expect(p).toContain(`'${key}'`);
        expect(p).toContain('`/projects/${encodeURIComponent(page.item.slug)}/log`');
        expect(p).toContain('page.api(logUrl, { method: \'POST\'');
        expect(p).toContain("body: { text: input.value, type: kind.value }");
        expect(p).toContain('before: String(st.next)');
        const routes = require('./__snapshots__/routes.json');
        const all = Array.isArray(routes) ? routes : Object.values(routes).flat();
        expect(all).toEqual(expect.arrayContaining(['GET /admin/api/projects/:slug/log', 'POST /admin/api/projects/:slug/log']));
        // an entry can be added, never edited or removed from the dashboard log
        expect(p.slice(p.indexOf('export function logSection'), p.indexOf('/* ---------- History'))).not.toMatch(/DELETE|PATCH|PUT/);
    });

    test('no inline styles or innerHTML in the new sections; the classes exist in the stylesheet', () => {
        const p = src.projectsPanels.slice(src.projectsPanels.indexOf('export function briefSection'));
        expect(p).not.toMatch(/innerHTML|style=|\.style\./);
        for (const cls of ['pj-brief-text', 'pj-logwrap', 'pj-log-text', 'pj-log-type', 'pj-loglist', 'pj-logtl']) {
            expect(css).toContain(`.${cls}`);
            expect(src.projectsPanels).toContain(cls);
        }
    });

    test('an imported entry\'s dated lead is not shown twice, other text is untouched', () => {
        const line = src.projectsPanels.split('\n').find((l) => l.startsWith('export const logText'));
        // eslint-disable-next-line no-new-func
        const logText = new Function(`${line.replace('export ', '')}; return logText;`)();
        expect(logText('- 2026-11-02 14:30 deployed v1')).toBe('deployed v1');
        expect(logText('- 2026-11-02: decided')).toBe('decided');
        expect(logText('- 2026-11-02 first\n  second line')).toBe('first\n  second line');
        expect(logText('decided to wait')).toBe('decided to wait');
        expect(logText('- an undated bullet')).toBe('- an undated bullet');
    });

    test('the activity page words project_logged', () => {
        expect(read('views/activity.js')).toContain("case 'project_logged'");
        expect(fs.readFileSync(path.join(__dirname, '../routes/admin/api/activity.js'), 'utf8')).toContain("'project_logged'");
    });
});
