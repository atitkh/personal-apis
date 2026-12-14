import { Alert, Box, Button, Card, Group, Loader, Modal, Select, SimpleGrid, Stack, Text, TextInput, UnstyledButton, ActionIcon } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useDebouncedValue } from '@mantine/hooks';
import { IconPlus, IconSearch, IconX } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useMemo, useState } from 'react';
import { api } from '../api';
import { guard, useDirtyGuard } from '../components/dirty';
import { CollageEditor } from './CollageEditor';
import { DetailModal, errorText, Outfit, outfitName, Photo, useAllItems, useOutfits } from './wardrobeShared';

// The outfits tab: a grid of outfits, and a drawer to rename one, change its members and log a wear.
// Member names and the outfit name are plain text.
export function OutfitsTab({ onOpenItem, onOpenOutfit, routeId, onRouteClose }: { onOpenItem: (id: number) => void; onOpenOutfit?: (id: number) => void; routeId?: number; onRouteClose?: () => void }) {
  const [search, setSearch] = useState('');
  const [term] = useDebouncedValue(search.trim(), 250);
  const outfits = useOutfits(term);
  const allItems = useAllItems();
  const [localId, setOpenId] = useState<number | null>(null);
  const openId = routeId ?? localId;
  const [adding, setAdding] = useState(false);
  const photos = useMemo(() => new Map((allItems.data?.items ?? []).map((i) => [i.id, i.photo] as const)), [allItems.data]);
  const list = outfits.data?.pages.flatMap((p) => p.outfits) ?? [];
  const total = outfits.data?.pages[0]?.total ?? 0;

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Group gap="sm">
          <TextInput placeholder="Search outfits or their items" aria-label="Search outfits" leftSection={<IconSearch size={16} />} value={search} w={280}
            onChange={(e) => setSearch(e.currentTarget.value)} />
          <Text size="sm" c="dimmed">{outfits.isPending ? 'Loading…' : `${total} ${total === 1 ? 'outfit' : 'outfits'}${term ? ' found' : ''}`}</Text>
        </Group>
        <Button size="sm" variant="default" leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>New outfit</Button>
      </Group>

      {outfits.isError && <Alert color="red">{errorText(outfits.error)}</Alert>}
      <SimpleGrid cols={{ base: 1, xs: 2, md: 3 }} spacing="md">
        {list.map((o) => (
          <UnstyledButton key={o.id} onClick={() => setOpenId(o.id)} style={{ display: 'block', textAlign: 'left', width: '100%' }}>
            <Card withBorder padding="sm" h="100%">
              {o.items.some((i) => photos.get(i.id))
                ? <img src={`/admin/api/wardrobe/outfits/${o.id}/collage.webp?width=360&v=${encodeURIComponent(o.updated_at ?? '')}`} alt={outfitName(o)} loading="lazy" style={{ width: '100%', aspectRatio: String(o.canvas_ratio || 0.625), objectFit: 'cover', borderRadius: 6, background: '#ffffff' }} />
                : <Group gap={6} wrap="nowrap">{o.items.length === 0 && <Text size="sm" c="dimmed">No items yet</Text>}</Group>}
              <Text fw={500} mt="sm" lineClamp={1}>{outfitName(o)}</Text>
              <Text size="xs" c="dimmed">{o.items.length} {o.items.length === 1 ? 'item' : 'items'} · worn {o.worn_count}×</Text>
            </Card>
          </UnstyledButton>
        ))}
      </SimpleGrid>
      {!outfits.isPending && !outfits.isError && list.length === 0 && <Text c="dimmed">{term ? 'No outfit matches.' : 'No outfits yet.'}</Text>}
      {outfits.hasNextPage && (
        <Group justify="center">
          <Button variant="default" loading={outfits.isFetchingNextPage} onClick={() => outfits.fetchNextPage()}>Load more</Button>
        </Group>
      )}

      <NewOutfitModal
        opened={adding}
        onClose={() => setAdding(false)}
        onCreated={(id) => { setAdding(false); setOpenId(id); }}
      />
      {openId !== null && <OutfitDrawer id={openId} onClose={() => { setOpenId(null); if (routeId !== undefined) onRouteClose?.(); }} onOpenItem={onOpenItem} onOpenOutfit={(id) => (onOpenOutfit ? onOpenOutfit(id) : setOpenId(id))} photos={photos} />}
    </Stack>
  );
}

