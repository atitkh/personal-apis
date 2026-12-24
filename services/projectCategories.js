// The category catalog (migration 029): ONE list of categories for the projects domain and the public portfolio. A project's
// `categories` hold catalog names only; the public bar of /portfolio/atit (main_categories) is generated from this list.
//
//   name       unique without regard to case, 1 to 40 characters, never 'All' (the site's synthetic first entry).
//   sort       order of the list; the public bar follows it.
//   file_owned 1 for the categories that entries kept in atit.json, or the publication cards, use: they cannot be renamed or deleted here,
//              because those would keep the old name. Once the entries are records (services/portfolioEntries.js) theirs are free.
// Renaming cascades to the `categories` of every project and portfolio entry (a new revision each). Deleting is refused while one
// uses the category or it is file_owned. Writes are the dashboard's; REST and MCP only read the catalog.
// Category names are public text: audit rows may carry them.
const { HubError } = require('./errors');
const { commitRevision } = require('./lib/revisions');

const NAME_MAX = 40;
const CATALOG_MAX = 40;
const SYNTHETIC = 'All';
const REVISIONS = { table: 'projects', revTable: 'project_revisions', fk: 'project_id' };

class CategoryError extends HubError {
    constructor(status, code, message, extra) {
        super(status, code, message);
        if (extra) this.extra = extra;
    }
}
const bad = (code, message, status = 400, extra) => new CategoryError(status, code, message, extra);

const parse = (v) => { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch (e) { return []; } };
const norm = (s) => String(s == null ? '' : s).normalize('NFKC').replace(/\s+/g, ' ').trim();
const lc = (s) => norm(s).toLowerCase();
const stamp = () => new Date().toISOString();
const shownEntries = (db) => db.prepare('SELECT id, title, published, categories FROM portfolio_entries').all();

// Still used by something a rename here would not reach.
const locked = (db, name) => name === require('./portfolioProjection').PAPER_CATEGORY || highlights(db).some((e) => e.categories.includes(name));

// The catalog in order: [{ id, name, sort, file_owned }].
function all(db) {
    return db.prepare('SELECT id, name, sort, file_owned FROM project_categories ORDER BY sort, id').all().map((r) => ({ ...r, file_owned: r.file_owned && locked(db, r.name) ? 1 : 0 }));
}
// Straight from the table: the projection asks for the names while it is being built, and `all` asks the projection.
const names = (db) => db.prepare('SELECT name FROM project_categories ORDER BY sort, id').all().map((r) => r.name);

function cleanName(v) {
    if (typeof v !== 'string') throw bad('bad_name', 'name is required (text, 1 to 40 characters).', 400, { field: 'name' });
    const s = norm(v);
    if (!s || s.length > NAME_MAX) throw bad('bad_name', `name is 1 to ${NAME_MAX} characters.`, 400, { field: 'name' });
    if (s.toLowerCase() === SYNTHETIC.toLowerCase()) throw bad('bad_name', `"${SYNTHETIC}" is the site's own first entry and is added by itself. Pick another name.`, 400, { field: 'name' });
    return s;
}

// A category name as the catalog spells it (case-insensitive match) or null.
function canonical(db, name) {
    const n = lc(name);
    const hit = all(db).find((c) => lc(c.name) === n);
    return hit ? hit.name : null;
}

// Cleans a project's category list: every entry must be a catalog name (spelling taken from the catalog), no repeats.
// Throws 400 unknown_category with the valid list.
function checkList(db, list, make = bad) {
    const cat = names(db);
    const byLc = new Map(cat.map((n) => [lc(n), n]));
    const out = [];
    for (const item of list) {
        const hit = byLc.get(lc(item));
        if (!hit) {
            throw make('unknown_category', `"${String(item).slice(0, 40)}" is not a category. Valid categories: ${cat.join(', ') || '(none yet)'}. The list is edited in the dashboard (Projects > Manage categories).`, 400, { field: 'categories', valid: cat });
        }
        if (!out.includes(hit)) out.push(hit);
    }
    return out;
}

