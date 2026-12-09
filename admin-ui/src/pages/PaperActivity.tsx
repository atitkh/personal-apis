import { Alert, Badge, Code, Group, SegmentedControl, Skeleton, Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { EmptyState } from '../components/ui';
import { ago, when } from './SettingsBackups';

interface Entry {
  kind: 'files' | 'record' | 'log';
  at: string; actor: string; text: string;
  sha?: string; short?: string; areas?: string[]; file_count?: number; files?: string[];
  type?: string; rev?: number;
}
interface Feed { entries: Entry[]; counts: Record<string, number>; warnings?: string[] }

const KIND = { files: { label: 'Files', color: 'blue' }, record: { label: 'Record', color: 'grape' }, log: { label: 'Log', color: 'teal' } } as const;
const FILTERS = [
  { value: 'all', label: 'All' }, { value: 'files', label: 'Files' }, { value: 'record', label: 'Record' }, { value: 'log', label: 'Log' },
];

// Everything that happened to one paper, newest first: file commits (paper/ and context/), record edits and the log.
export function PaperActivity({ slug }: { slug: string }) {
  const [filter, setFilter] = useState('all');
  const q = useQuery({ queryKey: ['papers', 'activity', slug], queryFn: () => api<Feed>(`/papers/${encodeURIComponent(slug)}/activity?limit=100`), staleTime: 15_000 });
  if (q.isLoading) return <Skeleton h={160} />;
  if (q.isError || !q.data) return <Alert color="red">Could not load the activity: {(q.error as Error | null)?.message}</Alert>;
  const shown = q.data.entries.filter((e) => filter === 'all' || e.kind === filter);
  const n = (k: string) => (k === 'all' ? q.data.entries.length : q.data.counts[k] ?? 0);
  return (
    <Stack gap="sm">
      <SegmentedControl size="xs" value={filter} onChange={setFilter} data={FILTERS.map((f) => ({ value: f.value, label: `${f.label} ${n(f.value)}` }))} />
      {q.data.warnings?.map((w) => <Alert key={w} color="yellow" p="xs">{w}</Alert>)}
      {shown.length === 0 ? <EmptyState h={120}>Nothing here yet.</EmptyState> : shown.map((e, i) => (
        <Stack key={`${e.kind}-${e.sha ?? e.rev ?? i}-${e.at}`} gap={2} pb="xs" style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}>
          <Group gap="xs" wrap="nowrap">
            <Badge size="xs" variant="light" color={KIND[e.kind].color}>{KIND[e.kind].label}</Badge>
            {e.areas?.map((a) => <Badge key={a} size="xs" variant="outline" color="gray">{a}/</Badge>)}
            {e.type && <Badge size="xs" variant="outline" color="gray">{e.type}</Badge>}
            <Text size="xs" c="dimmed" title={when(e.at)}>{e.actor} · {ago(e.at)}</Text>
          </Group>
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{e.text}</Text>
          {e.kind === 'files' && (
            <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              <Code>{e.short}</Code> {e.file_count ? `${e.file_count} file${e.file_count === 1 ? '' : 's'}: ${e.files?.join(', ')}${(e.file_count ?? 0) > (e.files?.length ?? 0) ? ', …' : ''}` : 'no files'}
            </Text>
          )}
        </Stack>
      ))}
    </Stack>
  );
}
