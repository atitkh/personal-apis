import { Alert, Badge, Box, Button, Card, Checkbox, Group, Modal, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../api';
import { errorText, Photo, useAllItems, WardrobeItem } from './wardrobeShared';

// Suggestions from agents: a new outfit, or changes to an item's fields. Nothing changes until it is approved here; an agent can
// never approve its own. Names, reasons and values are written by agents: shown as plain text.

interface Proposal {
  id: number;
  kind: 'new_outfit' | 'item_change';
  item_id: number | null;
  payload: { name?: string | null; notes?: string | null; items?: number[]; changes?: Record<string, unknown>; before?: Record<string, unknown> };
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected';
  proposed_by: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  stale: string | null;
}
interface ProposalList { proposals: Proposal[]; total: number }

const show = (v: unknown) => {
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) return 'empty';
  return Array.isArray(v) ? v.join(', ') : String(v);
};
const when = (iso: string) => iso.slice(0, 16).replace('T', ' ');

export const usePendingCount = () => useQuery({
  queryKey: ['wardrobe', 'proposals', 'pending-count'],
  queryFn: () => api<{ pending: number }>('/wardrobe/proposals/pending-count'),
  refetchInterval: 60_000,
});

export function SuggestionsTab({ onOpenItem }: { onOpenItem: (id: number) => void }) {
  const [history, setHistory] = useState(false);
  const list = useQuery({
    queryKey: ['wardrobe', 'proposals', history ? 'all' : 'pending'],
    queryFn: () => api<ProposalList>(`/wardrobe/proposals?status=${history ? 'all' : 'pending'}&limit=60`),
  });
  const all = useAllItems();
  const byId = useMemo(() => new Map((all.data?.items ?? []).map((i) => [i.id, i] as const)), [all.data]);
  const rows = list.data?.proposals ?? [];

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Text size="sm" c="dimmed">{list.isPending ? 'Loading…' : `${rows.length} ${history ? 'suggestions' : 'waiting'}`}</Text>
        <Button size="xs" variant="default" onClick={() => setHistory(!history)}>{history ? 'Only waiting' : 'Show decided too'}</Button>
      </Group>
      {list.isError && <Alert color="red">{errorText(list.error)}</Alert>}
      {!list.isPending && rows.length === 0 && <Text c="dimmed">{history ? 'No suggestions yet.' : 'Nothing is waiting for you.'}</Text>}
      {rows.map((p) => <ProposalCard key={`${p.id}:${p.status}`} p={p} byId={byId} onOpenItem={onOpenItem} />)}
    </Stack>
  );
}

