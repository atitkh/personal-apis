// One audit row per successful MCP write, recorded in one place (services/mcp/registry.js calls afterWrite).
// The row holds identifiers only: never the text, body or brief a write sent. A write that changed nothing
// (status 'unchanged') records nothing. The file upload route records its own row, so upload_url is skipped here.
const audit = require('./audit');

// tool -> action -> audit action. Names the admin routes already write are reused; the rest fall back to tool_action.
const NAMES = {
    projects: { add: 'project_created', edit: 'project_updated', note: 'project_logged' },
    papers: { edit: 'paper_updated', note: 'paper_logged', sync: 'papers_synced', publish_now: 'paper_published' },
    paper_files: { edit: 'paper_file_edited', write: 'paper_file_written', move: 'paper_file_moved', delete: 'paper_file_deleted', restore: 'paper_file_restored' },
    preferences: { set: 'preference_set', unset: 'preference_unset' },
    screens: { outfit: 'screen_shown', asset: 'screen_shown', note: 'screen_shown', project: 'screen_shown', deadlines: 'screen_shown', trip: 'screen_shown', flight: 'screen_shown', clear: 'screen_cleared' },
    wardrobe: { add: 'wardrobe_item_added', edit: 'wardrobe_item_updated', retire: 'wardrobe_item_retired', restore: 'wardrobe_item_restored', add_outfit: 'wardrobe_outfit_added', set_outfit_items: 'wardrobe_outfit_updated', arrange: 'wardrobe_outfit_updated', propose_outfit: 'wardrobe_proposal_filed', propose_change: 'wardrobe_proposal_filed', propose_item: 'wardrobe_proposal_filed', propose_outfit_change: 'wardrobe_proposal_filed', propose_status: 'wardrobe_proposal_filed', propose_delete: 'wardrobe_proposal_filed', propose_wear: 'wardrobe_proposal_filed', wear: 'wardrobe_worn' },
    vehicles: { add: 'vehicle_added', edit: 'vehicle_updated', log_odometer: 'vehicle_odometer_logged', log_fuel: 'vehicle_fuel_logged', log_service: 'vehicle_service_logged', propose_vehicle: 'vehicle_proposal_filed', propose_vehicle_change: 'vehicle_proposal_filed', propose_log_change: 'vehicle_proposal_filed', propose_log_delete: 'vehicle_proposal_filed' },
    agent_tasks: { add: 'agent_task_created', edit: 'agent_task_edited', claim: 'agent_task_claimed', note: 'agent_task_noted', handoff: 'agent_task_noted', block: 'agent_task_blocked', done: 'agent_task_done', release: 'agent_task_released' },
    deadlines: { add: 'deadline_created', edit: 'deadline_updated', done: 'deadline_done', end: 'deadline_ended' },
    notes: { add: 'note_created', append: 'note_updated', edit: 'note_updated' },
    entities: { add: 'entity_created', edit: 'entity_updated', suggest: 'entity_suggested' },
    places: { add: 'place_created', edit: 'place_updated', suggest: 'place_suggestion_filed' },
    trips: { add: 'trip_created', edit: 'trip_updated', link_flight: 'trip_flight_linked', unlink_flight: 'trip_flight_unlinked', add_item: 'trip_item_added', edit_item: 'trip_item_updated', remove_item: 'trip_item_removed' },
    flights: { add: 'flight_created', edit: 'flight_updated', suggest: 'flight_candidate_filed', refresh: 'flight_refreshed' },
    machines: { add: 'machine_created', edit: 'machine_updated' },
    digests: { edit: 'digest_edited', publish: 'digest_published' },
    lifelog: { add_episode: 'lifelog_episode_created', edit_episode: 'lifelog_episode_updated', add_observation: 'lifelog_observation_added', link: 'lifelog_episode_linked', unlink: 'lifelog_episode_unlinked' },
    links: { link: 'link_created', unlink: 'link_removed' },
};

// Identifier fields only. Anything else a write sends (text, body, brief, value) is left out on purpose.
const FIELDS = ['id', 'slug', 'title', 'entry_id', 'status', 'path', 'commit', 'area', 'key'];
const SKIP = new Set(['paper_files.upload_url', 'wardrobe.set_photo', 'screens.picture', 'vehicles.set_photo', 'vehicles.set_model']);

function afterWrite({ db, key, def, action, args = {}, data, ip }) {
    if (!def || !def.actions || !def.actions[action] || !(def.actions[action].write || def.actions[action].audit)) return;
    if (SKIP.has(`${def.tool || def.domain}.${action}`)) return;
    if (data && data.status === 'unchanged') return;
    const tool = def.tool || def.domain;
    const name = (NAMES[tool] && NAMES[tool][action]) || `${tool}_${action}`;
    const detail = { via: 'mcp' };
    for (const f of FIELDS) {
        const v = data && data[f] !== undefined && data[f] !== null ? data[f] : args[f];
        if (v !== undefined && v !== null && typeof v !== 'object') detail[f] = v;
    }
    if (tool === 'links') { // the two records, as domain:id
        if (args.domain && args.id != null) detail.from = `${args.domain}:${args.id}`;
        if (args.to_domain && args.to_id != null) detail.to = `${args.to_domain}:${args.to_id}`;
        if (args.rel) detail.rel = args.rel;
    }
    if (tool === 'paper_files' && !detail.slug && args.paper) detail.slug = args.paper; // which paper the file is in
    if (tool === 'digests') for (const f of ['kind', 'period']) { const v = data && data[f] != null ? data[f] : args[f]; if (v != null && typeof v !== 'object') detail[f] = v; }
    if (tool === 'agent_tasks') { // task text is not an identifier; which fields an edit touched is
        delete detail.title;
        if (action === 'edit' && data && Array.isArray(data.edited)) { detail.fields = data.edited; detail.reverted_to_proposed = Boolean(data.reverted_to_proposed); }
    }
    if (tool === 'vehicles') { // which car and which entry, never a plate, place or amount
        delete detail.title;
        for (const f of ['vehicle_id', 'kind']) { const v = data && data[f] != null ? data[f] : args[f]; if (v != null) detail[f] = v; }
    }
    if (tool === 'screens') delete detail.title; // a list's heading is text, not an identifier
    if (tool === 'wardrobe') { // item and outfit names are text; a wear records which item or outfit was worn
        delete detail.title;
        for (const f of ['item_id', 'outfit_id']) { const v = data && data[f] != null ? data[f] : args[f]; if (v != null) detail[f] = v; }
    }
    audit.recordKey(db, key, name, detail, ip);
}

module.exports = { afterWrite, NAMES };
