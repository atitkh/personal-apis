process.env.HUB_DB_FILE = ':memory:';

// Tailscale sync (stage 8): a fake LocalAPI on a unix socket, never the real tailscaled. Every node and host is invented.
const db = require('../db');
const ts = require('../services/tailscaleSync');
const adapter = require('../services/adapters/tailscale');
const entities = require('../services/entities');
const machines = require('../services/machines');
const settings = require('../services/settings');
const links = require('../services/links');
const projects = require('../services/projects');
const briefing = require('../services/briefing');
const fixture = require('./fixtures/tailscale');
const { peer, status } = fixture;

const NOW = new Date('2026-11-28T18:00:00Z');
const daysAgo = (d) => new Date(NOW.getTime() - d * 86400000).toISOString();
let fake;
let conn;
let info;

beforeAll(async () => { fake = await fixture.start(); });
afterAll(async () => { await fake.close(); db.close(); });
beforeEach(() => {
    conn = db.open(':memory:');
    fake.mode('ok');
    settings.set(conn, 'tailscale_socket', fake.socket);
    info = jest.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); conn.close(); });

const self = () => peer('nSELF', 'hub-host', { online: true });
const serve = (peers, s = self()) => fake.set(status(s, peers));
const run = (o) => ts.sync(conn, { now: NOW, ...o });
const device = (name, extra = {}) => machines.create(conn, { kind: 'device', name, ...extra }, 'test').id;
const row = (id) => conn.prepare('SELECT * FROM machine_status WHERE machine_id = ?').get(id);
const exists = (id) => Boolean(conn.prepare('SELECT 1 FROM machines WHERE id = ?').get(id));
const auditRows = () => conn.prepare('SELECT action, detail FROM audit_log').all();

describe('adapter: no Tailscale is a normal answer', () => {
    test('reads and maps the status; the "never seen" date is no date', async () => {
        serve([peer('n1', 'box-a', { os: 'macOS', online: false, lastSeen: '2026-11-20T10:00:00Z' }), peer('n2', 'box-b', { online: true, tags: true, exit: true })]);
        const r = await adapter.readStatus({ socketPath: fake.socket });
        expect(r.ok).toBe(true);
        expect(r.self).toMatchObject({ node_id: 'nSELF', self: true, online: true });
        expect(r.peers.find((p) => p.node_id === 'n1')).toMatchObject({ hostname: 'box-a', dns_name: 'box-a.tail-test.ts.net', online: false, last_seen: '2026-11-20T10:00:00.000Z', mobile: false });
        expect(r.peers.find((p) => p.node_id === 'n2')).toMatchObject({ online: true, last_seen: null, tagged: true, exit_node: true });
    });

    test.each([
        ['missing socket', () => ({ socketPath: '/nonexistent-dir/ts.sock' }), 'not_found'],
        ['a path that is not a socket', () => ({ socketPath: '/etc/hostname' }), null],
    ])('%s never throws', async (name, opts, code) => {
        const r = await adapter.readStatus(opts());
        expect(r.ok).toBe(false);
        if (code) expect(r.error).toBe(code);
        expect(typeof r.reason).toBe('string');
    });

    test.each([['badjson', 'bad_response'], ['http500', 'bad_response'], ['http403', 'denied'], ['empty', 'stopped']])('answer mode %s -> %s', async (mode, code) => {
        fake.mode(mode === 'empty' ? 'ok' : mode);
        if (mode === 'empty') fake.set({ BackendState: 'Stopped' });
        const r = await adapter.readStatus({ socketPath: fake.socket });
        expect(r).toMatchObject({ ok: false, error: code });
    });

    test('a daemon that never answers times out', async () => {
        fake.mode('hang');
        expect(await adapter.readStatus({ socketPath: fake.socket, timeoutMs: 150 })).toMatchObject({ ok: false, error: 'timeout' });
    });

    test('error codes: permission problems and refused connections', () => {
        expect(adapter.errorCode({ code: 'EACCES' })).toBe('denied');
        expect(adapter.errorCode({ code: 'EPERM' })).toBe('denied');
        expect(adapter.errorCode({ code: 'ECONNREFUSED' })).toBe('refused');
        expect(adapter.errorCode({ code: 'ENOENT' })).toBe('not_found');
    });
});

