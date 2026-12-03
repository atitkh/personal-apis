// Personal hub admin. Plain ES modules, no build step, no framework.
// app.js wires things together: session, shell, routes, command palette. Views live in views/*.js
// and export render(ctx); a new view is one file plus one register() line below.
import { h, toast, emptyState, errorState, keepFocus } from './ui.js';
import { api, setUnauthorizedHandler } from './api.js';
import * as router from './router.js';
import { createShell } from './shell.js';
import { openPalette, installShortcut, addSource, digestCommand } from './palette.js';
import { THEMES, setPreference } from './theme.js';
import { installShortcuts, showShortcuts, GO } from './shortcuts.js';
import { renderSignIn } from './views/signin.js';
import { pageSkeleton } from './skeletons.js';
import { SETTINGS_SECTIONS } from './settingsNav.js';
import * as domainState from './domainState.js';
import { decorate as decorateDomainPage } from './domainNotice.js';

router.register('overview', { title: 'Overview', icon: 'overview', nav: true, group: 'overview', mobile: true, load: () => import('./views/overview.js') });
router.register('stats', { title: 'Stats', icon: 'stats', nav: true, group: 'overview', load: () => import('./views/stats.js') });
router.register('digests', { title: 'Digests', icon: 'digests', nav: true, group: 'data', mobile: true, load: () => import('./views/digests.js') });
router.register('places', { title: 'Places', icon: 'places', nav: true, group: 'data', load: () => import('./views/places.js') });
router.register('flights', { title: 'Flights', icon: 'flights', nav: true, group: 'data', load: () => import('./views/flights.js') });
router.register('trips', { title: 'Trips', icon: 'trips', nav: true, group: 'data', load: () => import('./views/trips.js') });
router.register('projects', { title: 'Projects', icon: 'projects', nav: true, group: 'data', load: () => import('./views/projects.js') });
router.register('machines', { title: 'Machines', icon: 'device', nav: true, group: 'data', load: () => import('./views/machines.js') });
router.register('papers', { title: 'Papers', icon: 'papers', nav: true, group: 'data', load: () => import('./views/papers.js') });
router.register('lifelog', { title: 'Lifelog', icon: 'lifelog', nav: true, group: 'data', load: () => import('./views/lifelog.js') });
router.register('deadlines', { title: 'Deadlines', icon: 'deadlines', nav: true, group: 'data', load: () => import('./views/deadlines.js') });
router.register('preferences', { title: 'Preferences', icon: 'preferences', nav: true, group: 'data', load: () => import('./views/preferences.js') });
router.register('entities', { title: 'Entities', icon: 'user', nav: true, group: 'data', load: () => import('./views/entities.js') });
router.register('notes', { title: 'Notes', icon: 'notes', nav: true, group: 'data', load: () => import('./views/notes.js') });
router.register('graph', { title: 'Graph', icon: 'graph', nav: true, group: 'data', load: () => import('./views/graph.js') });
router.register('portfolio', { title: 'Portfolio', icon: 'portfolio', nav: true, group: 'data', load: () => import('./views/portfolio.js') });
router.register('keys', { title: 'API keys', short: 'Keys', icon: 'keys', nav: true, group: 'access', mobile: true, load: () => import('./views/keys.js') });
router.register('agents', { title: 'Agent access', short: 'Agents', icon: 'agents', nav: true, group: 'access', mobile: true, load: () => import('./views/agents.js') });
router.register('apps', { title: 'Connected apps', short: 'Apps', icon: 'agents', nav: true, group: 'access', load: () => import('./views/apps.js') });
router.register('search', { title: 'Search', icon: 'search', group: 'system', nav: false, load: () => import('./views/search.js') });
router.register('activity', { title: 'Activity', icon: 'activity', nav: true, group: 'system', load: () => import('./views/activity.js') });
router.register('backups', { title: 'Backups', icon: 'backups', nav: true, group: 'system', load: () => import('./views/backups.js') });
router.register('settings', { title: 'Settings', icon: 'settings', nav: true, group: 'system', load: () => import('./views/settings.js') });

const root = document.getElementById('app');
let session = null;
let shell = null;
let renderToken = 0;
let cleanups = [];
let current = null;
let domainsReady = Promise.resolve(); // the domain list for the rail and the domain pages' notice

function runCleanups() {
    for (const fn of cleanups) { try { fn(); } catch (e) { /* ignore */ } }
    cleanups = [];
}

async function signOut() {
    try { await api('/logout', { method: 'POST' }); } catch (e) { /* already out */ }
    endSession();
    toast('Signed out', { kind: 'info' });
}

