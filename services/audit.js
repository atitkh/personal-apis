const { clampLimit } = require('./lib/listing');

// A short, append-only record of dashboard and key activity.
function record(db, actor, action, detail, ip) {
    db.prepare('INSERT INTO audit_log (at, actor, action, detail, ip) VALUES (?, ?, ?, ?, ?)')
        .run(new Date().toISOString(), actor, action, detail ? JSON.stringify(detail) : null, ip || null);
    // Activity may have changed the briefing: ask the webhooks for a check a few seconds from now (debounced; their own rows excluded).
    if (!String(action).startsWith('webhook_')) require('./webhooks').poke();
}

// A row made by an API key: the actor column holds the key's name (a display snapshot) and detail.key_id its id, so a
// renamed key keeps its history. Readers match by key_id and fall back to the name for rows from before key_id existed.
function recordKey(db, key, action, detail, ip) {
    record(db, key.name, action, { ...(detail || {}), key_id: key.id }, ip);
}

// The key id a row was made by, or null for rows from before key_id existed (and for people).
function keyIdOf(detail) {
    const id = detail && detail.key_id;
    return Number.isInteger(id) ? id : null;
}

// Newest first. `before` (a row id) pages back through older rows; `actions` keeps only those kinds of event.
function recent(db, limit = 50, { before, actions, hideOkReads } = {}) {
    const n = clampLimit(limit, 50, 200);
    const where = [];
    const args = [];
    const cursor = parseInt(before, 10);
    if (Number.isInteger(cursor) && cursor > 0) { where.push('id < ?'); args.push(cursor); }
    if (Array.isArray(actions) && actions.length) { where.push(`action IN (${actions.map(() => '?').join(', ')})`); args.push(...actions); }
    // Successful agent calls are reads: hidden from the default feed. Failed ones stay visible.
    if (hideOkReads) where.push("NOT (action = 'mcp_call' AND json_extract(detail, '$.ok') = 1)");
    const sql = `SELECT id, at, actor, action, detail, ip FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
    return db.prepare(sql).all(...args, n)
        .map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null }));
}

module.exports = { record, recordKey, keyIdOf, recent };
