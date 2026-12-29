// Tokens for POST /hub/signals (routes/hub/signals.js). Not API keys on purpose: a sig_ token opens that one route and no other, and no API key
// or app token opens it, "*" included. Each belongs to an agent by the name the activity log uses, so its signals join the agent's other work.
// Random (192 bits), so a plain SHA-256 is enough to store them. The token is given once, by create().
const crypto = require('crypto');
const { HubError } = require('./errors');

const PREFIX = 'sig_';
const PER_AGENT_MAX = 10;
const TOUCH_EVERY_MS = 60 * 1000; // do not write last_used_at on every call

const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const bad = (field, message) => Object.assign(new HubError(400, 'bad_request', message), { field });
const shape = (r) => ({ id: r.id, agent: r.agent, label: r.label, key_prefix: r.key_prefix, created_at: r.created_at, last_used_at: r.last_used_at, revoked_at: r.revoked_at });

// An agent is an active API key, or a signed-in app under the name services/oauth.js gives it
const isAgent = (db, name) => Boolean(db.prepare('SELECT 1 FROM api_keys WHERE name = ? AND revoked_at IS NULL').get(name)
    || db.prepare("SELECT 1 FROM oauth_grants g JOIN oauth_clients c ON c.client_id = g.client_id WHERE 'oauth: ' || c.name = ? AND g.revoked_at IS NULL").get(name));

function create(db, { agent, label } = {}) {
    if (typeof agent !== 'string' || !isAgent(db, agent)) throw bad('agent', 'There is no active key or signed-in app with that name.');
    const text = typeof label === 'string' ? label.replace(/\s+/g, ' ').trim() : '';
    if (!text || text.length > 60) throw bad('label', 'Say where it is used, in at most 60 characters.');
    if (db.prepare('SELECT COUNT(*) AS n FROM signal_keys WHERE agent = ? AND revoked_at IS NULL').get(agent).n >= PER_AGENT_MAX) throw new HubError(409, 'too_many', `This agent has ${PER_AGENT_MAX} tokens already. Revoke one first.`);
    const token = PREFIX + crypto.randomBytes(24).toString('base64url');
    const id = Number(db.prepare('INSERT INTO signal_keys (agent, label, key_hash, key_prefix, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(agent, text, hash(token), token.slice(0, 8), new Date().toISOString()).lastInsertRowid);
    return { ...shape(db.prepare('SELECT * FROM signal_keys WHERE id = ?').get(id)), token };
}

// Of one agent, or all of them. Revoked ones stay in the list, marked.
const list = (db, agent) => (agent === undefined ? db.prepare('SELECT * FROM signal_keys ORDER BY id').all() : db.prepare('SELECT * FROM signal_keys WHERE agent = ? ORDER BY id').all(String(agent))).map(shape);

function revoke(db, id) {
    const r = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM signal_keys WHERE id = ? AND revoked_at IS NULL').get(Number(id));
    if (!r) throw new HubError(404, 'not_found', 'No active token with that id.');
    db.prepare('UPDATE signal_keys SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), r.id);
    return { id: r.id, agent: r.agent, label: r.label };
}

// Ends the tokens of an agent that is gone. For good: a new key or sign-in of the same name must not bring them back.
function endFor(db, agent) {
    if (!isAgent(db, agent)) db.prepare('UPDATE signal_keys SET revoked_at = ? WHERE agent = ? AND revoked_at IS NULL').run(new Date().toISOString(), agent);
}

// { id, agent } for a live token. { ended: true } for one of ours that was revoked, or whose agent has no active key or sign-in any more: it opens
// nothing, but it is no guess either. null for anything else.
function verify(db, token, now = Date.now()) {
    if (typeof token !== 'string' || !token.startsWith(PREFIX) || token.length > 80) return null;
    const r = db.prepare('SELECT id, agent, last_used_at, revoked_at FROM signal_keys WHERE key_hash = ?').get(hash(token));
    if (!r) return null;
    if (r.revoked_at || !isAgent(db, r.agent)) return { ended: true };
    if (!r.last_used_at || now - Date.parse(r.last_used_at) > TOUCH_EVERY_MS) db.prepare('UPDATE signal_keys SET last_used_at = ? WHERE id = ?').run(new Date(now).toISOString(), r.id);
    return { id: r.id, agent: r.agent };
}

module.exports = { create, list, revoke, endFor, verify, PREFIX, PER_AGENT_MAX };
