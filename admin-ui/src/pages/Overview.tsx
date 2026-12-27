import { Alert, Anchor, Badge, Box, Button, Card, Grid, Group, Progress, Skeleton, Stack, Text, Title } from '@mantine/core';
import { BarChart } from '@mantine/charts';
import { useQuery } from '@tanstack/react-query';
import { IconBriefcase, IconCalendarDue, IconCircleCheck } from '@tabler/icons-react';
import { ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { EmptyState, SectionCard } from '../components/ui';
import { NAV } from '../shell/nav';

interface Leg { from: string; to: string; dep: string; arr: string; dep_date: string; done: boolean }
interface Trip {
  id: number; title: string; destination: string | null; phase: 'ongoing' | 'upcoming'; start_date: string | null; end_date: string | null;
  days_to_start: number | null; days_left: number | null; day: number | null; days: number | null; legs: Leg[];
}
interface Need { id: string; domain: string; severity: 'urgent' | 'attention' | 'info'; text: string; detail?: string; url?: string | null }
interface Due { id: number; title: string; kind: string; due_date: string; days_left: number; window: 'urgent' | 'attention' | 'later' }
interface Work { days: string[]; projects: { slug: string; title: string; n: number }[]; values: number[][]; total: number }
interface Agents { calls: { name: string; calls: number }[]; tasks: { open: number; claimed: number; done: number }; working: { id: number; title: string; by: string }[] }
interface Entry { id: number; at: string; type: 'shipped' | 'decision' | 'blocker'; text: string; slug: string; title: string }
// A part that could not be read is null; the rest still shows
interface Today { tz: string; home_tz: string; trip: Trip | null; needs: Need[] | null; due: Due[] | null; work: Work | null; agents: Agents | null; latest: Entry[] | null }
interface Health {
  backups: { count: number; newest: { modifiedAt: string } | null; error: string | null; enabled: boolean; everyHours: number };
  domains: { enabled: boolean }[];
  digests: { coverage: { present: number; total: number } };
}

const useLive = <T,>(key: string, path: string) => useQuery({ queryKey: [key], queryFn: () => api<T>(path), refetchInterval: 60_000, refetchOnWindowFocus: true });
const COLORS = ['brand.5', 'teal.6', 'orange.5', 'grape.5'];
const TYPE_COLOR = { shipped: 'teal.6', decision: 'orange.5', blocker: 'red.6' };
const TYPE_WORD = { shipped: 'Shipped', decision: 'Decided', blocker: 'Blocked' };

const date = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const pathOf = (domain: string) => NAV.find((n) => n.to === `/${domain.replace('_', '-')}`)?.to ?? '/activity';
const cityOf = (tz: string) => tz.split('/').pop()!.replace(/_/g, ' ');
const Missing = () => <Text size="sm" c="dimmed">Could not be read just now.</Text>;
const Dot = ({ color }: { color: string }) => <Box w={8} h={8} bg={color} style={{ borderRadius: 8, flexShrink: 0 }} />;

function Heading({ tz, home }: { tz?: string; home?: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 15_000); return () => clearInterval(t); }, []);
  const clock = (zone?: string) => now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: zone });
  return (
    <Box>
      <Title order={2} fz={26}>{now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: tz })}</Title>
      <Text c="dimmed" size="sm">{tz && home && tz !== home ? `${clock(tz)} in ${cityOf(tz)} · ${clock(home)} at home` : clock(tz)}</Text>
    </Box>
  );
}

