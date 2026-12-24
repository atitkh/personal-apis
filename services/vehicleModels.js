// Vehicle 3D models: one binary glTF (.glb) per vehicle, in `vehicles/models` next to the database file, with an optional
// credit line shown with it. Naming, safe writing, cleanup and backup copying are services/assetStore.js.
const audit = require('./audit');
const { HubError } = require('./errors');
const { createStore } = require('./assetStore');
const { needVehicle } = require('./vehiclePhotos');

const MAX_BYTES = 25 * 1024 * 1024;
const CREDIT_MAX = 300;

const bad = (status, code, message) => new HubError(status, code, message);
const files = createStore({
    folder: ['vehicles', 'models'], mirror: 'vehicle-models', ext: 'glb', what: 'Vehicle models',
    inUse: (conn, name) => Boolean(conn.prepare('SELECT 1 FROM vehicles WHERE model_file = ? LIMIT 1').get(name)),
});

// A whole, self-contained GLB: right header and length, a JSON chunk, and nothing fetched from anywhere else.
function checkGlb(buffer) {
    const no = (why) => bad(400, 'bad_model', `That is not a usable .glb model: ${why}.`);
    if (buffer.length < 20 || buffer.toString('latin1', 0, 4) !== 'glTF') throw no('it is not a binary glTF file');
    if (buffer.readUInt32LE(4) !== 2) throw no('only glTF 2.0 is supported');
    if (buffer.readUInt32LE(8) !== buffer.length) throw no('the file is cut short or has extra bytes');
    const len = buffer.readUInt32LE(12);
    if (buffer.readUInt32LE(16) !== 0x4e4f534a || 20 + len > buffer.length) throw no('it has no scene description');
    let gltf;
    try { gltf = JSON.parse(buffer.toString('utf8', 20, 20 + len)); } catch (e) { throw no('its scene description is not readable'); }
    const outside = [...(gltf.buffers || []), ...(gltf.images || [])].some((x) => x && typeof x.uri === 'string' && !x.uri.startsWith('data:'));
    if (outside) throw no('it points at files outside itself');
    if (!Array.isArray(gltf.meshes) || !gltf.meshes.length) throw no('it has no 3D shapes in it');
}

const cleanCredit = (v) => (typeof v === 'string' ? v.replace(/[\0-\x1f\x7f]+/g, ' ').trim().slice(0, CREDIT_MAX) : '') || null;

// Points the vehicle at a model (or none) without touching updated_at, so waiting suggestions stay valid.
function point(conn, vehicleId, name, credit, actor) {
    const before = conn.prepare('SELECT model_file FROM vehicles WHERE id = ?').get(vehicleId).model_file;
    conn.prepare('UPDATE vehicles SET model_file = ?, model_credit = ? WHERE id = ?').run(name, credit, vehicleId);
    audit.record(conn, actor || 'system', name ? 'vehicle_model_stored' : 'vehicle_model_removed', { vehicle_id: vehicleId });
    if (before && before !== name) files.dropIfUnused(conn, before);
}

function store(conn, vehicleId, buffer, actor, credit) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw bad(400, 'bad_model', 'Send a .glb file.');
    if (buffer.length > MAX_BYTES) throw bad(413, 'too_large', 'The model is larger than 25 MB.');
    files.folderOf(conn);
    const { id } = needVehicle(conn, vehicleId);
    checkGlb(buffer);
    const name = files.put(conn, buffer);
    point(conn, id, name, cleanCredit(credit), actor);
    return { name, bytes: buffer.length };
}

function removeModel(conn, vehicleId, actor) {
    const { id } = needVehicle(conn, vehicleId);
    if (!conn.prepare('SELECT model_file FROM vehicles WHERE id = ?').get(id).model_file) return { removed: false };
    point(conn, id, null, null, actor);
    return { removed: true };
}

module.exports = { folder: files.folderOf, store, removeModel, checkGlb, pathFor: files.pathFor, mirrorTo: files.mirrorTo, MAX_BYTES };
