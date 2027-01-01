'use strict';
// Where the items of an outfit go by themselves: as they are worn. A column with the hat, the innermost top, the bottoms and a pair of shoes, and
// beside it the layers worn over the top and the small things. Worked out from the DRAWN part of each picture (`ink`), not from the picture:
// cut-outs have wide empty margins, and going by those leaves gaps. Sizes are in widths of the canvas, as in the outfits arranged by hand.

const PARTS = [
    ['hat', /\bhats?\b|\bcaps?\b|beanie|beret|topi|headwear/],
    ['shoes', /shoe|boot|\bflats?\b|sneaker|sandal|heel|trainer|loafer|slipper/],
    ['small', /scarf|scarves|glove|belt|\bbags?\b|backpack|jewel|watch|glasses|accessor|\bties?\b|sock/],
    ['full', /dress(?!\s*shirt)|jumpsuit|romper|overalls?\b|dungaree/],
    ['bottom', /trouser|jean|shorts|skirt|legging|tights|bottom|pant|jogger|suruwal|pyjama/],
    // What is worn over the body, from the skin outwards
    [3, /hoodie|jumper|sweat|cardigan|pullover|knit/],
    [4, /waistcoat|\bvests?\b|gilet/],
    [5, /coat|jacket|blazer|parka/],
    [1, /t-?shirt|\btees?\b|tank|sports? tops?/],
    [2, /shirt|blouse|\btops?\b|kurta|daura/],
];
const find = (text) => PARTS.find(([, re]) => re.test(String(text || '').toLowerCase()));
// The part of the outfit an item is: shoes, hat, small, full, bottom, or a layer { top: 1 to 5 }. The name helps when the category says nothing.
function partOf({ category, name }) {
    const part = (find(category) || find(name) || [2])[0];
    return typeof part === 'number' ? { part: 'top', layer: part } : { part, layer: part === 'full' ? 0 : null };
}

const MARGIN = 0.04;
const TOP = { w: 0.46, h: 0.62 };
const TOP_BESIDE = { w: 0.42, h: 0.62 };     // with something beside it
const FULL = { w: 0.46, h: 1.0 };
const BOTTOM = { w: 0.36, h: 0.56 };
const HAT = { w: 0.16, h: 0.17 };
const SHOE = { w: 0.22, h: 0.17 };
const OVER = { w: 0.4, h: 0.52 };
const SMALL = { w: 0.19, h: 0.2 };
const GAP = { hat: 0.015, waist: 0.006, cuff: 0.02, shoes: 0.015, side: 0.02, over: 0.03 };
const LOWER = 0.1;                           // the first layer beside the top hangs this much lower
const GROW = 1.15;                           // a few items may be this much larger, not more

const SLEEVELESS = 0.66;                     // a vest has no sleeves: as wide as the others it would be too large

const fit = (i, max) => { const w = Math.min(max.w * (i.layer === 4 ? SLEEVELESS : 1), max.h * i.shape); return { w, h: w / i.shape }; };

