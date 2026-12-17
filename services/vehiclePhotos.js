// Vehicle photos: one WebP file per picture, in `vehicles/photos` next to the database file. The same rules as the
// wardrobe photos (services/wardrobePhotos.js): named by content hash, path checked by name shape, mirrored into the
// backup folder with the same guards against wiping it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const audit = require('./audit');
const { HubError } = require('./errors');

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_SIDE = 1600;
const QUALITY = 85;
const FOLDER = ['vehicles', 'photos'];
const MIRROR_FOLDER = 'vehicle-photos';
const NAME = /^[a-f0-9]{16}\.webp$/;

const bad = (status, code, message) => new HubError(status, code, message);

function inMemory(conn) {
    return !conn || conn.memory || !conn.name || conn.name === ':memory:';
}

// The photo folder for this database. Does not create it.
function folderOf(conn) {
    if (inMemory(conn)) throw new Error('Vehicle photos need a database file; an in-memory database has no folder for them.');
    return path.join(path.dirname(conn.name), ...FOLDER);
}

// The photo folder for this database, created on demand.
function photoDir(conn) {
    const dir = folderOf(conn);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

// Writes through a temp file and a rename, so a reader never sees half a file.
function writeAtomic(file, data) {
    const tmp = `${file}.${process.pid}.tmp`;
    try {
        fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, file);
    } catch (err) {
        try { fs.unlinkSync(tmp); } catch (e) { /* nothing to clean */ }
        throw err;
    }
}

// Deletes a photo file when no vehicle points at it any more.
function dropIfUnused(conn, name) {
    if (typeof name !== 'string' || !NAME.test(name)) return false;
    if (conn.prepare('SELECT 1 FROM vehicles WHERE photo = ? LIMIT 1').get(name)) return false;
    try { fs.unlinkSync(path.join(folderOf(conn), name)); return true; } catch (e) { return false; }
}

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
    folderOf(conn);
    needVehicle(conn, vehicleId);
    let out;
    try {
        const meta = await sharp(buffer).metadata();
        if (!meta || !['png', 'jpeg', 'webp'].includes(meta.format)) throw new Error('not a picture');
        out = await sharp(buffer).rotate().resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true }).webp({ quality: QUALITY }).toBuffer();
    } catch (err) {
        throw bad(400, 'bad_image', 'That is not a PNG, JPEG or WebP picture.');
    }
    const name = `${crypto.createHash('sha256').update(out).digest('hex').slice(0, 16)}.webp`;
    const file = path.join(photoDir(conn), name);
    if (!fs.existsSync(file)) writeAtomic(file, out);
    // Read the row again: it may have changed while the picture was being processed.
    point(conn, needVehicle(conn, vehicleId), name, actor);
    return { name, bytes: out.length };
}

function pathFor(conn, name) {
    if (typeof name !== 'string' || !NAME.test(name) || inMemory(conn)) return null;
    const file = path.join(folderOf(conn), name);
    return fs.existsSync(file) ? file : null;
}

// Makes destDir/wardrobe-photos match the live photo folder (see BACKUP above). Returns { copied, removed, total }.
function mirrorTo(conn, destDir) {
    if (inMemory(conn)) return { copied: 0, removed: 0, total: 0 };
    const src = folderOf(conn);
    const live = fs.existsSync(src) ? fs.readdirSync(src).filter((f) => NAME.test(f)) : [];
    const dest = path.join(destDir, MIRROR_FOLDER);
    let copied = 0;
    for (const f of live) {
        const to = path.join(dest, f);
        if (fs.existsSync(to)) continue;
        fs.mkdirSync(dest, { recursive: true });
        writeAtomic(to, fs.readFileSync(path.join(src, f)));
        copied += 1;
    }
    const kept = new Set(live);
    const extra = fs.existsSync(dest) ? fs.readdirSync(dest).filter((f) => NAME.test(f) && !kept.has(f)) : [];
    const backed = extra.length + live.length; // photos in the backup folder after copying
    if (extra.length && live.length === 0) {
        throw new Error(`The photo folder is empty or missing, so the ${extra.length} backed-up photos were left alone.`);
    }
    if (extra.length > 5 && extra.length > backed / 2) {
        throw new Error(`Refusing to remove ${extra.length} of ${backed} backed-up photos at once; check the photo folder.`);
    }
    for (const f of extra) fs.unlinkSync(path.join(dest, f));
    return { copied, removed: extra.length, total: live.length };
}

module.exports = { photoDir, store, removePhoto, dropIfUnused, pathFor, mirrorTo, MAX_BYTES, MAX_SIDE };
