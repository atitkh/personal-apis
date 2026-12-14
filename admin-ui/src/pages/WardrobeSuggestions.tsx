import { Alert, Badge, Box, Button, Card, Checkbox, Group, Modal, Stack, Text, Textarea, TextInput, ThemeIcon } from '@mantine/core';
import { IconRobot, IconShirt } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../api';
import { errorText, Photo, useAllItems, WardrobeItem } from './wardrobeShared';

// Suggestions from agents: a new outfit or item, changes to an item or an outfit, retiring or restoring an item, deleting one, or logging a wear. Nothing changes until it is approved here; an agent can
// never approve its own. Names, reasons and values are written by agents: shown as plain text.

interface Proposal {
  id: number;
  kind: 'new_outfit' | 'item_change' | 'new_item' | 'outfit_change' | 'item_status' | 'delete_item' | 'delete_outfit' | 'log_wear';
  item_id: number | null;
  outfit_id: number | null;
  payload: {
    name?: string | null; notes?: string | null; items?: number[]; changes?: Record<string, unknown>; before?: Record<string, unknown>;
    fields?: Record<string, unknown>; to?: 'retire' | 'restore'; worn_on?: string | null; blocked_by?: string;
  };
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected';
  proposed_by: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  stale: string | null;
  same_items_as?: { id: number; name: string | null }[];
}
interface ProposalList { proposals: Proposal[]; total: number }

const show = (v: unknown) => {
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) return 'empty';
  return Array.isArray(v) ? v.join(', ') : String(v);
};
const when = (iso: string) => iso.slice(0, 16).replace('T', ' ');
const KIND_LABEL: Record<string, string> = {
  new_outfit: 'New outfit', item_change: 'Item change', new_item: 'New item', outfit_change: 'Outfit change', item_status: 'Retire or restore',
  delete_item: 'Delete item', delete_outfit: 'Delete outfit', log_wear: 'Log a wear',
};
const KIND_COLOR: Record<string, string> = {
  new_outfit: 'teal', item_change: 'blue', new_item: 'teal', outfit_change: 'blue', item_status: 'orange', delete_item: 'red', delete_outfit: 'red', log_wear: 'grape',
};
// Kinds whose parts the owner can switch off before approving.
const PARTS = ['item_change', 'outfit_change', 'new_item'];
const pick = (obj: Record<string, unknown> | undefined, keys: string[]) => Object.fromEntries(Object.entries(obj ?? {}).filter(([k]) => keys.includes(k)));

export const usePendingCount = () => useQuery({
  queryKey: ['wardrobe', 'proposals', 'pending-count'],
  queryFn: () => api<{ pending: number }>('/wardrobe/proposals/pending-count'),
  refetchInterval: 60_000,
});

export function SuggestionsTab({ onOpenItem, onOpenOutfit }: { onOpenItem: (id: number) => void; onOpenOutfit: (id: number) => void }) {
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
      {rows.map((p) => <ProposalCard key={`${p.id}:${p.status}`} p={p} byId={byId} onOpenItem={onOpenItem} onOpenOutfit={onOpenOutfit} />)}
    </Stack>
  );
}

