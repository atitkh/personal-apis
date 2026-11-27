// Browser flow checks for the Projects dashboard view, against a SCRATCH hub seeded by projects-seed.js (8 invented projects
// plus 40 "imported" ones). Headless Chrome through playwright-core. Usage: node run-projects.mjs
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

const settleDrawer = async () => {
    if (!(await page.locator('dialog.drawer[open]').count())) return;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog.drawer[open]'), null, { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(400);
};
const go = async (hash) => { await settleDrawer(); await page.goto(`${BASE}#/${hash}`); await page.waitForLoadState('networkidle'); await page.waitForSelector('.content .view', { timeout: 8000 }); };
const hashNow = () => page.evaluate(() => location.hash);
const text = (sel) => page.locator(sel).first().innerText();
const waitToast = (re) => page.waitForFunction((src) => new RegExp(src, 'i').test(document.querySelector('.toast-stack') ? document.querySelector('.toast-stack').innerText : ''), re.source, { timeout: 6000 });
const api = (path) => page.evaluate(async (p) => { const r = await fetch(`/admin/api${p}`, { headers: { 'X-Requested-With': 'hub-admin' } }); return { status: r.status, body: await r.json() }; }, path);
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
const D = 'dialog.drawer[open]';
const tab = async (id) => { await page.locator(`${D} [data-key="tab:${id}"]`).click(); await page.waitForSelector(`${D} #pj-panel-${id}:not([hidden])`); };
const one = async (slug) => (await api(`/projects/${slug}`)).body;
const openProject = async (slug) => { await go(`projects/${slug}`); await page.waitForSelector(`${D} .pj-tabs`); };
const save = async () => { await page.locator(`${D} [data-key="pj-save"]`).click(); await waitToast(/Changes saved|Nothing changed/); await quiet(); };

await signIn();

// ---- list ----
await check('g j opens Projects; nav item present', async () => {
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('g');
    await page.keyboard.press('j');
    await page.waitForSelector('.view.projects');
    eq(await hashNow(), '#/projects', 'hash');
    ok(await page.locator('.rail-nav a', { hasText: 'Projects' }).count(), 'nav item');
});
await check('cards are grouped by status in the order Active, Paused, Idea, Shipped, Archived', async () => {
    await page.waitForSelector('.pj-card');
    const heads = await page.locator('.pj-group .section-title').allInnerTexts();
    eq(heads.join(' | '), 'Active, 3 | Paused, 1 | Idea, 2 | Shipped, 41 | Archived, 1');
    eq(await page.locator('.pj-card').count(), 48);
    eq((await text('[data-key="p-count"]')).trim(), '48 projects');
});
await check('a card shows title, status, Published or Private, summary, next step and kind', async () => {
    const c = page.locator('.pj-card[data-slug="orbit-tracker"]');
    const t = await c.innerText();
    for (const s of ['Orbit Tracker', 'Active', 'Published', 'product', 'Tracks invented satellites', 'Next: Ship the pass predictor', '1 repo, 2 locations']) ok(t.includes(s), `missing ${s} in ${t}`);
    ok((await page.locator('.pj-card[data-slug="lunar-notes"]').innerText()).includes('Private'), 'private chip');
});
await check('the list holds no paths, commands, notes, page text or vault names', async () => {
    const html = await page.locator('.content').innerHTML();
    for (const s of ['/srv/invented', 'npm test', 'zebra-cache', 'The <strong>public', 'Orbit server login', 'TLE feed', '123456789012']) ok(!html.includes(s), `leaked ${s}`);
});
await check('status chips filter, the URL keeps the filter, the active chip is marked', async () => {
    await page.locator('nav[aria-label="Filter by status"] .chip-link', { hasText: 'Idea' }).click(); await quiet();
    ok((await hashNow()).includes('status=idea'), 'hash');
    eq(await page.locator('.pj-card').count(), 2);
    eq(await page.locator('nav[aria-label="Filter by status"] .chip-link[aria-current="true"]').count(), 1);
});
await check('visibility chips: Published and Private, combined with a status', async () => {
    await go('projects');
    await page.locator('nav[aria-label="Filter by visibility"] .chip-link', { hasText: 'Private' }).click(); await quiet();
    eq(await page.locator('.pj-card').count(), 5, 'private');
    await page.locator('nav[aria-label="Filter by status"] .chip-link', { hasText: 'Active' }).click(); await quiet();
    eq(await page.locator('.pj-card').count(), 1, 'private + active');
    eq(await page.locator('.pj-card .pj-title').first().innerText(), 'Lunar Notes');
    await go('projects?vis=published');
    eq(await page.locator('.pj-card').count(), 43, 'published');
});
await check('search finds by title, and by words only in the notes', async () => {
    await go('projects');
    await page.fill('[data-key="p-search"]', 'comet'); await page.keyboard.press('Enter'); await quiet();
    eq((await page.locator('.pj-card .pj-title').allInnerTexts()).join(), 'Comet Bot');
    await page.fill('[data-key="p-search"]', 'zebra-cache'); await page.keyboard.press('Enter'); await quiet();
    eq((await page.locator('.pj-card .pj-title').allInnerTexts()).join(), 'Orbit Tracker');
    await page.fill('[data-key="p-search"]', 'nothing-like-this'); await page.keyboard.press('Enter'); await quiet();
    ok((await text('.view.projects .empty')).includes('No project matches'), 'empty state');
});
await check('the 48-project list paints fast (under 2.5 s)', async () => {
    const t0 = Date.now();
    await go('projects');
    await page.waitForSelector('.pj-card');
    ok(Date.now() - t0 < 2500, `took ${Date.now() - t0} ms`);
});
await shot('projects-list');

