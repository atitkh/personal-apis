import { Alert, Button, Card, Group, Kbd, SegmentedControl, Skeleton, Stack, Table, Text, Title, useMantineColorScheme } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { bytes, everyWords } from './SettingsBackups';

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const span = (s: number) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
};

export function Appearance() {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  return (
    <Card withBorder>
      <Stack align="flex-start">
        <Title order={5}>Theme</Title>
        <Text size="sm" c="dimmed">System follows your device. The choice is kept in this browser.</Text>
        <SegmentedControl value={colorScheme} onChange={(v) => setColorScheme(v as 'auto' | 'light' | 'dark')}
          data={[{ value: 'auto', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
      </Stack>
    </Card>
  );
}

export function Account() {
  const session = useQuery({ queryKey: ['session'], queryFn: () => api<{ expiresAt?: string }>('/session') });
  const [leaving, setLeaving] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(t); }, []);
  const expires = session.data?.expiresAt;
  const left = expires ? (Date.parse(expires) - Date.now()) / 1000 : 0;
  const signOut = async () => {
    setLeaving(true);
    try { await api('/logout', { method: 'POST' }); } catch { /* already out */ }
    window.location.assign('/admin/');
  };
  return (
    <Card withBorder>
      <Stack align="flex-start">
        <Title order={5}>Session</Title>
        <Text size="sm" c="dimmed">
          {expires ? `Signed in until ${when(expires)} (${left > 0 ? `${span(left)} left` : 'ended'}). Sessions last 12 hours; signing in again starts a new one.` : 'Signed in.'}
        </Text>
        <Button variant="default" loading={leaving} onClick={signOut}>Sign out</Button>
      </Stack>
    </Card>
  );
}

export function Shortcuts() {
  return (
    <Card withBorder>
      <Stack align="flex-start">
        <Title order={5}>Keyboard shortcuts</Title>
        <Text size="sm" c="dimmed">
          This new app has no keyboard shortcuts of its own yet. The letter shortcuts (<Kbd>G</Kbd> then a letter, <Kbd>/</Kbd>, <Kbd>?</Kbd>) and the command palette work in the current admin.
        </Text>
        <Button component="a" href="/admin/#/settings/shortcuts" variant="default">See the list in the current admin</Button>
      </Stack>
    </Card>
  );
}

interface Overview {
  app: { name: string; version: string; uptimeSeconds: number; node: string; environment: string };
  database: { status: string; bytes: number; walBytes: number; migrations: number };
  backups: { count: number; newest?: { modifiedAt: string } | null };
}

export function About() {
  const overview = useQuery({ queryKey: ['overview'], queryFn: () => api<Overview>('/overview') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<{ status: { enabled: boolean; everyHours: number } }>('/settings') });
  if (overview.isLoading || settings.isLoading) return <Skeleton h={300} />;
  const o = overview.data;
  const status = settings.data?.status;
  if (!o || !status) return <Alert color="red">{overview.error?.message ?? settings.error?.message ?? 'Could not load.'}</Alert>;
  const copies = `${o.backups.count} ${o.backups.count === 1 ? 'copy' : 'copies'}`;
  const facts: [string, string][] = [
    ['Version', `${o.app.name} ${o.app.version}`],
    ['Running for', span(o.app.uptimeSeconds)],
    ['Runtime', `Node ${o.app.node.replace(/^v/, '')}, ${o.app.environment}`],
    ['Database', `${o.database.status === 'healthy' ? 'Healthy' : 'Not responding'}, ${bytes(o.database.bytes)}${o.database.walBytes ? ` plus ${bytes(o.database.walBytes)} of recent writes` : ''}`],
    ['Schema', `${o.database.migrations} ${o.database.migrations === 1 ? 'migration' : 'migrations'} applied`],
    ['Backups', `${o.backups.newest ? `${copies}, newest ${when(o.backups.newest.modifiedAt)}` : 'None yet'}${status.enabled ? ` (${everyWords(status.everyHours)})` : ' (automatic backups are off)'}`],
  ];
  return (
    <Card withBorder>
      <Stack>
        <Title order={5}>This hub</Title>
        <Group>
          <Table withRowBorders={false}>
            <Table.Tbody>{facts.map(([k, v]) => <Table.Tr key={k}><Table.Th w={130}>{k}</Table.Th><Table.Td>{v}</Table.Td></Table.Tr>)}</Table.Tbody>
          </Table>
        </Group>
      </Stack>
    </Card>
  );
}
