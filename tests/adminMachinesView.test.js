// The dashboard Machines page: wired in everywhere a page must be, every API call names a real admin route, the pieces of the brief are
// present, and no view source sets an inline style or innerHTML. (Parsing is covered by "every admin module parses" in admin.test.js.)
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../routes/admin/public');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const MODULES = ['machines', 'machinesBoard', 'machinesPage'];
const src = Object.fromEntries(MODULES.map((m) => [m, read(`views/${m}.js`)]));
const view = MODULES.map((m) => src[m]).join('\n');

describe('Machines page: wiring', () => {
    test('registered with a nav entry, a free shortcut, an icon, a skeleton and palette entries', () => {
        const app = read('app.js');
        expect(app).toMatch(/router\.register\('machines', \{ title: 'Machines', icon: 'device', nav: true, group: 'data', load: \(\) => import\('\.\/views\/machines\.js'\) \}\)/);
        const shortcuts = read('shortcuts.js');
        expect(shortcuts).toContain("['m', 'machines', 'Machines']");
        const letters = [...shortcuts.matchAll(/^\s+\['(\w)', '\w+', '[^']+'\],$/gm)].map((m) => m[1]);
        expect(new Set(letters).size).toBe(letters.length);
        expect(read('ui.js')).toMatch(/^\s+device: \[/m);
        expect(read('skeletons.js')).toMatch(/^\s+machines: \(\) => wrap\(/m);
        expect(read('domainState.js')).toMatch(/^\s+machines: 'machines',$/m);
        expect(app).toContain('`machine:${m.id}`');
    });

    test('the palette lists a machine by name, kind, site and aliases only', () => {
        const app = read('app.js');
        const block = app.slice(app.indexOf('...machineList.machines.map'), app.indexOf('...entityList.entities.map'));
        expect(block).toContain('m.name');
        for (const f of ['access_notes', 'vault_ref', 'cpu', 'role', 'storage', 'description']) expect(block).not.toContain(f);
    });

    test('activity words the machine actions; the Overview write warning says agents cannot add, rename or delete', () => {
        const activity = read('views/activity.js');
        for (const a of ['machine_updated', 'machine_restored']) { expect(activity).toContain(`case '${a}':`); expect(activity).toContain(`${a}:`); }
        const line = read('views/overview.js').split('\n').find((l) => l.startsWith('WRITE_WARNING.machines'));
        expect(line).toMatch(/cannot add, rename or delete/);
        expect(read('scopes.js')).toContain("scope: 'machines:agent-write'");
    });
});

describe('Machines page: calls and content', () => {
    test('every API call names an admin machines route with the right method', () => {
        const routes = new Set([...fs.readFileSync(path.join(__dirname, '../routes/admin/api/machines.js'), 'utf8')
            .matchAll(/api\.(get|post|patch|delete)\('(\/machines[^']*)'/g)].map((m) => `${m[1].toUpperCase()} ${m[2].replace(/:\w+/g, ':x')}`));
        const calls = [];
        for (const m of view.matchAll(/\b(?:ctx\.)?api\((['`])(\/machines[^'`]*)\1(?:,\s*\{\s*method:\s*'(\w+)')?/g)) calls.push(`${m[3] || 'GET'} ${m[2].replace(/\?.*$/, '').replace(/\$\{[^}]*\}/g, ':x')}`);
        for (const m of view.matchAll(/\bapi\((['`])(\$\{base\}[^'`]*)\1(?:,\s*\{\s*method:\s*'(\w+)')?/g)) calls.push(`${m[3] || 'GET'} ${m[2].replace(/\?.*$/, '').replace(/\$\{base\}/g, '/machines/:x')}`);
        for (const m of view.matchAll(/\bapi\(base(?:,\s*\{\s*method:\s*'(\w+)')?/g)) calls.push(`${m[1] || 'GET'} /machines/:x`);
        for (const call of new Set(calls)) expect({ call, known: routes.has(call) }).toEqual({ call, known: true });
        for (const must of ['GET /machines', 'GET /machines/:x', 'PATCH /machines/:x', 'POST /machines/:x/restore']) expect(calls).toContain(must);
        expect(view).not.toMatch(/method:\s*'(DELETE|PUT)'/);
        expect(view).not.toMatch(/method:\s*'POST',\s*body:\s*\{\s*name/);
    });

    test('the board: kind tabs, figures, search and filters (kind, site, online, q), cards with the online dot, role, site and host count', () => {
        const b = src.machinesBoard;
        for (const key of ["'chip:'", '`chip:${k}`', "'stats'", "'f-q'", '`f-${key}`', "'clear-filters'", '`machine:${m.id}`', "'host-count'", "'role'"]) expect(b).toContain(key);
        for (const p of ["'kind'", "'site'", "'online'"]) expect(b).toContain(p);
        expect(b).toContain('tsDot(m.online, m.last_seen)');
        expect(b).toContain("['home', 'Home'], ['lab', 'Lab'], ['cloud', 'Cloud'], ['portable', 'Portable']");
        // an empty field is not drawn, never marked missing
        expect(b).toContain("m.role ? h('p'");
        expect(view).not.toMatch(/is-missing|Needs details|No role yet/);
        expect(b).toContain("data.totals");
        expect(b).toContain('/machines?limit=200');
    });

    test('a machine page: header, facts rail, tabs Hosts, Specs, Tailscale, History; deep link by ?tab=', () => {
        const p = src.machinesPage;
        expect(p).toContain("const TABS = [['hosts', 'Hosts'], ['specs', 'Specs'], ['tailscale', 'Tailscale'], ['history', 'History']]");
        for (const key of ["'machine-header'", "'rail'", "'form:specs'", "'save:specs'", "'tailscale'", "'history'", "'hosts'", '`tab:${id}`', "'back-to-board'"]) expect(p).toContain(key);
        expect(p).not.toContain("'entity-link'");
        expect(p).toContain("ctx.route.query.get('tab')");
        expect(p).toContain('setQuery({ tab:');
        expect(src.machines).toContain('ref ? renderPage(ctx, ref) : renderBoard(ctx)');
    });

    test('Specs: every field optional, site is a select, access notes are plain text with the secret help, the PATCH carries only what changed', () => {
        const p = src.machinesPage;
        expect(p).toContain("const SPEC_TEXTS = ['role', 'os', 'cpu', 'ram', 'gpu', 'storage', 'site', 'owner', 'access_notes', 'vault_ref']");
        expect(p).toContain('formState(it, { texts: SPEC_TEXTS })');
        expect(p).toContain('state.changes()');
        expect(p).toContain("method: 'PATCH', body }");
        expect(p).toContain('SECRET_HELP');
        expect(p).toContain("value: '', text: 'Not stated'");
        expect(p).toContain('Every field is optional');
        expect(p).toMatch(/guard = async/);
        expect(p).toContain('beforeunload');
    });

    test('Hosts: computed from the projects, each with its paths and deployment url, port and container; links to the project page', () => {
        const p = src.machinesPage;
        for (const key of ["'host-project'", "'host-path'", "'host-deployment'", "'no-hosts'"]) expect(p).toContain(key);
        expect(p).toContain("href('projects', [p.slug]");
        expect(p).toContain('port ${d.port}');
        expect(p).toContain('container ${d.container}');
    });

    test('Tailscale tab is the only place with the tailnet addresses and says so; an unknown machine gets a plain sentence', () => {
        const p = src.machinesPage;
        expect(p).toContain("['Tailnet addresses', t.ips.length");
        expect(p).toContain('Only this page shows the tailnet addresses');
        expect(p).toContain("'ts-none'");
        expect(src.machinesBoard).not.toMatch(/\.ips|tailnet_ips/);
    });

    test('History: timeline with Compare and Restore (a confirm first); restore posts the revision, nothing deletes', () => {
        const p = src.machinesPage;
        expect(p).toContain("'compare-back'");
        expect(p).toContain('`${base}/restore`');
        expect(p).toContain('confirmDialog({ title: `Restore revision');
        expect(p).toContain('`${base}?rev=${rev}`');
    });

    test('server text goes in as text: no innerHTML, no inline style attribute, no style property', () => {
        for (const m of MODULES) {
            expect(src[m]).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
            expect(src[m]).not.toMatch(/\bstyle\s*:|\.style\b|setAttribute\(\s*['"]style/);
        }
    });

    test('CSS: the new classes exist and no rule or view needs an inline style', () => {
        const css = read('style.css');
        for (const c of ['.mc-card', '.mc-name', '.mc-hostlist', '.mc-host', '.mc-ts-dl', '.mc-rail', '.mc-desc', '.mc-toolbar']) expect(css).toContain(c);
        const used = new Set([...view.matchAll(/class:\s*[`'"]([^`'"$]+)/g)].flatMap((m) => m[1].split(/\s+/)).filter((c) => /^mc-/.test(c)));
        for (const c of used) expect({ c, has: css.includes(`.${c}`) }).toEqual({ c, has: true });
    });
});
