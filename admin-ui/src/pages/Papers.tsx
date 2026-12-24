import { useState } from 'react';
import { Alert, Anchor, Badge, Box, Button, Card, Center, Group, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Switch, Table, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconArchive, IconBulb, IconCircleCheck, IconFileText, IconGitBranch, IconPencil, IconRefresh, IconSearch, IconSend, IconTool, IconWorld,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { EmptyState, PageHeader, StatCard } from '../components/ui';
import { PublicationsLine } from './Publications';
import { NewPaper } from './NewPaper';

export const PAPER_STATUSES: [string, string, string][] = [
  ['idea', 'Idea', 'violet'],
  ['drafting', 'Drafting', 'green'],
  ['submitted', 'Submitted', 'blue'],
  ['revision', 'Revision', 'orange'],
  ['accepted', 'Accepted', 'teal'],
  ['published', 'Published', 'cyan'],
  ['archived', 'Archived', 'gray'],
];

interface Paper {
  slug: string;
  title: string;
  status: string;
  venue: string | null;
  deadline: string | null;
  days_left: number | null;
  next_step: string | null;
  tags: string[];
  co_authors: number;
  open_conflicts?: number;
  has_overleaf?: boolean;
  doi?: string | null;
  citation_count?: number | null;
  show_on_website?: boolean;
}
interface Repo {
  configured?: boolean;
  repo_present?: boolean;
  state?: string;
  dirty?: boolean;
  branch?: string | null;
  head?: string | null;
  last_fetch_at?: string | null;
}

const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

export function deadlineWords(p: { deadline: string | null; days_left: number | null }): string | null {
  if (!p.deadline) return null;
  if (p.days_left == null) return p.deadline;
  if (p.days_left < 0) return `Deadline passed ${days(-p.days_left)} ago`;
  return p.days_left === 0 ? 'Deadline today' : `Deadline in ${days(p.days_left)} (${p.deadline})`;
}

const STATUS_ICONS = { drafting: IconPencil, revision: IconTool, submitted: IconSend, idea: IconBulb, accepted: IconCircleCheck, published: IconWorld, archived: IconArchive };
const statusColor = (status: string) => PAPER_STATUSES.find(([k]) => k === status)?.[2] ?? 'gray';

// The countdown as a badge: red once passed, orange within 30 days, only while the paper is still being written.
export function DeadlineBadge({ p }: { p: { status: string; deadline: string | null; days_left: number | null } }) {
  if (!p.deadline) return null;
  const n = p.days_left;
  const open = ['idea', 'drafting', 'revision'].includes(p.status);
  const color = !open || n == null || n > 30 ? 'gray' : n < 0 ? 'red' : 'orange';
  const words = n == null ? p.deadline : n < 0 ? `Passed ${days(-n)} ago` : n === 0 ? 'Due today' : `${days(n)} left`;
  return <Badge size="sm" variant="light" color={color} tt="none" title={deadlineWords(p) ?? undefined}>{words}</Badge>;
}

// One chip for the Overleaf link: a conflict is the loud state, not being linked is normal and stays quiet.
function SyncChip({ p }: { p: { has_overleaf?: boolean; open_conflicts?: number } }) {
  const n = p.open_conflicts ?? 0;
  const [color, variant, text] = n > 0 ? ['red', 'filled', `Conflict${n > 1 ? ` ×${n}` : ''}`]
    : p.has_overleaf ? ['green', 'light', 'Overleaf · in sync'] : ['gray', 'outline', 'No Overleaf'];
  return <Badge size="sm" w="fit-content" variant={variant} color={color} tt="none">{text}</Badge>;
}

function RepoStatus({ r }: { r: Repo }) {
  if (!r.repo_present) {
    return <Text size="sm" c="dimmed">{r.configured ? 'The Papers-Hub clone is not on the volume yet.' : 'Not set up on this hub (no clone and no Gitea token).'}</Text>;
  }
  const [color, state] = r.state === 'needs_merge' ? ['red', 'The remote has diverged, needs a merge'] : r.dirty ? ['orange', 'Uncommitted changes in the clone'] : ['green', 'In sync'];
  return (
    <Group gap="sm">
      <Badge variant="light" color={color} tt="none">{state}</Badge>
      <Text size="sm" c="dimmed">{r.branch || 'no branch'}{r.head ? ` @ ${r.head}` : ''}</Text>
      {r.last_fetch_at && <Text size="sm" c="dimmed">Fetched {new Date(r.last_fetch_at).toLocaleString()}</Text>}
    </Group>
  );
}

function RepoLine() {
  const client = useQueryClient();
  const repo = useQuery({ queryKey: ['papers', 'repo'], queryFn: () => api<Repo>('/papers/repo') });
  const sync = useMutation({
    mutationFn: () => api<{ state: string; error?: string }>('/papers/repo/sync', { method: 'POST' }),
    onSuccess: (out) => notifications.show({ color: out.error ? 'red' : 'green', message: out.error || `Sync: ${out.state}` }),
    onError: (e: Error) => notifications.show({ color: 'red', title: 'Could not sync', message: e.message }),
    onSettled: () => client.invalidateQueries({ queryKey: ['papers', 'repo'] }),
  });
  return (
    <Card padding="sm">
      <Group gap="sm" justify="space-between">
        <Group gap="sm">
          <IconGitBranch size={18} />
          <Text size="sm" fw={600}>Files repo</Text>
          {repo.data ? <RepoStatus r={repo.data} /> : <Text size="sm" c="dimmed">{repo.isError ? repo.error.message : 'Checking…'}</Text>}
        </Group>
        <Button size="compact-sm" variant="default" leftSection={<IconRefresh size={14} />} loading={sync.isPending} onClick={() => sync.mutate()}>Sync</Button>
      </Group>
    </Card>
  );
}

function PaperCard({ p }: { p: Paper }) {
  const navigate = useNavigate();
  const to = `/papers/${encodeURIComponent(p.slug)}`;
  return (
    <Card padding="sm" radius="md" className="project-card" style={{ '--accent': `var(--mantine-color-${statusColor(p.status)}-6)` }}
      onClick={() => navigate(to)}>
      <Stack gap={8}>
        <Anchor component={Link} to={to} fw={600} c="inherit" onClick={(e) => e.stopPropagation()}>{p.title}</Anchor>
        {p.next_step && <Text size="sm" lineClamp={3}><Text span c="dimmed">Next: </Text>{p.next_step}</Text>}
        {(p.venue || p.deadline) && (
          <Group gap={6} justify="space-between">
            <Text size="xs" c="dimmed">{[p.venue, p.deadline].filter(Boolean).join(' · ')}</Text>
            <DeadlineBadge p={p} />
          </Group>
        )}
        <Group gap={6}><SyncChip p={p} />{p.show_on_website && <Badge size="sm" variant="light" color="cyan" tt="none">On the website</Badge>}</Group>
        {p.tags.length > 0 && <Group gap={4}>{p.tags.map((t) => <Badge key={t} size="xs" variant="light" color="gray">{t}</Badge>)}</Group>}
        {(p.co_authors > 0 || p.citation_count != null) && (
          <Text size="xs" c="dimmed">{[p.co_authors > 0 && `${p.co_authors} ${p.co_authors === 1 ? 'co-author' : 'co-authors'}`, p.citation_count != null && `${p.citation_count} ${p.citation_count === 1 ? 'citation' : 'citations'}`].filter(Boolean).join(' · ')}</Text>
        )}
      </Stack>
    </Card>
  );
}

function PaperTable({ items }: { items: Paper[] }) {
  const navigate = useNavigate();
  return (
    <Card padding={0}>
      <Table.ScrollContainer minWidth={760}>
        <Table verticalSpacing="sm" horizontalSpacing="md">
          <Table.Thead>
            <Table.Tr>{['Paper', 'Status', 'Venue', 'Deadline', 'Overleaf', 'Next step', 'Tags'].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {items.map((p) => {
              const to = `/papers/${encodeURIComponent(p.slug)}`;
              return (
                <Table.Tr key={p.slug} className="project-row" onClick={() => navigate(to)}>
                  <Table.Td>
                    <Anchor component={Link} to={to} fw={600} size="sm" c="inherit" onClick={(e) => e.stopPropagation()}>{p.title}</Anchor>
                    {p.co_authors > 0 && <Text size="xs" c="dimmed">{p.co_authors} {p.co_authors === 1 ? 'co-author' : 'co-authors'}</Text>}
                  </Table.Td>
                  <Table.Td><Badge size="sm" variant="light" color={statusColor(p.status)}>{p.status}</Badge></Table.Td>
                  <Table.Td><Text size="sm">{p.venue || '-'}</Text></Table.Td>
                  <Table.Td>
                    <Text size="xs" c="dimmed">{p.deadline || '-'}</Text>
                    <DeadlineBadge p={p} />
                  </Table.Td>
                  <Table.Td><SyncChip p={p} /></Table.Td>
                  <Table.Td maw={380}><Text size="sm" lineClamp={2}>{p.next_step || '-'}</Text></Table.Td>
                  <Table.Td><Text size="xs" c="dimmed">{p.tags.map((t) => `#${t}`).join(' ')}</Text></Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Card>
  );
}

export function Papers() {
  const [adding, setAdding] = useState(/[?&]new=1/.test(window.location.hash));
  const [params, setParams] = useSearchParams();
  const status = PAPER_STATUSES.some(([k]) => k === params.get('status')) ? params.get('status')! : '';
  const archived = params.get('archived') === '1' || status === 'archived';
  const view = params.get('view') === 'table' ? 'table' : 'board';
  const tag = params.get('tag') ?? '';
  const q = params.get('q') ?? '';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next);
  };
  const list = useQuery({ queryKey: ['papers', 'list'], queryFn: () => api<{ papers: Paper[] }>('/papers?limit=200') });

  if (list.isLoading) return <Stack><Skeleton h={36} /><Skeleton h={300} /></Stack>;
  if (!list.data) return <Alert color="red" title="Could not load papers">{list.error?.message}</Alert>;

  const rows = list.data.papers;
  const tags = [...new Set(rows.flatMap((p) => p.tags))].sort();
  const needle = q.toLowerCase();
  const shown = rows.filter((p) =>
    (archived || p.status !== 'archived') &&
    (!status || p.status === status) &&
    (!tag || p.tags.includes(tag)) &&
    (!needle || [p.title, p.slug, p.venue, p.next_step, ...p.tags].some((x) => x && x.toLowerCase().includes(needle))));
  const anyFilter = !!(status || tag || q);
  const columns = PAPER_STATUSES.filter(([k]) => k !== 'archived' || archived);
  const archivedCount = rows.filter((p) => p.status === 'archived').length;

  const clear = () => set({ status: '', tag: '', q: '' });

  return (
    <Stack gap="md">
      <PageHeader title="Papers" description={<span aria-live="polite">{anyFilter || shown.length !== rows.length ? `${shown.length} of ` : ''}{rows.length} {rows.length === 1 ? 'paper' : 'papers'}</span>}
        actions={
          <Group gap="sm">
            <SegmentedControl aria-label="View" value={view} onChange={(v) => set({ view: v === 'table' ? v : '' })}
              data={[{ value: 'board', label: 'Board' }, { value: 'table', label: 'Table' }]} />
            <Button onClick={() => setAdding(true)}>New paper</Button>
          </Group>
        } />
      {adding && <NewPaper onClose={() => setAdding(false)} />}
      <SimpleGrid cols={{ base: 2, sm: 4, xl: 8 }} spacing="sm">
        <StatCard label="All" value={rows.length} icon={IconFileText} active={!status} onClick={() => set({ status: '' })} />
        {PAPER_STATUSES.map(([k, label, color]) => (
          <StatCard key={k} label={label} value={rows.filter((p) => p.status === k).length} color={color} icon={STATUS_ICONS[k as keyof typeof STATUS_ICONS]}
            active={status === k} onClick={() => set({ status: status === k ? '' : k })} />
        ))}
      </SimpleGrid>
      <Card padding="sm">
        <Group gap="sm">
          <TextInput key={q} style={{ flex: '1 1 220px' }} leftSection={<IconSearch size={16} />} placeholder="Search papers" aria-label="Search papers" defaultValue={q}
            onKeyDown={(e) => { if (e.key === 'Enter') set({ q: e.currentTarget.value.trim() }); }}
            onBlur={(e) => { if (e.currentTarget.value.trim() !== q) set({ q: e.currentTarget.value.trim() }); }} />
          {tags.length > 0 && (
            <Select aria-label="Tag" w={{ base: '100%', xs: 190 }} allowDeselect={false} value={tag} onChange={(v) => set({ tag: v ?? '' })}
              data={[{ value: '', label: 'Any tag' }, ...tags.map((t) => ({ value: t, label: `#${t}` }))]} />
          )}
          <Switch size="sm" label={`Archived${archivedCount ? ` (${archivedCount})` : ''}`} checked={archived} disabled={status === 'archived'}
            onChange={(e) => set({ archived: e.currentTarget.checked ? '1' : '' })} />
          {anyFilter && <Button variant="subtle" size="compact-sm" onClick={clear}>Clear filters</Button>}
        </Group>
      </Card>
      <PublicationsLine papers={rows} />
      <RepoLine />
      {!rows.length ? (
        <Card><EmptyState icon={IconFileText} action={<Button size="xs" onClick={() => setAdding(true)}>New paper</Button>}>No papers yet</EmptyState></Card>
      ) : !shown.length ? (
        <Card>
          <EmptyState icon={IconSearch}>No paper matches. Try other words or clear a filter.</EmptyState>
          {anyFilter && <Center><Button variant="light" onClick={clear}>Clear filters</Button></Center>}
        </Card>
      ) : view === 'table' ? (
        <PaperTable items={shown} />
      ) : status ? (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="sm">
          {shown.map((p) => <PaperCard key={p.slug} p={p} />)}
        </SimpleGrid>
      ) : (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: columns.length }} spacing="md">
          {columns.map(([k, label, color]) => {
            const items = shown.filter((p) => p.status === k);
            return (
              <Box key={k}>
                <Group gap="xs" mb="xs"><Title order={5}>{label}</Title><Badge size="sm" color={color} variant="light">{items.length}</Badge></Group>
                <Stack gap="xs">
                  {items.length ? items.map((p) => <PaperCard key={p.slug} p={p} />) : (
                    <Card padding="sm" radius="md" shadow="none"><Text size="sm" c="dimmed" ta="center">Nothing here</Text></Card>
                  )}
                </Stack>
              </Box>
            );
          })}
        </SimpleGrid>
      )}
    </Stack>
  );
}