// `ended`: the server said the session is gone (expired, or signed out elsewhere). The sign-in screen
// says so, and signing in returns to the same #/route.
function endSession({ ended = false } = {}) {
    const returnTo = location.hash;
    session = null;
    if (shell) shell.destroy();
    shell = null;
    domainState.reset();
    current = null;
    renderToken++;
    runCleanups();
    for (const dlg of document.querySelectorAll('dialog[open]')) dlg.close();
    showSignIn({ ended, returnTo });
}

function showSignIn({ ended = false, returnTo = '' } = {}) {
    const title = router.get(router.parse(returnTo).name);
    renderSignIn(root, async () => {
        session = await api('/session');
        if (returnTo && returnTo !== location.hash) history.replaceState(null, '', returnTo);
        startApp();
    }, { note: ended ? `Your session ended. Sign in again to go back to ${title ? title.title : 'where you were'}.` : '' });
}

function notFound(name) {
    return emptyState({
        title: 'There is no page here.',
        text: `Nothing lives at #/${name}. Pick a section from the menu, or press Ctrl K to search.`,
        iconName: 'warn',
        action: h('a', { class: 'btn', href: router.href('overview'), text: 'Go to the overview' }),
    });
}

// A view file that failed to download (offline, hub down) stays failed in the browser's module map, so
// later tries import it under a fresh URL and keep the module that loaded. A failed download reads like
// any other network failure.
const views = new Map();
const failedViews = new Set();
async function loadView(name, def) {
    if (views.has(name)) return views.get(name);
    try {
        const mod = await (failedViews.has(name) ? import(`./views/${name}.js?retry=${Date.now()}`) : def.load());
        views.set(name, mod);
        return mod;
    } catch (e) {
        if (!(e instanceof TypeError)) throw e;
        failedViews.add(name);
        const err = new Error('The hub did not answer.');
        err.network = true;
        throw err;
    }
}

// Renders the route. `soft` keeps the current content until the new one is ready (no skeleton flash);
// used when a view refreshes itself or moves within the same section.
async function renderRoute(route, { soft = false, focus = false } = {}) {
    if (!shell) return;
    const token = ++renderToken;
    const def = router.get(route.name);
    shell.setRoute(route.name, def ? def.title : 'Not found');
    if (!soft) {
        runCleanups();
        shell.content.replaceChildren(pageSkeleton(route));
    }
    let node;
    const mine = []; // this render's timers and listeners; they replace the previous render's once it shows
    try {
        if (!def) node = notFound(route.name);
        else {
            const mod = await loadView(route.name, def);
            node = await mod.render({
                route,
                api,
                rerender: () => renderRoute(router.parse(), { soft: true }),
                onCleanup: (fn) => mine.push(fn),
                isCurrent: () => token === renderToken,
                signOut,
            });
        }
    } catch (err) {
        if (!session || err.status === 401) return;
        node = errorState({
            err,
            what: def ? def.title : 'This page',
            retry: () => renderRoute(router.parse(), { soft: true }),
        });
    }
    // A domain's page waits for the switch state, so a switched-off domain's notice is there with the page, not after it.
    if (def && domainState.domainOfRoute(route.name)) await domainsReady;
    if (token === renderToken && shell && def && node && node.nodeType) decorateDomainPage(node, route.name, { onCleanup: (fn) => mine.push(fn) });
    if (token !== renderToken || !shell) {
        for (const fn of mine) { try { fn(); } catch (e) { /* ignore */ } }
        return;
    }
    runCleanups();
    cleanups = mine;
    // A soft render (same section) keeps keyboard focus on the element with the same data-key.
    if (soft) {
        const hadFocus = shell.content.contains(document.activeElement);
        keepFocus(shell.content, () => shell.content.replaceChildren(node));
        // The focused element went away (e.g. Retry worked): land on the page title, not on <body>.
        if (hadFocus && !shell.content.contains(document.activeElement)) shell.title.focus({ preventScroll: true });
    } else shell.content.replaceChildren(node);
    if (focus) shell.title.focus({ preventScroll: true });
    if (!soft) window.scrollTo(0, 0);
    if (!soft && def && domainState.domainOfRoute(route.name)) domainState.refresh(); // another tab or key may have changed it
    refreshBadges();
}

