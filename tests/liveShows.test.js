// What agents put on the live screens (services/liveShows.js). Every name in this file is invented.
const fs = require('fs');
const os = require('os');
const path = require('path');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shows-'));
process.env.HUB_DB_FILE = path.join(DIR, 'hub.db');

const express = require('express');
const request = require('supertest');
const sharp = require('sharp');
const db = require('../db');
const screens = require('../services/liveScreens');
const shows = require('../services/liveShows');
const uploadLinks = require('../services/uploadLinks');
const apiKeys = require('../services/apiKeys');
const registry = require('../services/mcp/registry');
const wardrobe = require('../services/wardrobe');
const domains = require('../services/domains');
const trips = require('../services/trips');
const flights = require('../services/flights');
const projects = require('../services/projects');
const deadlines = require('../services/deadlines');

const conn = () => db.get();
const files = () => (fs.existsSync(path.join(DIR, 'shows')) ? fs.readdirSync(path.join(DIR, 'shows')) : []);
let png; let png2;
beforeAll(async () => {
    const make = (r) => sharp({ create: { width: 40, height: 20, channels: 3, background: { r, g: 10, b: 10 } } }).png().toBuffer();
    [png, png2] = await Promise.all([make(10), make(200)]);
});
beforeEach(() => conn().exec('DELETE FROM live_shows; DELETE FROM live_screens; DELETE FROM live_agents;'));
afterAll(() => { db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const allow = (key = 'fern-bot', more) => { screens.agentsFor(conn(), [key]); screens.setAgent(conn(), key, { may_show: true, ...more }); };
const show = (more = {}, key = 'fern-bot', buf = png) => shows.picture(conn(), key, shows.request(conn(), key, more), buf);
const desk = (more) => screens.create(conn(), { name: 'Desk', personal: true, ...more });
const code = (c) => expect.objectContaining({ code: c });

test('nothing is shown until the switch is on, and an agent that is hidden may not either', async () => {
    desk();
    expect(() => shows.request(conn(), 'fern-bot', {})).toThrow(code('not_allowed'));
    allow();
    await expect(show()).resolves.toMatchObject({ status: 'shown', now_on: [] });
    const req = shows.request(conn(), 'fern-bot', {});
    screens.setAgent(conn(), 'fern-bot', { may_show: false });
    await expect(shows.picture(conn(), 'fern-bot', req, png)).rejects.toMatchObject({ code: 'not_allowed' });
    expect(shows.forScreen(conn(), screens.list(conn())[0], true)).toEqual([]);
    screens.setAgent(conn(), 'fern-bot', { may_show: true, shown: false });
    expect(() => shows.request(conn(), 'fern-bot', {})).toThrow(code('not_allowed'));
});

test('one per agent; the old file goes with it; clear takes down only your own', async () => {
    allow(); allow('moss-bot');
    const s = desk();
    await show({ caption: 'one' });
    await show({ caption: 'other' }, 'moss-bot');
    await show({ caption: 'two' }, 'fern-bot', png2);
    expect(shows.forScreen(conn(), screens.list(conn())[0], false).map((x) => x.caption)).toEqual(['two', 'other']);
    expect(files()).toHaveLength(2);
    expect(shows.clear(conn(), 'fern-bot')).toEqual({ status: 'cleared' });
    expect(shows.clear(conn(), 'fern-bot')).toEqual({ status: 'unchanged' });
    expect(shows.forScreen(conn(), screens.list(conn())[0], false).map((x) => x.caption)).toEqual(['other']);
    expect(files()).toHaveLength(1);
    expect(s.id).toBeTruthy();
});

test('the minutes count from when a visible screen has it; unseen it waits 12 hours', async () => {
    allow(); desk();
    await show({ minutes: 2 });
    const s = screens.list(conn())[0];
    const t = Date.now();
    expect(shows.forScreen(conn(), s, false, t + 3600000)[0]).toMatchObject({ until: null, late: false });
    const seen = shows.forScreen(conn(), s, true, t + 3600000)[0];
    expect(seen).toMatchObject({ until: t + 3600000 + 120000, late: true });
    expect(shows.forScreen(conn(), s, true, t + 3600000 + 119000)).toHaveLength(1);
    expect(shows.forScreen(conn(), s, true, t + 3600000 + 121000)).toEqual([]);
    expect(files()).toEqual([]);
    await show();
    expect(shows.forScreen(conn(), s, false, t + shows.WAIT_MS + 60000)).toEqual([]);
});

test('personal things, titles off and a chosen screen', async () => {
    allow();
    const open = desk(); const work = screens.create(conn(), { name: 'Work' }); const bare = screens.create(conn(), { name: 'Bare', titles: false, personal: true });
    const at = (s) => shows.forScreen(conn(), screens.list(conn()).find((x) => x.id === s.id), false).length;
    await show();
    expect([at(open), at(work), at(bare)]).toEqual([1, 0, 0]);
    await show({ personal: false });
    expect([at(open), at(work), at(bare)]).toEqual([1, 1, 0]);
    await show({ personal: false, screen: 'work' });
    expect([at(open), at(work)]).toEqual([0, 1]);
    expect(() => shows.request(conn(), 'fern-bot', { screen: 'Nope' })).toThrow(code('not_found'));
    for (const bad of [{ minutes: 0 }, { minutes: 31 }, { caption: 'x'.repeat(121) }]) expect(() => shows.request(conn(), 'fern-bot', bad)).toThrow();
});

test('an outfit is drawn by the hub and is personal', async () => {
    allow();
    const open = desk(); const work = screens.create(conn(), { name: 'Work' });
    const coat = wardrobe.createItem(conn(), { name: 'Fern coat' }, 'seed');
    const o = wardrobe.createOutfit(conn(), { name: 'Fern walk', items: [coat.id] }, 'seed');
    await shows.outfit(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', { personal: false }), o.id);
    const list = screens.list(conn());
    expect(shows.forScreen(conn(), list.find((x) => x.id === open.id), false)[0]).toMatchObject({ kind: 'outfit', title: 'Fern walk', items: ['Fern coat'] });
    expect(shows.forScreen(conn(), list.find((x) => x.id === work.id), false)).toEqual([]);
});

test('a stored picture is shown without an upload, personal unless it is the portfolio\'s', async () => {
    allow();
    const work = screens.create(conn(), { name: 'Work' }); desk();
    const coat = wardrobe.createItem(conn(), { name: 'Fern hat' }, 'seed');
    const { name } = await require('../services/wardrobePhotos').store(conn(), coat.id, png, 'seed');
    await shows.asset(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', { personal: false }), 'wardrobe', name);
    expect(shows.forScreen(conn(), screens.list(conn()).find((x) => x.id === work.id), false)).toEqual([]);
    for (const [g, n] of [['wardrobe', '../../hub.db'], ['wardrobe', 'none.webp'], ['nothing', name]]) {
        await expect(shows.asset(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', {}), g, n)).rejects.toMatchObject({ code: 'not_found' });
    }
});

test('the sweep removes what is over and stray files, with no screen open', async () => {
    allow(); desk();
    await show({ minutes: 1 });
    fs.writeFileSync(path.join(DIR, 'shows', '0123456789abcdef.webp'), 'left over');
    shows.sweep(conn());
    expect(files()).toHaveLength(1);
    shows.sweep(conn(), Date.now() + shows.WAIT_MS + 1000);
    expect(files()).toEqual([]);
    expect(conn().prepare('SELECT COUNT(*) AS n FROM live_shows').get().n).toBe(0);
});

test('a portfolio file the public site does not serve counts as personal', async () => {
    allow(); desk();
    const work = screens.create(conn(), { name: 'Work' });
    const assets = require('../services/assets');
    const atWork = () => shows.forScreen(conn(), screens.list(conn()).find((x) => x.id === work.id), false).length;
    const real = assets.list;
    const real2 = assets.open;
    const file = path.join(DIR, 'leaf.png');
    fs.writeFileSync(file, png);
    assets.open = () => ({ file, mime: 'image/png' });
    try {
        for (const [access, shown] of [['hidden', 0], ['public', 1]]) {
            assets.list = () => [{ group: 'portfolio', name: 'leaf.png', access }];
            await shows.asset(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', {}), 'portfolio', 'leaf.png');
            expect(atWork()).toBe(shown);
        }
    } finally { assets.list = real; assets.open = real2; }
});

test('a screen removed before the file arrives: nothing is left behind and the old show stays', async () => {
    allow();
    const s = desk(); const other = screens.create(conn(), { name: 'Work', personal: true });
    await show({ caption: 'kept' });
    const before = files();
    const req = shows.request(conn(), 'fern-bot', { screen: 'Work' });
    screens.remove(conn(), other.id);
    await expect(shows.picture(conn(), 'fern-bot', req, png2)).rejects.toMatchObject({ code: 'not_found' });
    expect(files()).toEqual(before);
    expect(shows.forScreen(conn(), screens.list(conn()).find((x) => x.id === s.id), false)[0].caption).toBe('kept');
});

test('not an image is refused and leaves nothing behind', async () => {
    allow();
    const before = files().length;
    await expect(show({}, 'fern-bot', Buffer.from('<svg onload=1>'))).rejects.toMatchObject({ code: 'bad_request' });
    expect(files()).toHaveLength(before);
});

test('a flight and a trip are drawn from the record as it is now, without references', async () => {
    allow(); desk(); const work = screens.create(conn(), { name: 'Work' });
    const t = trips.create(conn(), { title: 'Fern valley', destination: 'Mossville', start_date: '2031-03-01', end_date: '2031-03-04' }, 'seed');
    const tid = t.id || t.trip.id;
    const f = flights.create(conn(), { airline_iata: 'AA', flight_number: '12', origin_iata: 'LIT', dest_iata: 'DFW', sched_dep: '2031-03-01T08:00', sched_arr: '2031-03-01T09:20', booking_ref: 'ZZTOP9', seat: '14C', notes: 'ferns', trip_id: tid }, 'seed');
    const fid = f.id || f.flight.id;
    const shown = () => shows.forScreen(conn(), screens.list(conn()).find((x) => x.name === 'Desk'), false)[0];
    shows.card(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', { personal: false }), 'flight', fid);
    expect(shown().card).toMatchObject({ code: 'AA 12', from: 'LIT', to: 'DFW', dep: '2031-03-01T08:00', status: 'scheduled', gate: null });
    expect(shows.forScreen(conn(), screens.list(conn()).find((x) => x.id === work.id), false)).toEqual([]);
    conn().prepare("UPDATE flights SET dep_gate = 'B7', delay_min = 25 WHERE id = ?").run(fid);
    expect(shown().card).toMatchObject({ gate: 'B7', status: 'delayed', delay_min: 25 });
    expect(JSON.stringify(shown())).not.toMatch(/ZZTOP9|14C|ferns/);
    shows.card(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', {}), 'trip', tid);
    expect(shown().card).toMatchObject({ title: 'Fern valley', destination: 'Mossville', rows: [{ kind: 'flight', title: 'LIT to DFW', extra: 'AA 12' }] });
    expect(JSON.stringify(shown())).not.toMatch(/ZZTOP9|14C|ferns/);
    expect(() => shows.card(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', {}), 'trip', 999999)).toThrow();
    conn().prepare('DELETE FROM trips WHERE id = ?').run(tid);
    expect(shown()).toBeUndefined();
});

test('screen access alone shows nothing of the hub', async () => {
    allow(); desk();
    const def = registry.TOOLS.find((x) => x.domain === 'screens');
    const run = (action, args, scopes) => def.run(action, args, { db: conn(), key: { name: 'fern-bot', scopes } });
    for (const [action, args] of [['project', { project: 'x' }], ['deadlines', {}], ['outfit', { outfit_id: 1 }], ['trip', { trip_id: 1 }], ['flight', { flight_id: 1 }], ['asset', { group: 'wardrobe', file: 'x.webp' }]]) {
        await expect(run(action, args, ['screens:read', 'screens:show'])).rejects.toMatchObject({ code: 'not_allowed' });
    }
});

const on = (name, more) => shows.forScreen(conn(), { ...screens.list(conn()).find((x) => x.name === name), ...more }, false)[0];

test('a list is shown as written, ticked by sending it again, personal unless said otherwise', () => {
    allow(); desk(); screens.create(conn(), { name: 'Work' });
    const send = (input) => shows.list_(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', input), input);
    send({ title: 'Pack', items: ['Ferns', { text: 'Pots', done: true }] });
    expect(on('Desk')).toMatchObject({ kind: 'list', title: 'Pack', items: [{ text: 'Ferns' }, { text: 'Pots', done: true }] });
    expect(on('Work')).toBeUndefined();
    send({ title: 'Steps', items: ['One'], personal: false });
    expect(on('Work').title).toBe('Steps');
    for (const bad of [{ items: ['x'] }, { title: 'x', items: [] }, { title: 'x', items: Array(11).fill('x') }, { title: 'x', items: [''] }, { title: 'x', items: 'x' }]) expect(() => send(bad)).toThrow(expect.objectContaining({ code: 'bad_request' }));
});

test('a project is work; its log goes only where what agents write does', () => {
    allow(); screens.create(conn(), { name: 'Work' });
    const p = projects.create(conn(), { title: 'Fern Engine', status: 'active', next_step: 'Water it' }, 'seed');
    projects.logAdd(conn(), p.slug, { type: 'shipped', text: 'Roots done. Second sentence stays out.' }, 'seed');
    shows.projectCard(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', {}), p.id);
    expect(on('Work').card).toMatchObject({ title: 'Fern Engine', status: 'active', next: 'Water it', log: [{ type: 'shipped', text: 'Roots done.' }] });
    expect(on('Work', { notes: false }).card.log).toEqual([]);
    expect(() => shows.projectCard(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', {}), 999999)).toThrow();
});

test('deadlines: overdue and due soon, soonest first, four at most, no amounts or references', () => {
    allow(); desk(); screens.create(conn(), { name: 'Work' });
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const card = () => shows.deadlinesCard(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', {}), 30);
    conn().exec('DELETE FROM deadlines');
    expect(card).toThrow(expect.objectContaining({ code: 'not_found' }));
    for (const [n, title] of [[9, 'c'], [-3, 'late'], [5, 'b'], [20, 'd'], [25, 'e'], [90, 'far']]) deadlines.create(conn(), { title, kind: 'subscription', due_date: day(n), reference: 'ZZTOP9', amount_cents: 4200, currency: 'USD', cycle: 'monthly' }, 'seed');
    card();
    const c = on('Desk').card;
    expect(c.rows.map((r) => r.title)).toEqual(['late', 'b', 'c', 'd']);
    expect(c.more).toBe(1);
    expect(JSON.stringify(c)).not.toMatch(/ZZTOP9|4200|USD|far/);
    expect(on('Work')).toBeUndefined();
    for (const days of [true, '30', 0, 1.5]) expect(() => shows.deadlinesCard(conn(), 'fern-bot', shows.request(conn(), 'fern-bot', {}), days)).toThrow(expect.objectContaining({ code: 'bad_request' }));
    conn().prepare("UPDATE deadlines SET status = 'done'").run();
    expect(on('Desk')).toBeUndefined();
    expect(conn().prepare('SELECT COUNT(*) AS n FROM live_shows').get().n).toBe(0);
});

describe('over the wire', () => {
    beforeAll(() => domains.setMcpMode(conn(), 'screens', 'write', 'seed'));
    const app = express().use('/live', require('../routes/live')).use('/hub/upload', require('../routes/hub/upload'));
    const get = (s, url, visible) => request(app).get(url).set('X-Live-Token', s.token).set('X-Live-Visible', visible ? '1' : '0');

    test('the screen gets the show and its picture; another screen and a dead link do not', async () => {
        allow();
        const open = desk(); const work = screens.create(conn(), { name: 'Work' });
        const { id } = await show({ caption: 'A fern' });
        expect((await get(open, '/live/data', false)).body.shows[0].until).toBeNull();
        expect(shows.list(conn()).find((s) => s.name === 'Desk').on).toBe(false);
        expect((await get(open, '/live/data', true)).body.shows[0]).toMatchObject({ id, caption: 'A fern', until: expect.any(Number) });
        expect(shows.list(conn()).find((s) => s.name === 'Desk').on).toBe(true);
        const pic = await get(open, `/live/show/${id}`).expect(200);
        expect(pic.headers['content-type']).toBe('image/webp');
        await get(work, `/live/show/${id}`).expect(404);
        await request(app).get(`/live/show/${id}`).expect(401);
        await get(open, '/live/show/999999').expect(404);
        expect((await get(work, '/live/data', true)).body.shows).toEqual([]);
    });

    test('what a screen says about staying awake reaches Settings only while it is on, and only known words', async () => {
        const s = desk();
        const say = (word) => request(app).get('/live/data').set('X-Live-Token', s.token).set('X-Live-Visible', '1').set('X-Live-Awake', word);
        await say('refused:NotAllowedError').expect(200);
        expect(shows.wakeOf(s.id)).toBe('refused:NotAllowedError');
        await say('<b>x</b>').expect(200);
        expect(shows.wakeOf(s.id)).toBe('refused:NotAllowedError');
        await say('on');
        expect(shows.wakeOf(s.id)).toBe('on');
        expect(shows.wakeOf(s.id, Date.now() + 60000)).toBeNull();
    });
    test('a picture arrives through a one-time link, only while the key and the switch allow it', async () => {
        const key = apiKeys.create(conn(), { name: 'fern-bot', scopes: ['screens:read', 'screens:show'] });
        desk();
        const put = (token) => request(app).put('/hub/upload').set('X-Upload-Token', token).send(png);
        allow();
        const link = () => uploadLinks.issueShow(key, shows.request(conn(), 'fern-bot', {})).token;
        const t = link();
        expect((await put(t).expect(201)).body).toMatchObject({ status: 'shown' });
        await put(t).expect(401);
        const late = link();
        screens.setAgent(conn(), 'fern-bot', { may_show: false });
        expect((await put(late).expect(403)).body.error).toBe('not_allowed');
        allow();
        const gone = link();
        apiKeys.revoke(conn(), key.id);
        await put(gone).expect(403);
    });

    test('showing follows the Read and write switch of the access page', () => {
        domains.setMcpMode(conn(), 'screens', 'read', 'seed');
        const def = registry.TOOLS.find((t) => t.domain === 'screens');
        expect(registry.visibleActions(conn(), def, { scopes: ['screens:read', 'screens:show'] })).toEqual(['list']);
        domains.setMcpMode(conn(), 'screens', 'write', 'seed');
    });

    test('the tool is offered only to a key with screens access', () => {
        const def = registry.TOOLS.find((t) => t.domain === 'screens');
        const actions = (scopes) => registry.visibleActions(conn(), def, { scopes });
        expect(actions(['screens:read'])).toEqual(['list']);
        expect(actions(['screens:read', 'screens:show'])).toEqual(['list', 'outfit', 'trip', 'flight', 'note', 'project', 'deadlines', 'asset', 'picture', 'clear']);
        expect(actions(['screens:show', 'wardrobe:read'])).toEqual([]);
    });
});
