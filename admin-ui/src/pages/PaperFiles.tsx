import { Alert, Badge, Button, Card, Code, Grid, Group, ScrollArea, SegmentedControl, Select, Skeleton, Stack, Switch, Text, Title, Tooltip } from '@mantine/core';
import { IconFile, IconFileOff, IconFileText, IconFolder } from '@tabler/icons-react';
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query';
import { ReactNode, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { EmptyState, SectionCard } from '../components/ui';
import { FileActions, NewFile } from './PaperFileActions';
import { ago } from './SettingsBackups';

interface Entry {
  path: string;
  kind: string;
  size?: number | null;
}
interface Tree {
  count: number;
  files: Entry[];
  truncated?: boolean;
  warnings?: string[];
}
interface Changed { path: string; status: 'added' | 'modified' | 'deleted'; binary: boolean; size: number; additions: number; deletions: number; last_author?: string | null; last_at?: string | null }
interface Changes { against: { kind: string; label: string; ref?: string }; files: Changed[]; truncated?: boolean }
interface DiffRes { path: string; status: string; diff?: string; binary?: boolean; size?: number; truncated?: boolean }
interface Commits { commits: { sha: string; short: string; author: string; at: string; subject: string }[] }
const LETTER = { added: 'A', modified: 'M', deleted: 'D' } as const;
const COLOR = { added: 'green', modified: 'blue', deleted: 'red' } as const;
interface File {
  size: number;
  total_lines?: number | null;
  sha256: string;
  content: string | null;
  note?: string;
  truncated?: boolean;
}

const sizeWords = (n?: number | null) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function DiffView({ base, path, cmp }: { base: string; path: string; cmp: string }) {
  const d = useQuery({ queryKey: ['papers', 'diff', base, cmp, path], staleTime: STALE, queryFn: () => api<DiffRes>(`${base}/diff?against=${encodeURIComponent(cmp)}&path=${encodeURIComponent(path)}`) });
  if (d.isLoading) return <Skeleton h={160} />;
  if (!d.data) return <Alert color="red" title="Could not load the diff">{d.error?.message}</Alert>;
  if (d.data.binary) return <Text size="sm" c="dimmed">binary file, {sizeWords(d.data.size)}</Text>;
  if (!d.data.diff?.trim()) return <Text size="sm" c="dimmed">No differences.</Text>;
  let a = 0, b = 0;
  const rows = d.data.diff.split('\n').map((l) => {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (m) { a = +m[1]; b = +m[2]; return { l, a: '', b: '', c: 'var(--mantine-color-blue-7)' }; }
    if (/^(diff |index |---|\+\+\+|new file|deleted file)/.test(l)) return null;
    if (l.startsWith('+')) return { l, a: '', b: String(b++), c: 'var(--mantine-color-green-7)' };
    if (l.startsWith('-')) return { l, a: String(a++), b: '', c: 'var(--mantine-color-red-7)' };
    if (l.startsWith('\\')) return { l, a: '', b: '', c: undefined };
    return { l, a: String(a++), b: String(b++), c: undefined };
  }).filter((r): r is { l: string; a: string; b: string; c: string | undefined } => r !== null);
  return (
    <Stack gap={4}>
      {d.data.truncated && <Alert color="yellow">The diff is cut: it is longer than shown.</Alert>}
      {/* A plain scrolling box, not ScrollArea: its inner table-width content stops long lines from wrapping, so the box grew sideways. */}
      <div style={{ maxHeight: 600, overflowY: 'auto', minWidth: 0 }}>
        <Code block style={{ fontSize: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {rows.map((r, i) => (
            <div key={i} style={{ color: r.c, display: 'flex', gap: 8, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              <span style={{ flex: 'none', width: 36, opacity: 0.5, textAlign: 'right' }}>{r.a}</span>
              <span style={{ flex: 'none', width: 36, opacity: 0.5, textAlign: 'right' }}>{r.b}</span>
              <span style={{ flex: 1, minWidth: 0 }}>{r.l || ' '}</span>
            </div>
          ))}
        </Code>
      </div>
    </Stack>
  );
}

function Viewer({ base, path, cmp, changed, actions }: { base: string; path: string; cmp: string | null; changed?: Changed; actions: ReactNode }) {
  const [mode, setMode] = useState<'diff' | 'text'>(changed ? 'diff' : 'text');
  const file = useQuery({ queryKey: ['papers', 'file', base, path], staleTime: STALE, queryFn: () => api<File>(`${base}/file?path=${encodeURIComponent(path)}`), enabled: mode === 'text' || changed?.status !== 'deleted' });
  const showDiff = mode === 'diff' && !!cmp && !!changed;
  if (showDiff) {
    return (
      <Stack gap="xs" style={{ minWidth: 0 }}>
        <Group justify="space-between"><Title order={6} style={{ overflowWrap: 'anywhere' }}>{path}</Title>
          <SegmentedControl size="xs" value={mode} onChange={(v) => setMode(v as 'diff' | 'text')} data={[{ label: 'Diff', value: 'diff' }, { label: 'Text', value: 'text' }]} /></Group>
        {actions}
        <DiffView base={base} path={path} cmp={cmp!} />
      </Stack>
    );
  }
  if (changed?.status === 'deleted') return <Stack gap="xs"><Title order={6}>{path}</Title>{actions}<Text size="sm" c="dimmed">Deleted in this comparison.</Text></Stack>;
  if (file.isLoading) return <Skeleton h={200} />;
  if (!file.data) return <Stack gap="xs">{actions}<Alert color="red" title="Could not read the file">{file.error?.message}</Alert></Stack>;
  const r = file.data;
  return (
    <Stack gap="xs" style={{ minWidth: 0 }}>
      <Group justify="space-between"><Title order={6} style={{ overflowWrap: 'anywhere' }}>{path}</Title>
        {changed && <SegmentedControl size="xs" value={mode} onChange={(v) => setMode(v as 'diff' | 'text')} data={[{ label: 'Diff', value: 'diff' }, { label: 'Text', value: 'text' }]} />}</Group>
      {actions}
      <Text size="xs" c="dimmed">{sizeWords(r.size)}{r.total_lines != null ? ` · ${r.total_lines} lines` : ''} · sha256 {r.sha256.slice(0, 12)}</Text>
      {r.content == null ? <Text size="sm" c="dimmed">{r.note}</Text> : <div style={{ maxHeight: 600, overflowY: 'auto', minWidth: 0 }}><Code block style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.content}</Code></div>}
      {r.truncated && <Text size="xs" c="dimmed">{r.note || 'Cut: the file is longer.'}</Text>}
    </Stack>
  );
}

const STALE = 30_000;
const FILE_QUERIES = ['changes', 'diff', 'file', 'commits', 'files', 'docs'];

export function PaperFiles({ slug, linked, auto }: { slug: string; linked?: boolean; auto?: boolean }) {
  const base = `/papers/${encodeURIComponent(slug)}`;
  const [open, setOpen] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const [onlyChanged, setOnlyChanged] = useState(false);
  const explicit = params.get('cmp');
  const client = useQueryClient();
  const fetching = useIsFetching({ predicate: (q) => q.queryKey[0] === 'papers' && FILE_QUERIES.includes(String(q.queryKey[1])) });
  const reload = () => client.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'papers' && FILE_QUERIES.includes(String(q.queryKey[1])) });
  const unpub = useQuery({ queryKey: ['papers', 'changes', slug, 'unpublished'], enabled: !!linked, retry: false, staleTime: STALE,
    queryFn: () => api<Changes>(`${base}/changes?against=unpublished`) });
  const noMirror = unpub.error instanceof ApiError && (unpub.error.data.code === 'no_mirror' || unpub.error.status === 400);
  const unpubOk = !!linked && !noMirror;
  const waiting = !explicit && unpubOk && unpub.isLoading;
  const cmp = explicit ?? (waiting ? null : unpubOk && unpub.data?.files.length ? 'unpublished' : 'last');
  const chg = useQuery({ queryKey: ['papers', 'changes', slug, cmp], enabled: !!cmp, retry: false,
    staleTime: STALE,
    queryFn: () => api<Changes>(`${base}/changes?against=${encodeURIComponent(cmp!)}`) });
  const commits = useQuery({ queryKey: ['papers', 'commits', slug], staleTime: STALE, queryFn: () => api<Commits>(`${base}/commits?limit=30`) });
  const changedMap = new Map((chg.data?.files ?? []).map((f) => [f.path, f]));
  const sum = chg.data?.files ?? [];
  const latest = [...sum].filter((f) => f.last_at).sort((x, y) => (y.last_at! > x.last_at! ? 1 : -1))[0];
  const options = [
    ...(unpubOk ? [{ value: 'unpublished', label: 'Not yet published to Overleaf' }] : []),
    { value: 'last', label: 'Last change' },
    ...(commits.data?.commits ?? []).map((c) => ({ value: `commit:${c.sha}`, label: `Since ${c.short} · ${c.author} · ${ago(c.at)} · ${c.subject}`.slice(0, 90) })),
  ];
  const tree = useQuery({ queryKey: ['papers', 'files', slug], staleTime: STALE, queryFn: () => api<Tree>(`${base}/files`) });
  const entry = tree.data?.files.find((f) => f.path === open);
  const gone = sum.filter((f) => f.status === 'deleted' && !tree.data?.files.some((t) => t.path === f.path));
  return (
    <SectionCard h="auto" title="Files" description="Changes under paper/ and context/ are saved as commits."
      action={tree.data && <Badge variant="light" color="gray">{tree.data.count}</Badge>}>
      {tree.isLoading ? (
        <Skeleton h={120} />
      ) : !tree.data ? (
        <EmptyState icon={IconFileOff} h={120}>No files to show{tree.error ? `: ${tree.error.message}` : ''}</EmptyState>
      ) : (
        <Stack gap="sm">
          <Group gap="sm" align="flex-end">
            <Select label="Compare" size="xs" w={{ base: '100%', sm: 420 }} allowDeselect={false} data={options} value={cmp ?? 'last'}
              onChange={(v) => { const n = new URLSearchParams(params); if (v) n.set('cmp', v); setParams(n, { replace: true }); }} />
            <Button size="xs" variant="default" loading={fetching > 0} onClick={reload}>Refresh</Button>
            <NewFile slug={slug} onCreated={setOpen} />
            <Switch size="sm" label="Changed only" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.currentTarget.checked)} />
          </Group>
          {chg.isLoading || waiting ? <Skeleton h={18} /> : chg.error ? <Alert color="yellow">Could not compare: {chg.error.message}</Alert> : (
            <Text size="sm" c="dimmed">{sum.length === 0 ? 'No files changed' : `${sum.length} file${sum.length === 1 ? '' : 's'} changed, +${sum.reduce((n, f) => n + f.additions, 0)} -${sum.reduce((n, f) => n + f.deletions, 0)}${latest ? `, last by ${latest.last_author ?? 'unknown'} ${ago(latest.last_at!)}` : ''}`}{chg.data?.truncated ? ' (list cut)' : ''}</Text>
          )}
          {tree.data.warnings?.map((w) => <Alert key={w} color="yellow">{w}</Alert>)}
          <Grid gutter="md">
            <Grid.Col span={{ base: 12, md: 4 }} style={{ minWidth: 0 }}>
              <Card padding="xs" shadow="none">
                <ScrollArea.Autosize mah={600}>
                  <Stack gap={2}>
                    {tree.data.files.filter((f) => !onlyChanged || (f.kind !== 'dir' ? changedMap.has(f.path) : [...changedMap.keys()].some((k) => k.startsWith(f.path)))).map((f) => {
                      const parts = f.path.replace(/\/$/, '').split('/');
                      const name = parts[parts.length - 1];
                      const pl = (parts.length - 1) * 16;
                      const ch = changedMap.get(f.path);
                      return f.kind === 'dir' ? (
                        <Group key={f.path} gap={6} pl={pl + 8} py={4} wrap="nowrap">
                          <IconFolder size={14} />
                          <Text size="sm" fw={600}>{name}/</Text>
                        </Group>
                      ) : (
                        <Button key={f.path} ml={pl} size="compact-sm" justify="flex-start" color={open === f.path ? undefined : 'gray'}
                          variant={open === f.path ? 'light' : 'subtle'} aria-pressed={open === f.path} style={{ flexShrink: 0 }}
                          leftSection={f.kind === 'binary' ? <IconFile size={14} /> : <IconFileText size={14} />}
                          rightSection={ch ? (
                            <Tooltip label={`${ch.last_author ?? 'unknown'}${ch.last_at ? ` · ${ago(ch.last_at)}` : ''}`}>
                              <Group gap={4} wrap="nowrap"><Badge size="xs" color={COLOR[ch.status]} variant="filled">{LETTER[ch.status]}</Badge>
                                <Text size="xs" c="green">+{ch.additions}</Text><Text size="xs" c="red">-{ch.deletions}</Text></Group>
                            </Tooltip>
                          ) : <Text size="xs" c="dimmed">{sizeWords(f.size)}{f.kind === 'binary' ? ' · binary' : ''}</Text>}
                          onClick={() => setOpen(f.path)}>
                          {name}
                        </Button>
                      );
                    })}
                  </Stack>
                </ScrollArea.Autosize>
                {gone.length > 0 && (
                  <Stack gap={2} mt="xs">
                    <Text size="xs" c="dimmed">Deleted in this comparison</Text>
                    {gone.map((f) => (
                      <Button key={f.path} size="compact-sm" justify="flex-start" variant={open === f.path ? 'light' : 'subtle'} color="red"
                        aria-pressed={open === f.path} onClick={() => setOpen(f.path)}>{f.path}</Button>
                    ))}
                  </Stack>
                )}
              </Card>
            </Grid.Col>
            <Grid.Col span={{ base: 12, md: 8 }} style={{ minWidth: 0 }}>
              <Card padding="sm" shadow="none" h="100%">
                {open ? <Viewer key={`${open}|${cmp}`} base={base} path={open} cmp={cmp} changed={changedMap.get(open)}
                  actions={<FileActions key={open} slug={slug} path={open} auto={auto} onMoved={setOpen} deleted={!entry}
                    binary={entry?.kind === 'binary'} />} /> : <EmptyState icon={IconFileText}>Pick a file to read it.</EmptyState>}
              </Card>
            </Grid.Col>
          </Grid>
          {tree.data.truncated && <Text size="xs" c="dimmed">The list is cut: there are more files.</Text>}
        </Stack>
      )}
    </SectionCard>
  );
}
