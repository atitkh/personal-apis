// Activity: the audit log as sentences, grouped by day, newest first. The filter lives in the URL
// (#/activity?type=keys); older events load on demand. Agent calls show tool and action, never content.
import { h, icon, button, emptyState, chipNav, dayLabel, keepFocus, toast, hidden, actorName, plural, pageHeader } from '../ui.js';
import { isoDay } from '../charts.js';
import { href } from '../router.js';
import { MCP_LABEL } from './overview.js';
import { explain } from '../scopes.js';

const PAGE = 50;
const TYPES = [
    ['all', 'All'],
    ['keys', 'Keys'],
    ['agents', 'Agents'],
    ['backups', 'Backups'],
    ['domains', 'Domains'],
    ['digests', 'Digests'],
    ['places', 'Places'],
    ['flights', 'Flights'],
    ['deadlines', 'Deadlines'],
    ['trips', 'Trips'],
    ['projects', 'Projects'],
    ['papers', 'Papers'],
    ['preferences', 'Preferences'],
    ['entities', 'Entities'],
    ['notes', 'Notes'],
    ['lifelog', 'Lifelog'],
    ['settings', 'Settings'],
    ['signins', 'Sign-ins'],
];
// Empty-state titles per chip, in words that fit the events ("No agents events" read badly).
const SETTING_NAME = {
    timezone: 'time zone', 'backup.enabled': 'automatic backups', 'backup.dir': 'backup folder', 'papers.dir': 'Papers clone folder', 'backup.every_hours': 'backup frequency',
    'backup.keep': 'copies to keep', 'backup.verify_after': 'check each new backup', gitea_base_url: 'Gitea address', gitea_public_url: 'Gitea public address', gitea_refresh_hours: 'Gitea refresh interval',
    'places.search_url': 'place search address', 'signals.keep_days': 'days work signals are kept',
};
const settingChange = (d) => (d.from === undefined || d.to === undefined ? '' : ` from ${d.from === null ? 'default' : d.from} to ${d.to === null ? 'default' : d.to}`);
const NONE = { papers: 'No paper changes yet.', keys: 'No key changes yet.', agents: 'No agent calls yet.', backups: 'No backups yet.', domains: 'No domain changes yet.', digests: 'No digest edits yet.', places: 'No place changes yet.', flights: 'No flight changes yet.', deadlines: 'No deadline changes yet.', trips: 'No trip changes yet.', projects: 'No project changes yet.', preferences: 'No preference changes yet.', lifelog: 'No lifelog changes yet.', settings: 'No settings changes yet.', signins: 'No sign-ins yet.' };
const DOMAIN_TITLE = { digests: 'Digests', portfolio: 'Portfolio', places: 'Places', flights: 'Flights', deadlines: 'Deadlines', trips: 'Trips', projects: 'Projects', machines: 'Machines', papers: 'Papers', preferences: 'Preferences', entities: 'Entities', notes: 'Notes', lifelog: 'Lifelog' };
const ICON = {
    login: 'user', logout: 'user', login_failed: 'warn',
    key_created: 'keys', key_updated: 'keys', key_revoked: 'keys',
    oauth_client_registered: 'agents', oauth_grant: 'agents', oauth_revoke: 'agents',
    domain_enabled: 'overview', domain_disabled: 'overview', domain_mcp_changed: 'agents',
    digest_edited: 'digests', digest_restored: 'digests', digest_deleted: 'digests',
    backup_run: 'backup', backup_failed: 'warn', backup_verified: 'backup', setting_changed: 'settings', mcp_call: 'agents',
    place_created: 'places', place_updated: 'places', place_restored: 'places', place_deleted: 'places',
    place_rule_added: 'places', place_rule_updated: 'places', place_rule_removed: 'places',
    place_suggestion_accepted: 'places', place_suggestion_dismissed: 'places', place_suggestion_deleted: 'places', place_suggestions_dismissed: 'places',
    flight_created: 'calendar', flight_updated: 'calendar', flight_restored: 'calendar',
    project_created: 'portfolio', project_updated: 'portfolio', project_logged: 'portfolio', project_restored: 'portfolio', project_deleted: 'portfolio', projects_imported: 'portfolio', project_refreshed: 'portfolio', projects_refreshed: 'portfolio',
    machine_updated: 'entities', machine_restored: 'entities',
    paper_created: 'papers', paper_updated: 'papers', paper_logged: 'papers', paper_restored: 'papers', paper_deleted: 'papers', papers_synced: 'papers',
    project_category_created: 'portfolio', project_category_renamed: 'portfolio', project_category_reordered: 'portfolio', project_category_deleted: 'portfolio',
    trip_created: 'calendar', trip_updated: 'calendar', flight_settings_changed: 'calendar',
    trip_restored: 'calendar', trip_flight_linked: 'calendar', trip_flight_unlinked: 'calendar',
    trip_item_added: 'calendar', trip_item_updated: 'calendar', trip_item_removed: 'calendar',
    trip_suggestion_accepted: 'calendar', trip_suggestion_dismissed: 'calendar', trip_suggestions_restored: 'calendar',
    flight_candidate_filed: 'calendar', flight_candidate_accepted: 'calendar', flight_candidate_dismissed: 'calendar',
    flight_deleted: 'calendar', trip_deleted: 'calendar', flight_candidate_deleted: 'calendar', deadline_deleted: 'calendar',
    link_created: 'overview', link_removed: 'overview', search_settings_changed: 'settings', search_reindexed: 'settings',
    webhook_created: 'agents', webhook_updated: 'agents', webhook_deleted: 'agents', webhook_tested: 'agents', webhook_run: 'agents',
    preference_set: 'preferences', preference_updated: 'preferences', preference_unset: 'preferences', preference_restored: 'preferences', preference_deleted: 'preferences',
    note_created: 'notes', note_updated: 'notes', note_restored: 'notes', note_trashed: 'notes', note_untrashed: 'notes', note_deleted: 'notes',
    entity_created: 'entities', entity_updated: 'entities', entity_restored: 'entities', entity_deleted: 'entities', entity_suggestion_filed: 'entities', entity_suggestion_accepted: 'entities', entity_suggestion_dismissed: 'entities', entity_suggestion_deleted: 'entities', entity_suggestions_dismissed: 'entities', machine_pruned: 'entities', machine_suggestion_accepted: 'entities', machine_suggestion_dismissed: 'entities',
    lifelog_pushed: 'agents', lifelog_observation_added: 'agents', lifelog_episode_created: 'agents', lifelog_episode_updated: 'agents',
    lifelog_episode_restored: 'agents', lifelog_episode_linked: 'agents', lifelog_episode_unlinked: 'agents', lifelog_forgotten: 'warn', lifelog_episode_deleted: 'warn', lifelog_cancelled_deleted: 'warn',
    deadline_created: 'calendar', deadline_updated: 'calendar', deadline_done: 'calendar', deadline_ended: 'calendar', deadline_restored: 'calendar',
};
const RULE_NAME = { street: 'street', zone: 'zone', radius: 'circle' };

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const strong = (text) => h('strong', { text });
const noteWhat = (d) => (d.kind && d.kind !== 'note' ? `a ${d.kind} note` : 'a note');
const entityWhat = (d) => (d.kind ? `a ${d.kind === 'organization' ? 'organization' : d.kind}` : 'an entity');
const prefName = (d) => (d.key ? `${d.key.replace(/_/g, ' ')}${d.area ? ` (${d.area})` : ''}` : 'a preference');
const domainName = (n) => DOMAIN_TITLE[n] || n || 'a domain';
const readableScope = (s) => { const e = explain(s); return e.domain === '*' ? 'everything' : `${e.title} ${e.label.toLowerCase()}`; };

