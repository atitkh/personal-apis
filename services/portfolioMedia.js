// Media of the public portfolio: pictures and animations (kept as WebP), PDFs, and the 3D gallery's files (.glb, .env,
// .dds), in `portfolio/media` next to the database file. Naming, safe writing and backup copying are services/assetStore.js.
// PUBLIC: a file is served only when a published project, a paper or award on the website or a highlight points at it, or the website itself uses it (site = 1).
const sharp = require('./lib/pictures');
const audit = require('./audit');
const { HubError } = require('./errors');
const { createStore, toWebp } = require('./assetStore');
const { checkGlb } = require('./vehicleModels');
const projection = require('./portfolioProjection');

const MAX_BYTES = 40 * 1024 * 1024;
const MAX_SIDE = 1920;
const TYPES = { webp: 'image/webp', glb: 'model/gltf-binary', env: 'application/octet-stream', dds: 'image/vnd.ms-dds', pdf: 'application/pdf' };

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
    if (magic === '%PDF') return { ext: 'pdf', data: buffer, animated: false };
    if (magic === 'DDS ') return { ext: 'dds', data: buffer, animated: false };
    if (buffer.length > 8 && buffer.toString('hex', 0, 8) === '86168796f6d69636') return { ext: 'env', data: buffer, animated: false };
    let meta;
    try { meta = await sharp(buffer, { animated: true }).metadata(); } catch (e) { meta = null; }
    if (!meta || !['png', 'jpeg', 'webp', 'gif'].includes(meta.format)) throw bad(400, 'bad_media', 'Only PNG, JPEG, WebP, GIF, PDF, GLB, .env and .dds files can be stored.');
    if ((meta.pages || 1) > 1) {
        // An animated WebP is already what we want. A GIF is re-encoded, all frames and timing kept.
        if (meta.format === 'webp') return { ext: 'webp', data: buffer, animated: true };
        return { ext: 'webp', data: await sharp(buffer, { animated: true }).webp({ quality: 75, effort: 4 }).toBuffer(), animated: true };
    }
    if (meta.format === 'gif') return { ext: 'webp', data: await sharp(buffer).webp({ quality: 85 }).toBuffer(), animated: false };
    return { ext: 'webp', data: await toWebp(buffer, MAX_SIDE), animated: false };
}

