// The Overleaf git token saved from the dashboard: one hub_settings row, AES-256-GCM, key derived (scrypt, random salt) from
// HUB_SECRET_KEY. The stored token wins over env OVERLEAF_GIT_KEY. It is write-only: no API, log, audit row or error carries it.
const store = require('./secretRow');

const ROW = 'secret.overleaf_token';
const SHAPE = /^olp_[A-Za-z0-9]{10,200}$/;

class TokenError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

// { token, source: 'stored'|'env'|'none' }. For git only; never put the token in an answer.
function resolve(db) {
    const stored = store.read(db, ROW);
    if (stored) return { token: stored, source: 'stored' };
    const env = String(process.env.OVERLEAF_GIT_KEY || '').trim();
    return env ? { token: env, source: 'env' } : { token: '', source: 'none' };
}

function status(db) {
    return { source: resolve(db).source, can_store: store.canStore(), updated_at: store.updatedAt(db, ROW) };
}

function set(db, token) {
    if (!store.canStore()) throw new TokenError(409, 'no_secret_key', 'HUB_SECRET_KEY is not set on the hub, so the token cannot be saved. Set it in .env and recreate the container.');
    const t = typeof token === 'string' ? token.trim() : '';
    if (!SHAPE.test(t)) throw new TokenError(400, 'bad_token', 'token is an Overleaf git token (it starts with olp_).');
    store.write(db, ROW, t);
}

const clear = (db) => store.clear(db, ROW);

module.exports = { ROW, TokenError, resolve, status, set, clear };
