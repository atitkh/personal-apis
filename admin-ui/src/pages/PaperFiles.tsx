import { Alert, Button, Card, Code, ScrollArea, SimpleGrid, Skeleton, Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';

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
    <Card withBorder>
      <Stack gap="sm">
        <Title order={5}>Files{tree.data ? `, ${tree.data.count}` : ''}</Title>
        <Text size="xs" c="dimmed">Read only here: agents change files through the paper_files tool.</Text>
        {tree.isLoading ? (
          <Skeleton h={120} />
        ) : !tree.data ? (
          <Alert color="gray" title="No files to show">{tree.error?.message}</Alert>
        ) : (
          <>
            {tree.data.warnings?.map((w) => <Alert key={w} color="yellow">{w}</Alert>)}
            <SimpleGrid cols={{ base: 1, md: 2 }}>
              <ScrollArea.Autosize mah={600}>
                <Stack gap={2} align="flex-start">
                  {tree.data.files.map((f) => {
                    const parts = f.path.replace(/\/$/, '').split('/');
                    const name = parts[parts.length - 1];
                    const pl = (parts.length - 1) * 16;
                    return f.kind === 'dir' ? (
                      <Text key={f.path} size="sm" fw={600} pl={pl}>{name}/</Text>
                    ) : (
                      <Button key={f.path} ml={pl} size="compact-sm" variant={open === f.path ? 'light' : 'subtle'} onClick={() => setOpen(f.path)}>
                        {name} · {sizeWords(f.size)}{f.kind === 'binary' ? ' · binary' : ''}
                      </Button>
                    );
                  })}
                </Stack>
              </ScrollArea.Autosize>
              {open ? <Viewer key={open} base={base} path={open} /> : <Text size="sm" c="dimmed">Pick a file to read it.</Text>}
            </SimpleGrid>
            {tree.data.truncated && <Text size="xs" c="dimmed">The list is cut: there are more files.</Text>}
          </>
        )}
      </Stack>
    </Card>
  );
}
