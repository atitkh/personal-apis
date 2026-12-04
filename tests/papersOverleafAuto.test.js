// Automatic Overleaf pulls (services/papersOverleafAuto.js): schedule selection, auto-pause, no-op, freshness hook. No git, no network.
process.env.HUB_DB_FILE = ':memory:';
const settings = require('../services/settings');
const pg = require('../services/papersGit');
const ol = require('../services/papersOverleaf');
const auto = require('../services/papersOverleafAuto');

const db = { prepare: () => ({ all: () => [{ slug: 'a' }, { slug: 'b' }, { slug: 'nolink' }, { slug: 'blocked-id' }] }) };
let mins;
let lastPull;
beforeEach(() => {
    auto.resetForTests();
    mins = 10;
    lastPull = null;
    jest.spyOn(settings, 'get').mockImplementation(() => mins);
    jest.spyOn(pg, 'config').mockReturnValue({});
    jest.spyOn(ol, 'target').mockImplementation((d, s) => (s === 'nolink' ? { skip: 'no_overleaf_link' } : s === 'blocked-id' ? { skip: 'not_enabled' } : { id: 'x' }));
    jest.spyOn(ol, 'state').mockImplementation(async () => ({ last_pull_at: lastPull }));
});
afterEach(() => jest.restoreAllMocks());
const opts = (pull, t) => ({ pull, now: () => t, sleep: null, jitter: () => 0 });

test('only allowed, linked papers are pulled; off = nothing', async () => {
    const pull = jest.fn(async () => ({ state: 'up to date' }));
    mins = 0;
    expect((await auto.tick(db, opts(pull, 1))).skipped).toBe('off');
    mins = 10;
    const r = await auto.tick(db, opts(pull, 1000));
    expect(r.ran.map((x) => x.slug)).toEqual(['a', 'b']);
    expect(pull).toHaveBeenCalledTimes(2);
    expect((await auto.tick(db, opts(pull, 2000))).skipped).toBe('not due');
    expect((await auto.tick(db, opts(pull, 1000 + 11 * 60000))).ran).toHaveLength(2);
});

test('3 errors in a row park the slug; resume and manual pulls clear it', async () => {
    const pull = jest.fn(async (c, s) => (s === 'a' ? { state: 'error', error: 'boom' } : { state: 'pulled' }));
    for (let i = 0; i < 4; i += 1) await auto.tick(db, opts(pull, (i + 1) * 11 * 60000));
    expect(pull.mock.calls.filter((c) => c[1] === 'a')).toHaveLength(3);
    expect(pull.mock.calls.filter((c) => c[1] === 'b')).toHaveLength(4);
    expect(auto.info(db, 'a')).toMatchObject({ auto_paused: true });
    expect(auto.info(db, 'a').auto_paused_reason).toMatch(/boom/);
    auto.resume('a');
    expect(auto.info(db, 'a').auto_paused).toBe(false);
});

test("'blocked' backs off for 5 minutes", async () => {
    mins = 1;
    const pull = jest.fn(async () => ({ state: 'blocked', error: 'dirty' }));
    await auto.tick(db, opts(pull, 60000));
    expect((await auto.tick(db, opts(pull, 3 * 60000))).ran).toHaveLength(0);
    expect((await auto.tick(db, opts(pull, 7 * 60000))).ran).toHaveLength(2);
});

test('a pull that changes nothing does not touch git or the log', async () => {
    const spy = jest.spyOn(pg, 'git');
    await auto.tick(db, opts(async () => ({ state: 'up to date' }), 1000));
    expect(spy).not.toHaveBeenCalled();
});

test('freshen: skips fresh, pulls stale, never throws', async () => {
    const pull = jest.fn(async () => ({ state: 'pulled' }));
    lastPull = new Date(Date.now() - 30000).toISOString();
    expect((await auto.freshen(db, 'a', { pull })).sync).toBe('pulled');
    expect(pull).not.toHaveBeenCalled();
    lastPull = new Date(Date.now() - 5 * 60000).toISOString();
    await auto.freshen(db, 'a', { pull });
    expect(pull).toHaveBeenCalledTimes(1);
    expect(await auto.freshen(db, 'nolink', { pull })).toBeNull();
    expect((await auto.freshen(db, 'a', { pull: async () => { throw new Error('x'); } })).sync).toBe('error');
    expect((await auto.freshen(db, 'a', { pull: async () => ({ state: 'error' }) })).sync).toBe('error');
    expect((await auto.freshen(db, 'a', { timeoutMs: 20, pull: () => new Promise(() => {}) })).sync).toBe('stale');
    ol.state.mockImplementation(async () => { throw new Error('db'); });
    await expect(auto.freshen(db, 'a', { pull })).resolves.toEqual({ sync: 'error', last_pull_at: null });
});

describe('webhook poke (notify)', () => {
    const webhooks = require('../services/webhooks');
    beforeEach(() => { jest.useFakeTimers(); ol.resetNotifyForTests(); });
    afterEach(() => jest.useRealTimers());

    test('a burst of events makes one poke; auto-pause and resume poke', () => {
        const poke = jest.spyOn(webhooks, 'poke').mockImplementation(() => {});
        for (let i = 0; i < 3; i++) auto.record('a', { state: 'error', error: 'x' }, 0);
        jest.advanceTimersByTime(1);
        expect(poke).toHaveBeenCalledTimes(1);
        ol.resetNotifyForTests();
        auto.resume('a');
        jest.advanceTimersByTime(1);
        expect(poke).toHaveBeenCalledTimes(2);
    });

    test('does not throw when the webhooks module fails', () => {
        jest.spyOn(webhooks, 'poke').mockImplementation(() => { throw new Error('boom'); });
        expect(() => { ol.notify(); jest.advanceTimersByTime(1); }).not.toThrow();
    });
});
