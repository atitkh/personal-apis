import { Alert, Button, Group, Skeleton, Stack, Switch, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { Actions, SectionCard } from '../components/ui';
import { Section, useSave } from './Settings';
import { ago, when } from './SettingsBackups';

interface Values {
  sync: boolean; refresh_minutes: number; ignore_mobile: boolean; stale_days: number;
  offline_alert_hours: number; auto_prune: boolean; socket: string | null;
}
interface Peer { id: number; hostname: string; os: string | null; online: boolean | null; last_seen: string | null }
interface Tailscale {
  state: string; reason?: string | null; synced_at: string | null;
  counts: { matched: number; suggested: number; ambiguous: number; pruned: number };
  settings: Values;
  suggestions: Peer[];
}
type Draft = {
  sync?: boolean; ignore_mobile?: boolean; auto_prune?: boolean;
  refresh_minutes?: string; stale_days?: string; offline_alert_hours?: string; socket?: string;
};

const STATE_WORD: Record<string, string> = { available: 'Reading the tailnet', unavailable: 'Not available', unknown: 'Not read yet' };
const OS: Record<string, string> = { ios: 'iOS', macos: 'macOS', linux: 'Linux', windows: 'Windows', android: 'Android', freebsd: 'FreeBSD' };

function Form({ s }: { s: Values }) {
  const [draft, setDraft] = useState<Draft>({});
  const { save, saving, error } = useSave('Tailscale settings saved');
  const set = (patch: Draft) => setDraft((x) => ({ ...x, ...patch }));
  const flag = (key: 'sync' | 'ignore_mobile' | 'auto_prune') => ({
    checked: draft[key] ?? s[key],
    onChange: (e: { currentTarget: { checked: boolean } }) => set({ [key]: e.currentTarget.checked }),
  });
  const text = (key: 'refresh_minutes' | 'stale_days' | 'offline_alert_hours' | 'socket') => ({
    value: draft[key] ?? String(s[key] ?? ''),
    onChange: (e: { currentTarget: { value: string } }) => set({ [key]: e.currentTarget.value }),
    error: error?.field === `tailscale_${key}` ? error.message : undefined,
  });
  const submit = async () => {
    const ok = await save({ tailscale: {
      sync: flag('sync').checked, ignore_mobile: flag('ignore_mobile').checked, auto_prune: flag('auto_prune').checked,
      refresh_minutes: Number(text('refresh_minutes').value), stale_days: Number(text('stale_days').value),
      offline_alert_hours: Number(text('offline_alert_hours').value), socket: text('socket').value.trim() || null,
    } });
    if (ok) setDraft({});
  };
  return (
    <Section title="Tailscale settings" onSubmit={submit} note="The hub reads Tailscale's local status on this host (no key, nothing leaves the host) to show which devices are online and when they were last seen. Without Tailscale on the host nothing happens and nothing fails.">
      <Switch label="Read Tailscale automatically" {...flag('sync')} />
      <TextInput type="number" min={0} max={1440} label="Refresh every (minutes)" {...text('refresh_minutes')}
        description="From 1 to 1440; 0 switches the automatic read off (Sync now still works). Default 15." />
      <Switch label="Do not suggest phones and tablets" {...flag('ignore_mobile')} />
      <TextInput type="number" min={1} max={3650} label="Stale after (days)" {...text('stale_days')}
        description="Machines offline longer than this are not suggested; with auto-prune a device nothing else uses that is offline this long is deleted. Default 180." />
      <TextInput type="number" min={0} max={8760} label="Offline alert after (hours)" {...text('offline_alert_hours')}
        description="A device that hosts a project or has links raises a briefing item once it has been offline this long. 0 switches it off. Default 24." />
      <Switch label="Delete unused devices that left the tailnet" {...flag('auto_prune')}
        description="Only a device the sync matched, with no links and no project using it, and only after a successful read. At most 5 per sync; the last state is kept so it can be put back by hand." />
      <TextInput label="Socket path" {...text('socket')} description="Where tailscaled listens. Default /var/run/tailscale/tailscaled.sock." />
      {error && !error.field?.startsWith('tailscale_') && <Alert color="red">{error.message}</Alert>}
      <Actions><Button type="submit" loading={saving}>Save Tailscale settings</Button></Actions>
    </Section>
  );
}

export function SettingsTailscale() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['tailscale'], queryFn: () => api<Tailscale>('/entities/tailscale') });
  const act = useMutation({
    mutationFn: ({ path }: { path: string; done: string }) => api(`/entities/tailscale/${path}`, { method: 'POST', body: '{}' }),
    onSuccess: (_r, v) => notifications.show({ color: 'green', message: v.done }),
    onError: (e: Error) => notifications.show({ color: 'red', message: e.message }),
    onSettled: () => client.invalidateQueries({ queryKey: ['tailscale'] }),
  });

  if (query.isLoading) return <Skeleton h={300} />;
  const ts = query.data;
  if (!ts) return <Alert color="red">{query.error?.message ?? 'Could not load Tailscale.'}</Alert>;
  return (
    <Stack>
      <SectionCard h="auto" title="Tailscale">
        <Stack gap="xs">
          <Text size="sm">State: {STATE_WORD[ts.state] || ts.state}{ts.reason ? `: ${ts.reason}` : ''}</Text>
          {ts.synced_at && <Text size="sm" title={when(ts.synced_at)}>Last sync: {ago(ts.synced_at)}</Text>}
          {ts.state === 'available' && <Text size="sm">Devices: {ts.counts.matched} matched, {ts.counts.suggested} suggested{ts.counts.ambiguous ? `, ${ts.counts.ambiguous} ambiguous` : ''}{ts.counts.pruned ? `, ${ts.counts.pruned} pruned last time` : ''}</Text>}
          <Actions><Button variant="default" loading={act.isPending} onClick={() => act.mutate({ path: 'sync', done: 'Synced' })}>Sync now</Button></Actions>
        </Stack>
      </SectionCard>
      <Form s={ts.settings} />
      {ts.suggestions.length > 0 && (
        <SectionCard h="auto" title={`On your tailnet, not in the registry (${ts.suggestions.length})`} description={<>Machines Tailscale knows that no device claims yet. Add makes a machine (a device) for it; Dismiss keeps it out for good.</>}>
          <Stack gap="xs">
            {ts.suggestions.map((p) => (
              <Group key={p.id} justify="space-between">
                <Text size="sm">{[p.hostname, p.os ? OS[p.os.toLowerCase()] || p.os : '', p.online ? 'online' : p.last_seen ? `last seen ${ago(p.last_seen)}` : ''].filter(Boolean).join(', ')}</Text>
                <Group gap="xs">
                  <Button size="compact-sm" disabled={act.isPending} onClick={() => act.mutate({ path: `suggestions/${p.id}/accept`, done: `Added ${p.hostname} as a device` })}>Add</Button>
                  <Button size="compact-sm" variant="default" disabled={act.isPending} onClick={() => act.mutate({ path: `suggestions/${p.id}/dismiss`, done: `Dismissed ${p.hostname}` })}>Dismiss</Button>
                </Group>
              </Group>
            ))}
          </Stack>
        </SectionCard>
      )}
    </Stack>
  );
}
