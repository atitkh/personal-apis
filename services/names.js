// Names that refer to entities: paper co-authors, project collaborators, machine owner, deadline issuer. A value that
// equals an entity's name or alias (any case) is stored as the entity's canonical name, and the record is linked to it.
// An agent (API key) may not write a NEW name that matches no entity; the dashboard (and import scripts) may. A value
// already stored on the record stays accepted, so unrelated edits keep working. Nothing here creates an entity.
const links = require('./links');
const nameIndex = require('./nameIndex');
const { HubError } = require('./errors');

const SPECS = {
    papers: { field: 'co_authors', kinds: ['person'], rel: 'author' },
    projects: { field: 'collaborators', kinds: ['person'], rel: 'collaborator' },
    machines: { field: 'owner', kinds: ['person', 'organization'], rel: 'owner' },
    deadlines: { field: 'issuer', kinds: ['organization'], rel: 'issuer' },
};
// The actor of a link made here; only these links are ever removed here.
const SYNC_ACTOR = 'name-sync';
const MATCHES_MAX = 5;

class NameError extends HubError {
    constructor(code, message, extra) {
        super(400, code, message);
        this.extra = extra;
    }
}

const fold = (s) => String(s).trim().toLowerCase();
const aliasesOf = (row) => { try { const a = JSON.parse(row.aliases); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const candidates = (db, kinds) => db.prepare(`SELECT id, kind, name, aliases FROM entities WHERE kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY id`)
    .all(...kinds).map((r) => ({ id: r.id, kind: r.kind, name: r.name, aliases: aliasesOf(r) }));

// The entities a value means (from the name index): those with that name, else those with that alias. Kinds are tried in order.
function matching(db, all, value, kinds) {
    const found = nameIndex.resolve(db, value, { kinds, visible: ['entities'] });
    for (const isAlias of [false, true]) {
        for (const kind of kinds) {
            const ids = new Set(found.filter((m) => m.isAlias === isAlias && m.kindLabel === kind).map((m) => m.id));
            if (ids.size) return all.filter((e) => ids.has(String(e.id)));
        }
    }
    return [];
}

function distance(a, b) {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
        const next = [i];
        for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        row = next;
    }
    return row[b.length];
}

function closeMatches(all, value) {
    const v = fold(value);
    const words = v.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
    const score = (n) => {
        const t = fold(n);
        if (t.includes(v) || v.includes(t)) return 0;
        const d = distance(v, t);
        if (d <= Math.max(1, Math.floor(v.length / 4))) return d;
        return words.some((w) => t.split(/[^\p{L}\p{N}]+/u).includes(w)) ? 10 : null;
    };
    return all.map((e) => ({ name: e.name, s: Math.min(...[e.name, ...e.aliases].map((n) => { const s = score(n); return s == null ? Infinity : s; })) }))
        .filter((m) => m.s !== Infinity).sort((a, b) => a.s - b.s).slice(0, MATCHES_MAX).map((m) => m.name);
}

const sees = (visible, domain) => !visible || visible.includes(domain);
const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []);

// The value to store for `domain`'s name field. `stored` is what the record holds now. `visible` is the domains the
// caller may read (null = all): without entities, the error names no entity.
function resolve(db, domain, value, { stored = null, anyName = false, visible = null } = {}) {
    const { field, kinds } = SPECS[domain];
    const all = candidates(db, kinds);
    const kept = new Set(asList(stored).map(fold));
    const one = (v) => {
        const hit = matching(db, all, v, kinds);
        if (hit.length === 1) return hit[0].name;
        if (anyName || kept.has(fold(v))) return v;
        const matches = sees(visible, 'entities') ? (hit.length ? hit.map((e) => e.name) : closeMatches(all, v)) : [];
        const why = hit.length ? `"${v}" means more than one ${kinds.join(' or ')} entity` : `"${v}" is not a known ${kinds.join(' or ')}`;
        const near = matches.length ? ` Close matches: ${matches.join(', ')}.` : '';
        throw new NameError(hit.length ? 'ambiguous_name' : 'unknown_name',
            `${field}: ${why}.${near} Use an existing entity name or alias, or ask Atit before using a new name.`, { field, value: v, matches });
    };
    if (!Array.isArray(value)) return value ? one(value) : value;
    return value.map(one).filter((v, i, a) => a.findIndex((x) => fold(x) === fold(v)) === i);
}

// Makes the record's links match the entities its names mean. Call it inside the save's transaction.
function sync(db, domain, id, value, { visible = null } = {}) {
    if (!sees(visible, domain) || !sees(visible, 'entities')) return;
    const { kinds, rel } = SPECS[domain];
    const all = candidates(db, kinds);
    const wanted = new Set(asList(value).map((v) => matching(db, all, v, kinds)).filter((h) => h.length === 1).map((h) => String(h[0].id)));
    const mine = db.prepare("SELECT id, to_id FROM links WHERE from_domain = ? AND from_id = ? AND to_domain = 'entities' AND rel = ? AND actor = ?")
        .all(domain, String(id), rel, SYNC_ACTOR);
    for (const l of mine) if (!wanted.has(l.to_id)) links.remove(db, l.id);
    for (const to of wanted) links.add(db, { from: { domain, id: String(id) }, to: { domain: 'entities', id: to }, rel }, SYNC_ACTOR);
}

// Stored values that mean no entity. Read-only.
function unmatched(db) {
    const sources = {
        papers: 'SELECT slug AS id, title, co_authors AS value FROM papers ORDER BY slug',
        projects: 'SELECT slug AS id, title, collaborators AS value FROM projects ORDER BY slug',
        machines: 'SELECT m.entity_id AS id, e.name AS title, m.owner AS value FROM machines m JOIN entities e ON e.id = m.entity_id ORDER BY e.name',
        deadlines: 'SELECT id, title, issuer AS value FROM deadlines ORDER BY id',
    };
    const out = [];
    for (const [domain, sql] of Object.entries(sources)) {
        const { field, kinds } = SPECS[domain];
        const all = candidates(db, kinds);
        const list = domain === 'papers' || domain === 'projects';
        for (const r of db.prepare(sql).all()) {
            let values = asList(r.value);
            if (list) { try { values = asList(JSON.parse(r.value || '[]')); } catch (e) { values = []; } }
            for (const value of values) {
                if (!matching(db, all, value, kinds).length) out.push({ field: `${domain}.${field}`, record: { domain, id: String(r.id), title: r.title }, value });
            }
        }
    }
    return out;
}

module.exports = { resolve, sync, unmatched, NameError, SPECS, SYNC_ACTOR };
