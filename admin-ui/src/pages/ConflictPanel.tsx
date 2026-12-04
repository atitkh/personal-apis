import { Alert, Badge, Button, Code, Group, SegmentedControl, Stack, Text, Textarea } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery } from '@tanstack/react-query';
import { diffLines } from 'diff';
import { useMemo, useState } from 'react';
import { api } from '../api';

interface FileDetail { path: string; overleaf: string; hub: string; binary: boolean; too_large: boolean; overleaf_missing: boolean; hub_missing: boolean }
interface Detail { branch: string; at: string; files: FileDetail[] }
type Choice = 'overleaf' | 'hub' | 'custom';

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Two columns, line by line: left is Overleaf now, right is the hub version. Removed lines show on the left, added on the right.
export function SideBySide({ a, b, left = 'Overleaf now', right = 'Hub version' }: { a: string; b: string; left?: string; right?: string }) {
  const rows = useMemo(() => {
    const out: { l: string | null; r: string | null; kind: 'same' | 'del' | 'add' | 'chg' }[] = [];
    const parts = diffLines(a, b);
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const lines = p.value.replace(/\n$/, '').split('\n');
      if (!p.added && !p.removed) lines.forEach((t) => out.push({ l: t, r: t, kind: 'same' }));
      else if (p.removed) {
        const nx = parts[i + 1];
        const adds = nx && nx.added ? nx.value.replace(/\n$/, '').split('\n') : [];
        if (nx && nx.added) i++;
        for (let k = 0; k < Math.max(lines.length, adds.length); k++) out.push({ l: lines[k] ?? null, r: adds[k] ?? null, kind: 'chg' });
      } else lines.forEach((t) => out.push({ l: null, r: t, kind: 'add' }));
    }
    return out;
  }, [a, b]);
  const bg = (on: boolean, c: string) => (on ? { background: c } : undefined);
  const cell = { fontFamily: 'monospace', fontSize: 12, whiteSpace: 'pre-wrap' as const, overflowWrap: 'anywhere' as const, padding: '0 6px', minHeight: 16 };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', maxHeight: 320, overflow: 'auto', border: '1px solid var(--mantine-color-default-border)' }}>
      <Text size="xs" fw={600} p={4}>{left}</Text>
      <Text size="xs" fw={600} p={4}>{right}</Text>
      {rows.map((r, i) => (
        <div key={i} style={{ display: 'contents' }}>
          <div style={{ ...cell, ...bg(r.kind !== 'same' && r.l !== null, 'rgba(250,82,82,.18)') }}>{r.l ?? ''}</div>
          <div style={{ ...cell, ...bg(r.kind !== 'same' && r.r !== null, 'rgba(64,192,87,.18)') }}>{r.r ?? ''}</div>
        </div>
      ))}
    </div>
  );
}

export function ConflictPanel({ base, branch, at, versions = 1, busy, onResolved, onDiscard }: {
  base: string; branch: string; at: string; versions?: number; busy: string | null; onResolved: () => void; onDiscard: () => void;
}) {
  const detail = useQuery({ queryKey: ['papers', 'conflict', base, branch], queryFn: () => api<Detail>(`${base}/conflicts/${b64(branch)}`) });
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const files = detail.data?.files ?? [];
  const ready = files.length > 0 && files.every((f) => choice[f.path]);
  const hubPicked = files.some((f) => choice[f.path] && choice[f.path] !== 'overleaf');

  const resolve = async () => {
    setSaving(true);
    try {
      const decisions = files.map((f) => ({ path: f.path, choice: choice[f.path], ...(choice[f.path] === 'custom' ? { text: custom[f.path] ?? f.overleaf } : {}) }));
      await api(`${base}/resolve`, { method: 'POST', body: JSON.stringify({ branch, decisions }) });
      notifications.show({ color: 'green', message: 'Conflict resolved' });
      onResolved();
    } catch (e) {
      notifications.show({ color: 'red', title: 'Could not resolve', message: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };
  const discard = () => { if (window.confirm('Discard the hub version of these files? Overleaf text is kept and the proposal branch is deleted.')) onDiscard(); };

  return (
    <Alert color="yellow" title={`Conflict · ${new Date(at).toLocaleString()}`}>
      <Stack gap="sm">
        <Code style={{ overflowWrap: 'anywhere' }}>{branch}</Code>
        {versions > 1 && <Text size="xs" c="dimmed">{versions} hub versions; the newest is shown and all are removed when you resolve or discard.</Text>}
        {detail.error && <Alert color="red">{detail.error.message}</Alert>}
        {files.map((f) => (
          <Stack key={f.path} gap={4}>
            <Group gap="xs"><Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>{f.path}</Text>{choice[f.path] && <Badge size="xs">{choice[f.path]}</Badge>}</Group>
            {f.binary || f.too_large
              ? <Text size="xs" c="dimmed">{f.binary ? 'Binary file' : 'File over 200 KB'}: no text preview. Choose which version to keep.</Text>
              : <SideBySide a={f.overleaf} b={f.hub} />}
            <SegmentedControl size="xs" value={choice[f.path] ?? ''} onChange={(v) => setChoice({ ...choice, [f.path]: v as Choice })}
              data={[{ value: 'overleaf', label: 'Keep Overleaf' }, { value: 'hub', label: 'Use hub version' },
                ...(f.binary || f.too_large ? [] : [{ value: 'custom', label: 'Edit' }])]} />
            {choice[f.path] === 'custom' && (
              <Textarea autosize minRows={4} maxRows={16} styles={{ input: { fontFamily: 'monospace', fontSize: 12 } }}
                value={custom[f.path] ?? f.overleaf} onChange={(e) => setCustom({ ...custom, [f.path]: e.currentTarget.value })} />
            )}
          </Stack>
        ))}
        {files.length > 0 && (
          <Text size="sm">{files.filter((f) => choice[f.path]).length} of {files.length} files decided
            {hubPicked ? '. Hub text you choose stays in the hub until you use the Publish to Overleaf button.' : '.'}</Text>
        )}
        <Group justify="space-between">
          <Button size="xs" variant="subtle" color="red" disabled={!!busy || saving} loading={busy === branch} onClick={discard}>Discard hub version</Button>
          <Button size="xs" disabled={!ready || !!busy} loading={saving} onClick={resolve}>Resolve</Button>
        </Group>
      </Stack>
    </Alert>
  );
}
