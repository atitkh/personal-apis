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

// What a call to a connected tool was about: { key, title, place, project, task }. The place is matched to a project through its repos (owner/name), a
// number to a task through the task's pull request. Neither has to exist: the item is then known by its place only.
function aboutCalls(db) {
    let repos = null;
    const labels = new Map();
    const projectOf = (place) => {
        if (!repos) {
            repos = new Map();
            for (const p of db.prepare('SELECT id, slug, title, repos FROM projects').all()) {
                let list = [];
                try { list = JSON.parse(p.repos) || []; } catch (e) { list = []; }
                for (const r of Array.isArray(list) ? list : []) { const full = r && r.owner && r.name && `${r.owner}/${r.name}`.toLowerCase(); if (full && !repos.has(full)) repos.set(full, { id: p.id, slug: p.slug, title: p.title }); }
            }
        }
        return repos.get(place) || null;
    };
    const labelOf = (connector, input) => {
        if (!labels.has(connector)) {
            let all = [];
            try { all = JSON.parse(db.prepare('SELECT item_inputs FROM connectors WHERE name = ?').get(connector)?.item_inputs || 'null')?.numbers || []; } catch (e) { all = []; }
            labels.set(connector, all);
        }
        return labels.get(connector).find((n) => n.input === input)?.label;
    };
    return (d) => {
        const ref = d.connector && d.ref;
        if (!ref || typeof ref.place !== 'string') return null;
        const place = ref.place.toLowerCase();
        const project = projectOf(place);
        const number = num(ref.number);
        const label = number && labelOf(d.connector, ref.input);
        // Only a number that can be a pull request: a run or a milestone may have the same one. Issues count with pull requests, so they never clash.
        const task = number && project && /^(pr|pull request|issue)$/i.test(label || '') ? db.prepare('SELECT t.id FROM task_prs x JOIN agent_tasks t ON t.id = x.task_id WHERE lower(x.repo) = ? AND x.number = ? ORDER BY t.id DESC LIMIT 1').get(place, Number(number)) : null;
        const where = project ? project.title : ref.place;
        return { key: `${d.connector}:${place}${number ? `#${number}` : ''}`, title: number ? `${label ? `${label} ` : ''}#${number}, ${where}` : where, number: number ? Number(number) : null, project, task: task ? task.id : null };
    };
}

function describe(db, { domain, id }) {
    if (domain === 'outfit') {
        const r = num(id) && db.prepare('SELECT name FROM wardrobe_outfits WHERE id = ?').get(Number(id));
        return r ? { title: r.name || `outfit #${id}` } : null;
    }
    return DESCRIBE[domain] ? DESCRIBE[domain](db, id) : null;
}

// Adds `item` ({ domain, id, title, date? }) to the rows whose record still exists, and `from` and `to` to links. A call to a connected tool
// that named its item gets `about`; its `item` is the task or project that belongs to.
function attach(db, events) {
    const seen = new Map();
    const aboutOf = aboutCalls(db);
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
        if (e.action === 'mcp_call' && d.connector) {
            let about = null;
            try { about = aboutOf(d); } catch (err) { about = null; }
            if (!about) return e;
            const item = about.task ? { domain: 'agent_tasks', id: String(about.task), title: about.title } : about.project ? { domain: 'projects', id: about.project.slug, title: about.title } : null;
            return { ...e, about, ...(item ? { item } : {}) };
        }
        let ref = null;
        try { ref = e.action === 'mcp_call' ? ofCall(d, db) : (CHANGES.find(([re]) => re.test(e.action)) || [])[1]?.(d, db, e.action); } catch (err) { ref = null; }
        const item = look(ref);
        return item ? { ...e, item } : e;
    });
}

module.exports = { attach };
