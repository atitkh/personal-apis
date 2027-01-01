'use strict';
// Draws an outfit as one picture: each item's cut-out placed on a canvas. A saved place (x, y, w as fractions of the canvas, angle in
// radians, z = layer) is used as it is; items without one go where they are worn (services/wardrobeSilhouette.js). The picture is made
// from the CURRENT photos, so it never goes out of date.
const fs = require('fs');
const crypto = require('crypto');
const sharp = require('./lib/pictures');
const photos = require('./wardrobePhotos');
const wardrobe = require('./wardrobe');
const { silhouette } = require('./wardrobeSilhouette');

const DEFAULT_RATIO = 0.625;
const MAX_WIDTH = 1200;
// Finished pictures by key (the key covers the places and photo names). Oldest dropped first.
const CACHE = new Map();
const CACHE_MAX = 200;
const BACKGROUND = { r: 255, g: 255, b: 255, alpha: 1 };

// The drawn part of a picture, without its empty margins: { l, t, r, b } as fractions. Kept by file name, which changes with the picture.
const INK = new Map();
const INK_PX = 200;
async function inkOf(name, file) {
    if (INK.has(name)) return INK.get(name);
    const alpha = await sharp(await sharp(file).ensureAlpha().resize(INK_PX, INK_PX, { fit: 'fill' }).png().toBuffer()).extractChannel(3).raw().toBuffer();
    let [l, t, r, b] = [INK_PX, INK_PX, -1, -1];
    for (let n = 0; n < alpha.length; n += 1) {
        if (alpha[n] <= 20) continue;
        const [x, y] = [n % INK_PX, Math.floor(n / INK_PX)];
        l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
    }
    const ink = r < 0 ? { l: 0, t: 0, r: 1, b: 1 } : { l: l / INK_PX, t: t / INK_PX, r: (r + 1) / INK_PX, b: (b + 1) / INK_PX };
    INK.set(name, ink);
    return ink;
}

// The places by themselves, for every item: one without a saved place goes where it belongs among all of them.
async function autoPlaces(loaded, ratio, all = false) {
    if (!loaded.length || (!all && loaded.every((i) => i.x != null))) return new Map();
    const sized = [];
    for (const i of loaded) sized.push({ id: i.id, category: i.category, name: i.name, aspect: i.aspect, ink: await inkOf(i.photo, i.file) });
    return silhouette(sized, ratio);
}

async function readItem(conn, it) {
    if (!it.photo) return null;
    const file = photos.pathFor(conn, it.photo);
    if (!file || !fs.existsSync(file)) return null;
    const meta = await sharp(file).metadata();
    return { file, aspect: meta.width / meta.height };
}

// Cache key: the outfit's places, ratio and photo names, so a change to any of them makes a new picture.
function keyOf(outfit, width) {
    return crypto.createHash('sha1').update(JSON.stringify([width, outfit.canvas_ratio, outfit.items.map((i) => [i.id, i.photo, i.category, i.name, i.x, i.y, i.w, i.angle, i.z, i.copies])])).digest('hex').slice(0, 16);
}

// -> { buffer (WebP), key }. width is the picture width in pixels (default 600, at most 1200).
async function render(conn, outfitId, opts = {}) {
    return renderOutfit(conn, wardrobe.getOutfit(conn, outfitId), opts);
}

