'use strict';
// Fills the collage positions of imported Whering outfits from the export (positions_flutter: fractions of the canvas, angle in
// radians, z = layer).   node scripts/wardrobe-layout-import.js --db <hub.db> --export <dir> [--apply]
// Dry run by default (one transaction, rolled back). Only fills items whose place is empty, so arranged outfits are never
// overwritten. Needs migration 043. Prints counts only.
const fs = require('fs');
const path = require('path');
const db = require('../db');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const APPLY = args.includes('--apply');
if (!opt('db') || !opt('export')) { console.error('usage: node scripts/wardrobe-layout-import.js --db <hub.db> --export <dir> [--apply]'); process.exit(2); }
const outfits = JSON.parse(fs.readFileSync(path.join(opt('export'), 'outfits_lookbooks.json'), 'utf8')).outfits;

const conn = db.open(opt('db'));
const c = { outfits: 0, placed: 0, kept: 0, copies: 0, missing: 0 };
const tx = conn.transaction(() => {
    const outfitOf = conn.prepare("SELECT id FROM wardrobe_outfits WHERE source = 'whering' AND source_id = ?");
    const itemOf = conn.prepare("SELECT id FROM wardrobe_items WHERE source = 'whering' AND source_id = ?");
    const copiesOf = conn.prepare('UPDATE wardrobe_outfit_items SET extra = ? WHERE outfit_id = ? AND item_id = ? AND extra IS NULL AND x IS NOT NULL');
    const place = conn.prepare('UPDATE wardrobe_outfit_items SET x = ?, y = ?, w = ?, angle = ?, z = ? WHERE outfit_id = ? AND item_id = ? AND x IS NULL');
    for (const o of outfits) {
        const out = outfitOf.get(o.id);
        if (!out) { c.missing += 1; continue; }
        c.outfits += 1;
        const d = o.originalScreenDimensions || {};
        if (d.w && d.h) conn.prepare('UPDATE wardrobe_outfits SET canvas_ratio = ? WHERE id = ? AND canvas_ratio IS NULL').run(d.w / d.h, out.id);
        const seen = new Set();
        const extras = new Map();
        for (const p of o.pieces || []) {
            const it = itemOf.get(p.id);
            const f = p.positions_flutter;
            if (!it || !f || ![f.qx, f.qy, f.qw].every(Number.isFinite)) { c.missing += 1; continue; }
            const norm = Number.isFinite(f.angle) ? ((f.angle + Math.PI) % (2 * Math.PI)) - Math.PI : 0;
            if (seen.has(p.id)) {
                (extras.get(it.id) || extras.set(it.id, []).get(it.id)).push({ x: f.qx, y: f.qy, w: f.qw, angle: norm, z: Number.isFinite(f.z) ? Math.round(f.z) : 0, flip: false });
                continue;
            }
            seen.add(p.id);
            const r = place.run(f.qx, f.qy, f.qw, Number.isFinite(f.angle) ? ((f.angle + Math.PI) % (2 * Math.PI)) - Math.PI : 0, Number.isFinite(f.z) ? Math.round(f.z) : null, out.id, it.id);
            c[r.changes ? 'placed' : 'kept'] += 1;
        }
        for (const [iid, list] of extras) c.copies += copiesOf.run(JSON.stringify(list), out.id, iid).changes ? list.length : 0;
    }
    if (!APPLY) throw new Error('rollback');
});
try { tx(); } catch (e) { if (e.message !== 'rollback') throw e; }
console.log(`WARDROBE LAYOUT IMPORT (${APPLY ? 'APPLIED' : 'dry run, rolled back'})`, JSON.stringify(c));