function TripCard({ trip }: { trip: Trip }) {
  const on = trip.phase === 'ongoing' && trip.day && trip.days;
  const at = (day: number) => ((day - 0.5) / trip.days!) * 100;
  const dayOf = (d: string) => Math.round((Date.parse(d) - Date.parse(trip.start_date!)) / 86400000) + 1;
  const next = trip.legs.find((l) => !l.done);
  const count = on ? (trip.days_left ? `${plural(trip.days_left, 'day')} left` : 'Last day') : trip.days_to_start === 1 ? 'Tomorrow' : `In ${plural(trip.days_to_start ?? 0, 'day')}`;
  return (
    <Card component={Link} to="/trips" h="100%" style={{ color: 'inherit' }}>
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Box miw={0}>
          <Text size="xs" c="dimmed">{on ? 'Current trip' : 'Next trip'}</Text>
          <Text fz={22} fw={700} lh={1.3} truncate>{trip.title}</Text>
        </Box>
        <Box ta="right" style={{ flexShrink: 0 }}>
          <Text fz={22} fw={700} lh={1.3}>{count}</Text>
          {(on ? trip.end_date : trip.start_date) && <Text size="xs" c="dimmed">{on ? `until ${date(trip.end_date!)}` : date(trip.start_date!)}</Text>}
        </Box>
      </Group>
      {on && (
        <Box pos="relative" mt={34} mb="sm" h={16}>
          <Text size="xs" fw={600} pos="absolute" top={-22} style={{ left: `clamp(40px, ${at(trip.day!)}%, calc(100% - 40px))`, transform: 'translateX(-50%)', whiteSpace: 'nowrap' }}>Day {trip.day} of {trip.days}</Text>
          <Progress value={at(trip.day!)} size={6} pos="absolute" top={5} left={0} right={0} />
          {trip.legs.filter((l) => dayOf(l.dep_date) >= 1 && dayOf(l.dep_date) <= trip.days!).map((l) => (
            <Box key={l.dep} title={`${l.from} to ${l.to}, ${date(l.dep_date)}`} pos="absolute" top={2} w={12} h={12} bg={l.done ? 'brand.5' : 'var(--app-surface)'}
              style={{ left: `${at(dayOf(l.dep_date))}%`, transform: 'translateX(-50%)', borderRadius: 12, border: `2px solid var(--mantine-color-${l.done ? 'brand-5' : 'gray-6'})` }} />
          ))}
          <Box pos="absolute" top={0} w={16} h={16} bg="white" style={{ left: `${at(trip.day!)}%`, transform: 'translateX(-50%)', borderRadius: 16, border: '4px solid var(--mantine-color-brand-5)' }} />
        </Box>
      )}
      {next && <Text size="sm" c="dimmed" mt="sm">Next flight {date(next.dep_date)}, {next.from} to {next.to}</Text>}
    </Card>
  );
}

function Row({ children, first }: { children: ReactNode; first: boolean }) {
  return <Group wrap="nowrap" gap="sm" py={9} style={first ? undefined : { borderTop: '1px solid var(--app-border)' }}>{children}</Group>;
}

function Needs({ items }: { items: Need[] | null }) {
  return (
    <SectionCard title="Needs you" action={items?.length ? <Badge variant="light" color="yellow">{items.length}</Badge> : undefined}>
      {!items ? <Missing /> : !items.length ? <EmptyState h={90} icon={IconCircleCheck} color="teal">Nothing needs you.</EmptyState> : (
        <Box mah={230} style={{ overflowY: 'auto' }}>
          {items.map((i, n) => (
            <Row key={i.id} first={n === 0}>
              <Box style={{ flex: 1, minWidth: 0 }}>
                <Text size="sm" lineClamp={2}>{i.text}</Text>
                {(i.detail || i.severity === 'urgent') && <Text size="xs" c={i.severity === 'urgent' ? 'red' : 'dimmed'}>{i.detail ?? 'Urgent'}</Text>}
              </Box>
              {i.url ? <Button component="a" href={i.url} target="_blank" rel="noreferrer" size="compact-sm">Open</Button>
                : <Button component={Link} to={pathOf(i.domain)} size="compact-sm" variant="default">Open</Button>}
            </Row>
          ))}
        </Box>
      )}
    </SectionCard>
  );
}

