import { Alert, Button, Card, Drawer, Group, SegmentedControl, Skeleton, Stack, Text, Textarea, TextInput, UnstyledButton } from '@mantine/core';
import { IconNotebook, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Ask, ConfirmModal, DeleteModal, Doomed, History, Revision, toast, useAct } from '../components/records';
import { guard, useDirtyGuard } from '../components/dirty';
import { Linked } from '../components/notes';
import { EmptyState, PageHeader } from '../components/ui';

interface Digest { kind: string; period: string; rev: number; chars?: number; snippet?: string; body?: string; revisions?: number; history?: Revision[] }

function Editor({ body, onSave, onCancel }: { body: string; onSave: (body: string, note: string) => Promise<boolean>; onCancel: () => void }) {
  const [text, setText] = useState(body);
  const [note, setNote] = useState('');
  useDirtyGuard(text !== body);
  const esc = (e: React.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); guard(onCancel, 'Leave without saving?'); } };
  return (
    <Stack gap="sm" onKeyDown={esc}>
      <Textarea data-mantine-stop-propagation aria-label="Digest text" autosize minRows={12} maxRows={30} value={text} onChange={(e) => setText(e.currentTarget.value)} />
      <TextInput data-mantine-stop-propagation label="Why (optional)" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
      <Group justify="flex-end"><Button disabled={text === body} onClick={() => onSave(text, note)}>Save</Button></Group>
    </Stack>
  );
}

export function Digests() {
  const [params, setParams] = useSearchParams();
  const kind = params.get('kind') === 'weekly' ? 'weekly' : 'daily';
  const month = /^\d{4}-\d\d$/.test(params.get('month') ?? '') ? params.get('month')! : new Date().toLocaleDateString('sv-SE').slice(0, 7);
  const q = (params.get('q') ?? '').slice(0, 200);
  const open = /^[\dW-]+$/.test(params.get('period') ?? '') ? params.get('period')! : '';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [editing, setEditing] = useState(false);
  const [viewRev, setViewRev] = useState(0);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('digests');
  const query = q ? `q=${encodeURIComponent(q)}&kind=${kind}&limit=50` : kind === 'daily' ? `kind=daily&from=${month}-01&to=${month}-31&limit=62` : 'kind=weekly&limit=104';
  const list = useQuery({ queryKey: ['digests', 'list', query], queryFn: () => api<{ digests?: Digest[]; results?: Digest[] }>(`/digests?${query}`) });
  const base = `/digests/${kind}/${open}`;
  const item = useQuery({ queryKey: ['digests', 'item', kind, open, viewRev], queryFn: () => api<Digest>(`${base}${viewRev ? `?rev=${viewRev}` : ''}`), enabled: !!open });
  const rows = list.data?.results ?? list.data?.digests ?? [];
  const d = open && item.data?.period === open ? item.data : undefined;
  const close = () => { set({ period: '' }); setEditing(false); setViewRev(0); };
  const send = (method: string, path: string, body: object) => api(path, { method, body: JSON.stringify(body) });
  const destroy = async () => {
    try {
      await api(`${base}/delete-preview`);
      setDoomed({ path: base, title: `Delete the ${kind} digest ${open}?`, after: close, goes: ['The digest and all of its revisions'] });
    } catch (e) {
      toast(`Could not check what a delete would take. ${(e as Error).message}`, 'red');
    }
  };

  return (
    <Stack gap="md">
      <PageHeader title="Digests" description="Daily and weekly summaries." />
      <Card padding="sm">
        <Group gap="sm">
          <SegmentedControl data={[{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }]} value={kind} onChange={(v) => { close(); set({ kind: v, period: '' }); }} />
          {kind === 'daily' && !q && <TextInput type="month" aria-label="Month" value={month} onChange={(e) => set({ month: e.currentTarget.value })} />}
          <TextInput placeholder="Search digests" aria-label="Search digests" leftSection={<IconSearch size={16} />} value={q} onChange={(e) => set({ q: e.currentTarget.value })} style={{ flex: 1, minWidth: 200 }} />
        </Group>
      </Card>
      {list.error && <Alert color="red">{(list.error as Error).message}</Alert>}
      {list.isPending ? <Skeleton h={200} /> : !rows.length ? <Card><EmptyState icon={IconNotebook}>No digests here.</EmptyState></Card> : (
        <Stack gap="xs">
          {rows.map((r) => (
            <UnstyledButton key={r.period} onClick={() => { setViewRev(0); setEditing(false); set({ period: r.period }); }}>
              <Card padding="sm">
                <Text size="sm" fw={500}>{r.period}</Text>
                <Text size="xs" c="dimmed">{r.snippet ?? (r.chars ? `${Math.max(1, Math.round(r.chars / 6)).toLocaleString()} words` : '')}</Text>
              </Card>
            </UnstyledButton>
          ))}
        </Stack>
      )}
      <Drawer opened={!!open} onClose={() => guard(close)} position="right" size="xl" title={`${kind === 'daily' ? 'Daily' : 'Weekly'} digest ${open}`} closeOnClickOutside={false}>
        {item.error && <Alert color="red">{(item.error as Error).message}</Alert>}
        {open && !d && !item.error && <Skeleton h={200} />}
        {d && (
          <Stack gap="md">
            {viewRev > 0 && <Alert>Viewing revision {viewRev}. <Button size="compact-xs" variant="subtle" onClick={() => setViewRev(0)}>Back to current</Button></Alert>}
            {editing ? <Editor body={d.body ?? ''} onSave={async (body, note) => { const ok = await act(() => send('PATCH', base, { body, note }), 'Saved'); if (ok) setEditing(false); return ok; }} onCancel={() => setEditing(false)} />
              : <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{d.body}</Text>}
            <Group gap="xs">
              {!viewRev && <Button variant="light" onClick={() => (editing ? guard(() => setEditing(false), 'Leave without saving?') : setEditing(true))}>{editing ? 'Stop editing' : 'Edit'}</Button>}
              <Button variant="subtle" color="red" onClick={destroy}>Delete</Button>
            </Group>
            <Linked domain="digests" id={`${kind}/${open}`} />
            <History history={d.history ?? []} onCompare={(rev) => { setEditing(false); setViewRev(rev); }}
              onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'It becomes a new revision.', confirm: 'Restore', run: async () => { if (await act(() => send('POST', `${base}/restore`, { rev }), 'Restored')) setViewRev(0); } })} />
          </Stack>
        )}
      </Drawer>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="digests" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