describe('unavailable Tailscale: silent idleness', () => {
    test.each(['missing', 'badjson', 'http500', 'http403', 'stopped'])('%s: no throw, no audit row, no briefing item, no change to the data, no log lines', async (mode) => {
        const keep = device('keeper');
        const stale = device('old-box');
        const syncedBefore = await (async () => { serve([peer('n1', 'keeper', { online: true }), peer('n2', 'old-box', { online: false, lastSeen: daysAgo(30) })]); await run(); return JSON.stringify(row(keep)); })();
        const before = JSON.stringify([conn.prepare('SELECT * FROM machines').all(), conn.prepare('SELECT * FROM machine_status').all(), conn.prepare('SELECT * FROM machine_suggestions').all(), auditRows()]);
        const seeded = info.mock.calls.length;
        const logs = [jest.spyOn(console, 'log'), jest.spyOn(console, 'error'), jest.spyOn(console, 'warn')];
        if (mode === 'missing') settings.set(conn, 'tailscale_socket', '/nonexistent-dir/ts.sock');
        else if (mode === 'stopped') fake.set({ BackendState: 'NeedsLogin' });
        else fake.mode(mode);
        for (let i = 0; i < 3; i++) {
            const r = await run({ now: new Date(NOW.getTime() + i * 3600000) });
            expect(r).toMatchObject({ ran: true, ok: false, state: 'unavailable' });
        }
        const after = JSON.stringify([conn.prepare('SELECT * FROM machines').all(), conn.prepare('SELECT * FROM machine_status').all(), conn.prepare('SELECT * FROM machine_suggestions').all(), auditRows()]);
        expect(after).toBe(before);
        expect(JSON.stringify(row(keep))).toBe(syncedBefore);
        expect(exists(stale)).toBe(true); // nothing pruned while unavailable
        expect(ts.state(conn)).toMatchObject({ state: 'unavailable' });
        expect(ts.offlineItems(conn, NOW)).toEqual([]);
        expect(briefing.collect(conn, { now: NOW }).attention.filter((i) => i.id.startsWith('machines:'))).toEqual([]);
        for (const l of logs) expect(l).not.toHaveBeenCalled();
        expect(info).toHaveBeenCalledTimes(seeded + 1); // one line when a working setup stops, not one per attempt
    });

    test('a host that never had Tailscale logs nothing at all, any number of ticks', async () => {
        settings.set(conn, 'tailscale_socket', '/nonexistent-dir/ts.sock');
        for (let i = 0; i < 4; i++) await ts.tick(conn, { now: new Date(NOW.getTime() + i * 3600000) });
        expect(ts.state(conn)).toMatchObject({ state: 'unavailable', reason: 'Tailscale not found on this host', synced_at: null });
        expect(info).not.toHaveBeenCalled();
        expect(auditRows()).toEqual([]);
    });

    test('start() and tick() never throw, even with a closed database', async () => {
        const c = db.open(':memory:');
        c.close();
        await expect(ts.tick(c, { now: NOW })).resolves.toMatchObject({ ran: false });
        await expect(ts.sync(c, { now: NOW })).resolves.toMatchObject({ ok: false });
        expect(() => ts.start(() => conn)).not.toThrow();
    });

    test('recovery: the state flips back, one info line', async () => {
        serve([]);
        await run();
        fake.mode('http500');
        await run();
        fake.mode('ok');
        await run();
        expect(ts.state(conn).state).toBe('available');
        expect(info).toHaveBeenCalledTimes(3);
    });
});