function keyRef(d) {
    const name = d && d.name ? d.name : 'a key';
    return d && d.id ? h('a', { class: 'link', href: href('keys', [String(d.id)]), text: name }) : strong(name);
}

// " (renamed from x; added Flights observe; removed Places edit)" for a key_updated row.
function keyChanges(d) {
    const parts = [];
    if (d && d.renamed_from) parts.push(`renamed from ${d.renamed_from}`);
    if (d && d.added && d.added.length) parts.push(`added ${d.added.map(readableScope).join(', ')}`);
    if (d && d.removed && d.removed.length) parts.push(`removed ${d.removed.map(readableScope).join(', ')}`);
    return parts.length ? ` (${parts.join('; ')})` : '';
}

// A place by its label (ids and labels are all the audit log keeps; never a street).
function placeRef(d, { gone = false } = {}) {
    const label = d && d.label ? d.label : 'a place';
    return d && d.id && !gone ? h('a', { class: 'link', href: href('places', [String(d.id)]), text: label }) : strong(label);
}
const ruleWord = (d) => `a ${RULE_NAME[d.rule_type] || 'rule'}${RULE_NAME[d.rule_type] ? ' rule' : ''}`;

function digestRef(d) {
    if (!d || !d.kind || !d.period) return 'a digest';
    const label = d.kind === 'daily' ? `the daily digest for ${dayLabel(d.period, { month: 'short', day: 'numeric' })}` : `the weekly review for ${d.period}`;
    return h('a', { class: 'link', href: href('digests', [d.kind, d.period]), text: label });
}