function ProposalCard({ p, byId, onOpenItem }: { p: Proposal; byId: Map<number, WardrobeItem>; onOpenItem: (id: number) => void }) {
  const qc = useQueryClient();
  const pending = p.status === 'pending';
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.payload.name ?? '');
  const [keepItems, setKeepItems] = useState<number[]>(p.payload.items ?? []);
  const [keepFields, setKeepFields] = useState<string[]>(Object.keys(p.payload.changes ?? {}));
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');

  const done = () => { qc.invalidateQueries({ queryKey: ['wardrobe'] }); qc.invalidateQueries({ queryKey: ['badges'] }); };
  const approve = useMutation({
    mutationFn: (force: boolean) => {
      const edits = !editing ? undefined
        : p.kind === 'new_outfit' ? { name: name.trim() || null, items: keepItems }
          : { changes: Object.fromEntries(Object.entries(p.payload.changes ?? {}).filter(([k]) => keepFields.includes(k))) };
      return api(`/wardrobe/proposals/${p.id}/approve`, { method: 'POST', body: JSON.stringify({ edits, force }) });
    },
    onSuccess: () => { notifications.show({ color: 'green', message: 'Approved and applied' }); done(); },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not approve', message: errorText(e) }),
  });
  const reject = useMutation({
    mutationFn: () => api(`/wardrobe/proposals/${p.id}/reject`, { method: 'POST', body: JSON.stringify({ note: note.trim() || null }) }),
    onSuccess: () => { notifications.show({ message: 'Rejected' }); setRejecting(false); done(); },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not reject', message: errorText(e) }),
  });

  const nothingKept = editing && (p.kind === 'new_outfit' ? keepItems.length === 0 : keepFields.length === 0);
  const target = p.item_id ? byId.get(p.item_id) : undefined;

  return (
    <Card withBorder padding="md">
      <Stack gap="sm">
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <div style={{ minWidth: 0 }}>
            <Text fw={600}>{p.kind === 'new_outfit' ? `New outfit${p.payload.name ? `: ${p.payload.name}` : ''}` : `Change to ${target ? target.name : `item #${p.item_id}`}`}</Text>
            <Text size="xs" c="dimmed">from {p.proposed_by} · {when(p.created_at)}</Text>
          </div>
          {!pending && <Badge color={p.status === 'approved' ? 'green' : 'gray'} variant="light">{p.status}</Badge>}
        </Group>

        {p.reason && <Text size="sm">{p.reason}</Text>}

        {p.kind === 'new_outfit' && (
          <Stack gap="xs">
            {editing && <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={120} />}
            {p.payload.items && p.payload.items.some((id) => byId.get(id)?.photo) && (
              <img src={`/admin/api/wardrobe/proposals/${p.id}/collage.webp?width=420`} alt="The outfit drawn from its items" loading="lazy"
                style={{ width: '100%', maxWidth: 300, aspectRatio: '0.625', objectFit: 'cover', borderRadius: 8, background: '#ffffff', border: '1px solid var(--mantine-color-default-border)' }} />
            )}
            <Group gap="sm" align="flex-start">
              {(p.payload.items ?? []).map((id) => {
                const it = byId.get(id);
                return (
                  <Box key={id} w={84} style={{ opacity: editing && !keepItems.includes(id) ? 0.35 : 1 }}>
                    <Photo name={it?.photo ?? null} alt={it?.name ?? `item ${id}`} h={84} />
                    <Text size="xs" lineClamp={2} mt={2}>{it?.name ?? `Item #${id}`}</Text>
                    {editing && <Checkbox size="xs" mt={2} label="Keep" checked={keepItems.includes(id)} onChange={(e) => setKeepItems(e.currentTarget.checked ? [...keepItems, id] : keepItems.filter((x) => x !== id))} />}
                  </Box>
                );
              })}
            </Group>
          </Stack>
        )}

        {p.kind === 'item_change' && (
          <Stack gap={6}>
            {Object.entries(p.payload.changes ?? {}).map(([field, value]) => (
              <Group key={field} gap="sm" wrap="nowrap" align="flex-start">
                {editing && <Checkbox size="xs" mt={3} aria-label={`Apply ${field}`} checked={keepFields.includes(field)} onChange={(e) => setKeepFields(e.currentTarget.checked ? [...keepFields, field] : keepFields.filter((x) => x !== field))} />}
                <Text size="sm" fw={500} w={90}>{field}</Text>
                <Text size="sm" c="dimmed" style={{ textDecoration: 'line-through' }}>{show(p.payload.before?.[field])}</Text>
                <Text size="sm">→ {show(value)}</Text>
              </Group>
            ))}
            {p.item_id && <Button size="compact-xs" variant="subtle" w="fit-content" onClick={() => onOpenItem(p.item_id as number)}>Open the item</Button>}
          </Stack>
        )}

        {p.stale && pending && <Alert color="yellow" p="xs">{p.stale} Approving now needs "Approve anyway".</Alert>}
        {!pending && (p.decision_note || p.decided_by) && (
          <Text size="xs" c="dimmed">{p.status} by {p.decided_by}{p.decided_at ? ` · ${when(p.decided_at)}` : ''}{p.decision_note ? `: ${p.decision_note}` : ''}</Text>
        )}

        {pending && (
          <Group gap="xs">
            <Button size="xs" loading={approve.isPending} disabled={nothingKept} onClick={() => approve.mutate(Boolean(p.stale))}>
              {p.stale ? 'Approve anyway' : editing ? 'Approve with my changes' : 'Approve'}
            </Button>
            <Button size="xs" variant="default" onClick={() => setEditing(!editing)}>{editing ? 'Cancel edit' : 'Edit first'}</Button>
            <Button size="xs" variant="subtle" color="red" onClick={() => setRejecting(true)}>Reject</Button>
          </Group>
        )}
      </Stack>

      <Modal opened={rejecting} onClose={() => setRejecting(false)} title="Reject this suggestion" centered>
        <Stack>
          <Textarea label="Note (optional, the agent can read it)" value={note} onChange={(e) => setNote(e.currentTarget.value)} maxLength={500} autosize minRows={2} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setRejecting(false)}>Cancel</Button>
            <Button color="red" loading={reject.isPending} onClick={() => reject.mutate()}>Reject</Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}
