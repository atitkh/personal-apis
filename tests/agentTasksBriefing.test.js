process.env.HUB_DB_FILE = ':memory:';

// Every task, agent name and note in this file is invented.
const db = require('../db');
const tasks = require('../services/agentTasks');
const hooks = require('../services/briefingHooks');
const domains = require('../services/domains');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const ADMIN = { name: 'admin', admin: true };
const BUILDER = { name: 'builder', admin: false };
const NOW = new Date('2026-12-10T12:00:00.000Z');
const OLD = '2026-12-01T10:00:00.000Z';
const FRESH = '2026-12-10T11:00:00.000Z';

const hook = () => hooks.agentTasks(conn, { now: NOW });
const byId = (items, id) => items.find((i) => i.id === id);

test('the agent_tasks domain registers the briefing hook', () => {
    expect(typeof domains.REGISTRY.agent_tasks.briefing).toBe('function');
});

test('an empty hub gives no items', () => {
    expect(hook()).toEqual({ attention: [], upcoming: [] });
});

test('proposed tasks are one attention summary', () => {
    tasks.create(conn, { title: 'Tidy the logs' }, BUILDER, { now: OLD });
    tasks.create(conn, { title: 'Index the notes' }, BUILDER, { now: OLD });
    const { attention } = hook();
    expect(attention).toEqual([{ id: 'agent_tasks:proposed', severity: 'attention', count: 2, text: '2 agent tasks waiting for your approval' }]);
});

test('a single proposal uses the singular', () => {
    tasks.create(conn, { title: 'Tidy the logs' }, BUILDER, { now: OLD });
    expect(byId(hook().attention, 'agent_tasks:proposed').text).toBe('1 agent task waiting for your approval');
});

test('open unclaimed tasks are one info summary under upcoming', () => {
    const a = tasks.create(conn, { title: 'Index the notes' }, ADMIN, { now: OLD });
    tasks.create(conn, { title: 'Check the links' }, ADMIN, { now: OLD });
    const res = hook();
    expect(res.attention).toEqual([]);
    expect(res.upcoming).toEqual([{ id: 'agent_tasks:open', severity: 'info', text: '2 open agent tasks unclaimed' }]);
    expect(a.id).toBeGreaterThan(0);
});

test('a blocked task is an attention item with its clipped title', () => {
    const long = 'x'.repeat(120);
    const t = tasks.create(conn, { title: long }, ADMIN, { now: OLD });
    tasks.claim(conn, t.id, BUILDER, { now: FRESH });
    tasks.block(conn, t.id, 'Needs the API key', BUILDER, { now: FRESH });
    const item = byId(hook().attention, `agent_tasks:${t.id}:blocked`);
    expect(item).toEqual({ id: `agent_tasks:${t.id}:blocked`, severity: 'attention', text: `Blocked: ${'x'.repeat(79)}…` });
});

test('a claim not touched for three days is a stale attention item', () => {
    const t = tasks.create(conn, { title: 'Tidy the logs' }, ADMIN, { now: OLD });
    tasks.claim(conn, t.id, BUILDER, { now: OLD });
    const item = byId(hook().attention, `agent_tasks:${t.id}:stale:${OLD}`);
    expect(item).toEqual({ id: `agent_tasks:${t.id}:stale:${OLD}`, severity: 'attention', text: 'Stale claim: Tidy the logs (claimed by builder)' });
});

test('a fresh claim is not stale', () => {
    const t = tasks.create(conn, { title: 'Tidy the logs' }, ADMIN, { now: OLD });
    tasks.claim(conn, t.id, BUILDER, { now: FRESH });
    const res = hook();
    expect(res.attention.some((i) => i.id.includes(':stale:'))).toBe(false);
});

test('no item carries the brief, notes or results', () => {
    const t = tasks.create(conn, { title: 'Tidy the logs', brief: 'SECRET-BRIEF text' }, ADMIN, { now: OLD });
    tasks.claim(conn, t.id, BUILDER, { now: OLD });
    tasks.addNote(conn, t.id, 'SECRET-NOTE text', BUILDER, { now: OLD });
    tasks.block(conn, t.id, 'SECRET-BLOCK text', BUILDER, { now: OLD });
    const text = JSON.stringify(hook());
    expect(text).not.toContain('SECRET');
});

test('done and cancelled tasks give nothing', () => {
    const t = tasks.create(conn, { title: 'Tidy the logs' }, ADMIN, { now: OLD });
    tasks.cancel(conn, t.id, 'Not needed', ADMIN, { now: OLD });
    expect(hook()).toEqual({ attention: [], upcoming: [] });
});
