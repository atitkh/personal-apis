import { Alert, Badge, Box, Button, Card, Group, SegmentedControl, Select, Skeleton, Stack, Text, Textarea, Timeline, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useDirtyGuard } from '../components/dirty';

const TYPES = ['note', 'decision', 'shipped', 'blocker'];
const COLORS: Record<string, string> = { note: 'gray', decision: 'blue', shipped: 'teal', blocker: 'red' };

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
    queryFn: ({ pageParam }) => api<LogPage>(`${base}?limit=20${filter ? `&type=${filter}` : ''}${pageParam ? `&before=${pageParam}` : ''}`),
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
          <Timeline bulletSize={14} lineWidth={2} active={-1}>
            {entries.map((e) => (
              <Timeline.Item key={e.id} bullet={<Box w={8} h={8} bg={`${COLORS[e.type] ?? 'gray'}.6`} style={{ borderRadius: '50%' }} />}>
                <Group gap="xs">
                  <Badge size="xs" color={COLORS[e.type] ?? 'gray'} variant="light">{e.type}</Badge>
                  <Text size="xs" c="dimmed">{new Date(e.at).toLocaleString()} · {e.actor}</Text>
                </Group>
                <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{e.text}</Text>
              </Timeline.Item>
            ))}
          </Timeline>
        )}
        {log.hasNextPage && <Button variant="subtle" loading={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>Older entries</Button>}
      </Stack>
    </Card>
  );
}
