import { Alert, Badge, Button, Card, Chip, Group, Skeleton, Stack, Switch, Text, ThemeIcon, Timeline } from '@mantine/core';
import { Fold } from '../components/Fold';
import { Icon, IconActivity, IconAlertTriangle, IconBook2, IconCalendarDue, IconDatabase, IconFolders, IconKey, IconLogin2, IconNotebook, IconPlane, IconRobot, IconSettings, IconToggleRight } from '@tabler/icons-react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Fragment } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';
import { ActivityEvent, NONE, sentence, TYPES } from './activityText';

const PAGE = 50;
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const failed = (e: ActivityEvent) => e.action === 'login_failed' || (e.action === 'mcp_call' && e.detail?.ok === false);

const LOOKS: [RegExp, Icon, string][] = [
  [/^login|^logout/, IconLogin2, 'blue'],
  [/^(key|oauth)_/, IconKey, 'yellow'],
  [/^mcp_/, IconRobot, 'violet'],
  [/^agent_task_/, IconRobot, 'lime'],
  [/^backup/, IconDatabase, 'teal'],
  [/^domain_/, IconToggleRight, 'orange'],
  [/^digest_/, IconNotebook, 'cyan'],
  [/^paper/, IconBook2, 'indigo'],
  [/^project/, IconFolders, 'grape'],
  [/^(flight|trip)/, IconPlane, 'blue'],
  [/^deadline/, IconCalendarDue, 'red'],
  [/^(setting|search|webhook)/, IconSettings, 'gray'],
];

function look(e: ActivityEvent) {
  if (failed(e) || /_failed$/.test(e.action)) return { icon: IconAlertTriangle, color: 'red' };
  const hit = LOOKS.find(([re]) => re.test(e.action));
  return hit ? { icon: hit[1], color: hit[2] } : { icon: IconActivity, color: 'gray' };
}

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
  const hideReads = params.get('hide_reads') === '1';
  const query = useInfiniteQuery({
    queryKey: ['activity', type, hideReads],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<{ events: ActivityEvent[]; more: boolean }>(`/activity?type=${type}&limit=${PAGE}${hideReads ? '&hide_reads=1' : ''}${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (last) => (last.more ? last.events[last.events.length - 1]?.id : undefined),
  });
  const events = query.data?.pages.flatMap((p) => p.events) ?? [];
  const label = TYPES.find(([id]) => id === type)?.[1].toLowerCase();

  return (
    <Stack>
      <PageHeader title="Activity" description="What happened on the hub, newest first: sign-ins, keys, domain switches, digest edits, backups and agent calls." />
      <Card padding="sm">
        <Fold label={type === 'all' ? 'Filter by type' : `Filter: ${TYPES.find(([id]) => id === type)?.[1] ?? type}`}>
        <Chip.Group value={type} onChange={(v) => setParams({ ...(v === 'all' ? {} : { type: v as string }), ...(hideReads ? { hide_reads: '1' } : {}) })}>
          <Group gap="xs" role="toolbar" aria-label="Filter events">{TYPES.map(([id, text]) => <Chip key={id} value={id} size="xs">{text}</Chip>)}</Group>
        </Chip.Group>
        </Fold>
        <Switch mt="xs" size="xs" label="Hide successful agent reads" checked={hideReads}
          onChange={(e) => setParams({ ...(type === 'all' ? {} : { type }), ...(e.currentTarget.checked ? { hide_reads: '1' } : {}) })} />
      </Card>
      {query.isLoading && <Skeleton h={300} />}
      {query.error && <Alert color="red">{query.error.message}</Alert>}
      {query.data && !events.length && <Card><EmptyState icon={IconActivity}>{type === 'all' ? 'Nothing has happened yet.' : NONE[type] || `No ${label} events yet.`}
        <Group justify="center" mt="xs">{type === 'all' ? <Button component={Link} to="/keys?new=1" variant="default" size="xs">Create a key</Button> : <Button variant="default" size="xs" onClick={() => setParams({})}>Show all events</Button>}</Group></EmptyState></Card>}
      {groups(events).map((g) => (
        <SectionCard key={g.day} h="auto" title={dayHeading(g.day)} action={<Badge variant="light" color="gray">{g.events.length}</Badge>}>
          <Timeline bulletSize={28} lineWidth={1}>
            {g.events.map((e) => {
              const { icon: EventIcon, color } = look(e);
              return (
                <Timeline.Item key={e.id} bullet={<ThemeIcon variant="light" color={color} size={28} radius="xl"><EventIcon size={16} stroke={1.7} /></ThemeIcon>}>
                  <Text size="sm" c={failed(e) ? 'red' : undefined} style={{ overflowWrap: 'anywhere' }}>
                    {failed(e) && 'Failed: '}
                    {sentence(e).map((part, i) => <Fragment key={i}>{part}</Fragment>)}
                  </Text>
                  <Text size="xs" c="dimmed"><time dateTime={e.at}>{time.format(new Date(e.at))}</time></Text>
                </Timeline.Item>
              );
            })}
          </Timeline>
        </SectionCard>
      ))}
      {query.hasNextPage && <Group justify="center"><Button variant="default" loading={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>Show older events</Button></Group>}
    </Stack>
  );
}
