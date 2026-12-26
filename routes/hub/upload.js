// PUT /hub/upload: receives the one file a one-time upload link was made for (services/uploadLinks.js). The token goes in the
// X-Upload-Token header, never in the URL, so it stays out of access logs. The token is checked before the body is read.
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../../db');
const audit = require('../../services/audit');
const links = require('../../services/uploadLinks');
const registry = require('../../services/mcp/registry');
const papers = require('../../services/papers');
const papersGit = require('../../services/papersGit');
const wardrobePhotos = require('../../services/wardrobePhotos');
const vehiclePhotos = require('../../services/vehiclePhotos');
const vehicleModels = require('../../services/vehicleModels');
const wardrobeBg = require('../../services/wardrobeBg');
const liveShows = require('../../services/liveShows');
const { HubError } = require('../../services/errors');

const router = express.Router();
router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false }));

const raw = express.raw({ type: () => true, limit: links.FILE_MAX });
const fail = (res, status, error, message) => res.status(status).json({ error, message });

router.put('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const grant = links.consume(req.get('x-upload-token'));
    if (!grant) return fail(res, 401, 'bad_link', 'This upload link is unknown, used or expired. Ask for a new one (paper_files upload_url).');
    const conn = db.get();
    const key = links.currentKey(conn, grant.key);
    const car = grant.kind === 'vehicle_photo';
    const model = grant.kind === 'vehicle_model';
    const photo = car || grant.kind === 'wardrobe_photo';
    const screen = grant.kind === 'screen_picture';
    const tool = screen ? 'screens' : car || model ? 'vehicles' : photo ? 'wardrobe' : 'paper_files';
    const action = screen ? 'picture' : model ? 'set_model' : photo ? 'set_photo' : 'upload_url';
    const def = registry.TOOLS.find((t) => t.domain === (tool === 'paper_files' ? 'papers' : tool) && t.actions[action]);
    if (!key || !def || !registry.visibleActions(conn, def, key).includes(action)) return fail(res, 403, 'not_allowed', 'The key that asked for this link may no longer upload.');
    // Switches off since the link was made: refuse before the file is read
    if (screen) { try { liveShows.needAllowed(conn, key.name); } catch (e) { return fail(res, e.status || 403, e.code || 'not_allowed', e.message); } }
    raw(req, res, async (err) => {
        const log = (ok, error) => {
            try { audit.recordKey(db.get(), key, 'mcp_call', { key: key.name, tool, action: screen ? 'picture' : photo ? 'set_photo' : 'upload', ok, ...(error ? { error } : {}) }, req.ip); } catch (e) { console.error('upload audit failed:', e.message); }
        };
        try {
            if (err) { log(false, 'too_large'); return fail(res, err.status || 400, 'too_large', 'A file may be at most 25 MB.'); }
            if (!Buffer.isBuffer(req.body)) { log(false, 'bad_request'); return fail(res, 400, 'bad_request', 'Send the file itself as the body: curl -T <file>.'); }
            if (screen) {
                const out = await liveShows.picture(db.get(), key.name, grant.show, req.body);
                log(true);
                try { audit.recordKey(db.get(), key, 'screen_shown', { via: 'mcp', id: out.id }, req.ip); } catch (e) { console.error('upload audit failed:', e.message); }
                return res.status(201).json(out);
            }
            if (model) {
                const out = vehicleModels.store(db.get(), grant.item_id, req.body, key.name, grant.credit);
                log(true);
                return res.status(201).json({ vehicle_id: grant.item_id, model: out.name, bytes: out.bytes, note: 'It now shows in the 3D view on the vehicle page.' });
            }
            if (photo) {
                let image = req.body;
                let removed = false;
                if (grant.remove_background) {
                    try { image = await wardrobeBg.removeBackground(req.body); removed = true; } catch (e) { if (!(e instanceof HubError) || e.status === 400) throw e; }
                }
                const out = await (car ? vehiclePhotos : wardrobePhotos).store(db.get(), grant.item_id, image, key.name);
                log(true);
                if (car) return res.status(201).json({ vehicle_id: grant.item_id, photo: out.name, background_removed: removed, note: 'Check it with the vehicles view action. To redo it without background removal, ask for a new link with remove_background: false.' });
                return res.status(201).json({ item_id: grant.item_id, photo: out.name, background_removed: removed, note: 'Check it with the wardrobe view action. To redo it without background removal, ask for a new link with remove_background: false.' });
            }
            const cfg = papersGit.config(db.get());
            const slug = papers.need(db.get(), grant.slug).slug;
            const out = await links.store(cfg, papersGit.paperDir(cfg, slug), grant, req.body, key.name);
            log(true);
            try { audit.recordKey(db.get(), key, 'paper_file_uploaded', { slug, path: out.path, via: 'upload' }, req.ip); } catch (e) { console.error('upload audit failed:', e.message); }
            res.status(201).json({ paper: slug, ...out });
        } catch (e) {
            const known = typeof e.code === 'string' && typeof e.status === 'number' && e.status < 500;
            if (!known) console.error('upload failed:', e);
            log(false, known ? e.code : 'server_error');
            fail(res, known ? e.status : 500, known ? e.code : 'server_error', known ? e.message : 'Something went wrong.');
        }
    });
});

module.exports = router;