function NewOutfitModal({ opened, onClose, onCreated }: { opened: boolean; onClose: () => void; onCreated: (id: number) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (n: string) => api<Outfit>('/wardrobe/outfits', { method: 'POST', body: JSON.stringify({ name: n }) }),
    onSuccess: (o) => {
      setName(''); setError(null);
      qc.invalidateQueries({ queryKey: ['wardrobe'] });
      onCreated(o.id);
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  };
  return (
    <Modal opened={opened} onClose={onClose} title="New outfit">
      <form onSubmit={submit}>
        <Stack gap="sm">
          <TextInput label="Name" required autoFocus value={name} onChange={(e) => setName(e.currentTarget.value)} error={error ?? undefined} />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={!name.trim()}>Create</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

function OutfitDrawer({ id, onClose, onOpenItem, onOpenOutfit, photos }: { id: number; onClose: () => void; onOpenItem: (id: number) => void; onOpenOutfit: (id: number) => void; photos: Map<number, string | null> }) {
  const detail = useQuery({ queryKey: ['wardrobe', 'outfit', id], queryFn: () => api<Outfit>(`/wardrobe/outfits/${id}`) });
  return (
    <DetailModal onClose={onClose} title={detail.data ? outfitName(detail.data) : 'Outfit'}>
      {detail.isError && <Alert color="red">{errorText(detail.error)}</Alert>}
      {detail.data
        ? <OutfitBody key={`${detail.data.id}:${detail.data.updated_at ?? ''}`} outfit={detail.data} onOpenItem={onOpenItem} onOpenOutfit={onOpenOutfit} photos={photos} onDeleted={onClose} />
        : !detail.isError && <Loader size="sm" />}
    </DetailModal>
  );
}

function OutfitBody({ outfit, onOpenItem, onOpenOutfit, photos, onDeleted }: { outfit: Outfit; onOpenItem: (id: number) => void; onOpenOutfit: (id: number) => void; photos: Map<number, string | null>; onDeleted: () => void }) {
  const qc = useQueryClient();
  const allItems = useAllItems();
  const [name, setName] = useState(outfit.name ?? '');
  const [pick, setPick] = useState<string | null>(null);
  const nameChanged = name.trim() !== (outfit.name ?? '').trim();
  useDirtyGuard(nameChanged);
  const refresh = () => qc.invalidateQueries({ queryKey: ['wardrobe'] });

  const del = useMutation({
    mutationFn: () => api(`/wardrobe/outfits/${outfit.id}`, { method: 'DELETE' }),
    onSuccess: () => { notifications.show({ color: 'green', message: 'Outfit deleted' }); refresh(); onDeleted(); },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not delete the outfit', message: errorText(e) }),
  });
  const rename = useMutation({
    mutationFn: (n: string) => api(`/wardrobe/outfits/${outfit.id}`, { method: 'PATCH', body: JSON.stringify({ name: n }) }),
    onSuccess: () => { notifications.show({ color: 'green', message: 'Name saved' }); refresh(); },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not save the name', message: errorText(e) }),
  });
  const members = useMutation({
    mutationFn: (ids: number[]) => api(`/wardrobe/outfits/${outfit.id}`, { method: 'PATCH', body: JSON.stringify({ items: ids }) }),
    onSuccess: () => refresh(),
    onError: (e) => notifications.show({ color: 'red', title: 'Could not change the items', message: errorText(e) }),
  });
  const wear = useMutation({
    mutationFn: () => api('/wardrobe/wear', { method: 'POST', body: JSON.stringify({ outfit_id: outfit.id }) }),
    onSuccess: () => { notifications.show({ color: 'green', message: `Logged a wear of ${outfitName(outfit)}` }); refresh(); },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not log the wear', message: errorText(e) }),
  });

  const memberIds = outfit.items.map((i) => i.id);
  const choices = (allItems.data?.items ?? [])
    .filter((i) => i.status === 'active' && !memberIds.includes(i.id))
    .map((i) => ({ value: String(i.id), label: i.name }));
  const info = new Map((allItems.data?.items ?? []).map((i) => [String(i.id), i] as const));

  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="lg">
      <CollageEditor outfitId={outfit.id} savedAt={outfit.updated_at ?? ''} />
    <Stack gap="md">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (nameChanged && name.trim()) rename.mutate(name.trim()); }}>
        <Group align="flex-end">
          <TextInput label="Name" placeholder={`Outfit ${outfit.id}`} value={name} onChange={(e) => setName(e.currentTarget.value)} style={{ flex: 1 }} />
          <Button type="submit" disabled={!nameChanged || !name.trim()} loading={rename.isPending}>Save name</Button>
        </Group>
      </form>

      <Group>
        <Button loading={wear.isPending} onClick={() => wear.mutate()}>Wore it today</Button>
        <Button variant="subtle" color="red" loading={del.isPending}
          onClick={() => { if (window.confirm(`Delete this outfit? Its items stay in your wardrobe. This cannot be undone.`)) del.mutate(); }}>
          Delete outfit
        </Button>
        <Text size="sm" c="dimmed">Worn {outfit.worn_count} {outfit.worn_count === 1 ? 'time' : 'times'}{outfit.last_worn_on ? `, last on ${outfit.last_worn_on}` : ''}.</Text>
      </Group>

      {(outfit.same_items_as?.length ?? 0) > 0 && (
        <Alert color="yellow" p="xs" title="Same items as another outfit">
          <Group gap={6}>
            {outfit.same_items_as!.map((o) => <Button key={o.id} size="compact-sm" variant="light" color="yellow" onClick={() => guard(() => onOpenOutfit(o.id))}>{o.name || `Outfit ${o.id}`}</Button>)}
          </Group>
        </Alert>
      )}

      <Stack gap="xs">
        <Text fw={500} size="sm">Items</Text>
        {outfit.items.length === 0 && <Text size="sm" c="dimmed">No items in this outfit yet.</Text>}
        {outfit.items.map((i) => (
          <Group key={i.id} wrap="nowrap" gap="sm">
            <Box w={48}><Photo name={photos.get(i.id) ?? null} alt={i.name} h={48} /></Box>
            <UnstyledButton style={{ flex: 1, minWidth: 0 }} onClick={() => guard(() => onOpenItem(i.id))}>
              <Text size="sm" fw={500} lineClamp={1}>{i.name}</Text>
              <Text size="xs" c="dimmed">{i.category || 'No category'}{i.status === 'retired' ? ' · retired' : ''}</Text>
            </UnstyledButton>
            <ActionIcon variant="subtle" color="red" aria-label={`Remove ${i.name} from the outfit`} disabled={members.isPending}
              onClick={() => members.mutate(memberIds.filter((x) => x !== i.id))}>
              <IconX size={16} />
            </ActionIcon>
          </Group>
        ))}
      </Stack>

      <Select
        label="Add an item"
        placeholder="Search by name, category or colour"
        searchable
        clearable
        nothingFoundMessage="No such item"
        data={choices}
        maxDropdownHeight={360}
        filter={({ options, search }) => {
          const q = search.trim().toLowerCase();
          return (options as { value: string; label: string }[]).filter((o) => {
            const it = info.get(o.value);
            return !q || o.label.toLowerCase().includes(q) || (it?.category ?? '').toLowerCase().includes(q) || (it?.colours ?? []).some((c) => c.toLowerCase().includes(q));
          });
        }}
        renderOption={({ option }) => {
          const it = info.get(option.value);
          return (
            <Group gap="sm" wrap="nowrap" style={{ width: '100%' }}>
              <Box w={44} style={{ flex: 'none' }}><Photo name={it?.photo ?? null} alt={option.label} h={44} /></Box>
              <Box style={{ minWidth: 0 }}>
                <Text size="sm" fw={500} lineClamp={1}>{option.label}</Text>
                <Text size="xs" c="dimmed" lineClamp={1}>{[it?.category, (it?.colours ?? []).slice(0, 2).join(', ')].filter(Boolean).join(' · ') || 'No category'}</Text>
              </Box>
            </Group>
          );
        }}
        value={pick}
        onChange={(v) => {
          setPick(null);
          if (v) members.mutate([...memberIds, Number(v)]);
        }}
      />
    </Stack>
    </SimpleGrid>
  );
}