// "Atit created key openclaw (Digests read)"
function sentence(e) {
    const d = e.detail || {};
    const who = strong(actorName(e.actor));
    switch (e.action) {
    case 'login': return [who, ' signed in'];
    case 'logout': return [who, ' signed out'];
    case 'login_failed': return ['Someone tried a wrong admin key'];
    case 'key_created': return [who, ' created key ', keyRef(d), d.scopes ? ` (${d.scopes.map(readableScope).join(', ')})` : ''];
    case 'key_updated': return [who, ' updated key ', keyRef(d), keyChanges(d)];
    case 'key_revoked': return [who, ' revoked key ', keyRef(d)];
    case 'oauth_client_registered': return ['App ', strong(d.name || 'unnamed'), ' registered for OAuth'];
    case 'oauth_grant': return [who, ' connected app ', strong(d.name || 'unnamed'), d.scopes ? ` (${d.scopes.map(readableScope).join(', ')})` : ''];
    case 'oauth_revoke': return d.reason === 'refresh_reuse' ? ['A connected app was revoked: an old refresh token was used again']
        : d.reason === 'client' ? ['A connected app signed itself out'] : [who, ' revoked app ', strong(d.name || 'unnamed')];
    case 'domain_enabled': return [who, ' turned on ', domainName(d.name)];
    case 'domain_disabled': return [who, ' turned off ', domainName(d.name)];
    case 'domain_mcp_changed': return [who, ` set agent access for ${domainName(d.name)} to ${(MCP_LABEL[d.to] || d.to || 'an unknown mode').toLowerCase()}`];
    case 'digest_edited': return [who, ' edited ', digestRef(d)];
    case 'digest_restored': return [who, ' restored an older version of ', digestRef(d)];
    case 'backup_run': return [who, ' made a backup'];
    case 'backup_failed': return [who, ` could not make a backup${d.message ? `: ${d.message}` : ''}`];
    case 'backup_verified': return [who, d.ok ? ' checked the newest backup: it is sound' : ' checked the newest backup: it has a problem'];
    case 'setting_changed': return [who, ' changed the setting ', strong(SETTING_NAME[d.key] || d.key || 'a setting'), d.key === 'timezone' ? ` from ${d.from} to ${d.to}` : settingChange(d)];
    case 'flight_created': return [who, ' added the flight ', strong(d.flight || 'a flight')];
    case 'flight_updated': return [who, ' changed the flight ', strong(d.flight || 'a flight')];
    case 'flight_restored': return [who, ' restored an older version of the flight ', strong(d.flight || 'a flight')];
    case 'project_created': return [who, ' added a project'];
    case 'project_updated': return [who, ' changed a project', d.published === 1 ? ' and published it' : d.published === 0 ? ' and took it off the site' : '', d.fields && d.fields.length ? `: ${d.fields.join(', ')}` : ''];
    case 'paper_created': return [who, ' added a paper'];
    case 'paper_updated': return [who, ' changed a paper', d.fields && d.fields.length ? `: ${d.fields.join(', ')}` : ''];
    case 'paper_logged': return [who, ' added a ', d.type || 'note', ' to a paper log'];
    case 'paper_restored': return [who, ' restored an earlier version of a paper'];
    case 'paper_deleted': return [who, ' deleted a paper record (the files stay in git)'];
    case 'papers_synced': return [who, d.updated ? ' fetched new commits into the Papers-Hub clone' : ' checked the Papers-Hub clone against Gitea'];
    case 'machine_updated': return [who, ' changed a machine', d.fields && d.fields.length ? `: ${d.fields.join(', ')}` : ''];
    case 'machine_restored': return [who, ' restored an earlier version of a machine'];
    case 'project_logged': return [who, ' added a ', d.type || 'note', ' to a project log'];
    case 'project_restored': return [who, ' restored an earlier version of a project'];
    case 'project_category_created': return [who, ' added the project category ', strong(d.name || 'a category')];
    case 'project_category_renamed': return [who, ' renamed the project category ', strong(d.from || 'a category'), ' to ', strong(d.name || '?'), d.projects ? ` (${plural(d.projects, 'project')} follow)` : ''];
    case 'project_category_reordered': return [who, ' reordered the project categories'];
    case 'project_category_deleted': return [who, ' deleted the project category ', strong(d.name || 'a category')];
    case 'project_deleted': return [who, ` deleted a project${d.published ? ' that was published' : ''}`];
    case 'project_refreshed': return [who, ' refreshed the Gitea activity of a project', d.failed ? ` (${plural(d.failed, 'repo')} failed)` : ''];
    case 'projects_refreshed': return [who, ` refreshed the Gitea activity of ${plural(d.projects || 0, 'project')}`, d.failed ? ` (${plural(d.failed, 'repo')} failed)` : ''];
    case 'projects_imported': return [who, ` imported ${plural(d.imported || 0, 'project')} from the portfolio file`];
    case 'trip_created': return [who, ' added the trip ', strong(d.title || 'a trip')];
    case 'trip_updated': return [who, ' changed the trip ', strong(d.title || 'a trip')];
    case 'trip_restored': return [who, ' restored an older version of the trip ', strong(d.title || 'a trip')];
    case 'trip_flight_linked': return [who, d.moved_from ? ' moved the flight ' : ' added the flight ', strong(d.flight || 'a flight'), ' to the trip ', strong(d.title || 'a trip')];
    case 'trip_flight_unlinked': return [who, ' took the flight ', strong(d.flight || 'a flight'), ' off the trip ', strong(d.title || 'a trip')];
    case 'link_created': return [who, ` linked ${d.from || 'a record'} to ${d.to || 'another'}${d.rel && d.rel !== 'related' ? ` (${d.rel})` : ''}`];
    case 'link_removed': return [who, ` removed the link between ${d.from || 'two records'} and ${d.to || 'another'}`];
    case 'search_settings_changed': return [who, ` changed the search settings${Array.isArray(d.fields) && d.fields.length ? ` (${d.fields.filter((f) => f !== 'api_key').join(', ')}${d.fields.includes('api_key') ? `${d.fields.length > 1 ? ', ' : ''}key` : ''})` : ''}`];
    case 'search_reindexed': return [who, ' rebuilt the search index'];
    case 'webhook_created': return [who, ' added the webhook ', strong(d.name || 'a webhook')];
    case 'webhook_updated': return [who, ' changed the webhook ', strong(d.name || 'a webhook')];
    case 'webhook_deleted': return [who, ' deleted the webhook ', strong(d.name || 'a webhook')];
    case 'webhook_tested': return [who, d.ok ? ' sent a test message to a webhook' : ' tried a test message to a webhook: it did not go through'];
    case 'webhook_run': return [who, ` checked a webhook (${d.new || 0} new, ${d.escalated || 0} more urgent, ${d.sent || 0} sent)`];
    case 'preference_set': return [who, ' set the preference ', strong(prefName(d))];
    case 'preference_updated': return [who, ' changed the preference ', strong(prefName(d))];
    case 'preference_unset': return [who, ' removed the preference ', strong(prefName(d))];
    case 'preference_restored': return [who, ' restored an older version of the preference ', strong(prefName(d))];
    case 'lifelog_pushed': return [who, ` pushed ${d.accepted || 0} lifelog observation${d.accepted === 1 ? '' : 's'}${d.sources && d.sources.length ? ` as ${d.sources.join(', ')}` : ''}${d.duplicates ? ` (${d.duplicates} already there)` : ''}${d.rejected ? ` (${d.rejected} refused)` : ''}`];
    case 'lifelog_observation_added': return [who, ' added a lifelog note'];
    case 'lifelog_episode_created': return [who, ` added a lifelog episode${d.kind ? ` (${d.kind})` : ''}`];
    case 'lifelog_episode_updated': return [who, ` changed a lifelog episode${d.kind ? ` (${d.kind})` : ''}`];
    case 'lifelog_episode_restored': return [who, ' restored an older version of a lifelog episode'];
    case 'lifelog_episode_linked': return [who, ` linked ${d.linked || 0} observation${d.linked === 1 ? '' : 's'} to a lifelog episode`];
    case 'lifelog_episode_unlinked': return [who, ` took ${d.unlinked || 0} observation${d.unlinked === 1 ? '' : 's'} off a lifelog episode`];
    case 'lifelog_cancelled_deleted': return [who, ` deleted ${d.episodes != null ? d.episodes : 'all'} cancelled lifelog episode${d.episodes === 1 ? '' : 's'} forever`];
    case 'lifelog_episode_deleted': return [who, ` deleted a lifelog episode${d.kind ? ` (${d.kind})` : ''} forever`];
    case 'lifelog_forgotten': return [who, ` forgot the lifelog from ${d.from || '?'} to ${d.to || '?'}${d.source ? ` for ${d.source}` : ''} (${d.observations || 0} observations, ${d.episodes || 0} episodes)`];
    case 'deadline_created': return [who, ' added the deadline ', strong(d.title || 'a deadline')];
    case 'deadline_updated': return [who, ' changed the deadline ', strong(d.title || 'a deadline')];
    case 'deadline_done': return [who, ' marked the deadline ', strong(d.title || 'a deadline'), d.next_due ? ` done, next due ${d.next_due}` : ' done'];
    case 'deadline_ended': return [who, ' ended the deadline ', strong(d.title || 'a deadline')];
    case 'deadline_restored': return [who, ' restored an older version of the deadline ', strong(d.title || 'a deadline')];
    case 'flight_deleted': return [who, ' deleted the flight ', strong(d.flight || 'a flight')];
    case 'trip_item_added': return [who, ' added ', strong(d.title || 'an item'), ' to a trip'];
    case 'trip_item_updated': return [who, ' changed the trip item ', strong(d.title || 'an item')];
    case 'trip_item_removed': return [who, ' removed the trip item ', strong(d.title || 'an item')];
    case 'trip_suggestion_accepted': return [who, ' made the suggested trip ', strong(d.title || 'a trip'), ' a trip'];
    case 'trip_suggestion_dismissed': return [who, ' dismissed the suggested trip ', strong(d.title || 'a trip')];
    case 'trip_suggestions_restored': return [who, ' brought back ', `${d.restored || 0} dismissed trip suggestion${d.restored === 1 ? '' : 's'}`];
    case 'trip_deleted': return [who, ' deleted the trip ', strong(d.trip || 'a trip')];
    case 'flight_candidate_deleted': return d.count != null
        ? [who, ` deleted ${plural(d.count, 'dismissed found flight')}`]
        : [who, ' deleted the found flight ', strong(d.flight || 'a flight')];
    case 'deadline_deleted': return [who, ' deleted the deadline ', strong(d.title || 'a deadline')];
    case 'note_created': return [who, ` wrote ${noteWhat(d)}`];
    case 'note_updated': return [who, ` changed ${noteWhat(d)}${d.fields && d.fields.length ? ` (${d.fields.join(', ')})` : ''}`];
    case 'note_restored': return [who, ` restored an older version of ${noteWhat(d)}`];
    case 'note_trashed': return [who, ` moved ${noteWhat(d)} to the trash`];
    case 'note_untrashed': return [who, ` put ${noteWhat(d)} back from the trash`];
    case 'note_deleted': return [who, ` deleted ${noteWhat(d)}${d.links ? ` and ${d.links} link${d.links === 1 ? '' : 's'}` : ''}`];
    case 'entity_created': return [who, ` added ${entityWhat(d)}`];
    case 'entity_updated': return [who, ` changed ${entityWhat(d)}${d.fields && d.fields.length ? ` (${d.fields.join(', ')})` : ''}`];
    case 'entity_restored': return [who, ` restored an older version of ${entityWhat(d)}`];
    case 'entity_suggestion_filed': return [who, ` filed ${entityWhat(d)} for review`];
    case 'entity_suggestion_accepted': return [who, ` accepted a suggested ${d.kind || 'entity'}`];
    case 'entity_suggestion_dismissed': return [who, ' dismissed a suggested entity'];
    case 'machine_pruned': return [who, ` removed an unused device that left the tailnet (${d.reason === 'stale' ? 'offline too long' : 'no longer listed'}; kept in the prune ledger)`];
    case 'machine_suggestion_accepted': return [who, ' added a tailnet machine as a device'];
    case 'machine_suggestion_dismissed': return [who, ' dismissed a tailnet machine'];
    case 'entity_suggestions_dismissed': return [who, ` dismissed ${plural(d.count || 0, 'waiting name')} in the entities queue`];
    case 'entity_suggestion_deleted': return d.count != null ? [who, ` deleted ${plural(d.count, 'suggested name')} from the entities queue`] : [who, ' deleted a suggested name from the entities queue'];
    case 'entity_deleted': return [who, ` deleted ${entityWhat(d)}${d.links ? ` and ${d.links} link${d.links === 1 ? '' : 's'}` : ''}`];
    case 'preference_deleted': return [who, ' deleted the preference ', strong(prefName(d))];
    case 'digest_deleted': return [who, ' deleted ', d.kind === 'daily' ? `the daily digest for ${dayLabel(d.period, { month: 'short', day: 'numeric' })}` : `the weekly review for ${d.period}`];
    case 'place_suggestions_dismissed': return [who, ` dismissed ${plural(d.count || 0, 'waiting spot')} in the places queue`];
    case 'place_suggestion_deleted': return d.count != null
        ? [who, ` deleted ${plural(d.count, `${d.status && d.status !== 'all' ? `${{ pending: 'waiting', accepted: 'named', dismissed: 'dismissed' }[d.status] || d.status} ` : ''}spot`)} from the places queue`]
        : [who, ' deleted a spot from the places queue'];
    case 'flight_settings_changed': return [who, ' changed the flights settings'];
    case 'flight_candidate_filed': return [who, ' found the flight ', strong(d.flight || 'a flight'), ' for review'];
    case 'flight_candidate_accepted': return [who, ' accepted the found flight ', strong(d.flight || 'a flight')];
    case 'flight_candidate_dismissed': return [who, ' dismissed the found flight ', strong(d.flight || 'a flight')];
    case 'place_created': return [who, ' added the place ', placeRef(d)];
    case 'place_updated': return [who, ' changed ', placeRef(d)];
    case 'place_restored': return [who, ' restored an older version of ', placeRef(d)];
    case 'place_deleted': return [who, ' deleted the place ', placeRef(d, { gone: true })];
    case 'place_rule_added': return [who, ` added ${ruleWord(d)} to `, placeRef(d)];
    case 'place_rule_updated': return [who, ` changed ${ruleWord(d)} of `, placeRef(d)];
    case 'place_rule_removed': return [who, ` removed ${ruleWord(d)} from `, placeRef(d)];
    case 'place_suggestion_accepted': return d.created ? [who, ' named a spot from the queue: ', placeRef(d)] : [who, ' added a spot from the queue to ', placeRef(d)];
    case 'place_suggestion_dismissed': return [who, ' dismissed a spot in the places queue'];
    case 'mcp_call': return [strong(d.key || e.actor), ' called ', h('code', { text: `${d.tool || 'unknown'}${d.action ? `.${d.action}` : ''}` }), d.ok ? '' : ', which failed'];
    default: return [who, ` ${e.action.replace(/_/g, ' ')}`];
    }
}

