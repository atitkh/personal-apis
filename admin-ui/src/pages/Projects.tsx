import { Alert, Anchor, Badge, Box, Button, Card, Center, Collapse, Group, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Table, Text, TextInput, ThemeIcon, Title, Tooltip } from '@mantine/core';
import {
  IconArchive, IconBulb, IconChevronDown, IconChevronRight, IconFolders, IconGitBranch, IconLock, IconMapPin, IconPlayerPause, IconPlayerPlay, IconRocket, IconSearch,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState, ComponentProps } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { EmptyState, PageHeader, SectionCard, StatCard } from '../components/ui';
import { BoardMenu } from './ProjectTools';
import { QuickAdd } from './QuickAdd';

interface Project {
  slug: string;
  title: string;
  summary?: string | null;
  next_step?: string | null;
  status: string;
  published?: number | boolean;
  categories?: string[];
  tech?: string[];
  repo_count?: number;
  unlinked_hosts?: number;
  location_count?: number;
  na?: string[] | null;
  last_touched_at?: string | null;
  last_log_at?: string | null;
  updated_at: string;
}
interface Category {
  name: string;
}

export const STATUSES: [string, string, string][] = [
  ['active', 'Active', 'green'],
  ['paused', 'Paused', 'yellow'],
  ['idea', 'Idea', 'blue'],
  ['shipped', 'Shipped', 'teal'],
  ['archived', 'Archived', 'gray'],
];
const VIS: [string, string][] = [['published', 'Published'], ['private', 'Private']];
const ACT: [string, string][] = [['recent', 'Has commits'], ['stale', 'Stale 21+ days'], ['needs', 'Needs details'], ['unlinked', 'Unlinked machines']];
const SORTS: [string, string][] = [['activity', 'Last activity'], ['edited', 'Recently edited'], ['name', 'Name']];
const STALE_MS = 21 * 86400000;
const STATUS_ICONS = { active: IconPlayerPlay, paused: IconPlayerPause, idea: IconBulb, shipped: IconRocket, archived: IconArchive };

const ms = (t?: string | null) => (t ? Date.parse(t) || 0 : 0);
const stamp = (p: Project) => Math.max(ms(p.last_touched_at), ms(p.last_log_at), ms(p.updated_at));
const byTitle = (a: Project, b: Project) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
const naHas = (p: Project, k: string) => Array.isArray(p.na) && p.na.includes(k);
const isStale = (p: Project) => p.status === 'active' && !!p.last_touched_at && Date.now() - stamp(p) >= STALE_MS;
const needsDetails = (p: Project) => (!p.repo_count && !naHas(p, 'no_repo')) || (!p.location_count && !naHas(p, 'no_location'));

function sorter(sort: string): (a: Project, b: Project) => number {
  if (sort === 'name') return byTitle;
  if (sort === 'edited') return (a, b) => ms(b.updated_at) - ms(a.updated_at);
  return (a, b) => stamp(b) - stamp(a) || byTitle(a, b);
}

function ago(t: string): string {
  const d = Math.max(0, Date.now() - Date.parse(t));
  const days = Math.floor(d / 86400000);
  if (days >= 1) return days === 1 ? 'yesterday' : `${days} days ago`;
  const h = Math.floor(d / 3600000);
  if (h >= 1) return `${h} h ago`;
  const m = Math.floor(d / 60000);
  return m >= 1 ? `${m} min ago` : 'just now';
}

function missingOf(p: Project): string[] {
  const out: string[] = [];
  if (!p.repo_count && !naHas(p, 'no_repo')) out.push('repo');
  if (!p.location_count && !naHas(p, 'no_location')) out.push('location');
  return out;
}

// Last activity: the newest of the last commit (from Gitea), the last log note and the last edit, with the three listed on hover.
const SOURCE = (p: Project) => {
  const t = stamp(p);
  return t === ms(p.last_touched_at) ? 'commit' : t === ms(p.last_log_at) ? 'log note' : 'edit';
};
const when3 = (t?: string | null) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'none');
const activityTitle = (p: Project) => `Last commit: ${when3(p.last_touched_at)}\nLast log note: ${when3(p.last_log_at)}\nLast edit: ${when3(p.updated_at)}`;
const touchedText = (p: Project) => `Active ${ago(new Date(stamp(p)).toISOString())} · ${SOURCE(p)}`;
const statusColor = (p: Project) => STATUSES.find(([k]) => k === p.status)?.[2] ?? 'gray';
const wantsNext = (p: Project) => p.status === 'active' || p.status === 'paused';

function Tags({ p, max }: { p: Project; max: number }) {
  const all = p.categories ?? [];
  if (!all.length) return null;
  return (
    <Group gap={4}>
      {all.slice(0, max).map((c) => <Badge key={c} size="xs" variant="light" color="gray">{c}</Badge>)}
      {all.length > max && <Text size="xs" c="dimmed">+{all.length - max}</Text>}
    </Group>
  );
}

