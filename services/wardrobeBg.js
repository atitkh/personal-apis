'use strict';

// Background removal for wardrobe photos. The model runs in the local "rembg" container (services/rembg/server.py);
// no photo leaves the server. removeBackground() resolves to a transparent PNG trimmed to the garment, or throws
// a HubError (503 bg_unavailable) so the caller can keep the original photo.
const sharp = require('./lib/pictures');
const { HubError } = require('./errors');

const URL_BASE = () => (process.env.REMBG_URL || 'http://rembg:7000').replace(/\/+$/, '');
const TIMEOUT_MS = () => Number(process.env.REMBG_TIMEOUT_MS) || 120000;
const MAX_SIDE = 1600;
const ALPHA_MIN = 40;
const GROW = 3;

const unavailable = (message) => new HubError(503, 'bg_unavailable', message);

// Keeps only the biggest connected piece of the picture (the garment) and trims to it. Stray bits the model leaves
// behind (a foot, a cable, a carpet patch) are separate pieces, so they drop out. Input: a PNG with an alpha channel.
async function keepLargestPiece(png) {
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width: w, height: h } = info;
    const n = w * h;
    const label = new Int32Array(n);
    const stack = new Int32Array(n);
    let best = 0;
    let bestSize = 0;
    let next = 0;
    for (let start = 0; start < n; start++) {
        if (label[start] !== 0 || data[start * 4 + 3] <= ALPHA_MIN) continue;
        next += 1;
        let size = 0;
        let top = 0;
        stack[top++] = start;
        label[start] = next;
        while (top > 0) {
            const p = stack[--top];
            size += 1;
            const x = p % w;
            const y = (p - x) / w;
            if (x > 0) { const q = p - 1; if (label[q] === 0 && data[q * 4 + 3] > ALPHA_MIN) { label[q] = next; stack[top++] = q; } }
            if (x < w - 1) { const q = p + 1; if (label[q] === 0 && data[q * 4 + 3] > ALPHA_MIN) { label[q] = next; stack[top++] = q; } }
            if (y > 0) { const q = p - w; if (label[q] === 0 && data[q * 4 + 3] > ALPHA_MIN) { label[q] = next; stack[top++] = q; } }
            if (y < h - 1) { const q = p + w; if (label[q] === 0 && data[q * 4 + 3] > ALPHA_MIN) { label[q] = next; stack[top++] = q; } }
        }
        if (size > bestSize) { bestSize = size; best = next; }
    }
    if (best === 0) throw unavailable('No garment was found in the photo.');

    // The kept piece, grown by GROW pixels so soft edges survive.
    let mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) mask[i] = label[i] === best ? 1 : 0;
    for (let pass = 0; pass < GROW; pass++) {
        const grown = new Uint8Array(mask);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const p = y * w + x;
                if (mask[p]) continue;
                if ((x > 0 && mask[p - 1]) || (x < w - 1 && mask[p + 1]) || (y > 0 && mask[p - w]) || (y < h - 1 && mask[p + w])) grown[p] = 1;
            }
        }
        mask = grown;
    }

    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const p = y * w + x;
            if (!mask[p]) { data[p * 4 + 3] = 0; continue; }
            if (data[p * 4 + 3] === 0) continue;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }
    if (maxX < 0) throw unavailable('No garment was found in the photo.');
    return sharp(data, { raw: { width: w, height: h, channels: 4 } })
        .extract({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 })
        .png()
        .toBuffer();
}

// Sends the picture to the rembg container and returns the cut-out as a PNG buffer.
async function removeBackground(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new HubError(400, 'bad_image', 'Send an image file.');
    let body;
    try {
        body = await sharp(buffer).rotate().resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    } catch (err) {
        throw new HubError(400, 'bad_image', 'The photo must be a PNG, JPEG or WebP image.');
    }
    let res;
    try {
        res = await fetch(`${URL_BASE()}/remove`, { method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS()) });
    } catch (err) {
        throw unavailable(err && err.name === 'TimeoutError' ? 'Background removal timed out.' : 'Background removal is not available right now.');
    }
    if (!res.ok) throw unavailable('Background removal failed.');
    const cut = Buffer.from(await res.arrayBuffer());
    try {
        return await keepLargestPiece(cut);
    } catch (err) {
        if (err instanceof HubError) throw err;
        throw unavailable('Background removal returned an unreadable picture.');
    }
}

module.exports = { removeBackground, keepLargestPiece };