describe('matching', () => {
    test('by name, alias and the DNS label, case-insensitive; the tailnet hostname becomes an alias; the node id is stored', async () => {
        const a = device('Builder-Box');
        const b = device('Docker Host', { aliases: ['dockerhost'] });
        const c = device('Quest 3');
        const s = device('hub-host');
        serve([peer('n1', 'builder-box', { online: true }), peer('n2', 'DockerHost', { online: false, lastSeen: daysAgo(2) }), peer('n3', 'Quest 3', { os: 'android', online: true })]);
        const r = await run();
        expect(r).toMatchObject({ ok: true, counts: { peers: 4, matched: 4, suggested: 0, ambiguous: 0, pruned: 0 } });
        expect([a, b, c, s].map((id) => row(id).ts_node_id)).toEqual(['n1', 'n2', 'n3', 'nSELF']);
        expect(row(b)).toMatchObject({ online: 0, last_seen: daysAgo(2) });
        expect(row(a)).toMatchObject({ online: 1, last_seen: NOW.toISOString() });
        expect(machines.get(conn, c).aliases).toContain('quest-3'); // added: not there before
        expect(machines.get(conn, a).aliases).toEqual([]);          // same as the name: nothing to add
        expect(machines.get(conn, b).aliases).toEqual(['dockerhost']);
    });

    test('is idempotent: a second sync changes no machine and adds no revision', async () => {
        device('Quest 3');
        serve([peer('n3', 'Quest 3', { online: true })]);
        await run();
        const revs = conn.prepare('SELECT COUNT(*) AS n FROM machine_revisions').get().n;
        const keep = () => JSON.stringify(conn.prepare('SELECT ts_node_id, hostname, status FROM machine_suggestions').all());
        const suggestions = keep();
        await run({ now: new Date(NOW.getTime() + 60000) });
        expect(conn.prepare('SELECT COUNT(*) AS n FROM machine_revisions').get().n).toBe(revs);
        expect(keep()).toBe(suggestions);
    });

    test('is rename-safe: a renamed device is still found by its node id; a renamed tailnet host too', async () => {
        const id = device('lab-pc');
        serve([peer('n1', 'lab-pc', { online: true })]);
        await run();
        machines.update(conn, id, { name: 'Lab Workstation' }, 'test');
        serve([peer('n1', 'renamed-on-tailnet', { online: true })]);
        const r = await run();
        expect(r.counts.matched).toBeGreaterThanOrEqual(1);
        expect(row(id)).toMatchObject({ ts_node_id: 'n1', ts_hostname: 'renamed-on-tailnet' });
        expect(conn.prepare("SELECT COUNT(*) AS n FROM machine_suggestions WHERE ts_node_id = 'n1'").get().n).toBe(0);
    });

    test('ambiguous matches are reported, never guessed, never suggested', async () => {
        // one name, one machine: the clash comes from a hostname naming one device and the DNS label another
        const x = device('twin');
        const y = device('Other Twin', { aliases: ['twin-dns'] });
        serve([peer('n1', 'twin', { dns: 'twin-dns', online: true })]);
        const r = await run();
        expect(r.counts).toMatchObject({ ambiguous: 1, suggested: 1 }); // the one suggestion is this host itself
        expect(row(x)).toBeUndefined();
        expect(row(y)).toBeUndefined();
        expect(ts.suggestions(conn).map((x) => x.hostname)).toEqual(['hub-host']);
    });

    test('two nodes after one device: both ambiguous', async () => {
        const id = device('dup');
        serve([peer('n1', 'dup', { online: true }), peer('n2', 'dup', { online: true })]);
        expect((await run()).counts.ambiguous).toBe(2);
        expect(row(id)).toBeUndefined();
    });

    test('a re-registered machine (old node gone, same name) is claimed again by name', async () => {
        const id = device('relic');
        serve([peer('nOLD', 'relic', { online: true })]);
        await run();
        serve([peer('nNEW', 'relic', { online: true })]);
        await run();
        expect(row(id).ts_node_id).toBe('nNEW');
    });

    test('never touches a network', async () => {
        machines.create(conn, { kind: 'network', name: 'builder-box' }, 'test');
        serve([peer('n1', 'builder-box', { online: true })]);
        const r = await run();
        expect(r.counts.matched).toBe(0);
        expect(conn.prepare('SELECT COUNT(*) AS n FROM machine_status').get().n).toBe(0);
        expect(ts.suggestions(conn).map((x) => x.hostname)).toContain('builder-box'); // a network of that name does not claim a device node
    });
});

