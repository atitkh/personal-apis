// Wardrobe: the clothes and outfits the user owns, and a log of when each one was worn.
//
// MODEL (migration 042)
//   wardrobe_items           one row per item: name, category, colours/occasions/fabrics/tags (JSON arrays), size, brand,
//                            price, notes, status (active | retired), worn_count, last_worn_on, photo, source, current_rev.
//   wardrobe_item_revisions  every change to an item's editable fields and status (rev 1 = as first filed, never rewritten).
//   wardrobe_outfits         a named combination; wardrobe_outfit_items is its membership.
//   wardrobe_wear            one row per wear, against exactly one item or one outfit.
//
// STATUS: active <-> retired. Retiring hides an item only. deleteItem (dashboard only, never MCP) removes a retired item that was
//   never worn, is in no outfit and has no pending proposal; deleteOutfit removes an outfit and keeps its items.
// WEAR: a wear bumps worn_count and moves last_worn_on forward, never back. An outfit wear bumps the outfit and every
//   item in it, once each, in one transaction. A wear without a date is dated in the hub time zone.
//
// CALLER: every write takes an actor string (who did it); it is stored on the row and in the revision.
const { HubError } = require('./errors');
const { text, oneOf, toId } = require('./lib/validate');
const { needRow, commitRevision } = require('./lib/revisions');
const { limitOrDefault, clampOffset } = require('./lib/listing');
const { hubTz } = require('./lib/tz');

class WardrobeError extends HubError {
    constructor(status, code, message, extra) {
        super(status, code, message);
        if (extra) this.extra = extra;
    }
}

const bad = (code, message, status = 400, extra) => new WardrobeError(status, code, message, extra);
const notFound = (what, id) => bad('not_found', `There is no ${what} ${String(id).slice(0, 20)}.`, 404);
const REVISIONS = { table: 'wardrobe_items', revTable: 'wardrobe_item_revisions', fk: 'item_id' };
const LISTS = ['colours', 'occasions', 'fabrics', 'tags'];
const EDITABLE = ['name', 'category', 'colours', 'occasions', 'fabrics', 'tags', 'size', 'brand', 'price', 'notes'];
const SNAPSHOT = [...EDITABLE, 'status'];
const STATUSES = ['active', 'retired'];
const BLANK = { name: null, category: null, colours: [], occasions: [], fabrics: [], tags: [], size: null, brand: null, price: null, notes: null };
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LIST_MAX = 200;
const LIST_ENTRIES = 30;
const OUTFIT_ITEMS_MAX = 50;

const stamp = (now) => (now ? new Date(now) : new Date()).toISOString();
const who = (actor) => String(actor || 'unknown');
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

/* ---------- cleaners ---------- */

// Words for colours, occasions, fabrics and tags: trimmed, lower-cased, no repeats.
function cleanList(v, name) {
    if (v == null) return [];
    if (!Array.isArray(v)) throw bad('bad_list', `${name} must be a list of words.`, 400, { field: name });
    const out = [];
    for (const x of v) {
        const s = text(bad, x, name, 40, { collapse: true, field: true });
        if (s && !out.includes(s.toLowerCase())) out.push(s.toLowerCase());
    }
    if (out.length > LIST_ENTRIES) throw bad('too_many', `${name} holds at most ${LIST_ENTRIES} entries.`, 400, { field: name });
    return out;
}

// A price of 0 or more, rounded to pence; blank means none.
function cleanPrice(v) {
    if (v == null || v === '') return null;
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    if (!Number.isFinite(n) || n < 0 || n > 1e9) throw bad('bad_price', 'price must be a number of 0 or more.', 400, { field: 'price' });
    return Math.round(n * 100) / 100;
}

// A real calendar date as YYYY-MM-DD; blank means none.
function cleanDate(v, name) {
    if (v == null || v === '') return null;
    const m = DATE_RE.exec(String(v));
    const d = m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (!d || d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
        throw bad('bad_date', `${name} must be a date like 2026-12-13.`, 400, { field: name });
    }
    return String(v);
}

// Where an item or outfit came from, when it was imported: both optional text.
function sourceOf(given) {
    return {
        source: text(bad, given.source, 'source', 40, { field: true }),
        source_id: text(bad, given.source_id, 'source_id', 200, { field: true }),
    };
}

