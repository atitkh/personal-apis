import { Alert } from '@mantine/core';
import { IconBrain, IconCalendar, IconCube, IconGitBranch, IconHeartbeat, IconHome, IconListCheck, IconListDetails, IconMail, IconMap2, IconMapPin, IconPlugConnected, IconRobot, type Icon } from '@tabler/icons-react';
import type { CSSProperties } from 'react';
import { when } from '../components/records';

export interface Feed { id: number; item: string; name: string | null; device: string | null; role: string; label: string; domain: string; enabled: boolean; every_seconds: number | null; last_value_at: string | null }
export interface Connection {
  id: number; type: string; title: string; address: string; has_token: boolean; paused: boolean; source_paused: boolean; live: boolean; every_seconds: number | null;
  status: string; error: string | null; last_connected_at: string | null; last_break_at: string | null; last_value_at: string | null; feeds: Feed[]; days: { date: string; count: number }[];
}
export interface ToolsEntry { id: number; name: string; title: string | null; mode: 'off' | 'read' | 'write'; tools: number; allowed: number; changed: number; last_status: string | null; last_call_at: string | null }
export interface Role { role: string; label: string; domain: string; many: boolean }
export interface ConnectionType { type: string; title: string; live: boolean; settings: { address?: string; token: string }; several: boolean; every: { default: number; min: number; max: number } | null; roles: Role[] }
export interface ConnectionsData { connections: Connection[]; tools: ToolsEntry[]; types: ConnectionType[]; counts: { points: number; health_days: number } }

export interface Source { source: string; key: { id: number; paused: boolean; last_used_at: string | null } | null; last_point_at: string | null; today: number; total: number }
export interface SourcesData { timezone: string; sources: Source[]; points: number; visits: number; trips: number; first_date: string | null; overland_url: string | null; quiet: Quiet; failures: FailedCall[] }
export interface Quiet { overland: { since: string } | null; all: { since: string; hours: number } | null }
// source null: the token was missing, wrong or revoked, so only the route is known
export interface FailedCall { source: string | null; route: 'overland' | 'locations'; status: number; count: number; last_at: string }