// The side menu shows how many found flights wait for review and how many deadlines are overdue or urgent
// (each view refreshes them after a change, because a change re-renders the page).
let badgeAt = 0;
async function refreshBadges() {
    const at = ++badgeAt;
    const [flights, due] = await Promise.all([
        api('/flights/candidates?limit=1').catch(() => null),
        api('/deadlines?status=active&limit=200').catch(() => null),
    ]);
    if (at !== badgeAt || !shell) return;
    // A failed request leaves its badge as it was: the badge is a hint.
    if (flights) shell.setBadge('flights', flights.counts.pending);
    if (due) shell.setBadge('deadlines', due.deadlines.filter((d) => d.window === 'urgent').length);
}

function onRoute(route, { initial }) {
    const sameView = Boolean(current && current.name === route.name);
    current = route;
    // Focus moves to the page title only when the section changes, so screen readers hear where they are.
    renderRoute(route, { focus: !initial && !sameView, soft: sameView });
}

let routerStarted = false;
function startApp() {
    shell = createShell({ session, onSignOut: signOut, openPalette, api });
    domainsReady = domainState.refresh();
    root.replaceChildren(shell.el);
    if (!routerStarted) {
        routerStarted = true;
        router.start(onRoute);
    } else {
        onRoute(router.parse(), { initial: true });
    }
}

/* ---------- palette commands ---------- */

addSource(() => router.all().map((r, i) => {
    const go = GO.find(([, name]) => name === r.name);
    return {
        id: `view:${r.name}`, group: 'Go to', icon: r.icon, label: domainState.isOff(domainState.domainOfRoute(r.name)) ? `${r.title} (off)` : r.title, keywords: `${r.short || ''} page view`, order: i,
        keys: go ? ['G', go[0].toUpperCase()] : null,
        run: () => router.navigate(router.href(r.name)),
    };
}));

// Settings sub-sections, found by name (the plain Settings entry above opens General).
addSource(() => SETTINGS_SECTIONS.map((s, i) => ({
    id: `settings:${s.id}`, group: 'Go to', icon: 'settings', label: `Settings: ${s.title}`, keywords: `${s.keywords} setting`, order: 50 + i,
    run: () => router.navigate(router.href('settings', [s.id])),
})));

