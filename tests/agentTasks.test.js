process.env.HUB_DB_FILE = ':memory:';

// Every task, agent name and note in this file is invented.
const db = require('../db');
const tasks = require('../services/agentTasks');

let conn;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

const ADMIN = { name: 'admin', admin: true };
const BUILDER = { name: 'builder', admin: false };
const OTHER = { name: 'scout', admin: false };
const T0 = '2026-12-01T10:00:00.000Z';
const T1 = '2026-12-01T11:00:00.000Z';
const NOW = new Date('2026-12-10T12:00:00.000Z');

const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const status = (id) => tasks.get(conn, id).status;
const opened = (extra = {}, at = T0) => tasks.create(conn, { title: 'Index the notes', brief: 'Read-only pass.', ...extra }, ADMIN, { now: at }).id;
const proposed = (extra = {}, at = T0) => tasks.create(conn, { title: 'Tidy the logs', ...extra }, BUILDER, { now: at }).id;

describe('create and validation', () => {
    test('an admin task starts open and logs its creation', () => {
        const t = tasks.create(conn, { title: '  Index the notes ', brief: 'Read-only.' }, ADMIN, { now: T0 });
        expect(t).toMatchObject({ title: 'Index the notes', brief: 'Read-only.', status: 'open', created_by: 'admin', assignee: null, stale: false });
        expect(t.log).toEqual([{ id: 1, at: T0, actor: 'admin', status: 'open', text: null }]);
    });

    test('an agent task starts proposed', () => {
        const t = tasks.create(conn, { title: 'Tidy the logs' }, BUILDER, { now: T0 });
        expect(t.status).toBe('proposed');
        expect(t.created_by).toBe('builder');
    });

    test('an agent cannot set an assignee on create', () => {
        expect(code(() => tasks.create(conn, { title: 'x', assignee: 'scout' }, BUILDER))).toBe('not_admin');
    });

    test('the admin can set an assignee on create', () => {
        expect(tasks.create(conn, { title: 'x', assignee: 'scout' }, ADMIN).assignee).toBe('scout');
    });

    test('title and brief limits', () => {
        expect(code(() => tasks.create(conn, { title: '   ' }, ADMIN))).toBe('note_required');
        expect(code(() => tasks.create(conn, { title: 'a'.repeat(161) }, ADMIN))).toBe('too_long');
        expect(code(() => tasks.create(conn, { title: 'ok', brief: 'b'.repeat(4001) }, ADMIN))).toBe('too_long');
        expect(tasks.create(conn, { title: 'a'.repeat(160), brief: 'b'.repeat(4000) }, ADMIN).title).toHaveLength(160);
    });

    test('project and machine must exist when given', () => {
        expect(code(() => tasks.create(conn, { title: 'x', project_id: 999 }, ADMIN))).toBe('bad_project_id');
        expect(code(() => tasks.create(conn, { title: 'x', machine_id: 999 }, ADMIN))).toBe('bad_machine_id');
    });

    test('a caller name is required', () => {
        expect(code(() => tasks.create(conn, { title: 'x' }, {}))).toBe('no_caller');
    });
});

describe('approve and claim', () => {
    test('only the admin approves, and only a proposal', () => {
        const id = proposed();
        expect(code(() => tasks.approve(conn, id, BUILDER))).toBe('not_admin');
        expect(tasks.approve(conn, id, ADMIN, { now: T1 }).status).toBe('open');
        expect(code(() => tasks.approve(conn, id, ADMIN))).toBe('bad_state');
        expect(tasks.get(conn, id).log.map((l) => l.status)).toEqual(['proposed', 'open']);
    });

    test('a proposal cannot be claimed before approval', () => {
        const id = proposed();
        expect(code(() => tasks.claim(conn, id, BUILDER))).toBe('not_claimable');
    });

    test('claim moves open to claimed and records the claimer', () => {
        const id = opened();
        const t = tasks.claim(conn, id, BUILDER, { now: T1 });
        expect(t).toMatchObject({ status: 'claimed', claimed_by: 'builder', claimed_at: T1, updated_at: T1 });
        expect(code(() => tasks.claim(conn, id, OTHER))).toBe('not_claimable');
    });

    test('a task assigned to someone else cannot be claimed by another agent', () => {
        const id = opened({ assignee: 'scout' });
        expect(code(() => tasks.claim(conn, id, BUILDER))).toBe('not_assignee');
        expect(tasks.claim(conn, id, OTHER).claimed_by).toBe('scout');
    });

    test('claim is atomic: of two claims only one wins', () => {
        const id = opened();
        expect(tasks.claim(conn, id, BUILDER).status).toBe('claimed');
        expect(code(() => tasks.claim(conn, id, OTHER))).toBe('not_claimable');
        expect(tasks.get(conn, id).claimed_by).toBe('builder');
    });

    test('claim of a missing task is not_found', () => {
        expect(code(() => tasks.claim(conn, 4242, BUILDER))).toBe('not_found');
    });
});