// The fields in `input` that are present, cleaned, over `base`. An absent key keeps its base value.
function build(input, base) {
    const out = { ...base };
    const has = (k) => input[k] !== undefined;
    if (has('name')) {
        out.name = text(bad, input.name, 'name', 120, { collapse: true, field: true });
        if (!out.name) throw bad('bad_name', 'name is required.', 400, { field: 'name' });
    }
    if (has('category')) out.category = text(bad, input.category, 'category', 40, { collapse: true, field: true });
    if (has('size')) out.size = text(bad, input.size, 'size', 20, { collapse: true, field: true });
    if (has('brand')) out.brand = text(bad, input.brand, 'brand', 80, { collapse: true, field: true });
    if (has('notes')) out.notes = text(bad, input.notes, 'notes', 2000, { field: true });
    for (const k of LISTS) if (has(k)) out[k] = cleanList(input[k], k);
    if (has('price')) out.price = cleanPrice(input.price);
    return out;
}

/* ---------- rows ---------- */

// The snapshot-able fields of a row, with the list columns parsed.
function fieldsOf(row) {
    const out = {};
    for (const k of SNAPSHOT) out[k] = LISTS.includes(k) ? JSON.parse(row[k] || '[]') : (row[k] ?? null);
    return out;
}

// The same fields with the lists as JSON text, ready to store.
function stored(f) {
    return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, LISTS.includes(k) ? JSON.stringify(v) : v]));
}

// An item as callers see it.
function shape(row) {
    return {
        id: row.id,
        ...fieldsOf(row),
        worn_count: row.worn_count,
        last_worn_on: row.last_worn_on,
        photo: row.photo,
        source: row.source,
        current_rev: row.current_rev,
        created_at: row.created_at,
        updated_at: row.updated_at,
        updated_by: row.updated_by,
    };
}

function outfitShape(db, row) {
    const items = db.prepare(`SELECT i.id, i.name, i.category, i.status, i.photo, oi.x, oi.y, oi.w, oi.angle, oi.z, oi.extra FROM wardrobe_outfit_items oi
        JOIN wardrobe_items i ON i.id = oi.item_id WHERE oi.outfit_id = ? ORDER BY lower(i.name), i.id`).all(row.id);
    return {
        id: row.id,
        name: row.name,
        notes: row.notes,
        worn_count: row.worn_count,
        last_worn_on: row.last_worn_on,
        source: row.source,
        canvas_ratio: row.canvas_ratio,
        items: items.map(({ extra, ...i }) => ({ ...i, copies: extra ? JSON.parse(extra) : [] })),
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

const needItem = (db, id) => needRow(db, 'wardrobe_items', id, () => notFound('wardrobe item', id));
const needOutfit = (db, id) => needRow(db, 'wardrobe_outfits', id, () => notFound('outfit', id));

// Stores the item as it is now as its next revision. Every change ends here.
const commit = (db, id, meta) => commitRevision(db, REVISIONS, id, meta, fieldsOf);

// Today's date in the hub time zone, as YYYY-MM-DD.
function localDate(db, now) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: hubTz(db, now), year: 'numeric', month: '2-digit', day: '2-digit' })
        .format(now ? new Date(now) : new Date());
}

/* ---------- items ---------- */

function createItem(db, input, actor, { now } = {}) {
    const given = input || {};
    const f = build(given, BLANK);
    if (!f.name) throw bad('bad_name', 'name is required.', 400, { field: 'name' });
    const src = sourceOf(given);
    return db.transaction(() => {
        if (src.source_id) {
            const dup = db.prepare('SELECT id FROM wardrobe_items WHERE source IS ? AND source_id = ?').get(src.source, src.source_id);
            if (dup) throw bad('duplicate', 'That source id is already filed.', 409, { id: dup.id });
        }
        const at = stamp(now);
        const cols = [...EDITABLE, 'source', 'source_id', 'current_rev', 'created_at', 'updated_at', 'updated_by'];
        const row = { ...stored(pick(f, EDITABLE)), source: src.source, source_id: src.source_id, current_rev: 0, created_at: at, updated_at: at, updated_by: who(actor) };
        const id = Number(db.prepare(`INSERT INTO wardrobe_items (${cols.join(', ')}) VALUES (${cols.map((k) => `@${k}`).join(', ')})`).run(row).lastInsertRowid);
        commit(db, id, { source: 'create', actor });
        return shape(needItem(db, id));
    })();
}

// Changes the editable fields. A change that alters nothing files no revision.
function updateItem(db, id, input, actor, { note } = {}) {
    const given = input || {};
    if (!EDITABLE.some((k) => given[k] !== undefined)) throw bad('bad_request', `Send at least one of: ${EDITABLE.join(', ')}.`);
    const revNote = text(bad, note, 'note', 200, { field: true });
    return db.transaction(() => {
        const row = needItem(db, id);
        const before = fieldsOf(row);
        const f = build(given, before);
        if (!f.name) throw bad('bad_name', 'name is required.', 400, { field: 'name' });
        const changed = EDITABLE.some((k) => JSON.stringify(f[k]) !== JSON.stringify(before[k]));
        if (!changed) return shape(row);
        db.prepare(`UPDATE wardrobe_items SET ${EDITABLE.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`)
            .run({ ...stored(pick(f, EDITABLE)), id: row.id });
        commit(db, row.id, { source: 'edit', actor, note: revNote });
        return shape(needItem(db, id));
    })();
}

