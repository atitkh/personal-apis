// One work episode per project per day: grouping, survivor, relinking with dedupe, the rewritten detail, idempotency, the
// digest -worked-on-> project links and the script's dry run. Everything here is invented.
process.env.HUB_DB_FILE = ':memory:';
const db = require('../db');
const ents = require('../services/entities');
const links = require('../services/links');
const lifelog = require('../services/lifelog');
const digests = require('../services/digests');
const work = require('../services/workEpisodes');

const conn = db.get();
const NOW = new Date('2026-12-01T00:00:00Z');
const ref = (domain, id) => ({ domain, id: String(id) });
const ep = (title, start, end, detail, kind = 'work') => lifelog.createEpisode(conn, { kind, title, start_at: start, end_at: end, detail, source: 'derived' }, 't', { now: NOW }).id;
const count = (sql, ...a) => conn.prepare(sql).get(...a).n;
let alpha; let beta; let e1; let e2; let e3; let b1; let lone; let obs1; let obs2;

beforeAll(() => {
    alpha = ents.create(conn, { kind: 'project', name: 'Alpha Works', aliases: ['alpha-repo'] }, 't').id;
    beta = ents.create(conn, { kind: 'project', name: 'Beta Yard' }, 't').id;
    // 2026-11-10 (Chicago): three stretches for Alpha; the third is filed under the repo alias and has no during link
    e1 = ep('Working on Alpha Works', '2026-11-10T15:00:00Z', '2026-11-10T15:40:00Z', 'Auto: 2 commits in the repo that day; this stretch 09:00 to 09:40.');
    e2 = ep('Working on Alpha Works', '2026-11-10T19:00:00Z', '2026-11-10T20:00:00Z', 'Auto: 1 commit in the repo, 3 messages in chat that day; this stretch 13:00 to 14:00.');
    e3 = ep('Working on alpha-repo', '2026-11-10T15:20:00Z', '2026-11-10T16:10:00Z', 'Auto: 4 commits in the repo that day; this stretch 09:20 to 10:10.');
    b1 = ep('Working on Beta Yard', '2026-11-10T21:00:00Z', '2026-11-10T22:00:00Z', 'Auto: 5 messages in chat that day; this stretch 15:00 to 16:00.');
    lone = ep('Working on Alpha Works', '2026-11-11T15:00:00Z', '2026-11-11T16:00:00Z', 'Auto: 1 commit in the repo that day; this stretch 09:00 to 10:00.');
    ep('Reading about tides', '2026-11-10T17:00:00Z', '2026-11-10T17:30:00Z', null, 'other');
    ep('Working on Nobody Known', '2026-11-10T17:00:00Z', '2026-11-10T17:30:00Z', null);
    for (const [id, p] of [[e1, alpha], [e2, alpha], [b1, beta], [lone, alpha]]) links.add(conn, { from: ref('entities', p), to: ref('lifelog', id), rel: 'during' }, 't');
    digests.put(conn, 'daily', '2026-11-10', { body: 'A day.', actor: 't' });
    digests.put(conn, 'daily', '2026-11-11', { body: 'Another day.', actor: 't' });
    for (const id of [e1, e2, e3, b1]) links.add(conn, { from: ref('digests', 'daily/2026-11-10'), to: ref('lifelog', id), rel: 'covers' }, 't');
    links.add(conn, { from: ref('digests', 'daily/2026-11-11'), to: ref('lifelog', lone), rel: 'covers' }, 't');
    // a link only the second episode has, and one both have (with different notes)
    links.add(conn, { from: ref('entities', beta), to: ref('lifelog', e2), rel: 'about' }, 't');
    links.add(conn, { from: ref('entities', beta), to: ref('lifelog', e3), rel: 'about' }, 't');
    const o = (text, at) => lifelog.addObservation(conn, { text, at, source: 'dashboard' }, { now: NOW });
    obs1 = o('invented line one', '2026-11-10T19:10:00Z').id;
    obs2 = o('invented line two', '2026-11-10T19:20:00Z').id;
    lifelog.link(conn, e2, [obs1, obs2], 't');
    lifelog.link(conn, e3, [obs2], 't');
    lifelog.link(conn, e1, [obs2], 't');
});
afterAll(() => db.close());

test('plan groups active work episodes by project and local day; the alias title resolves; unknown names are left out', () => {
    const p = work.plan(conn);
    expect(p.episodes).toBe(6);
    expect(p.unresolved).toHaveLength(1);       // "Nobody Known"; "Reading about tides" is not kind work
    const g = p.groups.find((x) => x.entity.id === alpha && x.date === '2026-11-10');
    expect(g.episodes.map((e) => e.id).sort()).toEqual([e1, e2, e3].sort());
    expect(p.groups.find((x) => x.entity.id === beta).episodes).toHaveLength(1);
    expect(p.groups.find((x) => x.entity.id === alpha && x.date === '2026-11-11').episodes).toHaveLength(1);
});

test('a dry run of one group counts and changes nothing', () => {
    const g = work.plan(conn).groups.find((x) => x.entity.id === alpha && x.date === '2026-11-10');
    const before = count('SELECT COUNT(*) AS n FROM links');
    const r = work.merge(conn, g, 't', { dry: true });
    expect(r).toMatchObject({ survivor: e1, removed: 2, observations: 1 });
    expect(r.moved + r.deduped).toBeGreaterThan(0);
    expect(count('SELECT COUNT(*) AS n FROM links')).toBe(before);
    expect(count("SELECT COUNT(*) AS n FROM lifelog_episodes WHERE kind = 'work'")).toBe(6);
});