// Stores a file and remembers where it came from. The same address again replaces what it stood for.
async function store(conn, buffer, { sourceUrl, site = false, actor, title } = {}) {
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

const cleanTitle = (v) => (typeof v === 'string' ? v.replace(/[\0-\x1f\x7f]+/g, ' ').trim().slice(0, 120) : '') || null;

// A file sent from the dashboard. The same file again is the same entry; a file already here keeps its name.
async function upload(conn, buffer, { title, actor, prepared } = {}) {
    files.folderOf(conn);
    const { ext, data } = prepared || await prepare(buffer);
    const name = files.put(conn, data, ext);
    const known = conn.prepare('SELECT 1 FROM portfolio_media WHERE name = ? LIMIT 1').get(name);
    if (!known) {
        conn.prepare('INSERT INTO portfolio_media (source_url, name, bytes, source_bytes, site, created_at, title) VALUES (?, ?, ?, ?, 0, ?, ?)')
            .run(`upload:${name}`, name, data.length, buffer.length, new Date().toISOString(), cleanTitle(title));
        audit.record(conn, actor || 'system', 'portfolio_media_stored', { name, bytes: data.length });
    }
    return { name, bytes: data.length, existed: Boolean(known) };
}

const need = (conn, name) => {
    const r = typeof name === 'string' ? conn.prepare('SELECT name, title, MAX(site) AS site FROM portfolio_media WHERE name = ?').get(name) : null;
    if (!r || !r.name) throw bad(404, 'not_found', 'There is no such file.');
    return r;
};

function rename(conn, name, title, actor) {
    need(conn, name);
    conn.prepare('UPDATE portfolio_media SET title = ? WHERE name = ?').run(cleanTitle(title), name);
    audit.record(conn, actor || 'system', 'portfolio_media_renamed', { name });
    return { name, title: cleanTitle(title) };
}

// Stores a new file and points everything that used the old one at it. The old file stays, unused, until it is deleted.
async function replace(conn, name, buffer, actor) {
    const old = need(conn, name);
    if (old.site) throw bad(409, 'site_file', 'The website\'s own code asks for this file by name, so it is replaced together with a website change.');
    // Checked before anything is stored, so a refused file leaves nothing behind.
    const prepared = await prepare(buffer);
    if (prepared.ext !== name.split('.')[1] && conn.prepare('SELECT 1 FROM papers WHERE pub_image = ? OR pub_pdf = ? LIMIT 1').get(name, name)) throw bad(409, 'other_kind', 'A paper uses this file, so the new one must be of the same kind.');
    if (!['webp', 'pdf'].includes(prepared.ext) && conn.prepare('SELECT 1 FROM awards WHERE file = ? LIMIT 1').get(name)) throw bad(409, 'other_kind', 'An award uses this file, so the new one must be a picture or a PDF.');
    const next = await upload(conn, buffer, { title: old.title, actor, prepared });
    if (next.name === name) throw bad(409, 'same_file', 'That is the same file.');
    const links = require('./portfolioLinks');
    const done = links.rewriteAll(conn, [[links.BASE + name, links.BASE + next.name]], { actor, note: 'A portfolio file was replaced' });
    const papers = require('./papers');
    for (const p of conn.prepare('SELECT slug, pub_image, pub_pdf FROM papers WHERE pub_image = ? OR pub_pdf = ?').all(name, name)) {
        papers.update(conn, p.slug, { ...(p.pub_image === name ? { pub_image: next.name } : { pub_pdf: next.name }), note: 'A portfolio file was replaced' }, actor, { admin: true });
    }
    const awards = require('./awards');
    for (const a of conn.prepare('SELECT id FROM awards WHERE file = ?').all(name)) awards.update(conn, a.id, { file: next.name, note: 'A portfolio file was replaced' }, actor);
    // Old addresses follow the new file; the old file keeps an entry of its own so it can still be deleted.
    conn.transaction(() => {
        conn.prepare('UPDATE portfolio_media SET name = ? WHERE name = ? AND source_url LIKE ?').run(next.name, name, `${OLD}%`);
        if (!conn.prepare('SELECT 1 FROM portfolio_media WHERE name = ? LIMIT 1').get(name)) {
            const size = require('fs').statSync(files.pathFor(conn, name)).size;
            conn.prepare('INSERT INTO portfolio_media (source_url, name, bytes, source_bytes, site, created_at, title) VALUES (?, ?, ?, ?, 0, ?, ?)')
                .run(`upload:${name}`, name, size, size, new Date().toISOString(), old.title);
        }
    })();
    audit.record(conn, actor || 'system', 'portfolio_media_replaced', { name, to: next.name, projects: done.projects });
    return { ...next, ...done };
}

// Forgets a file and deletes it. The caller has checked that nothing uses it.
function remove(conn, name, actor) {
    if (need(conn, name).site) throw bad(409, 'in_use', 'The website itself uses this file.');
    conn.prepare('DELETE FROM portfolio_media WHERE name = ?').run(name);
    files.dropIfUnused(conn, name);
    audit.record(conn, actor || 'system', 'portfolio_media_deleted', { name });
}

// OLD LINKS: a file that came from the older folders remembers its old address (/portfolio/atit/img|pdf|gif?id=...). That address
// forwards to whatever the file is now (a paper's old address is its DOI).
const OLD = 'https://api.atitkharel.com.np/portfolio/atit/';
const keysOf = (url) => (url.startsWith(OLD) ? [...projection.refsIn([url])] : []);

// Map: 'img:NAME' | 'gif:NAME' | 'pdf:NAME' -> the stored file that took its place.
function oldLinks(conn) {
    const out = new Map();
    for (const r of conn.prepare('SELECT source_url, name FROM portfolio_media WHERE source_url LIKE ?').all(`${OLD}%`)) for (const k of keysOf(r.source_url)) out.set(k, r.name);
    return out;
}

// The stored file an old address stands for: { name } (null name: not public), or null when that file never moved.
function forward(kind, id, conn = require('../db').get()) {
    const [key] = projection.refsIn([`${OLD}${kind}?id=${encodeURIComponent(id)}`]);
    const name = key && oldLinks(conn).get(key);
    if (!name || !files.pathFor(conn, name)) return null;
    return { name: publicFile(name, conn) ? name : null };
}

// { file, type } for a name the public may have, or null. Throws if the database cannot be read.
function publicFile(name, conn = require('../db').get()) {
    const file = files.pathFor(conn, name);
    if (!file) return null;
    const site = conn.prepare('SELECT 1 FROM portfolio_media WHERE name = ? AND site = 1 LIMIT 1').get(name);
    if (!site && !projection.mediaIsPublic(name, conn)) return null;
    return { file, type: TYPES[name.split('.')[1]] };
}

module.exports = { OLD, oldLinks, forward, prepare, store, upload, rename, replace, remove, publicFile, pathFor: files.pathFor, mirrorTo: files.mirrorTo, MAX_BYTES };