function ProposalCard({ p, byId, onOpenItem, onOpenOutfit }: { p: Proposal; byId: Map<number, WardrobeItem>; onOpenItem: (id: number) => void; onOpenOutfit: (id: number) => void }) {
  const qc = useQueryClient();
  const pending = p.status === 'pending';
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.payload.name ?? '');
  const [keepItems, setKeepItems] = useState<number[]>(p.payload.items ?? []);
  const [keepFields, setKeepFields] = useState<string[]>(Object.keys(p.payload.changes ?? p.payload.fields ?? {}));
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');

  const done = () => { qc.invalidateQueries({ queryKey: ['wardrobe'] }); qc.invalidateQueries({ queryKey: ['badges'] }); };
  const approve = useMutation({
    mutationFn: (force: boolean) => {
      const edits = !editing ? undefined
        : p.kind === 'new_outfit' ? { name: name.trim() || null, items: keepItems }
          : p.kind === 'new_item' ? { fields: pick(p.payload.fields, keepFields) }
            : { changes: pick(p.payload.changes, keepFields) };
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

  const nothingKept = editing && (p.kind === 'new_outfit' ? keepItems.length === 0 : PARTS.includes(p.kind) ? keepFields.length === 0 : false);
  const target = p.item_id ? byId.get(p.item_id) : undefined;
  const itemName = target?.name ?? p.payload.name ?? (p.item_id ? `item #${p.item_id}` : 'an item');
  const outfitName = p.payload.name || (p.outfit_id ? `outfit #${p.outfit_id}` : 'an outfit');
  const title = p.kind === 'new_outfit' ? `New outfit${p.payload.name ? `: ${p.payload.name}` : ''}`
    : p.kind === 'item_change' ? `Change to ${itemName}`
      : p.kind === 'new_item' ? `New item: ${String(p.payload.fields?.name ?? '')}`
        : p.kind === 'outfit_change' ? `Change to ${outfitName}`
          : p.kind === 'item_status' ? `${p.payload.to === 'retire' ? 'Retire' : 'Restore'} ${itemName}`
            : p.kind === 'delete_item' ? `Delete ${itemName}`
              : p.kind === 'delete_outfit' ? `Delete ${outfitName}`
                : `Log a wear of ${itemName === 'an item' && p.outfit_id ? outfitName : itemName}`;
  const nameOf = (id: number) => byId.get(id)?.name ?? `Item #${id}`;
  const beforeItems = (p.payload.before?.items as number[] | undefined) ?? [];
  const afterItems = (p.payload.changes?.items as number[] | undefined) ?? [];

  const accent = KIND_COLOR[p.kind] ?? 'gray';
  const COLLAGE = { width: '100%', borderRadius: 8, background: '#ffffff', border: '1px solid var(--mantine-color-default-border)', display: 'block' } as const;
  const swapsItems = p.kind === 'outfit_change' && Array.isArray(p.payload.changes?.items);
  const media = (() => {
    if (p.kind === 'new_outfit') {
      return p.payload.items && p.payload.items.some((id) => byId.get(id)?.photo)
        ? <img src={`/admin/api/wardrobe/proposals/${p.id}/collage.webp?width=420`} alt="The outfit drawn from its items" loading="lazy" style={COLLAGE} />
        : null;
    }
    if (p.outfit_id) {
      return (
        <Group gap="xs" wrap="nowrap" align="flex-start">
          <Box style={{ flex: 1, minWidth: 0 }}>
            {swapsItems && <Text size="xs" c="dimmed" mb={2}>Now</Text>}
            <img src={`/admin/api/wardrobe/outfits/${p.outfit_id}/collage.webp?width=360`} alt="The outfit as it is now" loading="lazy" style={COLLAGE} />
          </Box>
          {swapsItems && (
            <Box style={{ flex: 1, minWidth: 0 }}>
              <Text size="xs" c="dimmed" mb={2}>With this change</Text>
              <img src={`/admin/api/wardrobe/proposals/${p.id}/collage.webp?width=360`} alt="The outfit with the proposed items" loading="lazy" style={COLLAGE} />
            </Box>
          )}
        </Group>
      );
    }
    if (p.item_id) return <Photo name={target?.photo ?? null} alt={itemName} h={220} />;
    if (p.kind === 'new_item') {
      return (
        <Box h={160} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: `var(--mantine-color-${accent}-light)` }}>
          <ThemeIcon size={64} radius="xl" variant="white" color={accent}><IconShirt size={34} stroke={1.5} /></ThemeIcon>
        </Box>
      );
    }
    return null;
  })();

  return (
    <Card padding="md" style={{ borderLeft: `4px solid var(--mantine-color-${accent}-6)` }}>
      <Group align="flex-start" wrap="wrap" gap="lg">
      {media && <Box style={{ flex: 'none' }} w={{ base: '100%', xs: swapsItems ? 380 : 200 }}>{media}</Box>}
      <Stack gap="sm" style={{ flex: 1, minWidth: 260 }}>
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <div style={{ minWidth: 0 }}>
            <Group gap={8} wrap="wrap">
              <Badge size="sm" variant="light" color={KIND_COLOR[p.kind] ?? 'gray'}>{KIND_LABEL[p.kind] ?? p.kind}</Badge>
              <Text fw={600}>{title}</Text>
            </Group>
            <Group gap={6} mt={4}>
              <Badge size="sm" variant="outline" color="gray" tt="none" leftSection={<IconRobot size={12} />}>{p.proposed_by}</Badge>
              <Text size="xs" c="dimmed">{when(p.created_at)}</Text>
            </Group>
          </div>
          {!pending && <Badge color={p.status === 'approved' ? 'green' : 'gray'} variant="light">{p.status}</Badge>}
        </Group>

        {p.reason && <Box pl="sm" py={2} style={{ borderLeft: '3px solid var(--mantine-color-default-border)' }}><Text size="sm" fs="italic">{p.reason}</Text></Box>}

        {p.kind === 'new_outfit' && (
          <Stack gap="xs">
            {editing && <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={120} />}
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
          </Stack>
        )}

        {p.kind === 'new_item' && (
          <Stack gap={6}>
            {Object.entries(p.payload.fields ?? {}).map(([field, value]) => (
              <Group key={field} gap="sm" wrap="nowrap" align="flex-start">
                {editing && <Checkbox size="xs" mt={3} aria-label={`Keep ${field}`} checked={keepFields.includes(field)} onChange={(e) => setKeepFields(e.currentTarget.checked ? [...keepFields, field] : keepFields.filter((x) => x !== field))} />}
                <Text size="sm" fw={500} w={90}>{field}</Text>
                <Text size="sm">{show(value)}</Text>
              </Group>
            ))}
          </Stack>
        )}

        {p.kind === 'outfit_change' && (
          <Stack gap={8}>
            {Object.entries(p.payload.changes ?? {}).map(([field, value]) => (
              <Group key={field} gap="sm" wrap="nowrap" align="flex-start">
                {editing && <Checkbox size="xs" mt={3} aria-label={`Apply ${field}`} checked={keepFields.includes(field)} onChange={(e) => setKeepFields(e.currentTarget.checked ? [...keepFields, field] : keepFields.filter((x) => x !== field))} />}
                <Text size="sm" fw={500} w={90}>{field}</Text>
                {field === 'items' ? (
                  <Stack gap={4}>
                    {afterItems.filter((id) => !beforeItems.includes(id)).map((id) => <Badge key={`a${id}`} color="green" variant="light" tt="none">+ {nameOf(id)}</Badge>)}
                    {beforeItems.filter((id) => !afterItems.includes(id)).map((id) => <Badge key={`r${id}`} color="red" variant="light" tt="none">− {nameOf(id)}</Badge>)}
                  </Stack>
                ) : field === 'layout' ? (
                  <Text size="sm">A new arrangement of {Array.isArray(value) ? value.length : 0} item{Array.isArray(value) && value.length === 1 ? '' : 's'} on the canvas</Text>
                ) : (
                  <>
                    <Text size="sm" c="dimmed" style={{ textDecoration: 'line-through' }}>{show(p.payload.before?.[field])}</Text>
                    <Text size="sm">→ {show(value)}</Text>
                  </>
                )}
              </Group>
            ))}
          </Stack>
        )}

        {p.kind === 'item_status' && <Text size="sm">{p.payload.to === 'retire' ? 'Take it out of the default list. Nothing is deleted.' : 'Put it back on the default list.'}</Text>}

        {(p.kind === 'delete_item' || p.kind === 'delete_outfit') && (
          <Stack gap={6}>
            <Text size="sm">{p.kind === 'delete_item' ? 'Deleted for good. Only a retired item that was never worn and is in no outfit can be deleted.' : 'The outfit is deleted. Its items stay in your wardrobe.'}</Text>
            {p.payload.blocked_by && pending && <Alert color="orange" p="xs">Would be refused right now: {p.payload.blocked_by}</Alert>}
          </Stack>
        )}

        {p.kind === 'log_wear' && <Text size="sm">Worn on {p.payload.worn_on ?? 'today'}{p.payload.name ? `: ${p.payload.name}` : ''}.</Text>}

        {pending && (p.same_items_as?.length ?? 0) > 0 && (
          <Alert color="yellow" p="xs" title="Same items as an outfit you already have">
            <Group gap={6}>
              {p.same_items_as!.map((o) => <Button key={o.id} size="compact-xs" variant="light" color="yellow" onClick={() => onOpenOutfit(o.id)}>{o.name || `Outfit ${o.id}`}</Button>)}
            </Group>
          </Alert>
        )}

        {p.stale && pending && <Alert color="yellow" p="xs">{p.stale} Approving now needs "Approve anyway".</Alert>}
        {!pending && (p.decision_note || p.decided_by) && (
          <Text size="xs" c="dimmed">{p.status} by {p.decided_by}{p.decided_at ? ` · ${when(p.decided_at)}` : ''}{p.decision_note ? `: ${p.decision_note}` : ''}</Text>
        )}

        {pending && (
          <Group gap="xs">
            <Button size="xs" loading={approve.isPending} disabled={nothingKept} onClick={() => approve.mutate(Boolean(p.stale))}>
              {p.stale ? 'Approve anyway' : editing ? 'Approve with my changes' : p.kind === 'delete_item' || p.kind === 'delete_outfit' ? 'Approve and delete' : 'Approve'}
            </Button>
            {p.item_id && <Button size="xs" variant="subtle" onClick={() => onOpenItem(p.item_id as number)}>Open item</Button>}
            {p.outfit_id && <Button size="xs" variant="subtle" onClick={() => onOpenOutfit(p.outfit_id as number)}>Open outfit</Button>}
            {(p.kind === 'new_outfit' || PARTS.includes(p.kind)) && <Button size="xs" variant="default" onClick={() => setEditing(!editing)}>{editing ? 'Cancel edit' : 'Edit first'}</Button>}
            <Button size="xs" variant="subtle" color="red" onClick={() => setRejecting(true)}>Reject</Button>
          </Group>
        )}
      </Stack>
      </Group>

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