// ---- the drawer ----
await check('clicking a card opens its drawer on Overview with the private facts', async () => {
    await page.locator('.pj-card[data-slug="orbit-tracker"] a.pj-title').click();
    await page.waitForSelector(`${D} .pj-tabs`);
    eq(await hashNow(), '#/projects/orbit-tracker');
    eq((await page.locator(`${D} [role="tab"]`).allInnerTexts()).map((t) => t.replace(/\s+\d+$/, '')).join(' | '), 'Overview | Where it lives | Public page | Notes | History');
    eq(await page.locator(`${D} [data-key="tab:overview"]`).getAttribute('aria-selected'), 'true');
    eq(await page.inputValue(`${D} select[name="status"]`), 'active');
    eq(await page.inputValue(`${D} input[name="kind"]`), 'product');
    eq(await page.inputValue(`${D} input[name="next_step"]`), 'Ship the pass predictor');
    eq(await page.inputValue(`${D} input[name="started_on"]`), '2026-03-02');
    eq(await page.inputValue(`${D} textarea[name="collaborators"]`), 'Sam Example');
    eq(await page.inputValue(`${D} input[name="discord_thread_id"]`), '123456789012');
    eq(await page.inputValue(`${D} input[name="card_path"]`), 'memory/projects/orbit.md');
    eq(await page.inputValue(`${D} input[name="vault_ref"]`), 'Orbit server login');
});
await check('Where it lives lists repos, locations, deployments, commands, stack notes and gotchas', async () => {
    await tab('where');
    eq(await page.locator(`${D} [data-key="rows:repos"] .pj-row`).count(), 1);
    eq(await page.inputValue(`${D} input[name="repos-url"]`), 'https://github.com/example/orbit-tracker');
    eq(await page.inputValue(`${D} select[name="repos-host"]`), 'github');
    eq(await page.locator(`${D} [data-key="rows:locations"] .pj-row`).count(), 2);
    eq(await page.locator(`${D} [data-key="rows:deployments"] .pj-row`).count(), 1);
    eq(await page.inputValue(`${D} input[name="deployments-port"]`), '8081');
    eq(await page.locator(`${D} [data-key="rows:commands"] .pj-row`).count(), 2);
    eq(await page.inputValue(`${D} textarea[name="stack_notes"]`), 'Node 20, SQLite');
    ok((await page.inputValue(`${D} textarea[name="gotchas"]`)).includes('rate limits'), 'gotchas');
});
await check('edit where it lives: change a path, add a location, remove a command, add a deployment, save', async () => {
    const loc = page.locator(`${D} [data-key="rows:locations"] .pj-row`).first();
    await loc.locator('input[name="locations-path"]').fill('/srv/invented/orbit-tracker-v2');
    await page.locator(`${D} [data-key="add:locations"]`).click();
    const fresh = page.locator(`${D} [data-key="rows:locations"] .pj-row`).last();
    await fresh.locator('input[name="locations-host"]').fill('nas');
    await fresh.locator('input[name="locations-path"]').fill('/mnt/invented/orbit');
    await page.locator(`${D} [data-key="rows:commands"] .pj-row`).last().getByRole('button', { name: 'Remove' }).click();
    await page.locator(`${D} [data-key="add:deployments"]`).click();
    const dep = page.locator(`${D} [data-key="rows:deployments"] .pj-row`).last();
    await dep.locator('input[name="deployments-host"]').fill('edge');
    await dep.locator('input[name="deployments-port"]').fill('9090');
    ok((await text(`${D} .pj-dirty`)).includes('Unsaved'), 'unsaved note');
    await save();
    const p = await one('orbit-tracker');
    eq(p.rev, 2, 'rev');
    eq(p.locations.length, 3); eq(p.locations[0].path, '/srv/invented/orbit-tracker-v2'); eq(p.locations[2].host, 'nas');
    eq(p.commands.length, 1); eq(p.commands[0].label, 'test');
    eq(p.deployments.length, 2); eq(p.deployments[1].port, 9090);
    eq(p.repos[0].owner, 'example'); eq(p.repos[0].name, 'orbit-tracker');
    eq(p.page_md, '# Orbit Tracker\n\nThe **public** page text.\n\n- one\n- two', 'page text untouched');
});
await check('a bad port is refused with a message and the Where tab stays on screen', async () => {
    await tab('where');
    await page.locator(`${D} [data-key="rows:deployments"] .pj-row`).first().locator('input[name="deployments-port"]').fill('99999');
    await page.locator(`${D} [data-key="pj-save"]`).click();
    await page.waitForFunction(() => /port/i.test(document.querySelector('dialog.drawer[open] .error').textContent));
    eq(await page.locator(`${D} #pj-panel-where`).isVisible(), true);
    eq((await one('orbit-tracker')).rev, 2, 'nothing saved');
    await page.locator(`${D} [data-key="rows:deployments"] .pj-row`).first().locator('input[name="deployments-port"]').fill('8081');
    await save();
    eq((await one('orbit-tracker')).deployments[0].port, 8081);
});
await check('a secret-looking vault name is refused and points at the Overview field', async () => {
    await tab('overview');
    await page.fill(`${D} input[name="vault_ref"]`, 'sk-abcdefghijklmnopqrstuvwx1234');
    await page.locator(`${D} [data-key="pj-save"]`).click();
    await page.waitForFunction(() => /vault/i.test(document.querySelector('dialog.drawer[open] .error').textContent));
    eq((await one('orbit-tracker')).vault_ref, 'Orbit server login');
    await page.fill(`${D} input[name="vault_ref"]`, 'Orbit server login');
});

