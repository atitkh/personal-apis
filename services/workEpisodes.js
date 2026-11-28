// One work episode per project per local day. The nightly update already files one per project per day; this folds the older
// ones (a "Working on X" episode per work stretch, several a day, some per repo) into one, and links each project's day digest
// to the project (digests -worked-on-> entities) so the graph shows that instead of the episodes.
//
//   plan(db)            read only: the groups of active kind-'work' episodes by (project entity, local day)
//   merge(db, group)    one group: the earliest episode survives with the whole span and a rewritten detail; the others'
//                       links and observation links move to it (duplicates dropped) and the others are deleted with
//                       lifelog.removeEpisode (their revisions go; the raw observation lines stay)
//   workedOn(db)        digests -worked-on-> entities for every (day, project) that has a work episode and a day digest
// Idempotent: a merged group is one episode, so a second run plans nothing and adds no link twice.
// Titles, details and entity names are content: they are returned to the operator's console, never put in audit rows.
const lifelog = require('./lifelog');
const links = require('./links');
const entities = require('./entities');

const AUTO = 'Auto: ';
const REL = 'worked-on';
const hm = /(\d{2}:\d{2}) to (\d{2}:\d{2})/g;      // "this stretch 22:00 to 22:41" (older nightly text)
const listed = /(\d{2}:\d{2})-(\d{2}:\d{2})/g;     // "2 stretches: 09:00-10:00, 11:00-12:00." (current text)
const count = /(\d+) (?:commits?|messages?) in (the repo|chat)/g;

const stretchesOf = (detail) => {
    const d = String(detail || '');
    if (!d.startsWith(AUTO)) return null;
    const out = [];
    const tail = d.includes('stretches:') ? d.slice(d.indexOf('stretches:')) : d.slice(Math.max(d.indexOf('this stretch'), 0));
    for (const re of [hm, listed]) { re.lastIndex = 0; for (let m = re.exec(tail); m; m = re.exec(tail)) out.push([m[1], m[2]]); }
    return out.length ? out : null;
};
// Sorted, overlapping or equal stretches folded into one.
const foldStretches = (list) => {
    const out = [];
    for (const [a, b] of [...list].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))) {
        const last = out[out.length - 1];
        if (last && a <= last[1]) { if (b > last[1]) last[1] = b; } else out.push([a, b]);
    }
    return out;
};
const countsOf = (detail) => {
    const sums = { repo: 0, chat: 0 };
    count.lastIndex = 0;
    for (let m = count.exec(String(detail || '')); m; m = count.exec(String(detail || ''))) sums[m[2] === 'chat' ? 'chat' : 'repo'] += Number(m[1]);
    return sums;
};
const unit = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The merged detail: "Auto: 4 commits in the repo, 2 messages in chat that day; 3 stretches: 09:00-10:00, ...". When any of the
// episodes was not written by the nightly update its text cannot be parsed: the details are kept, one after another.
function mergedDetail(eps) {
    const parsed = eps.map((e) => stretchesOf(e.detail));
    if (parsed.every(Boolean)) {
        const stretches = foldStretches(parsed.flat());
        const sums = eps.map((e) => countsOf(e.detail)).reduce((a, c) => ({ repo: a.repo + c.repo, chat: a.chat + c.chat }), { repo: 0, chat: 0 });
        const bits = [sums.repo ? `${unit(sums.repo, 'commit', 'commits')} in the repo` : null, sums.chat ? `${unit(sums.chat, 'message', 'messages')} in chat` : null].filter(Boolean);
        const lead = bits.length ? `${bits.join(', ')} that day; ` : '';
        return `${AUTO}${lead}${unit(stretches.length, 'stretch', 'stretches')}: ${stretches.map(([a, b]) => `${a}-${b}`).join(', ')}.`.slice(0, 2000);
    }
    const seen = new Set();
    const parts = [];
    for (const e of eps) {
        const t = String(e.detail || '').trim();
        if (t && !seen.has(t)) { seen.add(t); parts.push(t); }
    }
    return parts.join(' ').slice(0, 2000) || null;
}

// The project entity of one episode: the one an entities -during-> episode link names (the one matching the title if several),
// else the entity whose name or alias is the title after "Working on ".
function entityOf(db, ep) {
    const rows = db.prepare(`SELECT e.id, e.name FROM links l JOIN entities e ON e.id = CAST(l.from_id AS INTEGER)
        WHERE l.rel = 'during' AND l.from_domain = 'entities' AND l.to_domain = 'lifelog' AND l.to_id = ? ORDER BY e.id`).all(String(ep.id));
    const named = /^Working on (.+)$/i.exec(String(ep.title || '').trim());
    if (rows.length) {
        const hit = named && rows.find((r) => r.name.toLowerCase() === named[1].trim().toLowerCase());
        return hit || rows[0];
    }
    if (!named) return null;
    const found = entities.find(db, named[1].trim()).entities;
    const pick = found.find((e) => e.kind === 'project') || found[0];
    return pick ? { id: pick.id, name: pick.name } : null;
}

