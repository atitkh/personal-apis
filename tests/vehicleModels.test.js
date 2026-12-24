// Vehicle 3D models: only a whole self-contained GLB is kept, stored by content hash, and served back to the dashboard.
process.env.HUB_DB_FILE = ':memory:';

const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../db');
const models = require('../services/vehicleModels');
const vehicles = require('../services/vehicles');

// The smallest GLB that passes: header plus one JSON chunk (padded to 4 bytes).
function glb(json = { asset: { version: '2.0' }, meshes: [{ primitives: [] }] }) {
    let body = Buffer.from(JSON.stringify(json));
    body = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4, 0x20)]);
    const head = Buffer.alloc(20);
    head.write('glTF', 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + body.length, 8);
    head.writeUInt32LE(body.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
    return Buffer.concat([head, body]);
}
const code = (fn) => { try { fn(); return 'ok'; } catch (e) { return e.code; } };

let dir; let conn; let id;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmodel-'));
    conn = db.open(path.join(dir, 'hub.db'));
    id = vehicles.createVehicle(conn, { name: 'Test car', model: 'Keeps its name' }, 'test').id;
});
afterEach(() => { conn.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('stores a model with its credit, replaces it, mirrors it and removes it', () => {
    const first = models.store(conn, id, glb(), 'test', 'Somebody,\nCC BY 4.0');
    expect(first.name).toMatch(/^[a-f0-9]{16}\.glb$/);
    expect(vehicles.getVehicle(conn, id)).toMatchObject({ model_file: first.name, model_credit: 'Somebody, CC BY 4.0', model: 'Keeps its name' });
    expect(fs.existsSync(models.pathFor(conn, first.name))).toBe(true);
    const next = models.store(conn, id, glb({ asset: { version: '2.0' }, meshes: [{ primitives: [] }, { primitives: [] }] }), 'test');
    expect(models.pathFor(conn, first.name)).toBeNull();
    const backup = path.join(dir, 'backup');
    expect(models.mirrorTo(conn, backup)).toMatchObject({ copied: 1, total: 1 });
    expect(fs.existsSync(path.join(backup, 'vehicle-models', next.name))).toBe(true);
    expect(models.removeModel(conn, id, 'test')).toEqual({ removed: true });
    expect(vehicles.getVehicle(conn, id)).toMatchObject({ model_file: null, model_credit: null });
    expect(models.pathFor(conn, next.name)).toBeNull();
});

test('refuses anything that is not a self-contained GLB, and never serves another path', () => {
    expect(code(() => models.store(conn, id, Buffer.from('not a model at all, just text'), 'test'))).toBe('bad_model');
    expect(code(() => models.store(conn, id, glb().subarray(0, 30), 'test'))).toBe('bad_model');
    expect(code(() => models.store(conn, id, glb({ meshes: [{}], images: [{ uri: 'https://example.test/x.png' }] }), 'test'))).toBe('bad_model');
    expect(code(() => models.store(conn, id, glb({ asset: {} }), 'test'))).toBe('bad_model');
    expect(code(() => models.store(conn, 999, glb(), 'test'))).toBe('not_found');
    expect(models.pathFor(conn, '../../hub.db')).toBeNull();
    expect(vehicles.getVehicle(conn, id).model_file).toBeNull();
});