addSource(() => [
    {
        id: 'act:backup', group: 'Actions', icon: 'backup', label: 'Back up now', keywords: 'backup database copy', order: 1,
        run: async () => {
            const done = toast('Backing up…', { kind: 'info' });
            try {
                await api('/backups', { method: 'POST' });
                done();
                toast('Backup finished');
                if (current && ['backups', 'overview'].includes(current.name)) renderRoute(router.parse(), { soft: true });
            } catch (err) {
                done();
                toast(err.message, { kind: 'bad' });
            }
        },
    },
    {
        id: 'act:place', group: 'Actions', icon: 'plus', label: 'New place', keywords: 'add place location street', order: 3,
        run: () => router.navigate(router.href('places', [], { new: '1' })),
    },
    {
        id: 'act:queue', group: 'Actions', icon: 'places', label: 'Places that need a name', keywords: 'queue suggestions unnamed streets spots', order: 4,
        run: () => router.navigate(router.href('places', [], { tab: 'queue' })),
    },
    {
        id: 'act:flight', group: 'Actions', icon: 'plus', label: 'Add flight', keywords: 'new flight add trip airport plane', order: 5,
        run: () => router.navigate(router.href('flights', [], { tab: 'flights', new: '1' })),
    },
    {
        id: 'act:found', group: 'Actions', icon: 'flights', label: 'Flights waiting for review', keywords: 'found flights queue candidates accept dismiss', order: 6,
        run: () => router.navigate(router.href('flights', [], { tab: 'found' })),
    },
    {
        id: 'act:deadline', group: 'Actions', icon: 'plus', label: 'Add deadline', keywords: 'new deadline renewal expiry due date subscription document insurance', order: 7,
        run: () => router.navigate(router.href('deadlines', [], { new: '1' })),
    },
    {
        id: 'act:trip', group: 'Actions', icon: 'plus', label: 'New trip', keywords: 'add trip journey vacation conference travel', order: 8.5,
        run: () => router.navigate(router.href('trips', [], { new: '1' })),
    },
    {
        id: 'act:project', group: 'Actions', icon: 'plus', label: 'New project', keywords: 'add project idea repo code', order: 8.55,
        run: () => router.navigate(router.href('projects', [], { new: '1' })),
    },
    {
        id: 'act:lifelog', group: 'Actions', icon: 'lifelog', label: 'Open Lifelog', keywords: 'lifelog log day what i did observations episodes', order: 8.6,
        run: () => router.navigate(router.href('lifelog')),
    },
    {
        id: 'act:lifelog-episode', group: 'Actions', icon: 'plus', label: 'New episode', keywords: 'lifelog add episode ate walked slept sat', order: 8.7,
        run: () => router.navigate(router.href('lifelog', [], { new: 'episode' })),
    },
    {
        id: 'act:lifelog-note', group: 'Actions', icon: 'plus', label: 'Add note', keywords: 'lifelog add note observation raw line', order: 8.8,
        run: () => router.navigate(router.href('lifelog', [], { new: 'note' })),
    },
    {
        id: 'act:preference', group: 'Actions', icon: 'plus', label: 'Add preference', keywords: 'new preference seat airline call hours food habit likes', order: 9,
        run: () => router.navigate(router.href('preferences', [], { new: '1' })),
    },
    {
        id: 'act:entities', group: 'Actions', icon: 'user', label: 'Open Entities', keywords: 'entities people projects organizations topics names', order: 9.1,
        run: () => router.navigate(router.href('entities')),
    },
    {
        id: 'act:entity', group: 'Actions', icon: 'plus', label: 'New entity', keywords: 'add entity person project organization topic name alias', order: 9.2,
        run: () => router.navigate(router.href('entities', [], { new: '1' })),
    },
    {
        id: 'act:notes', group: 'Actions', icon: 'notes', label: 'Open Notes', keywords: 'notes wiki pages markdown write', order: 9.3,
        run: () => router.navigate(router.href('notes')),
    },
    {
        id: 'act:note', group: 'Actions', icon: 'plus', label: 'New note', keywords: 'add note write page wiki markdown', order: 9.4,
        run: () => router.navigate(router.href('notes', ['new'])),
    },
    {
        id: 'act:due-soon', group: 'Actions', icon: 'deadlines', label: 'Deadlines due soon', keywords: 'deadlines upcoming overdue urgent renewals expiring', order: 8,
        run: () => router.navigate(router.href('deadlines')),
    },
    {
        id: 'act:key', group: 'Actions', icon: 'plus', label: 'Create key', keywords: 'new api key', order: 2,
        run: () => router.navigate(router.href('keys', [], { new: '1' })),
    },
    ...THEMES.map(([value, label], i) => ({
        id: `theme:${value}`, group: 'Actions', icon: value === 'dark' ? 'moon' : value === 'light' ? 'sun' : 'system',
        label: `Theme: ${label.toLowerCase()}`, keywords: 'theme appearance dark light colour color', order: 10 + i,
        run: () => { setPreference(value); toast(`Theme set to ${label.toLowerCase()}`, { kind: 'info' }); },
    })),
    { id: 'act:signout', group: 'Actions', icon: 'signout', label: 'Sign out', keywords: 'log out logout', order: 20, run: signOut },
    { id: 'act:shortcuts', group: 'Actions', icon: 'keyboard', label: 'Keyboard shortcuts', keywords: 'keys keyboard help hotkeys', keys: ['?'], order: 21, run: () => showShortcuts() },
    { id: 'act:rail', group: 'Actions', icon: 'collapse', label: 'Show or hide the side menu', keywords: 'rail sidebar menu collapse expand', keys: ['['], order: 22, run: () => shell && shell.toggleRail() },
]);

