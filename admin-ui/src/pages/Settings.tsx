import { Alert, Box, NumberInput, Select, Autocomplete, Button, Group, Skeleton, Stack, Switch, Tabs, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { Actions, PageHeader, SectionCard } from '../components/ui';
import { Backups, bytes, everyWords } from './SettingsBackups';
import { SettingsPublications } from './SettingsPublications';
import { SettingsTailscale } from './SettingsTailscale';
import { About, Account, Appearance, Shortcuts } from './SettingsMisc';
import { SettingsSearch } from './SettingsSearch';
import { SettingsLive } from './SettingsLive';
import { SettingsPersonalData } from './SettingsPersonalData';
import { SettingsWebhooks } from './SettingsWebhooks';
import { OverleafToken } from './SettingsOverleaf';
import { PapersGit } from './SettingsPapersGit';

interface SettingsValues {
  timezone: string;
  timezone_follow_trips: boolean;
  timezone_follow_location: boolean;
  backup: { enabled: boolean; dir: string | null; every_hours: number; keep: number; verify_after: boolean };
  papers: { dir: string | null; overleaf_pull_minutes: number; overleaf_autopublish_minutes?: number };
  gitea: { base_url: string | null; public_url: string | null; refresh_hours: number };
  places: { search_url: string };
  signals: { keep_days: number };
  locations: { quiet_hours: number };
}
export interface SettingsData {
  zone_in_use: { tz: string; why: 'location' | 'trip' | 'home'; since: number | null; trip: { id: number; title: string } | null };
  settings: SettingsValues;
  defaults: SettingsValues;
  status: { dir: string | null; dirIsDefault: boolean };
  gitea_token_set: boolean;
}

const SECTIONS = [
  { id: 'timezone', label: 'Time zone' },
  { id: 'gitea', label: 'Gitea' },
  { id: 'backups', label: 'Backups' },
  { id: 'papers', label: 'Papers' },
  { id: 'publications', label: 'Publications' },
  { id: 'tailscale', label: 'Tailscale' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'account', label: 'Account' },
  { id: 'search', label: 'Search' },
  { id: 'live', label: 'Live screens' },
  { id: 'data', label: 'Personal data' },
  { id: 'webhooks', label: 'Webhooks' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'about', label: 'About' },
];

// One section's form: PUT /settings with only its own keys; the hub's error shows next to its field.
export function useSave(done: string) {
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const save = async (body: object) => {
    setSaving(true);
    setError(null);
    try {
      await api('/settings', { method: 'PUT', body: JSON.stringify(body) });
      await Promise.all(['settings', 'backups', 'tailscale', 'papers'].map((k) => client.invalidateQueries({ queryKey: [k] })));
      notifications.show({ color: 'green', message: done });
      return true;
    } catch (e) {
      setError({ message: (e as Error).message, field: (e as ApiError).data?.field });
      return false;
    } finally {
      setSaving(false);
    }
  };
  return { save, saving, error, setError };
}

export function Section({ title, note, onSubmit, children }: { title: string; note: string; onSubmit: () => void; children: ReactNode }) {
  return (
    <SectionCard h="auto" title={title} description={note}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }} noValidate>
        <Stack>{children}</Stack>
      </form>
    </SectionCard>
  );
}

const zoneOk = (tz: string) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return Boolean(tz.trim()); } catch { return false; }
};
const nowIn = (tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date());
const ZONES: string[] = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];

function TimeZone({ data }: { data: SettingsData }) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? data.settings.timezone;
  const used = data.zone_in_use;
  const { save, saving, error, setError } = useSave('Time zone saved');
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(t); }, []);
  const submit = async () => {
    const v = value.trim();
    if (!zoneOk(v)) return setError({ message: 'That is not a time zone name. Use one like America/Chicago or Asia/Kathmandu.' });
    if (await save({ timezone: v })) setDraft(null);
  };
  return (
    <Section title="Time zone" onSubmit={submit} note={'The hub decides what "today" is in this zone: deadlines, trips, the briefing and the Live screen clock.'}>
      <Autocomplete label="Hub time zone" data={ZONES} limit={50} value={value} onChange={(v) => { setDraft(v); setError(null); }} error={error?.message}
        description={`Default is ${data.defaults.timezone}. Pick from the list or type a name.`} />
      {zoneOk(value.trim()) && <Text size="sm" c="dimmed">Now there: {nowIn(value.trim())}.</Text>}
      <Text size="sm">In use: {used.tz}, {used.why === 'location' ? 'from your location' : used.why === 'trip' ? `from the trip${used.trip ? ` ${used.trip.title}` : ''}` : 'home'}. Now there: {nowIn(used.tz)}.</Text>
      <Switch label="Follow my location" checked={data.settings.timezone_follow_location} disabled={saving} onChange={(e) => save({ timezone_follow_location: e.currentTarget.checked })}
        description="Use the zone where your phone shows you staying: after 6 hours there, or 1 hour when your trip says the same. Without a sign of the phone for 48 hours, the trip or the zone above counts." />
      <Switch label="Follow my trips" checked={data.settings.timezone_follow_trips} disabled={saving} onChange={(e) => save({ timezone_follow_trips: e.currentTarget.checked })}
        description="On a trip, use the zone of the last place you landed until you are back. The lifelog and the daily digest follow too. Stats ranges and backups keep the zone above." />
      <Actions><Button type="submit" loading={saving}>Save time zone</Button></Actions>
    </Section>
  );
}

