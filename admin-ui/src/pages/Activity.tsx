import { Alert, Button, Chip, Group, Skeleton, Stack, Text, Title } from '@mantine/core';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Fragment } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { ActivityEvent, NONE, sentence, TYPES } from './activityText';

const PAGE = 50;
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const failed = (e: ActivityEvent) => e.action === 'login_failed' || (e.action === 'mcp_call' && e.detail?.ok === false);

function dayHeading(day: string) {
  const now = new Date();
  const today = localDay(now);
  now.setDate(now.getDate() - 1);
  if (day === today) return 'Today';
  if (day === localDay(now)) return 'Yesterday';
  const opts: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' };
  if (day.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
  return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, opts);
}

function groups(events: ActivityEvent[]) {
  const out: { day: string; events: ActivityEvent[] }[] = [];
  for (const e of events) {
    const day = localDay(new Date(e.at));
    let g = out[out.length - 1];
    if (!g || g.day !== day) { g = { day, events: [] }; out.push(g); }
    g.events.push(e);
  }
  return out;
}

export function Activity() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('type') || 'all';
  const type = TYPES.some(([id]) => id === asked) ? asked : 'all';
  const query = useInfiniteQuery({
    queryKey: ['activity', type],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<{ events: ActivityEvent[]; more: boolean }>(`/activity?type=${type}&limit=${PAGE}${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (last) => (last.more ? last.events[last.events.length - 1]?.id : undefined),
  });
  const events = query.data?.pages.flatMap((p) => p.events) ?? [];
  const label = TYPES.find(([id]) => id === type)?.[1].toLowerCase();

  return (
    <Stack>
      <Text size="sm" c="dimmed">What happened on the hub, newest first: sign-ins, keys, domain switches, digest edits, backups and agent calls.</Text>
      <Chip.Group value={type} onChange={(v) => setParams(v === 'all' ? {} : { type: v as string })}>
        <Group gap="xs">{TYPES.map(([id, text]) => <Chip key={id} value={id} size="xs">{text}</Chip>)}</Group>
      </Chip.Group>
      {query.isLoading && <Skeleton h={300} />}
      {query.error && <Alert color="red">{query.error.message}</Alert>}
      {query.data && !events.length && <Text c="dimmed">{type === 'all' ? 'Nothing has happened yet.' : NONE[type] || `No ${label} events yet.`}</Text>}
      {groups(events).map((g) => (
        <Stack key={g.day} gap={6}>
          <Title order={5}>{dayHeading(g.day)} <Text span size="sm" c="dimmed">{g.events.length}</Text></Title>
          {g.events.map((e) => (
            <Group key={e.id} wrap="nowrap" align="flex-start" gap="sm">
              <Text size="sm" c="dimmed" w={72} style={{ flexShrink: 0 }}><time dateTime={e.at}>{time.format(new Date(e.at))}</time></Text>
              <Text size="sm" c={failed(e) ? 'red' : undefined} style={{ overflowWrap: 'anywhere' }}>
                {failed(e) && 'Failed: '}
                {sentence(e).map((part, i) => <Fragment key={i}>{part}</Fragment>)}
              </Text>
            </Group>
          ))}
        </Stack>
      ))}
      {query.hasNextPage && <Group><Button variant="default" loading={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>Show older events</Button></Group>}
    </Stack>
  );
}
