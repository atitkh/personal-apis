process.env.HUB_DB_FILE = ':memory:';

// Invented car and numbers.
const request = require('supertest');
const db = require('../db');
const app = require('../app');

const H = { 'X-Requested-With': 'hub-admin' };
const KEY = 'v'.repeat(40);
process.env.ADMIN_KEY = KEY;
let agent;
beforeAll(async () => {
    agent = request.agent(app);
    await agent.post('/admin/api/login').set(H).send({ key: KEY }).expect(200);
});

test('create a car, log to it, read it back, fix and remove an entry; the VIN and values stay out of the audit', async () => {
    await request(app).get('/admin/api/vehicles').expect(401);
    const car = (await agent.post('/admin/api/vehicles').set(H).send({ name: 'Test car', plate: 'zz 1', vin: 'secretvin99' }).expect(201)).body;
    expect(JSON.stringify(car)).not.toContain('SECRETVIN99');
    const fill = (await agent.post(`/admin/api/vehicles/${car.id}/fuel`).set(H).send({ date: '2026-01-02', miles: 100, gallons: 5, total: 15 }).expect(201)).body;
    await agent.post(`/admin/api/vehicles/${car.id}/nonsense`).set(H).send({}).expect(400);
    await agent.patch(`/admin/api/vehicles/log/fuel/${fill.id}`).set(H).send({ miles: 120 }).expect(200);
    const got = (await agent.get(`/admin/api/vehicles/${car.id}`).expect(200)).body;
    expect(got).toMatchObject({ odometer: 120, has_vin: true, summary: { spend: { fuel: 15 } } });
    expect((await agent.get(`/admin/api/vehicles/${car.id}?reference=1`).expect(200)).body.vin).toBe('SECRETVIN99');
    expect((await agent.get(`/admin/api/vehicles/${car.id}/fuel`).expect(200)).body.entries).toHaveLength(1);
    expect((await agent.get('/admin/api/vehicles').expect(200)).body.vehicles[0]).toMatchObject({ id: car.id, spend: 15, upcoming: [] });
    await agent.delete(`/admin/api/vehicles/log/fuel/${fill.id}`).set(H).expect(200);
    const log = JSON.stringify(db.get().prepare("SELECT * FROM audit_log WHERE action LIKE 'vehicle%'").all());
    expect(log).toContain('vehicle_log_deleted');
    for (const secret of ['SECRETVIN99', 'Test car', 'ZZ 1']) expect(log).not.toContain(secret);
});

test('photo needs a session and a real picture', async () => {
    const car = (await agent.post('/admin/api/vehicles').set(H).send({ name: 'Photo car' }).expect(201)).body;
    await request(app).get(`/admin/api/vehicles/${car.id}/photo`).expect(401);
    await request(app).put(`/admin/api/vehicles/${car.id}/photo`).set(H).set('Content-Type', 'image/png').send(Buffer.from('x')).expect(401);
    await agent.get(`/admin/api/vehicles/${car.id}/photo`).expect(404);
});