function Gitea({ data }: { data: SettingsData }) {
  const s = data.settings.gitea;
  const d = data.defaults.gitea;
  const [draft, setDraft] = useState<{ url?: string; pub?: string; hours?: string }>({});
  const url = draft.url ?? s.base_url ?? '';
  const pub = draft.pub ?? s.public_url ?? '';
  const hours = draft.hours ?? String(s.refresh_hours);
  const { save, saving, error, setError } = useSave('Gitea settings saved');
  const set = (key: 'url' | 'pub' | 'hours') => (e: { currentTarget: { value: string } }) => { const v = e.currentTarget.value; setDraft((x) => ({ ...x, [key]: v })); };
  const err = (field: string) => (error?.field === field ? error.message : undefined);
  const submit = async () => {
    if (hours.trim() === '') return setError({ message: 'Fill in the number of hours (0 is off).', field: 'gitea_refresh_hours' });
    if (await save({ gitea: { base_url: url.trim() || null, public_url: pub.trim() || null, refresh_hours: Number(hours) } })) setDraft({});
  };
  return (
    <Section title="Gitea" onSubmit={submit} note="Projects that list a Gitea repo show its recent commits, branches and open pull requests. The hub only reads from Gitea.">
      <Text size="sm" c="dimmed">{data.gitea_token_set ? 'The access token is set (environment variable GITEA_ACCESS_TOKEN).' : 'No access token: set the environment variable GITEA_ACCESS_TOKEN on the hub, then restart it. Until then nothing is read from Gitea.'}</Text>
      <TextInput label="Gitea address" placeholder={d.base_url ?? ''} value={url} onChange={set('url')} error={err('gitea_base_url')}
        description={`How the hub container reaches Gitea. Default ${d.base_url}. Leave empty for the default.`} />
      <TextInput label="Gitea public address" placeholder={d.public_url ?? ''} value={pub} onChange={set('pub')} error={err('gitea_public_url')}
        description={`Where Gitea links open in your browser; every Gitea link the hub shows or stores uses it. Default ${d.public_url}. Leave empty for the default.`} />
      <TextInput type="number" min={0} max={168} label="Refresh every (hours)" value={hours} onChange={set('hours')} error={err('gitea_refresh_hours')}
        description="From 1 to 168; 0 switches the automatic refresh off (the Refresh buttons still work). Default 6." />
      {error && !['gitea_base_url', 'gitea_public_url', 'gitea_refresh_hours'].includes(error.field ?? '') && <Alert color="red">{error.message}</Alert>}
      <Actions><Button type="submit" loading={saving}>Save Gitea settings</Button></Actions>
    </Section>
  );
}

