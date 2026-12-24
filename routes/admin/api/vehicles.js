const express = require('express');
const vehicles = require('../../../services/vehicles');
const vehiclePhotos = require('../../../services/vehiclePhotos');
const vehicleModels = require('../../../services/vehicleModels');
const wardrobeBg = require('../../../services/wardrobeBg');
const proposals = require('../../../services/vehicleProposals');
const { HubError } = require('../../../services/errors');
const audit = require('../../../services/audit');
const { NAMES } = require('../../../services/mcpAudit');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');

const ADMIN = 'admin';
const PHOTO_BYTES = '15mb';

module.exports = (api) => {
    // ---- vehicles: the dashboard's API, behind the admin session guard in admin.js. Writes are audited as `admin` with
    // ids, kinds and field names only: never names, plates, VINs, places, amounts or notes. ----
    const handler = adminHandler(HubError, 'admin vehicles error:', { extra: true });
    const asyncHandler = adminHandler(HubError, 'admin vehicles error:', { extra: true, async: true });
    const body = (req) => req.body || {};
    const fields = (req) => Object.keys(body(req)).filter((k) => k !== 'note').slice(0, 30);
    const changed = (req) => adminChanged((r) => ({ id: r.id, ...(r.vehicle_id ? { vehicle_id: r.vehicle_id } : {}), ...(req.params.kind ? { kind: req.params.kind } : {}), fields: fields(req) }));

    api.get('/vehicles', handler((req, res, conn) => {
        const list = vehicles.listVehicles(conn, { status: req.query.status });
        res.json({ vehicles: list.map((v) => { const s = vehicles.summary(conn, v.id); return { ...v, mpg: s.mpg, spend: s.spend.total, upcoming: s.upcoming }; }) });
    }));

    api.get('/vehicles/meta', handler((req, res) => {
        res.json({ categories: vehicles.CATEGORIES, specs: vehicles.SPECS });
    }));

    // ---- proposals: what agents suggest; only the owner decides. Declared before /vehicles/:id. ----
    api.get('/vehicles/proposals', handler((req, res, conn) => {
        res.json({ proposals: proposals.list(conn, { status: req.query.status, limit: req.query.limit }), pending: proposals.pendingCount(conn) });
    }));

    for (const [verb, action] of [['approve', 'vehicle_proposal_approved'], ['reject', 'vehicle_proposal_rejected']]) {
        api.post(`/vehicles/proposals/:id/${verb}`, handler((req, res, conn) => {
            const out = proposals[verb](conn, req.params.id, ADMIN, { note: body(req).note });
            audit.record(conn, ADMIN, action, { id: out.id, kind: out.kind, ...(out.vehicle_id ? { vehicle_id: out.vehicle_id } : {}) }, req.ip);
            res.json(out);
        }));
    }

    api.post('/vehicles', handler((req, res, conn) => {
        changed(req)(req, res, conn, NAMES.vehicles.add, vehicles.createVehicle(conn, body(req), ADMIN), 201);
    }));

    // The VIN is sent only when asked for (?reference=1).
    api.get('/vehicles/:id', handler((req, res, conn) => {
        const vehicle = vehicles.getVehicle(conn, req.params.id, { reference: req.query.reference === '1' });
        res.json({ ...vehicle, summary: vehicles.summary(conn, vehicle.id) });
    }));

    api.patch('/vehicles/:id', handler((req, res, conn) => {
        changed(req)(req, res, conn, NAMES.vehicles.edit, vehicles.updateVehicle(conn, req.params.id, body(req), ADMIN, { note: body(req).note }));
    }));

    api.get('/vehicles/:id/history', handler((req, res, conn) => {
        res.json({ history: vehicles.history(conn, req.params.id) });
    }));

    // ---- the photo. Declared before /vehicles/:id/:kind. ----
    api.get('/vehicles/:id/photo', handler((req, res, conn) => {
        const file = vehiclePhotos.pathFor(conn, vehicles.getVehicle(conn, req.params.id).photo);
        if (!file) return res.status(404).json({ error: 'There is no such photo.' });
        res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=86400' });
        res.sendFile(file);
    }));

    api.put('/vehicles/:id/photo', express.raw({ type: () => true, limit: PHOTO_BYTES }), asyncHandler(async (req, res, conn) => {
        let image = req.body;
        let removed = false;
        if (req.query.remove_background === '1') {
            // When the background service is down the original is kept.
            try { image = await wardrobeBg.removeBackground(req.body); removed = true; } catch (err) { if (!(err instanceof HubError) || err.status === 400) throw err; }
        }
        await vehiclePhotos.store(conn, req.params.id, image, ADMIN);
        res.json({ photo: vehicles.getVehicle(conn, req.params.id).photo, background_removed: removed });
    }));

    api.delete('/vehicles/:id/photo', handler((req, res, conn) => {
        res.json(vehiclePhotos.removePhoto(conn, req.params.id, ADMIN));
    }));

    // ---- the 3D model (.glb). PUT takes the file as the body and ?credit= for the line its licence asks for. ----
    api.get('/vehicles/:id/model', handler((req, res, conn) => {
        const file = vehicleModels.pathFor(conn, vehicles.getVehicle(conn, req.params.id).model_file);
        if (!file) return res.status(404).json({ error: 'There is no such model.' });
        res.set({ 'Content-Type': 'model/gltf-binary', 'Cache-Control': 'private, max-age=86400' });
        res.sendFile(file);
    }));

    api.put('/vehicles/:id/model', express.raw({ type: () => true, limit: vehicleModels.MAX_BYTES }), handler((req, res, conn) => {
        vehicleModels.store(conn, req.params.id, req.body, ADMIN, req.query.credit);
        res.json({ model_file: vehicles.getVehicle(conn, req.params.id).model_file });
    }));

    api.delete('/vehicles/:id/model', handler((req, res, conn) => {
        res.json(vehicleModels.removeModel(conn, req.params.id, ADMIN));
    }));

    // ---- logs: kind is odometer, fuel or service ----
    api.get('/vehicles/:id/:kind', handler((req, res, conn) => {
        res.json({ entries: vehicles.listEntries(conn, req.params.kind, req.params.id, { limit: req.query.limit, offset: req.query.offset }) });
    }));

    api.post('/vehicles/:id/:kind', handler((req, res, conn) => {
        const out = vehicles.addEntry(conn, req.params.kind, req.params.id, body(req), ADMIN);
        changed(req)(req, res, conn, NAMES.vehicles[`log_${req.params.kind}`], out, 201);
    }));

    api.patch('/vehicles/log/:kind/:entry', handler((req, res, conn) => {
        changed(req)(req, res, conn, 'vehicle_log_updated', vehicles.updateEntry(conn, req.params.kind, req.params.entry, body(req), ADMIN));
    }));

    api.delete('/vehicles/log/:kind/:entry', handler((req, res, conn) => {
        const out = vehicles.deleteEntry(conn, req.params.kind, req.params.entry, ADMIN);
        audit.record(conn, ADMIN, 'vehicle_log_deleted', { id: out.id, vehicle_id: out.vehicle_id, kind: req.params.kind }, req.ip);
        res.json(out);
    }));
};