describe('suggestions', () => {
    const mixed = () => serve([
        peer('n1', 'iphone-a', { os: 'iOS', online: true }),
        peer('n2', 'laptop-b', { os: 'windows', online: false, lastSeen: daysAgo(30) }),
        peer('n3', 'ancient-c', { os: 'linux', online: false, lastSeen: daysAgo(400) }),
        peer('n4', 'server-d', { os: 'linux', online: true, tags: true }),
        peer('n5', 'pad-e', { os: 'android', online: false, lastSeen: daysAgo(3) }),
    ]);

    test('every unclaimed peer (phones and tagged nodes included); stale ones are not shown; the self node is a candidate too', async () => {
        mixed();
        const r = await run();
        expect(r.counts).toMatchObject({ peers: 6, matched: 0, suggested: 5 });
        expect(ts.suggestions(conn).map((s) => s.hostname).sort()).toEqual(['hub-host', 'iphone-a', 'laptop-b', 'pad-e', 'server-d']);
    });

    test('machines other people shared into the tailnet are not suggested', async () => {
        serve([peer('n1', 'device-of-shared-to-user', { online: true, shared: true }), peer('n2', 'mine-f', { online: true })]);
        await run();
        expect(ts.suggestions(conn).map((s) => s.hostname).sort()).toEqual(['hub-host', 'mine-f']);
    });

    test('tailscale_ignore_mobile hides iOS/Android peers, but a registered device still syncs', async () => {
        settings.set(conn, 'tailscale_ignore_mobile', true);
        const q = device('iphone-a');
        mixed();
        await run();
        expect(ts.suggestions(conn).map((s) => s.hostname).sort()).toEqual(['hub-host', 'laptop-b', 'server-d']);
        expect(row(q)).toMatchObject({ ts_node_id: 'n1', online: 1 });
    });

    test('tailscale_stale_days moves the cut', async () => {
        settings.set(conn, 'tailscale_stale_days', 10);
        mixed();
        await run();
        expect(ts.suggestions(conn).map((s) => s.hostname)).not.toContain('laptop-b');
    });

    test('a suggestion goes when its peer leaves, or when a device claims it', async () => {
        mixed();
        await run();
        device('server-d');
        serve([peer('n1', 'iphone-a', { os: 'iOS', online: true }), peer('n4', 'server-d', { os: 'linux', online: true })]);
        await run();
        expect(ts.suggestions(conn).map((s) => s.hostname).sort()).toEqual(['hub-host', 'iphone-a']);
    });

    test('accept creates a machine (a device: name = hostname, alias = DNS name, description, os) and a status row; never twice; names stay out of the audit detail', async () => {
        serve([peer('n1', 'Kiosk-Pi', { os: 'linux', online: true })]);
        await run();
        const s = ts.suggestions(conn).find((x) => x.hostname === 'Kiosk-Pi');
        const r = ts.accept(conn, s.id, 'admin');
        expect(r).toMatchObject({ status: 'accepted', kind: 'device' });
        const e = machines.get(conn, r.id);
        expect(e).toMatchObject({ kind: 'device', name: 'Kiosk-Pi', aliases: ['kiosk-pi.tail-test.ts.net'], description: 'Device. Linux. On the tailnet as kiosk-pi.', os: 'Linux' });
        expect(conn.prepare("SELECT COUNT(*) AS n FROM entities WHERE kind = 'device'").get().n).toBe(0);
        expect(row(r.id)).toMatchObject({ ts_node_id: 'n1', online: 1 });
        expect(() => ts.accept(conn, s.id, 'admin')).toThrow(expect.objectContaining({ code: 'already_accepted' }));
        expect(JSON.stringify(ts.auditDetail(r))).not.toMatch(/Kiosk/);
        await run();
        expect(ts.suggestions(conn).map((x) => x.hostname)).not.toContain('Kiosk-Pi'); // now matched by id
        expect(conn.prepare("SELECT status FROM machine_suggestions WHERE ts_node_id = 'n1'").get().status).toBe('accepted');
    });

    test('a generic HostName (localhost, empty, or shared by two peers) is replaced by the Tailscale node name; others stay', async () => {
        serve([
            peer('n1', 'localhost', { os: 'iOS', dns: 'iphone-14', online: true }),
            peer('n2', 'localhost', { os: 'iOS', dns: 'iphone-15-pro', online: true }),
            peer('n3', 'iPhone', { os: 'iOS', dns: 'iphone192', online: true }),
            peer('n4', 'iPhone', { os: 'iOS', dns: 'iphone-16', online: true }),
            peer('n5', 'laptop-b', { os: 'windows', dns: 'laptop-b-1', online: true }),
        ]);
        await run();
        expect(ts.suggestions(conn).map((s) => s.hostname).sort()).toEqual(['hub-host', 'iphone-14', 'iphone-15-pro', 'iphone-16', 'iphone192', 'laptop-b']);
    });

    test('an existing pending suggestion is renamed on the next sync (same node id); accepting uses the node name', async () => {
        serve([peer('n1', 'localhost', { os: 'iOS', dns: 'iphone-14', online: true })]);
        conn.prepare("INSERT INTO machine_suggestions (hostname, dns_name, os, online, seen_at, ts_node_id, status) VALUES ('localhost', 'iphone-14.tail-test.ts.net', 'iOS', 1, ?, 'n1', 'new')").run(NOW.toISOString());
        await run();
        const list = ts.suggestions(conn).filter((x) => x.dns_name === 'iphone-14.tail-test.ts.net');
        expect(list).toHaveLength(1);
        expect(list[0].hostname).toBe('iphone-14');
        const r = ts.accept(conn, list[0].id, 'admin');
        expect(machines.get(conn, r.id)).toMatchObject({ name: 'iphone-14', aliases: ['iphone-14.tail-test.ts.net'], description: 'Device. iOS. On the tailnet as iphone-14.' });
    });

    test('dismiss hides it for good: later syncs keep it dismissed; a new node id is a new suggestion', async () => {
        serve([peer('n1', 'noisy', { online: true })]);
        await run();
        const s = ts.suggestions(conn).find((x) => x.hostname === 'noisy');
        expect(ts.dismiss(conn, s.id)).toMatchObject({ status: 'dismissed' });
        expect(ts.dismiss(conn, s.id)).toMatchObject({ status: 'unchanged' });
        await run();
        await run();
        expect(ts.suggestions(conn).map((x) => x.hostname)).not.toContain('noisy');
        expect(ts.suggestions(conn, { status: 'dismissed' })).toHaveLength(1);
        serve([peer('n9', 'noisy', { online: true })]);
        await run();
        expect(ts.suggestions(conn).map((x) => x.hostname)).toContain('noisy');
        expect(() => ts.dismiss(conn, 999)).toThrow(expect.objectContaining({ status: 404 }));
    });

    test('accept with a name that is taken is a clean error and changes nothing', async () => {
        device('Taken');
        serve([peer('n1', 'Taken2', { online: true })]);
        await run();
        const s = ts.suggestions(conn).find((x) => x.hostname === 'Taken2');
        device('Taken2x');
        conn.prepare("UPDATE machine_suggestions SET hostname = 'Taken' WHERE id = ?").run(s.id);
        expect(() => ts.accept(conn, s.id, 'admin')).toThrow(expect.objectContaining({ code: 'exists' }));
        expect(conn.prepare('SELECT status FROM machine_suggestions WHERE id = ?').get(s.id).status).toBe('new');
    });
});

