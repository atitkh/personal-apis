'use strict';
// Attaches the cut-out photos of a Whering export to the imported wardrobe items (matched by source id).
//   node scripts/wardrobe-photos-import.js --db <hub.db> --images <dir with <id>_nobg.png files> [--apply]
// Dry run by default: every file is read and checked as an image, nothing is written. Idempotent: an item that already has a
// photo is skipped. Prints counts only.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const photos = require('../services/wardrobePhotos');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const APPLY = args.includes('--apply');
if (!opt('db') || !opt('images')) { console.error('usage: node scripts/wardrobe-photos-import.js --db <hub.db> --images <dir> [--apply]'); process.exit(2); }

(async () => {
    const conn = db.open(opt('db'));
    const items = conn.prepare("SELECT id, source_id, photo FROM wardrobe_items WHERE source = 'whering'").all();
    const c = { items: items.length, stored: 0, already: 0, no_file: 0, failed: 0 };
    for (const it of items) {
        if (it.photo) { c.already += 1; continue; }
        const file = path.join(opt('images'), `${it.source_id}_nobg.png`);
        if (!fs.existsSync(file) || fs.statSync(file).size === 0) { c.no_file += 1; continue; }
        try {
            if (APPLY) await photos.store(conn, it.id, fs.readFileSync(file), 'wardrobe-import');
            else await require('../services/lib/pictures')(fs.readFileSync(file)).metadata();
            c.stored += 1;
        } catch (e) { c.failed += 1; }
    }
    const withPhoto = conn.prepare('SELECT COUNT(*) n FROM wardrobe_items WHERE photo IS NOT NULL').get().n;
    const files = fs.existsSync(photos.photoDir(conn)) ? fs.readdirSync(photos.photoDir(conn)).length : 0;
    console.log(`WARDROBE PHOTOS (${APPLY ? 'APPLIED' : 'dry run, nothing written'})`);
    console.log('result:', JSON.stringify(c), 'items with a photo now:', withPhoto, 'files in folder:', files);
    process.exit(c.failed || c.no_file ? 1 : 0);
})().catch((e) => { console.error(e.message); process.exit(1); });
