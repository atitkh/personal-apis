import { Alert, Badge, Button, Card, Code, Grid, Group, ScrollArea, Skeleton, Stack, Text, Title } from '@mantine/core';
import { IconFile, IconFileOff, IconFileText, IconFolder } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { EmptyState, SectionCard } from '../components/ui';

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
interface File {
  size: number;
  total_lines?: number | null;
  sha256: string;
  content: string | null;
  note?: string;
  truncated?: boolean;
}

const sizeWords = (n?: number | null) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function Viewer({ base, path }: { base: string; path: string }) {
  const file = useQuery({ queryKey: ['papers', 'file', base, path], queryFn: () => api<File>(`${base}/file?path=${encodeURIComponent(path)}`) });
  if (file.isLoading) return <Skeleton h={200} />;
  if (!file.data) return <Alert color="red" title="Could not read the file">{file.error?.message}</Alert>;
  const r = file.data;
  return (
    <Stack gap="xs" style={{ minWidth: 0 }}>
      <Title order={6} style={{ overflowWrap: 'anywhere' }}>{path}</Title>
      <Text size="xs" c="dimmed">{sizeWords(r.size)}{r.total_lines != null ? ` · ${r.total_lines} lines` : ''} · sha256 {r.sha256.slice(0, 12)}</Text>
      {r.content == null ? <Text size="sm" c="dimmed">{r.note}</Text> : <ScrollArea.Autosize mah={600}><Code block>{r.content}</Code></ScrollArea.Autosize>}
      {r.truncated && <Text size="xs" c="dimmed">{r.note || 'Cut: the file is longer.'}</Text>}
    </Stack>
  );
}

export function PaperFiles({ slug }: { slug: string }) {
  const base = `/papers/${encodeURIComponent(slug)}`;
  const [open, setOpen] = useState<string | null>(null);
  const tree = useQuery({ queryKey: ['papers', 'files', slug], queryFn: () => api<Tree>(`${base}/files`) });
  return (
    <SectionCard h="auto" title="Files" description="Read only here: agents change files through the paper_files tool."
      action={tree.data && <Badge variant="light" color="gray">{tree.data.count}</Badge>}>
      {tree.isLoading ? (
        <Skeleton h={120} />
      ) : !tree.data ? (
        <EmptyState icon={IconFileOff} h={120}>No files to show{tree.error ? `: ${tree.error.message}` : ''}</EmptyState>
      ) : (
        <Stack gap="sm">
          {tree.data.warnings?.map((w) => <Alert key={w} color="yellow">{w}</Alert>)}
          <Grid gutter="md">
            <Grid.Col span={{ base: 12, md: 4 }} style={{ minWidth: 0 }}>
              <Card padding="xs" shadow="none">
                <ScrollArea.Autosize mah={600}>
                  <Stack gap={2}>
                    {tree.data.files.map((f) => {
                      const parts = f.path.replace(/\/$/, '').split('/');
                      const name = parts[parts.length - 1];
                      const pl = (parts.length - 1) * 16;
                      return f.kind === 'dir' ? (
                        <Group key={f.path} gap={6} pl={pl + 8} py={4} wrap="nowrap">
                          <IconFolder size={14} />
                          <Text size="sm" fw={600}>{name}/</Text>
                        </Group>
                      ) : (
                        <Button key={f.path} ml={pl} size="compact-sm" justify="flex-start" color={open === f.path ? undefined : 'gray'}
                          variant={open === f.path ? 'light' : 'subtle'} aria-pressed={open === f.path} style={{ flexShrink: 0 }}
                          leftSection={f.kind === 'binary' ? <IconFile size={14} /> : <IconFileText size={14} />}
                          rightSection={<Text size="xs" c="dimmed">{sizeWords(f.size)}{f.kind === 'binary' ? ' · binary' : ''}</Text>}
                          onClick={() => setOpen(f.path)}>
                          {name}
                        </Button>
                      );
                    })}
                  </Stack>
                </ScrollArea.Autosize>
              </Card>
            </Grid.Col>
            <Grid.Col span={{ base: 12, md: 8 }} style={{ minWidth: 0 }}>
              <Card padding="sm" shadow="none" h="100%">
                {open ? <Viewer key={open} base={base} path={open} /> : <EmptyState icon={IconFileText}>Pick a file to read it.</EmptyState>}
              </Card>
            </Grid.Col>
          </Grid>
          {tree.data.truncated && <Text size="xs" c="dimmed">The list is cut: there are more files.</Text>}
        </Stack>
      )}
    </SectionCard>
  );
}
