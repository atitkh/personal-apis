// MCP relay connectors (migration 051): other MCP servers whose approved tools the hub re-offers. Dashboard-only: no MCP action
// reads or changes connectors.
//
// MODEL
//   connectors       name (the scope is mcp-<name>), title, tool prefix, url, how to authenticate, mode (off | read | write), last check.
//   connector_tools  what the upstream lists. Nothing is exposed until the owner approves it (access read or write); a tool whose
//                    name, description, input schema or hints later change is switched off until approved again; a tool the
//                    upstream stops listing is switched off.
//   item_inputs      which inputs name the item a call is about: { place: [inputs, joined with /], numbers: [{ input, label }] }, for example
//                    owner and repo, and pull_number as "PR". Only these values go into the activity log, when they look like a plain
//                    name or a number. An input that a tool does not have, or that was renamed, only means that the call names no item.
// SECRET: the credential is one encrypted hub_settings row per connector (secretRow). It is write-only: no list, get, error,
//   audit row or log carries it.
const crypto = require('crypto');
const { HubError } = require('./errors');
const { text, oneOf, toId } = require('./lib/validate');
const secrets = require('./secretRow');
const upstream = require('./connectorClient');

class ConnectorError extends HubError {
    constructor(status, code, message, extra) { super(status, code, message); if (extra) this.extra = extra; }
}

const bad = (code, message, status = 400) => new ConnectorError(status, code, message);
const NAME_RE = /^[a-z][a-z0-9-]{1,29}$/;
const MODES = ['off', 'read', 'write'];
const AUTH = ['bearer', 'header', 'none'];
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const DESC_MAX = 4000;
const SCHEMA_MAX = 50000;
const MAX_CONNECTORS = 30;
const rowName = (id) => `secret.connector.${id}`;
const stamp = () => new Date().toISOString();
const who = (a) => String(a || 'unknown');

function stable(v) {
    if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
    return JSON.stringify(v ?? null);
}
// The fingerprint approval is bound to: name, description, input schema and the read-only / destructive hints.
const hashOf = (t) => crypto.createHash('sha256').update(stable([t.name, t.description || '', t.inputSchema, { r: t.annotations && t.annotations.readOnlyHint, d: t.annotations && t.annotations.destructiveHint }])).digest('hex');

/* ---------- cleaners ---------- */

function cleanUrl(v) {
    let u;
    try { u = new URL(String(v || '').trim()); } catch (e) { throw bad('bad_url', 'url must be a full http or https address.'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw bad('bad_url', 'url must start with http:// or https://.');
    if (u.username || u.password) throw bad('bad_url', 'Do not put a user name or password in the url; use the credential field.');
    if (/^169\.254\./.test(u.hostname) || u.hostname === 'metadata.google.internal') throw bad('bad_url', 'That address is not allowed.');
    return u.href;
}

function cleanName(v) {
    const n = String(v || '').trim().toLowerCase();
    if (!NAME_RE.test(n)) throw bad('bad_name', 'name is 2 to 30 characters: lowercase letters, digits and hyphens, starting with a letter.');
    return n;
}

const defaultPrefix = (name) => name.replace(/-/g, '_');
function cleanPrefix(v, name) {
    const p = v == null || String(v).trim() === '' ? defaultPrefix(name) : String(v).trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,19}$/.test(p)) throw bad('bad_prefix', 'prefix is up to 20 characters: lowercase letters, digits and underscores, starting with a letter.');
    return p;
}

function cleanHeader(v) {
    const h = String(v || 'Authorization').trim();
    if (!/^[A-Za-z][A-Za-z0-9-]{0,39}$/.test(h)) throw bad('bad_header', 'auth_header must be a plain header name like Authorization or X-Api-Key.');
    return h;
}

function cleanSecret(v) {
    if (v == null || v === '') return null;
    const s = String(v).trim();
    if (!s || s.length > 2000 || /[\r\n]/.test(s)) throw bad('bad_secret', 'The credential is one line of at most 2000 characters.');
    return s;
}

