process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'location-episodes-test-admin-key-0123456789';

// Visits and trips as lifelog episodes. Every place, position and time in this file is invented.
const db = require('../db');
const lifelog = require('../services/lifelog');
const settings = require('../services/settings');
const episodes = require('../services/locationEpisodes');

const conn = () => db.get();
const DAY = '2026-11-10';
const ms = (t) => Date.parse(`${DAY}T${t}:00Z`);
const NOW = Date.parse('2026-11-12T12:00:00Z');
const STAMP = new Date(NOW).toISOString();

function visit(from, to, placeId = null) {
    return Number(conn().prepare(`INSERT INTO location_visits (start_at, end_at, lat, lon, place_id, how, confidence, created_at, updated_at)
        VALUES (?, ?, 12.345678, -45.678912, ?, 'reports', 0.8, ?, ?)`).run(ms(from), to && ms(to), placeId, STAMP, STAMP).lastInsertRowid);
}
function trip(from, to, fromVisit, toVisit) {
    conn().prepare(`INSERT INTO location_trips (from_visit_id, to_visit_id, start_at, end_at, distance, mode, mode_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, 3218.688, 'drive', 'phone', ?, ?)`).run(fromVisit, toVisit, ms(from), ms(to), STAMP, STAMP);
}
const place = (label) => Number(conn().prepare("INSERT INTO places (label, kind, created_at, updated_at, updated_by) VALUES (?, 'other', ?, ?, 'test')").run(label, STAMP, STAMP).lastInsertRowid);
const nightly = (kind, title, from, to) => lifelog.createEpisode(conn(), {
    kind, title, start_at: new Date(ms(from)).toISOString(), end_at: new Date(ms(to)).toISOString(), source: 'derived', detail: 'Auto: location trail: invented.',
}, 'agent', { now: new Date(NOW) });
const rows = () => conn().prepare('SELECT * FROM lifelog_episodes ORDER BY start_at, id').all();
const mode = (m) => settings.set(conn(), 'lifelog_from_locations', m);
const write = () => episodes.write(conn(), DAY, NOW);

beforeAll(() => {
    const a = visit('15:00', '16:00', place('North Hall'));
    const b = visit('16:20', '17:30', place('Moss Library'));
    trip('16:00', '16:20', a, b);
    visit('18:00', '18:15'); // unnamed and short
    visit('19:00', '19:40'); // unnamed
});

test('the plan: finished stays and trips in the nightly job’s words, with keys that stay', () => {
    const plan = episodes.planFor(conn(), DAY, NOW);
    expect(plan.map((p) => [p.kind, p.title])).toEqual([
        ['stay', 'At North Hall'], ['drive', 'Drive from North Hall to Moss Library'], ['stay', 'At Moss Library'], ['stay', 'At a spot without a name'],
    ]);
    expect(plan[1].detail).toMatch(/^Auto: locations \(trip \d+\)\. 2\.0 miles\.$/);
    expect(episodes.planFor(conn(), DAY, NOW).map((p) => p.key)).toEqual(plan.map((p) => p.key));
    expect(JSON.stringify(plan)).not.toMatch(/12\.34|45\.67/);
});

test('switched off it writes nothing', () => {
    nightly('stay', 'At North Hall', '15:05', '16:00');
    nightly('stay', 'At Cedar Court', '21:00', '22:00');
    nightly('work', 'Working on a thing', '15:00', '16:00');
    mode('off');
    expect(write()).toEqual({ created: 0, changed: 0, cancelled: 0 });
    expect(rows()).toHaveLength(3);
});

test('writing: no double of the nightly one, a second run changes nothing', () => {
    mode('write');
    expect(write()).toEqual({ created: 3, changed: 0, cancelled: 0 });
    expect(write()).toEqual({ created: 0, changed: 0, cancelled: 0 });
    expect(rows()).toHaveLength(6);
});