// An item with the outfits it is in.
function getItem(db, id) {
    const row = needItem(db, id);
    const outfits = db.prepare(`SELECT o.id, o.name FROM wardrobe_outfit_items oi
        JOIN wardrobe_outfits o ON o.id = oi.outfit_id WHERE oi.item_id = ? ORDER BY o.id`).all(row.id);
    return { ...shape(row), outfits };
}

// Filters: status (default active; 'all' for both), category, colour, occasion, never_worn, q (name, tags, notes),
// limit (default 50, max 200) and offset. Ordered by name.
// The WHERE clause and its arguments for the item filters. No paging.
// Items that lack a detail, for the "needs details" filter.
const MISSING = {
    brand: "(brand IS NULL OR brand = '')",
    size: "(size IS NULL OR size = '')",
    price: 'price IS NULL',
    fabrics: "fabrics = '[]'",
};

function itemWhere(db, opts = {}) {
    const where = [];
    const args = {};
    const status = opts.status == null || opts.status === '' ? 'active' : opts.status;
    oneOf(bad, status, 'status', [...STATUSES, 'all']);
    if (status !== 'all') { where.push('status = @status'); args.status = status; }
    const category = text(bad, opts.category, 'category', 40, { collapse: true, field: true });
    if (category) { where.push('lower(category) = lower(@category)'); args.category = category; }
    const colour = text(bad, opts.colour, 'colour', 40, { collapse: true, field: true });
    if (colour) { where.push('EXISTS (SELECT 1 FROM json_each(wardrobe_items.colours) WHERE value = @colour)'); args.colour = colour.toLowerCase(); }
    const occasion = text(bad, opts.occasion, 'occasion', 40, { collapse: true, field: true });
    if (occasion) { where.push('EXISTS (SELECT 1 FROM json_each(wardrobe_items.occasions) WHERE value = @occasion)'); args.occasion = occasion.toLowerCase(); }
    if ([true, 'true', '1', 1].includes(opts.never_worn)) where.push('worn_count = 0');
    if (opts.missing != null && opts.missing !== '') {
        const field = oneOf(bad, String(opts.missing), 'missing', Object.keys(MISSING));
        where.push(MISSING[field]);
    }
    const q = text(bad, opts.q, 'q', 200, { collapse: true, field: true });
    if (q) {
        searchWords(q).forEach((word, i) => {
            where.push(`(${itemWordSql('wardrobe_items', `q${i}`)})`);
            args[`q${i}`] = word;
        });
    }
    return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', args };
}

// Items that match the filters, by name, one page.
function listItems(db, opts = {}) {
    const { where, args } = itemWhere(db, opts);
    args.limit = limitOrDefault(opts.limit, 50, LIST_MAX);
    args.offset = clampOffset(opts.offset);
    return db.prepare(`SELECT * FROM wardrobe_items ${where} ORDER BY lower(name), id LIMIT @limit OFFSET @offset`).all(args).map((row) => shape(row));
}

// How many items match the filters, ignoring the paging.
function countItems(db, opts = {}) {
    const { where, args } = itemWhere(db, opts);
    return db.prepare(`SELECT COUNT(*) AS n FROM wardrobe_items ${where}`).get(args).n;
}

function setStatus(db, id, to, actor, note) {
    const revNote = text(bad, note, 'note', 200, { field: true });
    return db.transaction(() => {
        const row = needItem(db, id);
        if (row.status === to) throw bad('no_change', `Item ${row.id} is already ${to}.`, 409);
        db.prepare('UPDATE wardrobe_items SET status = ? WHERE id = ?').run(to, row.id);
        commit(db, row.id, { source: to === 'retired' ? 'retire' : 'restore', actor, note: revNote });
        return shape(needItem(db, id));
    })();
}

const retireItem = (db, id, actor, opts = {}) => setStatus(db, id, 'retired', actor, opts.note);
const restoreItem = (db, id, actor, opts = {}) => setStatus(db, id, 'active', actor, opts.note);

/* ---------- outfits ---------- */