const INPUT_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/;
const INPUT_LABEL = /^[A-Za-z][A-Za-z0-9 -]{0,19}$/;
function cleanItemInputs(v) {
    if (v == null) return null;
    if (typeof v !== 'object' || Array.isArray(v)) throw bad('bad_item_inputs', 'item_inputs must hold place and numbers.');
    const place = v.place === undefined ? [] : v.place;
    const numbers = v.numbers === undefined ? [] : v.numbers;
    if (!Array.isArray(place) || place.length > 3 || !place.every((n) => typeof n === 'string' && INPUT_NAME.test(n))) throw bad('bad_item_inputs', 'place is up to 3 input names, like owner and repo.');
    if (!Array.isArray(numbers) || numbers.length > 4 || !numbers.every((n) => n && typeof n.input === 'string' && INPUT_NAME.test(n.input) && typeof n.label === 'string' && INPUT_LABEL.test(n.label))) throw bad('bad_item_inputs', 'numbers is up to 4 inputs, each with a short word to show, like pull_number and PR.');
    const all = [...place, ...numbers.map((n) => n.input)];
    if (new Set(all).size !== all.length) throw bad('bad_item_inputs', 'An input can be used once.');
    if (!all.length) return null;
    if (!place.length) throw bad('bad_item_inputs', 'A number needs the place it counts in, like owner and repo.');
    return JSON.stringify({ place, numbers: numbers.map(({ input, label }) => ({ input, label })) });
}
const inputsOf = (r) => { try { return r.item_inputs ? JSON.parse(r.item_inputs) : null; } catch (e) { return null; } };

// The item of one call for the activity log: { place, number?, input? }, or null. Every part of the place has to be there.
const PLACE_PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
function itemOf(inputs, args) {
    if (!inputs || !args || typeof args !== 'object') return null;
    const own = (k) => (Object.prototype.hasOwnProperty.call(args, k) ? args[k] : undefined);
    const parts = inputs.place.map(own);
    if (!parts.length || !parts.every((p) => typeof p === 'string' && PLACE_PART.test(p))) return null;
    const n = inputs.numbers.find(({ input }) => Number.isSafeInteger(own(input)) && own(input) > 0);
    return { place: parts.join('/'), ...(n ? { number: own(n.input), input: n.input } : {}) };
}

/* ---------- reading ---------- */

const row = (db, id) => {
    const r = toId(id) && db.prepare('SELECT * FROM connectors WHERE id = ?').get(toId(id));
    if (!r) throw bad('not_found', `There is no connector ${String(id).slice(0, 20)}.`, 404);
    return r;
};
const hasSecret = (db, id) => !!secrets.read(db, rowName(id));

function shape(db, r) {
    const n = (sql) => db.prepare(sql).get(r.id).n;
    return {
        id: r.id, name: r.name, title: r.title, prefix: r.prefix, url: r.url, auth_kind: r.auth_kind, auth_header: r.auth_header, mode: r.mode, personal: r.personal === 1, item_inputs: inputsOf(r),
        scope: `mcp-${r.name}`, has_secret: hasSecret(db, r.id),
        last_status: r.last_status, last_error: r.last_error, last_checked_at: r.last_checked_at, last_call_at: r.last_call_at,
        tools: n('SELECT COUNT(*) AS n FROM connector_tools WHERE connector_id = ? AND gone_at IS NULL'),
        exposed: n(`SELECT COUNT(*) AS n FROM connector_tools WHERE connector_id = ? AND ${EXPOSED}`),
        changed: n('SELECT COUNT(*) AS n FROM connector_tools WHERE connector_id = ? AND changed = 1 AND gone_at IS NULL'),
        updated_at: r.updated_at,
    };
}

const EXPOSED = 'enabled = 1 AND approved_hash IS NOT NULL AND approved_hash = def_hash AND gone_at IS NULL';

const list = (db) => db.prepare('SELECT * FROM connectors ORDER BY name').all().map((r) => shape(db, r));
const get = (db, id) => shape(db, row(db, id));