// ---- public page ----
await check('Public page: public fields, Published indicator, an enabled publish switch showing it is on', async () => {
    await openProject('orbit-tracker');
    await tab('public');
    eq(await page.inputValue(`${D} input[name="title"]`), 'Orbit Tracker');
    eq(await page.inputValue(`${D} textarea[name="tech"]`), 'Node.js\nSQLite');
    eq(await page.inputValue(`${D} input[name="date_text"]`), 'March 2026');
    ok((await text(`${D} [data-key="published-state"]`)).includes('Published'), 'indicator');
    const sw = page.locator(`${D} [data-key="publish-switch"]`);
    eq(await sw.getAttribute('role'), 'switch');
    eq(await sw.isDisabled(), false, 'enabled');
    eq(await sw.getAttribute('aria-checked'), 'true');
    ok((await text(`${D} .pj-switch-row`)).includes('Switch off to unpublish'), 'label');
    ok(!(await text(`${D} .pj-switch-row`)).includes('stage 3'), 'no stage 3 wording');
    ok((await text(`${D} [data-key="lint-state"]`)).startsWith('Clean'), 'lint clean');
    eq(await page.locator(`${D} [data-key="lint-finding"]`).count(), 0);
});
await check('the markdown editor shows the existing page text and Preview renders it', async () => {
    ok((await page.inputValue(`${D} textarea[name="page_md"]`)).startsWith('# Orbit Tracker'), 'existing text');
    await page.locator(`${D} [data-key="md:page_md:preview"]`).click();
    await page.waitForSelector(`${D} .pj-preview:not([hidden]) h1`);
    eq(await text(`${D} .pj-preview h1`), 'Orbit Tracker');
    eq(await page.locator(`${D} .pj-preview li`).count(), 2);
    eq(await page.locator(`${D} textarea[name="page_md"]`).isVisible(), false);
    await page.locator(`${D} [data-key="md:page_md:write"]`).click();
    eq(await page.locator(`${D} textarea[name="page_md"]`).isVisible(), true);
});
await check('editing the page text and the summary saves exactly those fields', async () => {
    await page.fill(`${D} textarea[name="page_md"]`, '# Orbit Tracker\n\nNew paragraph.');
    await page.fill(`${D} textarea[name="summary"]`, 'Updated summary.');
    await save();
    const p = await one('orbit-tracker');
    eq(p.page_md, '# Orbit Tracker\n\nNew paragraph.'); eq(p.summary, 'Updated summary.'); eq(p.rev, 3, 'rev'); eq(p.published, 1);
});
await check('a page with Windows line endings is left alone when only another field is edited', async () => {
    await openProject('comet-bot');
    const before = (await one('comet-bot')).page_md;
    ok(before.includes('\r\n'), 'seeded with CRLF');
    await page.fill(`${D} input[name="next_step"]`, 'Add the weekly digest and a feed');
    await save();
    const after = await one('comet-bot');
    eq(after.page_md, before, 'page_md unchanged'); eq(after.next_step, 'Add the weekly digest and a feed');
});

