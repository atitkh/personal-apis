// The one file store for what the hub keeps next to its database: wardrobe photos, vehicle photos, vehicle 3D models,
//   the public portfolio's media.
// NAMES: a file is named by the first 16 hex characters of the SHA-256 of its own bytes, so the same file stored twice is
//   one file, and pathFor only accepts that exact name shape: a request can never point outside the folder.
// BACKUP: mirrorTo makes the backup folder match the live one: files that are missing are copied (never overwritten), and backed-up
//   files that no longer exist in the hub are removed. Two safeguards: nothing is removed when the live folder is missing or empty,
//   and a run that would remove more than half of the backed-up files (and more than 5) removes nothing and fails loudly.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('./lib/pictures');

const inMemory = (conn) => !conn || conn.memory || !conn.name || conn.name === ':memory:';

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

// Re-encodes a PNG, JPEG or WebP picture as WebP fitting inside maxSide (never enlarged, EXIF rotation applied).
// Throws a plain Error for anything that is not one of those.
async function toWebp(buffer, maxSide, quality = 85) {
    const meta = await sharp(buffer).metadata();
    if (!meta || !['png', 'jpeg', 'webp'].includes(meta.format)) throw new Error('not a picture');
    return sharp(buffer).rotate().resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer();
}

// One kind of file. folder: path parts beside the database; mirror: its folder in the backup target; ext: without the dot, or a
// list of them (put then takes which one);
// inUse(conn, name): whether any record still points at it; what: the word used in messages.
function createStore({ folder, mirror, ext, inUse, what }) {
    const exts = [].concat(ext);
    const NAME = new RegExp(`^[a-f0-9]{16}\\.(?:${exts.join('|')})$`);

    // The live folder for this database. Does not create it.
    function folderOf(conn) {
        if (inMemory(conn)) throw new Error(`${what} need a database file; an in-memory database has no folder for them.`);
        return path.join(path.dirname(conn.name), ...folder);
    }

    function dir(conn) {
        const d = folderOf(conn);
        fs.mkdirSync(d, { recursive: true });
        return d;
    }

    // Stores the bytes and answers their name. The caller then points a record at it.
    function put(conn, buffer, as = exts[0]) {
        if (!exts.includes(as)) throw new Error(`${what} cannot be .${as} files.`);
        const name = `${crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16)}.${as}`;
        const file = path.join(dir(conn), name);
        if (!fs.existsSync(file)) writeAtomic(file, buffer);
        return name;
    }

    // Deletes a file when no record points at it any more.
    function dropIfUnused(conn, name) {
        if (typeof name !== 'string' || !NAME.test(name) || inUse(conn, name)) return false;
        try { fs.unlinkSync(path.join(folderOf(conn), name)); return true; } catch (e) { return false; }
    }

    // The full path of a stored file, or null. Only exact names of existing files; a memory database has none.
    function pathFor(conn, name) {
        if (typeof name !== 'string' || !NAME.test(name) || inMemory(conn)) return null;
        const file = path.join(folderOf(conn), name);
        return fs.existsSync(file) ? file : null;
    }

    // Returns { copied, removed, total }. See BACKUP above.
    function mirrorTo(conn, destDir) {
        if (inMemory(conn)) return { copied: 0, removed: 0, total: 0 };
        const src = folderOf(conn);
        const live = fs.existsSync(src) ? fs.readdirSync(src).filter((f) => NAME.test(f)) : [];
        const dest = path.join(destDir, mirror);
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
        const backed = extra.length + live.length; // files in the backup folder after copying
        if (extra.length && live.length === 0) throw new Error(`The folder is empty or missing, so the ${extra.length} backed-up files were left alone.`);
        if (extra.length > 5 && extra.length > backed / 2) throw new Error(`Refusing to remove ${extra.length} of ${backed} backed-up files at once; check the folder.`);
        for (const f of extra) fs.unlinkSync(path.join(dest, f));
        return { copied, removed: extra.length, total: live.length };
    }

    return { dir, put, dropIfUnused, pathFor, mirrorTo, folderOf };
}

module.exports = { createStore, toWebp, writeAtomic };