describe('auto-prune', () => {
    const synced = async (names, peers) => {
        const ids = Object.fromEntries(names.map((n) => [n, device(n)]));
        serve(peers);
        await run();
        return ids;
    };

    test('an unlinked device that left the tailnet is deleted; ledger keeps it; audit row has ids and the reason only', async () => {
        const ids = await synced(['keeper', 'ghost'], [peer('n1', 'keeper', { online: true }), peer('n2', 'ghost', { online: true })]);
        serve([peer('n1', 'keeper', { online: true })]);
        const r = await run({ now: new Date(NOW.getTime() + 3600000) });
        expect(r.counts.pruned).toBe(1);
        expect(exists(ids.ghost)).toBe(false);
        expect(exists(ids.keeper)).toBe(true);
        const led = conn.prepare('SELECT * FROM machine_prunes').all();
        expect(led).toHaveLength(1);
        expect(JSON.parse(led[0].snapshot)).toMatchObject({ kind: 'device', name: 'ghost' });
        expect(JSON.parse(led[0].revisions).length).toBeGreaterThan(0);
        expect(led[0].reason).toBe('gone');
        const a = auditRows().filter((x) => x.action === 'machine_pruned');
        expect(a).toHaveLength(1);
        expect(a[0].detail).not.toMatch(/ghost/);
        expect(JSON.parse(a[0].detail)).toMatchObject({ machine_id: ids.ghost, reason: 'gone', count: 1 });
    });

    test('offline longer than the stale days: pruned; offline for less: kept', async () => {
        const ids = await synced(['dusty', 'recent'], [peer('n1', 'dusty', { online: true }), peer('n2', 'recent', { online: true })]);
        serve([peer('n1', 'dusty', { online: false, lastSeen: daysAgo(200) }), peer('n2', 'recent', { online: false, lastSeen: daysAgo(20) })]);
        await run();
        expect(exists(ids.dusty)).toBe(false);
        expect(exists(ids.recent)).toBe(true);
        expect(conn.prepare('SELECT reason FROM machine_prunes').get().reason).toBe('stale');
    });

    test('a device with any link, a project location or a deployment is never pruned', async () => {
        const ids = await synced(['linked', 'hosts-a-project', 'deploys', 'free'], [1, 2, 3, 4].map((i) => peer(`n${i}`, ['linked', 'hosts-a-project', 'deploys', 'free'][i - 1], { online: true })));
        const person = entities.create(conn, { kind: 'person', name: 'Somebody' }, 'test').id;
        links.add(conn, { from: { domain: 'entities', id: String(person) }, to: { domain: 'machines', id: String(ids.linked) }, rel: 'uses' }, 'test');
        projects.create(conn, { title: 'Alpha', status: 'active', locations: [{ host: 'hosts-a-project', path: '/srv/a' }] }, 'test');
        projects.create(conn, { title: 'Beta', status: 'active', deployments: [{ host: 'deploys', url: 'http://x.test' }] }, 'test');
        serve([]);
        fake.set(status(self(), [peer('nX', 'someone-else', { online: true })]));
        const r = await run({ now: new Date(NOW.getTime() + 3600000) });
        expect(r.counts.pruned).toBe(1);
        expect([ids.linked, ids['hosts-a-project'], ids.deploys, ids.free].map(exists)).toEqual([true, true, true, false]);
        expect(row(ids.linked)).toMatchObject({ online: 0, in_peer_list: 0 }); // kept, shown offline
    });

    test('a device the sync never matched (no status row) is never deleted, however old', async () => {
        const mine = device('handmade');
        serve([peer('n1', 'unrelated', { online: false, lastSeen: daysAgo(900) })]);
        await run();
        expect(exists(mine)).toBe(true);
    });

    test('never on an empty peer list, never when auto-prune is off, at most 5 per sync', async () => {
        const names = Array.from({ length: 8 }, (_, i) => `gone-${i}`);
        const ids = await synced(names, names.map((n, i) => peer(`n${i}`, n, { online: true })));
        serve([]); // a successful read with no peers
        let r = await run({ now: new Date(NOW.getTime() + 3600000) });
        expect(r.counts.pruned).toBe(0);
        settings.set(conn, 'tailscale_auto_prune', false);
        fake.set(status(self(), [peer('nZ', 'other', { online: true })]));
        r = await run({ now: new Date(NOW.getTime() + 7200000) });
        expect(r.counts.pruned).toBe(0);
        settings.set(conn, 'tailscale_auto_prune', true);
        r = await run({ now: new Date(NOW.getTime() + 10800000) });
        expect(r.counts.pruned).toBe(5);
        r = await run({ now: new Date(NOW.getTime() + 14400000) });
        expect(r.counts.pruned).toBe(3);
        expect(Object.values(ids).some(exists)).toBe(false);
    });
});

