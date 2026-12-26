process.env.HUB_DB_FILE = ':memory:';
const KEY = 'q'.repeat(40);
process.env.ADMIN_KEY = KEY;

// Stage 7b: the project log, the brief, the tiered get, get by thread id. Every project in this file is invented.
const request = require('supertest');
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const projects = require('../services/projects');
const { DATA_NOTE } = require('../services/mcp/util');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
const THREAD = '1569241775208538214';
const keys = {};
let conn;
let agent;
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

beforeAll(async () => {
    conn = db.get();
    keys.reader = apiKeys.create(conn, { name: 'log-reader', scopes: 'projects:read' }).key;
    keys.writer = apiKeys.create(conn, { name: 'log-writer', scopes: 'projects:read, projects:api-write, projects:agent-write' }).key;
    projects.create(conn, { title: 'Quasar Desk', status: 'active', discord_thread_id: THREAD, notes_md: 'long standing notes', gotchas: 'mind the cable', next_step: 'ship it', brief: 'Quasar Desk is a desk.' }, 'seed');
    projects.create(conn, { title: 'Twin A', discord_thread_id: '99999999999' }, 'seed');
    projects.create(conn, { title: 'Twin B', discord_thread_id: '99999999999' }, 'seed');
    domains.setMcpMode(conn, 'projects', 'write', 'test');
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});
afterAll(() => db.close());

const auth = (k) => ({ Authorization: `Bearer ${k}` });
const rpc = (key, args) => request(app).post('/hub/mcp').set(auth(key)).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'projects', arguments: args } }).expect(200).then((r) => r.body.result);
const jsonOf = (r) => JSON.parse(r.content[0].text.replace(`${DATA_NOTE}\n`, ''));

describe('brief', () => {
    test('limit 1500 enforced by the service and by the table', () => {
        expect(projects.update(conn, 'quasar-desk', { brief: 'x'.repeat(1500) }, 'a').status).toBe('updated');
        expect(code(() => projects.update(conn, 'quasar-desk', { brief: 'x'.repeat(1501) }, 'a'))).toBe('brief_too_long');
        expect(() => conn.prepare('UPDATE projects SET brief = ? WHERE id = 1').run('y'.repeat(1501))).toThrow(/CHECK/);
        expect(projects.update(conn, 'quasar-desk', { brief: 'Quasar Desk is a desk.' }, 'a').fields).toEqual(['brief']);
        expect(projects.update(conn, 'quasar-desk', { brief: '   ' }, 'a').fields).toEqual(['brief']);
        expect(projects.get(conn, 'quasar-desk').brief).toBeNull();
        projects.update(conn, 'quasar-desk', { brief: 'Quasar Desk is a desk.' }, 'a');
    });
    test('set through MCP edit with agent-write', async () => {
        const r = jsonOf(await rpc(keys.writer, { action: 'edit', slug: 'quasar-desk', brief: 'A desk, shipped soon.' }));
        expect(r).toMatchObject({ status: 'updated', fields: ['brief'] });
        expect((await rpc(keys.writer, { action: 'edit', slug: 'quasar-desk', brief: 'z'.repeat(1501) })).isError).toBe(true);
        projects.update(conn, 'quasar-desk', { brief: 'Quasar Desk is a desk.' }, 'a');
    });
});

