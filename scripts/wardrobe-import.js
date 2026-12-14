'use strict';
// Imports an export of a Whering wardrobe (pieces.json, outfits_lookbooks.json, classes.json) into the wardrobe domain.
//   node scripts/wardrobe-import.js --db <hub.db> --export <dir> [--apply] [--actor name]
// Dry run by default: everything is done and checked in ONE transaction, then rolled back. Idempotent: an item or outfit whose
// source id is already filed (source 'whering') is left alone. Photos are not imported here (a later batch). Prints counts only.
// Needs migration 042 (start the updated hub once, or db.open, before running it).
const fs = require('fs');
const path = require('path');
const db = require('../db');
const wardrobe = require('../services/wardrobe');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const APPLY = args.includes('--apply');
const ACTOR = opt('actor') || 'wardrobe-import';
const SOURCE = 'whering';
if (!opt('db') || !opt('export')) { console.error('usage: node scripts/wardrobe-import.js --db <hub.db> --export <dir> [--apply] [--actor name]'); process.exit(2); }

const read = (f) => JSON.parse(fs.readFileSync(path.join(opt('export'), f), 'utf8'));
const pieces = read('pieces.json');
const outfits = read('outfits_lookbooks.json').outfits;
const classes = read('classes.json');

// Whering's category words, made readable. Unknown ones keep their own words.
const CATEGORY = {
    tshirts: 'T-shirts', 'hoodies-and-sweatshirts': 'Hoodies and sweatshirts', jackets: 'Jackets', shirts: 'Shirts', 'sports-bottoms': 'Sports bottoms',
    trousers: 'Trousers', 'short-trousers': 'Shorts', 'sports-tops': 'Sports tops', 'sports-shoes': 'Sports shoes', vests: 'Vests', hats: 'Hats',
    dresses: 'Dresses', 'all-jeans': 'Jeans', coats: 'Coats', jumpers: 'Jumpers', flats: 'Flats', scarves: 'Scarves',
};
const words = (s) => String(s || '').replace(/[-_]+/g, ' ').trim();
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const dayOf = (ms) => (Number.isFinite(ms) ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(ms)) : null);
const uniq = (a) => [...new Set(a.filter(Boolean))];

// Whering stores sizes as a list of objects ({ category, gender, size, size_country }); the readable size is each object's `size` text.
function sizeOf(list) {
    const sizes = (Array.isArray(list) ? list : []).map((x) => (x && typeof x === 'object' ? x.size : x)).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
    return [...new Set(sizes)].join(', ') || null;
}

function itemInput(p) {
    const taxonomy = classes.taxonomies[p.id];
    const slot = classes.slots[p.id];
    const colours = uniq((p.colours || []).map((c) => c.name));
    const type = cap(words(taxonomy || CATEGORY[classes.categories[p.id]] || 'Item'));
    return {
        name: `${type}${colours.length ? `, ${colours.slice(0, 2).join(' and ').toLowerCase()}` : ''}`.slice(0, 120),
        category: CATEGORY[classes.categories[p.id]] || cap(words(classes.categories[p.id])) || null,
        colours,
        occasions: uniq(p.occasions || []),
        fabrics: uniq(p.fabric || []),
        tags: uniq([...(p.attributes || []), taxonomy, slot]),
        size: sizeOf(p.size),
        brand: p.brand || null,
        price: typeof p.price === 'number' && p.price > 0 ? p.price : null,
        source: SOURCE,
        source_id: p.id,
    };
}

function run(conn) {
    const have = (table, sid) => conn.prepare(`SELECT id FROM ${table} WHERE source = ? AND source_id = ?`).get(SOURCE, sid);
    const idOf = new Map();
    const c = { items_new: 0, items_kept: 0, outfits_new: 0, outfits_kept: 0, outfit_links: 0, outfit_pieces_unknown: 0, never_worn: 0 };
    for (const p of pieces) {
        const row = have('wardrobe_items', p.id);
        if (row) { idOf.set(p.id, row.id); c.items_kept += 1; continue; }
        const made = wardrobe.createItem(conn, itemInput(p), ACTOR);
        conn.prepare('UPDATE wardrobe_items SET worn_count = ?, last_worn_on = ? WHERE id = ?').run(Number(p.worn_count) || 0, dayOf(p.last_worn), made.id);
        if (!(Number(p.worn_count) > 0)) c.never_worn += 1;
        idOf.set(p.id, made.id);
        c.items_new += 1;
    }
    for (const o of outfits) {
        if (have('wardrobe_outfits', o.id)) { c.outfits_kept += 1; continue; }
        const ids = (o.pieces || []).map((x) => idOf.get(x.id)).filter(Boolean);
        c.outfit_pieces_unknown += (o.pieces || []).length - ids.length;
        const made = wardrobe.createOutfit(conn, { name: o.name || null, source: SOURCE, source_id: o.id, items: ids }, ACTOR);
        conn.prepare('UPDATE wardrobe_outfits SET worn_count = ?, last_worn_on = ? WHERE id = ?').run(Number(o.worn_count) || 0, dayOf(o.last_worn), made.id);
        c.outfit_links += ids.length;
        c.outfits_new += 1;
    }
    const n = (sql) => conn.prepare(sql).get().n;
    const after = {
        items: n('SELECT COUNT(*) n FROM wardrobe_items'), outfits: n('SELECT COUNT(*) n FROM wardrobe_outfits'),
        membership: n('SELECT COUNT(*) n FROM wardrobe_outfit_items'), no_category: n('SELECT COUNT(*) n FROM wardrobe_items WHERE category IS NULL'),
        revisions: n('SELECT COUNT(*) n FROM wardrobe_item_revisions'),
    };
    // Invariants: every export row is filed once; every outfit member exists; every item has a category.
    const problems = [];
    if (n("SELECT COUNT(*) n FROM wardrobe_items WHERE source = 'whering'") !== pieces.length) problems.push('not every piece is filed once');
    if (n("SELECT COUNT(*) n FROM wardrobe_outfits WHERE source = 'whering'") !== outfits.length) problems.push('not every outfit is filed once');
    if (after.no_category) problems.push(`${after.no_category} items without a category`);
    if (c.outfit_pieces_unknown) problems.push(`${c.outfit_pieces_unknown} outfit pieces are not in the export`);
    return { c, after, problems };
}

const conn = db.open(opt('db'));
const tx = conn.transaction(() => {
    const r = run(conn);
    if (r.problems.length) { r.failed = true; }
    if (!APPLY || r.failed) throw Object.assign(new Error('rollback'), { result: r });
    return r;
});
let result;
try { result = tx(); } catch (e) { if (!e.result) throw e; result = e.result; }
console.log(`WARDROBE IMPORT (${APPLY && !result.failed ? 'APPLIED' : 'dry run, rolled back'})`);
console.log('export:', `pieces=${pieces.length} outfits=${outfits.length}`);
console.log('result:', JSON.stringify(result.c));
console.log('after: ', JSON.stringify(result.after));
console.log('categories used:', JSON.stringify(Object.fromEntries(Object.entries(Object.values(classes.categories).reduce((m, k) => ({ ...m, [k]: (m[k] || 0) + 1 }), {})).map(([k, v]) => [CATEGORY[k] || k, v]))));
console.log(result.problems.length ? `problems: ${result.problems.join('; ')}` : 'invariants: ok');
if (result.failed) process.exit(1);