// The same picture for any outfit-shaped value: { canvas_ratio, items: [{ id, photo, category, x, y, w, angle, z, copies }] }.
async function renderOutfit(conn, outfit, { width = 600 } = {}) {
    const W = Math.max(120, Math.min(MAX_WIDTH, Math.round(Number(width) || 600)));
    const ratio = outfit.canvas_ratio || DEFAULT_RATIO;
    const H = Math.round(W / ratio);
    const key = keyOf(outfit, W);
    if (CACHE.has(key)) return { buffer: CACHE.get(key), key };
    const loaded = [];
    for (const it of outfit.items) {
        const r = await readItem(conn, it);
        if (r) loaded.push({ ...it, ...r });
    }
    const auto = await autoPlaces(loaded, ratio);
    const placed = [];
    for (const i of loaded) {
        const p = i.x == null ? auto.get(i.id) : { x: i.x, y: i.y, w: i.w, angle: i.angle || 0, z: i.z == null ? 0 : i.z, copies: i.copies };
        placed.push({ i, p });
        for (const c of p.copies || []) placed.push({ i, p: c });
    }
    placed.sort((a, b) => a.p.z - b.p.z);
    const layers = [];
    for (const { i, p } of placed) {
        const pw = Math.max(2, Math.round(p.w * W));
        let img = sharp(i.file).resize({ width: pw });
        if (p.flip) img = img.flop();
        if (p.angle) img = sharp(await img.png().toBuffer()).rotate((p.angle * 180) / Math.PI, { background: { r: 0, g: 0, b: 0, alpha: 0 } });
        const buf = await img.png().toBuffer();
        const m = await sharp(buf).metadata();
        const h0 = pw / i.aspect;
        const cx = p.x * W + pw / 2;
        const cy = p.y * H + h0 / 2;
        layers.push({ input: buf, left: Math.round(cx - m.width / 2), top: Math.round(cy - m.height / 2) });
    }
    // Crop layers that hang outside the canvas: sharp refuses to composite a layer that starts outside it.
    const fitted = [];
    for (const l of layers) {
        const m = await sharp(l.input).metadata();
        const cropL = Math.max(0, -l.left); const cropT = Math.max(0, -l.top);
        const cropW = Math.min(m.width - cropL, W - Math.max(0, l.left));
        const cropH = Math.min(m.height - cropT, H - Math.max(0, l.top));
        if (cropW < 1 || cropH < 1) continue;
        const input = cropL || cropT || cropW < m.width || cropH < m.height
            ? await sharp(l.input).extract({ left: cropL, top: cropT, width: cropW, height: cropH }).toBuffer() : l.input;
        fitted.push({ input, left: Math.max(0, l.left), top: Math.max(0, l.top) });
    }
    const buffer = await sharp({ create: { width: W, height: H, channels: 4, background: BACKGROUND } })
        .composite(fitted).webp({ quality: 85 }).toBuffer();
    CACHE.set(key, buffer);
    if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value);
    return { buffer, key };
}

// Where every item with a photo sits, for the editor: saved places, or the worn arrangement for those without (all of them when
// auto is true). -> { canvas_ratio, items: [{ id, name, photo, aspect, x, y, w, angle, z, flip, copies, auto }] }. Items without a photo are left out.
async function layoutOf(conn, outfitId, { auto = false } = {}) {
    const outfit = wardrobe.getOutfit(conn, outfitId);
    const ratio = outfit.canvas_ratio || DEFAULT_RATIO;
    const loaded = [];
    for (const it of outfit.items) {
        const r = await readItem(conn, it);
        if (r) loaded.push({ ...it, ...r });
    }
    const worn = await autoPlaces(loaded, ratio, auto);
    return {
        canvas_ratio: ratio,
        items: loaded.map((i) => {
            const useAuto = auto || i.x == null;
            const p = useAuto ? worn.get(i.id) : { x: i.x, y: i.y, w: i.w, angle: i.angle || 0, z: i.z == null ? 0 : i.z };
            return { id: i.id, name: i.name, photo: i.photo, aspect: i.aspect, ...p, flip: false, copies: useAuto ? p.copies : i.copies, auto: useAuto };
        }),
    };
}

// A proposed outfit (not saved): its items as they are worn. ids = item ids.
async function renderItems(conn, ids, opts = {}) {
    const items = ids.map((id) => wardrobe.getItem(conn, id)).map((i) => ({ id: i.id, name: i.name, photo: i.photo, category: i.category, x: null, y: null, w: null, angle: null, z: null, copies: [] }));
    return renderOutfit(conn, { canvas_ratio: null, items }, opts);
}

// Works the places of an outfit out again and saves them. Items without a photo keep what they have.
async function arrange(conn, outfitId) {
    const { items } = await layoutOf(conn, outfitId, { auto: true });
    if (!items.length) throw new wardrobe.WardrobeError(409, 'no_photos', 'None of the items of this outfit has a photo.');
    return wardrobe.setOutfitLayout(conn, outfitId, items.map(({ id, x, y, w, angle, z, copies }) => ({ item_id: id, x, y, w, angle, z, copies })));
}

module.exports = { layoutOf, arrange, render, renderOutfit, renderItems, keyOf };
