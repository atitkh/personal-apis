process.env.HUB_DB_FILE = ':memory:';

// Every episode here is invented.
const db = require('../db');
const lifelog = require('../services/lifelog');
const stats = require('../services/stats');

const NOW = new Date('2027-03-31T17:00:00Z');
let conn;
const add = (kind, start, end, detail, place) => lifelog.createEpisode(conn, { kind, title: kind, start_at: start, end_at: end, detail, place }, 't', { now: NOW });
const life = (range = '30') => stats.collect(conn, { range, now: NOW, only: ['life'] }).sections.life;
beforeEach(() => { conn = db.open(':memory:'); });
afterEach(() => conn.close());

test('a work episode covers its stretches, on any clock and past midnight', () => {
    const s = lifelog.spans({ start_at: '2027-03-30T18:00:00Z', end_at: '2027-03-31T06:10:00Z', detail: 'Auto: 5 messages; 3 stretches: 13:00-14:00, 20:30-21:00, 23:50-01:10.' });
    expect(s.map(([a, b]) => [new Date(a).toISOString().slice(11, 16), (b - a) / 60000])).toEqual([['18:00', 60], ['01:30', 30], ['04:50', 80]]);
    expect(lifelog.spans({ start_at: '2027-03-30T18:00:00Z', end_at: '2027-03-30T19:00:00Z', detail: 'by hand' })).toHaveLength(1);
    expect(lifelog.spans({ start_at: '2027-03-30T18:00:00Z', end_at: null })).toEqual([]);
});

test('breaks are not work, and two projects at once count once', () => {
    add('work', '2027-03-30T14:00:00Z', '2027-03-30T22:00:00Z', 'Auto: x; 2 stretches: 09:00-10:00, 16:00-17:00.');
    add('work', '2027-03-30T14:30:00Z', '2027-03-30T15:30:00Z', 'Auto: x; 1 stretch: 09:30-10:30.');
    add('meeting', '2027-03-30T14:00:00Z', '2027-03-30T15:00:00Z');
    const l = life();
    expect(l.count.work).toEqual({ minutes: 150, count: 2, days: 1 });
    expect(l.count.meeting.minutes).toBe(60);
    expect(l.glance.find((d) => d.day === '2027-03-30').minutes).toEqual({ work: 150, meeting: 60 });
    expect(l.heat.flat().reduce((a, b) => a + b)).toBe(150); // the meeting was during the work
    expect(l.heat[1][9]).toBe(60); // Tuesday, 9 at home
    expect(l.previous).toBeNull();
});

test('compares with a whole period before, and adds up places', () => {
    add('drive', '2027-01-20T18:00:00Z', '2027-01-20T19:00:00Z');
    add('drive', '2027-02-20T18:00:00Z', '2027-02-20T20:00:00Z');
    add('stay', '2027-03-20T18:00:00Z', '2027-03-20T20:00:00Z', null, 'Library');
    const l = life();
    expect(l.previous.drive.minutes).toBe(120);
    expect(l.count.drive.minutes).toBe(0);
    expect(l.places).toEqual([{ place: 'Library', minutes: 120 }]);
    expect(life('all').hours.bucket).toBe('month');
});
