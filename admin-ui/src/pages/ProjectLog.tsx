import { Alert, Badge, Button, Card, Group, SegmentedControl, Select, Skeleton, Stack, Text, Textarea, ThemeIcon, Timeline, Title } from '@mantine/core';
import { Icon, IconAlertTriangle, IconCompass, IconNote, IconRocket } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useDirtyGuard } from '../components/dirty';

const TYPES = ['note', 'decision', 'shipped', 'blocker'];
// The log shows the newest few; the rest load on request.
const PAGE = 5;
const COLORS: Record<string, string> = { note: 'gray', decision: 'blue', shipped: 'teal', blocker: 'red' };
const ICONS: Record<string, Icon> = { note: IconNote, decision: IconCompass, shipped: IconRocket, blocker: IconAlertTriangle };
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
};

interface Entry {
  id: number;
  at: string;
  type: string;
  text: string;
  actor: string;
}
interface LogPage {
  total: number;
  entries: Entry[];
  next_before: number | null;
}

export function ProjectLog({ slug, domain = 'projects' }: { slug: string; domain?: 'projects' | 'papers' }) {
  const client = useQueryClient();
  const [filter, setFilter] = useState('');
  const [type, setType] = useState('note');
  const [text, setText] = useState('');
  useDirtyGuard(!!text.trim());
  const base = `/${domain}/${encodeURIComponent(slug)}/log`;

  const log = useInfiniteQuery({
    queryKey: [domain, 'log', slug, filter],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => api<LogPage>(`${base}?limit=${PAGE}${filter ? `&type=${filter}` : ''}${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (last) => last.next_before,
  });

  const add = useMutation({
    mutationFn: (body: { type: string; text: string }) => api(base, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      setText('');
      client.invalidateQueries({ queryKey: [domain] });
      notifications.show({ color: 'green', message: 'Added to the log' });
    },
    onError: (e: Error) => notifications.show({ color: 'red', title: 'Could not add to the log', message: e.message }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim()) add.mutate({ type, text: text.trim() });
  };
  const entries = log.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <Card withBorder>
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={5}>Log</Title>
          <SegmentedControl size="xs" value={filter} onChange={setFilter} data={[{ value: '', label: 'All' }, ...TYPES.map((t) => ({ value: t, label: t }))]} />
        </Group>
        <form onSubmit={submit}>
          <Stack gap="xs">
            <Textarea aria-label="Log entry" placeholder="What happened or was decided" autosize minRows={2} maxLength={5000} value={text} onChange={(e) => setText(e.currentTarget.value)} />
            <Group justify="flex-end">
              <Select aria-label="Entry type" allowDeselect={false} value={type} onChange={(v) => setType(v ?? 'note')} data={TYPES} />
              <Button type="submit" loading={add.isPending} disabled={!text.trim()}>Add note</Button>
            </Group>
          </Stack>
        </form>
        {log.isLoading ? (
          <Skeleton h={80} />
        ) : log.isError ? (
          <Alert color="red" title="Could not load the log">{log.error.message}</Alert>
        ) : !entries.length ? (
          <Text c="dimmed" size="sm">{filter ? `No ${filter} entries.` : 'Nothing in the log yet.'}</Text>
        ) : (
          <Timeline bulletSize={26} lineWidth={2} active={-1}>
            {entries.map((e) => {
              const Ico = ICONS[e.type] ?? IconNote;
              const c = COLORS[e.type] ?? 'gray';
              return (
                <Timeline.Item key={e.id} bullet={<ThemeIcon size={26} radius="xl" variant="light" color={c}><Ico size={14} /></ThemeIcon>}>
                  <Group gap="xs">
                    <Badge size="xs" color={c} variant="light">{e.type}</Badge>
                    <Text size="xs" c="dimmed" title={new Date(e.at).toLocaleString()}>{ago(e.at)} · {e.actor}</Text>
                  </Group>
                  <Text size="sm" mt={2} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{e.text}</Text>
                </Timeline.Item>
              );
            })}
          </Timeline>
        )}
        {log.hasNextPage && <Button variant="subtle" loading={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>Load older entries</Button>}
      </Stack>
    </Card>
  );
}