addSource(async () => {
    const [daily, weekly, keys, places, flights, due, tripList, entityList, noteList, projectList, machineList, paperList] = await Promise.all([
        api('/digests?kind=daily&limit=200').catch(() => ({ digests: [] })),
        api('/digests?kind=weekly&limit=60').catch(() => ({ digests: [] })),
        api('/keys').catch(() => ({ keys: [] })),
        api('/places').catch(() => ({ places: [] })),
        api('/flights?limit=200').catch(() => ({ flights: [] })),
        api('/deadlines?status=active&limit=200').catch(() => ({ deadlines: [] })),
        api('/trips?limit=200').catch(() => ({ trips: [] })),
        api('/entities?limit=200').catch(() => ({ entities: [] })),
        api('/notes?limit=100').catch(() => ({ notes: [] })),
        api('/projects?limit=200').catch(() => ({ projects: [] })),
        api('/machines?limit=200').catch(() => ({ machines: [] })),
        api('/papers?limit=200').catch(() => ({ papers: [] })),
    ]);
    return [
        ...daily.digests.map((d, i) => digestCommand(d, 100 + i)),
        ...weekly.digests.map((d, i) => digestCommand(d, 400 + i)),
        ...keys.keys.filter((k) => !k.revoked_at).map((k, i) => ({
            id: `key:${k.id}`, group: 'Keys', icon: 'keys', label: k.name, hint: k.scopes.join(', '), keywords: `key ${k.scopes.join(' ')}`, order: 600 + i,
            run: () => router.navigate(router.href('keys', [String(k.id)])),
        })),
        // Names and kinds only: rule values never go into the palette.
        ...places.places.map((p, i) => ({
            id: `place:${p.id}`, group: 'Places', icon: 'places', label: p.label, hint: p.kind, keywords: `place ${p.kind}`, order: 800 + i,
            run: () => router.navigate(router.href('places', [String(p.id)])),
        })),
        // Route, number and date only: never the booking reference, seat or notes.
        ...flights.flights.map((f, i) => ({
            id: `flight:${f.id}`, group: 'Flights', icon: 'flights', label: `${f.airline_iata} ${f.flight_number}  ${f.origin_iata} to ${f.dest_iata}`, hint: f.dep_local_date,
            keywords: `flight ${f.airline_name || ''} ${f.origin_iata} ${f.dest_iata} ${f.dep_local_date}`, order: 1000 + i,
            run: () => router.navigate(router.href('flights', [String(f.id)])),
        })),
        // Title, kind and start date only: never notes or item references.
        ...tripList.trips.map((t, i) => ({
            id: `trip:${t.id}`, group: 'Trips', icon: 'trips', label: t.title, hint: t.start_date || t.phase,
            keywords: `trip ${t.kind} ${t.phase} ${t.destination || ''}`, order: 1800 + i,
            run: () => router.navigate(router.href('trips', [String(t.id)])),
        })),
        // Title, slug, kind and status only: never paths, commands or notes.
        ...projectList.projects.map((p, i) => ({
            id: `project:${p.slug}`, group: 'Projects', icon: 'projects', label: p.title, hint: p.status,
            keywords: `project ${p.slug} ${(p.categories || []).join(' ')} ${p.status}`, order: 1900 + i,
            run: () => router.navigate(router.href('projects', [p.slug])),
        })),
        // Name, kind, site and aliases only: never access notes or specs.
        ...machineList.machines.map((m, i) => ({
            id: `machine:${m.id}`, group: 'Machines', icon: 'device', label: m.name, hint: m.site || m.kind,
            keywords: `machine ${m.kind} ${m.site || ''} ${m.aliases.join(' ')}`, order: 1950 + i,
            run: () => router.navigate(router.href('machines', [String(m.id)])),
        })),
        // Title, slug, status and tags only: never the brief, the log or any file text.
        ...paperList.papers.map((p, i) => ({
            id: `paper:${p.slug}`, group: 'Papers', icon: 'papers', label: p.title, hint: p.status,
            keywords: `paper ${p.slug} ${p.status} ${p.tags.join(' ')}`, order: 1960 + i,
            run: () => router.navigate(router.href('papers', [p.slug])),
        })),
        // Name, kind and aliases only (what a person types to find them): never notes.
        ...entityList.entities.map((e, i) => ({
            id: `entity:${e.id}`, group: 'Entities', icon: 'user', label: e.name, hint: e.kind,
            keywords: `entity ${e.kind} ${e.aliases.join(' ')}`, order: 2000 + i,
            run: () => router.navigate(router.href('entities', [String(e.id)])),
        })),
        // Title and kind only: never the text of a note.
        ...noteList.notes.map((n, i) => ({
            id: `note:${n.id}`, group: 'Notes', icon: 'notes', label: n.title, hint: n.kind,
            keywords: `note ${n.kind} ${n.tags.join(' ')}`, order: 2200 + i,
            run: () => router.navigate(router.href('notes', [String(n.id)])),
        })),
        // Title, kind and date only: never the reference, amount, issuer or notes.
        ...due.deadlines.map((d, i) => ({
            id: `deadline:${d.id}`, group: 'Deadlines', icon: 'deadlines', label: d.title, hint: d.due_date,
            keywords: `deadline ${d.kind} ${d.due_date}`, order: 1400 + i,
            run: () => router.navigate(router.href('deadlines', [String(d.id)])),
        })),
    ];
});

/* ---------- start ---------- */

setUnauthorizedHandler(() => {
    if (!session) return;
    endSession({ ended: true });
});
installShortcut(() => Boolean(session && shell));
installShortcuts({
    enabled: () => Boolean(session && shell),
    go: (name) => router.navigate(router.href(name)),
    toggleRail: () => shell && shell.toggleRail(),
    openPalette,
    content: () => shell && shell.content,
});

(async () => {
    try {
        const s = await api('/session');
        session = s.authenticated ? s : null;
    } catch (e) {
        session = null;
    }
    if (session) startApp();
    else showSignIn();
})();