function toolShape(t) {
    const annotations = t.annotations ? JSON.parse(t.annotations) : null;
    return {
        id: t.id, name: t.name, description: t.description, input_schema: JSON.parse(t.input_schema), annotations, access: t.access, approved_def: t.approved_def ? JSON.parse(t.approved_def) : null,
        suggested_access: annotations && annotations.readOnlyHint === true ? 'read' : 'write',
        enabled: !!t.enabled, approved: t.approved_hash != null, changed: !!t.changed, gone: !!t.gone_at,
        exposed: !!(t.enabled && t.approved_hash && t.approved_hash === t.def_hash && !t.gone_at),
    };
}
// lost_inputs: the inputs that named the item in the approved definition and are gone from the changed one, so that approving it is not a surprise
function lostInputs(t, inputs) {
    if (!t.changed || !t.approved_def || !inputs) return [];
    const has = (schema, k) => Boolean(schema && schema.properties && Object.prototype.hasOwnProperty.call(schema.properties, k));
    return [...inputs.place, ...inputs.numbers.map((n) => n.input)].filter((k) => has(t.approved_def.input_schema, k) && !has(t.input_schema, k));
}
const tools = (db, id) => {
    const inputs = inputsOf(row(db, id));
    return db.prepare('SELECT * FROM connector_tools WHERE connector_id = ? ORDER BY name').all(toId(id)).map(toolShape).map((t) => ({ ...t, lost_inputs: lostInputs(t, inputs) }));
};

// What /hub/mcp may offer: the exposed tools of every connector that is not off, with the connector's mode and prefix.
function exposedTools(db) {
    return db.prepare(`SELECT c.name AS connector, c.prefix, c.mode, c.id AS connector_id, t.* FROM connector_tools t JOIN connectors c ON c.id = t.connector_id
        WHERE c.mode <> 'off' AND t.enabled = 1 AND t.approved_hash IS NOT NULL AND t.approved_hash = t.def_hash AND t.gone_at IS NULL ORDER BY c.name, t.name`).all()
        .map((t) => ({ ...toolShape(t), connector_id: t.connector_id, connector: t.connector, prefix: t.prefix, mode: t.mode, offered_as: `${t.prefix}_${t.name}`.slice(0, 64) }));
}

/* ---------- connectors ---------- */

function add(db, input, actor) {
    const given = input || {};
    const name = cleanName(given.name);
    const authKind = given.auth_kind === undefined ? 'bearer' : oneOf(bad, given.auth_kind, 'auth_kind', AUTH);
    const secret = cleanSecret(given.secret);
    if (authKind !== 'none' && !secret) throw bad('secret_required', 'Give the credential, or choose auth_kind none.');
    if (secret && !secrets.canStore()) throw bad('no_secret_key', 'HUB_SECRET_KEY is not set on the hub, so a credential cannot be saved.', 409);
    return db.transaction(() => {
        if (db.prepare('SELECT COUNT(*) AS n FROM connectors').get().n >= MAX_CONNECTORS) throw bad('too_many', `At most ${MAX_CONNECTORS} connectors.`, 409);
        const prefix = cleanPrefix(given.prefix, name);
        for (const [col, v] of [['name', name], ['prefix', prefix]]) {
            if (db.prepare(`SELECT 1 FROM connectors WHERE ${col} = ?`).get(v)) throw bad('taken', `A connector already uses that ${col}.`, 409);
        }
        const at = stamp();
        const id = Number(db.prepare(`INSERT INTO connectors (name, title, prefix, url, auth_kind, auth_header, mode, created_at, updated_at, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, 'off', ?, ?, ?)`).run(name, text(bad, given.title, 'title', 80, { collapse: true }) || name, prefix, cleanUrl(given.url), authKind,
            authKind === 'header' ? cleanHeader(given.auth_header) : null, at, at, who(actor)).lastInsertRowid);
        if (secret) secrets.write(db, rowName(id), secret);
        return get(db, id);
    })();
}

