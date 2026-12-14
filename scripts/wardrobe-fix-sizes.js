'use strict';
// One-off repair: the first Whering import stored sizes as "[object Object]". Sets the real size from the export (the
// `size` text inside each size object) or clears the field when the export has none. Touches only items whose size is
// exactly "[object Object]", only the size field, through the normal service (so each change is a revision).
//   node scripts/wardrobe-fix-sizes.js --db <hub.db> --export <dir> [--apply] [--actor name]
// Dry run by default (rolled back). Prints counts only.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const wardrobe = require('../services/wardrobe');

const args = process.argv.slice(2);
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const APPLY = args.includes('--apply');
const ACTOR = arg('--actor') || 'size-fix';
const file = arg('--db');
const dir = arg('--export');
if (!file || !dir) { console.error('usage: node scripts/wardrobe-fix-sizes.js --db <hub.db> --export <dir> [--apply]'); process.exit(2); }
process.env.HUB_DB_FILE = path.resolve(file);

const sizeOf = (list) => [...new Set((Array.isArray(list) ? list : []).map((x) => (x && typeof x === 'object' ? x.size : x)).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))].join(', ') || null;
const pieces = JSON.parse(fs.readFileSync(path.join(dir, 'pieces.json'), 'utf8'));
const bySource = new Map(pieces.map((p) => [String(p.id), sizeOf(p.size)]));

const conn = db.get();
const rows = conn.prepare("SELECT id, source, source_id FROM wardrobe_items WHERE size = '[object Object]'").all();
const out = { found: rows.length, set: 0, cleared: 0, no_source: 0 };
const run = conn.transaction(() => {
    for (const r of rows) {
        if (r.source !== 'whering' || !bySource.has(String(r.source_id))) { out.no_source += 1; continue; }
        const size = bySource.get(String(r.source_id));
        wardrobe.updateItem(conn, r.id, { size }, ACTOR, { note: 'Repair of the import: size was stored as [object Object]' });
        if (size) out.set += 1; else out.cleared += 1;
    }
    if (!APPLY) throw new Error('DRY_RUN');
});
try { run(); } catch (e) { if (e.message !== 'DRY_RUN') { console.error('failed:', e.message); process.exit(1); } }
console.log(APPLY ? 'applied' : 'dry run (nothing changed)', JSON.stringify(out));
db.close();