describe('offline alert', () => {
    const setup = async () => {
        const id = device('rack-server');
        serve([peer('n1', 'rack-server', { online: true })]);
        await run({ now: new Date(NOW.getTime() - 3 * 86400000) });
        projects.create(conn, { title: 'Hosted App', status: 'active', deployments: [{ host: 'rack-server', url: 'http://x.test' }] }, 'test');
        return id;
    };
    const items = (now) => briefing.collect(conn, { now, cap: Infinity }).attention.filter((i) => i.id.startsWith('machines:'));

    test('a linked device offline longer than the alert hours: one attention item, stable id with the outage date, no IPs; clears when it is back', async () => {
        const id = await setup();
        serve([peer('n1', 'rack-server', { online: false, lastSeen: '2026-11-26T09:00:00Z' })]);
        await run();
        const got = items(NOW);
        expect(got).toEqual([expect.objectContaining({ id: `machines:${id}:offline-2026-11-26`, severity: 'attention', domain: 'machines', text: 'rack-server has been offline since 2026-11-26' })]);
        expect(JSON.stringify(got)).not.toMatch(/192\.0\.2/);
        serve([peer('n1', 'rack-server', { online: true })]);
        await run({ now: new Date(NOW.getTime() + 600000) });
        expect(items(new Date(NOW.getTime() + 600000))).toEqual([]);
        serve([peer('n1', 'rack-server', { online: false, lastSeen: '2026-11-28T10:00:00Z' })]);
        await run({ now: new Date(NOW.getTime() + 2 * 86400000) });
        expect(items(new Date(NOW.getTime() + 3 * 86400000))[0].id).toBe(`machines:${id}:offline-2026-11-28`); // a new outage: a new id
    });

    test('a device with only a link (it hosts nothing) never raises the alert', async () => {
        const id = device('desk-quest');
        serve([peer('n9', 'desk-quest', { online: false, lastSeen: '2026-11-20T09:00:00Z' })]);
        await run({ now: new Date(NOW.getTime() - 3 * 86400000) });
        const person = entities.create(conn, { kind: 'person', name: 'Somebody' }, 'test').id;
        links.add(conn, { from: { domain: 'entities', id: String(person) }, to: { domain: 'machines', id: String(id) }, rel: 'uses' }, 'test');
        await run();
        expect(items(NOW)).toEqual([]);
        projects.create(conn, { title: 'Quest App', status: 'active', deployments: [{ host: 'desk-quest', url: 'http://q.test' }] }, 'test');
        expect(items(NOW)).toEqual([expect.objectContaining({ id: `machines:${id}:offline-2026-11-20` })]);
    });

    test('not for a short outage, not at 0 hours, not for an unlinked device, not while Tailscale is unavailable', async () => {
        await setup();
        serve([peer('n1', 'rack-server', { online: false, lastSeen: '2026-11-28T12:00:00Z' })]); // 6 h
        await run();
        expect(items(NOW)).toEqual([]);
        settings.set(conn, 'tailscale_offline_alert_hours', 0);
        serve([peer('n1', 'rack-server', { online: false, lastSeen: '2026-11-20T12:00:00Z' })]);
        await run();
        expect(items(NOW)).toEqual([]);
        settings.set(conn, 'tailscale_offline_alert_hours', 24);
        expect(items(NOW)).toHaveLength(1);
        fake.mode('http500');
        await run();
        expect(items(NOW)).toEqual([]);
        device('lonely');
        fake.mode('ok');
        serve([peer('n1', 'rack-server', { online: true }), peer('n2', 'lonely', { online: false, lastSeen: '2026-11-01T00:00:00Z' })]);
        await run();
        expect(items(NOW)).toEqual([]);
    });
});