describe('notes, block, resume, done', () => {
    test('the claimer notes, blocks with a note, resumes, then finishes with a note', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER, { now: T0 });
        tasks.addNote(conn, id, 'Started on the index.', BUILDER, { now: T1 });
        const blocked = tasks.block(conn, id, 'Need the notes folder mounted.', BUILDER, { now: T1 });
        expect(blocked.status).toBe('blocked');
        expect(tasks.claim(conn, id, BUILDER, { now: T1 }).status).toBe('claimed');
        const finished = tasks.done(conn, id, { text: 'Index built.', result_branch: 'agent/index', result_commit: 'abc1234' }, BUILDER, { now: T1 });
        expect(finished).toMatchObject({ status: 'done', result_branch: 'agent/index', result_commit: 'abc1234' });
        expect(finished.log.map((l) => [l.actor, l.status])).toEqual([
            ['admin', 'open'], ['builder', 'claimed'], ['builder', 'claimed'], ['builder', 'blocked'], ['builder', 'claimed'], ['builder', 'done'],
        ]);
    });

    test('block and done need a note', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER);
        expect(code(() => tasks.block(conn, id, '  ', BUILDER))).toBe('note_required');
        expect(code(() => tasks.done(conn, id, { text: '' }, BUILDER))).toBe('note_required');
        expect(status(id)).toBe('claimed');
    });

    test('only the claimer (or admin) may note, block, finish or release', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER);
        expect(code(() => tasks.addNote(conn, id, 'hi', OTHER))).toBe('not_claimer');
        expect(code(() => tasks.block(conn, id, 'hi', OTHER))).toBe('not_claimer');
        expect(code(() => tasks.done(conn, id, { text: 'hi' }, OTHER))).toBe('not_claimer');
        expect(code(() => tasks.release(conn, id, null, OTHER))).toBe('not_claimer');
        expect(tasks.block(conn, id, 'Admin stops it.', ADMIN).status).toBe('blocked');
    });

    test('blocked can only be resumed by its claimer', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER);
        tasks.block(conn, id, 'Waiting.', BUILDER);
        expect(code(() => tasks.claim(conn, id, OTHER))).toBe('not_claimable');
    });

    test('done needs the task to be claimed; a done task takes no notes', () => {
        const id = opened();
        expect(code(() => tasks.done(conn, id, { text: 'x' }, ADMIN))).toBe('bad_state');
        tasks.claim(conn, id, BUILDER);
        tasks.done(conn, id, { text: 'Finished.' }, BUILDER);
        expect(code(() => tasks.addNote(conn, id, 'late', BUILDER))).toBe('bad_state');
    });

    test('result fields are optional and length-limited', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER);
        const t = tasks.done(conn, id, { text: 'Done.' }, BUILDER);
        expect(t).toMatchObject({ result_branch: null, result_commit: null });
        const id2 = opened();
        tasks.claim(conn, id2, BUILDER);
        expect(code(() => tasks.done(conn, id2, { text: 'x', result_branch: 'b'.repeat(201) }, BUILDER))).toBe('too_long');
    });

    test('a note on a task updates it and keeps the status', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER, { now: T0 });
        const t = tasks.addNote(conn, id, 'Still going.', BUILDER, { now: T1 });
        expect(t).toMatchObject({ status: 'claimed', updated_at: T1 });
        expect(t.log.at(-1)).toEqual({ id: expect.any(Number), at: T1, actor: 'builder', status: 'claimed', text: 'Still going.' });
    });
});