// Any of title, url, auth_kind, auth_header, prefix, personal, item_inputs, secret (a new credential; blank keeps the old one). The name never changes: scopes use it.
function edit(db, id, input, actor) {
    const given = input || {};
    return db.transaction(() => {
        const r = row(db, id);
        const next = {
            title: given.title !== undefined ? text(bad, given.title, 'title', 80, { collapse: true }) || r.name : r.title,
            url: given.url !== undefined ? cleanUrl(given.url) : r.url,
            auth_kind: given.auth_kind !== undefined ? oneOf(bad, given.auth_kind, 'auth_kind', AUTH) : r.auth_kind,
            prefix: given.prefix !== undefined ? cleanPrefix(given.prefix, r.name) : r.prefix,
            personal: r.personal,
            item_inputs: given.item_inputs !== undefined ? cleanItemInputs(given.item_inputs) : r.item_inputs,
        };
        if (given.personal !== undefined) {
            if (typeof given.personal !== 'boolean') throw bad('bad_request', 'personal must be true or false.');
            next.personal = given.personal ? 1 : 0;
        }
        next.auth_header = next.auth_kind === 'header' ? cleanHeader(given.auth_header !== undefined ? given.auth_header : r.auth_header) : null;
        if (next.prefix !== r.prefix && db.prepare('SELECT 1 FROM connectors WHERE prefix = ? AND id <> ?').get(next.prefix, r.id)) throw bad('taken', 'A connector already uses that prefix.', 409);
        const secret = cleanSecret(given.secret);
        if (secret && !secrets.canStore()) throw bad('no_secret_key', 'HUB_SECRET_KEY is not set on the hub, so a credential cannot be saved.', 409);
        if (next.auth_kind === 'none') secrets.clear(db, rowName(r.id));
        else if (secret) secrets.write(db, rowName(r.id), secret);
        else if (next.auth_kind !== r.auth_kind && !hasSecret(db, r.id)) throw bad('secret_required', 'Give the credential for this kind of sign-in.');
        db.prepare('UPDATE connectors SET title = ?, url = ?, auth_kind = ?, auth_header = ?, prefix = ?, personal = ?, item_inputs = ?, updated_at = ?, updated_by = ? WHERE id = ?')
            .run(next.title, next.url, next.auth_kind, next.auth_header, next.prefix, next.personal, next.item_inputs, stamp(), who(actor), r.id);
        upstream.resetBreaker(r.id);
        return get(db, r.id);
    })();
}

