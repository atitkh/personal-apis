process.env.HUB_DB_FILE = ':memory:';

// The default Activity feed leaves out successful agent calls (reads). Failed calls stay, the Agent calls
// filter ('agents') shows every call, and the Overleaf auto pull is recorded under the papers filter.
const db = require('../db');
const audit = require('../services/audit');
const { ACTIVITY_TYPES } = require('../routes/admin/api/activity');

const conn = () => db.get();

describe('activity: agent calls filter and the default feed', () => {
    beforeAll(() => {
        audit.record(conn(), 'writer', 'mcp_call', { key: 'writer', tool: 'projects', action: 'list', ok: true }, null);
        audit.record(conn(), 'writer', 'mcp_call', { key: 'writer', tool: 'projects', action: 'edit', ok: false, error: 'bad' }, null);
        audit.record(conn(), 'system', 'papers_overleaf_auto_pull', { slug: 'alpha', state: 'pulled', files: 2 }, null);
    });

    test('the reads filter holds every agent call, successful or not', () => {
        expect(ACTIVITY_TYPES.agents).toEqual(['mcp_call', 'domain_mcp_changed']);
        const rows = audit.recent(conn(), 50, { actions: ACTIVITY_TYPES.agents });
        expect(rows.map((r) => r.detail.ok).sort()).toEqual([false, true]);
    });

    test('the agents filter still lists agent calls', () => {
        const rows = audit.recent(conn(), 50, { actions: ACTIVITY_TYPES.agents });
        expect(rows.filter((r) => r.action === 'mcp_call')).toHaveLength(2);
    });

    test('hiding successful agent calls keeps the failed ones', () => {
        const rows = audit.recent(conn(), 50, { actions: ACTIVITY_TYPES.all, hideOkReads: true });
        const calls = rows.filter((r) => r.action === 'mcp_call');
        expect(calls.map((r) => r.detail.ok)).toEqual([false]);
        expect(rows.some((r) => r.action === 'papers_overleaf_auto_pull')).toBe(true);
    });

    test('without hideOkReads nothing is hidden', () => {
        const rows = audit.recent(conn(), 50);
        expect(rows.filter((r) => r.action === 'mcp_call')).toHaveLength(2);
    });

    test('the Overleaf auto publish and pull rows belong to the papers filter', () => {
        expect(ACTIVITY_TYPES.papers).toEqual(expect.arrayContaining(['papers_overleaf_auto_publish', 'papers_overleaf_auto_pull']));
    });
});