const failed = (e) => e.action === 'login_failed' || (e.action === 'mcp_call' && e.detail && e.detail.ok === false);

function dayHeading(day) {
    const today = isoDay(new Date());
    const y = new Date();
    y.setDate(y.getDate() - 1);
    if (day === today) return 'Today';
    if (day === isoDay(y)) return 'Yesterday';
    const opts = { weekday: 'long', month: 'long', day: 'numeric' };
    if (day.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
    return dayLabel(day, opts);
}

function groups(events) {
    const out = [];
    for (const e of events) {
        const day = isoDay(new Date(e.at));
        let g = out[out.length - 1];
        if (!g || g.day !== day) { g = { day, events: [] }; out.push(g); }
        g.events.push(e);
    }
    return out;
}

function eventItem(e) {
    const bad = failed(e);
    return h('li', { class: `event${bad ? ' bad' : ''}` },
        h('time', { class: 'event-time', datetime: e.at, text: timeFmt.format(new Date(e.at)) }),
        h('span', { class: 'event-icon', 'aria-hidden': 'true' }, icon(bad ? 'warn' : ICON[e.action] || 'activity')),
        h('p', { class: 'event-text' }, bad ? hidden('Failed: ') : null, sentence(e),
            ['login', 'login_failed'].includes(e.action) && e.ip ? h('span', { class: 'event-ip', text: ` from ${e.ip}` }) : null,
            // Phones show the time here instead: it floats to the end of the sentence's last line when it fits.
            h('time', { class: 'event-time-inline', datetime: e.at, text: timeFmt.format(new Date(e.at)) })));
}

export async function render(ctx) {
    const asked = ctx.route.query.get('type') || 'all';
    const type = TYPES.some(([id]) => id === asked) ? asked : 'all';
    const first = await ctx.api(`/activity?type=${type}&limit=${PAGE}`);
    const events = first.events.slice();
    let more = first.more;

    const list = h('div', { class: 'days' });
    const foot = h('div', { class: 'load-more' });
    const loadMore = button({
        text: 'Show older events',
        variant: 'quiet',
        'data-key': 'load-more',
        // aria-disabled, not disabled: a disabled button drops keyboard focus to the page.
        onClick: async () => {
            if (loadMore.getAttribute('aria-disabled') === 'true') return;
            loadMore.setAttribute('aria-disabled', 'true');
            try {
                const next = await ctx.api(`/activity?type=${type}&limit=${PAGE}&before=${events[events.length - 1].id}`);
                events.push(...next.events);
                more = next.more;
                keepFocus(list.parentNode, paint);
            } catch (err) {
                toast(`Could not load older events. ${err.message}`, { kind: 'bad' });
            }
            loadMore.removeAttribute('aria-disabled');
        },
    });

    function paint() {
        list.replaceChildren(...groups(events).map((g) => h('section', { class: 'day', 'aria-labelledby': `day-${g.day}` },
            h('h2', { class: 'day-title', id: `day-${g.day}` }, h('span', { text: dayHeading(g.day) }), h('span', { class: 'day-count', text: String(g.events.length) }), hidden(g.events.length === 1 ? ' event' : ' events')),
            h('ol', { class: 'events' }, g.events.map(eventItem)))));
        foot.replaceChildren(more ? loadMore : events.length > 8 ? h('p', { class: 'note', tabindex: '-1', 'data-key': 'load-more', text: 'That is everything in the log.' }) : '');
    }
    paint();

    const label = (TYPES.find(([id]) => id === type) || TYPES[0])[1].toLowerCase();
    return h('div', { class: 'view activity' },
        pageHeader({ lede: 'What happened on the hub, newest first: sign-ins, keys, domain switches, digest edits, backups and agent calls.' }),
        h('div', { class: 'toolbar' }, chipNav({ label: 'Show', current: type, items: TYPES.map(([id, text]) => ({ id, label: text, href: href('activity', [], { type: id === 'all' ? null : id }) })) })),
        events.length
            ? h('div', {}, list, foot)
            : emptyState({
                title: type === 'all' ? 'Nothing has happened yet.' : NONE[type] || `No ${label} events yet.`,
                text: type === 'all' ? 'Sign-ins, key changes and agent calls show up here.' : 'Pick All to see everything else.',
                iconName: 'activity',
                action: type === 'all'
                    ? h('a', { class: 'btn quiet small', href: href('keys', [], { new: '1' }), text: 'Create a key' })
                    : h('a', { class: 'btn quiet small', href: href('activity'), text: 'Show all events' }),
            }));
}
