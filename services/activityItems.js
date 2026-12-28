// Which record an activity row is about, so the feed can link to it. Looked up when the feed is read: rows keep identifiers only, a renamed record
// shows its current title, and a deleted one gets no link. Titles come from links.DESCRIBE, the same safe text links and search show.
const { DESCRIBE } = require('./links');

const num = (v) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? String(v) : null);
const at = (domain, id) => (id == null || id === '' ? null : { domain, id: String(id) });
const garment = (d) => (d.item_id ? at('wardrobe', d.item_id) : d.outfit_id ? at('outfit', d.outfit_id) : null);
const proposal = (db, id) => {
    const r = num(id) && db.prepare('SELECT item_id, outfit_id FROM wardrobe_proposals WHERE id = ?').get(Number(id));
    return r ? garment(r) : null;
};
// The dashboard records projects and papers by number, agents by slug
const slugOf = (db, table, d) => d.slug || (num(d.id) && db.prepare(`SELECT slug FROM ${table} WHERE id = ?`).get(Number(d.id))?.slug);

// First match wins. A rule may answer null: that kind of row has no record to open.
const CHANGES = [
    // A part of a record: the record itself is still there when the part is removed, so these come before the deletions
    [/^paper_file_/, (d, db) => at('papers', slugOf(db, 'papers', d))],
    [/^place_rule_/, (d) => at('places', d.id)],
    [/^trip_item_/, (d) => at('trips', d.id)], // id is the trip, item_id the item
    [/^wardrobe_photo_/, (d) => garment(d) || at('wardrobe', d.id)],
    [/^vehicle_(log|photo|model)_/, (d) => at('vehicles', d.vehicle_id)],
    [/_deleted$|_removed$|_suggestion|_suggested$|_category_|_settings_|_sources_/, (d, db, action) => {
        if (action === 'trip_suggestion_accepted') return at('trips', d.id);
        if (action === 'place_suggestion_accepted') return at('places', d.id);
        return null;
    }],
    [/^flight_candidate_/, (d) => at('flights', d.flight_id)],
    [/^project_/, (d, db) => at('projects', slugOf(db, 'projects', d))],
    [/^papers?_/, (d, db) => at('papers', slugOf(db, 'papers', d))],
    [/^agent_task_/, (d) => at('agent_tasks', d.id)],
    [/^wardrobe_proposal_/, (d, db) => garment(d) || proposal(db, d.id)],
    [/^wardrobe_outfit_/, (d) => at('outfit', d.outfit_id || d.id)],
    [/^wardrobe_worn$/, (d) => garment(d)],
    [/^wardrobe_/, (d) => at('wardrobe', d.item_id || d.id)],
    [/^vehicle_(updated|added)$/, (d) => at('vehicles', d.vehicle_id || d.id)],
    [/^vehicle_/, (d) => at('vehicles', d.vehicle_id)],
    [/^digest_/, (d) => (d.kind && d.period ? at('digests', `${d.kind}/${d.period}`) : null)],
    [/^lifelog_episode_/, (d) => at('lifelog', d.id)],
    [/^(deadline|trip|flight|place|preference|note|machine)_/, (d, db, action) => at(`${action.split('_')[0]}s`, d.id)],
    [/^entity_/, (d) => at('entities', d.id)],
];

// Wardrobe actions whose `id` is an outfit, or a proposal
const OUTFIT_ID = new Set(['outfit', 'collage', 'set_outfit_items', 'arrange', 'propose_outfit_change']);
const ONE_DIGEST = new Set(['get', 'edit', 'publish']); // the others look at several, whatever period came along
const BY_NUMBER = new Set(['deadlines', 'trips', 'flights', 'places', 'preferences', 'notes', 'entities', 'machines', 'agent_tasks', 'vehicles', 'lifelog']);

function ofCall(d, db) {
    const ref = d.ref;
    if (!ref || d.connector) return null;
    // A project can be asked for by its Discord thread as well
    if (d.tool === 'projects') return at('projects', (/^\d{15,}$/.test(ref.slug || '') && db.prepare('SELECT slug FROM projects WHERE discord_thread_id = ?').get(ref.slug)?.slug) || ref.slug);
    if (d.tool === 'papers') return at('papers', ref.slug);
    if (d.tool === 'paper_files') return at('papers', ref.paper || ref.slug);
    if (d.tool === 'digests') return ONE_DIGEST.has(d.action) && ref.kind && ref.period ? at('digests', `${ref.kind}/${ref.period}`) : null;
    if (d.tool === 'wardrobe') {
        if (d.action === 'proposals') return proposal(db, ref.id);
        return garment(ref) || at(OUTFIT_ID.has(d.action) ? 'outfit' : 'wardrobe', ref.id);
    }
    // Without an id of its own a call can still be about a trip, such as the flights of one
    return (BY_NUMBER.has(d.tool) && at(d.tool, ref.id)) || at('trips', ref.trip_id);
}

function describe(db, { domain, id }) {
    if (domain === 'outfit') {
        const r = num(id) && db.prepare('SELECT name FROM wardrobe_outfits WHERE id = ?').get(Number(id));
        return r ? { title: r.name || `outfit #${id}` } : null;
    }
    return DESCRIBE[domain] ? DESCRIBE[domain](db, id) : null;
}

// Adds `item` ({ domain, id, title, date? }) to the rows whose record still exists, and `from` and `to` to links.
function attach(db, events) {
    const seen = new Map();
    const look = (ref) => {
        if (!ref) return null;
        const key = `${ref.domain}:${ref.id}`;
        if (!seen.has(key)) {
            let d = null;
            try { d = describe(db, ref); } catch (err) { d = null; }
            seen.set(key, d ? { domain: ref.domain, id: String(d.id == null ? ref.id : d.id), title: d.title, ...(d.date ? { date: d.date } : {}) } : null);
        }
        return seen.get(key);
    };
    const end = (text) => {
        const m = /^([a-z_]+):(.+)$/.exec(String(text || ''));
        return m ? look({ domain: m[1], id: m[2] }) : null;
    };
    return events.map((e) => {
        const d = e.detail;
        if (!d) return e;
        if (/^link_(created|removed)$/.test(e.action)) return { ...e, from: end(d.from), to: end(d.to) };
        let ref = null;
        try { ref = e.action === 'mcp_call' ? ofCall(d, db) : (CHANGES.find(([re]) => re.test(e.action)) || [])[1]?.(d, db, e.action); } catch (err) { ref = null; }
        const item = look(ref);
        return item ? { ...e, item } : e;
    });
}

module.exports = { attach };
