// Projects: the private source of truth for all of Atit's projects (code locations, run commands, where it runs, status,
// next step, notes) with a per-project publish switch that later feeds the public portfolio.
//
// MODEL (migration 026)
//   projects          one row per project. PUBLIC fields (the shape the portfolio uses): title, summary, page_md, tech,
//                     categories, date_text + date_sort, image, video, links, doi, extras. PRIVATE fields: status, na,
//                     repos, locations, deployments, commands, stack_notes, gotchas, notes_md, next_step, collaborators,
//                     discord_thread_id, card_path, vault_ref, started_on. List fields are JSON arrays of small objects.
//   project_revisions every change stores the editable fields as a new revision (rev 1 = as first filed, never
//                     rewritten); restore puts a project back to an earlier revision as a new revision.
//
// MACHINES (migration 028): a location or deployment `host` is a machine record (services/machines.js; before migration 040 a device or network entity, same id), matched by
// name or alias without regard to case. Each item stores { host_id, host } with host = the canonical name at save time; reads
// resolve the current name from host_id (a rename follows) and add host_kind and host_aliases. An unknown host is refused (400
// unknown_host, with the valid names). Rows saved before 028 keep their text with host_id null and are flagged `unlinked`
// (get, the unlinked_hosts count on list rows, hostCheck, the briefing); a restore or the import keeps such text as it is.
//
// CATEGORIES (migration 029): `categories` holds names from the shared catalog (services/projectCategories.js), the same list the
// public portfolio uses; an unknown name is refused (400 unknown_category, with the valid list). The old private `kind` is retired:
// the column stays but is never read or written; a write that sends it is refused (400 kind_retired) with a hint.
//
// APPLICABILITY (migration 029): `na` lists the facets that do not apply to a project: no_repo (no git), no_location (no local
// copy), not_deployed (nothing runs anywhere). Default empty, never guessed. A facet in `na` is not a gap: Needs-details,
// health, unlinked machines, stale and the briefing skip it. A facet cannot be N/A while it holds data (400 na_conflict).
//
// LOG + BRIEF (migration 031): project_log is an append-only timeline (type decision | shipped | blocker | note, `at`, actor, text); an
// entry is never edited or removed over /hub or MCP (it goes with its project, at the dashboard). `brief` (a private field, at most
// 1500 characters, edit with agent-write) is what an agent reads first. getCard() is the tiered read: brief, facts, next step,
// gotchas and the last 6 log entries (each cut to 300 characters; the log action has the full text), the long notes_md only on request. A project is addressed by slug or, for get/log/note, by
// its discord_thread_id (needKey).
//
// IDENTITY: slug (kebab, unique, never changes, at most 40 characters: it is the id used by REST, MCP and links) and
// public_id (the portfolio's existing integer id; imported projects keep theirs, a new one is assigned at first publish).
//
// WHO MAY WRITE WHAT (plan decisions 5 and 10): every write takes { admin }. Without it (REST api key, MCP agent):
//   - `published` cannot be sent at all (403 admin_only); the publish switch is the dashboard's;
//   - private fields, status, next_step and notes change freely;
//   - public fields may be drafted only while the project is unpublished; on a published project any change to a public
//     field is refused (403 published_locked), restore included.
// There is no delete on /hub or MCP; the dashboard deletes permanently (preview with counts, confirm).
//
// PRIVACY: titles, notes and paths are content. Audit rows carry id, rev and field NAMES only, never values.
const fs = require('fs');
const path = require('path');
const { HubError } = require('./errors');
const names = require('./names');
const recordAliases = require('./lib/recordAliases');
const validate = require('./lib/validate');
const { commitRevision, findRevision } = require('./lib/revisions');
const { limitOrDefault, clampOffset } = require('./lib/listing');
const { needConfirm, count } = require('./lib/remove');
const { toId } = validate;

const STATUSES = ['idea', 'active', 'paused', 'shipped', 'archived'];
const HOSTS = ['gitea', 'github', 'other'];
const NA_VALUES = ['no_repo', 'no_location', 'not_deployed'];
const cats = () => require('./projectCategories');
const PUBLIC_FIELDS = ['title', 'summary', 'page_md', 'tech', 'categories', 'date_text', 'date_sort', 'image', 'video', 'links', 'doi', 'extras'];
const PRIVATE_FIELDS = ['status', 'na', 'repos', 'locations', 'deployments', 'commands', 'stack_notes', 'gotchas', 'notes_md', 'next_step',
    'collaborators', 'discord_thread_id', 'card_path', 'vault_ref', 'started_on', 'brief', 'aliases'];
const FIELDS = [...PUBLIC_FIELDS, ...PRIVATE_FIELDS];
const JSON_FIELDS = ['tech', 'categories', 'links', 'extras', 'na', 'repos', 'locations', 'deployments', 'commands', 'collaborators', 'aliases'];
const LIST_MAX = 200;
const PAGE_MAX = 100000;
const NOTES_MAX = 100000;
const NOTE_APPEND_MAX = 5000;
const BRIEF_MAX = 1500;
const LOG_TYPES = ['decision', 'shipped', 'blocker', 'note'];
const LOG_TEXT_MAX = 20000; // an import may carry a long dated bullet; a person or agent writes up to NOTE_APPEND_MAX
const LOG_PAGE = 20;
const LOG_PAGE_MAX = 100;
const CARD_LOG = 6;
const CARD_LOG_CHARS = 300;
const SLUG_MAX = 40;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const VAULT_SENTENCE = 'Keep passwords, numbers and keys in the vault, not here: this field is only the name of the vault item.';

class ProjectError extends HubError {
    constructor(status, code, message, extra) {
        super(status, code, message);
        if (extra) this.extra = extra;
    }
}

const bad = (code, message, status = 400, extra) => new ProjectError(status, code, message, extra);
const REVISIONS = { table: 'projects', revTable: 'project_revisions', fk: 'project_id' };
const stamp = () => new Date().toISOString();
const who = (actor) => String(actor || 'unknown');
const fieldErr = (code, message, field) => bad(code, message, 400, { field });

/* ---------- cleaning ---------- */

// Single-line text: NFKC, whitespace collapsed (like the other domains). `verbatim` (the import) keeps strings exactly.
const line = (v, name, max, o = {}) => validate.text(bad, v, name, max, { field: true, collapse: true, ...o });

// Multi-line text (markdown, notes): kept as written apart from trimming the ends; blank means none.
function block(v, name, max) {
    if (v == null) return null;
    if (typeof v !== 'string') throw fieldErr('bad_request', `${name} must be text.`, name);
    if (v.length > max) throw fieldErr('bad_request', `${name} is longer than ${max} characters.`, name);
    const s = v.trim();
    return s ? s : null;
}

function exact(v, name, max) {
    if (v == null) return null;
    if (typeof v !== 'string') throw fieldErr('bad_request', `${name} must be text.`, name);
    if (v.length > max) throw fieldErr('bad_request', `${name} is longer than ${max} characters.`, name);
    return v;
}

function listOf(v, name, max) {
    if (v == null || v === '') return [];
    const arr = typeof v === 'string' ? safeJson(v) : v;
    if (!Array.isArray(arr)) throw fieldErr('bad_request', `${name} must be a list.`, name);
    if (arr.length > max) throw fieldErr('bad_request', `${name} has more than ${max} entries.`, name);
    return arr;
}

function safeJson(s) { try { return JSON.parse(s); } catch (e) { return s; } }

