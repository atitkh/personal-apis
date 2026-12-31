// Every file the hub stores for its records, in one list for the dashboard: portfolio media, the older portfolio folders
// (git-tracked pictures and PDFs), wardrobe photos, vehicle photos and vehicle 3D models. Portfolio
// media can be uploaded, named, replaced and deleted from there (services/portfolioMedia.js); deleting asks here first whether it is used.
//   uses: the records that point at the file. unused: nothing does, and the website itself does not need it either.
//   access: public (anyone with the link), hidden (portfolio file no published record uses: 404 outside), private (dashboard only).
const fs = require('fs');
const path = require('path');
const sharp = require('./lib/pictures');
const audit = require('./audit');
const { HubError } = require('./errors');
const projection = require('./portfolioProjection');
const portfolioMedia = require('./portfolioMedia');
const wardrobePhotos = require('./wardrobePhotos');
const vehiclePhotos = require('./vehiclePhotos');
const vehicleModels = require('./vehicleModels');

const PUBLIC_BASE = 'https://api.atitkharel.com.np/portfolio/atit';
const MIME = { '.webp': 'image/webp', '.png': 'image/png', '.gif': 'image/gif', '.pdf': 'application/pdf', '.glb': 'model/gltf-binary' };
const REF_MEDIA = /\/portfolio\/atit\/media\/([a-f0-9]{16}\.[a-z0-9]+)/g;
const LEGACY = { img: ['.png', '.gif'], pdf: ['.pdf'] };

// An animated WebP says so in its header.
function isAnimated(file) {
    const b = Buffer.alloc(21);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, b, 0, 21, 0); } finally { fs.closeSync(fd); }
    return b.toString('latin1', 12, 16) === 'VP8X' && (b[20] & 2) !== 0;
}
function typeOf(file) {
    const ext = path.extname(file);
    if (ext === '.pdf') return 'pdf';
    if (ext === '.gif') return 'animation';
    if (ext === '.webp') return isAnimated(file) ? 'animation' : 'picture';
    return ext === '.png' ? 'picture' : '3d';
}

// Map: 'media:NAME' | 'img:NAME' | 'gif:NAME' | 'pdf:NAME' -> the portfolio records pointing at it.
function portfolioUses(conn) {
    const uses = new Map();
    const add = (texts, use) => {
        const keys = projection.refsIn(texts);
        for (const t of texts) if (typeof t === 'string') for (const m of t.matchAll(REF_MEDIA)) keys.add(`media:${m[1]}`);
        for (const k of keys) uses.set(k, [...(uses.get(k) || []), use]);
    };
    for (const p of conn.prepare('SELECT slug, title, published, image, video, links, extras, page_md FROM projects').all()) {
        add([p.image, p.video, p.links, p.page_md, p.extras], { domain: 'projects', id: p.slug, title: p.title, published: p.published === 1 });
    }
    for (const e of conn.prepare('SELECT id, public_id, title, published, image, video, links, extras, page_md FROM portfolio_entries').all()) {
        add([e.image, e.video, e.links, e.page_md, e.extras], { domain: 'portfolio', id: e.public_id == null ? `entry-${e.id}` : e.public_id, title: e.title, published: e.published === 1 });
    }
    for (const a of conn.prepare('SELECT id, title, year, published, file FROM awards WHERE file IS NOT NULL').all()) {
        uses.set(`media:${a.file}`, [...(uses.get(`media:${a.file}`) || []), { domain: 'awards', id: a.id, title: `${a.title} ${a.year}`, published: a.published === 1 }]);
    }
    const shown = projection.publicPaperIds(conn);
    for (const p of conn.prepare('SELECT id, slug, title, pub_image, pub_pdf FROM papers WHERE pub_image IS NOT NULL OR pub_pdf IS NOT NULL').all()) {
        for (const name of [p.pub_image, p.pub_pdf]) if (name) uses.set(`media:${name}`, [...(uses.get(`media:${name}`) || []), { domain: 'papers', id: p.slug, title: p.title, published: shown.has(p.id) }]);
    }
    for (const e of projection.build(conn).highlights) {
        add([JSON.stringify(e), projection.page(e.id, conn).text], { domain: 'portfolio', id: e.id, title: String(e.title || e.id), published: true });
    }
    return uses;
}

const stat = (file) => { try { return fs.statSync(file); } catch (e) { return null; } };
function walk(dir, base = dir) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name), base) : d.isFile() ? [path.relative(base, path.join(dir, d.name)).split(path.sep).join('/')] : []));
}

function row(group, name, file, extra) {
    const s = stat(file);
    if (!s) return null;
    const r = { group, name, type: typeOf(file), bytes: s.size, added: extra.added || null, access: 'private', uses: [], ...extra };
    r.unused = !r.uses.length && !r.site;
    return r;
}

