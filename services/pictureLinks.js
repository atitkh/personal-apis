'use strict';
// One-time picture links: for an agent client that cannot take image parts in a tool result, an MCP action can return a link instead.
// The picture is made when the link is issued and held in memory; the link is a random token (kept hashed), shows the picture once,
// lasts 10 minutes, and carries no right beyond that one picture. Nothing is written to disk.
const crypto = require('crypto');
const sharp = require('./lib/pictures');

const TTL_MS = 10 * 60 * 1000;
const PENDING_MAX = 30;
const BYTES_MAX = 4 * 1024 * 1024;
const pending = new Map(); // sha256(token) -> { buffer, mime, expires }

const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const purge = (now = Date.now()) => { for (const [h, g] of pending) if (g.expires <= now) pending.delete(h); };

// buffer = an image (WebP from the hub). format png (default, widest support) or webp. -> { token, expires, mime }
async function issue(buffer, format = 'png') {
    purge();
    if (pending.size >= PENDING_MAX) { const e = new Error('Too many unused picture links. Wait a few minutes.'); e.code = 'busy'; throw e; }
    const png = format !== 'webp';
    const out = png ? await sharp(buffer).png().toBuffer() : buffer;
    if (out.length > BYTES_MAX) { const e = new Error('That picture is too large for a link.'); e.code = 'too_large'; throw e; }
    const token = crypto.randomBytes(32).toString('base64url');
    const expires = Date.now() + TTL_MS;
    pending.set(hash(token), { buffer: out, mime: png ? 'image/png' : 'image/webp', expires });
    return { token, expires, mime: png ? 'image/png' : 'image/webp' };
}

// Takes the picture (the link cannot be used again), or null.
function consume(token) {
    purge();
    if (typeof token !== 'string' || !token) return null;
    const h = hash(token);
    const g = pending.get(h) || null;
    pending.delete(h);
    return g;
}

module.exports = { issue, consume, TTL_MS };