// Replaces the membership of one outfit. Every id must name an existing item; nothing changes if one does not.
function setMembership(db, outfitId, ids) {
    if (!Array.isArray(ids)) throw bad('bad_items', 'items must be a list of item ids.', 400, { field: 'items' });
    const unique = [...new Set(ids.map((v) => toId(v)))];
    if (unique.includes(null)) throw bad('bad_items', 'Every entry in items must be an item id.', 400, { field: 'items' });
    if (unique.length > OUTFIT_ITEMS_MAX) throw bad('too_many', `An outfit holds at most ${OUTFIT_ITEMS_MAX} items.`, 400, { field: 'items' });
    for (const iid of unique) {
        if (!db.prepare('SELECT 1 FROM wardrobe_items WHERE id = ?').get(iid)) throw notFound('wardrobe item', iid);
    }
    // An item that stays keeps its place in the collage.
    const kept = new Map(db.prepare('SELECT * FROM wardrobe_outfit_items WHERE outfit_id = ?').all(outfitId).map((r) => [r.item_id, r]));
    db.prepare('DELETE FROM wardrobe_outfit_items WHERE outfit_id = ?').run(outfitId);
    const insert = db.prepare(`INSERT INTO wardrobe_outfit_items (outfit_id, item_id, x, y, w, angle, z, extra)
        VALUES (@outfit_id, @item_id, @x, @y, @w, @angle, @z, @extra)`);
    for (const iid of unique) {
        const k = kept.get(iid) || {};
        insert.run({ outfit_id: outfitId, item_id: iid, x: k.x ?? null, y: k.y ?? null, w: k.w ?? null, angle: k.angle ?? null, z: k.z ?? null, extra: k.extra ?? null });
    }
}

const COPIES_MAX = 5;
function cleanCopies(list) {
    if (list == null) return [];
    if (!Array.isArray(list) || list.length > COPIES_MAX) throw bad('bad_layout', `copies must be a list of at most ${COPIES_MAX} places.`, 400, { field: 'copies' });
    return list.map((c) => ({
        x: num(c && c.x, 'copies.x', -1, 2), y: num(c && c.y, 'copies.y', -1, 2), w: num(c && c.w, 'copies.w', 0.02, 2),
        angle: c.angle == null ? 0 : num(c.angle, 'copies.angle', -7, 7),
        z: c.z == null ? 0 : Math.round(num(c.z, 'copies.z', -1000, 1000)),
        flip: c.flip === true,
    }));
}

const LAYOUT_RATIO = { min: 0.2, max: 5 };
const num = (v, field, lo, hi) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw bad('bad_layout', `${field} must be a number from ${lo} to ${hi}.`, 400, { field });
    return v;
};

// Saves where the items sit. layout = [{ item_id, x, y, w, angle?, z? }] for items already in the outfit; an entry with
// x null clears that item's place (it goes back to the automatic stack). canvas_ratio is optional. Nothing changes on error.
function setOutfitLayout(db, id, layout, { canvas_ratio } = {}) {
    if (!Array.isArray(layout)) throw bad('bad_layout', 'layout must be a list.', 400, { field: 'layout' });
    return db.transaction(() => {
        const row = needOutfit(db, id);
        const upd = db.prepare('UPDATE wardrobe_outfit_items SET x = @x, y = @y, w = @w, angle = @angle, z = @z, extra = @extra WHERE outfit_id = @o AND item_id = @i');
        for (const e of layout) {
            const iid = toId(e && e.item_id);
            if (iid == null) throw bad('bad_layout', 'Every layout entry needs an item_id.', 400, { field: 'layout' });
            const clear = e.x == null;
            const copies = clear ? [] : cleanCopies(e.copies);
            const r = upd.run({
                extra: copies.length ? JSON.stringify(copies) : null,
                o: row.id, i: iid,
                x: clear ? null : num(e.x, 'x', -1, 2),
                y: clear ? null : num(e.y, 'y', -1, 2),
                w: clear ? null : num(e.w, 'w', 0.02, 2),
                angle: clear || e.angle == null ? null : num(e.angle, 'angle', -7, 7),
                z: clear || e.z == null ? null : Math.round(num(e.z, 'z', -1000, 1000)),
            });
            if (!r.changes) throw bad('not_in_outfit', `Item ${iid} is not in this outfit.`, 400, { field: 'layout' });
        }
        if (canvas_ratio !== undefined) {
            db.prepare('UPDATE wardrobe_outfits SET canvas_ratio = ? WHERE id = ?').run(canvas_ratio === null ? null : num(canvas_ratio, 'canvas_ratio', LAYOUT_RATIO.min, LAYOUT_RATIO.max), row.id);
        }
        db.prepare('UPDATE wardrobe_outfits SET updated_at = ? WHERE id = ?').run(stamp(), row.id);
        return outfitShape(db, needOutfit(db, row.id));
    })();
}

