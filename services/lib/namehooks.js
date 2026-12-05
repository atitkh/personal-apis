// The `names` registry hook of each domain: every record that can be referred to by name, as
// [{ domain, id (string), name, aliases: [], kindLabel }]. Read only. services/nameIndex.js collects them.
// Papers, projects and machines take their aliases from their entity for now.
const list = (json) => { try { const a = JSON.parse(json); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch (e) { return []; } };
const row = (domain, r, name, aliases, kindLabel) => ({ domain, id: String(r.id), name, aliases, kindLabel });

const entities = (db) => db.prepare('SELECT id, kind, name, aliases FROM entities ORDER BY id').all()
    .map((r) => row('entities', r, r.name, list(r.aliases), r.kind));

// A mirror entity under another name than the record's title is one more alias of the record.
const mirrored = (r) => [...(r.entity_name ? [r.entity_name] : []), ...list(r.entity_aliases)];

const notes = (db) => db.prepare('SELECT id, kind, title FROM notes WHERE removed_at IS NULL ORDER BY id').all()
    .map((r) => row('notes', r, r.title, [], r.kind));

const papers = (db) => db.prepare(`SELECT p.id, p.title, e.name AS entity_name, e.aliases AS entity_aliases
    FROM papers p LEFT JOIN entities e ON e.id = p.entity_id ORDER BY p.id`).all()
    .map((r) => row('papers', r, r.title, mirrored(r), 'paper'));

const projects = (db) => db.prepare(`SELECT p.id, p.slug, p.title, e.name AS entity_name, e.aliases AS entity_aliases
    FROM projects p LEFT JOIN entities e ON e.id = p.entity_id ORDER BY p.id`).all()
    .map((r) => row('projects', r, r.title, [r.slug, ...mirrored(r)], 'project'));

const machines = (db) => db.prepare(`SELECT m.id, e.name, e.aliases, e.kind FROM machines m JOIN entities e ON e.id = m.entity_id ORDER BY m.id`).all()
    .map((r) => row('machines', r, r.name, list(r.aliases), r.kind));

module.exports = { entities, notes, papers, projects, machines };
