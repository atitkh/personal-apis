'use strict';
const db = require('../db');
const hooks = require('../services/briefingHooks');
const ol = require('../services/papersOverleaf');
const auto = require('../services/papersOverleafAuto');

describe('papers briefing: Overleaf items', () => {
    let conn;
    const now = new Date('2026-12-04T12:00:00Z');
    const add = (slug, overleaf) => conn.prepare('INSERT INTO papers (slug, title, status, overleaf, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)').run(slug, `Paper ${slug}`, 'drafting', overleaf, 'x', 'x', 't');
    const setState = (slug, patch) => conn.prepare('INSERT OR REPLACE INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?)').run(`papers.overleaf.${slug}`, JSON.stringify(patch), 'x');
    const items = () => hooks.papers(conn, { now }).attention;
    beforeEach(() => { conn = db.open(':memory:'); auto.resetForTests(); });
    afterEach(() => conn.close());

    test('conflict item has a stable id, survives another branch, clears when resolved', () => {
        add('a', JSON.stringify({ type: 'overleaf', project_id: 'p1' }));
        setState('a', { conflicts: [{ branch: 'proposal/a/20261204-1', files: ['paper/x.tex'] }] });
        let out = items();
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ id: 'papers:a:conflict-20261204-1', severity: 'attention', ref: { domain: 'papers', id: 'a' } });
        expect(out[0].text).toContain('paper/x.tex');
        setState('a', { conflicts: [{ branch: 'proposal/a/20261204-2', branches: ['proposal/a/20261204-1', 'proposal/a/20261204-2'], files: ['paper/x.tex', 'paper/y.tex'] }] });
        out = items();
        expect(out).toHaveLength(1);
        expect(out[0].id).toBe('papers:a:conflict-20261204-1');
        setState('a', { conflicts: [] });
        expect(items()).toHaveLength(0);
    });

    test('paused pull gives sync-paused without error text; no link gives nothing', () => {
        add('a', JSON.stringify({ type: 'overleaf', project_id: 'p1' }));
        add('b', null);
        setState('b', { conflicts: [{ branch: 'proposal/b/1', files: ['f'] }] });
        for (let i = 0; i < auto.MAX_ERRORS; i++) auto.record('a', { state: 'error', error: 'secret detail' });
        const out = items();
        expect(out.map((i) => i.id)).toEqual(['papers:a:sync-paused']);
        expect(out[0].text).not.toContain('secret');
        auto.resume('a');
        expect(items()).toHaveLength(0);
    });
});