function WorkedOn({ work }: { work: Work | null }) {
  const names = work ? [...work.projects.map((p) => p.title), 'Other'] : [];
  const other = work?.values.some((v) => v[work.projects.length] > 0);
  const series = names.filter((n) => n !== 'Other' || other).map((name, i) => ({ name, color: name === 'Other' ? 'gray.6' : COLORS[i] }));
  return (
    <SectionCard title="What you worked on" description="Project log entries, last 14 days" action={<Anchor component={Link} to="/projects" size="sm">Projects</Anchor>}>
      {!work ? <Missing /> : !work.total ? <EmptyState h={230} icon={IconBriefcase}>No log entries in the last 14 days.</EmptyState> : (
        <>
          <BarChart h={210} type="stacked" dataKey="day" series={series} tickLine="none" barProps={{ maxBarSize: 26 }} yAxisProps={{ allowDecimals: false, width: 30 }}
            data={work.days.map((d, i) => ({ day: i === work.days.length - 1 ? 'Today' : date(d), ...Object.fromEntries(names.map((n, k) => [n, work.values[i][k]])) }))} />
          <Group gap="md" mt="sm">
            {series.map((s) => <Group key={s.name} gap={6} wrap="nowrap"><Dot color={s.color} /><Text size="xs">{s.name}</Text></Group>)}
          </Group>
        </>
      )}
    </SectionCard>
  );
}

function DueNext({ items }: { items: Due[] | null }) {
  const left = (n: number) => (n < 0 ? `${plural(-n, 'day')} late` : n === 0 ? 'today' : n === 1 ? 'tomorrow' : `${n} days`);
  return (
    <SectionCard title="Due next" action={<Anchor component={Link} to="/deadlines" size="sm">All</Anchor>}>
      {!items ? <Missing /> : !items.length ? <EmptyState icon={IconCalendarDue}>No deadlines.</EmptyState> : items.map((d, i) => (
        <Row key={d.id} first={i === 0}>
          <Box style={{ flex: 1, minWidth: 0 }}>
            <Text size="sm" truncate title={d.title}>{d.title}</Text>
            <Text size="xs" c="dimmed">{d.kind[0].toUpperCase() + d.kind.slice(1)} · {date(d.due_date)}</Text>
          </Box>
          <Badge variant="light" tt="none" color={d.window === 'urgent' ? 'red' : d.window === 'attention' ? 'yellow' : 'gray'} style={{ flexShrink: 0 }}>{left(d.days_left)}</Badge>
        </Row>
      ))}
    </SectionCard>
  );
}

function AgentCard({ agents }: { agents: Agents | null }) {
  const most = Math.max(1, ...(agents?.calls.map((c) => c.calls) ?? []));
  return (
    <SectionCard title="Agents" description="Calls to the hub, last 24 hours" action={<Anchor component={Link} to="/activity?type=agents" size="sm">Activity</Anchor>}>
      {!agents ? <Missing /> : (
        <Stack gap="md">
          {!agents.calls.length && <Text size="sm" c="dimmed">No calls in the last 24 hours.</Text>}
          <Stack gap={10}>
            {agents.calls.map((c) => (
              <Group key={c.name} gap="sm" wrap="nowrap">
                <Text size="sm" w={112} truncate title={c.name}>{c.name}</Text>
                <Progress value={(c.calls / most) * 100} size={8} style={{ flex: 1 }} aria-label={`${c.name}: ${c.calls} calls`} />
                <Text size="sm" w={36} ta="right">{c.calls.toLocaleString()}</Text>
              </Group>
            ))}
          </Stack>
          <Box pt="sm" style={{ borderTop: '1px solid var(--app-border)' }}>
            {agents.working.map((t) => <Text key={t.id} size="sm" mb={6} lineClamp={2}><Text span fw={600}>{t.by}</Text> is on {t.title}</Text>)}
            <Group gap={6}>
              <Badge component={Link} to="/agent-tasks" variant="light" color={agents.tasks.open ? 'blue' : 'gray'} tt="none" style={{ cursor: 'pointer' }}>{agents.tasks.open} open</Badge>
              <Badge variant="light" color={agents.tasks.claimed ? 'teal' : 'gray'} tt="none">{agents.tasks.claimed} in progress</Badge>
              <Badge variant="light" color="gray" tt="none">{agents.tasks.done} done</Badge>
            </Group>
          </Box>
        </Stack>
      )}
    </SectionCard>
  );
}