// What the entries kept in atit.json hold: [{ id, title, categories }] for the highlights (file entries no project owns).
function highlights(db) {
    try {
        return require('./portfolioProjection').highlightsOf(db);
    } catch (err) {
        return [];
    }
}

// The catalog with counts: projects (any status), published projects, file highlights, and which file_owned ones are in use.
function list(db) {
    const rows = db.prepare('SELECT slug, title, published, categories FROM projects').all();
    const hi = [...highlights(db), ...shownEntries(db).filter((e) => e.published === 1).map((e) => ({ categories: parse(e.categories) }))];
    const cats = all(db).map((c) => {
        const used = rows.filter((r) => parse(r.categories).includes(c.name));
        return {
            ...c,
            projects: used.length,
            published: used.filter((r) => r.published === 1).length,
            highlights: hi.filter((e) => e.categories.includes(c.name)).length,
        };
    });
    return { categories: cats, synthetic: SYNTHETIC, total: cats.length };
}

// The projects that use a category (for the refusal messages and the dashboard): [{ slug, title, published }].
function users(db, name) {
    return db.prepare('SELECT slug, title, published, categories FROM projects ORDER BY title COLLATE NOCASE').all()
        .filter((r) => parse(r.categories).includes(name))
        .map((r) => ({ slug: r.slug, title: r.title, published: r.published ? 1 : 0 }));
}

const need = (db, ref) => {
    const id = Number(ref);
    const row = Number.isInteger(id) && id > 0 ? db.prepare('SELECT * FROM project_categories WHERE id = ?').get(id) : null;
    if (!row) throw bad('not_found', 'There is no such category.', 404);
    return row;
};

const auditDetail = (r) => ({ id: r.id, ...(r.name ? { name: r.name } : {}), ...(r.from ? { from: r.from } : {}), ...(r.projects != null ? { projects: r.projects } : {}) });

function create(db, input, actor) {
    const name = cleanName((input || {}).name);
    return db.transaction(() => {
        if (canonical(db, name)) throw bad('exists', `There is already a category called ${canonical(db, name)}.`, 409, { field: 'name' });
        if (all(db).length >= CATALOG_MAX) throw bad('too_many', `The catalog holds at most ${CATALOG_MAX} categories.`);
        const at = stamp();
        const next = (db.prepare('SELECT MAX(sort) AS m FROM project_categories').get().m || 0) + 1;
        const id = Number(db.prepare('INSERT INTO project_categories (name, sort, file_owned, created_at, updated_at) VALUES (?, ?, 0, ?, ?)').run(name, next, at, at).lastInsertRowid);
        void actor;
        return { status: 'created', id, name };
    })();
}

// Rename: refused for a file_owned category (the file keeps the old name; the entries are listed). Every project that holds the
// old name gets the new one and a new revision.
function rename(db, ref, input, actor) {
    const name = cleanName((input || {}).name);
    return db.transaction(() => {
        const row = need(db, ref);
        if (row.name === name) return { status: 'unchanged', id: row.id, name };
        if (row.file_owned && locked(db, row.name)) {
            const hi = highlights(db).filter((e) => e.categories.includes(row.name));
            throw bad('file_owned', `${row.name} is used by entries kept in the portfolio file${hi.length ? ` (${hi.map((e) => e.title).slice(0, 8).join(', ')})` : ''}: the file would keep the old name, so it cannot be renamed here.`, 409, { highlights: hi.map((e) => ({ id: e.id, title: e.title })) });
        }
        const other = canonical(db, name);
        if (other && other.toLowerCase() !== row.name.toLowerCase()) throw bad('exists', `There is already a category called ${other}.`, 409, { field: 'name' });
        const touched = [];
        for (const e of shownEntries(db)) {
            const cats = parse(e.categories);
            if (cats.includes(row.name)) require('./portfolioEntries').renameCategory(db, e.id, [...new Set(cats.map((c) => (c === row.name ? name : c)))], actor, `Category ${row.name} renamed to ${name}`);
        }
        for (const p of db.prepare('SELECT id, categories FROM projects').all()) {
            const cats = parse(p.categories);
            if (!cats.includes(row.name)) continue;
            const next = [];
            for (const c of cats) { const v = c === row.name ? name : c; if (!next.includes(v)) next.push(v); }
            db.prepare('UPDATE projects SET categories = ? WHERE id = ?').run(JSON.stringify(next), p.id);
            touched.push(p.id);
        }
        db.prepare('UPDATE project_categories SET name = ?, updated_at = ? WHERE id = ?').run(name, stamp(), row.id);
        const snapshot = require('./projects').snapshotOf;
        for (const id of touched) commitRevision(db, REVISIONS, id, { source: 'edit', actor, note: `Category ${row.name} renamed to ${name}` }, snapshot);
        return { status: 'updated', id: row.id, name, from: row.name, projects: touched.length };
    })();
}