function createOutfit(db, input, actor, { now } = {}) {
    const given = input || {};
    const fields = {
        name: text(bad, given.name, 'name', 120, { collapse: true, field: true }),
        notes: text(bad, given.notes, 'notes', 2000, { field: true }),
    };
    const src = sourceOf(given);
    return db.transaction(() => {
        if (src.source_id) {
            const dup = db.prepare('SELECT id FROM wardrobe_outfits WHERE source IS ? AND source_id = ?').get(src.source, src.source_id);
            if (dup) throw bad('duplicate', 'That source id is already filed.', 409, { id: dup.id });
        }
        const at = stamp(now);
        const id = Number(db.prepare(`INSERT INTO wardrobe_outfits (name, notes, source, source_id, created_at, updated_at)
            VALUES (@name, @notes, @source, @source_id, @at, @at)`).run({ ...fields, ...src, at }).lastInsertRowid);
        if (given.items != null) setMembership(db, id, given.items);
        return outfitShape(db, needOutfit(db, id));
    })();
}

function setOutfitItems(db, id, ids) {
    return db.transaction(() => {
        const row = needOutfit(db, id);
        setMembership(db, row.id, ids);
        db.prepare('UPDATE wardrobe_outfits SET updated_at = ? WHERE id = ?').run(stamp(), row.id);
        return outfitShape(db, row);
    })();
}

// Removes an item for good. Only a retired item that was never worn, is in no outfit and has no pending proposal: anything
// else keeps its history. Resolves to { id, photo } so the caller can drop the photo file. Dashboard only.
function deleteItem(db, id) {
    return db.transaction(() => {
        const row = needItem(db, id);
        if (row.status !== 'retired') throw bad('not_retired', 'Retire the item first: only a retired item can be deleted.', 409);
        const wears = db.prepare('SELECT count(*) n FROM wardrobe_wear WHERE item_id = ?').get(row.id).n;
        if (wears > 0 || row.worn_count > 0) throw bad('has_history', 'This item has been worn, so it stays (retired) to keep the wear history.', 409);
        const inOutfits = db.prepare('SELECT count(*) n FROM wardrobe_outfit_items WHERE item_id = ?').get(row.id).n;
        if (inOutfits > 0) throw bad('in_outfits', `This item is in ${inOutfits} outfit${inOutfits === 1 ? '' : 's'}. Take it out of them first.`, 409);
        const pending = db.prepare("SELECT count(*) n FROM wardrobe_proposals WHERE item_id = ? AND status = 'pending' AND kind <> 'delete_item'").get(row.id).n;
        if (pending > 0) throw bad('has_proposals', 'There is a suggestion waiting for this item. Decide it first.', 409);
        db.prepare('DELETE FROM wardrobe_items WHERE id = ?').run(row.id);
        return { id: row.id, photo: row.photo || null };
    })();
}

// Removes an outfit and its wear log entries; the items in it stay. Dashboard only.
function deleteOutfit(db, id) {
    return db.transaction(() => {
        const row = needOutfit(db, id);
        db.prepare('DELETE FROM wardrobe_outfits WHERE id = ?').run(row.id);
        return { id: row.id };
    })();
}

// Outfits (other than excludeId) whose items are exactly these ids: [{ id, name }]. An empty list matches nothing.
function outfitsWithSameItems(db, ids, excludeId = null) {
    const set = [...new Set((Array.isArray(ids) ? ids : []).map((v) => toId(v)).filter((v) => v != null))];
    if (!set.length) return [];
    return db.prepare(`SELECT o.id, o.name FROM wardrobe_outfits o
        WHERE o.id IS NOT ? AND (SELECT COUNT(*) FROM wardrobe_outfit_items i WHERE i.outfit_id = o.id) = ?
        AND NOT EXISTS (SELECT 1 FROM wardrobe_outfit_items i WHERE i.outfit_id = o.id AND i.item_id NOT IN (${set.map(() => '?').join(',')}))
        ORDER BY o.id`).all(excludeId, set.length, ...set);
}

function getOutfit(db, id) {
    const outfit = outfitShape(db, needOutfit(db, id));
    return { ...outfit, same_items_as: outfitsWithSameItems(db, outfit.items.map((i) => i.id), outfit.id) };
}