function ProjectCard({ p }: { p: Project }) {
  const navigate = useNavigate();
  const missing = missingOf(p);
  const Icon = STATUS_ICONS[p.status as keyof typeof STATUS_ICONS] ?? IconFolders;
  const color = statusColor(p);
  const tech = (p.tech ?? []).slice(0, 4);
  return (
    <Card padding="md" className="project-card" style={{ '--accent': `var(--mantine-color-${color}-6)` }} onClick={() => navigate(`/projects/${p.slug}`)}>
      <Stack gap={10} h="100%">
        <Group wrap="nowrap" gap="sm" align="flex-start">
          <ThemeIcon variant="light" color={color} size={36} radius="md"><Icon size={19} stroke={1.7} /></ThemeIcon>
          <Box style={{ minWidth: 0, flex: 1 }}>
            <Anchor component={Link} to={`/projects/${p.slug}`} fw={600} c="inherit" lineClamp={1} onClick={(e) => e.stopPropagation()}>{p.title}</Anchor>
            <Group gap={6} wrap="nowrap">
              <Text size="xs" c={color} fw={500} tt="capitalize">{p.status}</Text>
              {!p.published && <Group gap={2} wrap="nowrap"><IconLock size={11} color="var(--mantine-color-dimmed)" /><Text size="xs" c="dimmed">Private</Text></Group>}
            </Group>
          </Box>
        </Group>
        {p.next_step ? (
          <Text size="sm" lineClamp={2}><Text span c="dimmed">Next: </Text>{p.next_step}</Text>
        ) : p.summary ? (
          <Text size="sm" c="dimmed" lineClamp={2}>{p.summary}</Text>
        ) : wantsNext(p) ? (
          <Text size="sm" c="orange">No next step yet</Text>
        ) : null}
        {tech.length > 0 && (
          <Group gap={4}>
            {tech.map((t) => <Badge key={t} size="xs" variant="light" tt="none">{t}</Badge>)}
            {(p.tech?.length ?? 0) > tech.length && <Text size="xs" c="dimmed">+{(p.tech?.length ?? 0) - tech.length}</Text>}
          </Group>
        )}
        <Tags p={p} max={3} />
        <Group gap="sm" justify="space-between" mt="auto" wrap="nowrap">
          <Text size="xs" c={isStale(p) ? 'orange' : 'dimmed'} title={activityTitle(p)} lineClamp={1}>{touchedText(p)}</Text>
          <Group gap={8} wrap="nowrap" style={{ flex: 'none' }}>
            {(p.repo_count ?? 0) > 0 && <Tooltip label={`${p.repo_count} repo${p.repo_count === 1 ? '' : 's'}`}><Group gap={2} wrap="nowrap"><IconGitBranch size={13} color="var(--mantine-color-dimmed)" /><Text size="xs" c="dimmed">{p.repo_count}</Text></Group></Tooltip>}
            {(p.location_count ?? 0) > 0 && <Tooltip label={`${p.location_count} location${p.location_count === 1 ? '' : 's'}`}><Group gap={2} wrap="nowrap"><IconMapPin size={13} color="var(--mantine-color-dimmed)" /><Text size="xs" c="dimmed">{p.location_count}</Text></Group></Tooltip>}
          </Group>
        </Group>
        {missing.length > 0 && <Badge size="sm" variant="dot" color="orange" tt="none">Needs {missing.join(', ')}</Badge>}
      </Stack>
    </Card>
  );
}