// ---- notes ----
await check('Notes tab: edit the working notes and preview them', async () => {
    await openProject('orbit-tracker');
    await tab('notes');
    ok((await page.inputValue(`${D} textarea[name="notes_md"]`)).includes('zebra-cache'), 'existing notes');
    await page.fill(`${D} textarea[name="notes_md"]`, '# Orbit notes\n\nSwitched to the new cache.');
    await page.locator(`${D} [data-key="md:notes_md:preview"]`).click();
    await page.waitForSelector(`${D} .pj-preview:not([hidden]) h1`);
    await page.locator(`${D} [data-key="md:notes_md:write"]`).click();
    await save();
    eq((await one('orbit-tracker')).notes_md, '# Orbit notes\n\nSwitched to the new cache.');
});

// ---- history ----
await check('History lists the revisions, Compare shows the lines that differ, Restore brings an old version back as a new revision', async () => {
    await openProject('orbit-tracker');
    await tab('history');
    eq(await page.locator(`${D} .rev-list li`).count(), 4);
    ok(!(await page.locator(`${D} [data-key="pj-save"]`).isVisible()), 'no Save on History');
    await page.locator(`${D} .rev[data-rev="1"] button`, { hasText: 'Compare' }).click();
    await page.waitForSelector(`${D} .diff-plain`);
    const t = await text(`${D} .diff-plain`);
    ok(t.includes('Locations: dev box: /srv/invented/orbit-tracker'), 'old locations line'); ok(t.includes('Summary: Updated summary.'), 'new summary line');
    await page.locator(`${D} [data-key="compare-back"]`).click();
    await page.waitForSelector(`${D} .rev-list`);
    await page.locator(`${D} .rev[data-rev="1"] button`, { hasText: 'Restore' }).click();
    await confirmYes(); await quiet();
    const p = await one('orbit-tracker');
    eq(p.rev, 5, 'new revision'); eq(p.locations.length, 2); eq(p.locations[0].path, '/srv/invented/orbit-tracker'); eq(p.summary, 'Tracks invented satellites for the demo.');
    eq(p.published, 1, 'published flag unchanged by restore');
});

// ---- discard guard ----
await check('closing with unsaved changes asks first; Discard closes without saving', async () => {
    await openProject('lunar-notes');
    await page.fill(`${D} input[name="next_step"]`, 'Something unsaved');
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog[open] .dialog-actions');
    ok((await text('dialog[open]:not(.drawer)')).includes('Discard your changes?'), 'asks');
    await confirmYes();
    await page.waitForFunction(() => !document.querySelector('dialog.drawer[open]'), null, { timeout: 4000 });
    eq((await one('lunar-notes')).next_step, 'Fix the search index');
});