// How many outfits match q, ignoring the paging.
// Text search: the query is split into words and each word has to be found. A size matches only as the whole word,
// or "m" would match nearly everything.
const ITEM_TEXT = ['name', 'category', 'colours', 'occasions', 'fabrics', 'tags', 'brand', 'notes'];
const searchWords = (q) => q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
// One word against the text of one item; `t` is the table or alias, `p` the bound parameter.
const itemWordSql = (t, p) => [...ITEM_TEXT.map((c) => `instr(lower(coalesce(${t}.${c}, '')), @${p}) > 0`), `lower(coalesce(${t}.size, '')) = @${p}`].join(' OR ');

// An outfit matches a word in its name or notes, or in the text of one of its items.
function outfitMatch(q) {
    const args = {};
    const sql = searchWords(q).map((word, i) => {
        args[`q${i}`] = word;
        return `(instr(lower(name), @q${i}) > 0 OR instr(lower(coalesce(notes, '')), @q${i}) > 0
            OR EXISTS (SELECT 1 FROM wardrobe_outfit_items oi JOIN wardrobe_items wi ON wi.id = oi.item_id WHERE oi.outfit_id = wardrobe_outfits.id AND (${itemWordSql('wi', `q${i}`)})))`;
    }).join(' AND ');
    return { sql, args };
}

function countOutfits(db, opts = {}) {
    const q = text(bad, opts.q, 'q', 200, { collapse: true, field: true });
    if (!q) return db.prepare('SELECT COUNT(*) AS n FROM wardrobe_outfits').get().n;
    const match = outfitMatch(q);
    return db.prepare(`SELECT COUNT(*) AS n FROM wardrobe_outfits WHERE ${match.sql}`).get(match.args).n;
}

function listOutfits(db, opts = {}) {
    const args = {};
    const q = text(bad, opts.q, 'q', 200, { collapse: true, field: true });
    let where = '';
    if (q) {
        const match = outfitMatch(q);
        where = `WHERE ${match.sql}`;
        Object.assign(args, match.args);
    }
    args.limit = limitOrDefault(opts.limit, 50, LIST_MAX);
    args.offset = clampOffset(opts.offset);
    const rows = db.prepare(`SELECT * FROM wardrobe_outfits ${where} ORDER BY lower(name), id LIMIT @limit OFFSET @offset`).all(args);
    return rows.map((row) => outfitShape(db, row));
}

/* ---------- wear ---------- */

// Moves worn_count up by one and last_worn_on forward (never back) for the rows matching `where`.
const bumpSql = (table, where) => `UPDATE ${table} SET worn_count = worn_count + 1,
    last_worn_on = CASE WHEN last_worn_on IS NULL OR last_worn_on < @d THEN @d ELSE last_worn_on END WHERE ${where}`;

// One wear against exactly one item or one outfit. An outfit wear also bumps each of its items once.
function logWear(db, input, actor, { now } = {}) {
    const given = input || {};
    const hasItem = given.item_id != null && given.item_id !== '';
    const hasOutfit = given.outfit_id != null && given.outfit_id !== '';
    if (hasItem === hasOutfit) throw bad('wear_target', 'A wear needs exactly one of item_id or outfit_id.');
    const wornOn = cleanDate(given.worn_on, 'worn_on') || localDate(db, now);
    const note = text(bad, given.note, 'note', 2000, { field: true });
    return db.transaction(() => {
        const at = stamp(now);
        if (hasItem) {
            const item = needItem(db, given.item_id);
            const id = Number(db.prepare('INSERT INTO wardrobe_wear (worn_on, item_id, outfit_id, note, created_at) VALUES (?, ?, NULL, ?, ?)')
                .run(wornOn, item.id, note, at).lastInsertRowid);
            db.prepare(bumpSql('wardrobe_items', 'id = @id')).run({ d: wornOn, id: item.id });
            return { status: 'logged', id, worn_on: wornOn, item_id: item.id, outfit_id: null, items_worn: 1 };
        }
        const outfit = needOutfit(db, given.outfit_id);
        const id = Number(db.prepare('INSERT INTO wardrobe_wear (worn_on, item_id, outfit_id, note, created_at) VALUES (?, NULL, ?, ?, ?)')
            .run(wornOn, outfit.id, note, at).lastInsertRowid);
        db.prepare(bumpSql('wardrobe_outfits', 'id = @id')).run({ d: wornOn, id: outfit.id });
        const itemsWorn = db.prepare(bumpSql('wardrobe_items', 'id IN (SELECT item_id FROM wardrobe_outfit_items WHERE outfit_id = @id)'))
            .run({ d: wornOn, id: outfit.id }).changes;
        return { status: 'logged', id, worn_on: wornOn, item_id: null, outfit_id: outfit.id, items_worn: itemsWorn };
    })();
}

/* ---------- reads and edits for the dashboard ---------- */