function Latest({ items }: { items: Entry[] | null }) {
  return (
    <SectionCard title="Latest" description="What shipped, was decided or got stuck">
      {!items ? <Missing /> : !items.length ? <EmptyState>Nothing in the project logs yet.</EmptyState> : items.map((e, i) => (
        <Row key={e.id} first={i === 0}>
          <Dot color={TYPE_COLOR[e.type]} />
          <Box style={{ flex: 1, minWidth: 0 }}>
            <Text size="sm" lineClamp={2}>{e.text}</Text>
            <Text size="xs" c="dimmed"><Anchor component={Link} to={`/projects/${e.slug}`} inherit>{e.title}</Anchor> · {TYPE_WORD[e.type]} {new Date(e.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</Text>
          </Box>
        </Row>
      ))}
    </SectionCard>
  );
}

function HealthRow() {
  const q = useLive<Health>('overview', '/overview');
  if (!q.data) return q.isError ? <Alert color="red" title="Could not check the hub's health">{(q.error as Error).message}</Alert> : <Skeleton h={48} radius="lg" />;
  const { backups: b, domains, digests: { coverage: c } } = q.data;
  const late = b.newest && Date.now() - Date.parse(b.newest.modifiedAt) > Math.max(36, b.everyHours * 1.5) * 3600_000;
  const problem = b.error ? 'Backups are failing' : !b.enabled ? 'Backups are off' : !b.newest ? 'No backup yet' : late ? 'The last backup is old' : null;
  return (
    <Card py="sm">
      <Group justify="space-between" gap="sm">
        <Anchor component={Link} to="/settings" c="inherit" underline="never"><Group gap={8}><Dot color={problem ? (b.error ? 'red.6' : 'yellow.5') : 'teal.6'} /><Text size="sm" fw={500}>{problem ?? 'Hub is healthy'}</Text></Group></Anchor>
        {b.newest && <Text size="xs" c="dimmed">Last backup {new Date(b.newest.modifiedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, {b.count} kept</Text>}
        <Text size="xs" c="dimmed">{c.present} of {c.total} daily digests</Text>
        <Anchor component={Link} to="/agents?tab=access" size="xs" c="dimmed">{domains.filter((d) => d.enabled).length} of {domains.length} domains on</Anchor>
      </Group>
    </Card>
  );
}

export function Overview() {
  const q = useLive<Today>('today', '/today');
  const t = q.data;
  return (
    <Stack gap="md">
      <Heading tz={t?.tz} home={t?.home_tz} />
      {q.isError && !t && <Alert color="red" title="Could not load the overview">{(q.error as Error).message}</Alert>}
      {!t && !q.isError && <><Skeleton h={150} radius="lg" /><Skeleton h={340} radius="lg" /></>}
      {t && (
        <Grid gutter="md">
          {t.trip && <Grid.Col span={{ base: 12, md: 7, lg: 8 }}><TripCard trip={t.trip} /></Grid.Col>}
          <Grid.Col span={t.trip ? { base: 12, md: 5, lg: 4 } : 12}><Needs items={t.needs} /></Grid.Col>
          <Grid.Col span={{ base: 12, lg: 5 }}><WorkedOn work={t.work} /></Grid.Col>
          <Grid.Col span={{ base: 12, sm: 6, lg: 4 }}><DueNext items={t.due} /></Grid.Col>
          <Grid.Col span={{ base: 12, sm: 6, lg: 3 }}><AgentCard agents={t.agents} /></Grid.Col>
          <Grid.Col span={12}><Latest items={t.latest} /></Grid.Col>
        </Grid>
      )}
      <HealthRow />
    </Stack>
  );
}
