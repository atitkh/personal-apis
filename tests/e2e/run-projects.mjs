// Browser flow checks for the Projects pages (board home and a project's own page), against a SCRATCH hub seeded by projects-seed.js (9 invented projects
// plus 40 "imported" ones, a legacy host, cached Gitea activity). Headless Chrome through playwright-core. Usage: node run-projects.mjs
// Env: BASE (default http://localhost:3999/admin/), KEY (admin key), SHOTS (output dir).
import { createRequire } from 'module';
import { execSync } from 'child_process';
import fs from 'fs';
import lib from './lib.js';

const require = createRequire(import.meta.url);

const BASE = lib.assertScratchUrl(process.env.BASE || `http://localhost:${process.env.E2E_PORT || 3999}/admin/`);
const KEY = process.env.KEY || lib.KEY;
const SHOTS = lib.shotsDir();
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const errors = [];
let n = 0;
async function check(name, fn) {
    n += 1;
    try {
        const r = await fn();
        if (r === false) throw new Error('returned false');
        results.push(['PASS', n, name]);
    } catch (e) {
        const st = await page.evaluate(() => `hash=${location.hash} dialogs=${[...document.querySelectorAll('dialog[open]')].map((d) => d.className).join(',')}`).catch(() => '');
        results.push(['FAIL', n, `${name} :: ${String(e.message).split('\n')[0].slice(0, 200)} [${st}]`]);
    }
}
const eq = (a, b, what) => { if (a !== b) throw new Error(`${what || 'value'}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, what) => { if (!v) throw new Error(what || 'not true'); };

const browser = await lib.launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });

const go = async (hash) => { await page.goto(`${BASE}#/${hash}`); await page.waitForLoadState('networkidle'); await page.waitForSelector('.content .view', { timeout: 8000 }); await page.waitForTimeout(150); };
// the board's less used actions live in the More menu
const menuItem = async (key) => { await page.locator('[data-key="board-menu-button"]').click(); await page.locator(`[data-key="${key}"]`).click(); };
const hashNow = () => page.evaluate(() => location.hash);
const text = (sel) => page.locator(sel).first().innerText();
const waitToast = (re) => page.waitForFunction((src) => new RegExp(src, 'i').test(document.querySelector('.toast-stack') ? document.querySelector('.toast-stack').innerText : ''), re.source, { timeout: 6000 });
const api = (path) => page.evaluate(async (p) => { const r = await fetch(`/admin/api${p}`, { headers: { 'X-Requested-With': 'hub-admin' } }); return { status: r.status, body: await r.json() }; }, path);
const patchApi = (slug, body) => page.evaluate(async ([s, b]) => (await fetch(`/admin/api/projects/${s}`, { method: 'PATCH', headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status, [slug, body]);
const confirmYes = async () => { await page.locator('dialog[open] .dialog-actions .btn').last().click(); await page.waitForTimeout(250); };
const quiet = async () => { await page.waitForLoadState('networkidle'); await page.waitForTimeout(250); };
const shot = async (name) => {
    const raw = `/tmp/${name}-raw.png`;
    await page.screenshot({ path: raw, fullPage: false });
    execSync(`python3 -I ${new URL('./shrink.py', import.meta.url).pathname} ${raw} ${SHOTS}/${name}.jpg && rm ${raw}`);
};
async function signIn() {
    await page.goto(BASE);
    await page.waitForSelector('input');
    await page.fill('input', KEY);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForSelector('.rail-nav');
    await page.waitForLoadState('networkidle');
}
const P = '.pj-page';
const tab = async (id) => { await page.locator(`${P} [data-key="tab:${id}"]`).click(); await page.waitForSelector(`${P} #pj-panel-${id}:not([hidden])`); };
const one = async (slug) => (await api(`/projects/${slug}`)).body;
// Key facts read as a list; Edit swaps in the form (a save puts the list back).
const editFacts = async () => { if (!(await page.locator(`${P} [data-key="form:details"]`).count())) await page.locator(`${P} [data-key="details-edit"]`).click(); await page.waitForSelector(`${P} [data-key="form:details"]`); };
const openProject = async (slug, t) => { await go(`projects/${slug}${t ? `?tab=${t}` : ''}`); await page.waitForSelector(`${P} .pj-tabs`); };
const saveTab = async (id) => { await page.locator(`${P} [data-key="save:${id}"]`).click(); await waitToast(/Changes saved|Nothing changed/); await quiet(); };
const colCounts = () => page.evaluate(() => [...document.querySelectorAll('.pj-col')].map((c) => `${c.dataset.status}:${c.querySelectorAll('.pj-card').length}`).join(' '));
const dlg = 'dialog[open]';

await signIn();

// ================= the board =================
await check('g j opens Projects; nav item present; no drawer anywhere', async () => {
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('g');
    await page.keyboard.press('j');
    await page.waitForSelector('.view.projects .pj-card');
    eq(await hashNow(), '#/projects', 'hash');
    ok(await page.locator('.rail-nav a', { hasText: 'Projects' }).count(), 'nav item');
    eq(await page.locator('dialog.drawer').count(), 0, 'drawer');
});
await check('the stats header shows the totals and matches the stats endpoint', async () => {
    const s = (await api('/projects/stats')).body.totals;
    const val = async (key) => (await text(`[data-key="${key}"] .stat-value`)).trim();
    eq(await val('stat:total'), String(s.projects), 'total'); eq(s.projects, 50, 'seeded 50');
    eq(await val('stat:published'), String(s.published));
    eq(await val('stat:stale'), '1', 'stale (Lunar Notes, 30 days)');
    eq(await val('stat:commits'), '24', 'commits in 30 days (orbit 12, comet 12)');
    eq(await val('stat:needs'), String(s.needs_details));
    eq(await val('stat:unlinked'), '1', 'one unlinked machine (Legacy Rig)');
    eq(await page.locator('[data-key="stat:commits"] .pj-tile-link').getAttribute('title'), '2 repos read from Gitea', 'commits caption');
    eq(await page.locator('[data-key="stat:total"] .pj-tile-link').getAttribute('title'), '4 active', 'active caption');
});
await check('the status strip counts each status and the board has one column per status in order', async () => {
    eq((await page.locator('.pj-strip .pj-strip-link').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join(' | '), 'All 50 | Active 4 | Paused 1 | Idea 2 | Shipped 42 | Archived 1');
    eq(await colCounts(), 'active:4 paused:1 idea:2 shipped:42 archived:1');
    eq((await text('[data-key="p-count"]')).trim(), '50 projects.');
});
await check('a card: title, categories, next step, last touched, open PRs, machine names (linked and unlinked), a mark only on private ones', async () => {
    const c = page.locator('.pj-card[data-slug="orbit-tracker"]');
    const t = await c.innerText();
    for (const s of ['Orbit Tracker', 'Webapp', 'ML', 'Ship the pass predictor', 'Touched 3 days ago', '2 open PRs', 'dev box', 'laptop', '+1']) ok(t.includes(s), `missing ${s} in ${t.replace(/\s+/g, ' ')}`);
    eq(await c.locator('[data-key="machine"]').count(), 2, 'two machine names and a +1');
    eq(await c.locator('[data-key="private-mark"]').count(), 0, 'published: no mark');
    eq(await c.locator('[data-key="needs"]').count(), 0, 'no gap line unless the board is filtered to Needs details');
    const legacy = page.locator('.pj-card[data-slug="legacy-rig"]');
    eq(await legacy.locator('[data-key="machine-unlinked"]').count(), 1, 'unlinked machine');
    ok((await legacy.locator('[data-key="machine-unlinked"]').getAttribute('class')).includes('is-unlinked'), 'warning text');
    ok((await page.locator('.pj-card[data-slug="lunar-notes"] [data-key="touched"]').getAttribute('class')).includes('is-stale'), 'stale touched');
    eq(await page.locator('.pj-card[data-slug="lunar-notes"] [data-key="private-mark"]').count(), 1, 'a private project says Private');
});
await check('the board holds no paths, commands, notes, page text, vault names or ports', async () => {
    const html = await page.locator('.content').innerHTML();
    for (const s of ['/srv/invented', 'npm test', 'zebra-cache', 'The <strong>public', 'Orbit server login', 'TLE feed', '123456789012', 'orbit.example.test', '8081']) ok(!html.includes(s), `leaked ${s}`);
});
await shot('projects-board');
await check('the status strip filters, the URL keeps it, the active tile is marked and the board becomes one grid', async () => {
    await page.locator('.pj-strip .pj-strip-link', { hasText: 'Idea' }).click(); await quiet();
    ok((await hashNow()).includes('status=idea'), 'hash');
    eq(await page.locator('.pj-card').count(), 2);
    eq(await page.locator('.pj-strip .pj-strip-link[aria-current="true"]').count(), 1);
    eq(await page.locator('.pj-board').count(), 0, 'flat grid');
});
await check('visibility chips combine with a status; the Stale, Needs details and Unlinked tiles and chips filter', async () => {
    await go('projects');
    await page.selectOption('[data-key="f-vis"]', 'private'); await quiet();
    const priv = await page.locator('.pj-card').count();
    eq(priv, 6, 'private');
    await page.locator('.pj-strip .pj-strip-link', { hasText: 'Active' }).click(); await quiet();
    eq(await page.locator('.pj-card').count(), 2, 'private + active (Lunar Notes, Legacy Rig)');
    await go('projects?vis=published');
    eq(await page.locator('.pj-card').count(), 44, 'published');
    await page.locator('[data-key="stat:stale"] a').click(); await quiet();
    eq((await page.locator('.pj-card .pj-title').allInnerTexts()).join(), 'Lunar Notes', 'stale');
    await go('projects?act=unlinked');
    eq((await page.locator('.pj-card .pj-title').allInnerTexts()).join(), 'Legacy Rig', 'unlinked');
    await page.locator('[data-key="stat:needs"] a').click(); await quiet();
    const needs = (await api('/projects/stats')).body.totals.needs_details;
    eq(await page.locator('.pj-card').count(), needs, 'needs details');
    ok(await page.locator('.pj-card[data-slug="nebula-sketches"]').count(), 'a project with no repo needs details');
});
await check('sort: by name reorders the cards; search finds by title and by words only in the notes', async () => {
    await go('projects?status=shipped&sort=name');
    const names = await page.locator('.pj-card .pj-title').allInnerTexts();
    eq(names.join('|'), [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })).join('|'), 'sorted');
    await page.selectOption('[data-key="p-sort"]', 'touched'); await quiet();
    ok(!(await hashNow()).includes('sort='), 'default sort leaves the URL');
    await go('projects');
    await page.fill('[data-key="p-search"]', 'comet'); await page.keyboard.press('Enter'); await quiet();
    eq((await page.locator('.pj-card .pj-title').allInnerTexts()).join(), 'Comet Bot');
    await page.fill('[data-key="p-search"]', 'zebra-cache'); await page.keyboard.press('Enter'); await quiet();
    eq((await page.locator('.pj-card .pj-title').allInnerTexts()).join(), 'Orbit Tracker');
    await page.fill('[data-key="p-search"]', 'nothing-like-this'); await page.keyboard.press('Enter'); await quiet();
    ok((await text('.view.projects .empty')).includes('No project matches'), 'empty state');
});
await check('the 50-project board paints fast (under 2.5 s)', async () => {
    const t0 = Date.now();
    await go('projects');
    await page.waitForSelector('.pj-card');
    ok(Date.now() - t0 < 2500, `took ${Date.now() - t0} ms`);
});
await check('quick add: the form opens in the page, shows the slug, refuses a missing title and a taken slug, creates and opens the new project page', async () => {
    await page.locator('[data-key="new-project"]').click();
    await page.waitForSelector('[data-key="quick-add"] input[name="title"]');
    await page.locator('[data-key="pj-create"]').click();
    await page.waitForFunction(() => /title/i.test(document.querySelector('[data-key="quick-add"] .error').textContent));
    await page.fill('[data-key="quick-add"] input[name="title"]', 'Another');
    await page.fill('[data-key="quick-add"] input[name="slug"]', 'orbit-tracker');
    await page.locator('[data-key="pj-create"]').click();
    await page.waitForFunction(() => /already/i.test(document.querySelector('[data-key="quick-add"] .error').textContent));
    eq((await api('/projects?limit=200')).body.total, 50, 'nothing created');
    await page.fill('[data-key="quick-add"] input[name="title"]', 'Aurora Mapper');
    await page.fill('[data-key="quick-add"] input[name="slug"]', '');
    ok((await text('[data-key="slug-help"]')).includes('aurora-mapper'), 'slug preview');
    await page.selectOption('[data-key="quick-add"] select[name="status"]', 'active');
    await page.locator('[data-key="qa-cat:Webapp"]').check();
    await page.locator('[data-key="qa-cat:Design"]').check();
    eq(await page.locator('[data-key="quick-add"] input[name="kind"]').count(), 0, 'no kind field any more');
    await page.fill('[data-key="quick-add"] input[name="next_step"]', 'Write the first page');
    await page.locator('[data-key="pj-create"]').click();
    await waitToast(/Project added/);
    await page.waitForFunction(() => location.hash === '#/projects/aurora-mapper');
    await page.waitForSelector(`${P} .pj-tabs`);
    const p = await one('aurora-mapper');
    eq(p.title, 'Aurora Mapper'); eq(p.status, 'active'); eq(JSON.stringify(p.categories), JSON.stringify(['Webapp', 'Design'])); ok(!('kind' in p), 'no kind in the API'); eq(p.published, 0); eq(p.rev, 1);
    eq((await text(`${P} [data-key="project-title"]`)).trim(), 'Aurora Mapper');
    eq((await text(`${P} [data-key="next-text"]`)).trim(), 'Write the first page');
});
await check('the palette still offers New project (opens the quick add) and project titles', async () => {
    await go('projects?new=1');
    await page.waitForSelector('[data-key="quick-add"] input[name="title"]');
    eq(await hashNow(), '#/projects', 'new=1 leaves the URL');
    await page.keyboard.press('Control+k');
    await page.waitForSelector('dialog[open] input');
    await page.keyboard.type('aurora');
    await page.waitForFunction(() => /Aurora Mapper/.test(document.querySelector('dialog[open]').innerText));
    await page.keyboard.press('Escape');
});

// ================= a project's own page =================
await check('clicking a card opens the project as a full page (no drawer) with header, chips and six tabs', async () => {
    await go('projects');
    await page.locator('.pj-card[data-slug="orbit-tracker"] a.pj-title').click();
    await page.waitForSelector(`${P} .pj-tabs`);
    eq(await hashNow(), '#/projects/orbit-tracker');
    eq(await page.locator('dialog[open]').count(), 0, 'no dialog or drawer');
    eq((await text(`${P} [data-key="project-title"]`)).trim(), 'Orbit Tracker');
    eq((await page.locator(`${P} [role="tab"]`).allInnerTexts()).map((t) => t.replace(/\s*\d+$/, '')).join(' | '), 'Overview | Where it lives | Activity | Public page | Notes | History');
    eq(await page.locator(`${P} [data-key="tab:overview"]`).getAttribute('aria-selected'), 'true');
    eq(await page.inputValue(`${P} select[name="status"]`), 'active');
    const header = await text(`${P} .pj-hero`);
    for (const s of ['Published', 'Touched 3 days ago', 'Tracks invented satellites', 'All projects']) ok(header.includes(s), `header misses ${s}`);
    const rail = await text(`${P} .pj-rail`);
    for (const s of ['Webapp', 'example/orbit-tracker', 'dev box', 'docker host', 'Revision']) ok(rail.includes(s), `rail misses ${s}`);
    eq(await page.locator(`${P} [data-key="publish-switch"]`).getAttribute('aria-checked'), 'true');
    ok((await text(`${P} [data-key="lint-chip"]`)).includes('clean'), 'lint chip');
    eq(await page.locator(`${P} .pj-rail [data-key="machine"]`).count(), 3);
});
await check('Overview: next step, key facts, health checklist, activity summary, notes preview', async () => {
    eq((await text(`${P} [data-key="next-text"]`)).trim(), 'Ship the pass predictor');
    const kf = await text(`${P} [data-key="details-read"]`);
    for (const s of ['2026-03-02', 'Sam Example', '123456789012', 'memory/projects/orbit.md', 'Orbit server login']) ok(kf.includes(s), `key facts miss ${s}`);
    eq(await page.locator(`${P} [data-key="form:details"]`).count(), 0, 'the form waits behind Edit');
    await editFacts();
    eq(await page.locator(`${P} input[name="kind"]`).count(), 0, 'no kind field');
    eq(await page.locator(`${P} [data-key="categories:Webapp"]`).isChecked(), true, 'Webapp ticked');
    eq(await page.locator(`${P} [data-key="categories:ML"]`).isChecked(), true, 'ML ticked');
    eq(await page.locator(`${P} [data-key="categories:Game"]`).isChecked(), false, 'Game not ticked');
    eq(await page.inputValue(`${P} input[name="started_on"]`), '2026-03-02');
    eq(await page.inputValue(`${P} textarea[name="collaborators"]`), 'Sam Example');
    eq(await page.inputValue(`${P} input[name="discord_thread_id"]`), '123456789012');
    eq(await page.inputValue(`${P} input[name="card_path"]`), 'memory/projects/orbit.md');
    eq(await page.inputValue(`${P} input[name="vault_ref"]`), 'Orbit server login');
    eq(await page.locator(`${P} [data-key="health-list"]`).count(), 0, 'nothing missing: no list');
    eq((await text(`${P} [data-key="health-sum"]`)).trim(), 'All set');
    const sum = await text(`${P} .pj-sumwrap`);
    for (const s of ['12 commits in 30 days, last on', '2 open PRs', '4 open issues', 'Open Activity']) ok(sum.includes(s), `summary misses ${s}`);
    eq(await page.locator(`${P} .pj-sumwrap svg.pj-spark`).count(), 0, 'a few commits are said in words, not drawn');
    ok((await text(`${P} [data-key="notes-preview"]`)).includes('zebra-cache'), 'notes preview');
});
await shot('projects-page');
await check('health checklist flags what is missing and Fix jumps to the right tab', async () => {
    await openProject('nebula-sketches');
    ok(await page.locator(`${P} [data-key="health-list"] li.is-bad`).count() >= 3, 'repo, location and hosts are flagged');
    ok(await page.locator(`${P} [data-check="repo"].is-bad`).count(), 'no repo flagged');
    await page.locator(`${P} [data-check="repo"] .pj-check-go`).click();
    await page.waitForSelector(`${P} #pj-panel-where:not([hidden])`);
    ok((await hashNow()).includes('tab=where'), 'tab in the URL');
});
await check('a project page opens by URL on a tab (deep link) and back returns to the board with the filters kept', async () => {
    await go('projects?status=active&sort=name');
    eq(await page.locator('.pj-card').count(), 5, 'active, incl. Aurora Mapper');
    await page.locator('.pj-card[data-slug="comet-bot"] a.pj-title').click();
    await page.waitForSelector(`${P} .pj-tabs`);
    await page.goBack();
    await page.waitForSelector('.pj-card');
    ok((await hashNow()).includes('status=active') && (await hashNow()).includes('sort=name'), `hash ${await hashNow()}`);
    eq(await page.locator('.pj-card').count(), 5);
    await page.locator('.pj-card[data-slug="comet-bot"] a.pj-title').click();
    await page.waitForSelector(`${P} .pj-tabs`);
    await page.locator(`${P} [data-key="back-to-board"]`).click();
    await page.waitForSelector('.pj-card');
    ok((await hashNow()).includes('status=active'), 'All projects link keeps the filters');
    await openProject('orbit-tracker', 'where');
    eq(await page.locator(`${P} [data-key="tab:where"]`).getAttribute('aria-selected'), 'true');
    ok(await page.locator(`${P} #pj-panel-where`).isVisible(), 'where visible');
});
await check('Where it lives: repos, locations with the machine picker, deployments, commands', async () => {
    eq(await page.locator(`${P} [data-key="rows:repos"] .pj-row`).count(), 2);
    eq(await page.inputValue(`${P} [data-key="rows:repos"] input[name="repos-url"] >> nth=0`), 'https://github.com/example/orbit-tracker');
    eq(await page.locator(`${P} [data-key="rows:locations"] .pj-row`).count(), 2);
    const sel = page.locator(`${P} [data-key="rows:locations"] select[name="locations-host"]`).first();
    eq(await sel.inputValue(), 'dev box');
    const opts = await sel.locator('option').allInnerTexts();
    for (const m of ['dev box', 'laptop', 'docker host', 'nas', 'edge']) ok(opts.includes(m), `picker lacks ${m}: ${opts.join(',')}`);
    eq(await page.locator(`${P} [data-key="rows:deployments"] select[name="deployments-host"]`).first().inputValue(), 'docker host');
    eq(await page.inputValue(`${P} input[name="deployments-port"]`), '8081');
    eq(await page.locator(`${P} [data-key="rows:commands"] .pj-row`).count(), 2);
    eq(await page.locator(`${P} [data-key="legacy-host"]:visible`).count(), 0, 'no legacy host on Orbit Tracker');
    ok((await text(`${P} [data-key="where-intro"]`)).includes('registry'), 'intro');
    eq(await page.locator(`${P} [data-key="save:where"]`).isDisabled(), true, 'Save is off until something changes');
});
await check('edit where it lives: change a path, add a location (pick nas), remove a command, add a deployment (pick edge), save with a Saved state', async () => {
    const loc = page.locator(`${P} [data-key="rows:locations"] .pj-row`).first();
    await loc.locator('input[name="locations-path"]').fill('/srv/invented/orbit-tracker-v2');
    await page.locator(`${P} [data-key="add:locations"]`).click();
    const fresh = page.locator(`${P} [data-key="rows:locations"] .pj-row`).last();
    await fresh.locator('select[name="locations-host"]').selectOption('nas');
    await fresh.locator('input[name="locations-path"]').fill('/mnt/invented/orbit');
    await page.locator(`${P} [data-key="rows:commands"] .pj-row`).last().getByRole('button', { name: 'Remove' }).click();
    await page.locator(`${P} [data-key="add:deployments"]`).click();
    const dep = page.locator(`${P} [data-key="rows:deployments"] .pj-row`).last();
    await dep.locator('select[name="deployments-host"]').selectOption('edge');
    await dep.locator('input[name="deployments-port"]').fill('9090');
    ok((await text(`${P} [data-key="save:where-state"]`)).includes('Unsaved'), 'unsaved note');
    await page.waitForFunction(() => /Where it lives/.test(document.querySelector('.pj-page [data-key="unsaved"]').textContent), null, { timeout: 3000 });
    await saveTab('where');
    ok((await text(`${P} [data-key="save:where-state"]`)).includes('Saved at'), 'saved note');
    eq(await page.locator(`${P} [data-key="unsaved"]`).isVisible(), false, 'page-level note gone');
    const p = await one('orbit-tracker');
    eq(p.locations.length, 3); eq(p.locations[0].path, '/srv/invented/orbit-tracker-v2'); eq(p.locations[2].host, 'nas'); ok(Number.isInteger(p.locations[2].host_id), 'linked');
    eq(p.commands.length, 1); eq(p.commands[0].label, 'test');
    eq(p.deployments.length, 2); eq(p.deployments[1].port, 9090); eq(p.deployments[1].host, 'edge');
    eq(p.repos[0].owner, 'example');
    eq(p.page_md, '# Orbit Tracker\n\nThe **public** page text.\n\n- one\n- two', 'page text untouched');
    ok((await page.locator(`${P} .pj-rail`).textContent()).includes('nas'), 'rail machines follow');
});
await check('a bad port is refused with a message and the Where tab stays on screen', async () => {
    await page.locator(`${P} [data-key="rows:deployments"] .pj-row`).first().locator('input[name="deployments-port"]').fill('99999');
    const rev = (await one('orbit-tracker')).rev;
    await page.locator(`${P} [data-key="save:where"]`).click();
    await page.waitForFunction(() => /port/i.test(document.querySelector('.pj-page [data-key="save:where-error"]').textContent));
    eq(await page.locator(`${P} #pj-panel-where`).isVisible(), true);
    eq((await one('orbit-tracker')).rev, rev, 'nothing saved');
    await page.locator(`${P} [data-key="rows:deployments"] .pj-row`).first().locator('input[name="deployments-port"]').fill('8081');
    eq(await page.locator(`${P} [data-key="save:where"]`).isDisabled(), true, 'back to what was saved: nothing to save');
    await page.locator(`${P} [data-key="rows:deployments"] .pj-row`).first().locator('input[name="deployments-port"]').fill('8082');
    await saveTab('where');
    eq((await one('orbit-tracker')).deployments[0].port, 8082);
    await page.locator(`${P} [data-key="rows:deployments"] .pj-row`).first().locator('input[name="deployments-port"]').fill('8081');
    await saveTab('where');
    eq((await one('orbit-tracker')).deployments[0].port, 8081);
});
await check('a machine the registry does not know is refused: the legacy host shows as not registered, saving it says so and lists valid names', async () => {
    await openProject('legacy-rig', 'where');
    ok(await page.locator(`${P} [data-key="legacy-host"]:visible`).isVisible(), 'legacy notice');
    ok((await text(`${P} [data-key="legacy-host"]:visible`)).includes('"old laptop" is not a registered machine'), 'notice text');
    ok((await text(`${P} [data-key="where-intro"]`)).includes('not in the registry'), 'intro warns');
    ok((await page.locator(`${P} .pj-rail`).textContent()).includes('old laptop'), 'rail machine');
    eq(await page.locator(`${P} .pj-rail [data-key="machine-unlinked"]`).count(), 1);
    const rev = (await one('legacy-rig')).rev;
    await page.fill(`${P} input[name="locations-path"]`, '/srv/invented/legacy-rig-2');
    await page.locator(`${P} [data-key="save:where"]`).click();
    await page.waitForFunction(() => /not a known machine/i.test(document.querySelector('.pj-page [data-key="save:where-error"]').textContent));
    const msg = await text(`${P} [data-key="save:where-error"]`);
    ok(msg.includes('old laptop') && msg.includes('dev box'), `error names the host and valid machines: ${msg}`);
    eq((await one('legacy-rig')).rev, rev, 'nothing saved');
    eq(await page.evaluate(() => document.activeElement && document.activeElement.name), 'locations-host', 'focus on the machine picker');
});
await check('Link to <machine> picks the registry machine; saving links it (host_id set, no unlinked flag) and the warnings go away', async () => {
    await page.locator(`${P} [data-key="link-machine:laptop"]`).click();
    eq(await page.locator(`${P} select[name="locations-host"]`).inputValue(), 'laptop');
    await saveTab('where');
    const p = await one('legacy-rig');
    eq(p.locations[0].host, 'laptop'); ok(Number.isInteger(p.locations[0].host_id), 'host_id'); eq(p.locations[0].unlinked, undefined, 'not unlinked'); eq(p.locations[0].path, '/srv/invented/legacy-rig-2');
    eq(await page.locator(`${P} .pj-rail [data-key="machine-unlinked"]`).count(), 0, 'rail machine is normal now');
    eq(await page.locator(`${P} [data-key="legacy-host"]:visible`).count(), 0);
    ok((await text(`${P} [data-key="where-intro"]`)).includes('Machines are kept in the registry'), 'intro back to normal');
    eq((await api('/projects/stats')).body.totals.unlinked_hosts, 0);
});
await check('Overview: the next step edits in place and saves with Enter; Escape cancels; a secret-looking vault name is refused', async () => {
    await openProject('orbit-tracker');
    await page.locator(`${P} [data-key="next-edit"]`).click();
    await page.fill(`${P} [data-key="next-input"]`, 'Cancelled text');
    await page.keyboard.press('Escape');
    eq((await text(`${P} [data-key="next-text"]`)).trim(), 'Ship the pass predictor');
    await page.locator(`${P} [data-key="next-edit"]`).click();
    await page.fill(`${P} [data-key="next-input"]`, 'Ship the pass predictor and docs');
    await page.waitForFunction(() => /next step/.test(document.querySelector('.pj-page [data-key="unsaved"]').textContent), null, { timeout: 3000 });
    await page.keyboard.press('Enter');
    await waitToast(/Next step saved/); await quiet();
    eq((await one('orbit-tracker')).next_step, 'Ship the pass predictor and docs');
    eq((await text(`${P} [data-key="next-text"]`)).trim(), 'Ship the pass predictor and docs');
    await editFacts();
    await page.fill(`${P} input[name="vault_ref"]`, 'sk-abcdefghijklmnopqrstuvwx1234');
    await page.locator(`${P} [data-key="save:details"]`).click();
    await page.waitForFunction(() => /vault/i.test(document.querySelector('.pj-page [data-key="save:details-error"]').textContent));
    eq((await one('orbit-tracker')).vault_ref, 'Orbit server login');
    await page.fill(`${P} input[name="vault_ref"]`, 'Orbit server login');
    await page.locator(`${P} [data-key="categories:Design"]`).check();
    await saveTab('details');
    eq(JSON.stringify((await one('orbit-tracker')).categories), JSON.stringify(['ML', 'Webapp', 'Design']), 'categories saved, in catalog order');
    await editFacts();
    await page.locator(`${P} [data-key="categories:Design"]`).uncheck();
    await saveTab('details');
});
await check('the status selector in the header saves at once', async () => {
    await page.selectOption(`${P} select[name="status"]`, 'paused');
    await waitToast(/Status: Paused/); await quiet();
    eq((await one('orbit-tracker')).status, 'paused');
    await page.selectOption(`${P} select[name="status"]`, 'active');
    await waitToast(/Status: Active/); await quiet();
    eq((await one('orbit-tracker')).status, 'active');
});
await check('Activity: per repo numbers, sparkline, branches, latest tag, commits; a repo with an error is explained; Refresh without a token says so', async () => {
    await tab('activity');
    const r = page.locator(`${P} [data-repo="example/orbit-tracker"]`);
    ok((await r.innerText()).includes('Wire the dials'), 'commit');
    eq((await r.locator('[data-key="num:commits"] .pj-num').innerText()).trim(), '12');
    eq((await r.locator('[data-key="num:prs"] .pj-num').innerText()).trim(), '2');
    eq((await r.locator('[data-key="num:issues"] .pj-num').innerText()).trim(), '4');
    eq((await r.locator('[data-key="num:tag"] .pj-num').innerText()).trim(), 'v2.0.1');
    eq(await r.locator('svg.pj-spark').count(), 0, 'three commits are not drawn');
    ok((await r.locator('[data-key="commit-line"]').innerText()).includes('Last commit on'), 'the plain line');
    eq(await r.locator('.pj-branch').count(), 2, 'branches');
    ok((await text(`${P} [data-key="activity-not-configured"]`)).includes('GITEA_ACCESS_TOKEN'), 'token note names the variable');
    await page.locator(`${P} [data-key="refresh-project"]`).click();
    await waitToast(/no Gitea token/); await quiet();
    eq(await page.locator(`${P} #pj-panel-activity`).isVisible(), true, 'still on the Activity tab');
});
await check('Public page: public fields, lint result, publish switch (synced with the header), live markdown preview', async () => {
    await tab('public');
    eq(await page.inputValue(`${P} input[name="title"]`), 'Orbit Tracker');
    eq(await page.inputValue(`${P} textarea[name="tech"]`), 'Node.js\nSQLite');
    eq(await page.inputValue(`${P} input[name="date_text"]`), 'March 2026');
    ok((await text(`${P} [data-key="published-state"]`)).includes('Published'), 'indicator');
    const sw = page.locator(`${P} [data-key="publish-switch-panel"]`);
    eq(await sw.getAttribute('role'), 'switch'); eq(await sw.isDisabled(), false); eq(await sw.getAttribute('aria-checked'), 'true');
    ok((await text(`${P} [data-key="switch-text"]`)).includes('Switch off to unpublish'), 'label');
    ok((await text(`${P} [data-key="lint-state"]`)).startsWith('Clean'), 'lint clean');
    eq(await page.locator(`${P} [data-key="lint-finding"]`).count(), 0);
    await page.waitForSelector(`${P} [data-key="preview:page_md"] h1`);
    eq(await text(`${P} [data-key="preview:page_md"] h1`), 'Orbit Tracker');
    eq(await page.locator(`${P} [data-key="preview:page_md"] li`).count(), 2);
    await page.fill(`${P} textarea[name="page_md"]`, '# Orbit Tracker\n\nLive **preview** text.');
    await page.waitForFunction(() => /Live preview text/.test(document.querySelector('.pj-page [data-key="preview:page_md"]').innerText));
});
await check('editing the page text and the summary saves exactly those fields', async () => {
    await page.fill(`${P} textarea[name="summary"]`, 'Updated summary.');
    await saveTab('public');
    const p = await one('orbit-tracker');
    eq(p.page_md, '# Orbit Tracker\n\nLive **preview** text.'); eq(p.summary, 'Updated summary.'); eq(p.published, 1);
    ok((await text(`${P} [data-key="save:public-state"]`)).includes('Saved at'), 'saved state');
});
await check('a page with Windows line endings is left alone when only another field is edited', async () => {
    await openProject('comet-bot');
    const before = (await one('comet-bot')).page_md;
    ok(before.includes('\r\n'), 'seeded with CRLF');
    await page.locator(`${P} [data-key="next-edit"]`).click();
    await page.fill(`${P} [data-key="next-input"]`, 'Add the weekly digest and a feed');
    await page.keyboard.press('Enter');
    await waitToast(/Next step saved/); await quiet();
    const after = await one('comet-bot');
    eq(after.page_md, before, 'page_md unchanged'); eq(after.next_step, 'Add the weekly digest and a feed');
    await tab('public');
    await page.fill(`${P} input[name="doi"]`, '10.1234/example');
    await saveTab('public');
    eq((await one('comet-bot')).page_md, before, 'page_md unchanged after a public save without touching it');
});
await check('Notes: edit the working notes, stack notes and gotchas, with a live preview; each saves on its own', async () => {
    await openProject('orbit-tracker', 'notes');
    ok((await page.inputValue(`${P} textarea[name="notes_md"]`)).includes('zebra-cache'), 'existing notes');
    await page.fill(`${P} textarea[name="notes_md"]`, '# Orbit notes\n\nSwitched to the new cache.');
    await page.waitForFunction(() => /Orbit notes/.test(document.querySelector('.pj-page [data-key="preview:notes_md"]').innerText));
    await page.fill(`${P} textarea[name="gotchas"]`, 'Rate limit is 20 per hour now.');
    await saveTab('notes');
    const p = await one('orbit-tracker');
    eq(p.notes_md, '# Orbit notes\n\nSwitched to the new cache.'); eq(p.gotchas, 'Rate limit is 20 per hour now.'); eq(p.stack_notes, 'Node 20, SQLite');
});
await check('a busy repo (12 commits on 12 days) gets the 30-day strip, on the Overview summary and on its Activity tab', async () => {
    await openProject('comet-bot');
    eq(await page.locator(`${P} .pj-sumwrap svg.pj-spark rect`).count(), 30, 'summary strip');
    await tab('activity');
    const r = page.locator(`${P} [data-repo="example/comet-bot"]`);
    eq(await r.locator('svg.pj-spark rect').count(), 30, 'repo strip');
    eq(await r.locator('[data-key="commit-line"]').count(), 0, 'no plain line next to a chart');
    eq(await r.locator('[data-key="commit"]').count(), 12, 'commit list');
});
await check('History lists the revisions, Compare shows the lines that differ, Restore brings an old version back as a new revision', async () => {
    await openProject('orbit-tracker', 'history');
    const n = (await one('orbit-tracker')).history.length;
    eq(await page.locator(`${P} .rev-list li`).count(), n);
    ok(!(await page.locator(`${P} [data-key="save:history"]`).count()), 'no Save on History');
    await page.locator(`${P} .rev[data-rev="1"] button`, { hasText: 'Compare' }).click();
    await page.waitForSelector(`${P} .diff-plain`);
    const t = await text(`${P} .diff-plain`);
    ok(t.includes('Locations: dev box: /srv/invented/orbit-tracker'), 'old locations line'); ok(t.includes('Summary: Updated summary.'), 'new summary line');
    await page.locator(`${P} [data-key="compare-back"]`).click();
    await page.waitForSelector(`${P} .rev-list`);
    await page.locator(`${P} .rev[data-rev="1"] button`, { hasText: 'Restore' }).click();
    await confirmYes(); await quiet();
    const p = await one('orbit-tracker');
    eq(p.rev, n + 1, 'new revision'); eq(p.locations.length, 2); eq(p.locations[0].path, '/srv/invented/orbit-tracker'); eq(p.summary, 'Tracks invented satellites for the demo.');
    eq(p.published, 1, 'published flag unchanged by restore');
    eq(await page.locator(`${P} .rev-list li`).count(), n + 1, 'list repainted');
});

// ---- leaving with unsaved edits ----
await check('leaving with unsaved edits asks first: Stay keeps the edits, Leave goes to the board without saving', async () => {
    await openProject('lunar-notes');
    await page.locator(`${P} [data-key="next-edit"]`).click();
    await page.fill(`${P} [data-key="next-input"]`, 'Something unsaved');
    await page.locator(`${P} [data-key="back-to-board"]`).click();
    await page.waitForSelector(dlg);
    ok((await text(dlg)).includes('Leave without saving?'), 'asks');
    await page.locator(`${dlg} .dialog-actions .btn`).first().click();
    await page.waitForTimeout(300);
    ok((await hashNow()).startsWith('#/projects/lunar-notes'), 'stayed');
    eq(await page.inputValue(`${P} [data-key="next-input"]`), 'Something unsaved', 'edit kept');
    await page.goBack().catch(() => {});
    await page.waitForSelector(dlg, { timeout: 3000 }).catch(() => {});
    if (await page.locator(dlg).count()) await confirmYes();
    else { await page.locator(`${P} [data-key="back-to-board"]`).click(); await page.waitForSelector(dlg); await confirmYes(); }
    await page.waitForSelector('.pj-card');
    eq((await one('lunar-notes')).next_step, 'Fix the search index');
});

// ---- publish switch and lint ----
const sw = () => page.locator(`${P} [data-key="publish-switch"]`);
await check('publish switch, clean project: lint says Clean; one click publishes; one click unpublishes, no dialog either way', async () => {
    await openProject('lunar-notes', 'public');
    ok((await text(`${P} [data-key="lint-state"]`)).startsWith('Clean'), 'clean');
    eq(await sw().getAttribute('aria-checked'), 'false');
    eq((await one('lunar-notes')).published, 0);
    await sw().click();
    await waitToast(/Published/); await quiet();
    eq(await page.locator(dlg).count(), 0, 'no dialog');
    const p = await one('lunar-notes');
    eq(p.published, 1); ok(Number.isInteger(p.public_id), 'public id');
    eq(await sw().getAttribute('aria-checked'), 'true');
    eq(await page.locator(`${P} [data-key="publish-switch-panel"]`).getAttribute('aria-checked'), 'true', 'the panel switch follows');
    ok((await text(`${P} .pj-hero`)).includes('Published'), 'header chip');
    await shot('projects-publish-clean');
    await sw().click();
    await waitToast(/Unpublished/); await quiet();
    eq(await page.locator(dlg).count(), 0, 'no dialog');
    eq((await one('lunar-notes')).published, 0);
});
await check('publish switch, findings: the list shows before the switch; cancelling changes nothing; confirming publishes; unpublishing is one click', async () => {
    eq(await patchApi('nebula-sketches', { summary: 'Painted at 192.168.4.20 from /home/atit/art/nebula.' }), 200);
    await openProject('nebula-sketches', 'public');
    ok((await text(`${P} [data-key="lint-state"]`)).includes('2 private details'), 'count');
    ok((await text(`${P} [data-key="lint-chip"]`)).includes('2 private details'), 'header chip');
    const items = await page.locator(`${P} [data-key="lint-finding"]`).allInnerTexts();
    eq(items.length, 2);
    ok(items.some((t) => t.includes('Private address') && t.includes('192.168.4.20')), 'ip finding');
    ok(items.some((t) => t.includes('Absolute path') && t.includes('/home/atit/art')), 'path finding');
    ok((await text(`${P} [data-key="switch-text"]`)).includes('asks you to confirm'), 'switch text');
    await shot('projects-publish-findings');
    await sw().click();
    await page.waitForSelector(dlg);
    ok((await text(dlg)).includes('gives away private details'), 'dialog title');
    eq(await page.locator(`${dlg} [data-key="lint-finding"]`).count(), 2);
    await page.locator(`${dlg} .dialog-actions .btn`).first().click();
    await page.waitForTimeout(400);
    eq((await one('nebula-sketches')).published, 0, 'cancel keeps it private');
    eq(await sw().getAttribute('aria-checked'), 'false', 'switch back off');
    await sw().click();
    await page.waitForSelector(dlg);
    await confirmYes();
    await waitToast(/Published/); await quiet();
    eq((await one('nebula-sketches')).published, 1);
    await sw().click();
    await waitToast(/Unpublished/); await quiet();
    eq(await page.locator(dlg).count(), 0, 'no dialog to unpublish');
    eq((await one('nebula-sketches')).published, 0);
});
await check('unsaved edits to the public page stop the switch (publishing reads the saved text); the API refuses without confirm', async () => {
    const was = await page.inputValue(`${P} textarea[name="summary"]`);
    await page.fill(`${P} textarea[name="summary"]`, 'Something else');
    await sw().click();
    await waitToast(/Save or discard/);
    eq(await page.locator(dlg).count(), 0);
    eq((await one('nebula-sketches')).published, 0);
    await page.fill(`${P} textarea[name="summary"]`, was);
    const raw = await page.evaluate(async () => { const r = await fetch('/admin/api/projects/nebula-sketches', { method: 'PATCH', headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ published: 1 }) }); return { status: r.status, body: await r.json() }; });
    eq(raw.status, 409); eq(raw.body.code, 'lint'); eq(raw.body.findings.length, 2);
    eq((await one('nebula-sketches')).published, 0);
});
await check('saving a public field of a published project that adds findings asks to confirm; Cancel saves nothing, Save anyway saves', async () => {
    await patchApi('nebula-sketches', { summary: 'Digital paintings, paused for the winter.' });
    await openProject('orbit-tracker', 'public');
    const was = (await one('orbit-tracker')).summary;
    await page.fill(`${P} textarea[name="summary"]`, 'Now served from localhost:8081');
    await page.locator(`${P} [data-key="save:public"]`).click();
    await page.waitForSelector(dlg);
    ok((await text(dlg)).includes('localhost'), 'finding shown');
    await page.locator(`${dlg} .dialog-actions .btn`).first().click();
    await page.waitForTimeout(300);
    eq((await one('orbit-tracker')).summary, was, 'nothing saved');
    await page.locator(`${P} [data-key="save:public"]`).click();
    await page.waitForSelector(dlg);
    await confirmYes();
    await waitToast(/Changes saved/); await quiet();
    eq((await one('orbit-tracker')).summary, 'Now served from localhost:8081');
    eq(await patchApi('orbit-tracker', { summary: was }), 200);
    eq((await one('orbit-tracker')).summary, was);
});

// ---- delete ----
await check('Delete is in the overflow menu: the confirm names the counts, what stays, backup is on; confirming removes the project and returns to the board', async () => {
    await openProject('aurora-mapper');
    eq(await page.locator(`${P} [data-key="project-delete"]`).isVisible(), false, 'hidden until the menu opens');
    await page.locator(`${P} [data-key="project-menu-button"]`).click();
    await page.locator(`${P} [data-key="project-delete"]`).click();
    await page.waitForSelector('dialog.delete-dialog[open]');
    const t = await text('dialog.delete-dialog[open]');
    for (const s of ['Delete Aurora Mapper?', '1 revision', 'This does not delete']) ok(t.includes(s), `missing ${s}`);
    ok(await page.locator('dialog.delete-dialog[open] input[name="backup"]').isChecked(), 'backup on');
    await page.locator('dialog.delete-dialog[open]').getByRole('button', { name: 'Delete permanently' }).click();
    await waitToast(/Deleted Aurora Mapper/); await quiet();
    eq((await api('/projects/aurora-mapper')).status, 404);
    eq((await api('/projects?limit=200')).body.total, 50);
    await page.waitForSelector('.pj-card');
    ok((await hashNow()).startsWith('#/projects') && !(await hashNow()).includes('aurora'), `hash ${await hashNow()}`);
    eq(await page.locator('.pj-card[data-slug="aurora-mapper"]').count(), 0);
});
await check('a missing project in the URL says so with a way back to the board', async () => {
    await go('projects/no-such-project');
    await page.waitForSelector('.view.projects .empty');
    ok((await text('.view.projects .empty')).includes('gone or never existed'), 'says so');
    await page.locator('.view.projects .empty a').click();
    await page.waitForSelector('.pj-card');
});

// ================= stage 6a: shared categories and not-applicable facets =================
await check('cards show category chips; the category filter narrows the board, keeps its URL and clears', async () => {
    await go('projects');
    const chips = await page.locator('.pj-card[data-slug="orbit-tracker"] [data-key="category-chip"]').allInnerTexts();
    eq(chips.join(), 'Webapp,ML', 'orbit chips');
    await page.selectOption('[data-key="f-cat"]', 'Design'); await quiet();
    ok((await hashNow()).includes('cat=Design'), `hash ${await hashNow()}`);
    const slugs = await page.locator('.pj-card').evaluateAll((els) => els.map((e) => e.dataset.slug).sort());
    eq(slugs.join(), 'nebula-sketches,pixel-poster', 'only Design projects');
    eq((await text('[data-key="p-count"]')).trim(), '2 of 50 projects.');
    await page.locator('[data-key="clear-filters"]').click(); await quiet();
});
await check('Manage categories: the shared list with counts, file-owned ones locked, add, rename (projects follow), reorder, delete refused while used and allowed when free', async () => {
    await go('projects');
    await menuItem('manage-categories');
    await page.waitForSelector('[data-key="cat-list"] [data-key^="cat:"]');
    eq(await page.locator('[data-key="cat-list"] > li').count(), 9);
    eq(await page.locator('[data-key="cat-list"] [data-key="file-owned"]').count(), 3, 'three file-owned');
    ok(await page.locator('[data-key="cat-rename:In the Media"]').isDisabled(), 'In the Media cannot be renamed');
    ok(await page.locator('[data-key="cat-delete:Research"]').isDisabled(), 'Research cannot be deleted');
    ok((await page.locator('[data-key="cat:Design"]').innerText()).includes('2 projects'), 'Design counts its projects');
    // add
    await page.fill('[data-key="cat-new"]', 'Sound'); await page.locator('[data-key="cat-add"]').click();
    await waitToast(/Sound added/); await quiet();
    eq(await page.locator('[data-key="cat-list"] > li').count(), 10);
    // rename, with a project that uses it following
    await patchApi('pulsar-clock', { categories: ['Webapp', 'Sound'] });
    await page.locator('[data-key="cat-rename:Sound"]').click();
    await page.fill('[data-key="cat-rename-input"]', 'Audio'); await page.locator('[data-key="cat-rename-save"]').click();
    await waitToast(/Renamed\. 1 project follow/); await quiet();
    eq(JSON.stringify((await one('pulsar-clock')).categories), JSON.stringify(['Webapp', 'Audio']), 'cascade');
    // reorder
    await page.locator('[data-key="cat-up:Audio"]').click(); await quiet();
    const names = (await api('/projects/categories')).body.categories.map((c) => c.name);
    eq(names.slice(-3).join(), 'In the Media,Audio,Community Engagements', 'moved up');
    // delete: refused while used (the server names the projects), then allowed
    await page.locator('[data-key="cat-delete:Audio"]').click();
    await waitToast(/used by 1 project/); await quiet();
    ok((await api('/projects/categories')).body.categories.some((c) => c.name === 'Audio'), 'still there');
    await patchApi('pulsar-clock', { categories: ['Webapp'] });
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    await menuItem('manage-categories');
    await page.waitForSelector('[data-key="cat:Audio"]');
    await page.locator('[data-key="cat-delete:Audio"]').click();
    await page.waitForSelector(`${dlg}`);
    await confirmYes(); await waitToast(/Audio deleted/); await quiet();
    eq(await page.locator('[data-key="cat-list"] > li').count(), 9);
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    eq(await page.locator('dialog[open]').count(), 0, 'drawer closed');
});
await check('renaming a category from the panel changes the chip on the board once the drawer closes', async () => {
    await go('projects');
    await menuItem('manage-categories');
    await page.waitForSelector('[data-key="cat:Game"]');
    await page.locator('[data-key="cat-rename:Game"]').click();
    await page.fill('[data-key="cat-rename-input"]', 'Games'); await page.locator('[data-key="cat-rename-save"]').click();
    await waitToast(/Renamed/); await quiet();
    await page.keyboard.press('Escape'); await page.waitForTimeout(500); await quiet();
    eq((await page.locator('.pj-card[data-slug="quasar-game"] [data-key="category-chip"]').allInnerTexts()).join(), 'Games');
    const id = (await api('/projects/categories')).body.categories.find((c) => c.name === 'Games').id;
    await page.evaluate(async (i) => fetch(`/admin/api/projects/categories/${i}`, { method: 'PATCH', headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Game' }) }), id);
});
await check('N/A toggles: tick what does not apply on the Overview; Needs details, the health checklist and the Activity tab follow; a facet with data cannot be ticked', async () => {
    const needs = async () => (await api('/projects/stats')).body.totals.needs_details;
    const before = await needs();
    await openProject('pulsar-clock');
    await editFacts();
    eq(await page.locator(`${P} [data-key="choices:na"] input`).count(), 3, 'three toggles');
    eq(await page.locator(`${P} input[data-key="na:no_repo"]`).isChecked(), false, 'nothing is assumed');
    ok((await text(`${P} [data-key="health-list"] li[data-check="repo"]`)).includes('Has a repo'), 'repo check shown');
    ok(await page.locator(`${P} [data-key="health-list"] li.is-bad`).count() >= 2, 'repo and location missing');
    await page.locator(`${P} input[data-key="na:no_repo"]`).check();
    await saveTab('details');
    eq(JSON.stringify((await one('pulsar-clock')).na), JSON.stringify(['no_repo']));
    ok((await text(`${P} [data-key="health-list"] li[data-check="repo"]`)).includes('N/A'), 'repo is N/A');
    eq(await page.locator(`${P} [data-key="health-list"] li[data-check="repo"].is-na`).count(), 1, 'neutral, not failing');
    eq(await needs(), before, 'still needs a location');
    await editFacts();
    await page.locator(`${P} input[data-key="na:no_location"]`).check();
    await saveTab('details');
    eq(await needs(), before - 1, 'no longer needs details');
    ok((await text(`${P} [data-key="health-sum"]`)).includes('All set') || (await page.locator(`${P} [data-key="health-list"] li.is-bad`).count()) <= 1, 'health follows');
    await tab('activity');
    ok((await text(`${P} [data-key="activity-no-repo-by-design"]`)).includes('No repo by design'), 'activity wording');
    // a facet that holds data cannot be ticked
    await openProject('orbit-tracker');
    await editFacts();
    ok(await page.locator(`${P} input[data-key="na:no_repo"]`).isDisabled(), 'orbit lists repos');
    ok((await text(`${P} [data-key="choices:na"]`)).includes('remove them first'), 'says why');
    // back to unset
    await openProject('pulsar-clock');
    await editFacts();
    await page.locator(`${P} input[data-key="na:no_repo"]`).uncheck(); await page.locator(`${P} input[data-key="na:no_location"]`).uncheck();
    await saveTab('details');
    eq(JSON.stringify((await one('pulsar-clock')).na), '[]');
    eq(await needs(), before, 'back');
});
await check('a project whose facets are all N/A is not in Needs details, and its card says No repo by design', async () => {
    await go('projects?act=needs');
    await page.waitForSelector('.pj-card');
    eq(await page.locator('.pj-card[data-slug="pixel-poster"]').count(), 0, 'pixel poster is complete');
    ok(await page.locator('.pj-card[data-slug="nebula-sketches"]').count(), 'nebula still lacks a location');
    await go('projects');
    eq(await page.locator('.pj-card[data-slug="pixel-poster"] [data-key="needs"]').count(), 0, 'no gap named');
    await go('projects?act=needs');
    await page.waitForSelector('.pj-card');
    ok(await page.locator('.pj-card[data-slug="nebula-sketches"] [data-key="needs"]').innerText().then((t) => t.includes('location')), 'in the Needs details view a card names what is missing');
    await shot('projects-na-card');
});

// ---- narrow windows ----
const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
await check('800 px: the board scrolls sideways inside itself, the page does not; a project page and its Where tab fit', async () => {
    await page.setViewportSize({ width: 800, height: 900 });
    await go('projects');
    await page.waitForSelector('.pj-card');
    ok(await fits(), 'board page width');
    await shot('projects-board-800');
    await openProject('orbit-tracker', 'where');
    ok(await fits(), 'project page width');
    for (const t of ['overview', 'activity', 'public', 'notes', 'history']) { await tab(t); ok(await fits(), `${t} fits`); }
    await page.setViewportSize({ width: 1280, height: 900 });
});
await check('390 px: the board is one column and a project page fits', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await go('projects');
    await page.waitForSelector('.pj-card');
    ok(await fits(), 'board width');
    await openProject('orbit-tracker', 'where');
    ok(await fits(), 'page width');
    ok(await page.evaluate(() => { const d = document.querySelector('.pj-page .pj-panels'); return d.scrollWidth <= d.clientWidth + 1; }), 'no sideways scroll in the panels');
    await shot('projects-mobile');
    await page.setViewportSize({ width: 1280, height: 900 });
});
await check('no console errors in the whole run', async () => eq(errors.length, 0, errors.slice(0, 3).join(' | ')));

await browser.close();
for (const r of results) console.log(r.join(' '));
console.log(`${results.filter((r) => r[0] === 'PASS').length} pass, ${results.filter((r) => r[0] === 'FAIL').length} fail`);
process.exit(results.some((r) => r[0] === 'FAIL') ? 1 : 0);
