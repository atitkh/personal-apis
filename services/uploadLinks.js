'use strict';
// One-time upload links: an agent asks for one through MCP (paper_files upload_url), then sends the file with curl, so the bytes never
// pass through a tool call. A link is a random token (kept hashed, in memory), works once, lasts 10 minutes and is bound to one paper,
// one path and the key that asked for it; the key's rights are checked again when the file arrives.
const crypto = require('crypto');
const path = require('path');
const apiKeys = require('./apiKeys');
const oauth = require('./oauth');
const pg = require('./papersGit');
const docs = require('./papersDocs');

const TTL_MS = 10 * 60 * 1000;
const PENDING_MAX = 50;
const FILE_MAX = docs.FILE_MAX;
const DOCS = 'context/docs/';
const FIGURES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf']); // what may be uploaded into paper/
const pending = new Map(); // sha256(token) -> grant

const bad = (code, message, status = 400) => new pg.PaperGitError(status, code, message);
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const purge = (now = Date.now()) => { for (const [h, g] of pending) if (g.expires <= now) pending.delete(h); };

// Where an upload may go: a plain file in context/docs, or an image/PDF anywhere under paper/.
function target(raw) {
    const p = typeof raw === 'string' ? raw.trim() : '';
    if (p.startsWith(DOCS)) return { area: 'docs', name: docs.cleanName(p.slice(DOCS.length)) };
    if (p.startsWith('paper/') && !p.includes('\\') && !p.split('/').some((s) => !s || s.startsWith('.'))) {
        if (!FIGURES.has(path.extname(p).toLowerCase())) throw bad('bad_type', `Only ${[...FIGURES].join(', ')} files are uploaded into paper/. Text files go through write.`);
        return { area: 'paper', sub: p };
    }
    throw bad('bad_path', 'path must be context/docs/<file name> or paper/<folders>/<image or pdf>.');
}

// The file must be what its name says.
function checkContent(name, buf) {
    if (!buf.length) throw bad('bad_request', 'The file is empty.');
    const ext = path.extname(name).toLowerCase();
    const at = (from, to) => buf.toString('latin1', from, to);
    const ok = ext === '.png' ? at(0, 4) === '\x89PNG'
        : ext === '.jpg' || ext === '.jpeg' ? at(0, 3) === '\xff\xd8\xff'
            : ext === '.gif' ? at(0, 4) === 'GIF8'
                : ext === '.webp' ? at(0, 4) === 'RIFF' && at(8, 12) === 'WEBP'
                    : ext === '.pdf' ? at(0, 5) === '%PDF-'
                        : ['.docx', '.pptx', '.xlsx'].includes(ext) ? at(0, 4) === 'PK\x03\x04'
                            : !buf.includes(0); // text types
    if (!ok) throw bad('bad_content', `The file content does not look like a ${ext} file.`);
}

function issue(key, { slug, path: to, description, overwrite }) {
    purge();
    if (pending.size >= PENDING_MAX) throw bad('busy', 'Too many unused upload links. Wait a few minutes.', 429);
    const t = target(to);
    const token = crypto.randomBytes(32).toString('base64url');
    const expires = Date.now() + TTL_MS;
    pending.set(hash(token), { slug, target: t, description, overwrite: overwrite === true, expires, key: { id: key.id, name: key.name } });
    return { token, expires, path: t.area === 'docs' ? DOCS + t.name : t.sub };
}

// A link for one wardrobe item's photo: the file arrives at /hub/upload like a paper file does. Bound to the item and the key.
// `kind` says whose photo: a wardrobe item or a vehicle (item_id is then the vehicle id).
function issuePhoto(key, { item_id, remove_background, kind = 'wardrobe_photo', credit }) {
    purge();
    if (pending.size >= PENDING_MAX) throw bad('busy', 'Too many unused upload links. Wait a few minutes.', 429);
    const token = crypto.randomBytes(32).toString('base64url');
    const expires = Date.now() + TTL_MS;
    pending.set(hash(token), { kind, item_id, remove_background: remove_background !== false, credit, expires, key: { id: key.id, name: key.name } });
    return { token, expires };
}

// A link for one picture to show on the live screens (services/liveShows.js). `show` is what the agent asked for.
function issueShow(key, show) {
    purge();
    if (pending.size >= PENDING_MAX) throw bad('busy', 'Too many unused upload links. Wait a few minutes.', 429);
    const token = crypto.randomBytes(32).toString('base64url');
    const expires = Date.now() + TTL_MS;
    pending.set(hash(token), { kind: 'screen_picture', show, expires, key: { id: key.id, name: key.name } });
    return { token, expires };
}

// Takes the link (it cannot be used again), or null.
function consume(token) {
    purge();
    if (typeof token !== 'string' || !token) return null;
    const h = hash(token);
    const g = pending.get(h) || null;
    pending.delete(h);
    return g;
}

// The key that asked, as it is now; null once revoked.
function currentKey(db, { id }) {
    if (typeof id === 'string' && id.startsWith('oauth:')) {
        if (!oauth.isEnabled()) return null;
        const row = db.prepare('SELECT g.scopes, c.name FROM oauth_grants g JOIN oauth_clients c ON c.client_id = g.client_id WHERE g.id = ? AND g.revoked_at IS NULL').get(Number(id.slice(6)));
        return row ? { id, name: `oauth: ${row.name}`, scopes: apiKeys.storedScopes(row.scopes) } : null;
    }
    const row = db.prepare('SELECT id, name, scopes FROM api_keys WHERE id = ? AND revoked_at IS NULL').get(id);
    return row ? { id: row.id, name: row.name, scopes: apiKeys.storedScopes(row.scopes) } : null;
}

// Writes the received file: one commit under the key's name.
async function store(cfg, base, grant, buf, author) {
    const { target: t } = grant;
    if (t.area === 'docs') {
        checkContent(t.name, buf);
        return docs.upload(cfg, base, { name: t.name, data: buf.toString('base64'), description: grant.description, overwrite: grant.overwrite }, author);
    }
    checkContent(t.sub, buf);
    return pg.locked(cfg, async () => {
        await pg.precheck(cfg);
        const g = pg.guard(cfg, base, t.sub);
        const exists = require('fs').existsSync(g.abs);
        if (exists && !grant.overwrite) throw bad('exists', `${g.sub} already exists: ask for the link with overwrite: true.`, 409);
        try {
            pg.writeAtomic(g.abs, buf);
            const commit = await pg.commitPaths(cfg, [g.rel], `${exists ? 'Replace' : 'Add'} ${g.rel}`, author);
            return { status: !commit ? 'unchanged' : exists ? 'replaced' : 'created', path: g.sub, size: buf.length, commit };
        } catch (err) { await pg.revertPaths(cfg, [g.rel]); throw err; }
    });
}

module.exports = { issue, issuePhoto, issueShow, consume, currentKey, store, target, FILE_MAX, TTL_MS };