// The values of one list column over the active items, each with how many items carry it.
const valueCounts = (db, column) => db.prepare(`SELECT value AS name, COUNT(*) AS count FROM wardrobe_items, json_each(wardrobe_items.${column})
    WHERE status = 'active' GROUP BY value ORDER BY count DESC, value`).all();

// What filters and suggestions can offer, counted over the active items.
function facets(db) {
    const categories = db.prepare(`SELECT MIN(category) AS name, COUNT(*) AS count FROM wardrobe_items
        WHERE status = 'active' AND category IS NOT NULL AND category <> '' GROUP BY lower(category) ORDER BY count DESC, lower(category)`).all();
    const missing = {};
    for (const [field, cond] of Object.entries(MISSING)) missing[field] = db.prepare(`SELECT COUNT(*) AS n FROM wardrobe_items WHERE status = 'active' AND ${cond}`).get().n;
    return { categories, colours: valueCounts(db, 'colours'), occasions: valueCounts(db, 'occasions'), tags: valueCounts(db, 'tags'), missing };
}

// ---------- insights: what the wardrobe holds, worked out from the data itself ----------
// Breakdowns are built from the values that exist, so a new category, brand or tag appears without any change here.
const BREAKDOWNS = [
    { field: 'category', label: 'Category', kind: 'scalar' },
    { field: 'colours', label: 'Colour', kind: 'list' },
    { field: 'occasions', label: 'Occasion', kind: 'list' },
    { field: 'brand', label: 'Brand', kind: 'scalar' },
    { field: 'fabrics', label: 'Fabric', kind: 'list' },
    { field: 'size', label: 'Size', kind: 'scalar' },
    { field: 'tags', label: 'Tag', kind: 'list' },
];
const TOP_VALUES = 12;
const TOP_ITEMS = 8;
const MONTHS = 12;

function breakdown(db, b) {
    const rows = b.kind === 'list'
        ? db.prepare(`SELECT MIN(trim(value)) AS name, COUNT(DISTINCT wardrobe_items.id) AS count FROM wardrobe_items, json_each(wardrobe_items.${b.field})
            WHERE status = 'active' AND trim(value) <> '' GROUP BY lower(trim(value)) ORDER BY count DESC, lower(trim(value))`).all()
        : db.prepare(`SELECT MIN(trim(${b.field})) AS name, COUNT(*) AS count FROM wardrobe_items
            WHERE status = 'active' AND ${b.field} IS NOT NULL AND trim(${b.field}) <> '' GROUP BY lower(trim(${b.field})) ORDER BY count DESC, lower(trim(${b.field}))`).all();
    if (!rows.length) return null;
    const shown = rows.slice(0, TOP_VALUES);
    const other = rows.slice(TOP_VALUES).reduce((n, r) => n + r.count, 0);
    return { field: b.field, label: b.label, distinct: rows.length, values: shown, other_items: other };
}

