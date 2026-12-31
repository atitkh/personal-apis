// Audit log events as sentences. Ported from routes/admin/public/views/activity.js; keep the two in step until the old admin goes.
import { Anchor, Code } from '@mantine/core';
import { ReactNode } from 'react';
import { recordPath } from '../shell/links';

// The detail shape differs per action.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type D = any;
// The record a row is about, looked up by the server; missing when it was deleted or the row names none.
export interface ActivityItem { domain: string; id: string; title: string; date?: string }
export interface ActivityEvent { id: number; at: string; actor: string; action: string; detail: D; item?: ActivityItem; about?: { title: string }; from?: ActivityItem | null; to?: ActivityItem | null }

const MCP_LABEL: Record<string, string> = { off: 'Off', read: 'Read', write: 'Read and write' };
const RULE_NAME: Record<string, string> = { street: 'street', zone: 'zone', radius: 'circle' };
const ADMIN_NAME = 'Atit';
export const TYPES: [string, string][] = [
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
    ['agent_tasks', 'Agent tasks'], ['wardrobe', 'Wardrobe'], ['links', 'Links'],
    ['preferences', 'Preferences'],
    ['entities', 'Entities'],
    ['notes', 'Notes'],
    ['lifelog', 'Lifelog'],
    ['settings', 'Settings'],
    ['signins', 'Sign-ins'],
];
const SETTING_NAME: Record<string, string> = {
    timezone: 'time zone', 'timezone.follow_trips': 'time zone on trips', 'timezone.follow_location': 'time zone from your location', 'backup.enabled': 'automatic backups', 'backup.dir': 'backup folder', 'papers.dir': 'Papers clone folder', 'backup.every_hours': 'backup frequency',
    'backup.keep': 'copies to keep', 'backup.verify_after': 'check each new backup', gitea_base_url: 'Gitea address', gitea_public_url: 'Gitea public address', gitea_refresh_hours: 'Gitea refresh interval',
    'places.search_url': 'place search address', 'signals.keep_days': 'days work signals are kept', 'locations.quiet_hours': 'hours without location points before a warning',
};
const settingChange = (d: D) => (d.from === undefined || d.to === undefined ? '' : ` from ${d.from === null ? 'default' : d.from} to ${d.to === null ? 'default' : d.to}`);
export const NONE: Record<string, string> = { papers: 'No paper changes yet.', agent_tasks: 'No agent task changes yet.', wardrobe: 'No wardrobe changes yet.', keys: 'No key changes yet.', agents: 'No agent calls yet.', reads: 'No agent calls yet.', backups: 'No backups yet.', domains: 'No domain changes yet.', digests: 'No digest edits yet.', places: 'No place changes yet.', flights: 'No flight changes yet.', deadlines: 'No deadline changes yet.', trips: 'No trip changes yet.', projects: 'No project changes yet.', preferences: 'No preference changes yet.', lifelog: 'No lifelog changes yet.', settings: 'No settings changes yet.', signins: 'No sign-ins yet.' };
const DOMAIN_TITLE: Record<string, string> = { digests: 'Digests', portfolio: 'Portfolio', places: 'Places', flights: 'Flights', deadlines: 'Deadlines', trips: 'Trips', projects: 'Projects', machines: 'Machines', papers: 'Papers', preferences: 'Preferences', entities: 'Entities', notes: 'Notes', lifelog: 'Lifelog' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const strong = (text: ReactNode) => <strong>{text}</strong>;
const connectionName = (d: { type?: unknown }) => strong(d.type === 'home-assistant' ? 'Home Assistant' : d.type === 'calendar' ? 'Calendar' : String(d.type || 'an app'));
const pathOf = (item: ActivityItem) => (item.domain === 'outfit' ? `/wardrobe/outfit/${item.id}` : recordPath(item.domain, item.id, item));
const open = (item: ActivityItem) => <Anchor href={`#${pathOf(item)}`} inherit>{item.title}</Anchor>;
// The record as a link with its current title. Without one: what the row itself says, else plain words.
const ref = (d: D, words: string) => (d.item ? open(d.item) : d.title || d.name || d.slug ? strong(String(d.title || d.name || d.slug)) : words);
const numbered = (d: D, noun: string, id: unknown) => (d.item ? open(d.item) : id ? `${noun} #${id}` : `an ${noun}`);
const outfitRef = (d: D) => numbered(d, 'outfit', d.outfit_id ?? d.id);
const wardrobeItemRef = (d: D) => numbered(d, 'item', d.item_id ?? d.id);
const taskRef = (d: D) => (d.item || d.title ? ref(d, 'a task') : d.id ? `#${d.id}` : 'a task');
const proj = (d: D) => ref(d, 'a project');
const paper = (d: D) => ref(d, 'a paper');
const machineRef = (d: D) => ref(d, 'a machine');
const noteRef = (d: D) => (d.item || d.title ? <> {ref(d, '')}</> : null);
const entityRef = (d: D) => (d.item || d.name ? <> {ref(d, '')}</> : null);
// The title of such a row is the item's, not the trip's
const tripOf = (d: D) => (d.item ? <>the trip {open(d.item)}</> : 'a trip');
// A change to a wardrobe suggestion names the piece it is about
const about = (d: D) => (d.item ? <> for {open(d.item)}</> : null);
const actorName = (actor: string) => (actor === 'admin' ? ADMIN_NAME : actor);
const dayLabel = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, opts);
const noteWhat = (d: D) => (d.kind && d.kind !== 'note' ? `a ${d.kind} note` : 'a note');
const entityWhat = (d: D) => (d.kind ? `a ${d.kind === 'organization' ? 'organization' : d.kind}` : 'an entity');
const prefName = (d: D) => (d.key ? `${d.key.replace(/_/g, ' ')}${d.area ? ` (${d.area})` : ''}` : 'a preference');
const domainName = (n: string) => DOMAIN_TITLE[n] || n || 'a domain';
function readableScope(s: string) {
  if (s === '*') return 'everything';
  const [domain, action = ''] = s.split(':');
  return `${DOMAIN_TITLE[domain] || cap(domain)} ${action === '*' ? 'everything' : action.replace(/-/g, ' ')}`;
}
// Pages not ported yet open in the old admin.
const old = (path: string, text: ReactNode) => <Anchor href={`#/${path}`} inherit>{text}</Anchor>;
const keyRef = (d: D) => (d && d.id ? old(`Keys`, d.name || 'a key') : strong((d && d.name) || 'a key'));
function keyChanges(d: D) {
  const parts: string[] = [];
  if (d && d.renamed_from) parts.push(`renamed from ${d.renamed_from}`);
  if (d && d.added && d.added.length) parts.push(`added ${d.added.map(readableScope).join(', ')}`);
  if (d && d.removed && d.removed.length) parts.push(`removed ${d.removed.map(readableScope).join(', ')}`);
  return parts.length ? ` (${parts.join('; ')})` : '';
}
function placeRef(d: D, { gone = false } = {}) {
  const label = d && d.label ? d.label : 'a place';
  return d && d.item && !gone ? open(d.item) : strong(label);
}
const ruleWord = (d: D) => `a ${RULE_NAME[d.rule_type] || 'rule'}${RULE_NAME[d.rule_type] ? ' rule' : ''}`;
function digestRef(d: D) {
  if (!d || !d.kind || !d.period) return 'a digest';
  const label = d.kind === 'daily' ? `the daily digest for ${dayLabel(d.period, { month: 'short', day: 'numeric' })}` : `the weekly review for ${d.period}`;
  return d.item ? <Anchor href={`#${pathOf(d.item)}`} inherit>{label}</Anchor> : label;
}