test('a visit that moved changes its episode, a gone one is cancelled, an edited one is kept', () => {
    const id = (title) => rows().find((r) => r.title === title).id;
    const edited = id('At Moss Library');
    lifelog.updateEpisode(conn(), edited, { title: 'Reading' }, 'admin', { now: new Date(NOW) });
    conn().prepare('UPDATE location_visits SET end_at = end_at + 60000 WHERE start_at IN (?, ?)').run(ms('16:20'), ms('19:00'));
    expect(write()).toEqual({ created: 0, changed: 1, cancelled: 0 });
    conn().prepare('DELETE FROM location_visits WHERE start_at IN (?, ?)').run(ms('16:20'), ms('19:00'));
    expect(write()).toMatchObject({ cancelled: 1 });
    expect(rows().find((r) => r.id === edited)).toMatchObject({ title: 'Reading', status: 'active' });
    expect(rows().find((r) => r.title === 'At a spot without a name').status).toBe('cancelled');
    mode('off');
});

test('what Atit deleted for good is not filed again, and a new detail makes no second one', () => {
    conn().exec('DELETE FROM lifelog_episodes; DELETE FROM location_trips; DELETE FROM location_visits; DELETE FROM location_episodes;');
    mode('write');
    visit('08:00', '10:00', place('Lab'));
    visit('11:00', '12:00', place('Cafe'));
    write();
    const [a, b] = rows();
    lifelog.updateEpisode(conn(), b.id, { detail: 'with Sam' }, 'admin', { now: new Date(NOW) });
    conn().prepare('DELETE FROM lifelog_episodes WHERE id = ?').run(a.id);
    expect(write()).toEqual({ created: 0, changed: 0, cancelled: 0 });
    expect(rows().map((r) => [r.id, r.detail])).toEqual([[b.id, 'with Sam']]);
});

test('a range of centuries asks only for the dates that have something', () => {
    conn().exec('DELETE FROM lifelog_episodes; DELETE FROM location_trips; DELETE FROM location_visits; DELETE FROM location_episodes;');
    mode('write');
    visit('08:00', '10:00', place('Mill'));
    const began = Date.now();
    episodes.workedOut(conn(), Date.UTC(1000, 0, 1), NOW, NOW);
    expect(Date.now() - began).toBeLessThan(2000);
    expect(rows().map((r) => r.title)).toEqual(['At Mill']);
    conn().prepare('DELETE FROM location_visits').run();
    episodes.workedOut(conn(), Date.UTC(1000, 0, 1), NOW, NOW);
    expect(rows().map((r) => r.status)).toEqual(['cancelled']);
});

test('a stay over midnight gives each day its part, also while it goes on', () => {
    conn().exec('DELETE FROM lifelog_episodes; DELETE FROM location_episodes; DELETE FROM location_trips; DELETE FROM location_visits;');
    mode('write');
    const at = (s) => Date.parse(`${s}:00Z`); // local time is six hours behind
    const id = visit('20:00', null, place('Fern Court'));
    const stays = () => rows().filter((r) => r.status === 'active').map((r) => [r.start_at.slice(5, 16), r.end_at.slice(5, 16)]);
    const run = (now) => episodes.workedOut(conn(), ms('20:00'), at(now), at(now));
    conn().prepare("INSERT INTO location_points (source, at, lat, lon, visit) VALUES ('overland', ?, 12.345678, -45.678912, 0)").run(at('2026-11-12T11:50'));
    run('2026-11-12T12:00');
    expect(stays()).toEqual([['11-10T20:00', '11-11T06:00'], ['11-11T06:00', '11-12T06:00']]);
    conn().prepare('UPDATE location_visits SET end_at = ? WHERE id = ?').run(at('2026-11-12T14:00'), id);
    run('2026-11-12T20:00');
    expect(stays()).toEqual([['11-10T20:00', '11-11T06:00'], ['11-11T06:00', '11-12T06:00'], ['11-12T06:00', '11-12T14:00']]);
    conn().prepare('UPDATE location_visits SET end_at = ? WHERE id = ?').run(at('2026-11-12T06:05'), id); // five minutes into the last day
    run('2026-11-12T20:00');
    expect(stays()).toHaveLength(2);
});
