import { Alert, Badge, Button, Checkbox, Code, Group, Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { api } from '../api';
import { Actions } from '../components/ui';

interface PFile { path: string; status: 'added' | 'modified' | 'deleted'; binary: boolean; size: number; truncated?: boolean }
interface Preview { state: 'ready' | 'nothing' | 'blocked' | 'conflicts' | 'error'; files: PFile[]; diff: string; base: string; head: string; deletions: number; error?: string }
interface Result { state: 'published' | 'stale' | 'rejected' | 'conflicts' | 'blocked' | 'nothing' | 'invalid' | 'error'; commit?: string; files?: unknown; summary?: string; error?: string }

const COLOR = { added: 'green', modified: 'blue', deleted: 'red' } as const;
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// Split a unified diff into per-file chunks on the "diff --git" header.
export function splitDiff(diff: string): { name: string; lines: string[] }[] {
  const out: { name: string; lines: string[] }[] = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git')) out.push({ name: line.replace(/^diff --git a\//, '').replace(/ b\/.*$/, ''), lines: [line] });
    else if (out.length) out[out.length - 1].lines.push(line);
  }
  return out;
}
const lineColor = (l: string) => l.startsWith('+') && !l.startsWith('+++') ? 'var(--mantine-color-green-7)'
  : l.startsWith('-') && !l.startsWith('---') ? 'var(--mantine-color-red-7)'
  : l.startsWith('@@') ? 'var(--mantine-color-blue-7)' : undefined;

function FileDiff({ name, lines }: { name: string; lines: string[] }) {
  return (
    <Stack gap={2}>
      <Text size="xs" fw={600}>{name}</Text>
      <Code block style={{ maxHeight: 260, overflow: 'auto', fontSize: 12 }}>
        {lines.map((l, i) => <div key={i} style={{ color: lineColor(l), whiteSpace: 'pre' }}>{l || ' '}</div>)}
      </Code>
    </Stack>
  );
}

export function PublishModal({ base, opened, onClose, onPublished }: { base: string; opened: boolean; onClose: () => void; onPublished: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState<'preview' | 'publish' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState(false);
  const [started, setStarted] = useState(false);

  const load = async () => {
    setBusy('preview'); setErr(null); setResult(null); setDel(false); setStarted(true);
    try { setPreview(await api<Preview>(`${base}/publish-preview`, { method: 'POST' })); }
    catch (e) { setPreview(null); setErr((e as Error).message); }
    finally { setBusy(null); }
  };
  if (opened && !started && !busy) void load();
  const close = () => { setStarted(false); setPreview(null); setResult(null); setErr(null); onClose(); };

  const publish = async () => {
    if (!preview) return;
    setBusy('publish'); setErr(null);
    try {
      const r = await api<Result>(`${base}/publish`, { method: 'POST', body: JSON.stringify({ approved_base: preview.base, approved_head: preview.head, allow_deletes: del }) });
      setResult(r);
      if (r.state === 'published') onPublished();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(null); }
  };

  const blockedText = preview?.state === 'nothing' ? 'There is nothing to publish: Overleaf already matches the hub.'
    : preview?.state === 'blocked' ? `Publishing is blocked${preview.error ? `: ${preview.error}` : '.'}`
    : preview?.state === 'conflicts' ? 'Resolve the conflicts first, then preview again.'
    : preview?.state === 'error' ? `The preview failed${preview.error ? `: ${preview.error}` : '.'}` : null;
  const resultText = result && ({
    published: `Published to Overleaf${result.commit ? ` (commit ${result.commit.slice(0, 8)})` : ''}.${result.summary ? ` ${result.summary}` : ''}`,
    stale: 'Overleaf or the hub changed since this preview. Preview again.',
    rejected: `Overleaf rejected the publish${result.error ? `: ${result.error}` : '.'}`,
    conflicts: 'Resolve the conflicts first, then preview again.',
    blocked: `Publishing is blocked${result.error ? `: ${result.error}` : '.'}`,
    nothing: 'There is nothing to publish.',
    invalid: `The request was not valid${result.error ? `: ${result.error}` : '.'}`,
    error: `Publishing failed${result.error ? `: ${result.error}` : '.'}`,
  } as const)[result.state];
  const ready = preview?.state === 'ready' && !result;
  const needDel = (preview?.deletions ?? 0) > 0;

  return (
    <Modal opened={opened} onClose={close} title="Publish to Overleaf" size="xl">
      <Stack>
        {busy === 'preview' && <Text size="sm" c="dimmed">Preparing preview…</Text>}
        {err && <Alert color="red">{err}</Alert>}
        {blockedText && !result && <Alert color={preview?.state === 'nothing' ? 'gray' : preview?.state === 'error' ? 'red' : 'yellow'}>{blockedText}</Alert>}
        {resultText && <Alert color={result!.state === 'published' ? 'green' : result!.state === 'stale' ? 'yellow' : 'red'}>{resultText}</Alert>}
        {ready && preview && (
          <>
            <Alert color="orange" title="Live Overleaf project">This writes to the live Overleaf project; co-authors will see these changes immediately.</Alert>
            <Stack gap={4}>
              {preview.files.map((f) => (
                <Group key={f.path} gap="xs">
                  <Badge color={COLOR[f.status]} variant="light">{f.status}</Badge>
                  <Text size="sm">{f.path}</Text>
                  <Text size="xs" c="dimmed">{f.binary ? 'binary, ' : ''}{size(f.size)}{f.truncated ? ', diff cut short' : ''}</Text>
                </Group>
              ))}
            </Stack>
            {needDel && (
              <Alert color="red" title={`${preview.deletions} ${preview.deletions === 1 ? 'file' : 'files'} would be deleted`}>
                <Checkbox checked={del} onChange={(e) => setDel(e.currentTarget.checked)} label={`Also delete ${preview.deletions} ${preview.deletions === 1 ? 'file' : 'files'} in Overleaf`} />
              </Alert>
            )}
            {splitDiff(preview.diff).map((d) => <FileDiff key={d.name} {...d} />)}
          </>
        )}
        <Actions>
          {(result?.state === 'stale' || result?.state === 'conflicts' || (preview && preview.state !== 'ready' && !result) || err) && result?.state !== 'published' &&
            <Button variant="default" loading={busy === 'preview'} disabled={!!busy} onClick={load}>Preview again</Button>}
          {ready && <Button color="orange" loading={busy === 'publish'} disabled={!!busy || (needDel && !del)} onClick={publish}>Publish</Button>}
          <Button variant="default" onClick={close}>{result?.state === 'published' ? 'Done' : 'Cancel'}</Button>
        </Actions>
      </Stack>
    </Modal>
  );
}
