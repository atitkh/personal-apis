import { Alert, Anchor, Badge, Box, Button, Card, Group, Select, SimpleGrid, Skeleton, Stack, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';

export const PAPER_STATUSES: [string, string, string][] = [
  ['drafting', 'Drafting', 'green'],
  ['revision', 'Revision', 'orange'],
  ['submitted', 'Submitted', 'blue'],
  ['idea', 'Idea', 'violet'],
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

function repoWords(r: Repo): string {
  if (!r.repo_present) return r.configured ? 'Files: the Papers-Hub clone is not on the volume yet.' : 'Files: not set up on this hub (no clone and no Gitea token).';
  const state = r.state === 'needs_merge' ? 'the remote has diverged, needs a merge' : r.dirty ? 'uncommitted changes in the clone' : 'in sync';
  const fetched = r.last_fetch_at ? ` · fetched ${new Date(r.last_fetch_at).toLocaleString()}` : '';
  return `Files: ${state} · ${r.branch || 'no branch'}${r.head ? ` @ ${r.head}` : ''}${fetched}`;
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
    <Group gap="sm">
      <Text size="sm" c="dimmed">{repo.data ? repoWords(repo.data) : repo.isError ? `Files: ${repo.error.message}` : 'Files: checking…'}</Text>
      <Button size="compact-sm" variant="default" loading={sync.isPending} onClick={() => sync.mutate()}>Sync</Button>
    </Group>
  );
}

function PaperCard({ p }: { p: Paper }) {
  const soon = p.days_left != null && p.days_left <= 30 && ['idea', 'drafting', 'revision'].includes(p.status);
  const deadline = deadlineWords(p);
  return (
    <Card withBorder padding="sm">
      <Stack gap={4}>
        <Anchor component={Link} to={`/papers/${encodeURIComponent(p.slug)}`} fw={600} size="sm">{p.title}</Anchor>
        {p.next_step && <Text size="sm" lineClamp={3}>{p.next_step}</Text>}
        {p.venue && <Text size="xs" c="dimmed">{p.venue}</Text>}
        {deadline && <Text size="xs" c={soon ? 'orange' : 'dimmed'} fw={soon ? 600 : undefined}>{deadline}</Text>}
        {p.co_authors > 0 && <Text size="xs" c="dimmed">{p.co_authors} {p.co_authors === 1 ? 'co-author' : 'co-authors'}</Text>}
        {p.tags.length > 0 && <Text size="xs" c="dimmed">{p.tags.map((t) => `#${t}`).join(' ')}</Text>}
      </Stack>
    </Card>
  );
}

export function Papers() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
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
    (!status || p.status === status) &&
    (!tag || p.tags.includes(tag)) &&
    (!needle || [p.title, p.slug, p.venue, p.next_step, ...p.tags].some((x) => x && x.toLowerCase().includes(needle))));
  const anyFilter = !!(status || tag || q);
  const columns = PAPER_STATUSES.filter(([k]) => (status ? k === status : k !== 'archived' || shown.some((p) => p.status === k)));

  return (
    <Stack gap="md">
      <Group gap="xs">
        <Badge component="button" size="lg" color="gray" variant={status ? 'light' : 'filled'} style={{ cursor: 'pointer' }} onClick={() => set({ status: '' })}>All {rows.length}</Badge>
        {PAPER_STATUSES.map(([k, label, color]) => (
          <Badge key={k} component="button" size="lg" color={color} variant={status === k ? 'filled' : 'light'} style={{ cursor: 'pointer' }} onClick={() => set({ status: k })}>
            {label} {rows.filter((p) => p.status === k).length}
          </Badge>
        ))}
      </Group>
      <RepoLine />
      <Group gap="sm">
        <TextInput key={q} placeholder="Search papers" aria-label="Search papers" defaultValue={q}
          onKeyDown={(e) => { if (e.key === 'Enter') set({ q: e.currentTarget.value.trim() }); }}
          onBlur={(e) => { if (e.currentTarget.value.trim() !== q) set({ q: e.currentTarget.value.trim() }); }} />
        {tags.length > 0 && (
          <Select aria-label="Tag" allowDeselect={false} value={tag} onChange={(v) => set({ tag: v ?? '' })}
            data={[{ value: '', label: 'Any tag' }, ...tags.map((t) => ({ value: t, label: `#${t}` }))]} />
        )}
        {anyFilter && <Anchor component="button" size="sm" onClick={() => set({ status: '', tag: '', q: '' })}>Clear filters</Anchor>}
      </Group>
      <Text size="sm" c="dimmed" aria-live="polite">{anyFilter ? `${shown.length} of ` : ''}{rows.length} {rows.length === 1 ? 'paper' : 'papers'}</Text>
      {!rows.length ? (
        <Alert color="gray" title="No papers yet" />
      ) : !shown.length ? (
        <Alert color="gray" title="No paper matches">Try other words or clear a filter.</Alert>
      ) : (
        <SimpleGrid cols={{ base: 1, sm: Math.min(columns.length, 2), lg: Math.min(columns.length, 3), xl: columns.length }} spacing="md">
          {columns.map(([k, label, color]) => {
            const items = shown.filter((p) => p.status === k);
            return (
              <Box key={k}>
                <Group gap="xs" mb="xs"><Title order={5}>{label}</Title><Badge size="sm" color={color} variant="light">{items.length}</Badge></Group>
                <Stack gap="xs">{items.map((p) => <PaperCard key={p.slug} p={p} />)}</Stack>
              </Box>
            );
          })}
        </SimpleGrid>
      )}
    </Stack>
  );
}
