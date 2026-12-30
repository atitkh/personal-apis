// Portfolio counts and the activity feed (filters by audit action).
const stats = require('../../../services/adminStats');
const { clampLimit } = require('../../../services/lib/listing');
const apiKeys = require('../../../services/apiKeys');
const activityItems = require('../../../services/activityItems');

// Activity filters: which audit actions each chip shows.
const ACTIVITY_TYPES = {
    all: null,
    keys: ['key_created', 'key_updated', 'key_revoked', 'key_signal_created', 'key_signal_revoked', 'oauth_client_registered', 'oauth_grant', 'oauth_grant_updated', 'oauth_revoke'],
    agents: ['mcp_call', 'domain_mcp_changed'],
    backups: ['backup_run', 'backup_failed', 'backup_verified'],
    settings: ['setting_changed', 'live_screen_created', 'live_screen_updated', 'live_screen_removed', 'live_screen_locked', 'live_agent_updated', 'screen_shown', 'screen_cleared'],
    domains: ['domain_enabled', 'domain_disabled', 'domain_mcp_changed'],
    digests: ['digest_published', 'digest_edited', 'digest_restored', 'digest_deleted'],
    places: ['place_suggestion_filed', 'place_created', 'place_updated', 'place_restored', 'place_deleted', 'place_rule_added', 'place_rule_updated', 'place_rule_removed',
        'place_suggestion_accepted', 'place_suggestion_dismissed', 'place_suggestion_deleted'],
    flights: ['flight_created', 'flight_updated', 'flight_restored', 'trip_created', 'trip_updated', 'flight_settings_changed',
        'flight_candidate_filed', 'flight_candidate_accepted', 'flight_candidate_dismissed', 'flight_refreshed', 'flight_observed', 'flight_sources_changed',
        'flight_deleted', 'trip_deleted', 'flight_candidate_deleted'],
    deadlines: ['deadline_created', 'deadline_updated', 'deadline_done', 'deadline_ended', 'deadline_restored', 'deadline_deleted'],
    trips: ['trip_created', 'trip_updated', 'trip_restored', 'trip_flight_linked', 'trip_flight_unlinked', 'trip_deleted',
        'trip_item_added', 'trip_item_updated', 'trip_item_removed', 'trip_suggestion_accepted', 'trip_suggestion_dismissed', 'trip_suggestions_restored'],
    preferences: ['preference_set', 'preference_updated', 'preference_unset', 'preference_restored', 'preference_deleted'],
    entities: ['entity_suggested', 'entity_created', 'entity_updated', 'entity_restored', 'entity_deleted'],
    projects: ['project_created', 'project_updated', 'project_logged', 'project_restored', 'project_deleted', 'projects_imported', 'project_refreshed', 'projects_refreshed',
        'project_category_created', 'project_category_renamed', 'project_category_reordered', 'project_category_deleted'],
    machines: ['machine_created', 'machine_updated', 'machine_restored'],
    papers: ['paper_published', 'paper_created', 'paper_updated', 'paper_logged', 'paper_restored', 'paper_deleted', 'papers_synced',
        'paper_file_uploaded', 'paper_file_written', 'paper_file_edited', 'paper_file_moved', 'paper_file_deleted', 'paper_file_restored',
        'papers_overleaf_auto_publish', 'papers_overleaf_auto_pull'],
    agent_tasks: ['agent_task_created', 'agent_task_claimed', 'agent_task_noted', 'agent_task_blocked', 'agent_task_done', 'agent_task_released', 'agent_task_edited'],
    connectors: ['connector_added', 'connector_updated', 'connector_mode_set', 'connector_discovered', 'connector_tool_approved', 'connector_tools_approved', 'connector_tool_disabled', 'connector_removed',
        'connection_added', 'connection_updated', 'connection_feeds_set', 'connection_paused', 'connection_resumed', 'connection_removed'],
    vehicles: ['vehicle_added', 'vehicle_updated', 'vehicle_odometer_logged', 'vehicle_fuel_logged', 'vehicle_service_logged', 'vehicle_log_updated', 'vehicle_model_stored', 'vehicle_model_removed', 'vehicle_log_deleted', 'vehicle_proposal_filed', 'vehicle_proposal_approved', 'vehicle_proposal_rejected', 'vehicle_photo_stored', 'vehicle_photo_removed'],
    wardrobe: ['wardrobe_item_added', 'wardrobe_item_updated', 'wardrobe_item_retired', 'wardrobe_item_restored', 'wardrobe_outfit_added',
        'wardrobe_outfit_updated', 'wardrobe_worn', 'wardrobe_proposal_filed', 'wardrobe_proposal_approved', 'wardrobe_proposal_rejected', 'wardrobe_photo_stored', 'wardrobe_photo_removed'],
    notes: ['note_created', 'note_updated', 'note_restored', 'note_trashed', 'note_untrashed', 'note_deleted'],
    lifelog: ['lifelog_pushed', 'lifelog_observation_added', 'lifelog_episode_created', 'lifelog_episode_updated', 'lifelog_episode_restored',
        'lifelog_episode_linked', 'lifelog_episode_unlinked', 'lifelog_forgotten', 'lifelog_episode_deleted', 'lifelog_cancelled_deleted'],
    links: ['link_created', 'link_removed'],
    signins: ['login', 'logout', 'login_failed'],
};

module.exports = (api, ctx) => {
    const { db, audit } = ctx;

    // The inventory of the portfolio FILE, plus the shared category catalog (Projects > Manage categories) with its counts.
    api.get('/portfolio', (req, res) => {
        let catalog = [];
        try { catalog = require('../../../services/projectCategories').list(db.get()).categories; } catch (err) { catalog = []; }
        res.json({ ...stats.portfolio(), catalog });
    });
    // ?type= one of ACTIVITY_TYPES, ?before=<id> for older events. `more` says whether older ones exist.
    api.get('/activity', (req, res) => {
        const type = req.query.type || 'all';
        if (!Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, type)) {
            return res.status(400).json({ error: `type must be one of: ${Object.keys(ACTIVITY_TYPES).join(', ')}.` });
        }
        const limit = clampLimit(req.query.limit, 50, 199);
        const rows = audit.recent(db.get(), limit + 1, { before: req.query.before, actions: ACTIVITY_TYPES[type], hideOkReads: req.query.hide_reads === '1' });
        // Rows made by a key carry its id: show the key's current name, so a rename does not split the feed.
        const names = new Map(apiKeys.list(db.get()).map((k) => [k.id, k.name]));
        const events = rows.slice(0, limit).map((e) => {
            const id = audit.keyIdOf(e.detail);
            const current = id === null ? null : names.get(id);
            if (!current || current === e.actor) return e;
            return { ...e, actor: current, detail: e.action === 'mcp_call' ? { ...e.detail, key: current } : e.detail };
        });
        res.json({ events: activityItems.attach(db.get(), events), more: rows.length > limit });
    });
};
module.exports.ACTIVITY_TYPES = ACTIVITY_TYPES;
