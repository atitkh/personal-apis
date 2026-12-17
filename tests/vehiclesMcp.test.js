process.env.HUB_DB_FILE = ':memory:';

// Invented car and numbers.
const request = require('supertest');
const db = require('../db');
const app = require('../app');
const apiKeys = require('../services/apiKeys');
const domains = require('../services/domains');
const vehicles = require('../services/vehicles');
const proposals = require('../services/vehicleProposals');

const keys = {};
let car;
let n = 0;
beforeAll(() => {
    const conn = db.get();
    keys.full = apiKeys.create(conn, { name: 'helper', scopes: ['vehicles:read', 'vehicles:agent-write', 'vehicles:agent-propose'] }).key;
    keys.reader = apiKeys.create(conn, { name: 'reader', scopes: ['vehicles:read'] }).key;
    car = vehicles.createVehicle(conn, { name: 'Test car', vin: 'secretvin77' }, 'admin').id;
});

const rpc = (who, method, params) => request(app).post('/hub/mcp').set('Authorization', `Bearer ${keys[who]}`)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: ++n, method, params });
const call = async (args, who = 'full') => (await rpc(who, 'tools/call', { name: 'vehicles', arguments: args }).expect(200)).body.result;
const json = (r) => JSON.parse(r.content[0].text.slice(r.content[0].text.search(/[[{]/)));

test('logging needs write mode; suggestions work without it; the VIN never appears', async () => {
    domains.setMcpMode(db.get(), 'vehicles', 'read');
    expect((await call({ action: 'log_fuel', id: car, miles: 100, gallons: 5 })).isError).toBe(true);
    const asked = await call({ action: 'propose_vehicle_change', id: car, changes: { plate: 'zz 9' }, reason: 'from a photo' });
    expect(asked.isError).toBeFalsy();
    expect(vehicles.getVehicle(db.get(), car).plate).toBeNull();
    expect((await call({ action: 'propose_vehicle_change', id: car, changes: { vin: 'x' } })).isError).toBe(true);

    domains.setMcpMode(db.get(), 'vehicles', 'write');
    const fill = json(await call({ action: 'log_fuel', id: car, date: '2026-01-02', miles: 100, gallons: 5, total: 15 }));
    expect(fill).toMatchObject({ miles: 100, actor: 'helper' });
    expect((await call({ action: 'log_fuel', id: car, date: '2026-01-02', miles: 100, gallons: 5 })).content[0].text).toContain('already logged');
    expect((await call({ action: 'log_fuel', id: car, miles: 100, gallons: 5 }, 'reader')).isError).toBe(true);
    for (const args of [{ action: 'list' }, { action: 'get', id: car }, { action: 'proposals' }, { action: 'logs', id: car, kind: 'fuel' }]) {
        const text = (await call(args)).content[0].text;
        expect(text).not.toContain('SECRETVIN77');
    }
    const log = JSON.stringify(db.get().prepare("SELECT * FROM audit_log WHERE action LIKE 'vehicle%'").all());
    expect(log).toContain('vehicle_fuel_logged');
    expect(log).not.toContain('Test car');
});

test('approving applies the change once; a changed target makes it stale', () => {
    const conn = db.get();
    const [waiting] = proposals.list(conn, { status: 'pending' });
    expect(proposals.approve(conn, waiting.id, 'admin').status).toBe('approved');
    expect(vehicles.getVehicle(conn, car).plate).toBe('ZZ 9');
    expect(() => proposals.approve(conn, waiting.id, 'admin')).toThrow(/already decided/);
    const entry = vehicles.listEntries(conn, 'fuel', car)[0];
    const p = proposals.proposeLogDelete(conn, { kind: 'fuel', entry_id: entry.id }, { name: 'helper' });
    conn.prepare('UPDATE vehicle_fuel SET updated_at = ? WHERE id = ?').run('2030-01-01T00:00:00Z', entry.id);
    expect(proposals.list(conn, { status: 'pending' })[0].stale).toContain('changed');
    expect(() => proposals.approve(conn, p.id, 'admin')).toThrow(/changed/);
    expect(proposals.reject(conn, p.id, 'admin', { note: 'no' }).status).toBe('rejected');
});

test('agents get a one-time link for a photo and can tell whether there is one', async () => {
    domains.setMcpMode(db.get(), 'vehicles', 'write');
    const out = json(await call({ action: 'set_photo', id: car }));
    expect(out.curl).toContain('/hub/upload');
    expect((await call({ action: 'set_photo', id: car }, 'reader')).isError).toBe(true);
    expect((await call({ action: 'view', id: car })).content[0].text).toContain('no photo');
    expect(json(await call({ action: 'get', id: car })).has_photo).toBe(false);
});
