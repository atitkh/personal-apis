// The Overleaf git token saved from the dashboard: one hub_settings row, AES-256-GCM, key derived (scrypt, random salt) from
// HUB_SECRET_KEY. The stored token wins over env OVERLEAF_GIT_KEY. It is write-only: no API, log, audit row or error carries it.
const crypto = require('crypto');

const ROW = 'secret.overleaf_token';
const SHAPE = /^olp_[A-Za-z0-9]{10,200}$/;
const AAD = Buffer.from(ROW);

class TokenError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const secret = () => String(process.env.HUB_SECRET_KEY || '').trim();
const derive = (salt) => crypto.scryptSync(secret(), salt, 32);
const rowOf = (db) => db.prepare('SELECT value, updated_at FROM hub_settings WHERE key = ?').get(ROW);

function encrypt(token) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', derive(salt), iv);
    c.setAAD(AAD);
    const data = Buffer.concat([c.update(token, 'utf8'), c.final()]);
    return JSON.stringify(Object.fromEntries(Object.entries({ salt, iv, data, tag: c.getAuthTag() }).map(([k, v]) => [k, v.toString('base64')])));
}

// null when there is no secret, the secret changed or the row is damaged.
function decrypt(value) {
    if (!secret()) return null;
    try {
        const o = JSON.parse(value);
        const b = (k) => Buffer.from(o[k], 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', derive(b('salt')), b('iv'), { authTagLength: 16 });
        d.setAAD(AAD);
        d.setAuthTag(b('tag'));
        return Buffer.concat([d.update(b('data')), d.final()]).toString('utf8');
    } catch (e) { return null; }
}

// { token, source: 'stored'|'env'|'none' }. For git only; never put the token in an answer.
function resolve(db) {
    const row = rowOf(db);
    const stored = row && decrypt(row.value);
    if (stored) return { token: stored, source: 'stored' };
    const env = String(process.env.OVERLEAF_GIT_KEY || '').trim();
    return env ? { token: env, source: 'env' } : { token: '', source: 'none' };
}

function status(db) {
    const row = rowOf(db);
    return { source: resolve(db).source, can_store: !!secret(), updated_at: row ? row.updated_at : null };
}

function set(db, token) {
    if (!secret()) throw new TokenError(409, 'no_secret_key', 'HUB_SECRET_KEY is not set on the hub, so the token cannot be saved. Set it in .env and recreate the container.');
    const t = typeof token === 'string' ? token.trim() : '';
    if (!SHAPE.test(t)) throw new TokenError(400, 'bad_token', 'token is an Overleaf git token (it starts with olp_).');
    db.prepare('INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .run(ROW, encrypt(t), new Date().toISOString());
}

const clear = (db) => db.prepare('DELETE FROM hub_settings WHERE key = ?').run(ROW).changes > 0;

module.exports = { ROW, TokenError, resolve, status, set, clear };