// Reorder: `order` is every category id (or name) exactly once, in the new order.
function reorder(db, input) {
    const order = Array.isArray((input || {}).order) ? input.order : null;
    if (!order) throw bad('bad_request', 'order is the list of every category id in the new order.');
    return db.transaction(() => {
        const cats = all(db);
        const byId = new Map(cats.map((c) => [c.id, c]));
        const byLc = new Map(cats.map((c) => [lc(c.name), c]));
        const seen = [];
        for (const o of order) {
            const c = typeof o === 'number' || /^\d+$/.test(String(o)) ? byId.get(Number(o)) : byLc.get(lc(o));
            if (!c) throw bad('bad_request', `Unknown category in order: ${String(o).slice(0, 40)}.`);
            if (seen.includes(c)) throw bad('bad_request', `${c.name} is listed twice.`);
            seen.push(c);
        }
        if (seen.length !== cats.length) throw bad('bad_request', `order must list all ${cats.length} categories (it has ${seen.length}).`);
        const same = seen.every((c, i) => c.id === cats[i].id);
        if (same) return { status: 'unchanged', id: 0 };
        const up = db.prepare('UPDATE project_categories SET sort = ?, updated_at = ? WHERE id = ?');
        const at = stamp();
        seen.forEach((c, i) => up.run(i + 1, at, c.id));
        return { status: 'updated', id: 0, order: seen.map((c) => c.name) };
    })();
}

function remove(db, ref) {
    return db.transaction(() => {
        const row = need(db, ref);
        if (row.file_owned && locked(db, row.name)) {
            const hi = highlights(db).filter((e) => e.categories.includes(row.name));
            throw bad('file_owned', `${row.name} is used by entries kept in the portfolio file: it cannot be deleted here.`, 409, { highlights: hi.map((e) => ({ id: e.id, title: e.title })) });
        }
        const inUse = shownEntries(db).filter((e) => parse(e.categories).includes(row.name));
        if (inUse.length) throw bad('in_use', `${row.name} is used by ${inUse.length} portfolio entr${inUse.length === 1 ? 'y' : 'ies'} (${inUse.slice(0, 6).map((e) => e.title).join(', ')}${inUse.length > 6 ? ', ...' : ''}). Take it off those first.`, 409);
        const used = users(db, row.name);
        if (used.length) {
            throw bad('in_use', `${row.name} is used by ${used.length} project${used.length === 1 ? '' : 's'} (${used.slice(0, 6).map((u) => u.title).join(', ')}${used.length > 6 ? ', ...' : ''}). Take it off those projects first.`, 409, { projects: used });
        }
        db.prepare('DELETE FROM project_categories WHERE id = ?').run(row.id);
        return { status: 'deleted', id: row.id, name: row.name };
    })();
}

module.exports = { CategoryError, SYNTHETIC, NAME_MAX, CATALOG_MAX, all, names, canonical, checkList, list, users, create, rename, reorder, remove, auditDetail };