type TestResult = { ok: boolean; text: string } | null;
// "Test location": POSTs the folder in the field, saves nothing.
function useDirTest<T extends { ok: boolean; error?: string; resolved: string }>(path: string, words: (r: T) => string) {
  const [result, setResult] = useState<TestResult>(null);
  const [testing, setTesting] = useState(false);
  const test = async (dir: string | null) => {
    setTesting(true);
    setResult(null);
    try {
      const r = await api<T>(path, { method: 'POST', body: JSON.stringify({ dir }) });
      setResult({ ok: r.ok, text: r.ok ? words(r) : r.error || `Cannot write in ${r.resolved}.` });
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };
  return { result, testing, test };
}

function BackupForm({ data }: { data: SettingsData }) {
  const s = data.settings.backup;
  const dirDefault = data.status.dirIsDefault ? data.status.dir : null;
  const [draft, setDraft] = useState<{ enabled?: boolean; dir?: string; every?: string; keep?: string; verify?: boolean }>({});
  const enabled = draft.enabled ?? s.enabled;
  const verify = draft.verify ?? s.verify_after;
  const dir = draft.dir ?? s.dir ?? '';
  const every = draft.every ?? String(s.every_hours);
  const keep = draft.keep ?? String(s.keep);
  const { save, saving, error, setError } = useSave('Backup settings saved');
  const location = useDirTest<{ ok: boolean; error?: string; resolved: string; created?: boolean; free_bytes: number | null }>(
    '/settings/backup-dir/test',
    (r) => `Writable: ${r.resolved}${r.created ? ' (the folder did not exist and was created)' : ''}. ${r.free_bytes == null ? '' : `${bytes(r.free_bytes)} free.`}`,
  );
  const set = (patch: typeof draft) => setDraft((x) => ({ ...x, ...patch }));
  const err = (field: string) => (error?.field === field ? error.message : undefined);
  const n = Number(every);
  const k = Number(keep);
  const submit = async () => {
    if (every.trim() === '' || keep.trim() === '') return setError({ message: 'Fill in both numbers.' });
    if (await save({ backup: { enabled, dir: dir.trim() || null, every_hours: Number(every), keep: Number(keep), verify_after: verify } })) setDraft({});
  };
  return (
    <Section title="Backup settings" onSubmit={submit} note="The hub copies its database by itself. Changes apply at the next check (every five minutes), no restart needed.">
      <Switch label="Make backups automatically" checked={enabled} onChange={(e) => set({ enabled: e.currentTarget.checked })} />
      <TextInput label="Backup folder" placeholder={dirDefault || '/backups'} value={dir} onChange={(e) => set({ dir: e.currentTarget.value })} error={err('backup.dir')}
        description={`A path inside the container. Leave empty for the default${dirDefault ? ` (${dirDefault})` : ''}. To keep copies off this machine, mount a host folder into the container and enter its path here.`} />
      <Actions><Button variant="default" loading={location.testing} onClick={() => location.test(dir.trim() || dirDefault || '')}>Test location</Button></Actions>
      {location.result && <Alert color={location.result.ok ? 'green' : 'red'}>{location.result.text}</Alert>}
      <TextInput type="number" min={1} max={168} label="Back up every (hours)" value={every} onChange={(e) => set({ every: e.currentTarget.value })} error={err('backup.every_hours')}
        description="From 1 to 168. 24 is daily. Below 24 the file names carry the time of day." />
      <TextInput type="number" min={1} max={90} label="Keep the newest (copies)" value={keep} onChange={(e) => set({ keep: e.currentTarget.value })} error={err('backup.keep')}
        description="From 1 to 90. Older scheduled copies are deleted. Copies taken before a delete or a migration are kept separately." />
      {Number.isInteger(n) && n >= 1 && n <= 168 && Number.isInteger(k) && k >= 1 && k <= 90 && <Text size="sm" c="dimmed">That is {everyWords(n)}, keeping the newest {k} {k === 1 ? 'copy' : 'copies'}.</Text>}
      <Switch label="Check each new backup" checked={verify} onChange={(e) => set({ verify: e.currentTarget.checked })}
        description="Opens the fresh copy and runs SQLite's integrity check right after it is written. A failure shows up on the Overview." />
      {error && !['backup.dir', 'backup.every_hours', 'backup.keep'].includes(error.field ?? '') && <Alert color="red">{error.message}</Alert>}
      <Actions><Button type="submit" loading={saving}>Save backups</Button></Actions>
    </Section>
  );
}

function Papers({ data }: { data: SettingsData }) {
  const [draft, setDraft] = useState<string | null>(null);
  const dir = draft ?? data.settings.papers.dir ?? '';
  const [minDraft, setMin] = useState<number | string | null>(null);
  const minutes = minDraft ?? data.settings.papers.overleaf_pull_minutes;
  const [quietDraft, setQuiet] = useState<number | string | null>(null);
  const hasQuiet = data.settings.papers.overleaf_autopublish_minutes !== undefined;
  const quiet = quietDraft ?? data.settings.papers.overleaf_autopublish_minutes ?? 0;
  const { save, saving, error } = useSave('Papers folder saved');
  const location = useDirTest<{ ok: boolean; error?: string; resolved: string; exists: boolean; is_repo: boolean; note?: string }>(
    '/settings/papers-dir/test',
    (r) => (r.exists ? `${r.resolved}: ${r.is_repo ? 'a git clone is there' : 'a folder without a git clone'}, writable.` : `${r.resolved}: ${r.note}`),
  );
  const submit = async () => { if (await save({ papers: { dir: dir.trim() || null, overleaf_pull_minutes: Number(minutes) || 0, ...(hasQuiet ? { overleaf_autopublish_minutes: Number(quiet) || 0 } : {}) } })) { setDraft(null); setMin(null); setQuiet(null); } };
  return (
    <Section title="Papers" onSubmit={submit} note="The hub keeps a working clone of Papers-Hub. A new folder applies at the next Papers git call, no restart. Nothing is moved or deleted: files in the old folder stay where they are, and a missing clone is made in the new one at the next sync.">
      <TextInput label="Clone folder" placeholder="/papers/repo" value={dir} onChange={(e) => setDraft(e.currentTarget.value)} error={error?.message}
        description="A path inside the container, under /papers. Leave empty for the default (/papers/repo). The HOST folder behind /papers is set by PAPERS_DATA_DIR in .env and takes a container recreate (docker compose up -d --force-recreate)." />
      <Actions><Button variant="default" loading={location.testing} onClick={() => location.test(dir.trim() || null)}>Test location</Button></Actions>
      <NumberInput label="Overleaf pull interval (minutes)" min={0} max={1440} allowDecimal={false} value={minutes} onChange={setMin}
        description="How often every Overleaf-linked paper is pulled automatically. 0 turns automatic pulls off; the default is 10." />
      {hasQuiet && (
        <NumberInput label="Auto publish quiet minutes" min={0} max={1440} allowDecimal={false} value={quiet} onChange={setQuiet}
          description="Papers in automatic push mode are published to Overleaf after this many minutes without a new hub edit. 0 turns automatic publishing off." />
      )}
      {location.result && <Alert color={location.result.ok ? 'green' : 'red'}>{location.result.text}</Alert>}
      <Actions><Button type="submit" loading={saving}>Save Papers folder</Button></Actions>
    </Section>
  );
}

export function Settings() {
  const { section } = useParams();
  const navigate = useNavigate();
  const active = SECTIONS.some((s) => s.id === section) ? (section as string) : SECTIONS[0].id;
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<SettingsData>('/settings') });

  let body: ReactNode;
  if (active === 'appearance') body = <Appearance />;
  else if (active === 'account') body = <Account />;
  else if (active === 'search') body = <SettingsSearch />;
  else if (active === 'live') body = <SettingsLive />;
  else if (active === 'data') body = <SettingsPersonalData />;
  else if (active === 'webhooks') body = <SettingsWebhooks />;
  else if (active === 'shortcuts') body = <Shortcuts />;
  else if (active === 'about') body = <About />;
  else if (active === 'publications') body = <SettingsPublications />;
  else if (settings.isLoading) body = <Skeleton h={300} />;
  else if (!settings.data) body = <Alert color="red">{settings.error?.message ?? 'Could not load the settings.'}</Alert>;
  else if (active === 'timezone') body = <TimeZone data={settings.data} />;
  else if (active === 'gitea') body = <Gitea data={settings.data} />;
  else if (active === 'backups') body = <Stack><BackupForm data={settings.data} /><Backups /></Stack>;
  else if (active === 'papers') body = <Stack><Papers data={settings.data} /><PapersGit /><OverleafToken /></Stack>;
  else body = <SettingsTailscale />;

  return (
    <Stack>
      <PageHeader title="Settings" description="How the hub behaves, what it connects to and how this browser shows it." />
      <Select hiddenFrom="sm" aria-label="Settings section" value={active} allowDeselect={false}
        data={SECTIONS.map((s) => ({ value: s.id, label: s.label }))} onChange={(v) => v && navigate(`/settings/${v}`)} />
      <Group align="flex-start" wrap="nowrap" gap="lg">
        <Tabs orientation="vertical" variant="pills" value={active} onChange={(v) => navigate(`/settings/${v}`)} visibleFrom="sm" w={180} style={{ flexShrink: 0 }}>
          <Tabs.List w="100%">
            {SECTIONS.map((s) => <Tabs.Tab key={s.id} value={s.id}>{s.label}</Tabs.Tab>)}
          </Tabs.List>
        </Tabs>
        <Box style={{ flex: 1, minWidth: 0 }} maw={860}>{body}</Box>
      </Group>
    </Stack>
  );
}
