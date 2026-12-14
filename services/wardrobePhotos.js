// Wardrobe photos: one WebP file per stored picture, in `wardrobe/photos` next to the database file.
//
// NAMES: a file is named by the first 16 hex characters of the SHA-256 of its own bytes. The same picture stored twice is
//   one file. pathFor only accepts that exact name shape, so a request can never point outside the folder.
// SIZE: fits inside 800x800 and is never enlarged. WebP keeps the alpha channel. EXIF rotation is applied first.
// BACKUP: mirrorTo makes the backup folder match the live one: files that are missing are copied (never overwritten), and backed-up
//   files that no longer exist in the hub are removed. Two safeguards: nothing is removed when the live folder is missing or empty,
//   and a run that would remove more than half of the backed-up photos (and more than 5) removes nothing and fails loudly.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const audit = require('./audit');
const { HubError } = require('./errors');

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_SIDE = 800;
const QUALITY = 85;
const FOLDER = ['wardrobe', 'photos'];
const MIRROR_FOLDER = 'wardrobe-photos';
const NAME = /^[a-f0-9]{16}\.webp$/;

const bad = (status, code, message) => new HubError(status, code, message);

function inMemory(conn) {
    return !conn || conn.memory || !conn.name || conn.name === ':memory:';
}

// The photo folder for this database. Does not create it.
function folderOf(conn) {
    if (inMemory(conn)) throw new Error('Wardrobe photos need a database file; an in-memory database has no folder for them.');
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

// Deletes a photo file when no item points at it any more (the same file can serve several items).
function dropIfUnused(conn, name) {
    if (typeof name !== 'string' || !NAME.test(name)) return false;
    if (conn.prepare('SELECT 1 FROM wardrobe_items WHERE photo = ? LIMIT 1').get(name)) return false;
    try { fs.unlinkSync(path.join(folderOf(conn), name)); return true; } catch (e) { return false; }
}

// Takes the photo off an item and deletes the file when nothing else uses it.
function removePhoto(conn, itemId, actor) {
    const id = Number(itemId);
    const row = Number.isInteger(id) ? conn.prepare('SELECT id, photo FROM wardrobe_items WHERE id = ?').get(id) : null;
    if (!row) throw bad(404, 'not_found', `There is no wardrobe item ${String(itemId).slice(0, 20)}.`);
    if (!row.photo) return { removed: false };
    conn.prepare('UPDATE wardrobe_items SET photo = NULL, updated_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
    audit.record(conn, actor || 'system', 'wardrobe_photo_removed', { item_id: row.id, name: row.photo });
    return { removed: true, file_deleted: dropIfUnused(conn, row.photo) };
}

// Stores a picture for an item and points the item at it. Resolves to { name, bytes }.
async function store(conn, itemId, buffer, actor) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw bad(400, 'bad_image', 'Send an image file.');
    if (buffer.length > MAX_BYTES) throw bad(413, 'too_large', 'The photo is larger than 15 MB.');
    folderOf(conn);
    const id = Number(itemId);
    const row = Number.isInteger(id) ? conn.prepare('SELECT id FROM wardrobe_items WHERE id = ?').get(id) : null;
    if (!row) throw bad(404, 'not_found', `There is no wardrobe item ${String(itemId).slice(0, 20)}.`);

    let out;
    try {
        const meta = await sharp(buffer).metadata();
        if (!meta || !['png', 'jpeg', 'webp'].includes(meta.format)) throw new Error('not a picture');
        out = await sharp(buffer)
            .rotate()
            .resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: QUALITY })
            .toBuffer();
    } catch (err) {
        throw bad(400, 'bad_image', 'The photo must be a PNG, JPEG or WebP image.');
    }

    const name = crypto.createHash('sha256').update(out).digest('hex').slice(0, 16) + '.webp';
    const file = path.join(photoDir(conn), name);
    if (!fs.existsSync(file)) writeAtomic(file, out);
    const before = conn.prepare('SELECT photo FROM wardrobe_items WHERE id = ?').get(row.id).photo;
    conn.prepare('UPDATE wardrobe_items SET photo = ?, updated_at = ? WHERE id = ?').run(name, new Date().toISOString(), row.id);
    audit.record(conn, actor || 'system', 'wardrobe_photo_stored', { item_id: row.id, name });
    dropIfUnused(conn, before);
    return { name, bytes: out.length };
}

// The full path of a stored photo, or null. Only exact names of existing files; a memory database has none.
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
