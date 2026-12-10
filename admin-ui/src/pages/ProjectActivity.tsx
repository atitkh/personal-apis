import { Alert, Badge, Code, Group, SegmentedControl, Skeleton, Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { EmptyState } from '../components/ui';
import { ago, when } from './SettingsBackups';

interface Entry {
  kind: 'record' | 'log' | 'commit' | 'task';
  at: string; actor: string; text: string;
  rev?: number; current?: boolean; type?: string; status?: string;
  sha?: string; short?: string; repo?: string;
  entry_id?: number; task_id?: number;
}
interface Feed { entries: Entry[]; counts: Record<string, number>; warnings?: string[] }

const KIND = {
  record: { label: 'Record', color: 'grape' },
  log: { label: 'Log', color: 'teal' },
  commit: { label: 'Commit', color: 'blue' },
  task: { label: 'Task', color: 'orange' },
} as const;
const FILTERS = [
  { value: 'all', label: 'All' }, { value: 'record', label: 'Record' }, { value: 'log', label: 'Log' },
  { value: 'commit', label: 'Commits' }, { value: 'task', label: 'Tasks' },
];

// Everything that happened to one project, newest first: record edits, the log, cached Gitea commits and agent task changes.
export function ProjectActivity({ slug }: { slug: string }) {
  const [filter, setFilter] = useState('all');
  const q = useQuery({ queryKey: ['projects', 'activity', slug], queryFn: () => api<Feed>(`/projects/${encodeURIComponent(slug)}/activity?limit=100`), staleTime: 15_000 });
  if (q.isLoading) return <Skeleton h={160} />;
  if (q.isError || !q.data) return <Alert color="red">Could not load the activity: {(q.error as Error | null)?.message}</Alert>;
  const shown = q.data.entries.filter((e) => filter === 'all' || e.kind === filter);
  const n = (k: string) => (k === 'all' ? q.data.entries.length : q.data.counts[k] ?? 0);
  return (
    <Stack gap="sm">
      <SegmentedControl size="xs" value={filter} onChange={setFilter} data={FILTERS.map((f) => ({ value: f.value, label: `${f.label} ${n(f.value)}` }))} />
      {q.data.warnings?.map((w) => <Alert key={w} color="yellow" p="xs">{w}</Alert>)}
      {shown.length === 0 ? <EmptyState h={120}>Nothing here yet.</EmptyState> : shown.map((e, i) => (
        <Stack key={`${e.kind}-${e.sha ?? e.rev ?? e.entry_id ?? e.task_id ?? i}-${e.at}`} gap={2} pb="xs" style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}>
          <Group gap="xs" wrap="nowrap">
            <Badge size="xs" variant="light" color={KIND[e.kind].color}>{KIND[e.kind].label}</Badge>
            {e.rev != null && <Badge size="xs" variant="outline" color="gray">rev {e.rev}{e.current ? ' (current)' : ''}</Badge>}
            {e.type && <Badge size="xs" variant="outline" color="gray">{e.type}</Badge>}
            {e.status && <Badge size="xs" variant="outline" color="gray">{e.status}</Badge>}
            <Text size="xs" c="dimmed" title={when(e.at)}>{e.actor} · {ago(e.at)}</Text>
          </Group>
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{e.text}</Text>
          {e.kind === 'commit' && (
            <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              <Code>{e.short}</Code> {e.repo}
            </Text>
          )}
        </Stack>
      ))}
    </Stack>
  );
}
