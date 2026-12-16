process.env.HUB_DB_FILE = ':memory:';

// Every vehicle and number in this file is invented.
const db = require('../db');
const vehicles = require('../services/vehicles');

const ME = 'tester';
const NOW = '2026-12-16T18:00:00Z';
let conn;
let car;
beforeEach(() => {
    conn = db.open(':memory:');
    car = vehicles.createVehicle(conn, { name: 'Test car', year: 2018, plate: 'abc 123', vin: 'testvin0001', specs: { oil_weight: '0W-20' } }, ME).id;
});
afterEach(() => conn.close());

const code = (fn) => { try { fn(); } catch (err) { return err.code; } return 'no error'; };
const fill = (date, miles, gallons, extra = {}) => vehicles.addEntry(conn, 'fuel', car, { date, miles, gallons, ...extra }, ME, { now: NOW });
const segments = () => vehicles.summary(conn, car, { now: NOW }).mpg_segments.map((s) => [s.distance, s.gallons, s.mpg]);

test('the VIN stays out unless asked for, and specs merge', () => {
    const v = vehicles.getVehicle(conn, car);
    expect(v.has_vin).toBe(true);
    expect(JSON.stringify(v)).not.toContain('TESTVIN0001');
    expect(JSON.stringify(vehicles.history(conn, car))).not.toContain('TESTVIN0001');
    expect(vehicles.getVehicle(conn, car, { reference: true }).vin).toBe('TESTVIN0001');
    const out = vehicles.updateVehicle(conn, car, { specs: { tire_size: '215/55R17' }, status: 'retired' }, ME);
    expect(out).toMatchObject({ plate: 'ABC 123', specs: { oil_weight: '0W-20', tire_size: '215/55R17' }, status: 'retired', rev: 2 });
    expect(vehicles.listVehicles(conn)).toHaveLength(0);
    expect(vehicles.listVehicles(conn, { status: 'all' })).toHaveLength(1);
    expect(code(() => vehicles.createVehicle(conn, {}, ME))).toBe('name_required');
});

test('MPG runs full to full and counts the partial fills between', () => {
    fill('2026-11-01', 1000, 10);
    expect(segments()).toEqual([]);
    fill('2026-11-05', 1100, 4, { full_tank: false });
    fill('2026-11-10', 1300, 6);
    expect(segments()).toEqual([[300, 10, 30]]);
});

test('a missed fill drops the running stretch; a full one starts the next', () => {
    fill('2026-11-01', 1000, 10);
    fill('2026-11-10', 1600, 8, { missed_previous: true });
    expect(segments()).toEqual([]);
    fill('2026-11-20', 1840, 8);
    expect(segments()).toEqual([[240, 8, 30]]);
    fill('2026-11-22', 1900, 3, { full_tank: false, missed_previous: true });
    fill('2026-11-25', 2100, 7);
    expect(segments()).toEqual([[240, 8, 30]]);
});

test('backdated and odd mileage is stored with a warning; the current odometer is the highest', () => {
    fill('2026-11-10', 1300, 6);
    expect(fill('2026-11-01', 1000, 10).warnings).toBeUndefined();
    expect(fill('2026-11-05', 1500, 5).warnings[0]).toContain('does not fit 1300');
    expect(vehicles.getVehicle(conn, car).odometer).toBe(1500);
    const wrong = vehicles.listEntries(conn, 'fuel', car).find((f) => f.miles === 1500);
    vehicles.deleteEntry(conn, 'fuel', wrong.id, ME);
    expect(vehicles.getVehicle(conn, car).odometer).toBe(1300);
    expect(code(() => vehicles.deleteEntry(conn, 'fuel', wrong.id, ME))).toBe('not_found');
});

test('prices fill each other in, edits recompute, and bad input is refused', () => {
    const f = fill('2026-11-01', 1000, 10, { unit_price: 2.5 });
    expect(f.total).toBe(25);
    expect(vehicles.updateEntry(conn, 'fuel', f.id, { gallons: 12 }, ME, { now: NOW }).total).toBe(30);
    expect(vehicles.updateEntry(conn, 'fuel', f.id, { total: 36 }, ME, { now: NOW }).unit_price).toBe(3);
    expect(code(() => fill('2027-01-01', 1100, 5))).toBe('bad_date');
    expect(code(() => fill('2026-11-02', 1100, 0))).toBe('bad_number');
    expect(code(() => vehicles.addEntry(conn, 'service', car, { category: 'nonsense' }, ME))).toBe('bad_category');
    expect(code(() => vehicles.addEntry(conn, 'odometer', car, {}, ME))).toBe('bad_number');
    expect(code(() => vehicles.addEntry(conn, 'fuel', 999, { miles: 1, gallons: 1 }, ME))).toBe('not_found');
});

test('summary adds up spend and costs, and upcoming uses the latest record of a category', () => {
    fill('2026-11-01', 1000, 10, { total: 30 });
    fill('2026-11-10', 1300, 10, { total: 33 });
    vehicles.addEntry(conn, 'service', car, { date: '2026-10-01', miles: 900, category: 'oil', cost: 40, next_due_miles: 1100 }, ME, { now: NOW });
    vehicles.addEntry(conn, 'service', car, { date: '2026-11-12', miles: 1350, category: 'oil', cost: 45, next_due_miles: 6350, next_due_date: '2027-01-15' }, ME, { now: NOW });
    vehicles.addEntry(conn, 'odometer', car, { date: '2026-12-01', miles: 1900 }, ME, { now: NOW });
    const s = vehicles.summary(conn, car, { now: NOW });
    expect(s).toMatchObject({ odometer: 1900, miles_tracked: 1000, mpg: 30, fuel_cost_per_mile: 0.11, spend: { fuel: 63, service: 85, total: 148 }, cost_per_mile: 0.148 });
    expect(s.by_month).toEqual([{ month: '2026-10', fuel: 0, service: 40 }, { month: '2026-11', fuel: 63, service: 45 }]);
    expect(s.upcoming).toEqual([expect.objectContaining({ category: 'oil', miles_left: 4450, days_left: 30 })]);
});