function list(conn) {
    const out = [];
    const uses = portfolioUses(conn);
    const media = new Map();
    for (const m of conn.prepare('SELECT name, title, source_url, site, created_at FROM portfolio_media ORDER BY created_at DESC').all()) {
        const had = media.get(m.name);
        media.set(m.name, { site: Boolean(m.site) || Boolean(had && had.site), title: m.title || (had && had.title) || null, added: m.created_at, source: m.source_url.startsWith('upload:') ? null : m.source_url.startsWith(portfolioMedia.OLD) ? 'the older portfolio folder' : new URL(m.source_url).hostname });
    }
    const moved = portfolioMedia.oldLinks(conn);
    for (const [name, m] of media) {
        const file = portfolioMedia.pathFor(conn, name);
        const u = uses.get(`media:${name}`) || [];
        if (file) out.push(row('portfolio', name, file, { ...m, uses: u, access: m.site || u.some((x) => x.published) ? 'public' : 'hidden', url: `${PUBLIC_BASE}/media/${name}` }));
    }
    const hidden = projection.hiddenAssets(conn);
    for (const [folder, exts] of Object.entries(LEGACY)) {
        for (const name of walk(path.join(projection.ATIT_DIR, folder))) {
            const ext = path.extname(name);
            if (!exts.includes(ext)) continue;
            const id = name.slice(0, -ext.length);
            const kind = ext === '.gif' ? 'gif' : folder;
            const key = `${kind}:${id}`;
            if (moved.has(key)) {
                // Moved to portfolio media. The old address forwards there, and this copy is the fallback if the database cannot be read.
                const now = out.find((x) => x.group === 'portfolio' && x.name === moved.get(key));
                const kept = row(`portfolio-${folder}`, name, path.join(projection.ATIT_DIR, folder, name), { access: now ? now.access : 'public', url: `${PUBLIC_BASE}/${kind}?id=${encodeURIComponent(id)}`, kept: moved.get(key), title: now && (now.title || (now.uses[0] || {}).title) });
                out.push({ ...kept, unused: false });
                continue;
            }
            out.push(row(`portfolio-${folder}`, name, path.join(projection.ATIT_DIR, folder, name), { uses: uses.get(key) || [], access: hidden.has(key) ? 'hidden' : 'public', url: `${PUBLIC_BASE}/${kind}?id=${encodeURIComponent(id)}` }));
        }
    }
    const owned = (group, store, sql, domain) => {
        const names = new Map();
        for (const r of conn.prepare(sql).all()) names.set(r.file, [...(names.get(r.file) || []), { domain, id: r.id, title: r.title }]);
        // Files on disk nothing points at are listed too: that is what "unused" is for.
        let dir = null;
        try { dir = store.folder(conn); } catch (e) { /* in-memory database */ }
        for (const f of dir && fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (!names.has(f) && store.pathFor(conn, f)) names.set(f, []);
        for (const [name, u] of names) { const file = store.pathFor(conn, name); if (file) out.push(row(group, name, file, { uses: u })); }
    };
    owned('wardrobe', wardrobePhotos, 'SELECT id, name AS title, photo AS file FROM wardrobe_items WHERE photo IS NOT NULL', 'wardrobe');
    owned('vehicle-photos', vehiclePhotos, 'SELECT id, name AS title, photo AS file FROM vehicles WHERE photo IS NOT NULL', 'vehicles');
    owned('vehicle-models', vehicleModels, 'SELECT id, name AS title, model_file AS file FROM vehicles WHERE model_file IS NOT NULL', 'vehicles');
    return out.filter(Boolean);
}

// { file, mime } of one listed file, or a 404. Older-folder names are only accepted when the folder really holds them.
function open(conn, group, name) {
    const stores = { portfolio: portfolioMedia, wardrobe: wardrobePhotos, 'vehicle-photos': vehiclePhotos, 'vehicle-models': vehicleModels };
    let file = null;
    if (Object.hasOwn(stores, group)) file = stores[group].pathFor(conn, name);
    else if (group === 'portfolio-img' || group === 'portfolio-pdf') {
        const folder = group.slice(10);
        if (LEGACY[folder].includes(path.extname(String(name))) && walk(path.join(projection.ATIT_DIR, folder)).includes(name)) file = path.join(projection.ATIT_DIR, folder, name);
    }
    if (!file) throw new HubError(404, 'not_found', 'There is no such file.');
    return { file, mime: MIME[path.extname(file)] || 'application/octet-stream' };
}

// Deletes a file nothing uses: portfolio media, or one in the older folders (git still has that one).
function remove(conn, group, name, actor) {
    const { file } = open(conn, group, name);
    if (group !== 'portfolio' && !group.startsWith('portfolio-')) throw new HubError(400, 'not_here', 'Change this one on its own page.');
    const f = list(conn).find((x) => x.group === group && x.name === name);
    if (!f || !f.unused) throw new HubError(409, 'in_use', 'Something still uses this file, so it was not deleted.');
    if (group === 'portfolio') portfolioMedia.remove(conn, name, actor);
    else {
        fs.unlinkSync(file);
        audit.record(conn, actor || 'system', 'portfolio_media_deleted', { name, folder: group.slice(10) });
    }
    return { deleted: true };
}

// A small still picture of a stored picture or animation (its first frame).
async function thumb(conn, group, name) {
    const { file, mime } = open(conn, group, name);
    if (!mime.startsWith('image/')) throw new HubError(404, 'no_preview', 'This file has no preview picture.');
    return sharp(file).resize(360, 360, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
}

module.exports = { list, open, thumb, remove };