function plan(db) {
    const eps = db.prepare("SELECT * FROM lifelog_episodes WHERE kind = 'work' AND status = 'active' ORDER BY start_at, id").all();
    const groups = new Map();
    const unresolved = [];
    for (const ep of eps) {
        const ent = entityOf(db, ep);
        if (!ent) { unresolved.push(ep.id); continue; }
        const k = `${ent.id}|${ep.local_date}`;
        if (!groups.has(k)) groups.set(k, { entity: { id: ent.id, name: ent.name }, date: ep.local_date, episodes: [] });
        groups.get(k).episodes.push(ep);
    }
    return { groups: [...groups.values()], unresolved, episodes: eps.length };
}

// What moving the others' links onto the survivor does: rows to retarget, duplicates (the survivor already has that link, or it
// would join two episodes of the group) that go with the deleted episode, and observation links to carry over.
function movePlan(db, survivor, others) {
    const ids = new Set([survivor, ...others].map((e) => String(e.id)));
    const rowsOf = (id) => db.prepare(`SELECT * FROM links WHERE (from_domain = 'lifelog' AND from_id = ?) OR (to_domain = 'lifelog' AND to_id = ?) ORDER BY id`).all(String(id), String(id));
    // which end of the row is the episode, and what is at the other end
    const split = (r, id) => (r.from_domain === 'lifelog' && r.from_id === String(id) ? { side: 'from', other: [r.to_domain, r.to_id] } : { side: 'to', other: [r.from_domain, r.from_id] });
    const keyOf = (r, id) => `${r.rel}|${split(r, id).other.join(':')}`;
    const taken = new Set(rowsOf(survivor.id).map((r) => keyOf(r, survivor.id)));
    const move = [];
    let deduped = 0;
    for (const o of others) {
        for (const r of rowsOf(o.id)) {
            const { side, other } = split(r, o.id);
            if ((other[0] === 'lifelog' && ids.has(other[1])) || taken.has(keyOf(r, o.id))) { deduped += 1; continue; }
            taken.add(keyOf(r, o.id));
            move.push({ id: r.id, side });
        }
    }
    const obs = new Set(db.prepare(`SELECT observation_id FROM lifelog_episode_observations WHERE episode_id IN (${others.map(() => '?').join(', ')})`).all(...others.map((o) => o.id)).map((r) => r.observation_id));
    for (const r of db.prepare('SELECT observation_id FROM lifelog_episode_observations WHERE episode_id = ?').all(survivor.id)) obs.delete(r.observation_id);
    return { move, deduped, observations: [...obs] };
}

// One group of more than one episode. dry: only the numbers. Returns { survivor, removed, moved, deduped, observations }.
function merge(db, group, actor, { dry = false } = {}) {
    const [survivor, ...others] = [...group.episodes].sort((a, b) => (a.start_at < b.start_at ? -1 : a.start_at > b.start_at ? 1 : a.id - b.id));
    const mp = movePlan(db, survivor, others);
    const result = { survivor: survivor.id, removed: others.length, moved: mp.move.length, deduped: mp.deduped, observations: mp.observations.length };
    if (dry) return result;
    db.transaction(() => {
        const all = [survivor, ...others];
        const end_at = all.map((e) => e.end_at).filter(Boolean).sort().pop() || null;
        const edit = { title: `Working on ${group.entity.name}`, detail: mergedDetail(all), note: 'merged work episodes' };
        if (end_at && end_at !== survivor.end_at) edit.end_at = end_at;
        lifelog.updateEpisode(db, survivor.id, edit, actor);
        // A moved link keeps its row, its time and its note; only the episode end of it changes.
        for (const m of mp.move) db.prepare(`UPDATE links SET ${m.side}_id = ? WHERE id = ? AND ${m.side}_domain = 'lifelog'`).run(String(survivor.id), m.id);
        for (let i = 0; i < mp.observations.length; i += 200) lifelog.link(db, survivor.id, mp.observations.slice(i, i + 200), actor);
        for (const o of others) lifelog.removeEpisode(db, o.id, { confirm: true });
    })();
    return result;
}

// digests daily/<date> -worked-on-> the project, for every (day, project) with an active work episode and a digest for that day.
function workedOn(db, actor, { dry = false } = {}) {
    const pairs = new Map();
    for (const g of plan(db).groups) pairs.set(`${g.date}|${g.entity.id}`, { date: g.date, id: g.entity.id });
    const has = db.prepare("SELECT 1 FROM digests WHERE kind = 'daily' AND period = ?");
    const out = { created: 0, existing: 0, noDigest: 0 };
    for (const { date, id } of pairs.values()) {
        if (!has.get(date)) { out.noDigest += 1; continue; }
        const input = { from: { domain: 'digests', id: `daily/${date}` }, to: { domain: 'entities', id: String(id) }, rel: REL };
        const dup = db.prepare(`SELECT 1 FROM links WHERE rel = ? AND ((from_domain = 'digests' AND from_id = ? AND to_domain = 'entities' AND to_id = ?) OR (from_domain = 'entities' AND from_id = ? AND to_domain = 'digests' AND to_id = ?))`)
            .get(REL, input.from.id, input.to.id, input.to.id, input.from.id);
        if (dup) { out.existing += 1; continue; }
        if (!dry) links.add(db, input, actor);
        out.created += 1;
    }
    return out;
}

module.exports = { plan, merge, workedOn, movePlan, mergedDetail, stretchesOf, foldStretches, REL };