function ProjectTable({ items }: { items: Project[] }) {
  const navigate = useNavigate();
  return (
    <Card padding={0}>
      <Table.ScrollContainer minWidth={760}>
        <Table verticalSpacing="sm" horizontalSpacing="md">
          <Table.Thead>
            <Table.Tr>
              {['Project', 'Status', 'Next step', 'Tags', 'Last activity', 'Missing'].map((h) => <Table.Th key={h}>{h}</Table.Th>)}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {items.map((p) => (
              <Table.Tr key={p.slug} className="project-row" onClick={() => navigate(`/projects/${p.slug}`)}>
                <Table.Td>
                  <Anchor component={Link} to={`/projects/${p.slug}`} fw={600} size="sm" c="inherit" onClick={(e) => e.stopPropagation()}>{p.title}</Anchor>
                  {!p.published && <Text size="xs" c="dimmed">Private</Text>}
                </Table.Td>
                <Table.Td><Badge size="sm" variant="light" color={statusColor(p)}>{p.status}</Badge></Table.Td>
                <Table.Td maw={380}>
                  <Text size="sm" lineClamp={2} c={p.next_step ? undefined : wantsNext(p) ? 'orange' : 'dimmed'}>{p.next_step || (wantsNext(p) ? 'No next step yet' : '-')}</Text>
                </Table.Td>
                <Table.Td><Tags p={p} max={2} /></Table.Td>
                <Table.Td><Text size="xs" c={isStale(p) ? 'orange' : 'dimmed'} title={activityTitle(p)}>{touchedText(p)}</Text></Table.Td>
                <Table.Td><Text size="xs" c="orange">{missingOf(p).join(', ')}</Text></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Card>
  );
}

const CardGrid = ({ items }: { items: Project[] }) => (
  <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="sm">
    {items.map((p) => <ProjectCard key={p.slug} p={p} />)}
  </SimpleGrid>
);

// A long column shows its first few cards; the rest are one click away.
const COLUMN_SHOWN = 6;
function BoardColumn({ items }: { items: ComponentProps<typeof ProjectCard>['p'][] }) {
  const [all, setAll] = useState(false);
  return (
    <>
      {(all ? items : items.slice(0, COLUMN_SHOWN)).map((p) => <ProjectCard key={p.slug} p={p} />)}
      {items.length > COLUMN_SHOWN && <Button variant="subtle" color="gray" onClick={() => setAll(!all)} aria-expanded={all}>{all ? 'Show fewer' : `Show all ${items.length}`}</Button>}
    </>
  );
}

export function Projects() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const f = {
    status: STATUSES.some(([k]) => k === get('status')) ? get('status') : '',
    vis: VIS.some(([k]) => k === get('vis')) ? get('vis') : '',
    act: ACT.some(([k]) => k === get('act')) ? get('act') : '',
    cat: get('cat').slice(0, 40),
    sort: SORTS.some(([k]) => k === get('sort')) ? get('sort') : 'activity',
    q: get('q').trim().slice(0, 80),
  };
  const view = get('view') === 'table' ? 'table' : get('view') === 'cards' ? 'cards' : 'board';
  const [archivedOpen, setArchivedOpen] = useState(false);
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v && !(k === 'sort' && v === 'activity')) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const list = useQuery({ queryKey: ['projects', 'list'], queryFn: () => api<{ projects: Project[] }>('/projects?limit=200') });
  const cats = useQuery({ queryKey: ['projects', 'categories'], queryFn: () => api<{ categories: Category[] }>('/projects/categories') });
  const matched = useQuery({
    queryKey: ['projects', 'search', f.q],
    enabled: !!f.q,
    queryFn: () => api<{ projects: Project[] }>(`/projects?limit=200&q=${encodeURIComponent(f.q)}`),
  });

  if (list.isLoading) return <Stack><Skeleton h={36} /><Skeleton h={300} /></Stack>;
  if (list.isError) return <Alert color="red" title="Could not load projects">{(list.error as Error).message}</Alert>;

  const rows = list.data?.projects ?? [];
  const n = (pred: (p: Project) => boolean) => rows.filter(pred).length;
  const needle = f.q.toLowerCase();
  const slugs = matched.data ? new Set(matched.data.projects.map((p) => p.slug)) : null;
  const shown = rows
    .filter((p) =>
      (!f.status || p.status === f.status) &&
      (!f.vis || (f.vis === 'published') === !!p.published) &&
      (f.act !== 'recent' || p.last_touched_at) &&
      (f.act !== 'stale' || isStale(p)) &&
      (f.act !== 'needs' || needsDetails(p)) &&
      (f.act !== 'unlinked' || !!p.unlinked_hosts) &&
      (!f.cat || (p.categories ?? []).includes(f.cat)) &&
      (!needle || (slugs ? slugs.has(p.slug) : [p.title, p.slug, p.summary, (p.categories ?? []).join(' '), p.next_step].some((t) => t && String(t).toLowerCase().includes(needle)))),
    )
    .sort(sorter(f.sort));
  const counts = { recent: n((p) => !!p.last_touched_at), stale: n(isStale), needs: n(needsDetails), unlinked: n((p) => !!p.unlinked_hosts) };
  const catList = cats.data?.categories ?? [];
  const anyFilter = !!(f.status || f.vis || f.act || f.cat || f.q);
  const clear = () => set({ status: '', vis: '', act: '', cat: '', q: '' });
  // Archived sits apart, closed, unless it is what was asked for.
  const main = f.status ? shown : shown.filter((p) => p.status !== 'archived');
  const archived = f.status ? [] : shown.filter((p) => p.status === 'archived');
  const openArchived = archivedOpen || (!!f.q && !main.length);
  const columns = STATUSES.filter(([k]) => k !== 'archived');

  return (
    <Stack gap="md">
      <PageHeader title="Projects" description={<span aria-live="polite">{anyFilter ? `${shown.length} of ` : ''}{rows.length} projects</span>}
        actions={
          <Group gap="sm">
            <SegmentedControl aria-label="View" value={view} onChange={(v) => set({ view: v === 'board' ? '' : v })}
            data={[{ value: 'board', label: 'Board' }, { value: 'cards', label: 'Cards' }, { value: 'table', label: 'Table' }]} />
            <BoardMenu />
            <QuickAdd categories={catList.map((c) => c.name)} />
          </Group>
        } />
      <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }} spacing="sm">
        <StatCard label="All" value={rows.length} icon={IconFolders} active={!f.status} onClick={() => set({ status: '' })} />
        {STATUSES.map(([k, label, color]) => (
          <StatCard key={k} label={label} value={n((p) => p.status === k)} color={color} icon={STATUS_ICONS[k as keyof typeof STATUS_ICONS]}
            active={f.status === k} onClick={() => set({ status: f.status === k ? '' : k })} />
        ))}
      </SimpleGrid>
      <Card padding="sm">
        <Group gap="sm">
          <TextInput
            key={f.q}
            style={{ flex: '1 1 220px' }}
            leftSection={<IconSearch size={16} />}
            placeholder="Search projects"
            aria-label="Search projects"
            defaultValue={f.q}
            onKeyDown={(e) => { if (e.key === 'Enter') set({ q: e.currentTarget.value.trim() }); }}
            onBlur={(e) => { if (e.currentTarget.value.trim() !== f.q) set({ q: e.currentTarget.value.trim() }); }}
          />
          <Select aria-label="Visibility" w={{ base: '100%', xs: 170 }} value={f.vis} onChange={(v) => set({ vis: v ?? '' })} allowDeselect={false}
            data={[{ value: '', label: 'Any visibility' }, ...VIS.map(([k, l]) => ({ value: k, label: `${l}, ${n((p) => (k === 'published') === !!p.published)}` }))]} />
          <Select aria-label="State" w={{ base: '100%', xs: 190 }} value={f.act} onChange={(v) => set({ act: v ?? '' })} allowDeselect={false}
            data={[{ value: '', label: 'Any state' }, ...ACT.map(([k, l]) => ({ value: k, label: `${l}, ${counts[k as keyof typeof counts]}` }))]} />
          {catList.length > 0 && (
            <Select aria-label="Category" w={{ base: '100%', xs: 170 }} value={f.cat} onChange={(v) => set({ cat: v ?? '' })} allowDeselect={false}
              data={[{ value: '', label: 'Any category' }, ...catList.map((c) => ({ value: c.name, label: `${c.name}, ${n((p) => (p.categories ?? []).includes(c.name))}` }))]} />
          )}
          <Select aria-label="Sort" w={{ base: '100%', xs: 210 }} value={f.sort} onChange={(v) => set({ sort: v ?? 'activity' })} allowDeselect={false}
            data={SORTS.map(([k, l]) => ({ value: k, label: `Sort: ${l}` }))} />
          {anyFilter && <Button variant="subtle" size="compact-sm" onClick={clear}>Clear filters</Button>}
        </Group>
      </Card>
      {!rows.length ? (
        <Card><EmptyState icon={IconFolders}>No projects yet. Add the first one with the button above.</EmptyState></Card>
      ) : !shown.length ? (
        <Card>
          <EmptyState icon={IconSearch}>No project matches. Try other words or clear a filter.</EmptyState>
          {anyFilter && <Center><Button variant="light" onClick={clear}>Clear filters</Button></Center>}
        </Card>
      ) : !main.length ? null : view === 'table' ? (
        <ProjectTable items={main} />
      ) : f.status || view === 'cards' ? (
        <CardGrid items={main} />
      ) : (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
          {columns.map(([k, label, color]) => {
            const items = main.filter((p) => p.status === k);
            return (
              <Box key={k}>
                <Group gap="xs" mb="xs"><Title order={5}>{label}</Title><Badge size="sm" color={color} variant="light">{items.length}</Badge></Group>
                <Stack gap="xs">
                  {items.length ? <BoardColumn items={items} /> : (
                    <Card padding="sm" radius="md" shadow="none"><Text size="sm" c="dimmed" ta="center">Nothing here</Text></Card>
                  )}
                </Stack>
              </Box>
            );
          })}
        </SimpleGrid>
      )}
      {archived.length > 0 && (
        <SectionCard h="auto" title={`Archived (${archived.length})`}
          action={
            <Button variant="subtle" size="compact-sm" aria-expanded={openArchived} onClick={() => setArchivedOpen(!openArchived)}
              leftSection={openArchived ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}>
              {openArchived ? 'Hide' : 'Show'}
            </Button>
          }>
          <Collapse in={openArchived}>
            {view === 'table' ? <ProjectTable items={archived} /> : <CardGrid items={archived} />}
          </Collapse>
        </SectionCard>
      )}
    </Stack>
  );
}
