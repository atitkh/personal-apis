// Wardrobe photos: one WebP file per stored picture, in `wardrobe/photos` next to the database file, inside 800x800 (the alpha
// channel is kept). Naming, safe writing, cleanup and backup copying are services/assetStore.js.
const audit = require('./audit');
const { HubError } = require('./errors');
const { createStore, toWebp } = require('./assetStore');

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_SIDE = 800;

const bad = (status, code, message) => new HubError(status, code, message);
const files = createStore({
    folder: ['wardrobe', 'photos'], mirror: 'wardrobe-photos', ext: 'webp', what: 'Wardrobe photos',
    // The same file can serve several items.
    inUse: (conn, name) => Boolean(conn.prepare('SELECT 1 FROM wardrobe_items WHERE photo = ? LIMIT 1').get(name)),
});
const { dropIfUnused, pathFor, mirrorTo, dir: photoDir } = files;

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
    files.folderOf(conn);
    const id = Number(itemId);
    const row = Number.isInteger(id) ? conn.prepare('SELECT id FROM wardrobe_items WHERE id = ?').get(id) : null;
    if (!row) throw bad(404, 'not_found', `There is no wardrobe item ${String(itemId).slice(0, 20)}.`);

    let out;
    try {
        out = await toWebp(buffer, MAX_SIDE);
    } catch (err) {
        throw bad(400, 'bad_image', 'The photo must be a PNG, JPEG or WebP image.');
    }

    const name = files.put(conn, out);
    const before = conn.prepare('SELECT photo FROM wardrobe_items WHERE id = ?').get(row.id).photo;
    conn.prepare('UPDATE wardrobe_items SET photo = ?, updated_at = ? WHERE id = ?').run(name, new Date().toISOString(), row.id);
    audit.record(conn, actor || 'system', 'wardrobe_photo_stored', { item_id: row.id, name });
    dropIfUnused(conn, before);
    return { name, bytes: out.length };
}

module.exports = { folder: files.folderOf, photoDir, store, removePhoto, dropIfUnused, pathFor, mirrorTo, MAX_BYTES, MAX_SIDE };
