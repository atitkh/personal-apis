// Invented car; the picture is generated here. A temp database file, so the photo folder sits next to it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vehphoto-'));
process.env.HUB_DB_FILE = path.join(dir, 'hub.db');
const db = require('../db');
const vehicles = require('../services/vehicles');
const photos = require('../services/vehiclePhotos');

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test('store, replace and remove keep only the files in use; the backup copy follows', async () => {
    const conn = db.get();
    const car = vehicles.createVehicle(conn, { name: 'Test car' }, 'admin');
    const png = (r) => sharp({ create: { width: 2000, height: 1000, channels: 3, background: { r, g: 90, b: 160 } } }).png().toBuffer();
    const first = await photos.store(conn, car.id, await png(10), 'admin');
    expect(vehicles.getVehicle(conn, car.id)).toMatchObject({ photo: first.name, updated_at: car.updated_at });
    const file = photos.pathFor(conn, first.name);
    expect((await sharp(file).metadata()).width).toBe(1600);
    const second = await photos.store(conn, car.id, await png(200), 'admin');
    expect(fs.existsSync(file)).toBe(false);
    const out = path.join(dir, 'backup');
    expect(photos.mirrorTo(conn, out)).toMatchObject({ copied: 1, total: 1 });
    expect(photos.removePhoto(conn, car.id, 'admin')).toEqual({ removed: true });
    expect(photos.pathFor(conn, second.name)).toBeNull();
    await expect(photos.store(conn, car.id, Buffer.from('not a picture'), 'admin')).rejects.toThrow(/not a PNG/);
});
