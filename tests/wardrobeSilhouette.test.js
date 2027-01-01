// services/wardrobeSilhouette.js: items go where they are worn, and nothing covers anything else. All shapes are invented.
const { silhouette, partOf } = require('../services/wardrobeSilhouette');

const RATIO = 0.625;
const margins = { l: 0.1, t: 0.15, r: 0.85, b: 0.9 };
// The drawn part has the given shape (width / height) in a picture with uneven margins
const make = (id, category, shape, ink = margins) => ({ id, category, name: category, ink, aspect: (shape * (ink.b - ink.t)) / (ink.r - ink.l) });
const KINDS = { hat: ['Hats', 0.9], topi: ['Hats', 2.1], tee: ['T-shirts', 1.07], shirt: ['Shirts', 1.04], hoodie: ['Hoodies and sweatshirts', 1.11], jacket: ['Jackets', 1.18], coat: ['Coats', 0.93], vest: ['Vests', 0.7],
    dress: ['Dresses', 0.5], jeans: ['Jeans', 0.5], shorts: ['Shorts', 1.18], shoes: ['Sports shoes', 2], derby: ['Dress shoes', 2.7], gloves: ['Gloves', 1.19], bag: ['Bags', 0.9], watch: ['Watches', 0.5] };
// The drawn parts on the canvas, y in widths of the canvas: name -> [boxes]
function lay(names, ratio = RATIO) {
    const items = names.map((n, i) => make(i + 1, ...KINDS[n]));
    const places = silhouette(items, ratio);
    const box = (p, i) => {
        const h = p.w / i.aspect;
        const [l, r] = p.flip ? [1 - i.ink.r, 1 - i.ink.l] : [i.ink.l, i.ink.r];
        return { x0: p.x + p.w * l, x1: p.x + p.w * r, y0: p.y / ratio + h * i.ink.t, y1: p.y / ratio + h * i.ink.b };
    };
    return Object.fromEntries(items.map((i, n) => { const p = places.get(i.id); return [`${names[n]}${names.indexOf(names[n]) === n ? '' : n}`, [p, ...p.copies].map((q) => box(q, i))]; }));
}
const covers = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1e-6 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 1e-6;
const middle = (b) => (b.x0 + b.x1) / 2;

test('hat, top, trousers and a mirrored pair of shoes, one below the other', () => {
    const { hat: [hat], tee: [tee], jeans: [jeans], shoes: [right, left] } = lay(['shoes', 'jeans', 'hat', 'tee']);
    for (const b of [hat, jeans]) expect(middle(b)).toBeCloseTo(middle(tee));
    expect((middle(left) + middle(right)) / 2).toBeCloseTo(middle(tee));
    expect(left.x1).toBeLessThan(right.x0);
    for (const [above, below, most] of [[hat, tee, 0.03], [tee, jeans, 0.01], [jeans, right, 0.03]]) {
        expect(below.y0 - above.y1).toBeGreaterThan(0);
        expect(below.y0 - above.y1).toBeLessThan(most);
    }
    expect(hat.x1 - hat.x0).toBeLessThan(0.19);
});

test('the innermost layer is worn, the others hang beside it, below the hat', () => {
    const r = lay(['jacket', 'hat', 'hoodie', 'tee', 'jeans', 'gloves', 'shoes']);
    expect(middle(r.tee[0])).toBeCloseTo(middle(r.jeans[0]));
    for (const n of ['hoodie', 'jacket', 'gloves']) {
        expect(r[n][0].x0).toBeGreaterThan(r.tee[0].x1);
        expect(r[n][0].y0).toBeGreaterThan(r.hat[0].y1);
    }
    expect(r.jacket[0].y0).toBeGreaterThan(r.hoodie[0].y1);
    const { vest: [vest], jacket: [jacket] } = lay(['shirt', 'vest', 'jacket', 'jeans']);
    expect(vest.x1 - vest.x0).toBeLessThan((jacket.x1 - jacket.x0) * 0.75);
    const alone = lay(['jacket', 'jeans', 'shoes']);
    expect(middle(alone.jacket[0])).toBeCloseTo(middle(alone.jeans[0]));
});

test('nothing covers anything and nothing leaves the canvas, in any outfit', () => {
    const outfits = [];
    for (const head of [[], ['hat'], ['topi'], ['hat', 'topi']]) for (const body of [[], ['tee'], ['shirt', 'jacket'], ['tee', 'hoodie', 'coat'], ['dress'], ['dress', 'jacket'], ['shirt', 'vest', 'jacket', 'coat'], ['jacket']]) {
        for (const legs of [[], ['jeans'], ['shorts'], ['jeans', 'shorts']]) for (const feet of [[], ['shoes'], ['derby'], ['shoes', 'derby']]) for (const more of [[], ['bag'], ['gloves', 'bag', 'watch']]) {
            const all = [...head, ...body, ...legs, ...feet, ...more];
            if (all.length) outfits.push(all);
        }
    }
    const wrong = [];
    for (const names of outfits) for (const ratio of [RATIO, 1, 1.6]) {
        const boxes = Object.values(lay(names, ratio)).flat();
        const bad = boxes.some((b, i) => boxes.slice(i + 1).some((c) => covers(b, c))) || boxes.some((b) => !(b.x0 > 0.03 && b.x1 < 0.97 && b.y0 * ratio > 0.03 && b.y1 * ratio < 0.97 && b.x1 - b.x0 > 0.01));
        if (bad) wrong.push(`${names.join('+')} ${ratio}`);
    }
    expect(outfits.length).toBeGreaterThan(1000);
    expect(wrong).toEqual([]);
});

test('parts by category, and by name when the category says nothing', () => {
    const of = (category, name) => { const p = partOf({ category, name }); return p.part === 'top' ? p.layer : p.part; };
    expect(['Sports shoes', 'Jeans', 'Hats', 'Dresses', 'Jackets', 'T-shirts', 'Flats', 'Sports bottoms', 'Hoodies and sweatshirts', 'Sports tops', 'Shirts', 'Vests', 'Gloves', 'Dress shoes', 'Short-sleeved shirts', 'Flat caps', 'Waistcoats', 'Ties'].map((c) => of(c)))
        .toEqual(['shoes', 'bottom', 'hat', 'full', 5, 1, 'shoes', 'bottom', 3, 1, 2, 4, 'small', 'shoes', 2, 'hat', 4, 'small']);
    expect([of('Traditional', 'Suruwal, grey'), of('Traditional', 'Kurta, white'), of('Traditional', 'Dhaka vest'), of(null, 'Thing')]).toEqual(['bottom', 2, 4, 2]);
});