export const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s ago`;
  const min = Math.round(s / 60);
  return min < 60 ? `${min} min ago` : min < 48 * 60 ? `${Math.round(min / 60)} h ago` : when(iso);
};

export function QuietAlert({ quiet }: { quiet: Quiet | undefined }) {
  if (!quiet?.overland && !quiet?.all) return null;
  return (
    <Alert color="orange" title={quiet.overland ? 'Overland sent nothing while you moved' : 'No location points are coming in'}>
      {quiet.overland ? `Home Assistant shows you moved. The last point of Overland is from ${when(quiet.overland.since)}.` : `The last point of any source is from ${when(quiet.all!.since)}.`}
      {' '}Open Overland and press Send Now. If nothing comes, check that Tracking Enabled is on.
      {quiet.all && ' Check the connection to Home Assistant too.'}
    </Alert>
  );
}

/* ---------- looks ---------- */

const KNOWN: Record<string, { icon: Icon; color: string }> = { 'home-assistant': { icon: IconHome, color: '#18bcf2' }, calendar: { icon: IconCalendar, color: '#ff9f5a' }, overland: { icon: IconMapPin, color: '#7ff0c2' } };
const TOOL_COLORS = ['#ffc861', '#ff7d92', '#ff9f5a', '#b795ff', '#7c9bff', '#e58ad0'];
// Only the picture goes by the name
const TOOL_ICONS: [RegExp, Icon][] = [[/calendar/i, IconCalendar], [/mail/i, IconMail], [/git/i, IconGitBranch], [/task|todo|track/i, IconListCheck], [/blender|3d|cad/i, IconCube], [/memory|think/i, IconBrain]];
export const lookOf = (type: string) => KNOWN[type] ?? { icon: IconPlugConnected, color: TOOL_COLORS[0] };
export const toolLook = (t: { id: number; name: string; title: string | null }) => ({
  icon: TOOL_ICONS.find(([re]) => re.test(`${t.title || ''} ${t.name}`))?.[1] ?? IconPlugConnected, color: TOOL_COLORS[t.id % TOOL_COLORS.length],
});

export function AppIcon({ icon: I, color, size = 44 }: { icon: Icon; color: string; size?: number }) {
  return <span className="cn-icon" style={{ background: color, width: size, height: size } as CSSProperties} aria-hidden><I size={Math.round(size * 0.54)} stroke={1.9} /></span>;
}

export type Tone = 'good' | 'warn' | 'bad' | 'none';
export const Dot = ({ tone }: { tone: Tone }) => <i className="cn-dot" data-tone={tone} aria-hidden />;

// Read by its private link: nothing to choose, and the address is only the host
export const isCalendar = (c: { type: string }) => c.type === 'calendar';

export function stateOf(c: Connection): { tone: Tone; text: string } {
  if (c.paused) return { tone: 'none', text: 'paused' };
  if (c.source_paused) return { tone: 'warn', text: 'its data is paused' };
  if (c.status === 'connected' && isCalendar(c)) return { tone: 'good', text: c.last_connected_at ? `read ${ago(c.last_connected_at)}` : 'connected' };
  if (c.status === 'connected') return { tone: 'good', text: c.last_value_at ? `${c.live ? 'live' : 'connected'}, ${ago(c.last_value_at)}` : 'connected, no value yet' };
  if (c.status === 'connecting') return { tone: 'none', text: 'connecting' };
  if (c.status === 'retrying') return { tone: 'warn', text: 'not connected, trying again' };
  if (c.status === 'refused') return { tone: 'bad', text: `stopped, the ${isCalendar(c) ? 'link' : 'token'} needs a look` };
  return { tone: 'none', text: 'nothing chosen yet' };
}

/* ---------- where it goes ---------- */

export const DOMAINS: Record<string, { title: string; short: string; icon: Icon; to: string; color: string }> = {
  locations: { title: 'Places and map', short: 'Map', icon: IconMap2, to: '/whereabouts', color: '#b795ff' },
  health: { title: 'Health', short: 'Health', icon: IconHeartbeat, to: '/health', color: '#2fbf8f' },
  lifelog: { title: 'Lifelog', short: 'Lifelog', icon: IconListDetails, to: '/lifelog', color: '#ffc861' },
  tools: { title: 'Tools for agents', short: 'Agents', icon: IconRobot, to: '/agents?tab=access', color: 'var(--mantine-color-dimmed)' },
};
export const domainOf = (d: string) => DOMAINS[d] ?? { title: d, short: d, icon: IconPlugConnected, to: '/overview', color: 'var(--mantine-color-dimmed)' };

/* ---------- groups of what comes in ---------- */

const GROUPS: { key: string; title: string; roles: Record<string, string> }[] = [
  { key: 'location', title: 'Phone location', roles: { 'phone.position': 'position', 'phone.address': '', 'phone.check_in': '' } },
  { key: 'activity', title: 'Activity and Wi-Fi', roles: { 'phone.wifi': 'Wi-Fi', 'phone.access_point': 'Wi-Fi', 'phone.activity': 'activity' } },
  { key: 'steps', title: 'Steps, distance, floors', roles: { steps: 'steps', distance: 'distance', floors: 'floors' } },
  { key: 'heart', title: 'Heart rate and energy', roles: { heart_rate: 'heart rate', resting_heart_rate: 'heart rate', heart_rate_variability: 'heart rate', active_energy: 'energy', resting_energy: 'energy', exercise_time: 'exercise' } },
];
const SLEEP = new Set(['sleep_duration', 'core_sleep', 'deep_sleep', 'rem_sleep', 'awake', 'in_bed']);
const OTHER = { health: 'Sleep and other health values', locations: 'Other positions' } as Record<string, string>;

export interface FeedGroup { key: string; title: string; domain: string; feeds: Feed[] }
export function groupsOf(feeds: Feed[]): FeedGroup[] {
  const out: FeedGroup[] = GROUPS.map((g) => ({ key: g.key, title: g.title, domain: '', feeds: feeds.filter((f) => f.role in g.roles) }));
  const rest = feeds.filter((f) => !GROUPS.some((g) => f.role in g.roles));
  for (const d of new Set(rest.map((f) => f.domain))) out.push({ key: `other-${d}`, title: OTHER[d] ?? 'Other values', domain: d, feeds: rest.filter((f) => f.domain === d) });
  return out.filter((g) => g.feeds.length).map((g) => ({ ...g, domain: g.feeds[0].domain }));
}

// What flows, in words, per domain. Only what is switched on.
export function flowsOf(c: Connection): { domain: string; words: string[] }[] {
  if (isCalendar(c)) return [{ domain: 'lifelog', words: ['meetings'] }];
  const on = c.feeds.filter((f) => f.enabled);
  return [...new Set(on.map((f) => f.domain))].map((domain) => {
    const mine = on.filter((f) => f.domain === domain);
    const words = GROUPS.flatMap((g) => Object.entries(g.roles).filter(([role]) => mine.some((f) => f.role === role)).map(([, word]) => word));
    if (mine.some((f) => SLEEP.has(f.role))) words.push('sleep');
    const named = [...new Set(words.filter(Boolean))];
    return { domain, words: named.length ? named : ['values'] };
  });
}
export const wordsShort = (words: string[]) => `${words.slice(0, 2).join(', ')}${words.length > 2 ? ', …' : ''}`;

// The tools connector of the same app, by its name. A calendar has none: a connector called Calendar is not this link.
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
export const toolsOf = (c: Connection, tools: ToolsEntry[]) => (isCalendar(c) ? undefined : tools.find((t) => [t.name, t.title || ''].some((n) => plain(n) === plain(c.type))));