describe('release and cancel', () => {
    test('release returns a claimed or blocked task to open with no claimer', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER);
        tasks.block(conn, id, 'Stuck.', BUILDER);
        const t = tasks.release(conn, id, null, BUILDER, { now: T1 });
        expect(t).toMatchObject({ status: 'open', claimed_by: null, claimed_at: null });
        expect(tasks.claim(conn, id, OTHER).claimed_by).toBe('scout');
    });

    test('only the admin cancels, from any state that is not done', () => {
        const id = proposed();
        expect(code(() => tasks.cancel(conn, id, null, BUILDER))).toBe('not_admin');
        expect(tasks.cancel(conn, id, 'Not needed.', ADMIN).status).toBe('cancelled');
        expect(code(() => tasks.cancel(conn, id, null, ADMIN))).toBe('bad_state');
    });

    test('a done task cannot be cancelled', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER);
        tasks.done(conn, id, { text: 'Done.' }, BUILDER);
        expect(code(() => tasks.cancel(conn, id, null, ADMIN))).toBe('bad_state');
    });

    test('the admin can release and finish a claim that is not theirs', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER);
        expect(tasks.done(conn, id, { text: 'Closed by admin.' }, ADMIN).status).toBe('done');
    });
});

describe('list, filters and stale', () => {
    test('list returns newest first with filters', () => {
        const a = opened({}, T0);
        const b = proposed({}, T0);
        expect(tasks.list(conn, {}, { now: NOW }).map((t) => t.id)).toEqual([b, a]);
        expect(tasks.list(conn, { status: 'proposed' }, { now: NOW }).map((t) => t.id)).toEqual([b]);
        expect(tasks.list(conn, { assignee: 'scout' }, { now: NOW })).toEqual([]);
        expect(tasks.list(conn, { project_id: 1 }, { now: NOW })).toEqual([]);
        expect(code(() => tasks.list(conn, { status: 'nope' }))).toBe('bad_status');
    });

    test('a claim not updated for 3 days is stale; a fresh one is not', () => {
        const old = opened({}, '2026-12-01T10:00:00.000Z');
        const fresh = opened({}, '2026-12-09T10:00:00.000Z');
        tasks.claim(conn, old, BUILDER, { now: '2026-12-01T10:00:00.000Z' });
        tasks.claim(conn, fresh, OTHER, { now: '2026-12-09T10:00:00.000Z' });
        const rows = tasks.list(conn, { status: 'claimed' }, { now: NOW });
        expect(rows.find((t) => t.id === old).stale).toBe(true);
        expect(rows.find((t) => t.id === fresh).stale).toBe(false);
        expect(tasks.list(conn, { stale: true }, { now: NOW }).map((t) => t.id)).toEqual([old]);
        expect(tasks.get(conn, old, { now: NOW }).stale).toBe(true);
    });

    test('stale is only for claimed tasks', () => {
        const id = opened({}, '2026-11-01T10:00:00.000Z');
        expect(tasks.get(conn, id, { now: NOW }).stale).toBe(false);
    });

    test('a note refreshes a claim so it is not stale', () => {
        const id = opened({}, '2026-12-01T10:00:00.000Z');
        tasks.claim(conn, id, BUILDER, { now: '2026-12-01T10:00:00.000Z' });
        tasks.addNote(conn, id, 'Working.', BUILDER, { now: '2026-12-09T10:00:00.000Z' });
        expect(tasks.get(conn, id, { now: NOW }).stale).toBe(false);
    });
});

test('every change adds one log row', () => {
    const id = proposed();
    tasks.approve(conn, id, ADMIN);
    tasks.claim(conn, id, BUILDER);
    tasks.addNote(conn, id, 'n', BUILDER);
    tasks.block(conn, id, 'b', BUILDER);
    tasks.release(conn, id, null, BUILDER);
    expect(tasks.get(conn, id).log.map((l) => l.status)).toEqual(['proposed', 'open', 'claimed', 'claimed', 'blocked', 'open']);
});

