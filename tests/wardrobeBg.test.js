'use strict';

const sharp = require('sharp');
const { removeBackground, keepLargestPiece } = require('../services/wardrobeBg');

// A transparent picture with opaque rectangles: [x, y, w, h] each.
async function picture(w, h, rects) {
    const buf = Buffer.alloc(w * h * 4, 0);
    for (const [rx, ry, rw, rh] of rects) {
        for (let y = ry; y < ry + rh; y++) {
            for (let x = rx; x < rx + rw; x++) {
                const p = (y * w + x) * 4;
                buf[p] = 20; buf[p + 1] = 30; buf[p + 2] = 90; buf[p + 3] = 255;
            }
        }
    }
    return sharp(buf, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
}

describe('keepLargestPiece', () => {
    test('drops stray pieces and trims to the biggest one', async () => {
        const png = await picture(200, 200, [[40, 50, 100, 120], [170, 10, 15, 15]]);
        const out = await sharp(await keepLargestPiece(png)).metadata();
        // 100x120 grown by 3 px per side at most, never the 15 px speck.
        expect(out.width).toBeGreaterThanOrEqual(100);
        expect(out.width).toBeLessThanOrEqual(106);
        expect(out.height).toBeGreaterThanOrEqual(120);
        expect(out.height).toBeLessThanOrEqual(126);
    });

    test('a picture with nothing in it is an error', async () => {
        const png = await picture(50, 50, []);
        await expect(keepLargestPiece(png)).rejects.toMatchObject({ status: 503, code: 'bg_unavailable' });
    });
});

describe('removeBackground', () => {
    const realFetch = global.fetch;
    afterEach(() => { global.fetch = realFetch; });

    test('sends the photo and returns the trimmed cut-out', async () => {
        const photo = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#888' } }).jpeg().toBuffer();
        const cut = await picture(64, 64, [[10, 10, 30, 40]]);
        global.fetch = jest.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => cut.buffer.slice(cut.byteOffset, cut.byteOffset + cut.length) });
        const out = await removeBackground(photo);
        const meta = await sharp(out).metadata();
        expect(meta.format).toBe('png');
        expect(meta.width).toBeLessThanOrEqual(36);
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch.mock.calls[0][0]).toMatch(/\/remove$/);
    });

    test('a failing or unreachable service is bg_unavailable', async () => {
        const photo = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#888' } }).png().toBuffer();
        global.fetch = jest.fn().mockResolvedValue({ ok: false });
        await expect(removeBackground(photo)).rejects.toMatchObject({ status: 503, code: 'bg_unavailable' });
        global.fetch = jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED'));
        await expect(removeBackground(photo)).rejects.toMatchObject({ status: 503, code: 'bg_unavailable' });
    });

    test('rejects something that is not a picture', async () => {
        await expect(removeBackground(Buffer.from('hello'))).rejects.toMatchObject({ status: 400, code: 'bad_image' });
    });
});
