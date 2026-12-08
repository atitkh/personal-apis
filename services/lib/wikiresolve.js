// Resolving [[wikilinks]] and keeping 'mentions' links in line with a body. Shared by notes and digests.
// `self` is the record whose text this is ({ domain, id }, id a string). A plain [[Target]] resolves by exact title or alias,
// any case, through the name index: a note first (the most recently updated when several share the title, never the note itself),
// else an entity (a paper, project or machine that mirrors it is shown, the link is still stored on the entity), else a record
// without an entity. More than one match (after collapsing) is reported as ambiguous
// (for a note pick, only more than one note).
// A [[domain:id]] needs a readable domain and an existing record. `visible` is the domains the caller can read (null = all).
const wikilinks = require('./wikilinks');
const links = require('../links');
const nameIndex = require('../nameIndex');

const canSee = (visible, domain) => !visible || visible.includes(domain);
const isDomain = (name) => !!links.DESCRIBE[name] && require('../domains').exists(name);
const noteSelf = (self) => (self && self.domain === 'notes' ? Number(self.id) || 0 : 0);

// The newest of `matches` by their row in `table` (updated_at, then id), as today's pick.
function newest(db, table, matches, idOf) {
    if (matches.length < 2) return matches[0];
    const at = db.prepare(`SELECT updated_at FROM ${table} WHERE id = ?`);
    return matches.map((m) => ({ m, id: Number(idOf(m)), at: String((at.get(idOf(m)) || {}).updated_at || '') }))
        .sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id)[0].m;
}

// The entity a match's link is stored on, if any.
const entityOf = (m) => (m.domain === 'entities' ? m.id : m.entityId);

// How one parsed target resolves: { status: 'resolved' | 'missing' | 'self', domain, id, title, kind, candidates, matches,
// store? (where the link goes when it is not the record shown) }.
function resolveOne(db, t, { self, visible }) {
    if (t.ref) {
        // [[entities:N]] of a removed paper or project mirror reaches the record (migration 038).
        const [domain, id] = require('../entityRedirects').canon(db, t.ref.domain, t.ref.id);
        if (!canSee(visible, domain) || !links.DESCRIBE[domain]) return { status: 'missing' };
        if (self && domain === self.domain && String(self.id) === id) return { status: 'self' };
        let d = null;
        try { d = links.DESCRIBE[domain](db, id); } catch (e) { d = null; }
        return d ? { status: 'resolved', domain, id, title: d.title, kind: d.kind, candidates: 1 } : { status: 'missing' };
    }
    const myNote = noteSelf(self);
    const found = nameIndex.resolve(db, t.target, { visible });
    // A mirrored record is only linked through its entity, so it needs both domains, as before.
    const all = found.filter((m) => !(m.domain === 'notes' && Number(m.id) === myNote)
        && !(m.entityId && !canSee(visible, 'entities')));
    if (!all.length) return { status: found.some((m) => m.domain === 'notes' && Number(m.id) === myNote) ? 'self' : 'missing' };
    const notes = all.filter((m) => m.domain === 'notes');
    const direct = all.filter((m) => m.domain === 'entities' || m.entityMatched);
    const pick = (notes.length && newest(db, 'notes', notes, (m) => m.id))
        || (direct.length && newest(db, 'entities', direct, entityOf))
        || all[0];
    const describe = (m) => {
        const d = links.DESCRIBE[m.domain](db, m.id);
        return { domain: m.domain, id: m.id, title: d ? d.title : m.name, kind: m.domain === 'notes' || m.domain === 'entities' || m.entityId ? m.kindLabel : d && d.kind };
    };
    // A note beats everything else by rule, so only other notes make that pick ambiguous.
    const rivals = pick.domain === 'notes' ? notes : all;
    return {
        status: 'resolved', ...describe(pick), candidates: rivals.length,
        ...(new Set(rivals.map((m) => m.domain)).size > 1 ? { matches: rivals.map(describe) } : {}),
        ...(pick.entityId ? { store: { domain: 'entities', id: pick.entityId } } : {}),
    };
}

// resolveBody plus `targets`: where each resolved link is stored.
function walk(db, body, { self = null, visible = null } = {}) {
    const out = { resolved: [], unresolved: [], ambiguous: [] };
    const targets = [];
    for (const t of wikilinks.parse(body, isDomain)) {
        const r = resolveOne(db, t, { self, visible });
        if (r.status === 'self') continue;
        if (r.status === 'missing') { out.unresolved.push(t.target); continue; }
        targets.push(r.store || { domain: r.domain, id: r.id });
        out.resolved.push({ target: t.target, label: t.label, domain: r.domain, id: r.id, title: r.title, kind: r.kind, ...(r.candidates > 1 ? { ambiguous: r.candidates } : {}) });
        if (r.candidates > 1) out.ambiguous.push({ target: t.target, candidates: r.candidates, chose: `${r.domain}:${r.id}`, ...(r.matches ? { matches: r.matches } : {}) });
    }
    return { out, targets };
}

// Every wikilink of a body, resolved: { resolved: [{ target, label, domain, id, title, kind, ambiguous? }], unresolved: [target],
// ambiguous: [{ target, candidates, chose, matches? (when they span domains) }]. }. Links to oneself are left out.
const resolveBody = (db, body, opts) => walk(db, body, opts).out;

// For an editor: how do these typed targets resolve right now? -> same shape as resolveBody.
function resolveTargets(db, targets, opts = {}) {
    const list = (Array.isArray(targets) ? targets : []).slice(0, wikilinks.MAX_TARGETS).filter((t) => typeof t === 'string');
    return resolveBody(db, list.map((t) => `[[${t.replace(/[\[\]\r\n]/g, ' ')}]]`).join('\n'), opts);
}

// Brings the rel 'mentions' links from `self` in line with `body`. Other rels and links where `self` is the target are never
// touched, nor links to domains the caller cannot read. One transaction (the caller's).
// -> { res (resolveBody), added, removed, resolved (count of linked targets) }
function syncMentions(db, self, body, actor, { visible = null } = {}) {
    const { out: res, targets } = walk(db, body, { self, visible });
    const want = new Set();
    let added = 0;
    for (const r of targets) {
        const k = `${r.domain}:${r.id}`;
        if (want.has(k)) continue;
        want.add(k);
        try {
            if (links.add(db, { from: self, to: { domain: r.domain, id: r.id }, rel: 'mentions' }, actor).status === 'created') added += 1;
        } catch (e) { want.delete(k); }     // a target links.js refuses (an odd id) stays plain text
    }
    let removed = 0;
    const own = db.prepare("SELECT id, to_domain, to_id FROM links WHERE from_domain = ? AND from_id = ? AND rel = 'mentions'").all(self.domain, String(self.id));
    for (const l of own) {
        if (want.has(`${l.to_domain}:${l.to_id}`) || !canSee(visible, l.to_domain)) continue;
        db.prepare('DELETE FROM links WHERE id = ?').run(l.id);
        removed += 1;
    }
    return { res, added, removed, resolved: want.size };
}

module.exports = { canSee, isDomain, resolveOne, walk, resolveBody, resolveTargets, syncMentions };