// ---- create ----
await check('New project: slug shown from the title, created, drawer opens on it', async () => {
    await go('projects?new=1');
    await page.waitForSelector(`${D} input[name="title"]`);
    await page.fill(`${D} input[name="title"]`, 'Aurora Mapper');
    ok((await text(`${D} [data-key="slug-help"]`)).includes('aurora-mapper'), 'slug preview');
    await page.selectOption(`${D} select[name="status"]`, 'active');
    await page.fill(`${D} input[name="kind"]`, 'Tool');
    await page.fill(`${D} input[name="next_step"]`, 'Write the first page');
    await page.locator(`${D} [data-key="pj-create"]`).click();
    await waitToast(/Project added/);
    await page.waitForFunction(() => location.hash === '#/projects/aurora-mapper');
    await page.waitForSelector(`${D} .pj-tabs`);
    const p = await one('aurora-mapper');
    eq(p.title, 'Aurora Mapper'); eq(p.status, 'active'); eq(p.kind, 'tool'); eq(p.published, 0); eq(p.rev, 1);
    eq(await page.inputValue(`${D} input[name="next_step"]`), 'Write the first page');
});
await check('New project: a title is required, a taken slug is refused with a message', async () => {
    await go('projects?new=1');
    await page.waitForSelector(`${D} input[name="title"]`);
    await page.locator(`${D} [data-key="pj-create"]`).click();
    await page.waitForFunction(() => /title/i.test(document.querySelector('dialog.drawer[open] .error').textContent));
    await page.fill(`${D} input[name="title"]`, 'Another');
    await page.fill(`${D} input[name="slug"]`, 'orbit-tracker');
    await page.locator(`${D} [data-key="pj-create"]`).click();
    await page.waitForFunction(() => /already/i.test(document.querySelector('dialog.drawer[open] .error').textContent));
    eq((await api('/projects?limit=200')).body.total, 49);
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog[open] .dialog-actions');
    await confirmYes();
});
await check('palette: New project and project titles are offered; Go to lists Projects', async () => {
    await go('projects');
    await page.keyboard.press('Control+k');
    await page.waitForSelector('dialog[open] input');
    await page.keyboard.type('aurora');
    await page.waitForFunction(() => /Aurora Mapper/.test(document.querySelector('dialog[open]').innerText));
    await page.keyboard.press('Escape');
});

// ---- publish switch and lint ----
const sw = () => page.locator(`${D} [data-key="publish-switch"]`);
const dlg = 'dialog[open]:not(.drawer)';
await check('publish switch, clean project: lint says Clean; one click publishes; one click unpublishes, no dialog either way', async () => {
    await openProject('lunar-notes');
    await tab('public');
    ok((await text(`${D} [data-key="lint-state"]`)).startsWith('Clean'), 'clean');
    eq(await sw().getAttribute('aria-checked'), 'false');
    eq((await one('lunar-notes')).published, 0);
    await sw().click();
    await waitToast(/Published/); await quiet();
    eq(await page.locator(dlg).count(), 0, 'no dialog');
    const p = await one('lunar-notes');
    eq(p.published, 1); ok(Number.isInteger(p.public_id), 'public id');
    await tab('public');
    eq(await sw().getAttribute('aria-checked'), 'true');
    await shot('projects-publish-clean');
    await sw().click();
    await waitToast(/Unpublished/); await quiet();
    eq(await page.locator(dlg).count(), 0, 'no dialog');
    eq((await one('lunar-notes')).published, 0);
});
await check('publish switch, findings: the list shows before the switch; cancelling changes nothing; confirming publishes; unpublishing is one click', async () => {
    const r = await page.evaluate(async () => (await fetch('/admin/api/projects/nebula-sketches', { method: 'PATCH', headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ summary: 'Runs at 192.168.4.20 and /home/atit/art' }) })).status);
    eq(r, 200);
    await openProject('nebula-sketches');
    await tab('public');
    ok((await text(`${D} [data-key="lint-state"]`)).includes('2 private details'), 'count');
    const items = await page.locator(`${D} [data-key="lint-finding"]`).allInnerTexts();
    eq(items.length, 2);
    ok(items.some((t) => t.includes('Private address') && t.includes('192.168.4.20')), 'ip finding');
    ok(items.some((t) => t.includes('Absolute path') && t.includes('/home/atit/art')), 'path finding');
    ok((await text(`${D} .pj-switch-row`)).includes('asked to confirm'), 'switch text');
    await shot('projects-publish-findings');
    await sw().click();
    await page.waitForSelector(dlg);
    ok((await text(dlg)).includes('gives away private details'), 'dialog title');
    eq(await page.locator(`${dlg} [data-key="lint-finding"]`).count(), 2);
    await page.locator(`${dlg} .dialog-actions .btn`).first().click();
    await page.waitForTimeout(300);
    eq((await one('nebula-sketches')).published, 0, 'cancel keeps it private');
    await sw().click();
    await page.waitForSelector(dlg);
    await confirmYes();
    await waitToast(/Published/); await quiet();
    eq((await one('nebula-sketches')).published, 1);
    await tab('public');
    await sw().click();
    await waitToast(/Unpublished/); await quiet();
    eq(await page.locator(dlg).count(), 0, 'no dialog to unpublish');
    eq((await one('nebula-sketches')).published, 0);
});
await check('unsaved edits stop the switch (publishing reads the saved text); the API refuses without confirm', async () => {
    await tab('public');
    const was = await page.inputValue(`${D} textarea[name="summary"]`);
    await page.fill(`${D} textarea[name="summary"]`, 'Something else');
    await sw().click();
    await waitToast(/Save or discard/);
    eq(await page.locator(dlg).count(), 0);
    eq((await one('nebula-sketches')).published, 0);
    await page.fill(`${D} textarea[name="summary"]`, was);
    const raw = await page.evaluate(async () => { const r = await fetch('/admin/api/projects/nebula-sketches', { method: 'PATCH', headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ published: 1 }) }); return { status: r.status, body: await r.json() }; });
    eq(raw.status, 409); eq(raw.body.code, 'lint'); eq(raw.body.findings.length, 2);
    eq((await one('nebula-sketches')).published, 0);
});
await check('saving a public field of a published project that adds findings asks to confirm; Cancel saves nothing, Save anyway saves', async () => {
    await page.evaluate(async () => { await fetch('/admin/api/projects/nebula-sketches', { method: 'PATCH', headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ summary: 'Digital paintings.' }) }); });
    await openProject('orbit-tracker');
    await tab('public');
    const was = (await one('orbit-tracker')).summary;
    await page.fill(`${D} textarea[name="summary"]`, 'Now served from localhost:8081');
    await page.locator(`${D} [data-key="pj-save"]`).click();
    await page.waitForSelector(dlg);
    ok((await text(dlg)).includes('localhost'), 'finding shown');
    await page.locator(`${dlg} .dialog-actions .btn`).first().click();
    await page.waitForTimeout(300);
    eq((await one('orbit-tracker')).summary, was, 'nothing saved');
    await page.locator(`${D} [data-key="pj-save"]`).click();
    await page.waitForSelector(dlg);
    await confirmYes();
    await waitToast(/Changes saved/); await quiet();
    eq((await one('orbit-tracker')).summary, 'Now served from localhost:8081');
    await page.evaluate(async (w) => { await fetch('/admin/api/projects/orbit-tracker', { method: 'PATCH', headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ summary: w, confirm: true }) }); }, was);
    eq((await one('orbit-tracker')).summary, was);
});