describe('log', () => {
    test('append, newest first, paging by before, type filter', () => {
        const at = ['2026-01-01T10:00:00.000Z', '2026-01-02T10:00:00.000Z', '2026-01-03T10:00:00.000Z', '2026-01-03T10:00:00.000Z', '2026-01-04T10:00:00.000Z'];
        const types = ['note', 'decision', 'shipped', 'decision', 'blocker'];
        projects.logImport(conn, 'quasar-desk', at.map((a, i) => ({ at: a, type: types[i], text: `entry ${i}` })), 'import');
        const all = projects.logList(conn, 'quasar-desk', { limit: 100 });
        expect(all.entries.map((e) => e.text)).toEqual(['entry 4', 'entry 3', 'entry 2', 'entry 1', 'entry 0']);
        expect(all).toMatchObject({ total: 5, next_before: null, slug: 'quasar-desk' });
        const p1 = projects.logList(conn, 'quasar-desk', { limit: 2 });
        expect(p1.entries.map((e) => e.text)).toEqual(['entry 4', 'entry 3']);
        expect(p1.next_before).toBe(p1.entries[1].id);
        const p2 = projects.logList(conn, 'quasar-desk', { limit: 2, before: p1.next_before });
        expect(p2.entries.map((e) => e.text)).toEqual(['entry 2', 'entry 1']);
        const p3 = projects.logList(conn, 'quasar-desk', { limit: 2, before: p2.next_before });
        expect(p3.entries.map((e) => e.text)).toEqual(['entry 0']);
        expect(p3.next_before).toBeNull();
        const dec = projects.logList(conn, 'quasar-desk', { type: 'decision', limit: 1 });
        expect(dec).toMatchObject({ total: 2 });
        expect(dec.entries).toHaveLength(1);
        expect(code(() => projects.logList(conn, 'quasar-desk', { type: 'nope' }))).toBe('bad_type');
        expect(code(() => projects.logList(conn, 'quasar-desk', { before: 999999 }))).toBe('bad_before');
        expect(code(() => projects.logList(conn, 'twin-a', { before: p1.next_before }))).toBe('bad_before');
    });

    test('note: type default, text required, stamped now with the actor, never changes the project revision', () => {
        const rev = projects.get(conn, 'twin-a').rev;
        const r = projects.logAdd(conn, 'twin-a', { text: '  decided to wait  ', type: 'decision' }, 'agent-x');
        expect(r).toMatchObject({ status: 'logged', slug: 'twin-a', type: 'decision' });
        expect(projects.logAdd(conn, 'twin-a', { text: 'plain' }, 'agent-x').type).toBe('note');
        expect(code(() => projects.logAdd(conn, 'twin-a', { text: '  ' }, 'a'))).toBe('bad_request');
        expect(code(() => projects.logAdd(conn, 'twin-a', { text: 'x', type: 'oops' }, 'a'))).toBe('bad_type');
        expect(code(() => projects.logAdd(conn, 'twin-a', { text: 'x'.repeat(5001) }, 'a'))).toBe('bad_request');
        const e = projects.logList(conn, 'twin-a').entries;
        expect(e[1]).toMatchObject({ text: 'decided to wait', type: 'decision', actor: 'agent-x' });
        expect(Math.abs(Date.parse(e[1].at) - Date.now())).toBeLessThan(10000);
        expect(projects.get(conn, 'twin-a').rev).toBe(rev);
    });

    test('REST: GET log pages, POST note adds an entry and audits id, entry_id and type, never the text', async () => {
        const post = await request(app).post('/hub/projects/quasar-desk/note').set(auth(keys.writer)).send({ text: 'canary-log-text-basalt', type: 'shipped' }).expect(200);
        expect(post.body).toMatchObject({ status: 'logged', slug: 'quasar-desk', type: 'shipped' });
        const page = (await request(app).get('/hub/projects/quasar-desk/log?limit=1&type=shipped').set(auth(keys.reader)).expect(200)).body;
        expect(page.entries[0]).toMatchObject({ text: 'canary-log-text-basalt', actor: 'log-writer' });
        await request(app).post('/hub/projects/quasar-desk/note').set(auth(keys.reader)).send({ text: 'x' }).expect(403);
        await request(app).get('/hub/projects/quasar-desk/log?type=zzz').set(auth(keys.reader)).expect(400);
        const rows = conn.prepare("SELECT detail FROM audit_log WHERE action = 'project_logged'").all();
        expect(rows).toHaveLength(1);
        expect(JSON.parse(rows[0].detail)).toMatchObject({ id: 1, entry_id: post.body.entry_id, type: 'shipped' });
        expect(rows[0].detail).not.toMatch(/basalt/);
        expect(conn.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE detail LIKE '%basalt%'").get().n).toBe(0);
    });

    test('no way to change or remove an entry over /hub or MCP; project delete takes the log with it (dashboard)', async () => {
        const id = projects.logList(conn, 'quasar-desk').entries[0].id;
        for (const m of ['delete', 'patch', 'put']) {
            expect([404, 405]).toContain((await request(app)[m](`/hub/projects/quasar-desk/log/${id}`).set(auth(keys.writer))).status);
        }
        expect(projects.removalPreview(conn, 'twin-b').counts.log).toBe(0);
        projects.logAdd(conn, 'twin-b', { text: 'goes away' }, 'a');
        expect(projects.removalPreview(conn, 'twin-b').counts.log).toBe(1);
        projects.remove(conn, 'twin-b', { confirm: true });
        expect(conn.prepare('SELECT COUNT(*) AS n FROM project_log WHERE project_id = 3').get().n).toBe(0);
        expect(Object.keys(require('../services/mcp/domains/projects').actions).filter((a) => /delete|remove|edit_log|purge/.test(a))).toEqual([]);
    });
});

describe('get by thread id and the tiered get', () => {
    test('thread id works for get, log and note; a slug wins; a shared thread id is refused', () => {
        expect(projects.get(conn, THREAD).slug).toBe('quasar-desk');
        expect(projects.logList(conn, THREAD).slug).toBe('quasar-desk');
        expect(projects.logAdd(conn, THREAD, { text: 'via thread' }, 'a').slug).toBe('quasar-desk');
        projects.create(conn, { title: 'Twin C', discord_thread_id: '99999999999' }, 'seed');
        expect(code(() => projects.get(conn, '99999999999'))).toBe('ambiguous_thread');
        expect(code(() => projects.get(conn, '123456789'))).toBe('not_found');
    });

    test('MCP get: brief first, facts, last 6 log entries, notes only on request; thread id as the key', async () => {
        for (let i = 0; i < 8; i++) projects.logAdd(conn, 'quasar-desk', { text: `tier ${i}` }, 'a');
        const g = jsonOf(await rpc(keys.reader, { action: 'get', slug: 'quasar-desk' }));
        expect(Object.keys(g)[0]).toBe('brief');
        expect(g).toMatchObject({ brief: 'Quasar Desk is a desk.', next_step: 'ship it', gotchas: 'mind the cable', status: 'active', notes_chars: 19, log_more: true });
        expect(g.notes_md).toBeUndefined();
        expect(g.log).toHaveLength(6);
        expect(g.log[0].text).toBe('tier 7');
        expect(g.log_total).toBeGreaterThan(6);
        expect(jsonOf(await rpc(keys.reader, { action: 'get', slug: 'quasar-desk', include_notes: true })).notes_md).toBe('long standing notes');
        expect(jsonOf(await rpc(keys.reader, { action: 'get', slug: THREAD })).slug).toBe('quasar-desk');
    });

    test('MCP log and note actions; note audit rows hold no text', async () => {
        const r = jsonOf(await rpc(keys.writer, { action: 'note', slug: THREAD, text: 'canary-mcp-note-onyx', type: 'blocker' }));
        expect(r).toMatchObject({ status: 'logged', slug: 'quasar-desk', type: 'blocker' });
        const l = jsonOf(await rpc(keys.reader, { action: 'log', slug: 'quasar-desk', type: 'blocker', limit: 5 }));
        expect(l.entries.map((e) => e.text)).toEqual(expect.arrayContaining(['canary-mcp-note-onyx']));
        expect(l.entries.every((e) => e.type === 'blocker')).toBe(true);
        expect(conn.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE detail LIKE '%onyx%'").get().n).toBe(0);
    });
});

describe('admin API', () => {
    test('log list and add; get carries log_total; the old note route still appends to notes_md', async () => {
        const before = (await agent.get('/admin/api/projects/quasar-desk').expect(200)).body;
        expect(before.log_total).toBeGreaterThan(0);
        const r = await agent.post('/admin/api/projects/quasar-desk/log').set(H).send({ text: 'from the dashboard', type: 'decision' }).expect(201);
        expect(r.body).toMatchObject({ status: 'logged', type: 'decision' });
        const l = (await agent.get('/admin/api/projects/quasar-desk/log?limit=1').expect(200)).body;
        expect(l.entries[0]).toMatchObject({ text: 'from the dashboard', actor: 'admin', type: 'decision' });
        await agent.post('/admin/api/projects/quasar-desk/log').send({ text: 'x' }).expect(403);
        await agent.post('/admin/api/projects/quasar-desk/log').set(H).send({}).expect(400);
        await agent.post('/admin/api/projects/quasar-desk/note').set(H).send({ text: 'extra' }).expect(200);
        expect((await agent.get('/admin/api/projects/quasar-desk').expect(200)).body.notes_md).toBe('long standing notes\n\nextra');
    });
});

describe('tiered get: log entries cut to 300 characters', () => {
    test('long entries are cut with a pointer to the log action; the log action and the REST log keep the full text', async () => {
        projects.create(conn, { title: 'Cut Probe' }, 'seed');
        projects.logAdd(conn, 'cut-probe', { text: 'x'.repeat(1000), type: 'decision' }, 'agent');
        projects.logAdd(conn, 'cut-probe', { text: 'short one' }, 'agent');
        const card = jsonOf(await rpc(keys.reader, { action: 'get', slug: 'cut-probe' }));
        expect(card.log.map((e) => e.text.length)).toEqual([9, 300 + '…(+700 more chars; use the log action)'.length]);
        expect(card.log[1].text.endsWith('…(+700 more chars; use the log action)')).toBe(true);
        expect(card.log_total).toBe(2);
        const rest = (await request(app).get('/hub/projects/cut-probe').set(auth(keys.reader)).expect(200)).body;
        expect(rest.log[1].text).toBe(card.log[1].text);
        expect(rest.activity).toEqual({ configured: expect.any(Boolean), last_touched_at: null, repos: [] });
        expect(jsonOf(await rpc(keys.reader, { action: 'log', slug: 'cut-probe' })).entries[1].text).toHaveLength(1000);
        expect((await request(app).get('/hub/projects/cut-probe/log').set(auth(keys.reader)).expect(200)).body.entries[1].text).toHaveLength(1000);
    });
});

describe('log order (migration 032)', () => {
    afterEach(() => jest.useRealTimers());
    // Date-only bullets are stored at 12:00 of their day in Chicago (18:00Z in winter, 17:00Z in summer), so often later than the note.
    test.each([
        ['at noon', '2026-12-10T18:30:00Z', '2026-12-10T18:00:00.000Z'],
        ['in the evening, when it is already tomorrow in UTC', '2026-12-11T04:45:00Z', '2026-12-10T18:00:00.000Z'],
        ['just after midnight', '2026-12-11T06:05:00Z', '2026-12-11T18:00:00.000Z'],
        ['just after midnight in summer', '2026-07-11T05:05:00Z', '2026-07-11T17:00:00.000Z'],
    ])('a note added %s follows untimed card entries of the same day; card order is kept; timed entries stay by time', (when, now, noon) => {
        jest.useFakeTimers({ now: new Date(now), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'clearImmediate', 'queueMicrotask', 'hrtime', 'performance'] });
        const { slug } = projects.create(conn, { title: `Order Probe ${when}`.slice(0, 40) }, 'seed');
        projects.logImport(conn, slug, [
            { at: noon, type: 'note', text: '- first bullet' },
            { at: noon, type: 'note', text: '- second bullet' },
            { at: '2000-01-01T15:30:00.000Z', type: 'note', text: '- 2000-01-01 09:30 timed old' },
        ], 'conv');
        const added = projects.logAdd(conn, slug, { text: 'written now' }, 'agent');
        const all = projects.logList(conn, slug, { limit: 100 });
        expect(all.entries.map((e) => e.text)).toEqual(['written now', '- second bullet', '- first bullet', '- 2000-01-01 09:30 timed old']);
        expect(all.entries[0].id).toBe(added.entry_id);
        const p1 = projects.logList(conn, slug, { limit: 1 });
        const p2 = projects.logList(conn, slug, { limit: 2, before: p1.next_before });
        expect(p2.entries.map((e) => e.text)).toEqual(['- second bullet', '- first bullet']);
    });

    test('timed is read from the text unless the entry says it; a timed entry keeps its own time', () => {
        projects.create(conn, { title: 'Timed Probe' }, 'seed');
        projects.logImport(conn, 'timed-probe', [
            { at: '2026-05-01T10:00:00.000Z', text: '- **`2026-05-01 05:00`** with marks' },
            { at: '2026-05-01T18:00:00.000Z', text: '- 2026-05-01 date only' },
            { at: '2026-05-01T20:00:00.000Z', text: 'forced', timed: true },
            { at: '2026-05-01T18:00:00.000Z', text: '- 2026-05-01 ~04:35 approximate' },
        ], 'conv');
        const rows = conn.prepare('SELECT text, timed FROM project_log WHERE project_id = (SELECT id FROM projects WHERE slug = ?) ORDER BY id').all('timed-probe');
        expect(rows.map((r) => r.timed)).toEqual([1, 0, 1, 0]);
        expect(projects.logList(conn, 'timed-probe').entries.map((e) => e.text)).toEqual(['forced', '- **`2026-05-01 05:00`** with marks', '- 2026-05-01 ~04:35 approximate', '- 2026-05-01 date only']); // date only sorts at its day's start
    });
});

describe('migration 032 backfill', () => {
    test('the UPDATE marks date + HH:MM entries timed and everything else date only', () => {
        const sql = require('fs').readFileSync(require('path').join(__dirname, '../db/migrations/032_project_log_timed.sql'), 'utf8');
        const update = sql.slice(sql.indexOf('UPDATE project_log'));
        const pid = projects.create(conn, { title: 'Backfill Probe' }, 'seed').id;
        const texts = ['- 2026-11-03 12:06: timed', '- **`2026-11-04 9:05`** marks', '- 2026-11-10T15:05 iso', '- 2026-11-10 ~15:05 approximate', '- 2026-10-13: date only', 'plain note', '- 2026-11-10 12:3 short'];
        const ins = conn.prepare("INSERT INTO project_log (project_id, at, type, text, actor, created_at, timed) VALUES (?, '2026-11-10T18:00:00.000Z', 'note', ?, 'x', '2026-11-29T00:00:00.000Z', NULL)");
        for (const t of texts) ins.run(pid, t);
        conn.prepare("INSERT INTO project_log (project_id, at, type, text, actor, created_at, timed) VALUES (?, '2026-11-10T10:46:31.830Z', 'note', 'written by hand', 'x', '2026-11-10T10:46:31.830Z', NULL)").run(pid);
        conn.exec(update.replace('UPDATE project_log SET', `UPDATE project_log SET`).replace(/;\s*$/, ` ;`).replace('END;', 'END WHERE project_id = ' + pid + ';'));
        const got = conn.prepare('SELECT timed FROM project_log WHERE project_id = ? ORDER BY id').all(pid).map((r) => r.timed);
        expect(got).toEqual([1, 1, 1, 0, 0, 0, 0, 1]);
    });
});

describe('logImport', () => {
    test('verbatim, idempotent on at + text, two identical lines stay two, returns the stored text', () => {
        projects.create(conn, { title: 'Imp' }, 'seed');
        const e = [{ at: '2026-03-01T18:00:00Z', type: 'note', text: '- 2026-03-01 same' }, { at: '2026-03-01T18:00:00Z', type: 'note', text: '- 2026-03-01 same' }, { at: '2026-03-02T18:00:00Z', type: 'decision', text: '- 2026-03-02 line\n  continued' }];
        const a = projects.logImport(conn, 'imp', e, 'conv');
        expect(a).toMatchObject({ status: 'imported', added: 3, kept: 0 });
        expect(a.texts).toEqual(e.map((x) => x.text));
        const b = projects.logImport(conn, 'imp', e, 'conv');
        expect(b).toMatchObject({ status: 'unchanged', added: 0, kept: 3 });
        expect(b.ids).toEqual(a.ids);
        expect(projects.logList(conn, 'imp').total).toBe(3);
        expect(code(() => projects.logImport(conn, 'imp', [{ at: 'nonsense', text: 'x' }], 'c'))).toBe('bad_request');
    });
});