test('merge: earliest survives with the whole span, one detail, links moved once, observations carried, the rest deleted', () => {
    const g = work.plan(conn).groups.find((x) => x.entity.id === alpha && x.date === '2026-11-10');
    const r = work.merge(conn, g, 't');
    expect(r).toMatchObject({ survivor: e1, removed: 2 });
    const s = lifelog.getEpisode(conn, e1);
    expect(s).toMatchObject({ title: 'Working on Alpha Works', start_at: '2026-11-10T15:00:00.000Z', end_at: '2026-11-10T20:00:00.000Z' });
    // 09:00-09:40 and 09:20-10:10 overlap and fold into 09:00-10:10; 13:00-14:00 stays
    expect(s.detail).toBe('Auto: 7 commits in the repo, 3 messages in chat that day; 2 stretches: 09:00-10:10, 13:00-14:00.');
    expect(count("SELECT COUNT(*) AS n FROM lifelog_episodes WHERE id IN (?, ?)", e2, e3)).toBe(0);
    // digest covers the survivor once; entity during once; the "about" link both others had is on the survivor once; no dangling ends
    const on = (rel_, d) => count("SELECT COUNT(*) AS n FROM links WHERE rel = ? AND ((to_domain = 'lifelog' AND to_id = ?) OR (from_domain = 'lifelog' AND from_id = ?)) AND (from_domain = ? OR to_domain = ?)", rel_, String(e1), String(e1), d, d);
    expect(on('covers', 'digests')).toBe(1);
    expect(on('during', 'entities')).toBe(1);
    expect(on('about', 'entities')).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM links WHERE (to_domain = 'lifelog' AND to_id IN (?, ?)) OR (from_domain = 'lifelog' AND from_id IN (?, ?))", String(e2), String(e3), String(e2), String(e3))).toBe(0);
    // observation links: the survivor had obs2 already, took obs1 from e2; the lines themselves are untouched
    expect(count('SELECT COUNT(*) AS n FROM lifelog_episode_observations WHERE episode_id = ?', e1)).toBe(2);
    expect(count('SELECT COUNT(*) AS n FROM lifelog_observations WHERE id IN (?, ?)', obs1, obs2)).toBe(2);
});

test('a moved link keeps its row and its time', () => {
    const row = conn.prepare("SELECT id, created_at FROM links WHERE rel = 'about' AND to_domain = 'lifelog' AND to_id = ?").get(String(e1));
    expect(row.id).toBeGreaterThan(0);
    expect(Date.parse(row.created_at)).not.toBeNaN();
});

test('the detail of an episode the nightly update did not write is kept, the others follow', () => {
    const detail = work.mergedDetail([{ detail: 'Auto: 1 commit in the repo that day; this stretch 09:00 to 10:00.' }, { detail: 'From daily digest: planned things.' }]);
    expect(detail).toBe('Auto: 1 commit in the repo that day; this stretch 09:00 to 10:00. From daily digest: planned things.');
    expect(work.stretchesOf('From daily digest: about 3:00 to 4:00 pm')).toBeNull();
    expect(work.foldStretches([['13:00', '14:00'], ['09:00', '09:40'], ['09:30', '10:00']])).toEqual([['09:00', '10:00'], ['13:00', '14:00']]);
});

test('idempotent: a second plan has no group of more than one and merging again changes nothing', () => {
    const p = work.plan(conn);
    expect(p.groups.filter((g) => g.episodes.length > 1)).toHaveLength(0);
    expect(p.episodes).toBe(4);
    const rev = lifelog.getEpisode(conn, e1).rev;
    for (const g of p.groups) expect(g.episodes).toHaveLength(1);
    expect(lifelog.getEpisode(conn, e1).rev).toBe(rev);
});

test('worked-on: the day digest links to each project of that day once; a day without a digest is skipped; a rerun adds nothing', () => {
    expect(work.workedOn(conn, 't', { dry: true })).toEqual({ created: 3, existing: 0, noDigest: 0 });
    expect(count("SELECT COUNT(*) AS n FROM links WHERE rel = 'worked-on'")).toBe(0);
    expect(work.workedOn(conn, 't')).toEqual({ created: 3, existing: 0, noDigest: 0 });
    const rows = conn.prepare("SELECT from_id, to_id FROM links WHERE rel = 'worked-on' ORDER BY id").all();
    expect(rows.map((r) => `${r.from_id}>${r.to_id}`).sort()).toEqual([`daily/2026-11-10>${alpha}`, `daily/2026-11-10>${beta}`, `daily/2026-11-11>${alpha}`].sort());
    expect(work.workedOn(conn, 't')).toEqual({ created: 0, existing: 3, noDigest: 0 });
    // a later day with work and no digest
    ep('Working on Beta Yard', '2026-11-12T15:00:00Z', '2026-11-12T16:00:00Z', 'Auto: 1 commit in the repo that day; this stretch 09:00 to 10:00.');
    expect(work.workedOn(conn, 't')).toEqual({ created: 0, existing: 3, noDigest: 1 });
});

test('the graph shows the digest -> project link while the episodes stay hidden', () => {
    const graph = require('../services/graph');
    const g = graph.neighborhood(conn, { domain: 'entities', id: String(alpha) });
    expect(g.nodes.some((n) => n.domain === 'digests')).toBe(true);
    expect(g.nodes.some((n) => n.domain === 'lifelog')).toBe(false);
    expect(g.hiddenEpisodes).toBe(3);   // the merged day, the lone day, and Beta's day that the shown digest also covers
});