describe('settings', () => {
    test('defaults and validation', () => {
        const v = settings.all(conn).defaults;
        expect(v).toMatchObject({ tailscale_sync: true, tailscale_refresh_minutes: 15, tailscale_ignore_mobile: false, tailscale_stale_days: 180, tailscale_offline_alert_hours: 24, tailscale_auto_prune: true, tailscale_socket: '/var/run/tailscale/tailscaled.sock' });
        expect(() => settings.set(conn, 'tailscale_refresh_minutes', 1441)).toThrow(/0 to 1440/);
        expect(settings.set(conn, 'tailscale_refresh_minutes', 0).new).toBe(0);
        expect(() => settings.set(conn, 'tailscale_stale_days', 0)).toThrow();
        expect(() => settings.set(conn, 'tailscale_offline_alert_hours', -1)).toThrow();
        expect(() => settings.set(conn, 'tailscale_socket', 'relative/path.sock')).toThrow(/absolute/);
        expect(() => settings.set(conn, 'tailscale_auto_prune', 'maybe')).toThrow(/true or false/);
        expect(settings.set(conn, 'tailscale_socket', null).new).toBe('/var/run/tailscale/tailscaled.sock');
    });
});

describe('tick', () => {
    test('off by setting or by 0 minutes; not due inside the interval; runs when due', async () => {
        serve([]);
        settings.set(conn, 'tailscale_sync', false);
        expect(await ts.tick(conn, { now: NOW })).toEqual({ ran: false, skipped: 'off' });
        settings.set(conn, 'tailscale_sync', true);
        settings.set(conn, 'tailscale_refresh_minutes', 0);
        expect(await ts.tick(conn, { now: NOW })).toEqual({ ran: false, skipped: 'off' });
        settings.set(conn, 'tailscale_refresh_minutes', 15);
        const hits = fake.hits();
        expect(await ts.tick(conn, { now: NOW })).toMatchObject({ ran: true, ok: true });
        expect(await ts.tick(conn, { now: new Date(NOW.getTime() + 5 * 60000) })).toEqual({ ran: false, skipped: 'not due' });
        expect(fake.hits()).toBe(hits + 1);
        expect(await ts.tick(conn, { now: new Date(NOW.getTime() + 16 * 60000) })).toMatchObject({ ran: true });
    });
});
