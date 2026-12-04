// The Git access token for the Papers-Hub remote (any host: Gitea, GitHub, ...), saved from the dashboard, encrypted and write-only.
// Resolution: stored, else env PAPERS_GIT_TOKEN, else env GITEA_ACCESS_TOKEN. The last one is a Gitea credential, so it is used only
// when the remote has the same origin as the gitea_base_url setting; it is never sent to another host.
const store = require('./secretRow');
const { TokenError } = require('./overleafToken');

const ROW = 'secret.papers_git_token';
const SHAPE = /^[\x21-\x7e]{8,500}$/;

const originOf = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch (e) { return null; } };
const clean = (v) => String(v || '').trim();

// { token, source: 'stored'|'env'|'none' }. For git only; never put the token in an answer.
function resolve(db, { env = process.env, remote = null, giteaBase = null } = {}) {
    const stored = db && store.read(db, ROW);
    if (stored) return { token: stored, source: 'stored' };
    if (clean(env.PAPERS_GIT_TOKEN)) return { token: clean(env.PAPERS_GIT_TOKEN), source: 'env' };
    const gitea = clean(env.GITEA_ACCESS_TOKEN);
    const origin = originOf(remote);
    if (gitea && origin && origin === originOf(giteaBase)) return { token: gitea, source: 'env' };
    return { token: '', source: 'none' };
}

function set(db, token) {
    if (!store.canStore()) throw new TokenError(409, 'no_secret_key', 'HUB_SECRET_KEY is not set on the hub, so the token cannot be saved. Set it in .env, or give the token in PAPERS_GIT_TOKEN.');
    const t = typeof token === 'string' ? token.trim() : '';
    if (!SHAPE.test(t)) throw new TokenError(400, 'bad_token', 'token is a Git access token: 8 to 500 characters without spaces.');
    store.write(db, ROW, t);
}

const clear = (db) => store.clear(db, ROW);
const info = (db) => ({ can_store: store.canStore(), updated_at: store.updatedAt(db, ROW) });

module.exports = { ROW, TokenError, originOf, resolve, set, clear, info };
