const express = require('express');
const fs = require('fs');
const db = require('../../../db');
const wardrobeCollage = require('../../../services/wardrobeCollage');
const wardrobe = require('../../../services/wardrobe');
const proposals = require('../../../services/wardrobeProposals');
const wardrobePhotos = require('../../../services/wardrobePhotos');
const wardrobeBg = require('../../../services/wardrobeBg');
const { HubError } = require('../../../services/errors');
const audit = require('../../../services/audit');
const { NAMES } = require('../../../services/mcpAudit');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');

const NOT_FOUND = { error: 'There is no such photo.' };
const ADMIN = 'admin';
const WEAR_LOG = 30;
const PHOTO_BYTES = '15mb';

// An item without its notes, with whether it has a photo: what the lists show.
const card = (item) => {
    const { notes, ...rest } = item; // eslint-disable-line no-unused-vars
    return { ...rest, has_photo: Boolean(item.photo) };
};

const itemFilters = (q) => ({ category: q.category, colour: q.colour, occasion: q.occasion, status: q.status, never_worn: q.never_worn, missing: q.missing, q: q.q, limit: q.limit, offset: q.offset });

module.exports = (api) => {
    // ---- wardrobe: the dashboard's API. The admin session guard in admin.js runs before every route here, and the photo
    // PUT parses its raw body only after it. Writes are audited as `admin` with identifiers and statuses only: never
    // names, notes or photo bytes. The photo routes are audited inside the service. ----
    const handler = adminHandler(HubError, 'admin wardrobe error:', { extra: true });
    const asyncHandler = adminHandler(HubError, 'admin wardrobe error:', { extra: true, async: true });
    const idOf = (req) => Number(req.params.id);
    const body = (req) => req.body || {};
    const itemChanged = adminChanged((r) => ({ id: r.id, status: r.status }));
    const outfitChanged = adminChanged((r) => ({ id: r.id, item_count: r.items.length }));
    const wearChanged = adminChanged((r) => ({ id: r.id, item_id: r.item_id, outfit_id: r.outfit_id, items_worn: r.items_worn }));

    // ---- items ----
    api.get('/wardrobe/items', handler((req, res, conn) => {
        const opts = itemFilters(req.query);
        res.json({ items: wardrobe.listItems(conn, opts).map(card), total: wardrobe.countItems(conn, opts) });
    }));

    api.post('/wardrobe/items', handler((req, res, conn) => {
        itemChanged(req, res, conn, NAMES.wardrobe.add, wardrobe.createItem(conn, body(req), ADMIN), 201);
    }));

    api.get('/wardrobe/items/:id', handler((req, res, conn) => {
        const item = wardrobe.getItem(conn, idOf(req));
        res.json({ ...item, has_photo: Boolean(item.photo), wear_log: wardrobe.wearLog(conn, item.id, WEAR_LOG) });
    }));

    api.patch('/wardrobe/items/:id', handler((req, res, conn) => {
        itemChanged(req, res, conn, NAMES.wardrobe.edit, wardrobe.updateItem(conn, idOf(req), body(req), ADMIN, { note: body(req).note }));
    }));

    // Deleting is for the dashboard only (not MCP). The rules (retired, never worn, in no outfit) live in the service.
    api.delete('/wardrobe/items/:id', handler((req, res, conn) => {
        const out = wardrobe.deleteItem(conn, idOf(req));
        const fileDeleted = out.photo ? wardrobePhotos.dropIfUnused(conn, out.photo) : false;
        audit.record(conn, ADMIN, 'wardrobe_item_deleted', { id: out.id, photo_file_deleted: Boolean(fileDeleted) }, req.ip);
        res.json({ deleted: true, id: out.id });
    }));

    api.delete('/wardrobe/outfits/:id', handler((req, res, conn) => {
        const out = wardrobe.deleteOutfit(conn, idOf(req));
        audit.record(conn, ADMIN, 'wardrobe_outfit_deleted', { id: out.id }, req.ip);
        res.json({ deleted: true, id: out.id });
    }));

    api.post('/wardrobe/items/:id/retire', handler((req, res, conn) => {
        itemChanged(req, res, conn, NAMES.wardrobe.retire, wardrobe.retireItem(conn, idOf(req), ADMIN, { note: body(req).note }));
    }));

    api.post('/wardrobe/items/:id/restore', handler((req, res, conn) => {
        itemChanged(req, res, conn, NAMES.wardrobe.restore, wardrobe.restoreItem(conn, idOf(req), ADMIN, { note: body(req).note }));
    }));

    // ---- proposals: what agents suggest; only the owner decides ----
    const OWNER = { name: ADMIN, admin: true };
    const approvedChanged = adminChanged((r) => ({ id: r.proposal ? r.proposal.id : r.id, status: r.proposal ? r.proposal.status : r.status }));
    api.get('/wardrobe/proposals', handler((req, res, conn) => {
        const out = proposals.list(conn, { status: req.query.status, kind: req.query.kind, proposed_by: req.query.proposed_by, limit: req.query.limit, offset: req.query.offset });
        const same = (p) => {
            if (p.status !== 'pending') return undefined;
            const items = p.kind === 'new_outfit' ? p.payload.items : p.kind === 'outfit_change' && p.payload.changes ? p.payload.changes.items : null;
            return items ? wardrobe.outfitsWithSameItems(conn, items, p.outfit_id) : undefined;
        };
        res.json({ ...out, proposals: out.proposals.map((p) => ({ ...p, same_items_as: same(p), stale: p.status === 'pending' ? proposals.staleReason(conn, { ...p, payload: JSON.stringify(p.payload) }) : null })) });
    }));
    api.get('/wardrobe/proposals/pending-count', handler((req, res, conn) => { res.json({ pending: proposals.pendingCount(conn) }); }));
    api.get('/wardrobe/proposals/:id', handler((req, res, conn) => {
        const p = proposals.get(conn, idOf(req));
        res.json({ ...p, stale: p.status === 'pending' ? proposals.staleReason(conn, { ...p, payload: JSON.stringify(p.payload) }) : null });
    }));
    // A proposed outfit drawn on the automatic stack, so it can be judged before it exists.
    api.get('/wardrobe/proposals/:id/collage.webp', asyncHandler(async (req, res, conn) => {
        const p = proposals.get(conn, idOf(req));
        const ids = p.kind === 'new_outfit' ? p.payload.items : p.kind === 'outfit_change' && Array.isArray(p.payload.changes && p.payload.changes.items) ? p.payload.changes.items : null;
        if (!ids) return res.status(404).json({ error: 'not_found', message: 'Only an outfit proposal, or an outfit change that swaps items, has a collage.' });
        const made = await wardrobeCollage.renderItems(conn, ids, { width: req.query.width });
        const etag = `"${made.key}"`;
        res.set({ ETag: etag, 'Cache-Control': 'private, no-cache', 'Content-Type': 'image/webp' });
        if (req.headers['if-none-match'] === etag) return res.status(304).end();
        return res.send(made.buffer);
    }));
    api.post('/wardrobe/proposals/:id/approve', handler((req, res, conn) => {
        const b = body(req);
        approvedChanged(req, res, conn, 'wardrobe_proposal_approved', proposals.approve(conn, idOf(req), OWNER, { note: b.note, edits: b.edits, force: b.force === true }));
    }));
    api.post('/wardrobe/proposals/:id/reject', handler((req, res, conn) => {
        approvedChanged(req, res, conn, 'wardrobe_proposal_rejected', proposals.reject(conn, idOf(req), OWNER, { note: body(req).note }));
    }));

    // ---- photos: a stored picture by its content name ----
    api.get('/wardrobe/photo/:name', (req, res) => {
        const file = wardrobePhotos.pathFor(db.get(), req.params.name);
        if (!file) return res.status(404).json(NOT_FOUND);
        fs.readFile(file, (err, data) => {
            if (err) return res.status(404).json(NOT_FOUND);
            res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=31536000, immutable' });
            res.send(data);
        });
    });

    // Where each item sits (saved, or the automatic stack; ?auto=1 gives the automatic stack for all), for the editor.
    api.get('/wardrobe/outfits/:id/layout', asyncHandler(async (req, res, conn) => {
        res.json(await wardrobeCollage.layoutOf(conn, idOf(req), { auto: req.query.auto === '1' }));
    }));

    // An outfit drawn as one picture. The key changes whenever its items, places or photos change, so the browser may keep it.
    api.get('/wardrobe/outfits/:id/collage.webp', asyncHandler(async (req, res, conn) => {
        const made = await wardrobeCollage.render(conn, idOf(req), { width: req.query.width });
        const etag = `"${made.key}"`;
        res.set({ ETag: etag, 'Cache-Control': 'private, no-cache', 'Content-Type': 'image/webp' });
        if (req.headers['if-none-match'] === etag) return res.status(304).end();
        return res.send(made.buffer);
    }));

    // The body is the raw image, read only here (after the session check in admin.js and the header rule).
    // With ?remove_background=1 the cut-out is stored instead; when the service is down the original is kept and
    // background_removed says false, so an upload never fails because of it.
    api.put('/wardrobe/items/:id/photo', express.raw({ type: () => true, limit: PHOTO_BYTES }), asyncHandler(async (req, res, conn) => {
        let image = req.body;
        let removed = false;
        if (req.query.remove_background === '1') {
            try { image = await wardrobeBg.removeBackground(req.body); removed = true; } catch (err) { if (!(err instanceof HubError) || err.status === 400) throw err; }
        }
        await wardrobePhotos.store(conn, idOf(req), image, ADMIN);
        res.json({ ...card(wardrobe.getItem(conn, idOf(req))), background_removed: removed });
    }));

    // A preview: the photo with its background removed, as a PNG. Nothing is stored. Fails with 503 when the service is down.
    api.post('/wardrobe/photo/cutout', express.raw({ type: () => true, limit: PHOTO_BYTES }), asyncHandler(async (req, res) => {
        const png = await wardrobeBg.removeBackground(req.body);
        res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        res.send(png);
    }));

    api.delete('/wardrobe/items/:id/photo', handler((req, res, conn) => {
        const out = wardrobePhotos.removePhoto(conn, idOf(req), ADMIN);
        res.json({ ...card(wardrobe.getItem(conn, idOf(req))), removed: out.removed });
    }));

    // ---- wear ----
    api.post('/wardrobe/wear', handler((req, res, conn) => {
        const b = body(req);
        const out = wardrobe.logWear(conn, { item_id: b.item_id, outfit_id: b.outfit_id, worn_on: b.date, note: b.note }, ADMIN);
        wearChanged(req, res, conn, NAMES.wardrobe.wear, out, 201);
    }));

    // ---- outfits ----
    api.get('/wardrobe/outfits', handler((req, res, conn) => {
        const outfits = wardrobe.listOutfits(conn, { q: req.query.q, limit: req.query.limit, offset: req.query.offset });
        res.json({ outfits, total: wardrobe.countOutfits(conn, { q: req.query.q }) });
    }));

    api.get('/wardrobe/outfits/:id', handler((req, res, conn) => {
        res.json(wardrobe.getOutfit(conn, idOf(req)));
    }));

    api.post('/wardrobe/outfits', handler((req, res, conn) => {
        outfitChanged(req, res, conn, NAMES.wardrobe.add_outfit, wardrobe.createOutfit(conn, body(req), ADMIN), 201);
    }));

    api.put('/wardrobe/outfits/:id/layout', handler((req, res, conn) => {
        const b = body(req);
        const extra = Object.prototype.hasOwnProperty.call(b, 'canvas_ratio') ? { canvas_ratio: b.canvas_ratio } : {};
        outfitChanged(req, res, conn, NAMES.wardrobe.set_outfit_items, wardrobe.setOutfitLayout(conn, idOf(req), b.layout, extra));
    }));
    api.patch('/wardrobe/outfits/:id', handler((req, res, conn) => {
        outfitChanged(req, res, conn, NAMES.wardrobe.set_outfit_items, wardrobe.editOutfit(conn, idOf(req), body(req)));
    }));

    // ---- filters and suggestions ----
    // The Stats tab: totals, breakdowns of whatever values the fields hold, wear, gaps and spend.
    api.get('/wardrobe/insights', handler((req, res, conn) => { res.json(wardrobe.insights(conn)); }));

    api.get('/wardrobe/facets', handler((req, res, conn) => {
        res.json(wardrobe.facets(conn));
    }));
};
