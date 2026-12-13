// Wardrobe photos: one WebP file per stored picture, in `wardrobe/photos` next to the database file.
//
// NAMES: a file is named by the first 16 hex characters of the SHA-256 of its own bytes. The same picture stored twice is
//   one file. pathFor only accepts that exact name shape, so a request can never point outside the folder.
// SIZE: fits inside 800x800 and is never enlarged. WebP keeps the alpha channel. EXIF rotation is applied first.
// BACKUP: mirrorTo copies the files that are missing in the backup folder. It never overwrites and never deletes.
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
    conn.prepare('UPDATE wardrobe_items SET photo = ?, updated_at = ? WHERE id = ?').run(name, new Date().toISOString(), row.id);
    audit.record(conn, actor || 'system', 'wardrobe_photo_stored', { item_id: row.id, name });
    return { name, bytes: out.length };
}

// The full path of a stored photo, or null. Only exact names of existing files; a memory database has none.
function pathFor(conn, name) {
    if (typeof name !== 'string' || !NAME.test(name) || inMemory(conn)) return null;
    const file = path.join(folderOf(conn), name);
    return fs.existsSync(file) ? file : null;
}

// Copies the photos missing from destDir/wardrobe-photos. Existing files are left alone, nothing is deleted.
function mirrorTo(conn, destDir) {
    if (inMemory(conn)) return { copied: 0, total: 0 };
    const src = folderOf(conn);
    if (!fs.existsSync(src)) return { copied: 0, total: 0 };
    const files = fs.readdirSync(src).filter((f) => NAME.test(f));
    const dest = path.join(destDir, MIRROR_FOLDER);
    let copied = 0;
    for (const f of files) {
        const to = path.join(dest, f);
        if (fs.existsSync(to)) continue;
        fs.mkdirSync(dest, { recursive: true });
        writeAtomic(to, fs.readFileSync(path.join(src, f)));
        copied += 1;
    }
    return { copied, total: files.length };
}

module.exports = { photoDir, store, pathFor, mirrorTo, MAX_BYTES, MAX_SIDE };
