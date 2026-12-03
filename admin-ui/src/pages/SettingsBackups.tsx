import { Alert, Badge, Button, Card, Code, CopyButton, Group, List, Skeleton, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

interface Copy { name: string; kind: string; modifiedAt: string; bytes: number }
interface BackupData {
  backups: Copy[];
  status: {
    enabled: boolean; dir: string | null; dirIsDefault: boolean; everyHours: number; keep: number; verifyAfter: boolean;
    newest: Copy | null; freeBytes: number | null; lastError: { message: string; at: string } | null;
  };
}
interface Report {
  file: string; ok: boolean; integrity: string | null; problems: string[];
  tables: { table: string; backup: number | null; live: number }[];
}

const KIND: Record<string, string> = { scheduled: 'Scheduled', 'pre-delete': 'Before a delete', 'pre-migration': 'Before a migration' };

export const everyWords = (n: number) => (n === 24 ? 'every 24 hours (daily)' : n === 168 ? 'every 168 hours (weekly)' : n === 1 ? 'every hour' : `every ${n} hours`);
export function bytes(n: number) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  const v = n / 1024 ** i;
  return `${i === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
export const when = (iso: string) => new Date(iso).toLocaleString();
export function ago(iso: string) {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  for (const [size, name] of [[86400, 'day'], [3600, 'hour'], [60, 'minute']] as const) {
    const n = Math.floor(s / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

function Restore({ example }: { example: string }) {
  const steps = [
    ['Stop the hub.', 'docker stop personal-hub'],
    ['Move the current database aside, with its two journal files, so nothing is lost.', 'mkdir -p data/replaced && mv data/hub.db data/hub.db-wal data/hub.db-shm data/replaced/ 2>/dev/null; ls data/replaced'],
    ['Copy the backup you want into place.', `cp ${example} data/hub.db`],
    ['Start the hub and check this page and the overview.', 'docker start personal-hub'],
  ];
  return (
    <Card withBorder>
      <Stack>
        <Title order={5}>Restoring a copy</Title>
        <Text size="sm" c="dimmed">There is no restore button on purpose: the live database must not change under a running hub. On the server, in the personal-apis folder:</Text>
        <List type="ordered" spacing="xs">
          {steps.map(([text, command]) => (
            <List.Item key={command}>
              <Text size="sm">{text}</Text>
              <Group gap="xs" wrap="nowrap">
                <Code>{command}</Code>
                <CopyButton value={command}>{({ copied, copy }) => <Button size="compact-xs" variant="default" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
              </Group>
            </List.Item>
          ))}
        </List>
        <Text size="sm" c="dimmed">Anything written after the copy was made (digest edits, new keys, the activity log) is not in it. Keys created since then stop working.</Text>
      </Stack>
    </Card>
  );
}

export function Backups() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['backups'], queryFn: () => api<BackupData>('/backups') });
  const run = useMutation({
    mutationFn: () => api<{ created: boolean }>('/backups', { method: 'POST' }),
    onSuccess: (r) => notifications.show({ color: 'green', message: r.created === false ? "Backup finished. Today's copy was already up to date." : 'Backup finished' }),
    onError: (e: Error) => notifications.show({ color: 'red', message: `${e.message} Check the container logs.` }),
    onSettled: () => client.invalidateQueries({ queryKey: ['backups'] }),
  });
  const verify = useMutation({ mutationFn: () => api<Report>('/backups/verify', { method: 'POST' }) });

  if (query.isLoading) return <Skeleton h={200} />;
  if (!query.data) return <Alert color="red">{query.error?.message ?? 'Could not load the backups.'}</Alert>;
  const { backups: list, status } = query.data;
  const newest = status.newest;
  const total = list.reduce((n, b) => n + b.bytes, 0);
  const staleMs = Math.max(36, status.everyHours * 1.5) * 3600 * 1000;
  const stale = status.enabled && (!newest || Date.now() - Date.parse(newest.modifiedAt) > staleMs);
  const report = verify.data;
  const folder = status.dirIsDefault ? 'data/backups' : status.dir;

  return (
    <Stack>
      <Card withBorder>
        <Stack gap="xs">
          <Group justify="space-between">
            <Title order={5}>Copies</Title>
            <Group>
              <Button variant="default" loading={verify.isPending} onClick={() => verify.mutate()}>Verify newest</Button>
              <Button loading={run.isPending} onClick={() => run.mutate()}>Back up now</Button>
            </Group>
          </Group>
          {status.lastError && <Alert color="red">Backups failing: {status.lastError.message} ({when(status.lastError.at)})</Alert>}
          <Alert color={status.lastError || stale ? 'yellow' : 'green'}>
            {newest ? `Newest scheduled copy ${ago(newest.modifiedAt)}. ${list.length} ${list.length === 1 ? 'file' : 'files'}, ${bytes(total)} in total.` : status.enabled ? 'No scheduled copy yet. The first one is made shortly after the service starts, or use Back up now.' : 'Automatic backups are off.'}
            {newest && stale ? ' That is later than the schedule expects; use Back up now and check the logs.' : ''}
          </Alert>
          <Text size="sm">Folder: <Code>{status.dir || 'none (in-memory database)'}</Code>{status.dirIsDefault ? ' (the default, next to the database)' : ''}</Text>
          <Text size="sm">Schedule: {status.enabled ? `${everyWords(status.everyHours)}, keep the newest ${status.keep}${status.verifyAfter ? ', each copy is checked' : ''}` : 'off'}</Text>
          <Text size="sm">Free space: {status.freeBytes == null ? 'unknown' : bytes(status.freeBytes)}</Text>
          {verify.error && <Alert color="red">{verify.error.message}</Alert>}
          {report && (
            <Alert color={report.ok ? 'green' : 'yellow'} title={report.ok ? `${report.file} is sound.` : `${report.file} has a problem.`}>
              <Text size="sm">Integrity check: {report.integrity || 'not run'}.</Text>
              {report.problems.map((p) => <Text size="sm" key={p}>{p}</Text>)}
              <Text size="sm" c="dimmed">Rows in the backup compared with the live database (a live table can be ahead: it kept changing after the copy).</Text>
              {report.tables.map((t) => <Text size="sm" key={t.table}>{t.table}: {t.backup == null ? 'missing' : t.backup} in the backup, {t.live} live</Text>)}
            </Alert>
          )}
          {list.length ? (
            <Table.ScrollContainer minWidth={560}>
              <Table>
                <Table.Thead><Table.Tr><Table.Th>File</Table.Th><Table.Th>Kind</Table.Th><Table.Th>Saved</Table.Th><Table.Th>Age</Table.Th><Table.Th ta="right">Size</Table.Th></Table.Tr></Table.Thead>
                <Table.Tbody>
                  {list.map((b) => (
                    <Table.Tr key={b.name}>
                      <Table.Td><Code>{b.name}</Code>{newest?.name === b.name && <Badge ml="xs" size="sm">Newest</Badge>}</Table.Td>
                      <Table.Td>{KIND[b.kind] || b.kind}</Table.Td>
                      <Table.Td>{when(b.modifiedAt)}</Table.Td>
                      <Table.Td>{ago(b.modifiedAt)}</Table.Td>
                      <Table.Td ta="right">{bytes(b.bytes)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          ) : <Text size="sm" c="dimmed">No copies yet.</Text>}
        </Stack>
      </Card>
      <Restore example={`${folder}/${newest ? newest.name : 'hub-2026-11-08.db'}`} />
    </Stack>
  );
}
