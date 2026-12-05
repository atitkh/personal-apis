import { Alert, Anchor, Badge, Box, Grid, Group, RingProgress, SimpleGrid, Skeleton, Stack, Text, ThemeIcon, Timeline, Tooltip } from '@mantine/core';
import { AreaChart, BarChart, DonutChart } from '@mantine/charts';
import { useQuery, UseQueryResult } from '@tanstack/react-query';
import {
  IconActivity, IconAlertTriangle, IconBook2, IconCircleCheck, IconDatabase, IconFolders, IconKey, IconRobot, IconSettings, IconShieldCheck,
} from '@tabler/icons-react';
import { AccessSummary } from '../components/channels';
import { Fragment, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { EmptyState, PageHeader, SectionCard, StatCard } from '../components/ui';
import { ActivityEvent, sentence } from './activityText';

interface DomainInfo { name: string; title: string; enabled: boolean; records: number | null; label?: string }
interface BackupFacts { count: number; newest: { modifiedAt: string } | null; error: string | null; enabled: boolean; everyHours: number }
interface OverviewData {
  backups: BackupFacts;
  domains: DomainInfo[];
  keys: { active: number; revoked: number; lastUsedAt: string | null };
  agents: { calls24h: number };
  digests: { enabled: boolean; coverage: { days: { day: string; present: boolean }[]; present: number; total: number } };
  portfolio: { entryCount: number; problems: number };
}
type Severity = 'urgent' | 'attention' | 'info';
interface BriefingItem { id: string; domain: string; severity: Severity; text: string }
interface Series { days: { day: string; calls: number; failed: number }[] }
interface ProjectStats { totals: { projects: number; by_status: Record<string, number>; published: number; stale: number } }

const REFRESH = 60_000;
const SEVERITY_COLOR: Record<Severity, string> = { urgent: 'red', attention: 'yellow', info: 'blue' };
const PALETTE = ['brand.5', 'teal.5', 'grape.5', 'orange.5', 'cyan.5', 'pink.5', 'lime.6', 'gray.5'];
const PROJECT_STATUSES: [string, string][] = [['active', 'Active'], ['paused', 'Paused'], ['idea', 'Idea'], ['shipped', 'Shipped'], ['archived', 'Archived']];

function useLive<T>(key: string, path: string) {
  return useQuery({ queryKey: [key], queryFn: () => api<T>(path), refetchInterval: REFRESH, refetchOnWindowFocus: true });
}

// Loading and error states shared by every panel.
function Loaded<T>({ q, what, h, children }: { q: UseQueryResult<T>; what: string; h: number; children: (data: T) => ReactNode }) {
  if (q.data) return <>{children(q.data)}</>;
  if (q.isError) return <Alert color="red" title={`Could not load ${what}`}>{(q.error as Error).message}</Alert>;
  return <Skeleton h={h} radius="md" />;
}

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

function backupStatus(b: BackupFacts): { text: string; color: string } {
  if (b.error) return { text: 'Failing', color: 'red' };
  if (!b.enabled) return { text: 'Off', color: 'yellow' };
  if (!b.newest) return { text: 'None yet', color: 'yellow' };
  const stale = Date.now() - Date.parse(b.newest.modifiedAt) > Math.max(36, b.everyHours * 1.5) * 3600_000;
  return stale ? { text: 'Stale', color: 'yellow' } : { text: 'Healthy', color: 'teal' };
}

function Legend({ rows }: { rows: { name: string; value: number; color: string }[] }) {
  return (
    <Stack gap={6} style={{ flex: 1, minWidth: 140 }}>
      {rows.map((r) => (
        <Group key={r.name} gap="xs" wrap="nowrap">
          <Box w={10} h={10} bg={r.color} style={{ borderRadius: 3, flexShrink: 0 }} />
          <Text size="sm" style={{ flex: 1 }} truncate>{r.name}</Text>
          <Text size="sm" fw={600}>{r.value.toLocaleString()}</Text>
        </Group>
      ))}
    </Stack>
  );
}

function Stats({ q, projects }: { q: UseQueryResult<OverviewData>; projects: UseQueryResult<ProjectStats> }) {
  if (q.isError && !q.data) return <Alert color="red" title="Could not load the overview">{(q.error as Error).message}</Alert>;
  const o = q.data;
  if (!o) return <SimpleGrid cols={{ base: 1, xs: 2, lg: 4 }}>{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} h={118} radius="lg" />)}</SimpleGrid>;
  const bk = backupStatus(o.backups);
  const records = o.domains.reduce((sum, d) => sum + (d.records ?? 0), 0);
  const t = projects.data?.totals;
  return (
    <SimpleGrid cols={{ base: 1, xs: 2, lg: 4 }}>
      <StatCard label="Records" value={records.toLocaleString()} detail={`across ${o.domains.filter((d) => d.records != null).length} domains`} icon={IconDatabase} />
      <StatCard label="Agent calls, 24 h" value={o.agents.calls24h.toLocaleString()} detail={`${o.keys.active} active keys, ${o.keys.revoked} revoked`} icon={IconRobot} color="grape" to="/activity?type=agents" />
      <StatCard label="Projects" value={t ? t.projects.toLocaleString() : '–'} detail={t ? `${t.by_status.active ?? 0} active, ${t.stale} stale` : projects.isError ? 'could not load' : 'loading'} icon={IconFolders} color="orange" to="/projects" />
      <StatCard label="Backups" value={bk.text} detail={`${o.backups.count} kept${o.backups.newest ? `, last ${ago(o.backups.newest.modifiedAt)}` : ''}`} icon={IconShieldCheck} color={bk.color} to="/settings" />
    </SimpleGrid>
  );
}