// A summary of the whole wardrobe for the dashboard and for agents: totals, adaptive breakdowns, wear, gaps and spend.
// Counts cover active items unless a name says otherwise.
function insights(db, { now } = {}) {
    const n = (sql, ...a) => db.prepare(sql).get(...a).n;
    const active = n("SELECT COUNT(*) n FROM wardrobe_items WHERE status = 'active'");
    const light = (r) => ({ id: r.id, name: r.name, category: r.category, photo: r.photo, worn_count: r.worn_count, last_worn_on: r.last_worn_on });
    const itemCols = 'id, name, category, photo, worn_count, last_worn_on';

    const today = new Date(now || Date.now());
    const months = [];
    for (let i = MONTHS - 1; i >= 0; i--) {
        const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i, 1));
        months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    }
    const perMonth = new Map(db.prepare("SELECT substr(worn_on, 1, 7) AS m, COUNT(*) AS c FROM wardrobe_wear WHERE substr(worn_on, 1, 7) >= ? GROUP BY m").all(months[0]).map((r) => [r.m, r.c]));

    const missing = {};
    for (const [field, cond] of Object.entries(MISSING)) missing[field] = n(`SELECT COUNT(*) n FROM wardrobe_items WHERE status = 'active' AND ${cond}`);

    const priced = db.prepare("SELECT COUNT(*) AS items, COALESCE(SUM(price), 0) AS total FROM wardrobe_items WHERE status = 'active' AND price IS NOT NULL AND price > 0").get();
    const perWear = db.prepare(`SELECT ${itemCols}, price, ROUND(price * 1.0 / worn_count, 2) AS cost_per_wear FROM wardrobe_items
        WHERE status = 'active' AND price > 0 AND worn_count > 0 ORDER BY cost_per_wear ASC, id LIMIT ?`).all(TOP_ITEMS);

    return {
        totals: {
            active,
            retired: n("SELECT COUNT(*) n FROM wardrobe_items WHERE status = 'retired'"),
            outfits: n('SELECT COUNT(*) n FROM wardrobe_outfits'),
            never_worn: n("SELECT COUNT(*) n FROM wardrobe_items WHERE status = 'active' AND worn_count = 0"),
            with_photo: n("SELECT COUNT(*) n FROM wardrobe_items WHERE status = 'active' AND photo IS NOT NULL"),
            wears: n('SELECT COUNT(*) n FROM wardrobe_wear'),
        },
        breakdowns: BREAKDOWNS.map((b) => breakdown(db, b)).filter(Boolean),
        most_worn: db.prepare(`SELECT ${itemCols} FROM wardrobe_items WHERE status = 'active' AND worn_count > 0 ORDER BY worn_count DESC, last_worn_on DESC, id LIMIT ?`).all(TOP_ITEMS).map(light),
        never_worn_items: db.prepare(`SELECT ${itemCols} FROM wardrobe_items WHERE status = 'active' AND worn_count = 0 ORDER BY created_at, id LIMIT ?`).all(TOP_ITEMS).map(light),
        most_worn_outfits: db.prepare('SELECT id, name, worn_count, last_worn_on FROM wardrobe_outfits WHERE worn_count > 0 ORDER BY worn_count DESC, last_worn_on DESC, id LIMIT 5').all(),
        wears_by_month: months.map((m) => ({ month: m, wears: perMonth.get(m) || 0 })),
        gaps: { of: active, missing },
        spend: {
            priced_items: priced.items,
            total: Math.round(priced.total * 100) / 100,
            average: priced.items ? Math.round((priced.total / priced.items) * 100) / 100 : null,
            best_cost_per_wear: perWear.map((r) => ({ ...light(r), price: r.price, cost_per_wear: r.cost_per_wear })),
        },
    };
}

// The latest wears of one item, newest first: its own wears, and the wears of each outfit it is in.
function wearLog(db, itemId, limit = 30) {
    return db.prepare(`SELECT id, worn_on, item_id, outfit_id, note, created_at FROM wardrobe_wear
        WHERE item_id = @id OR outfit_id IN (SELECT outfit_id FROM wardrobe_outfit_items WHERE item_id = @id)
        ORDER BY worn_on DESC, id DESC LIMIT @limit`).all({ id: itemId, limit });
}

// Changes an outfit's name and/or its items. An absent key keeps its value; a bad item id changes nothing.
function editOutfit(db, id, input) {
    const given = input || {};
    if (given.name === undefined && given.items === undefined && given.notes === undefined) throw bad('bad_request', 'Send at least one of: name, notes, items.');
    return db.transaction(() => {
        const row = needOutfit(db, id);
        if (given.name !== undefined) {
            const name = text(bad, given.name, 'name', 120, { collapse: true, field: true });
            db.prepare('UPDATE wardrobe_outfits SET name = ?, updated_at = ? WHERE id = ?').run(name, stamp(), row.id);
        }
        if (given.notes !== undefined) {
            const notes = text(bad, given.notes, 'notes', 2000, { field: true });
            db.prepare('UPDATE wardrobe_outfits SET notes = ?, updated_at = ? WHERE id = ?').run(notes, stamp(), row.id);
        }
        if (given.items !== undefined) setMembership(db, row.id, given.items);
        db.prepare('UPDATE wardrobe_outfits SET updated_at = ? WHERE id = ?').run(stamp(), row.id);
        return outfitShape(db, needOutfit(db, row.id));
    })();
}

/* ---------- panel ---------- */

function stats(db) {
    const n = (sql) => db.prepare(sql).get().n;
    return {
        items: n("SELECT COUNT(*) AS n FROM wardrobe_items WHERE status = 'active'"),
        retired: n("SELECT COUNT(*) AS n FROM wardrobe_items WHERE status = 'retired'"),
        never_worn: n("SELECT COUNT(*) AS n FROM wardrobe_items WHERE status = 'active' AND worn_count = 0"),
        outfits: n('SELECT COUNT(*) AS n FROM wardrobe_outfits'),
    };
}

module.exports = {
    WardrobeError, STATUSES, EDITABLE, OUTFIT_ITEMS_MAX,
    createItem, updateItem, getItem, listItems, countItems, retireItem, restoreItem,
    deleteItem, deleteOutfit, insights, outfitsWithSameItems, countOutfits, createOutfit, setOutfitItems, setOutfitLayout, editOutfit, getOutfit, listOutfits, logWear, wearLog, facets, stats,
};
