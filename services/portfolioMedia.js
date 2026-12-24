// Media of the public portfolio: pictures and animations (kept as WebP), and the 3D gallery's files (.glb, .env, .dds), in
// `portfolio/media` next to the database file. Naming, safe writing and backup copying are services/assetStore.js.
// PUBLIC: a file is served only when a published project or a highlight points at it, or the website itself uses it (site = 1).
const sharp = require('sharp');
const audit = require('./audit');
const { HubError } = require('./errors');
const { createStore, toWebp } = require('./assetStore');
const { checkGlb } = require('./vehicleModels');
const projection = require('./portfolioProjection');

const MAX_BYTES = 40 * 1024 * 1024;
const MAX_SIDE = 1920;
const TYPES = { webp: 'image/webp', glb: 'model/gltf-binary', env: 'application/octet-stream', dds: 'image/vnd.ms-dds' };

const bad = (status, code, message) => new HubError(status, code, message);
const files = createStore({
    folder: ['portfolio', 'media'], mirror: 'portfolio-media', ext: Object.keys(TYPES), what: 'Portfolio media',
    inUse: (conn, name) => Boolean(conn.prepare('SELECT 1 FROM portfolio_media WHERE name = ? LIMIT 1').get(name)),
});

// Says what a file is from its own bytes (never from its name) and gives back what would be stored: { ext, data, animated }.
async function prepare(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw bad(400, 'bad_media', 'The file is empty.');
    if (buffer.length > MAX_BYTES) throw bad(413, 'too_large', 'The file is larger than 40 MB.');
    const magic = buffer.toString('latin1', 0, 4);
    if (magic === 'glTF') { checkGlb(buffer); return { ext: 'glb', data: buffer, animated: false }; }
    if (magic === 'DDS ') return { ext: 'dds', data: buffer, animated: false };
    if (buffer.length > 8 && buffer.toString('hex', 0, 8) === '86168796f6d69636') return { ext: 'env', data: buffer, animated: false };
    let meta;
    try { meta = await sharp(buffer, { animated: true }).metadata(); } catch (e) { meta = null; }
    if (!meta || !['png', 'jpeg', 'webp', 'gif'].includes(meta.format)) throw bad(400, 'bad_media', 'Only PNG, JPEG, WebP, GIF, GLB, .env and .dds files can be stored.');
    if ((meta.pages || 1) > 1) {
        // An animated WebP is already what we want. A GIF is re-encoded, all frames and timing kept.
        if (meta.format === 'webp') return { ext: 'webp', data: buffer, animated: true };
        return { ext: 'webp', data: await sharp(buffer, { animated: true }).webp({ quality: 75, effort: 4 }).toBuffer(), animated: true };
    }
    if (meta.format === 'gif') return { ext: 'webp', data: await sharp(buffer).webp({ quality: 85 }).toBuffer(), animated: false };
    return { ext: 'webp', data: await toWebp(buffer, MAX_SIDE), animated: false };
}

// Stores a file and remembers where it came from. The same address again replaces what it stood for.
async function store(conn, buffer, { sourceUrl, site = false, actor } = {}) {
    if (typeof sourceUrl !== 'string' || !sourceUrl) throw bad(400, 'bad_media', 'Say where the file came from.');
    files.folderOf(conn);
    const { ext, data } = await prepare(buffer);
    const name = files.put(conn, data, ext);
    const before = conn.prepare('SELECT name FROM portfolio_media WHERE source_url = ?').get(sourceUrl);
    conn.prepare(`INSERT INTO portfolio_media (source_url, name, bytes, source_bytes, site, created_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (source_url) DO UPDATE SET name = excluded.name, bytes = excluded.bytes, source_bytes = excluded.source_bytes, site = excluded.site`)
        .run(sourceUrl, name, data.length, buffer.length, site ? 1 : 0, new Date().toISOString());
    audit.record(conn, actor || 'system', 'portfolio_media_stored', { name, bytes: data.length });
    if (before && before.name !== name) files.dropIfUnused(conn, before.name);
    return { name, bytes: data.length };
}

// { file, type } for a name the public may have, or null. Throws if the database cannot be read.
function publicFile(name, conn = require('../db').get()) {
    const file = files.pathFor(conn, name);
    if (!file) return null;
    const site = conn.prepare('SELECT 1 FROM portfolio_media WHERE name = ? AND site = 1 LIMIT 1').get(name);
    if (!site && !projection.mediaIsPublic(name, conn)) return null;
    return { file, type: TYPES[name.split('.')[1]] };
}

module.exports = { prepare, store, publicFile, pathFor: files.pathFor, mirrorTo: files.mirrorTo, MAX_BYTES };
