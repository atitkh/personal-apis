// One secret per hub_settings row: AES-256-GCM, key derived (scrypt, random salt) from HUB_SECRET_KEY, the row name as AAD.
const crypto = require('crypto');

const secret = () => String(process.env.HUB_SECRET_KEY || '').trim();
const derive = (salt) => crypto.scryptSync(secret(), salt, 32);
const rowOf = (db, row) => db.prepare('SELECT value, updated_at FROM hub_settings WHERE key = ?').get(row);
const cache = new Map(); // row name -> { value, key, plain }: scrypt is slow and git settings are read on every tool call

function encrypt(row, plain) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', derive(salt), iv);
    c.setAAD(Buffer.from(row));
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return JSON.stringify(Object.fromEntries(Object.entries({ salt, iv, data, tag: c.getAuthTag() }).map(([k, v]) => [k, v.toString('base64')])));
}

// null when there is no secret, the secret changed or the row is damaged.
function decrypt(row, value) {
    if (!secret()) return null;
    const hit = cache.get(row);
    if (hit && hit.value === value && hit.key === secret()) return hit.plain;
    try {
        const o = JSON.parse(value);
        const b = (k) => Buffer.from(o[k], 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', derive(b('salt')), b('iv'), { authTagLength: 16 });
        d.setAAD(Buffer.from(row));
        d.setAuthTag(b('tag'));
        const plain = Buffer.concat([d.update(b('data')), d.final()]).toString('utf8');
        cache.set(row, { value, key: secret(), plain });
        return plain;
    } catch (e) { return null; }
}

const read = (db, row) => { const r = rowOf(db, row); return r ? decrypt(row, r.value) : null; };
const updatedAt = (db, row) => { const r = rowOf(db, row); return r ? r.updated_at : null; };
function write(db, row, plain) {
    db.prepare('INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .run(row, encrypt(row, plain), new Date().toISOString());
}
const clear = (db, row) => { cache.delete(row); return db.prepare('DELETE FROM hub_settings WHERE key = ?').run(row).changes > 0; };

module.exports = { canStore: () => !!secret(), read, write, clear, updatedAt };
