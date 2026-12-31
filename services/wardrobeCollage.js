'use strict';
// Draws an outfit as one picture: each item's cut-out placed on a canvas. A saved place (x, y, w as fractions of the canvas, angle in
// radians, z = layer) is used as it is; items without one are laid out by the automatic stack (shoes at the bottom, bottoms in the
// middle, tops above, accessories to the side). The picture is made from the CURRENT photos, so it never goes out of date.
const fs = require('fs');
const crypto = require('crypto');
const sharp = require('./lib/pictures');
const photos = require('./wardrobePhotos');
const wardrobe = require('./wardrobe');

const DEFAULT_RATIO = 0.625;
const MAX_WIDTH = 1200;
// Finished pictures by key (the key covers the places and photo names). Oldest dropped first.
const CACHE = new Map();
const CACHE_MAX = 200;
const BACKGROUND = { r: 255, g: 255, b: 255, alpha: 1 };

const GROUPS = [
    ['shoes', /shoe|boot|flat|sneaker|sandal|heel|trainer|loafer|slipper/],
    ['accessory', /hat|cap|scarf|glove|belt|bag|jewel|watch|sunglass|accessor|tie|sock|beanie/],
    ['full', /dress|jumpsuit|romper|overall/],
    ['bottom', /trouser|jean|short|skirt|legging|bottom|pant|jogger/],
];
const groupOf = (category) => {
    const c = String(category || '').toLowerCase();
    for (const [name, re] of GROUPS) if (re.test(c)) return name;
    return /coat|jacket|blazer|cardigan|hoodie|jumper|sweat|vest/.test(c) ? 'outer' : 'top';
};

// Boxes (fractions of the canvas) in which the items of each group are fitted side by side.
const BOXES = {
    top: { x: 0.08, y: 0.03, w: 0.84, h: 0.36, z: 2 },
    outer: { x: 0.04, y: 0.03, w: 0.92, h: 0.40, z: 1 },
    full: { x: 0.12, y: 0.05, w: 0.76, h: 0.66, z: 2 },
    bottom: { x: 0.12, y: 0.38, w: 0.76, h: 0.38, z: 3 },
    shoes: { x: 0.10, y: 0.78, w: 0.80, h: 0.19, z: 4 },
    accessory: { x: 0.64, y: 0.04, w: 0.32, h: 0.20, z: 5 },
};

// Places for the items that have none. `sized` = [{ id, group, aspect }] (aspect = photo width / height). Returns Map id -> place.
function autoPlaces(sized, ratio) {
    const out = new Map();
    const byGroup = {};
    for (const s of sized) (byGroup[s.group] = byGroup[s.group] || []).push(s);
    // A jacket over a top (or a dress) would hide it, so the jacket sits up and to the left, behind, and the top
    // down and to the right, in front: both stay readable, like the stacked outfits imported from Whering.
    const boxes = { ...BOXES };
    if (byGroup.outer && (byGroup.top || byGroup.full)) {
        boxes.outer = { x: 0.03, y: 0.02, w: 0.66, h: 0.42, z: 1 };
        boxes.top = { x: 0.31, y: 0.10, w: 0.64, h: 0.34, z: 2 };
        boxes.full = { x: 0.31, y: 0.08, w: 0.62, h: 0.64, z: 2 };
    }
    for (const [group, list] of Object.entries(byGroup)) {
        const b = boxes[group];
        const slotW = b.w / list.length;
        list.forEach((s, i) => {
            // Fit the picture inside its slot: box sizes are fractions of the canvas, so heights are scaled by the canvas ratio.
            const maxW = Math.min(slotW, (b.h * s.aspect) / ratio);
            const w = Math.max(0.05, maxW * 0.96);
            const h = w / s.aspect * ratio; // height as a fraction of the canvas height
            out.set(s.id, { x: b.x + slotW * i + (slotW - w) / 2, y: b.y + (b.h - h) / 2, w, angle: 0, z: b.z });
        });
    }
    return out;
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
    return crypto.createHash('sha1').update(JSON.stringify([width, outfit.canvas_ratio, outfit.items.map((i) => [i.id, i.photo, i.category, i.x, i.y, i.w, i.angle, i.z, i.copies])])).digest('hex').slice(0, 16);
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
    const auto = autoPlaces(loaded.filter((i) => i.x == null).map((i) => ({ id: i.id, group: groupOf(i.category), aspect: i.aspect })), ratio);
    const placed = [];
    for (const i of loaded) {
        placed.push({ i, p: i.x == null ? auto.get(i.id) : { x: i.x, y: i.y, w: i.w, angle: i.angle || 0, z: i.z == null ? 0 : i.z } });
        if (i.x != null) for (const c of i.copies || []) placed.push({ i, p: c });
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

// Where every item with a photo sits, for the editor: saved places, or the automatic stack for those without (all of them when
// auto is true). -> { canvas_ratio, items: [{ id, name, photo, aspect, x, y, w, angle, z, flip, copies, auto }] }. Items without a photo are left out.
async function layoutOf(conn, outfitId, { auto = false } = {}) {
    const outfit = wardrobe.getOutfit(conn, outfitId);
    const ratio = outfit.canvas_ratio || DEFAULT_RATIO;
    const loaded = [];
    for (const it of outfit.items) {
        const r = await readItem(conn, it);
        if (r) loaded.push({ ...it, aspect: r.aspect });
    }
    const stacked = autoPlaces(loaded.filter((i) => auto || i.x == null).map((i) => ({ id: i.id, group: groupOf(i.category), aspect: i.aspect })), ratio);
    return {
        canvas_ratio: ratio,
        items: loaded.map((i) => {
            const useAuto = auto || i.x == null;
            const p = useAuto ? stacked.get(i.id) : { x: i.x, y: i.y, w: i.w, angle: i.angle || 0, z: i.z == null ? 0 : i.z };
            return { id: i.id, name: i.name, photo: i.photo, aspect: i.aspect, ...p, flip: false, copies: useAuto ? [] : i.copies, auto: useAuto };
        }),
    };
}

// A proposed outfit (not saved): its items on the automatic stack. ids = item ids.
async function renderItems(conn, ids, opts = {}) {
    const items = ids.map((id) => wardrobe.getItem(conn, id)).map((i) => ({ id: i.id, name: i.name, photo: i.photo, category: i.category, x: null, y: null, w: null, angle: null, z: null, copies: [] }));
    return renderOutfit(conn, { canvas_ratio: null, items }, opts);
}

module.exports = { layoutOf, render, renderOutfit, renderItems, groupOf, autoPlaces, keyOf };