// ---- delete ----
await check('Delete permanently: the confirm names the counts, what stays, backup is on; confirming removes the project', async () => {
    await openProject('aurora-mapper');
    await page.locator(`${D} [data-key="drawer-delete"]`).click();
    await page.waitForSelector('dialog.delete-dialog[open]');
    const t = await text('dialog.delete-dialog[open]');
    for (const s of ['Delete Aurora Mapper?', '1 revision', 'This does not delete']) ok(t.includes(s), `missing ${s}`);
    ok(await page.locator('dialog.delete-dialog[open] input[name="backup"]').isChecked(), 'backup on');
    await page.locator('dialog.delete-dialog[open]').getByRole('button', { name: 'Delete permanently' }).click();
    await waitToast(/Deleted Aurora Mapper/); await quiet();
    eq((await api('/projects/aurora-mapper')).status, 404);
    eq((await api('/projects?limit=200')).body.total, 48);
    eq(await page.locator('.pj-card[data-slug="aurora-mapper"]').count(), 0);
});
await check('a missing project in the URL says so and returns to the list', async () => {
    await go('projects/no-such-project');
    await waitToast(/gone or never existed/);
    await page.waitForFunction(() => location.hash === '#/projects');
});

// ---- small screens ----
await check('390 px: the list is one column and the drawer fits', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await go('projects');
    await page.waitForSelector('.pj-card');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'page width');
    await openProject('orbit-tracker');
    await tab('where');
    ok(await page.evaluate(() => { const b = document.querySelector('dialog.drawer').getBoundingClientRect(); return b.width <= window.innerWidth + 1; }), 'drawer width');
    ok(await page.evaluate(() => { const d = document.querySelector('dialog.drawer .drawer-body'); return d.scrollWidth <= d.clientWidth + 1; }), 'no sideways scroll');
    await shot('projects-mobile');
    await page.setViewportSize({ width: 1280, height: 900 });
});
await check('no console errors in the whole run', async () => eq(errors.length, 0, errors.slice(0, 3).join(' | ')));

await browser.close();
for (const r of results) console.log(r.join(' '));
console.log(`${results.filter((r) => r[0] === 'PASS').length} pass, ${results.filter((r) => r[0] === 'FAIL').length} fail`);
process.exit(results.some((r) => r[0] === 'FAIL') ? 1 : 0);
