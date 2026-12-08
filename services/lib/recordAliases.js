// A paper's or project's own aliases, and their one way copy (record -> mirror entity) while mirrors exist (until S4b).
// Only what the edit added or removed is applied, so an alias filed on the entity alone stays there.
const lc = (s) => s.toLowerCase();

// Same rules and limits as entity aliases.
const clean = (v) => require('../entities').cleanAliases(v, null);

function syncMirror(db, entityId, was, now, actor) {
    if (entityId == null) return;
    const entities = require('../entities');
    const row = db.prepare('SELECT aliases FROM entities WHERE id = ?').get(entityId);
    if (!row) return;
    const had = new Set(was.map(lc));
    const has = new Set(now.map(lc));
    const added = now.filter((a) => !had.has(lc(a)));
    const gone = new Set(was.map(lc).filter((a) => !has.has(a)));
    if (!added.length && !gone.size) return;
    const kept = JSON.parse(row.aliases).filter((a) => !gone.has(lc(a)) && !added.some((x) => lc(x) === lc(a)));
    // Over the limit, the newly added names win over the oldest entity-only ones.
    const room = Math.max(0, entities.ALIAS_MAX - added.length);
    entities.update(db, entityId, { aliases: [...kept.slice(kept.length - Math.min(room, kept.length)), ...added], note: 'aliases from the record' }, actor);
}

module.exports = { clean, syncMirror };