export function sentence(e: ActivityEvent): ReactNode[] {
    const d: D = { ...e.detail, item: e.item };
    const who = strong(actorName(e.actor));
    switch (e.action) {
    case 'login': return [who, ' signed in'];
    case 'logout': return [who, ' signed out'];
    case 'login_failed': return ['Someone tried a wrong admin key'];
    case 'key_created': return [who, ' created key ', keyRef(d), d.scopes ? ` (${d.scopes.map(readableScope).join(', ')})` : ''];
    case 'key_updated': return [who, ' updated key ', keyRef(d), keyChanges(d)];
    case 'key_revoked': return [who, ' revoked key ', keyRef(d)];
    case 'key_signal_created': return [who, ' made a work signals token for ', strong(d.agent || 'an agent')];
    case 'key_signal_revoked': return [who, ' revoked a work signals token of ', strong(d.agent || 'an agent')];
    case 'oauth_client_registered': return ['App ', strong(d.name || 'unnamed'), ' registered for OAuth'];
    case 'oauth_grant': return [who, ' connected app ', strong(d.name || 'unnamed'), d.scopes ? ` (${d.scopes.map(readableScope).join(', ')})` : ''];
    case 'oauth_grant_updated': return [who, ' changed what ', strong(d.name || 'an app'), ' may use',
      d.added?.length ? `, added ${d.added.map(readableScope).join(', ')}` : '', d.removed?.length ? `, removed ${d.removed.map(readableScope).join(', ')}` : ''];
    case 'oauth_revoke': return d.reason === 'refresh_reuse' ? ['A connected app was revoked: an old refresh token was used again']
        : d.reason === 'client' ? ['A connected app signed itself out'] : [who, ' revoked app ', strong(d.name || 'unnamed')];
    case 'domain_enabled': return [who, ' turned on ', domainName(d.name)];
    case 'domain_disabled': return [who, ' turned off ', domainName(d.name)];
    case 'domain_mcp_changed': return [who, ` set agent access for ${domainName(d.name)} to ${(MCP_LABEL[d.to as string] || d.to || 'an unknown mode').toLowerCase()}`];
    case 'digest_edited': return [who, ' edited ', digestRef(d)];
    case 'digest_restored': return [who, ' restored an older version of ', digestRef(d)];
    case 'backup_run': return [who, ' made a backup'];
    case 'backup_failed': return [who, ` could not make a backup${d.message ? `: ${d.message}` : ''}`];
    case 'backup_verified': return [who, d.ok ? ' checked the newest backup: it is sound' : ' checked the newest backup: it has a problem'];
    case 'live_screen_created': return [who, ' made a link for the live screen ', strong(d.name || 'a screen'), d.approve ? `, which can approve tasks ${d.pin ? 'with a PIN' : 'without a PIN'}` : ''];
    case 'live_screen_updated': return [who, ' changed the live screen ', strong(d.name || 'a screen'), d.approve ? `, which can approve tasks ${d.pin ? 'with a PIN' : 'without a PIN'}` : ''];
    case 'live_screen_locked': return ['Approving is locked on the live screen ', strong(d.name || 'a screen'), ' after too many wrong PINs'];
    case 'live_agent_updated': return [who, ' set ', strong(d.name || 'an agent'), d.may_show !== undefined ? (d.may_show ? ' to be allowed to show things on the live screens' : ' to not show things on the live screens') : d.shown ? ' to show on the live screens' : ' to stay off the live screens'];
    case 'screen_shown': return [who, ' showed something on the live screens'];
    case 'screen_cleared': return [who, ' took down what it showed on the live screens'];
    case 'live_screen_removed': return [who, ' switched off the live screen ', strong(d.name || 'a screen')];
    case 'setting_changed': return [who, ' changed the setting ', strong(SETTING_NAME[d.key] || d.key || 'a setting'), d.key === 'timezone' ? ` from ${d.from} to ${d.to}` : settingChange(d)];
    case 'flight_created': return [who, ' added the flight ', (d.item ? open(d.item) : strong(d.flight || 'a flight'))];
    case 'flight_updated': return [who, ' changed the flight ', (d.item ? open(d.item) : strong(d.flight || 'a flight'))];
    case 'flight_restored': return [who, ' restored an older version of the flight ', (d.item ? open(d.item) : strong(d.flight || 'a flight'))];
    case 'project_created': return [who, ' added the project ', proj(d)];
    case 'project_updated': return [who, ' changed ', proj(d), d.published === 1 ? ' and published it' : d.published === 0 ? ' and took it off the site' : '', d.fields && d.fields.length ? `: ${d.fields.join(', ')}` : ''];
    case 'agent_task_created': return [who, ' added agent task ', taskRef(d)];
    case 'agent_task_approved': return [who, ' approved agent task ', taskRef(d), ...(d.screen ? [' on the live screen ', strong(d.screen)] : [])];
    case 'agent_task_cancelled': return [who, ' cancelled agent task ', taskRef(d)];
    case 'agent_task_claimed': return [who, ' claimed agent task ', taskRef(d)];
    case 'agent_task_noted': return [who, ' added a note to agent task ', taskRef(d)];
    case 'agent_task_blocked': return [who, ' blocked agent task ', taskRef(d)];
    case 'agent_task_done': return [who, ' finished agent task ', taskRef(d)];
    case 'agent_task_edited': return [who, ' edited agent task ', taskRef(d), d.fields?.length ? ` (${d.fields.join(', ')})` : '', d.reverted_to_proposed ? ', back to proposed' : ''];
    case 'agent_task_released': return [who, ' released agent task ', taskRef(d)];
    case 'wardrobe_item_added': return [who, ' added ', wardrobeItemRef(d), ' to the wardrobe'];
    case 'wardrobe_item_updated': return [who, ' edited ', wardrobeItemRef(d), ' in the wardrobe'];
    case 'wardrobe_item_retired': return [who, ' retired ', wardrobeItemRef(d), ' from the wardrobe'];
    case 'wardrobe_item_restored': return [who, ' restored ', wardrobeItemRef(d), ' to the wardrobe'];
    case 'wardrobe_outfit_added': return [who, ' added ', outfitRef(d), ' to the wardrobe'];
    case 'wardrobe_outfit_updated': return [who, ' changed the items in ', outfitRef(d)];
    case 'wardrobe_worn': return [who, ' logged a wear of ', d.outfit_id ? outfitRef(d) : wardrobeItemRef(d)];
    case 'wardrobe_proposal_filed': return [who, ' suggested a wardrobe change', about(d), ` (proposal #${d.id ?? ''})`];
    case 'wardrobe_proposal_approved': return [who, ` approved wardrobe proposal #${d.id ?? ''}`, about(d)];
    case 'wardrobe_proposal_rejected': return [who, ` rejected wardrobe proposal #${d.id ?? ''}`, about(d)];
    case 'portfolio_media_stored': return [who, ' stored a portfolio file'];
    case 'portfolio_media_renamed': return [who, ' named a portfolio file'];
    case 'portfolio_media_replaced': return [who, ` replaced a portfolio file${d.projects ? ` used by ${d.projects} project${d.projects === 1 ? '' : 's'}` : ''}`];
    case 'portfolio_media_deleted': return [who, ' deleted an unused portfolio file'];
    case 'wardrobe_photo_stored': return [who, ' stored a photo for ', wardrobeItemRef(d)];
    case 'wardrobe_photo_removed': return [who, ' removed the photo of ', wardrobeItemRef(d)];
    case 'paper_file_uploaded': return [who, ' uploaded ', d.path ? strong(d.path) : 'a file', ' to ', paper(d)];
    case 'paper_file_written': return [who, ' wrote ', d.path ? strong(d.path) : 'a file', ' in ', paper(d)];
    case 'paper_file_edited': return [who, ' edited ', d.path ? strong(d.path) : 'a file', ' in ', paper(d)];
    case 'paper_file_moved': return [who, ' moved ', d.path ? strong(d.path) : 'a file', ' in ', paper(d)];
    case 'paper_file_deleted': return [who, ' deleted ', d.path ? strong(d.path) : 'a file', ' in ', paper(d)];
    case 'paper_file_restored': return [who, ' restored ', d.path ? strong(d.path) : 'a file', ' in ', paper(d)];
    case 'paper_created': return [who, ' added the paper ', paper(d)];
    case 'paper_updated': return [who, ' changed ', paper(d), d.fields && d.fields.length ? `: ${d.fields.join(', ')}` : ''];
    case 'portfolio_featured_changed': return [who, ` changed the featured portfolio entries (${d.count})`];
    case 'award_created': return [who, ' added an award'];
    case 'award_updated': return [who, d.published === 1 ? ' put an award on the website' : d.published === 0 ? ' took an award off the website' : ` changed an award${d.fields?.length ? `: ${d.fields.join(', ')}` : ''}`];
    case 'award_restored': return [who, ' restored an earlier version of an award'];
    case 'award_deleted': return [who, ' deleted an award'];
    case 'portfolio_entry_created': return [who, ' added a portfolio entry'];
    case 'portfolio_entry_updated': return [who, d.published === 1 ? ' put a portfolio entry on the website' : d.published === 0 ? ' took a portfolio entry off the website' : ` changed a portfolio entry${d.fields?.length ? `: ${d.fields.join(', ')}` : ''}`];
    case 'portfolio_entry_restored': return [who, ' restored an earlier version of a portfolio entry'];
    case 'portfolio_entry_deleted': return [who, ' deleted a portfolio entry'];
    case 'publications_synced': return [who, ` synced the publications of ${d.papers} paper${d.papers === 1 ? '' : 's'}${d.filled ? `, filled ${d.filled}` : ''}`];
    case 'publication_approved': return [who, d.created ? ' added a paper from ORCID' : ' linked a paper to its ORCID work'];
    case 'publication_dismissed': return [who, ' dismissed a suggested publication'];
    case 'paper_logged': return [who, ' added a ', d.type || 'note', ' to the log of ', paper(d)];
    case 'paper_restored': return [who, ' restored an earlier version of ', paper(d)];
    case 'paper_deleted': return [who, ' deleted a paper record (the files stay in git)'];
    case 'papers_doc_uploaded': return [who, d.replaced ? ' replaced a context document of ' : ' uploaded a context document to ', paper(d)];
    case 'papers_file_changed': return [who, ' changed a file in ', paper(d), d.op ? `: ${d.op}` : ''];
    case 'papers_overleaf_auto_publish': return [who, ' published ', paper(d), ' to Overleaf automatically'];
    case 'papers_overleaf_auto_pull': return [who, ` pulled ${d.files || 0} file(s) for `, paper(d), ' from Overleaf automatically'];
    case 'papers_synced': return [who, d.updated ? ' fetched new commits into the Papers-Hub clone' : ' checked the Papers-Hub clone against Gitea'];
    case 'machine_updated': return [who, ' changed ', machineRef(d), d.fields && d.fields.length ? `: ${d.fields.join(', ')}` : ''];
    case 'machine_restored': return [who, ' restored an earlier version of ', machineRef(d)];
    case 'project_logged': return [who, ' added a ', d.type || 'note', ' to the log of ', proj(d)];
    case 'project_restored': return [who, ' restored an earlier version of ', proj(d)];
    case 'project_category_created': return [who, ' added the project category ', strong(d.name || 'a category')];
    case 'project_category_renamed': return [who, ' renamed the project category ', strong(d.from || 'a category'), ' to ', strong(d.name || '?'), d.projects ? ` (${plural(d.projects, 'project')} follow)` : ''];
    case 'project_category_reordered': return [who, ' reordered the project categories'];
    case 'project_category_deleted': return [who, ' deleted the project category ', strong(d.name || 'a category')];
    case 'project_deleted': return [who, ` deleted a project${d.published ? ' that was published' : ''}`];
    case 'project_refreshed': return [who, ' refreshed the Gitea activity of ', proj(d), d.failed ? ` (${plural(d.failed, 'repo')} failed)` : ''];
    case 'projects_refreshed': return [who, ` refreshed the Gitea activity of ${plural(d.projects || 0, 'project')}`, d.failed ? ` (${plural(d.failed, 'repo')} failed)` : ''];
    case 'projects_imported': return [who, ` imported ${plural(d.imported || 0, 'project')} from the portfolio file`];
    case 'trip_created': return [who, ' added the trip ', ref(d, 'a trip')];
    case 'trip_updated': return [who, ' changed the trip ', ref(d, 'a trip')];
    case 'trip_restored': return [who, ' restored an older version of the trip ', ref(d, 'a trip')];
    case 'trip_flight_linked': return [who, d.moved_from ? ' moved the flight ' : ' added the flight ', strong(d.flight || 'a flight'), ' to the trip ', ref(d, 'a trip')];
    case 'trip_flight_unlinked': return [who, ' took the flight ', strong(d.flight || 'a flight'), ' off the trip ', ref(d, 'a trip')];
    case 'link_created': return [who, ' linked ', e.from ? open(e.from) : d.from || 'a record', ' to ', e.to ? open(e.to) : d.to || 'another', d.rel && d.rel !== 'related' ? ` (${d.rel})` : ''];
    case 'link_removed': return [who, ' removed the link between ', e.from ? open(e.from) : d.from || 'two records', ' and ', e.to ? open(e.to) : d.to || 'another'];
    case 'search_settings_changed': return [who, ` changed the search settings${Array.isArray(d.fields) && d.fields.length ? ` (${d.fields.filter((f: string) => f !== 'api_key').join(', ')}${d.fields.includes('api_key') ? `${d.fields.length > 1 ? ', ' : ''}key` : ''})` : ''}`];
    case 'search_reindexed': return [who, ' rebuilt the search index'];
    case 'webhook_created': return [who, ' added the webhook ', strong(d.name || 'a webhook')];
    case 'webhook_updated': return [who, ' changed the webhook ', strong(d.name || 'a webhook')];
    case 'webhook_deleted': return [who, ' deleted the webhook ', strong(d.name || 'a webhook')];
    case 'webhook_tested': return [who, d.ok ? ' sent a test message to a webhook' : ' tried a test message to a webhook: it did not go through'];
    case 'webhook_run': return [who, ` checked a webhook (${d.new || 0} new, ${d.escalated || 0} more urgent, ${d.sent || 0} sent)`];
    case 'preference_set': return [who, ' set the preference ', d.item ? <Anchor href={`#${pathOf(d.item)}`} inherit>{prefName(d)}</Anchor> : strong(prefName(d))];
    case 'preference_updated': return [who, ' changed the preference ', d.item ? <Anchor href={`#${pathOf(d.item)}`} inherit>{prefName(d)}</Anchor> : strong(prefName(d))];
    case 'preference_unset': return [who, ' removed the preference ', strong(prefName(d))];
    case 'preference_restored': return [who, ' restored an older version of the preference ', d.item ? <Anchor href={`#${pathOf(d.item)}`} inherit>{prefName(d)}</Anchor> : strong(prefName(d))];
    case 'lifelog_pushed': return [who, ` pushed ${d.accepted || 0} lifelog observation${d.accepted === 1 ? '' : 's'}${d.sources && d.sources.length ? ` as ${d.sources.join(', ')}` : ''}${d.duplicates ? ` (${d.duplicates} already there)` : ''}${d.rejected ? ` (${d.rejected} refused)` : ''}`];
    case 'lifelog_observation_added': return [who, ' added a lifelog note'];
    case 'lifelog_episode_created': return [who, ' added the lifelog episode ', ref(d, 'an episode'), d.kind ? ` (${d.kind})` : ''];
    case 'lifelog_episode_updated': return [who, ' changed the lifelog episode ', ref(d, 'an episode'), d.kind ? ` (${d.kind})` : ''];
    case 'lifelog_episode_restored': return [who, ' restored an older version of the lifelog episode ', ref(d, 'an episode')];
    case 'lifelog_episode_linked': return [who, ` linked ${d.linked || 0} observation${d.linked === 1 ? '' : 's'} to the lifelog episode `, ref(d, 'an episode')];
    case 'lifelog_episode_unlinked': return [who, ` took ${d.unlinked || 0} observation${d.unlinked === 1 ? '' : 's'} off the lifelog episode `, ref(d, 'an episode')];
    case 'lifelog_cancelled_deleted': return [who, ` deleted ${d.episodes != null ? d.episodes : 'all'} cancelled lifelog episode${d.episodes === 1 ? '' : 's'} forever`];
    case 'lifelog_episode_deleted': return [who, ` deleted a lifelog episode${d.kind ? ` (${d.kind})` : ''} forever`];
    case 'lifelog_forgotten': return [who, ` forgot the lifelog from ${d.from || '?'} to ${d.to || '?'}${d.source ? ` for ${d.source}` : ''} (${d.observations || 0} observations, ${d.episodes || 0} episodes)`];
    case 'deadline_created': return [who, ' added the deadline ', ref(d, 'a deadline')];
    case 'deadline_updated': return [who, ' changed the deadline ', ref(d, 'a deadline')];
    case 'deadline_done': return [who, ' marked the deadline ', ref(d, 'a deadline'), d.next_due ? ` done, next due ${d.next_due}` : ' done'];
    case 'deadline_ended': return [who, ' ended the deadline ', ref(d, 'a deadline')];
    case 'deadline_restored': return [who, ' restored an older version of the deadline ', ref(d, 'a deadline')];
    case 'flight_deleted': return [who, ' deleted the flight ', strong(d.flight || 'a flight')];
    case 'trip_item_added': return [who, ' added ', strong(d.title || 'an item'), ' to ', tripOf(d)];
    case 'trip_item_updated': return [who, ' changed ', strong(d.title || 'an item'), ' in ', tripOf(d)];
    case 'trip_item_removed': return [who, ' removed ', strong(d.title || 'an item'), ' from ', tripOf(d)];
    case 'trip_suggestion_accepted': return [who, ' made the suggested trip ', ref(d, 'a trip'), ' a trip'];
    case 'trip_suggestion_dismissed': return [who, ' dismissed the suggested trip ', ref(d, 'a trip')];
    case 'trip_suggestions_restored': return [who, ' brought back ', `${d.restored || 0} dismissed trip suggestion${d.restored === 1 ? '' : 's'}`];
    case 'trip_deleted': return [who, ' deleted the trip ', strong(d.trip || 'a trip')];
    case 'flight_candidate_deleted': return d.count != null
        ? [who, ` deleted ${plural(d.count, 'dismissed found flight')}`]
        : [who, ' deleted the found flight ', strong(d.flight || 'a flight')];
    case 'deadline_deleted': return [who, ' deleted the deadline ', ref(d, 'a deadline')];
    case 'note_created': return [who, ` wrote ${noteWhat(d)}`, noteRef(d)];
    case 'note_updated': return [who, ` changed ${noteWhat(d)}`, noteRef(d), d.fields && d.fields.length ? ` (${d.fields.join(', ')})` : ''];
    case 'note_restored': return [who, ` restored an older version of ${noteWhat(d)}`, noteRef(d)];
    case 'note_trashed': return [who, ` moved ${noteWhat(d)} to the trash`];
    case 'note_untrashed': return [who, ` put ${noteWhat(d)} back from the trash`];
    case 'note_deleted': return [who, ` deleted ${noteWhat(d)}${d.links ? ` and ${d.links} link${d.links === 1 ? '' : 's'}` : ''}`];
    case 'entity_created': return [who, ` added ${entityWhat(d)}`, entityRef(d)];
    case 'entity_updated': return [who, ` changed ${entityWhat(d)}`, entityRef(d), d.fields && d.fields.length ? ` (${d.fields.join(', ')})` : ''];
    case 'entity_restored': return [who, ` restored an older version of ${entityWhat(d)}`, entityRef(d)];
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
        ? [who, ` deleted ${plural(d.count, `${d.status && d.status !== 'all' ? `${({ pending: 'waiting', accepted: 'named', dismissed: 'dismissed' } as Record<string, string>)[d.status] || d.status} ` : ''}spot`)} from the places queue`]
        : [who, ' deleted a spot from the places queue'];
    case 'flight_settings_changed': return [who, ' changed the flights settings'];
    case 'flight_candidate_filed': return [who, ' found the flight ', strong(d.flight || 'a flight'), ' for review'];
    case 'flight_candidate_accepted': return [who, ' accepted the found flight ', (d.item ? open(d.item) : strong(d.flight || 'a flight'))];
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
    case 'connection_added': return [who, ' connected ', connectionName(d)];
    case 'connection_updated': return [who, ' changed the settings of the connection ', connectionName(d)];
    case 'connection_feeds_set': return [who, ' changed what comes in from ', connectionName(d)];
    case 'connection_paused': return [who, ' paused the connection ', connectionName(d)];
    case 'connection_resumed': return [who, ' resumed the connection ', connectionName(d)];
    case 'connection_removed': return [who, ' deleted the connection ', connectionName(d), '; its data stays'];
    case 'connector_added': return [who, ' added the connector ', strong(d.name || 'a connector')];
    case 'connector_updated': return [who, ` changed a connector (${Array.isArray(d.fields) ? d.fields.join(', ') : 'settings'})`];
    case 'connector_mode_set': return [who, ` set connector #${d.id} to ${d.mode === 'off' ? 'off' : d.mode === 'write' ? 'read and write' : 'read only'}`];
    case 'connector_discovered': return [who, ` checked connector #${d.id} for tools: ${d.added} new, ${d.changed} changed, ${d.gone} gone`];
    case 'connector_tool_approved': return [who, ` approved connector tool #${d.tool_id} as ${d.access}${d.enabled === false ? ' (left off)' : ''}`];
    case 'connector_tools_approved': return [who, ` approved ${d.count} tools of connector #${d.id} (${d.read} read, ${d.write} write)`];
    case 'connector_tool_disabled': return [who, ` switched off connector tool #${d.tool_id}`];
    case 'connector_removed': return [who, ' removed the connector ', strong(d.name || 'a connector')];
    case 'mcp_call': {
      const named = d.ref as Record<string, string | number> | undefined;
      const on = d.item ? <> on {open(d.item)}</> : e.about ? ` on ${e.about.title}` : named ? ` on ${Object.entries(named).map(([k, v]) => (k === 'slug' || k === 'paper' ? String(v) : `#${v}`)).join(' ')}` : '';
      return [strong(d.key || e.actor), ' called ', <Code>{`${d.tool || 'unknown'}${d.action ? `.${d.action}` : ''}`}</Code>, d.connector ? ` via connector ${d.connector}` : '', on, d.ok ? '' : ', which failed'];
    }
    default: return [who, ` ${e.action.replace(/_/g, ' ')}`, d.item ? <>: {open(d.item)}</> : ''];
    }
}