function setMode(db, id, mode, actor) {
    const r = row(db, id);
    db.prepare('UPDATE connectors SET mode = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(oneOf(bad, mode, 'mode', MODES), stamp(), who(actor), r.id);
    return get(db, r.id);
}

function remove(db, id) {
    return db.transaction(() => {
        const r = row(db, id);
        db.prepare('DELETE FROM connectors WHERE id = ?').run(r.id);
        secrets.clear(db, rowName(r.id));
        upstream.resetBreaker(r.id);
        return { id: r.id, name: r.name, deleted: true };
    })();
}

/* ---------- talking to the upstream ---------- */

const secretOf = (db, r) => (r.auth_kind === 'none' ? null : secrets.read(db, rowName(r.id)));
const noteCheck = (db, id, error) => db.prepare('UPDATE connectors SET last_status = ?, last_error = ?, last_checked_at = ? WHERE id = ?').run(error ? 'error' : 'ok', error || null, stamp(), id);

// Lists the upstream's tools and merges them into connector_tools. New tools arrive switched off and unapproved; an approved tool whose
// definition changed is flagged and stops being exposed; a tool no longer listed is marked gone. Resolves to { added, changed, gone, skipped }.
async function discover(db, id) {
    const r = row(db, id);
    let listed;
    try {
        listed = await upstream.listTools(r, secretOf(db, r));
    } catch (err) {
        noteCheck(db, r.id, err.message);
        throw err;
    }
    const out = { added: [], changed: [], gone: [], skipped: [] };
    db.transaction(() => {
        const at = stamp();
        const seen = new Set();
        for (const t of listed) {
            const schema = JSON.stringify(t.inputSchema || { type: 'object' });
            const description = t.description == null ? null : String(t.description);
            if (!TOOL_NAME.test(String(t.name)) || schema.length > SCHEMA_MAX || (description && description.length > DESC_MAX)) { out.skipped.push(String(t.name).slice(0, 64)); continue; }
            seen.add(t.name);
            const h = hashOf({ ...t, description: description || '', inputSchema: JSON.parse(schema) });
            const ann = t.annotations ? JSON.stringify({ readOnlyHint: t.annotations.readOnlyHint, destructiveHint: t.annotations.destructiveHint }) : null;
            const old = db.prepare('SELECT * FROM connector_tools WHERE connector_id = ? AND name = ?').get(r.id, t.name);
            if (!old) {
                db.prepare('INSERT INTO connector_tools (connector_id, name, description, input_schema, annotations, def_hash, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
                    .run(r.id, t.name, description, schema, ann, h, at);
                out.added.push(t.name);
                continue;
            }
            const changed = old.approved_hash && old.approved_hash !== h ? 1 : 0;
            if (changed && !old.changed) out.changed.push(t.name);
            db.prepare('UPDATE connector_tools SET description = ?, input_schema = ?, annotations = ?, def_hash = ?, changed = ?, seen_at = ?, gone_at = NULL WHERE id = ?')
                .run(description, schema, ann, h, changed, at, old.id);
        }
        for (const old of db.prepare('SELECT id, name FROM connector_tools WHERE connector_id = ? AND gone_at IS NULL').all(r.id)) {
            if (!seen.has(old.name)) { db.prepare('UPDATE connector_tools SET gone_at = ? WHERE id = ?').run(at, old.id); out.gone.push(old.name); }
        }
        noteCheck(db, r.id, null);
    })();
    return out;
}

// Connects and lists once without changing any tool. Resolves to { ok, tools } or { ok: false, error }.
async function test(db, id) {
    const r = row(db, id);
    try {
        const listed = await upstream.listTools(r, secretOf(db, r));
        noteCheck(db, r.id, null);
        return { ok: true, tools: listed.length };
    } catch (err) {
        noteCheck(db, r.id, err.message);
        return { ok: false, error: err.message };
    }
}

// Called by the relay (R2) after a call: when it happened, and whether the upstream was reachable.
const noteCall = (db, id) => db.prepare('UPDATE connectors SET last_call_at = ? WHERE id = ?').run(stamp(), id);

// For the relay: the credential of a connector, decrypted. Never put this in an answer.
const credentialFor = (db, r) => secretOf(db, r);

/* ---------- approving tools ---------- */

const needTool = (db, toolId) => {
    const t = toId(toolId) && db.prepare('SELECT * FROM connector_tools WHERE id = ?').get(toId(toolId));
    if (!t) throw bad('not_found', `There is no connector tool ${String(toolId).slice(0, 20)}.`, 404);
    return t;
};

// Approve what the upstream lists now, as read or write, and switch it on (enabled: false approves but leaves it off).
function approveTool(db, toolId, { access, enabled = true } = {}) {
    const t = needTool(db, toolId);
    if (t.gone_at) throw bad('gone', 'The upstream no longer lists this tool.', 409);
    db.prepare('UPDATE connector_tools SET approved_hash = def_hash, approved_def = ?, access = ?, enabled = ?, changed = 0 WHERE id = ?')
        .run(JSON.stringify({ description: t.description, input_schema: JSON.parse(t.input_schema) }), oneOf(bad, access, 'access', ['read', 'write']), enabled === false ? 0 : 1, t.id);
    return toolShape(needTool(db, t.id));
}

// Approve every tool that is new (never approved) in one go, each with the access the server suggests (read when it marked the tool
// read-only, otherwise write). which: 'all' or 'read' (only the tools the server marked read-only). Changed tools are never included:
// they need a look at the before and after. Returns { approved: [names], read, write, skipped_changed }.
function approveNew(db, id, which = 'all') {
    const r = row(db, id);
    if (!['all', 'read'].includes(which)) throw bad('bad_which', 'which must be all or read.', 400);
    const out = { approved: [], read: 0, write: 0, skipped_changed: 0 };
    db.transaction(() => {
        for (const t of db.prepare('SELECT * FROM connector_tools WHERE connector_id = ? AND gone_at IS NULL ORDER BY name').all(r.id)) {
            if (t.changed) { out.skipped_changed++; continue; }
            if (t.approved_hash != null) continue;
            const access = toolShape(t).suggested_access;
            if (which === 'read' && access !== 'read') continue;
            approveTool(db, t.id, { access });
            out.approved.push(t.name);
            out[access]++;
        }
    })();
    return out;
}

function disableTool(db, toolId) {
    const t = needTool(db, toolId);
    db.prepare('UPDATE connector_tools SET enabled = 0 WHERE id = ?').run(t.id);
    return toolShape(needTool(db, t.id));
}

module.exports = {
    ConnectorError, MODES, AUTH, NAME_RE, EXPOSED,
    add, edit, setMode, remove, list, get, tools, exposedTools, discover, test, noteCall, credentialFor, approveTool, approveNew, disableTool, hashOf, rowName, itemOf,
};