// items: [{ id, category, name, aspect (width / height of the picture), ink: { l, t, r, b } (the drawn part, in fractions of the picture) }].
// ratio = width / height of the canvas. -> Map id -> { x, y, w, angle, z, copies }, x, y and w of the whole picture as fractions of the canvas.
function silhouette(items, ratio) {
    const all = items.map((i) => ({ ...i, ...partOf(i), shape: ((i.ink.r - i.ink.l) * i.aspect) / (i.ink.b - i.ink.t) }));
    const take = (part) => all.filter((i) => i.part === part);
    const body = all.filter((i) => i.layer !== null).sort((a, b) => a.layer - b.layer);
    const [hat, top, bottom, shoes] = [take('hat')[0], body[0], take('bottom')[0], take('shoes')[0]];
    const column = [hat, top, bottom, shoes].filter(Boolean);
    const over = [...body.slice(1), ...take('bottom').slice(1)];
    const small = [...take('hat').slice(1), ...take('small'), ...take('shoes').slice(1)];
    const beside = over.length + small.length > 0;

    // Boxes { i, x, y, w, h, z, flip } of the drawn parts; the column around x = 0
    const boxes = [];
    let y = 0;
    let topAt = 0;
    const put = (i, size, gap, z) => {
        if (y > 0) y += gap;
        boxes.push({ i, x: -size.w / 2, y, ...size, z });
        y += size.h;
    };
    if (hat) put(hat, fit(hat, HAT), 0, 5);
    if (top) {
        put(top, fit(top, top.part === 'full' ? FULL : beside ? TOP_BESIDE : TOP), GAP.hat, 2);
        topAt = boxes[boxes.length - 1].y;
    }
    if (bottom) put(bottom, fit(bottom, BOTTOM), top ? GAP.waist : GAP.hat, 3);
    if (shoes) {
        // A picture shows one shoe, mostly with its toe to the right: it is the right one, its mirror image the left one
        const size = fit(shoes, SHOE);
        put(shoes, size, GAP.cuff, 4);
        const right = boxes[boxes.length - 1];
        right.x = GAP.shoes / 2;
        boxes.push({ ...right, x: -GAP.shoes / 2 - size.w, flip: true });
    }
    const edge = (list, side) => (side < 0 ? Math.min(...list.map((b) => b.x)) : Math.max(...list.map((b) => b.x + b.w)));

    // Beside it: the layers below each other, then the small things in rows of two
    if (beside) {
        const rows = [...over.map((i) => [{ i, ...fit(i, OVER) }])];
        for (let n = 0; n < small.length; n += 2) rows.push(small.slice(n, n + 2).map((i) => ({ i, ...fit(i, SMALL) })));
        const high = (r) => Math.max(...r.map((b) => b.h));
        const tall = rows.reduce((sum, r) => sum + high(r), 0) + GAP.over * (rows.length - 1);
        const from = column.length ? topAt + (top && over.length ? LOWER : 0) : 0;
        // No longer than the column, or than the canvas when the column is short
        const room = Math.max(y, (1 - 2 * MARGIN) / ratio) - from;
        const k = Math.min(1, room / tall);
        const left = column.length ? edge(boxes, 1) + GAP.side : 0;
        const wide = Math.max(...rows.map((r) => r.reduce((sum, b) => sum + b.w, 0) + GAP.side * (r.length - 1))) * k;
        // Small things alone go beside the hip
        let at = column.length && !over.length ? Math.max(from, Math.min(from + room - tall * k, (bottom ? boxes.find((b) => b.i === bottom).y : y / 2) - (tall * k) / 2)) : from;
        for (const r of rows) {
            const w = (r.reduce((sum, b) => sum + b.w, 0) + GAP.side * (r.length - 1)) * k;
            let x = left + (wide - w) / 2;
            for (const b of r) {
                boxes.push({ i: b.i, x, y: at + ((high(r) - b.h) * k) / 2, w: b.w * k, h: b.h * k, z: 1 });
                x += (b.w + GAP.side) * k;
            }
            at += (high(r) + GAP.over) * k;
        }
    }

    // Into the middle of the canvas, as large as it allows
    const [x0, x1, y0, y1] = [edge(boxes, -1), edge(boxes, 1), Math.min(...boxes.map((b) => b.y)), Math.max(...boxes.map((b) => b.y + b.h))];
    const scale = Math.min(GROW, (1 - 2 * MARGIN) / (x1 - x0), (1 - 2 * MARGIN) / ratio / (y1 - y0));
    const out = new Map();
    for (const b of boxes) {
        const { l, t, r, b: low } = b.i.ink;
        const w = (b.w * scale) / (r - l);
        const place = {
            x: 0.5 + (b.x - (x0 + x1) / 2) * scale - w * (b.flip ? 1 - r : l),
            y: 0.5 + ((b.y - (y0 + y1) / 2) * scale - (w / b.i.aspect) * t) * ratio,
            w, angle: 0, z: b.z,
        };
        if (b.flip) out.get(b.i.id).copies.push({ ...place, flip: true });
        else out.set(b.i.id, { ...place, copies: [] });
    }
    return out;
}

module.exports = { silhouette, partOf };