function Calls() {
  const q = useLive<Series>('series', '/series?days=14');
  return (
    <SectionCard title="Agent calls per day" description="Last 14 days">
      {/* Matches the height of the donut and its legend beside it. */}
      <Loaded q={q} what="the daily series" h={340}>
        {(s) => s.days.every((d) => d.calls === 0) ? <EmptyState h={340} icon={IconRobot}>No agent calls in the last 14 days.</EmptyState> : (
          <AreaChart
            h={340}
            data={s.days.map((d) => ({ day: shortDay(d.day), Succeeded: d.calls - d.failed, Failed: d.failed }))}
            dataKey="day"
            type="stacked"
            series={[{ name: 'Succeeded', color: 'brand.5' }, { name: 'Failed', color: 'red.5' }]}
            curveType="monotone"
            withDots={false}
            withLegend
            withGradient
          />
        )}
      </Loaded>
    </SectionCard>
  );
}

function Records({ q }: { q: UseQueryResult<OverviewData> }) {
  return (
    <SectionCard title="Records by domain" description="What the hub holds now">
      <Loaded q={q} what="the domains" h={260}>
        {(o) => {
          const sorted = o.domains.filter((d) => (d.records ?? 0) > 0).sort((a, b) => b.records! - a.records!);
          if (!sorted.length) return <EmptyState h={260}>No records yet.</EmptyState>;
          // The legend stays readable: the six largest, then everything else.
          const top = sorted.slice(0, 6).map((d) => ({ name: d.title, value: d.records! }));
          const rest = sorted.slice(6).reduce((sum, d) => sum + d.records!, 0);
          if (rest) top.push({ name: 'Other', value: rest });
          const rows = top.map((r, i) => ({ ...r, color: r.name === 'Other' ? 'gray.5' : PALETTE[i] }));
          return (
            <Group mih={260} gap="xl" justify="center">
              <DonutChart data={rows} size={180} thickness={24} paddingAngle={2} withTooltip tooltipDataSource="segment" chartLabel={rows.reduce((s, r) => s + r.value, 0).toLocaleString()} />
              <Legend rows={rows.map((r) => ({ ...r, color: `var(--mantine-color-${r.color.replace('.', '-')})` }))} />
            </Group>
          );
        }}
      </Loaded>
    </SectionCard>
  );
}

function ProjectStatus({ q }: { q: UseQueryResult<ProjectStats> }) {
  return (
    <SectionCard title="Projects by status" action={<Anchor component={Link} to="/projects" size="sm">All projects</Anchor>}>
      <Loaded q={q} what="project totals" h={220}>
        {(s) => s.totals.projects === 0 ? <EmptyState h={220} icon={IconFolders}>No projects yet.</EmptyState> : (
          <BarChart
            h={220}
            data={PROJECT_STATUSES.map(([key, label]) => ({ status: label, Projects: s.totals.by_status[key] ?? 0 }))}
            dataKey="status"
            series={[{ name: 'Projects', color: 'brand.5' }]}
            barProps={{ radius: [6, 6, 0, 0], maxBarSize: 44 }}
            yAxisProps={{ allowDecimals: false, width: 32 }}
            tickLine="none"
          />
        )}
      </Loaded>
    </SectionCard>
  );
}

function Coverage({ q }: { q: UseQueryResult<OverviewData> }) {
  return (
    <SectionCard title="Daily digests" description="Last 30 days">
      <Loaded q={q} what="digest coverage" h={220}>
        {({ digests: { coverage: c } }) => (
          <Stack align="center" gap="sm" mih={220} justify="center">
            <RingProgress
              size={140}
              thickness={13}
              roundCaps
              sections={[{ value: c.total ? (c.present / c.total) * 100 : 0, color: 'teal' }]}
              label={<Text ta="center" fw={700} fz="xl">{c.present}/{c.total}</Text>}
            />
            <Group gap={3} justify="center">
              {c.days.map((d) => (
                <Tooltip key={d.day} label={`${shortDay(d.day)}: ${d.present ? 'present' : 'missing'}`}>
                  <Box w={7} h={18} bg={d.present ? 'teal.6' : 'var(--app-border)'} style={{ borderRadius: 2 }} />
                </Tooltip>
              ))}
            </Group>
          </Stack>
        )}
      </Loaded>
    </SectionCard>
  );
}

