// Browser flow checks for the Projects Gitea activity (card badges, filters, Activity tab, finder, Settings), against a SCRATCH hub seeded by
// projects-gitea-seed.js. The scratch hub has no Gitea token, so the 'not configured' paths are what is exercised; refresh and suggest with a
// token are covered by the jest suites (fake Gitea). Headless Chrome through playwright-core. Usage: node run-projects-gitea.mjs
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
// the board's less used actions live in the More menu
const menuItem = async (key) => { await page.locator('[data-key="board-menu-button"]').click(); await page.locator(`[data-key="${key}"]`).click(); };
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
const P = '.pj-page';
const tab = async (id) => { await page.locator(`${P} [data-key="tab:${id}"]`).click(); await page.waitForSelector(`${P} #pj-panel-${id}:not([hidden])`); };
const one = async (slug) => (await api(`/projects/${slug}`)).body;
const openProject = async (slug) => { await go(`projects/${slug}`); await page.waitForSelector(`${P} .pj-tabs`); };

await signIn();
const cards = () => page.locator('.pj-card').evaluateAll((els) => els.map((e) => e.getAttribute('data-slug')));

await check('the card shows last touched, and open pull requests for a project with fetched repos', async () => {
    await go('projects');
    await page.waitForSelector('.pj-card');
    eq(await cards().then((a) => a.length), 4);
    const orbit = page.locator('.pj-card[data-slug="orbit-probe"]');
    eq(await orbit.locator('[data-key="open-prs"]').innerText(), '2 open PRs');
    ok(/Touched 3 days ago|Touched/.test(await orbit.locator('[data-key="touched"]').innerText()), 'touched text');
    eq(await page.locator('.pj-card[data-slug="no-repo-project"] [data-key="touched"]').count(), 0);
    eq(await page.locator('.pj-card[data-slug="dusty-tool"] [data-key="open-prs"]').count(), 0); // 0 PRs: no badge
    await shot('projects-gitea-list');
});
await check('Dusty Tool (active, 45 days) is marked stale; the idea is not', async () => {
    ok(await page.locator('.pj-card[data-slug="dusty-tool"] .pj-touched.is-stale').count() === 1, 'dusty stale');
    eq(await page.locator('.pj-card[data-slug="orbit-probe"] .pj-touched.is-stale').count(), 0);
    eq(await page.locator('.pj-card[data-slug="old-idea"] .pj-touched.is-stale').count(), 0);
});
await check('Recently touched: only projects with a date, newest first within each status column', async () => {
    await go('projects?act=recent');
    await page.waitForSelector('.pj-card');
    eq((await cards()).join(','), 'orbit-probe,dusty-tool,old-idea');
    eq(await page.locator('[data-key="f-act"]').inputValue(), 'recent');
});
await check('Stale 21+ days: only active projects untouched for 21 days', async () => {
    await go('projects?act=stale');
    await page.waitForSelector('.pj-card');
    eq((await cards()).join(','), 'dusty-tool');
    ok(/1 of 4 projects/.test(await text('[data-key="p-count"]')), 'count');
    await go('projects?act=stale&status=paused');
    await quiet();
    eq((await cards()).length, 0);
});
await check('Activity tab: a repo read fine shows counts, tag, branches and commits; the failing repo says why', async () => {
    await openProject('orbit-probe');
    await tab('activity');
    const panel = `${P} #pj-panel-activity`;
    eq(await page.locator(`${panel} .pj-repo`).count(), 2);
    const ok1 = page.locator(`${panel} [data-repo="example/orbit-probe"]`);
    const t = await ok1.innerText();
    for (const w of ['Open pull requests', '2', 'Open issues', '4', 'v2.0.1', 'main', 'dials', 'Wire the dials', 'Fix the flange', 'Pat Example', 'abc1234']) ok(t.includes(w), `missing ${w} in ${t.slice(0, 200)}`);
    const bad = page.locator(`${panel} [data-repo="example/orbit-docs"]`);
    ok(/no such repo/i.test(await bad.locator('[data-key="repo-error"]').innerText()), 'error words');
    ok(/Not read yet/.test(await bad.innerText()) === false, 'a repo with an error but no data is not "not read yet"... shows only the error');
    await shot('projects-gitea-activity');
});
await check('the scratch hub has no token: the tab says so in words (naming the environment variable) and has no Refresh button', async () => {
    const panel = `${P} #pj-panel-activity`;
    ok(/GITEA_ACCESS_TOKEN/.test(await text(`${panel} [data-key="activity-not-configured"]`)), 'notice');
    eq(await page.locator(`${panel} [data-key="refresh-activity"]`).count(), 0);
});
await check('the Activity tab has no Save bar; Overview has its own', async () => {
    eq(await page.locator(`${P} [data-key="save:details"]`).isVisible(), false, 'hidden on activity');
    await tab('overview');
    eq(await page.locator(`${P} [data-key="save:details"]`).count(), 0, 'Key facts are read-only until Edit');
    await page.locator(`${P} [data-key="details-edit"]`).click();
    ok(await page.locator(`${P} [data-key="save:details"]`).isVisible(), 'visible on overview');
});
await check('a project without a Gitea repo says how to add one', async () => {
    await openProject('no-repo-project');
    await tab('activity');
    ok(/No Gitea repo is listed/.test(await text(`${P} [data-key="activity-no-repos"]`)), 'notice');
    eq(await page.locator(`${P} [data-repo]`).count(), 0);
});
await check('the activity is in the project API (admin) and absent from the public portfolio', async () => {
    const p = (await api('/projects/orbit-probe')).body;
    eq(p.activity.repos[0].last_commit.message, 'Wire the dials');
    const pub = await page.evaluate(async () => (await fetch('/portfolio/atit')).text());
    for (const w of ['Wire the dials', 'Pat Example', 'orbit-probe', 'abc1234']) ok(!pub.includes(w), `public portfolio shows ${w}`);
});
await check('Refresh Gitea in the header says there is no token; nothing breaks', async () => {
    await go('projects');
    await page.waitForSelector('.pj-card');
    await menuItem('refresh-all');
    await waitToast(/no Gitea token/);
    eq(await page.locator('.pj-card').count(), 4);
});
await check('Find Gitea repos opens a drawer that says there is no token', async () => {
    await menuItem('find-repos');
    await page.waitForSelector(`${D}`);
    await page.waitForSelector(`${D} [data-key="finder-not-configured"]`);
    ok(/GITEA_ACCESS_TOKEN/.test(await text(`${D} [data-key="finder-not-configured"]`)), 'notice');
    await settleDrawer();
    eq(await page.locator('dialog.drawer[open]').count(), 0);
});
await check('Settings > General: the Gitea section has the default address and interval, says the token is not set, and saves', async () => {
    await go('settings');
    await page.waitForSelector('#s-gt-url');
    ok(await page.locator('#s-gt-url').isVisible(), 'url field');
    eq(await page.locator('#s-gt-url').inputValue(), 'http://host.docker.internal:9999');
    eq(await page.locator('#s-gt-hours').inputValue(), '6');
    ok(/No access token/.test(await text('#s-gt-token')), 'token note');
    eq(await page.locator('input[type=password]').count(), 0);
    await page.fill('#s-gt-url', 'http://172.23.0.1:9999/');
    await page.fill('#s-gt-hours', '12');
    await page.locator('[data-key="save-gitea"]').click();
    await waitToast(/Gitea settings saved/);
    await quiet();
    const s = (await api('/settings')).body.settings.gitea;
    eq(s.base_url, 'http://172.23.0.1:9999');
    eq(s.refresh_hours, 12);
});
await check('a bad address is refused inline and nothing is saved', async () => {
    await go('settings');
    await page.waitForSelector('#s-gt-url');
    await page.fill('#s-gt-url', 'ftp://nope');
    await page.locator('[data-key="save-gitea"]').click();
    await page.waitForSelector('#s-gt-err:not(:empty)');
    ok(/http or https/.test(await text('#s-gt-err')), 'message');
    eq(await page.locator('#s-gt-url').getAttribute('aria-invalid'), 'true');
    eq((await api('/settings')).body.settings.gitea.base_url, 'http://172.23.0.1:9999');
});
await check('the activity page words the setting change', async () => {
    await go('activity');
    await page.waitForFunction(() => /Gitea address/.test(document.querySelector('.content .view').innerText), null, { timeout: 8000 });
    ok(/Gitea address/.test(await text('.content .view')), 'wording');
});
await check('390 px: board and Activity tab fit', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await go('projects');
    await page.waitForSelector('.pj-card');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'page width');
    await openProject('orbit-probe');
    await tab('activity');
    ok(await page.evaluate(() => { const d = document.querySelector('.pj-page .pj-panels'); return d.scrollWidth <= d.clientWidth + 1; }), 'no sideways scroll');
    await shot('projects-gitea-mobile');
    await page.setViewportSize({ width: 1280, height: 900 });
});
await check('no console errors in the whole run', async () => eq(errors.length, 0, errors.slice(0, 3).join(' | ')));

await browser.close();
for (const r of results) console.log(r.join(' '));
console.log(`${results.filter((r) => r[0] === 'PASS').length} pass, ${results.filter((r) => r[0] === 'FAIL').length} fail`);
process.exit(results.some((r) => r[0] === 'FAIL') ? 1 : 0);