describe('handoff: what an agent leaves when it stops', () => {
    const me = { name: 'gemini', admin: false };
    const other = { name: 'claude', admin: false };
    test('the claimer writes it; the next claimer sees it first; a handoff needs a field and a claimed or blocked task', () => {
        const d = conn;
        const t = tasks.create(d, { title: 'Hand this over' }, ADMIN);
        expect(() => tasks.handoff(d, t.id, { done: 'x' }, me)).toThrow(/claimed or blocked|open/);
        tasks.claim(d, t.id, me);
        expect(() => tasks.handoff(d, t.id, {}, me)).toThrow(/at least one/);
        expect(() => tasks.handoff(d, t.id, { done: 'x' }, other)).toThrow();
        const after = tasks.handoff(d, t.id, { done: 'Parser works', left: 'Tests for edge cases', branch: 'agent/parser', watch: 'Line 40 changed\nsee note' }, me);
        expect(after.handoff).toMatchObject({ done: 'Parser works', left: 'Tests for edge cases', branch: 'agent/parser', watch: 'Line 40 changed see note', by: 'gemini' });
        expect(after.status).toBe('claimed');
        expect(tasks.parseHandoff('not a handoff')).toBeNull();
    });
    test('a later handoff replaces the one shown, and the log keeps both', () => {
        const d = conn;
        const t = tasks.create(d, { title: 'Two handoffs' }, ADMIN);
        tasks.claim(d, t.id, me);
        tasks.handoff(d, t.id, { done: 'first' }, me);
        tasks.handoff(d, t.id, { done: 'second' }, me);
        const g = tasks.get(d, t.id);
        expect(g.handoff.done).toBe('second');
        expect(g.log.filter((e) => /^Handoff/.test(e.text || '')).length).toBe(2);
    });
});

describe('edit', () => {
    const NOTE = { note: 'scope changed' };
    test('proposed stays proposed; open goes back to proposed for an agent but not for the admin', () => {
        const p = proposed();
        expect(tasks.edit(conn, p, { title: 'Tidy the logs, fully' }, OTHER)).toMatchObject({ status: 'proposed', edited: ['title'], reverted_to_proposed: false });
        const o = opened();
        const out = tasks.edit(conn, o, { brief: 'New scope', ...NOTE }, BUILDER);
        expect(out).toMatchObject({ status: 'proposed', reverted_to_proposed: true });
        expect(out.log[out.log.length - 1]).toMatchObject({ actor: 'builder', status: 'proposed' });
        expect(out.log[out.log.length - 1].text).toMatch(/Edited: brief \(scope changed\)\. Back to proposed/);
        tasks.approve(conn, o, ADMIN);
        expect(tasks.edit(conn, o, { title: 'Index everything' }, ADMIN)).toMatchObject({ status: 'open', reverted_to_proposed: false });
        expect(tasks.list(conn, { status: 'proposed' }).map((t) => t.id)).toContain(p);
    });

    test('only the claimer edits a claimed task and it keeps its status; terminal states refuse', () => {
        const id = opened();
        tasks.claim(conn, id, BUILDER);
        expect(code(() => tasks.edit(conn, id, { title: 'Hijack' }, OTHER))).toBe('not_claimer');
        expect(tasks.edit(conn, id, { brief: 'Narrower' }, BUILDER)).toMatchObject({ status: 'claimed', reverted_to_proposed: false });
        tasks.block(conn, id, 'waiting on a key', BUILDER);
        expect(tasks.edit(conn, id, { brief: 'Still narrower' }, BUILDER).status).toBe('blocked');
        tasks.release(conn, id, 'giving it back', BUILDER);
        tasks.claim(conn, id, BUILDER);
        tasks.done(conn, id, { text: 'finished' }, BUILDER);
        expect(code(() => tasks.edit(conn, id, { title: 'Late' }, BUILDER))).toBe('bad_state');
        const c = opened();
        tasks.cancel(conn, c, 'no longer needed', ADMIN);
        expect(code(() => tasks.edit(conn, c, { title: 'Late' }, BUILDER))).toBe('bad_state');
    });

    test('needs a field, refuses a blank title and a no-op, and clears with null', () => {
        const id = proposed({ brief: 'Something' });
        expect(code(() => tasks.edit(conn, id, {}, BUILDER))).toBe('nothing_to_edit');
        expect(code(() => tasks.edit(conn, id, { title: '  ' }, BUILDER))).toBe('note_required');
        expect(code(() => tasks.edit(conn, id, { title: 'Tidy the logs' }, BUILDER))).toBe('nothing_changed');
        expect(code(() => tasks.edit(conn, id, { project_id: 9999 }, BUILDER))).toBe('bad_project_id');
        expect(tasks.edit(conn, id, { brief: null }, BUILDER).brief).toBeNull();
    });
});
