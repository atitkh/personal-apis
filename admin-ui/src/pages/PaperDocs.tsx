import { Alert, Anchor, Badge, Button, Code, FileInput, Group, Image, ScrollArea, Skeleton, Stack, Table, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, ApiError } from '../api';
import { SectionCard } from '../components/ui';
import { FileActions } from './PaperFileActions';
import { ago } from './SettingsBackups';

interface Doc { path: string; size: number; kind: 'pdf' | 'image' | 'markdown' | 'text' | 'other'; added_at?: string; missing_from_index?: boolean; index_without_file?: string[] }
interface Uploaded { status: string; path: string; warnings?: string[] }

const MAX = 25 * 1024 * 1024;
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.gif,.webp,.md,.txt,.csv,.bib,.tex';
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(new Error('The file could not be read.'));
  r.readAsDataURL(file);
});

function Preview({ base, doc }: { base: string; doc: Doc }) {
  const binary = doc.kind === 'pdf' || doc.kind === 'image';
  const query = `path=${encodeURIComponent(doc.path)}`;
  const text = useQuery({ queryKey: ['papers', 'file', base, doc.path], staleTime: 30_000, enabled: !binary && doc.kind !== 'other',
    queryFn: () => api<{ content?: string; truncated?: boolean }>(`${base}/file?${query}`) });
  const raw = `/admin/api${base}/raw?${query}`;
  if (binary) {
    return (
      <Stack gap="xs">
        <Anchor size="sm" href={raw} target="_blank" rel="noreferrer">Open in a new tab</Anchor>
        {doc.kind === 'image' ? <Image src={raw} alt={doc.path} fit="contain" mah={600} />
          : <iframe src={raw} title={doc.path} style={{ width: '100%', height: 600, border: 0 }} />}
      </Stack>
    );
  }
  if (doc.kind === 'other') return <Text size="sm" c="dimmed">No preview for this file type.</Text>;
  if (text.isLoading) return <Skeleton h={80} />;
  if (text.error || typeof text.data?.content !== 'string') return <Alert color="yellow">Could not show the file{text.error ? `: ${text.error.message}` : ''}</Alert>;
  return (
    <Stack gap="xs">
      <ScrollArea.Autosize mah={600}>
        {doc.kind === 'markdown'
          ? <div style={{ overflowWrap: 'anywhere' }}><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{text.data.content}</ReactMarkdown></div>
          : <Code block style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text.data.content}</Code>}
      </ScrollArea.Autosize>
      {text.data.truncated && <Text size="xs" c="dimmed">The file is cut here.</Text>}
    </Stack>
  );
}

export function PaperDocs({ slug, auto }: { slug: string; auto?: boolean }) {
  const base = `/papers/${encodeURIComponent(slug)}`;
  const client = useQueryClient();
  const docs = useQuery({ queryKey: ['papers', 'docs', slug], staleTime: 30_000, queryFn: () => api<Doc[]>(`${base}/docs`) });
  const [file, setFile] = useState<File | null>(null);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const tooBig = !!file && file.size > MAX;
  const shown = docs.data?.find((d) => d.path === open);

  const missing = docs.data?.filter((d) => d.missing_from_index).length ?? 0;
  const stale = docs.data?.reduce((n, d) => n + (d.index_without_file?.length ?? 0), 0) ?? 0;

  const fixIndex = async () => {
    setBusy(true);
    try {
      await api(`${base}/docs/reconcile`, { method: 'POST', body: '{}' });
      await client.invalidateQueries({ queryKey: ['papers'] });
      notifications.show({ color: 'green', message: 'INDEX.md is in step' });
    } catch (err) {
      notifications.show({ color: 'red', title: 'Could not fix the index', message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const upload = async (e: FormEvent) => {
    e.preventDefault();
    if (!file || tooBig) return;
    setBusy(true);
    setWarnings([]);
    try {
      const data = await base64(file);
      const send = (overwrite: boolean) => api<Uploaded>(`${base}/docs`, { method: 'POST', body: JSON.stringify({ name: file.name, data, description: description.trim() || undefined, overwrite }) });
      let out: Uploaded;
      try {
        out = await send(false);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) throw err;
        if (!window.confirm(`${err.message}\n\nReplace the existing file?`)) return;
        out = await send(true);
      }
      setWarnings(out.warnings ?? []);
      setFile(null);
      setDescription('');
      await client.invalidateQueries({ queryKey: ['papers'] });
      notifications.show({ color: 'green', message: out.status === 'unchanged' ? 'That file is already there, unchanged' : `Saved ${out.path}` });
    } catch (err) {
      notifications.show({ color: 'red', title: 'Could not upload', message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionCard h="auto" title="Context documents" description="Goes into context/docs, never to Overleaf. It is pushed to your Git remote, so upload no participant data."
      action={docs.data && <Badge variant="light" color="gray">{docs.data.length}</Badge>}>
      <Stack gap="sm">
        <form onSubmit={upload}>
          <Group align="flex-start" gap="sm">
            <FileInput label="File" placeholder="Choose a file (25 MB at most)" accept={ACCEPT} clearable value={file} onChange={setFile}
              error={tooBig ? 'The file is over 25 MB.' : undefined} w={{ base: '100%', sm: 280 }} disabled={busy} />
            <TextInput label="Description (optional)" maxLength={300} value={description} onChange={(e) => setDescription(e.currentTarget.value)}
              style={{ flex: 1, minWidth: 200 }} disabled={busy} />
            <Button type="submit" mt={24} loading={busy} disabled={!file || tooBig}>Upload</Button>
          </Group>
        </form>
        {warnings.map((w) => <Alert key={w} color="yellow">{w}</Alert>)}
        {(missing > 0 || stale > 0) && (
          <Group gap="sm">
            <Text size="sm" c="yellow">INDEX.md is out of step: {missing} missing, {stale} stale</Text>
            <Button size="compact-sm" variant="light" color="yellow" onClick={fixIndex} loading={busy}>Fix index</Button>
          </Group>
        )}
        {docs.isLoading ? <Skeleton h={60} /> : docs.error ? <Alert color="yellow">Could not list the documents: {docs.error.message}</Alert>
          : !docs.data?.length ? <Text size="sm" c="dimmed">No documents yet.</Text> : (
            <Table.ScrollContainer minWidth={420}>
              <Table>
                <Table.Thead><Table.Tr><Table.Th>Name</Table.Th><Table.Th>Kind</Table.Th><Table.Th>Size</Table.Th><Table.Th>Added</Table.Th></Table.Tr></Table.Thead>
                <Table.Tbody>
                  {docs.data.map((d) => (
                    <Table.Tr key={d.path}>
                      <Table.Td>
                        <Anchor component="button" type="button" size="sm" aria-pressed={open === d.path} onClick={() => setOpen(open === d.path ? null : d.path)}>
                          {d.path.replace(/^context\/docs\//, '')}
                        </Anchor>
                      </Table.Td>
                      <Table.Td>{d.kind}</Table.Td>
                      <Table.Td>{size(d.size)}</Table.Td>
                      <Table.Td>{d.added_at ? ago(d.added_at) : ''}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        {shown && <FileActions key={`actions|${shown.path}`} slug={slug} path={shown.path} auto={auto} onMoved={setOpen}
          binary={shown.kind === 'pdf' || shown.kind === 'image' || shown.kind === 'other'} />}
        {shown && <Preview key={shown.path} base={base} doc={shown} />}
      </Stack>
    </SectionCard>
  );
}
