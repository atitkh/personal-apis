// Vehicle photos: one WebP file per picture, in `vehicles/photos` next to the database file, inside 1600x1600. Naming, safe
// writing, cleanup and backup copying are services/assetStore.js.
const audit = require('./audit');
const { HubError } = require('./errors');
const { createStore, toWebp } = require('./assetStore');

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_SIDE = 1600;

const bad = (status, code, message) => new HubError(status, code, message);
const files = createStore({
    folder: ['vehicles', 'photos'], mirror: 'vehicle-photos', ext: 'webp', what: 'Vehicle photos',
    inUse: (conn, name) => Boolean(conn.prepare('SELECT 1 FROM vehicles WHERE photo = ? LIMIT 1').get(name)),
});
const { dropIfUnused, pathFor, mirrorTo, dir: photoDir } = files;

const needVehicle = (conn, vehicleId) => {
    const id = Number(vehicleId);
    const row = Number.isInteger(id) ? conn.prepare('SELECT id, photo FROM vehicles WHERE id = ?').get(id) : null;
    if (!row) throw bad(404, 'not_found', `There is no vehicle ${String(vehicleId).slice(0, 20)}.`);
    return row;
};

// Points the vehicle at a picture (or none) without touching updated_at, so waiting suggestions stay valid.
function point(conn, row, name, actor) {
    conn.prepare('UPDATE vehicles SET photo = ? WHERE id = ?').run(name, row.id);
    audit.record(conn, actor || 'system', name ? 'vehicle_photo_stored' : 'vehicle_photo_removed', { vehicle_id: row.id });
    if (row.photo && row.photo !== name) dropIfUnused(conn, row.photo);
}

function removePhoto(conn, vehicleId, actor) {
    const row = needVehicle(conn, vehicleId);
    if (!row.photo) return { removed: false };
    point(conn, row, null, actor);
    return { removed: true };
}

// Stores a picture for a vehicle. Resolves to { name, bytes }.
async function store(conn, vehicleId, buffer, actor) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw bad(400, 'bad_image', 'Send an image file.');
    if (buffer.length > MAX_BYTES) throw bad(413, 'too_large', 'The photo is larger than 15 MB.');
    files.folderOf(conn);
    needVehicle(conn, vehicleId);
    let out;
    try {
        out = await toWebp(buffer, MAX_SIDE);
    } catch (err) {
        throw bad(400, 'bad_image', 'That is not a PNG, JPEG or WebP picture.');
    }
    const name = files.put(conn, out);
    // Read the row again: it may have changed while the picture was being processed.
    point(conn, needVehicle(conn, vehicleId), name, actor);
    return { name, bytes: out.length };
}

module.exports = { folder: files.folderOf, photoDir, store, removePhoto, dropIfUnused, pathFor, mirrorTo, needVehicle, MAX_BYTES, MAX_SIDE };
