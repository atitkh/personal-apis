#!/usr/bin/env node
// Card conversion helper (stage 7b), the dashboard side of the workspace's scripts/convert_card.py. Reads ONE JSON request on stdin and
// answers one JSON line on stdout, working through the projects service (revisions, validation), never raw SQL on projects:
//   {"op":"resolve","thread_id":"...","slugs":["a","b"]}      -> { slug, via, project: { status, discord_thread_id, next_step, title, notes_len, notes_sha, brief_len, log_total } } or { slug: null }
//   {"op":"import","slug":"a","entries":[{at,type,text}],"fields":{...},"dry":true|false,"actor":"card-converter"}
//        -> { slug, added, kept, texts (the stored text of every submitted entry, in order), fields: [names changed], dry }
// `dry` runs everything and rolls it back (the counts and the read-back are real). Fields are private ones only (discord_thread_id,
// status, notes_md, brief). Entries are idempotent on project + at + text hash (projects.logImport).
// Run inside the container so it uses the server's database:  docker exec -i personal-hub node scripts/project-card-import.js
// Options: --db <hub.db> (default: the server's file).
const crypto = require('crypto');
const db = require('../db');
const projects = require('../services/projects');

const args = process.argv.slice(2);
const dbPath = args.includes('--db') ? args[args.indexOf('--db') + 1] : null;
const sha = (t) => crypto.createHash('sha256').update(String(t), 'utf8').digest('hex');
const ALLOWED = ['discord_thread_id', 'status', 'notes_md', 'brief'];

class Rollback extends Error {}

function resolve(conn, req) {
    const tries = [];
    if (req.thread_id) tries.push([String(req.thread_id), 'thread_id']);
    for (const s of req.slugs || []) tries.push([String(s), 'slug']);
    for (const [ref, via] of tries) {
        let row = null;
        try { row = projects.needKey(conn, ref); } catch (e) { if (e.code === 'ambiguous_thread') return { slug: null, error: e.message }; }
        if (row) {
            const p = projects.get(conn, row.slug);
            return {
                slug: row.slug, via,
                project: {
                    title: p.title, status: p.status, discord_thread_id: p.discord_thread_id, next_step: p.next_step,
                    notes_len: p.notes_md ? p.notes_md.length : 0, notes_sha: p.notes_md ? sha(p.notes_md) : null, brief_len: p.brief ? p.brief.length : 0,
                    log_total: projects.logList(conn, row.slug, { limit: 1 }).total,
                },
            };
        }
    }
    return { slug: null };
}

function run(conn, req) {
    const actor = String(req.actor || 'card-converter');
    const fields = {};
    for (const [k, v] of Object.entries(req.fields || {})) {
        if (!ALLOWED.includes(k)) throw Object.assign(new Error(`field ${k} is not allowed here`), { code: 'bad_field' });
        fields[k] = v;
    }
    const work = () => {
        const log = projects.logImport(conn, req.slug, req.entries || [], actor);
        const changed = Object.keys(fields).length ? projects.update(conn, req.slug, fields, actor, { anyName: true }) : { status: 'unchanged', fields: [] };
        return { slug: log.slug, added: log.added, kept: log.kept, texts: log.texts, fields: changed.fields || [], dry: Boolean(req.dry) };
    };
    if (!req.dry) return conn.transaction(work)();
    let out;
    try { conn.transaction(() => { out = work(); throw new Rollback(); })(); } catch (e) { if (!(e instanceof Rollback)) throw e; }
    return out;
}

async function main() {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    const req = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const conn = dbPath ? db.open(dbPath) : db.get();
    const out = req.op === 'resolve' ? resolve(conn, req) : req.op === 'import' ? run(conn, req) : (() => { throw Object.assign(new Error('op is resolve or import'), { code: 'bad_request' }); })();
    process.stdout.write(`${JSON.stringify(out)}\n`);
    conn.close();
}

main().catch((e) => { process.stdout.write(`${JSON.stringify({ error: e.code || 'error', message: String(e.message).slice(0, 300) })}\n`); process.exit(1); });