// A list of short strings: tidy, no blanks, no duplicates. Verbatim keeps every entry as it is.
function strings(v, name, max, len, verbatim) {
    const out = [];
    for (const item of listOf(v, name, max)) {
        if (verbatim) {
            if (typeof item !== 'string') throw fieldErr('bad_request', `${name} must be a list of text.`, name);
            out.push(item);
            continue;
        }
        const s = line(item, `each of ${name}`, len);
        if (s && !out.includes(s)) out.push(s);
    }
    return out;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const two = (n) => String(n).padStart(2, '0');

// Best effort sort key from the display text: "2022" -> 2022, "October 2024" -> 2024-10, "Dec 10, 2024" -> 2024-12-10.
function deriveDateSort(t) {
    if (t == null) return null;
    const s = String(t).trim();
    if (!s) return null;
    const iso = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(s);
    if (iso) return iso[3] ? `${iso[1]}-${iso[2]}-${iso[3]}` : iso[2] ? `${iso[1]}-${iso[2]}` : iso[1];
    const y = /\b((?:19|20)\d{2})\b/.exec(s);
    if (!y) return null;
    const rest = s.replace(y[0], ' ');
    const m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.exec(rest);
    if (!m) return y[1];
    const mon = MONTHS[m[1].toLowerCase()];
    const d = /\b(\d{1,2})\b/.exec(rest.replace(m[0], ' '));
    const day = d ? Number(d[1]) : 0;
    return day >= 1 && day <= 31 ? `${y[1]}-${two(mon)}-${two(day)}` : `${y[1]}-${two(mon)}`;
}

function cleanDateSort(v) {
    const s = line(v, 'date_sort', 10);
    if (s == null) return null;
    if (!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(s)) throw fieldErr('bad_date', 'date_sort is a year, a month or a day: 2024, 2024-10 or 2024-10-05.', 'date_sort');
    return s;
}

function cleanDay(v, name) {
    const s = line(v, name, 10);
    if (s == null) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    const d = m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (!m || d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
        throw fieldErr('bad_date', `${name} is a date like 2026-11-27.`, name);
    }
    return s;
}

function cleanSlug(v) {
    const raw = line(v, 'slug', SLUG_MAX);
    const s = raw && raw.toLowerCase();
    if (!s || !SLUG_RE.test(s)) throw fieldErr('bad_slug', `slug is lowercase letters, numbers and single dashes, up to ${SLUG_MAX} characters (like data-echo).`, 'slug');
    return s;
}

// A slug from a title: "NFT Viewer - VR" -> nft-viewer-vr. Never empty.
function slugify(title) {
    let s = String(title == null ? '' : title).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (s.length > SLUG_MAX) s = s.slice(0, SLUG_MAX).replace(/-+$/g, '');
    return s || 'project';
}

// First free slug: base, base-2, base-3 ... (kept within SLUG_MAX).
function freeSlug(db, base) {
    const taken = (s) => !!db.prepare('SELECT 1 FROM projects WHERE slug = ? COLLATE NOCASE').get(s);
    if (!taken(base)) return base;
    for (let n = 2; n < 10000; n++) {
        const suffix = `-${n}`;
        const cand = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/g, '')}${suffix}`;
        if (!taken(cand)) return cand;
    }
    throw bad('exists', 'Could not find a free slug.', 409);
}

// Hosts, owners and names from a repo url, best effort: https://github.com/atitkh/Hub.git -> github, atitkh, Hub.
// `giteaHosts`: more host names that count as our Gitea (the public and the internal address, see giteaLinks.giteaHosts).
function repoParts(url, giteaHosts = []) {
    const m = /^(?:https?:\/\/(?:[^/@]+@)?|ssh:\/\/(?:[^/@]+@)?|git@)([^/:]+)(?::\d+)?[/:]+([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
    if (!m) return {};
    const host = /github\.com$/i.test(m[1]) ? 'github' : /gitea/i.test(m[1]) || giteaHosts.includes(m[1].toLowerCase()) ? 'gitea' : 'other';
    return { host, owner: m[2], name: m[3] };
}

const item = (v, name, allowed) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw fieldErr('bad_request', `Each of ${name} must be an object.`, name);
    for (const k of Object.keys(v)) if (!allowed.includes(k)) throw fieldErr('bad_field', `${name}: unknown key ${k.slice(0, 30)}.`, name);
    return v;
};

// A Gitea repo with owner and name is stored with the public link (giteaLinks), never the address the hub reaches Gitea at.
function cleanRepos(v, ctx = {}) {
    const links = ctx.db ? require('./giteaLinks') : null;
    const known = links ? links.giteaHosts(ctx.db) : [];
    return listOf(v, 'repos', 10).map((r) => {
        item(r, 'repos', ['url', 'host', 'owner', 'name', 'role']);
        const url = line(r.url, 'repo url', 300);
        if (!url) throw fieldErr('bad_repo', 'Each repo needs a url.', 'repos');
        const parts = repoParts(url, known);
        const host = r.host == null || r.host === '' ? parts.host || 'other' : r.host;
        if (!HOSTS.includes(host)) throw fieldErr('bad_repo', `repo host must be one of: ${HOSTS.join(', ')}.`, 'repos');
        const out = {
            url, host,
            owner: line(r.owner, 'repo owner', 80) || parts.owner || null,
            name: line(r.name, 'repo name', 80) || parts.name || null,
            role: line(r.role, 'repo role', 40),
        };
        return links ? links.publicRepo(links.publicOf(ctx.db), out) : out;
    });
}

/* ---------- machine registry (migration 028, 040): hosts are machine records (services/machines.js) ---------- */

const MACHINE_KINDS = ['device', 'network'];
const HOST_LIST_MAX = 50;

// The registry as the db has it now: [{ id, kind, name, aliases }] and a lookup by id. Read per call, never cached.
function registry(db) {
    // Devices the Tailscale sync matched also carry `ts` ({ online (null while Tailscale is unavailable), last_seen }); no IPs.
    const ts = require('./tailscaleSync').statusMap(db);
    const list = db.prepare("SELECT id, kind, name, aliases FROM machines WHERE kind IN ('device', 'network') ORDER BY kind, name COLLATE NOCASE").all()
        .map((r) => ({ id: r.id, kind: r.kind, name: r.name, aliases: parse(r.aliases, []).filter((a) => typeof a === 'string'), ...(ts.has(r.id) ? { ts: ts.get(r.id) } : {}) }));
    return { list, byId: new Map(list.map((m) => [m.id, m])) };
}

// The machine whose name (else whose alias) equals `text`, any case. Null when none; 400 when the text names several.
function matchMachine(reg, text) {
    const n = String(text).trim().toLowerCase();
    const named = reg.list.filter((m) => m.name.toLowerCase() === n);
    const hits = named.length ? named : reg.list.filter((m) => m.aliases.some((a) => a.toLowerCase() === n));
    if (hits.length > 1) throw bad('ambiguous_host', `More than one device or network goes by that name (${hits.map((m) => m.name).join(', ')}). Give the exact name.`);
    return hits[0] || null;
}

function unknownHost(reg, text, field) {
    const names = reg.list.map((m) => m.name);
    const shown = names.slice(0, HOST_LIST_MAX).join(', ');
    const msg = names.length
        ? `${text ? `"${String(text).slice(0, 60)}" is not a known machine.` : 'host_id is not a machine.'} Valid hosts in ${field}: ${shown}${names.length > HOST_LIST_MAX ? ', ...' : ''}. A machine that is not listed has to be added in Machines first (a device or network); then use its name or an alias here.`
        : `There are no machines yet. Add the machine in Machines first (a device or network); then use its name or an alias in ${field}.`;
    return bad('unknown_host', msg, 400, { field, valid: names.slice(0, HOST_LIST_MAX) });
}

// text and/or host_id as sent -> { host_id, host } with host = the canonical name now. The text decides when it names a
// machine; a host_id fills in when the text is empty or names nothing. Without a match a save is refused (400); the import
// and a restore (verbatim) keep the text as an unlinked legacy value instead. No db (a bare build): the text is kept as it is.
function linkHost(ctx, text, rawId, field) {
    let id = null;
    if (rawId != null && rawId !== '') {
        id = Number(rawId);
        if (!Number.isInteger(id) || id < 1) throw fieldErr('bad_request', 'host_id is the id of a machine.', field);
    }
    if (!ctx.db) return { host_id: id, host: text };
    const reg = ctx.registry();
    let m = null;
    if (text) {
        try { m = matchMachine(reg, text); } catch (err) { if (!ctx.verbatim) throw err; }
    }
    if (!m && id != null) m = reg.byId.get(id) || null;
    if (m) return { host_id: m.id, host: m.name };
    if (!text) {
        if (id == null || ctx.verbatim) return { host_id: null, host: null };
        throw unknownHost(reg, null, field);
    }
    if (ctx.verbatim) return { host_id: null, host: text };
    throw unknownHost(reg, text, field);
}

function cleanLocations(v, ctx) {
    return listOf(v, 'locations', 20).map((l) => {
        item(l, 'locations', ['host', 'host_id', 'path', 'note', 'unlinked', 'host_aliases', 'host_kind', 'host_online', 'host_last_seen']);
        const host = line(l.host, 'location host', 60);
        const p = line(l.path, 'location path', 300);
        if ((!host && (l.host_id == null || l.host_id === '')) || !p) throw fieldErr('bad_location', 'Each location needs a host and a path.', 'locations');
        return { ...linkHost(ctx, host, l.host_id, 'locations'), path: p, note: line(l.note, 'location note', 200) };
    });
}

function cleanDeployments(v, ctx) {
    return listOf(v, 'deployments', 20).map((d) => {
        item(d, 'deployments', ['host', 'host_id', 'url', 'port', 'container', 'note', 'unlinked', 'host_aliases', 'host_kind', 'host_online', 'host_last_seen']);
        let port = d.port == null || d.port === '' ? null : Number(d.port);
        if (port != null && !(Number.isInteger(port) && port >= 1 && port <= 65535)) throw fieldErr('bad_deployment', 'port is a number from 1 to 65535.', 'deployments');
        const text = line(d.host, 'deployment host', 60);
        const out = { ...linkHost(ctx, text, d.host_id, 'deployments'), url: line(d.url, 'deployment url', 300), port, container: line(d.container, 'deployment container', 80), note: line(d.note, 'deployment note', 200) };
        if (!out.host && !out.url && !out.container) throw fieldErr('bad_deployment', 'Each deployment needs a host, a url or a container.', 'deployments');
        return out;
    });
}

function cleanCommands(v) {
    return listOf(v, 'commands', 30).map((c) => {
        item(c, 'commands', ['label', 'command']);
        const label = line(c.label, 'command label', 60);
        const command = exact(c.command, 'command', 500);
        if (!label || !command || !command.trim()) throw fieldErr('bad_command', 'Each command needs a label and a command.', 'commands');
        return { label, command: command.trim() };
    });
}

function cleanExtras(v, verbatim) {
    if (v == null || v === '') return {};
    const o = typeof v === 'string' ? safeJson(v) : v;
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw fieldErr('bad_extras', 'extras must be an object.', 'extras');
    if (JSON.stringify(o).length > 4000) throw fieldErr('bad_extras', 'extras is longer than 4000 characters.', 'extras');
    return verbatim ? o : JSON.parse(JSON.stringify(o));
}

// The vault item NAME only. Reuses the preferences check for text that looks like a key, a token or a long number.
function cleanVaultRef(v) {
    const s = line(v, 'vault_ref', 120);
    if (s == null) return null;
    if (require('./preferences').looksSecret(s)) throw fieldErr('secret_like', `That looks like a password, number or key. ${VAULT_SENTENCE}`, 'vault_ref');
    return s;
}

function cleanCardPath(v) {
    const s = line(v, 'card_path', 200);
    if (s == null) return null;
    if (s.startsWith('/') || s.split('/').includes('..')) throw fieldErr('bad_path', 'card_path is a relative path like memory/projects/dataecho.md.', 'card_path');
    return s;
}

function cleanNa(v) {
    const arr = listOf(v, 'na', 10);
    const out = [];
    for (const x of arr) {
        if (!NA_VALUES.includes(x)) throw fieldErr('bad_na', `na lists facets that do not apply: ${NA_VALUES.join(', ')}.`, 'na');
        if (!out.includes(x)) out.push(x);
    }
    return NA_VALUES.filter((x) => out.includes(x));
}

function cleanDiscord(v) {
    if (v == null || v === '') return null;
    const s = String(v).trim();
    if (!/^\d{5,30}$/.test(s)) throw fieldErr('bad_discord', 'discord_thread_id is the thread id (digits only).', 'discord_thread_id');
    return s;
}

// One cleaner per field. `V` = verbatim: the import keeps what is in the portfolio file exactly (an empty video stays "").
const CLEAN = {
    title: (v, V) => { const t = V ? exact(v, 'title', 120) : line(v, 'title', 120); if (!t || !t.trim()) throw fieldErr('bad_title', 'title is required (1 to 120 characters).', 'title'); return t; },
    summary: (v, V) => (V ? exact(v, 'summary', 2000) : block(v, 'summary', 2000)),
    page_md: (v, V) => (V ? exact(v, 'page_md', PAGE_MAX) : block(v, 'page_md', PAGE_MAX)),
    tech: (v, V) => strings(v, 'tech', 40, 60, V),
    categories: (v, V, ctx) => (V || !ctx || !ctx.db ? strings(v, 'categories', 20, 40, V) : cats().checkList(ctx.db, strings(v, 'categories', 20, 40, false), bad)),
    date_text: (v, V) => (V ? exact(v, 'date_text', 40) : line(v, 'date_text', 40)),
    date_sort: (v) => cleanDateSort(v),
    image: (v, V) => (V ? exact(v, 'image', 500) : line(v, 'image', 500, { collapse: false })),
    video: (v, V) => (V ? exact(v, 'video', 500) : line(v, 'video', 500, { collapse: false })),
    links: (v, V) => strings(v, 'links', 20, 500, V),
    doi: (v, V) => (V ? exact(v, 'doi', 120) : line(v, 'doi', 120)),
    extras: (v, V) => cleanExtras(v, V),
    status: (v) => { if (!STATUSES.includes(v)) throw fieldErr('bad_status', `status must be one of: ${STATUSES.join(', ')}.`, 'status'); return v; },
    na: (v) => cleanNa(v),
    repos: (v, V, ctx) => cleanRepos(v, ctx),
    locations: (v, V, ctx) => cleanLocations(v, ctx),
    deployments: (v, V, ctx) => cleanDeployments(v, ctx),
    commands: (v) => cleanCommands(v),
    stack_notes: (v) => block(v, 'stack_notes', 4000),
    gotchas: (v) => block(v, 'gotchas', 4000),
    notes_md: (v) => block(v, 'notes_md', NOTES_MAX),
    next_step: (v) => line(v, 'next_step', 500),
    aliases: (v) => recordAliases.clean(v),
    collaborators: (v) => strings(v, 'collaborators', 20, 80, false),
    discord_thread_id: (v) => cleanDiscord(v),
    card_path: (v) => cleanCardPath(v),
    vault_ref: (v) => cleanVaultRef(v),
    started_on: (v) => cleanDay(v, 'started_on'),
    brief: (v) => { if (typeof v === 'string' && v.length > BRIEF_MAX) throw fieldErr('brief_too_long', `brief is longer than ${BRIEF_MAX} characters (it has ${v.length}): keep it short, the details live in the facts, the log and the notes.`, 'brief'); return block(v, 'brief', BRIEF_MAX); },
};

// The fields as the editor sees them: defaults for a new project.
const DEFAULTS = {
    title: null, summary: null, page_md: null, tech: [], categories: [], date_text: null, date_sort: null, image: null, video: null, links: [], doi: null,
    extras: {}, status: 'idea', na: [], repos: [], locations: [], deployments: [], commands: [], stack_notes: null, gotchas: null, notes_md: null,
    next_step: null, collaborators: [], discord_thread_id: null, card_path: null, vault_ref: null, started_on: null, brief: null, aliases: [],
};

function refuseKind(given, db) {
    if (given && 'kind' in given) throw fieldErr('kind_retired', `kind is retired: use categories (a list of names from the shared catalog: ${db ? cats().names(db).join(', ') : 'see the Manage categories panel'}).`, 'kind');
}

// A facet cannot be N/A while it holds data: say which one, so nobody ends up with a repo on a project that "has no repo".
const NA_DATA = { no_repo: ['repos', 'a repo'], no_location: ['locations', 'a location'], not_deployed: ['deployments', 'a deployment'] };
function checkNa(f) {
    for (const x of f.na) {
        const [field, what] = NA_DATA[x];
        if (f[field].length) throw fieldErr('na_conflict', `${x} is set but the project lists ${what}. Remove the ${field} first, or take ${x} off na.`, 'na');
    }
}
const naOf = (f) => (Array.isArray(f.na) ? f.na : []);

// Input -> the full set of editable fields. Only fields that were sent are cleaned; the rest come from `current`.
// A changed date_text without a date_sort derives the sort key again.
function build(input, current = DEFAULTS, { verbatim = false, allow = [], db } = {}) {
    const given = input || {};
    refuseKind(given, db);
    for (const k of Object.keys(given)) {
        if (!FIELDS.includes(k) && k !== 'note' && !allow.includes(k)) throw bad('bad_field', `Unknown field ${k.slice(0, 40)}.`);
    }
    const f = {};
    let reg = null;
    const ctx = { db, verbatim, registry: () => reg || (reg = registry(db)) };
    for (const k of FIELDS) f[k] = given[k] === undefined ? current[k] : CLEAN[k](given[k], verbatim, ctx);
    if (given.date_text !== undefined && given.date_sort === undefined) f.date_sort = deriveDateSort(f.date_text);
    if (!verbatim && ['na', 'repos', 'locations', 'deployments'].some((k) => given[k] !== undefined)) checkNa(f);
    return f;
}

/* ---------- rows, shapes, reads ---------- */

const parse = (v, fallback) => { try { const x = JSON.parse(v); return x == null ? fallback : x; } catch (e) { return fallback; } };

// The editable fields as stored in a revision (lists as real arrays); `published` rides along for the history only.
function editable(row) {
    const f = {};
    for (const k of FIELDS) f[k] = JSON_FIELDS.includes(k) ? parse(row[k], DEFAULTS[k]) : row[k] == null ? null : row[k];
    return f;
}
const snapshot = (row) => ({ ...editable(row), published: row.published ? 1 : 0 });
const snapshotOf = snapshot;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const need = (db, ref) => {
    const s = typeof ref === 'string' || typeof ref === 'number' ? String(ref).trim() : '';
    const row = s && s.length <= SLUG_MAX ? db.prepare('SELECT * FROM projects WHERE slug = ? COLLATE NOCASE').get(s) : null;
    if (!row) throw bad('not_found', `There is no project ${String(ref).slice(0, 40)}.`, 404);
    return row;
};

// Like need(), but a string of 5 to 30 digits that is not a slug is a Discord thread id (get, log and note accept it as the key).
// A thread id held by two projects is refused (409) with their slugs: use the slug.
const needKey = (db, ref) => {
    const s = typeof ref === 'string' || typeof ref === 'number' ? String(ref).trim() : '';
    if (/^\d{5,30}$/.test(s)) {
        if (s.length <= SLUG_MAX) { const bySlug = db.prepare('SELECT * FROM projects WHERE slug = ? COLLATE NOCASE').get(s); if (bySlug) return bySlug; }
        const rows = db.prepare('SELECT * FROM projects WHERE discord_thread_id = ?').all(s);
        if (rows.length === 1) return rows[0];
        if (rows.length > 1) throw bad('ambiguous_thread', `More than one project holds that thread id (${rows.map((r) => r.slug).join(', ')}): use the slug.`, 409);
    }
    return need(db, ref);
};

const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// A location or deployment as read: a host_id that still names a device or network gives the CURRENT name (a rename follows)
// plus its aliases and kind; anything else keeps the text it was saved with, host_id null, and `unlinked: true` when there
// was a host text at all (old free-text rows, or a machine that was deleted or is no longer a device or network).
function resolveItem(reg, it) {
    if (!it || typeof it !== 'object') return it;
    const { host_id: id, ...rest } = it;
    const m = id != null ? reg.byId.get(Number(id)) : null;
    if (m) return { ...rest, host_id: m.id, host: m.name, host_kind: m.kind, host_aliases: m.aliases.slice(), ...(m.ts ? { host_online: m.ts.online, host_last_seen: m.ts.last_seen } : {}) };
    return { ...rest, host_id: null, ...(rest.host ? { unlinked: true } : {}) };
}
function resolveHosts(db, f, known) {
    const reg = known || registry(db);
    // Gitea repo links are rebuilt on every read from the public address: legacy rows may still hold http://localhost:9999/... urls.
    const links = require('./giteaLinks');
    return { ...f, repos: links.publicRepos(links.publicOf(db), f.repos), locations: f.locations.map((l) => resolveItem(reg, l)), deployments: f.deployments.map((d) => resolveItem(reg, d)) };
}
// The locations and deployments that count: a facet marked N/A is skipped (a project with no_location has no gap there).
const counted = (f) => [...(naOf(f).includes('no_location') ? [] : f.locations), ...(naOf(f).includes('not_deployed') ? [] : f.deployments)];
// True when a project still lacks a repo or a location it is supposed to have.
const needsDetails = (f) => (!naOf(f).includes('no_repo') && !f.repos.length) || (!naOf(f).includes('no_location') && !f.locations.length);
const countUnlinked = (reg, f) => counted(f).filter((x) => x && x.host && !(x.host_id != null && reg.byId.has(Number(x.host_id)))).length;

function shape(row, o = {}) {
    const f = editable(row);
    const out = {
        id: row.id, slug: row.slug, public_id: row.public_id == null ? null : row.public_id, published: row.published ? 1 : 0,
        ...f,
        last_touched_at: row.last_touched_at || null,
        rev: row.current_rev, created_at: row.created_at, updated_at: row.updated_at, updated_by: row.updated_by,
    };
    if (o.noPage) { delete out.page_md; out.page_chars = row.page_md == null ? 0 : row.page_md.length; }
    return out;
}

// What a list row says: enough to pick a project, never the page or the notes.
function brief(row, reg) {
    const f = editable(row);
    return {
        id: row.id, slug: row.slug, public_id: row.public_id == null ? null : row.public_id, published: row.published ? 1 : 0, title: f.title, aliases: f.aliases,
        summary: f.summary == null ? null : clip(f.summary, 200), status: f.status, na: naOf(f), next_step: f.next_step, tech: f.tech, categories: f.categories,
        date_text: f.date_text, date_sort: f.date_sort, has_page: row.page_md != null && row.page_md !== '',
        repo_count: f.repos.length, location_count: f.locations.length, ...(reg ? { unlinked_hosts: countUnlinked(reg, f) } : {}), started_on: f.started_on, last_touched_at: row.last_touched_at || null, last_log_at: row.last_log_at || null,
        rev: row.current_rev, updated_at: row.updated_at,
    };
}

const cleanLimit = (v, def) => limitOrDefault(v, def, LIST_MAX);
const STATUS_ORDER = `CASE status ${['active', 'paused', 'idea', 'shipped', 'archived'].map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')} END`;

// Filters: status, published (0/1/true/false), category (a catalog name), q (a piece of the title, slug, summary, next step or notes).
// Active first, then paused, idea, shipped, archived; by title within a status.
function list(db, { status, published, kind, category, q, limit, offset } = {}) {
    if (kind != null && kind !== '') throw fieldErr('kind_retired', 'kind is retired: filter with category (a name from the shared catalog).', 'kind');
    const where = [];
    const args = {};
    if (status != null && status !== '') {
        if (!STATUSES.includes(status)) throw fieldErr('bad_status', `status must be one of: ${STATUSES.join(', ')}.`, 'status');
        where.push('status = @status');
        args.status = status;
    }
    if (published != null && published !== '') {
        const p = published === true || published === 1 || published === '1' || published === 'true' ? 1
            : published === false || published === 0 || published === '0' || published === 'false' ? 0 : null;
        if (p == null) throw fieldErr('bad_request', 'published is 0 or 1.', 'published');
        where.push('published = @published');
        args.published = p;
    }
    if (category != null && category !== '') {
        const name = cats().canonical(db, String(category));
        if (!name) throw fieldErr('unknown_category', `"${String(category).slice(0, 40)}" is not a category. Valid categories: ${cats().names(db).join(', ')}.`, 'category');
        where.push('EXISTS (SELECT 1 FROM json_each(projects.categories) je WHERE je.value = @category)');
        args.category = name;
    }
    if (typeof q === 'string' && q.trim()) {
        args.q = `%${q.trim().slice(0, 80).toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        where.push(`LOWER(COALESCE(title, '') || ' ' || slug || ' ' || COALESCE(summary, '') || ' ' || COALESCE(categories, '') || ' ' || COALESCE(next_step, '') || ' ' || COALESCE(notes_md, '')) LIKE @q ESCAPE '\\'`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM projects ${clause}`).get(args).n;
    const off = clampOffset(offset);
    const lim = cleanLimit(limit, LIST_MAX);
    const rows = db.prepare(`SELECT projects.*, (SELECT MAX(at) FROM project_log WHERE project_log.project_id = projects.id) AS last_log_at FROM projects ${clause} ORDER BY ${STATUS_ORDER}, title COLLATE NOCASE, id LIMIT @lim OFFSET @off`).all({ ...args, lim, off });
    const reg = registry(db);
    return { total, offset: off, limit: lim, projects: rows.map((r) => brief(r, reg)) };
}

// One project by slug. `rev` shows it as it was at that revision (published, public_id and slug are always the current ones).
// The entity this record stands for (migration 030): its id and name, or nulls. A pointer, not content of the record: not in revisions.
function withEntity(db, row, out) {
    const e = row.entity_id == null ? null : db.prepare('SELECT name FROM entities WHERE id = ?').get(row.entity_id);
    return { ...out, entity_id: e ? row.entity_id : null, entity_name: e ? e.name : null };
}

function get(db, ref, { rev, noPage } = {}) {
    const row = needKey(db, ref);
    if (rev == null || rev === '' || Number(rev) === row.current_rev) return withEntity(db, row, { ...resolveHosts(db, shape(row, { noPage })), revisions: row.current_rev });
    const r = findRevision(db, REVISIONS, row.id, rev);
    if (!r) throw bad('no_revision', `Revision ${String(rev).slice(0, 10)} does not exist.`, 404);
    const snap = JSON.parse(r.snapshot);
    const old = { ...row };
    for (const k of FIELDS) if (k in snap) old[k] = JSON_FIELDS.includes(k) ? JSON.stringify(snap[k]) : snap[k];
    return withEntity(db, row, { ...resolveHosts(db, shape({ ...old, current_rev: r.rev, updated_at: r.at, updated_by: r.actor }, { noPage })), revisions: row.current_rev });
}

// "Where is it": a title, a slug, a path (inside a project's folder counts) or a repo or container fragment -> the
// projects it matches, best first, with where they live and how to run them.
function locate(db, q, { limit = 10 } = {}) {
    const raw = line(q, 'q', 200);
    if (!raw || raw.length < 2) throw fieldErr('bad_request', 'Give at least two characters to look for.', 'q');
    const n = raw.toLowerCase();
    const found = [];
    const reg = registry(db);
    for (const row of db.prepare('SELECT * FROM projects').all()) {
        const f = resolveHosts(db, editable(row), reg);
        let score = 0;
        const title = String(f.title || '').toLowerCase();
        if (row.slug === n || title === n) score = 100;
        else if (row.slug.includes(n) || title.includes(n)) score = 60;
        for (const l of f.locations) {
            const p = l.path.toLowerCase().replace(/\/+$/, '');
            if (p === n.replace(/\/+$/, '')) score = Math.max(score, 90);
            else if (p && n.startsWith(`${p}/`)) score = Math.max(score, 80 + Math.min(p.length, 10) / 100);
            else if (p.includes(n)) score = Math.max(score, 50);
        }
        for (const r of f.repos) {
            if ([r.url, r.name, r.owner && r.name ? `${r.owner}/${r.name}` : ''].some((x) => x && String(x).toLowerCase().includes(n))) score = Math.max(score, 55);
        }
        for (const d of f.deployments) {
            if ([d.container, d.url].some((x) => x && String(x).toLowerCase().includes(n))) score = Math.max(score, 40);
        }
        // Machines: by the machine's current name or any of its aliases (a hostname), also for old rows by their text.
        for (const x of [...f.locations, ...f.deployments]) {
            const names = [x.host, ...(x.host_aliases || [])].filter(Boolean).map((t) => String(t).toLowerCase());
            if (names.includes(n)) score = Math.max(score, 65);
            else if (names.some((t) => t.includes(n))) score = Math.max(score, 35);
        }
        if (score) found.push({ score, row, f });
    }
    found.sort((a, b) => b.score - a.score || String(a.f.title).localeCompare(String(b.f.title)));
    const max = Math.min(Math.max(Number(limit) || 10, 1), 20);
    return {
        count: Math.min(found.length, max), total: found.length,
        projects: found.slice(0, max).map(({ row, f }) => ({
            slug: row.slug, title: f.title, status: f.status, published: row.published ? 1 : 0, categories: f.categories, na: naOf(f), next_step: f.next_step,
            locations: f.locations, repos: f.repos, deployments: f.deployments, commands: f.commands, card_path: f.card_path, discord_thread_id: f.discord_thread_id,
        })),
    };
}

// Newest first; what changed is read with get(slug, { rev }). Revision rows carry no field values.
function history(db, ref) {
    const row = need(db, ref);
    return db.prepare('SELECT rev, source, actor, note, at FROM project_revisions WHERE project_id = ? ORDER BY rev DESC').all(row.id)
        .map((r) => ({ ...r, current: r.rev === row.current_rev }));
}

// The `projects` check for machine names: every location or deployment host that is not linked to a device or network yet
// (old free-text rows, a deleted machine): [{ slug, title, where, host }]. Read only; fixing one is a normal save of the project.
function hostCheck(db) {
    const reg = registry(db);
    const out = [];
    for (const row of db.prepare('SELECT * FROM projects ORDER BY title COLLATE NOCASE').all()) {
        const f = editable(row);
        for (const [where, list] of [['locations', naOf(f).includes('no_location') ? [] : f.locations], ['deployments', naOf(f).includes('not_deployed') ? [] : f.deployments]]) {
            for (const x of list) if (x && x.host && !(x.host_id != null && reg.byId.has(Number(x.host_id)))) out.push({ slug: row.slug, title: f.title, where, host: x.host });
        }
    }
    return { count: out.length, unlinked: out };
}

function stats(db) {
    const r = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM projects').get();
    return { records: r.n, label: r.n === 1 ? 'project' : 'projects', lastChange: r.last || null };
}

// The Projects home page: per project the machines it uses (names only, from locations and deployments), plus the totals the
// stat tiles show. Read only, admin dashboard only; no notes, paths, commands or addresses.
// { totals: { projects, by_status, published, private, needs_details, unlinked_hosts, by_category }, projects: { slug: { needs_details, na, hosts: [{ host, host_id, kind, unlinked, uses }] } },
//   machines: [{ id, kind, name, projects }] }
function boardStats(db) {
    const reg = registry(db);
    const by_status = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    const totals = { projects: 0, by_status, published: 0, private: 0, needs_details: 0, unlinked_hosts: 0, by_category: {} };
    const per = {};
    const use = new Map();
    for (const row of db.prepare('SELECT * FROM projects').all()) {
        const f = editable(row);
        totals.projects++;
        if (f.status in by_status) by_status[f.status]++;
        if (row.published) totals.published++; else totals.private++;
        for (const c of f.categories) totals.by_category[c] = (totals.by_category[c] || 0) + 1;
        if (needsDetails(f)) totals.needs_details++;
        totals.unlinked_hosts += countUnlinked(reg, f);
        const hosts = new Map();
        for (const [uses, list] of [['location', naOf(f).includes('no_location') ? [] : f.locations], ['deployment', naOf(f).includes('not_deployed') ? [] : f.deployments]]) {
            for (const x of list) {
                if (!x || !x.host) continue;
                const m = x.host_id != null ? reg.byId.get(Number(x.host_id)) : null;
                const key = m ? `m${m.id}` : `t${String(x.host).toLowerCase()}`;
                const have = hosts.get(key) || (m ? { host: m.name, host_id: m.id, kind: m.kind, unlinked: false, uses: [], ...(m.ts ? { online: m.ts.online, last_seen: m.ts.last_seen } : {}) } : { host: x.host, host_id: null, kind: null, unlinked: true, uses: [] });
                if (!have.uses.includes(uses)) have.uses.push(uses);
                hosts.set(key, have);
                if (m) use.set(m.id, (use.get(m.id) || new Set()).add(row.id));
            }
        }
        per[row.slug] = { hosts: [...hosts.values()], needs_details: needsDetails(f), na: naOf(f) };
    }
    return { totals, projects: per, machines: reg.list.map((m) => ({ id: m.id, kind: m.kind, name: m.name, projects: use.has(m.id) ? use.get(m.id).size : 0, ...(m.ts ? { online: m.ts.online, last_seen: m.ts.last_seen } : {}) })) };
}

/* ---------- writes ---------- */

// What an audit row may say: id, rev and the NAMES of the fields that changed (and the publish state when it changed).
const auditDetail = (r) => ({ id: r.id, ...(r.rev != null ? { rev: r.rev } : {}), ...(r.entry_id != null ? { entry_id: r.entry_id, type: r.type } : {}), ...(r.fields ? { fields: r.fields } : {}), ...(r.published != null ? { published: r.published } : {}) });

const commit = (db, id, meta) => commitRevision(db, REVISIONS, id, meta, snapshot);

function guardAdminOnly(given, admin) {
    if (!admin && ('published' in given || 'public_id' in given)) {
        throw bad('admin_only', 'Only the dashboard changes the publish switch.', 403);
    }
}

function write(db, id, f) {
    const sets = FIELDS.map((k) => `${k} = @${k}`).join(', ');
    const args = { id };
    for (const k of FIELDS) args[k] = JSON_FIELDS.includes(k) ? JSON.stringify(f[k]) : f[k];
    db.prepare(`UPDATE projects SET ${sets} WHERE id = @id`).run(args);
}

function insert(db, f, { slug, public_id = null, published = 0, source, actor }) {
    const at = stamp();
    const args = { slug, public_id, published, at, actor: who(actor) };
    for (const k of FIELDS) args[k] = JSON_FIELDS.includes(k) ? JSON.stringify(f[k]) : f[k];
    let id;
    try {
        id = Number(db.prepare(`INSERT INTO projects (slug, public_id, published, ${FIELDS.join(', ')}, current_rev, created_at, updated_at, updated_by)
            VALUES (@slug, @public_id, @published, ${FIELDS.map((k) => `@${k}`).join(', ')}, 0, @at, @at, @actor)`).run(args).lastInsertRowid);
    } catch (err) {
        if (!/UNIQUE/.test(String(err.message))) throw err;
        const other = db.prepare('SELECT slug FROM projects WHERE slug = ? COLLATE NOCASE').get(slug);
        throw bad('exists', other ? 'There is already a project with that slug.' : 'That public id is already taken.', 409, other ? { slug: other.slug } : undefined);
    }
    return { id, rev: commit(db, id, { source, actor }) };
}

// A new project (unpublished). The slug is the one given or one made from the title, with -2, -3 ... if taken.
function create(db, input, actor, { admin = false, file, visible = null, anyName = false } = {}) {
    const given = input || {};
    guardAdminOnly(given, admin);
    const f = build(given, DEFAULTS, { allow: ['slug', 'published'], db });
    if (!f.title) throw fieldErr('bad_title', 'title is required (1 to 120 characters).', 'title');
    f.collaborators = names.resolve(db, 'projects', f.collaborators, { anyName: admin || anyName, visible });
    return db.transaction(() => {
        let slug;
        if (given.slug != null && given.slug !== '') {
            slug = cleanSlug(given.slug);
            if (db.prepare('SELECT 1 FROM projects WHERE slug = ? COLLATE NOCASE').get(slug)) throw bad('exists', 'There is already a project with that slug.', 409, { slug });
        } else {
            slug = freeSlug(db, slugify(f.title));
        }
        const r = insert(db, f, { slug, source: 'create', actor });
        const published = 'published' in given ? applyPublished(db, { id: r.id, public_id: null }, given.published, { file }) : 0;
        names.sync(db, 'projects', slug, f.collaborators, { visible });
        return { status: 'created', id: r.id, slug, rev: r.rev, ...(published ? { published } : {}) };
    })();
}

// The dashboard's switch: 1 publishes (a first publish assigns the public id), 0 unpublishes. Admin only by construction:
// callers are the admin API; update() refuses `published` without { admin }.
function applyPublished(db, row, want, { file } = {}) {
    const to = want === true || want === 1 || want === '1' || want === 'true' ? 1 : want === false || want === 0 || want === '0' || want === 'false' ? 0 : null;
    if (to == null) throw fieldErr('bad_request', 'published is 0 or 1.', 'published');
    if (to === 1 && row.public_id == null) {
        db.prepare('UPDATE projects SET public_id = ? WHERE id = ?').run(nextPublicId(db, { file }), row.id);
    }
    db.prepare('UPDATE projects SET published = ? WHERE id = ?').run(to, row.id);
    return to;
}

const ATIT_JSON = path.join(__dirname, '..', 'routes', 'portfolio', 'atit', 'atit.json');

// max(ids in the portfolio file, every id a project, paper or portfolio entry has or had) + 1: the site's int ids never collide.
function nextPublicId(db, { file } = {}) {
    let max = db.prepare('SELECT MAX(public_id) AS m FROM (SELECT public_id FROM projects UNION ALL SELECT public_id FROM papers UNION ALL SELECT public_id FROM portfolio_entries UNION ALL SELECT public_id FROM portfolio_retired_ids)').get().m || 0;
    try {
        const data = JSON.parse(fs.readFileSync(file || ATIT_JSON, 'utf8'));
        for (const e of Array.isArray(data.portfolio) ? data.portfolio : []) if (Number.isInteger(e.id) && e.id > max) max = e.id;
    } catch (err) { /* no file: the database ids alone decide */ }
    return max + 1;
}

const PUBLIC_LOCKED = 'This project is published: only the dashboard changes its public fields (title, summary, page, tech, categories, date, image, video, links, doi, extras).';

function update(db, ref, input, actor, { admin = false, file, visible = null, anyName = false } = {}) {
    const given = input || {};
    guardAdminOnly(given, admin);
    refuseKind(given, db);
    if (!Object.keys(given).some((k) => FIELDS.includes(k) || k === 'published')) throw bad('bad_request', `Send at least one of: ${FIELDS.join(', ')}.`);
    return db.transaction(() => {
        const row = need(db, ref);
        const was = editable(row);
        const f = build(given, was, { allow: ['published'], db });
        const named = 'collaborators' in given;
        if (named) f.collaborators = names.resolve(db, 'projects', f.collaborators, { stored: was.collaborators, anyName: admin || anyName, visible });
        const changed = FIELDS.filter((k) => !same(f[k], was[k]));
        if (!admin && row.published && changed.some((k) => PUBLIC_FIELDS.includes(k))) throw bad('published_locked', PUBLIC_LOCKED, 403);
        let publishedNow = null;
        if ('published' in given) {
            const to = applyPublished(db, row, given.published, { file });
            if (to !== (row.published ? 1 : 0)) { publishedNow = to; changed.push('published'); }
        }
        if (named) names.sync(db, 'projects', row.slug, f.collaborators, { visible });
        if (!changed.length) return { status: 'unchanged', id: row.id, slug: row.slug, rev: row.current_rev };
        write(db, row.id, f);
        recordAliases.syncMirror(db, row.entity_id, was.aliases, f.aliases, actor);
        const rev = commit(db, row.id, { source: publishedNow != null && changed.length === 1 ? 'publish' : 'edit', actor, note: given.note ? String(given.note).slice(0, 200) : null });
        return { status: 'updated', id: row.id, slug: row.slug, rev, fields: changed, ...(publishedNow != null ? { published: publishedNow } : {}) };
    })();
}

// Adds text at the end of notes_md (a blank line between). Private field: allowed for agents on any project.
function addNote(db, ref, text, actor) {
    const t = block(text, 'text', NOTE_APPEND_MAX);
    if (!t) throw fieldErr('bad_request', 'text is required.', 'text');
    return db.transaction(() => {
        const row = need(db, ref);
        const next = row.notes_md ? `${row.notes_md}\n\n${t}` : t;
        if (next.length > NOTES_MAX) throw fieldErr('bad_request', `notes_md would be longer than ${NOTES_MAX} characters.`, 'notes_md');
        db.prepare('UPDATE projects SET notes_md = ? WHERE id = ?').run(next, row.id);
        return { status: 'updated', id: row.id, slug: row.slug, rev: commit(db, row.id, { source: 'note', actor }), fields: ['notes_md'] };
    })();
}

/* ---------- log (migration 031): append-only ---------- */

const logRow = (r) => ({ id: r.id, at: r.at, type: r.type, text: r.text, actor: r.actor });
const logType = (v) => {
    if (v == null || v === '') return null;
    if (!LOG_TYPES.includes(v)) throw fieldErr('bad_type', `type must be one of: ${LOG_TYPES.join(', ')}.`, 'type');
    return v;
};

// Date-only entries (the card converter stores them at 12:00 America/Chicago) sort at the start of their day (migration 032): the
// order key is `at` for a timed entry (timed = 1, or unknown) and `at` minus those 12 hours for a date-only one (timed = 0), then id.
// A note added now therefore always follows the converted bullets of the same day, which keep their card order (id).
const LOG_KEY = `(CASE WHEN timed = 0 THEN strftime('%Y-%m-%dT%H:%M:%fZ', at, '-12 hours') ELSE at END)`;
const TIMED_RE = /^[-\s*`]*\d{4}-\d\d-\d\d[\sT*`]*\d{1,2}:\d\d/; // an approximate "~HH:MM" does not count: the converter stores it at 12:00 too
const isTimed = (e) => (typeof e.timed === 'boolean' ? e.timed : TIMED_RE.test(String(e.text)));

// The log newest first (by the order key above, then id). `before` is an entry id: only entries older than it (page with next_before); `type`
// filters; limit 1-100 (default 20). total counts the filtered entries.
function logList(db, ref, { before, limit, type } = {}) {
    const row = needKey(db, ref);
    const t = logType(type);
    const lim = limitOrDefault(limit, LOG_PAGE, LOG_PAGE_MAX);
    const where = ['project_id = @pid'];
    const args = { pid: row.id, lim: lim + 1 };
    if (t) { where.push('type = @type'); args.type = t; }
    const total = db.prepare(`SELECT COUNT(*) AS n FROM project_log WHERE ${where.join(' AND ')}`).get(args).n;
    if (before != null && before !== '') {
        const b = toId(before) && db.prepare(`SELECT ${LOG_KEY} AS k, id FROM project_log WHERE id = ? AND project_id = ?`).get(toId(before), row.id);
        if (!b) throw fieldErr('bad_before', 'before is the id of an entry of this project (next_before from the previous page).', 'before');
        where.push(`(${LOG_KEY} < @bat OR (${LOG_KEY} = @bat AND id < @bid))`);
        args.bat = b.k;
        args.bid = b.id;
    }
    const rows = db.prepare(`SELECT * FROM project_log WHERE ${where.join(' AND ')} ORDER BY ${LOG_KEY} DESC, id DESC LIMIT @lim`).all(args);
    const more = rows.length > lim;
    const page = rows.slice(0, lim);
    return { slug: row.slug, total, entries: page.map(logRow), next_before: more ? page[page.length - 1].id : null };
}

// Appends one entry stamped now (agents and the dashboard; the time cannot be set). Text 1-5000 characters, type default note.
function logAdd(db, ref, input, actor) {
    const given = input || {};
    const text = block(given.text, 'text', NOTE_APPEND_MAX);
    if (!text) throw fieldErr('bad_request', 'text is required.', 'text');
    const type = logType(given.type) || 'note';
    return db.transaction(() => {
        const row = needKey(db, ref);
        const at = stamp();
        const r = db.prepare('INSERT INTO project_log (project_id, at, type, text, actor, created_at, timed) VALUES (?, ?, ?, ?, ?, ?, 1)').run(row.id, at, type, text, who(actor), at);
        return { status: 'logged', id: row.id, slug: row.slug, entry_id: Number(r.lastInsertRowid), type, at };
    })();
}

const sha = (t) => require('crypto').createHash('sha256').update(String(t), 'utf8').digest('hex');

// Dashboard-side import of dated entries (the card converter): [{ at (ISO), type, text, timed? }] kept verbatim, time as given. `timed`
// (boolean) says whether the entry carried an explicit time; when left out it is read from the text (a date followed by HH:MM). Idempotent:
// an entry whose project + at + text hash is already in the log (counted, so two identical lines stay two) is kept, not added again.
// Answers the id and stored text of every submitted entry, in order, so the caller can verify what the hub holds.
function logImport(db, ref, entries, actor) {
    if (!Array.isArray(entries) || entries.length > 5000) throw fieldErr('bad_request', 'entries is a list of up to 5000 entries.', 'entries');
    return db.transaction(() => {
        const row = needKey(db, ref);
        const have = new Map();
        for (const r of db.prepare('SELECT id, at, text FROM project_log WHERE project_id = ? ORDER BY id').all(row.id)) {
            const k = `${r.at}\n${sha(r.text)}`;
            if (!have.has(k)) have.set(k, []);
            have.get(k).push(r.id);
        }
        const ins = db.prepare('INSERT INTO project_log (project_id, at, type, text, actor, created_at, timed) VALUES (?, ?, ?, ?, ?, ?, ?)');
        const out = [];
        let added = 0;
        for (const e of entries) {
            const d = new Date(e && e.at);
            if (!e || Number.isNaN(d.getTime())) throw fieldErr('bad_request', 'every entry needs a valid at.', 'at');
            if (typeof e.text !== 'string' || !e.text.length || e.text.length > LOG_TEXT_MAX) throw fieldErr('bad_request', `every entry needs text of 1-${LOG_TEXT_MAX} characters.`, 'text');
            const at = d.toISOString();
            const key = `${at}\n${sha(e.text)}`;
            const free = have.get(key);
            let id;
            if (free && free.length) id = free.shift();
            else { id = Number(ins.run(row.id, at, logType(e.type) || 'note', e.text, who(actor), stamp(), isTimed(e) ? 1 : 0).lastInsertRowid); added += 1; }
            out.push(id);
        }
        const text = new Map(db.prepare('SELECT id, text FROM project_log WHERE project_id = ?').all(row.id).map((r) => [r.id, r.text]));
        return { status: added ? 'imported' : 'unchanged', id: row.id, slug: row.slug, added, kept: entries.length - added, ids: out, texts: out.map((i) => text.get(i)) };
    })();
}

// The tiered read an agent starts from: brief first, then the facts, next step and gotchas, the last 6 log entries (cut to 300 characters) and how much
// there is behind them. notes_md only with includeNotes, page_md only with includePage.
function getCard(db, ref, { includeNotes = false, includePage = false } = {}) {
    const row = needKey(db, ref);
    const { brief: b, notes_md: notes, slug, title, status, next_step: nextStep, gotchas, ...rest } = get(db, row.slug, { noPage: !includePage });
    const log = logList(db, row.slug, { limit: CARD_LOG });
    const cut = (e) => (e.text.length > CARD_LOG_CHARS ? { ...e, text: `${e.text.slice(0, CARD_LOG_CHARS)}…(+${e.text.length - CARD_LOG_CHARS} more chars; use the log action)` } : e);
    return {
        brief: b, slug, title, status, next_step: nextStep, gotchas, ...rest,
        notes_chars: notes ? notes.length : 0, ...(includeNotes ? { notes_md: notes } : {}),
        log_total: log.total, log: log.entries.map(cut), log_more: log.next_before != null,
    };
}

// Puts the project back to how it was at `rev` (default: as it is now). `published`, `public_id` and the slug never move.
function restore(db, ref, rev, actor, { admin = false, visible = null } = {}) {
    return db.transaction(() => {
        const row = need(db, ref);
        const target = rev == null || rev === '' ? row.current_rev : toId(rev);
        const old = target && findRevision(db, REVISIONS, row.id, target);
        if (!old) throw bad('no_revision', `Revision ${String(rev).slice(0, 10)} does not exist.`, 404);
        const { published: _p, ...snap } = JSON.parse(old.snapshot);
        const now = editable(row);
        const was = build(Object.fromEntries(FIELDS.filter((k) => k in snap).map((k) => [k, snap[k]])), now, { verbatim: true, db });
        // A category that was renamed or deleted since is not brought back: only catalog names are held.
        if ('categories' in snap) was.categories = was.categories.map((c) => cats().canonical(db, c)).filter((c, i, a) => c && a.indexOf(c) === i);
        const changed = FIELDS.filter((k) => !same(was[k], now[k]));
        if (!changed.length) return { status: 'unchanged', id: row.id, slug: row.slug, rev: row.current_rev };
        if (!admin && row.published && changed.some((k) => PUBLIC_FIELDS.includes(k))) throw bad('published_locked', PUBLIC_LOCKED, 403);
        write(db, row.id, was);
        recordAliases.syncMirror(db, row.entity_id, now.aliases, was.aliases, actor);
        if (changed.includes('collaborators')) names.sync(db, 'projects', row.slug, was.collaborators, { visible });
        return { status: 'updated', id: row.id, slug: row.slug, rev: commit(db, row.id, { source: 'restore', actor, note: `Restored revision ${old.rev}` }), fields: changed };
    })();
}

/* ---------- permanent delete (admin only: never on /hub or MCP) ---------- */

const linkCount = (db, slug) => count(db, `SELECT COUNT(*) AS n FROM links WHERE (from_domain = 'projects' AND from_id = ?) OR (to_domain = 'projects' AND to_id = ?)`, slug, slug);

// The links the project has (they go with it) and its revisions. The title is only in the preview shown to the person at
// the dashboard; the audit row never has it.
function removalPreview(db, ref) {
    const p = need(db, ref);
    return {
        id: p.id, label: p.title, published: p.published ? 1 : 0,
        counts: { links: linkCount(db, p.slug), revisions: count(db, 'SELECT COUNT(*) AS n FROM project_revisions WHERE project_id = ?', p.id), log: count(db, 'SELECT COUNT(*) AS n FROM project_log WHERE project_id = ?', p.id) },
    };
}

function remove(db, ref, input) {
    needConfirm(bad, input);
    return db.transaction(() => {
        const pre = removalPreview(db, ref);
        db.prepare('DELETE FROM projects WHERE id = ?').run(pre.id);
        return { status: 'deleted', ...pre };
    })();
}

const removedAuditDetail = (r) => ({ id: r.id, published: r.published, ...r.counts });

module.exports = {
    ProjectError, STATUSES, HOSTS, FIELDS, PUBLIC_FIELDS, PRIVATE_FIELDS, JSON_FIELDS, LIST_MAX, SLUG_MAX, NOTE_APPEND_MAX, ATIT_JSON,
    build, editable, snapshotOf, naOf, needsDetails, NA_VALUES, insert, commit, need, slugify, freeSlug, deriveDateSort, nextPublicId, repoParts,
    shape, brief, list, get, locate, history, stats, boardStats, hostCheck, registry, matchMachine, MACHINE_KINDS, create, update, addNote, restore, auditDetail,
    needKey, logList, logAdd, logImport, getCard, LOG_TYPES, BRIEF_MAX, CARD_LOG, CARD_LOG_CHARS,
    removalPreview, remove, removedAuditDetail,
};