const QUICK = [
  { to: '/projects', label: 'Projects', hint: 'Boards and logs', icon: IconFolders, color: 'orange' },
  { to: '/papers', label: 'Papers', hint: 'Deadlines and files', icon: IconBook2, color: 'grape' },
  { to: '/activity', label: 'Activity', hint: 'Full audit feed', icon: IconActivity, color: 'teal' },
  { to: '/settings', label: 'Settings', hint: 'Backups, search, hooks', icon: IconSettings, color: 'brand' },
];

function QuickLinks({ q }: { q: UseQueryResult<OverviewData> }) {
  const o = q.data;
  return (
    <SectionCard title="Quick links">
      <SimpleGrid cols={2} spacing="sm">
        {QUICK.map((l) => (
          <Link key={l.to} to={l.to} className="quick-link" style={{ textDecoration: 'none', color: 'inherit' }}>
            <ThemeIcon variant="light" color={l.color} mb={6}><l.icon size={17} /></ThemeIcon>
            <Text size="sm" fw={600}>{l.label}</Text>
            <Text size="xs" c="dimmed">{l.hint}</Text>
          </Link>
        ))}
      </SimpleGrid>
      {o && (
        <Group gap="xs" mt="md">
          <Badge variant="light" color="gray" leftSection={<IconKey size={11} />}>{o.keys.lastUsedAt ? `Key used ${ago(o.keys.lastUsedAt)}` : 'No key used yet'}</Badge>
          <Badge variant="light" color={o.portfolio.problems ? 'yellow' : 'gray'}>
            Portfolio {o.portfolio.entryCount}{o.portfolio.problems ? `, ${o.portfolio.problems} need a look` : ''}
          </Badge>
        </Group>
      )}
    </SectionCard>
  );
}

function Attention() {
  const q = useLive<{ attention: BriefingItem[] }>('briefing', '/briefing?days=14');
  return (
    <SectionCard title="Needs attention" action={q.data?.attention.length ? <Badge variant="light" color="yellow">{q.data.attention.length}</Badge> : undefined}>
      <Loaded q={q} what="attention items" h={200}>
        {({ attention }) => attention.length === 0 ? <EmptyState icon={IconCircleCheck} color="teal">Nothing needs you.</EmptyState> : (
          <Stack gap="sm">
            {attention.map((i) => (
              <Group key={i.id} gap="sm" wrap="nowrap" align="flex-start">
                <ThemeIcon variant="light" color={SEVERITY_COLOR[i.severity] ?? 'gray'} size={32}><IconAlertTriangle size={17} /></ThemeIcon>
                <Box style={{ flex: 1, minWidth: 0 }}>
                  <Text size="sm">{i.text}</Text>
                  <Text size="xs" c="dimmed">{i.severity} · {i.domain}</Text>
                </Box>
              </Group>
            ))}
          </Stack>
        )}
      </Loaded>
    </SectionCard>
  );
}

function Recent() {
  const q = useLive<{ events: ActivityEvent[] }>('activity-recent', '/activity?limit=8');
  return (
    <SectionCard title="Recent activity" action={<Anchor component={Link} to="/activity" size="sm">View all</Anchor>}>
      <Loaded q={q} what="activity" h={200}>
        {({ events }) => events.length === 0 ? <EmptyState icon={IconActivity}>No activity yet.</EmptyState> : (
          <Timeline bulletSize={14} lineWidth={2} active={events.length}>
            {events.map((e) => (
              <Timeline.Item key={e.id}>
                <Text size="sm" mt={-3} style={{ overflowWrap: 'anywhere' }}>{sentence(e).map((n, i) => <Fragment key={i}>{n}</Fragment>)}</Text>
                <Text size="xs" c="dimmed">{ago(e.at)}</Text>
              </Timeline.Item>
            ))}
          </Timeline>
        )}
      </Loaded>
    </SectionCard>
  );
}

export function Overview() {
  const overview = useLive<OverviewData>('overview', '/overview');
  const projects = useLive<ProjectStats>('overview-projects', '/projects/stats');
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <Stack gap="lg">
      <PageHeader title="Overview" description={today} />
      <AccessSummary />
      <Stats q={overview} projects={projects} />
      <Grid gutter="md">
        <Grid.Col span={{ base: 12, lg: 8 }}><Calls /></Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}><Records q={overview} /></Grid.Col>
        <Grid.Col span={{ base: 12, md: 6, lg: 4 }}><ProjectStatus q={projects} /></Grid.Col>
        <Grid.Col span={{ base: 12, md: 6, lg: 4 }}><Coverage q={overview} /></Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}><QuickLinks q={overview} /></Grid.Col>
        <Grid.Col span={{ base: 12, md: 6 }}><Attention /></Grid.Col>
        <Grid.Col span={{ base: 12, md: 6 }}><Recent /></Grid.Col>
      </Grid>
    </Stack>
  );
}
