import { Alert, Autocomplete, Badge, Box, Button, Group, Loader, Modal, NumberInput, SimpleGrid, Stack, TagsInput, Text, Textarea, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChangeEvent, FormEvent, useRef, useState } from 'react';
import { api } from '../api';
import { useDirtyGuard } from '../components/dirty';
import { CHECKER, Count, DetailModal, errorText, Facets, ItemDetail, names, outfitName, Photo, PHOTO_MAX, PHOTO_TYPES, useFacets, WardrobeItem, useAllItems } from './wardrobeShared';

// The item drawer: the photo, the editable fields (only changed ones are sent), wear, retire/restore, and read-only links.
// Every hub text is rendered as plain text.
type Form = { name: string; category: string; colours: string[]; occasions: string[]; fabrics: string[]; tags: string[]; size: string; brand: string; price: number | string; notes: string };
const TEXT_KEYS = ['name', 'category', 'size', 'brand', 'notes'] as const;
const LIST_KEYS = ['colours', 'occasions', 'fabrics', 'tags'] as const;

const formOf = (i: ItemDetail): Form => ({
  name: i.name, category: i.category ?? '', colours: i.colours, occasions: i.occasions, fabrics: i.fabrics, tags: i.tags,
  size: i.size ?? '', brand: i.brand ?? '', price: i.price ?? '', notes: i.notes ?? '',
});

// The fields that differ from the saved item, in the shape the API takes. Blank text clears the field.
function changesOf(form: Form, saved: Form): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of TEXT_KEYS) if (form[k].trim() !== saved[k].trim()) out[k] = form[k].trim();
  for (const k of LIST_KEYS) if (JSON.stringify(form[k]) !== JSON.stringify(saved[k])) out[k] = form[k];
  if (String(form.price) !== String(saved.price)) out.price = form.price === '' ? null : Number(form.price);
  return out;
}

const fail = (title: string) => (e: unknown) => { notifications.show({ color: 'red', title, message: errorText(e) }); };

export function ItemDrawer({ id, onClose, onOpenOutfit }: { id: number; onClose: () => void; onOpenOutfit?: (id: number) => void }) {
  const detail = useQuery({ queryKey: ['wardrobe', 'item', id], queryFn: () => api<ItemDetail>(`/wardrobe/items/${id}`) });
  return (
    <DetailModal onClose={onClose} title={detail.data ? detail.data.name : 'Item'}>
      {detail.isError && <Alert color="red">{errorText(detail.error)}</Alert>}
      {detail.data
        ? <ItemBody key={`${detail.data.id}:${detail.data.current_rev ?? ''}:${detail.data.updated_at ?? ''}`} item={detail.data} onOpenOutfit={onOpenOutfit} onDeleted={onClose} />
        : !detail.isError && <Loader size="sm" />}
    </DetailModal>
  );
}

function ItemBody({ item, onOpenOutfit, onDeleted }: { item: ItemDetail; onOpenOutfit?: (id: number) => void; onDeleted: () => void }) {
  const qc = useQueryClient();
  const allItems = useAllItems();
  const fileRef = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<{ file: File; url: string } | null>(null);
  const [cut, setCut] = useState<{ state: 'working' } | { state: 'ready'; blob: Blob; url: string } | { state: 'failed'; message: string } | null>(null);
  const closePreview = () => { if (picked) URL.revokeObjectURL(picked.url); if (cut && cut.state === 'ready') URL.revokeObjectURL(cut.url); setPicked(null); setCut(null); };
  const runCut = async (file: File) => {
    setCut({ state: 'working' });
    try {
      const res = await fetch('/admin/api/wardrobe/photo/cutout', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': file.type }, body: file });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error || `Background removal failed (${res.status}).`);
      }
      const blob = await res.blob();
      setCut({ state: 'ready', blob, url: URL.createObjectURL(blob) });
    } catch (e) {
      setCut({ state: 'failed', message: e instanceof Error ? e.message : 'Background removal failed.' });
    }
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ['wardrobe'] });

  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api(`/wardrobe/items/${item.id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => { notifications.show({ color: 'green', message: 'Saved' }); refresh(); },
    onError: fail('Could not save'),
  });
  const wear = useMutation({
    mutationFn: () => api('/wardrobe/wear', { method: 'POST', body: JSON.stringify({ item_id: item.id }) }),
    onSuccess: () => { notifications.show({ color: 'green', message: `Logged a wear of ${item.name}` }); refresh(); },
    onError: fail('Could not log the wear'),
  });
  const setStatus = useMutation({
    mutationFn: (to: 'retire' | 'restore') => api(`/wardrobe/items/${item.id}/${to}`, { method: 'POST', body: '{}' }),
    onSuccess: (_d, to) => { notifications.show({ color: 'green', message: to === 'retire' ? 'Retired' : 'Restored' }); refresh(); },
    onError: fail('Could not change the status'),
  });
  const del = useMutation({
    mutationFn: () => api(`/wardrobe/items/${item.id}`, { method: 'DELETE' }),
    onSuccess: () => { notifications.show({ color: 'green', message: 'Item deleted' }); refresh(); onDeleted(); },
    onError: fail('Could not delete the item'),
  });
  const storePhoto = useMutation({
    mutationFn: (file: File) => api(`/wardrobe/items/${item.id}/photo`, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file }),
    onSuccess: () => { notifications.show({ color: 'green', message: 'Photo saved' }); closePreview(); refresh(); },
    onError: fail('Could not save the photo'),
  });
  const removePhoto = useMutation({
    mutationFn: () => api(`/wardrobe/items/${item.id}/photo`, { method: 'DELETE' }),
    onSuccess: () => { notifications.show({ color: 'green', message: 'Photo removed' }); refresh(); },
    onError: fail('Could not remove the photo'),
  });

  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!file) return;
    if (!PHOTO_TYPES.includes(file.type)) {
      notifications.show({ color: 'red', title: 'Photo not saved', message: 'Use a PNG, JPG or WebP picture.' });
      return;
    }
    if (file.size > PHOTO_MAX) {
      notifications.show({ color: 'red', title: 'Photo not saved', message: 'The picture is larger than 15 MB.' });
      return;
    }
    setPicked({ file, url: URL.createObjectURL(file) });
    void runCut(file);
  };

  const outfitsWithItem = item.outfits ?? [];

  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="lg">
    <Stack gap="md">
      <Photo name={item.photo} alt={item.name} h={440} />
      <Group>
        <Button variant="default" size="xs" loading={storePhoto.isPending} onClick={() => fileRef.current?.click()}>
          {item.photo ? 'Replace photo' : 'Add photo'}
        </Button>
        {item.photo && (
          <Button variant="subtle" color="red" size="xs" loading={removePhoto.isPending}
            onClick={() => { if (window.confirm('Remove this photo?')) removePhoto.mutate(); }}>
            Remove photo
          </Button>
        )}
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={chosen} />
      </Group>

      <Modal opened={picked !== null} onClose={closePreview} title="New photo" size="lg">
        {picked && (
          <Stack gap="md">
            <SimpleGrid cols={2} spacing="md">
              <Stack gap={4}>
                <Text size="xs" c="dimmed">Original</Text>
                <Box h={260} style={{ borderRadius: 'var(--mantine-radius-sm)', overflow: 'hidden', background: CHECKER }}>
                  <img src={picked.url} alt="Original" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                </Box>
              </Stack>
              <Stack gap={4}>
                <Text size="xs" c="dimmed">Background removed</Text>
                <Box h={260} style={{ borderRadius: 'var(--mantine-radius-sm)', overflow: 'hidden', background: CHECKER, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {cut?.state === 'working' && <Loader size="sm" />}
                  {cut?.state === 'ready' && <img src={cut.url} alt="Cut-out" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />}
                  {cut?.state === 'failed' && <Text size="sm" c="dimmed" p="sm" ta="center">Not available right now.</Text>}
                </Box>
              </Stack>
            </SimpleGrid>
            {cut?.state === 'failed' && <Alert color="yellow">{cut.message}</Alert>}
            <Group justify="space-between">
              <Button variant="subtle" onClick={closePreview}>Cancel</Button>
              <Group>
                <Button variant="default" disabled={cut?.state === 'working'} onClick={() => void runCut(picked.file)}>Retry</Button>
                <Button variant="default" loading={storePhoto.isPending} disabled={cut?.state === 'working'} onClick={() => storePhoto.mutate(picked.file)}>Keep original</Button>
                <Button disabled={cut?.state !== 'ready'} loading={storePhoto.isPending}
                  onClick={() => { if (cut?.state === 'ready') storePhoto.mutate(new File([cut.blob], 'cutout.png', { type: 'image/png' })); }}>Keep cut-out</Button>
              </Group>
            </Group>
          </Stack>
        )}
      </Modal>

      <Group>
        <Button loading={wear.isPending} onClick={() => wear.mutate()}>Wore it today</Button>
        {item.status === 'active'
          ? <Button variant="default" loading={setStatus.isPending} onClick={() => setStatus.mutate('retire')}>Retire</Button>
          : <Button variant="default" loading={setStatus.isPending} onClick={() => setStatus.mutate('restore')}>Restore</Button>}
        {item.status === 'retired' && <Badge color="gray" variant="light">Retired</Badge>}
        {item.status === 'retired' && (
          <Button variant="subtle" color="red" loading={del.isPending}
            onClick={() => { if (window.confirm(`Delete "${item.name}" for good? This cannot be undone. Only items that were never worn and are in no outfit can be deleted.`)) del.mutate(); }}>
            Delete
          </Button>
        )}
      </Group>
      <Text size="sm" c="dimmed">Worn {item.worn_count} {item.worn_count === 1 ? 'time' : 'times'}{item.last_worn_on ? `, last on ${item.last_worn_on}` : ''}.</Text>

      <Stack gap={4}>
        <Title order={5}>Outfits</Title>
        {outfitsWithItem.length === 0 && <Text size="sm" c="dimmed">Not in any outfit.</Text>}
        <Group gap={6}>
          {outfitsWithItem.map((o) => onOpenOutfit
            ? <Button key={o.id} variant="light" size="compact-sm" radius="xl" onClick={() => onOpenOutfit(o.id)}>{outfitName(o)}</Button>
            : <Badge key={o.id} variant="light">{outfitName(o)}</Badge>)}
        </Group>
      </Stack>

      <Stack gap={4}>
        <Title order={5}>Recent wear</Title>
        {item.wear_log.length === 0 && <Text size="sm" c="dimmed">Not worn yet.</Text>}
        {item.wear_log.map((w) => (
          <Text key={w.id} size="sm">
            {w.worn_on}{w.outfit_id ? ` · as part of outfit ${w.outfit_id}` : ''}{w.note ? ` · ${w.note}` : ''}
          </Text>
        ))}
      </Stack>
      {allItems.isError && <Text size="xs" c="dimmed">Could not load outfit photos.</Text>}
    </Stack>
    <Stack gap="md">
      <Title order={5}>Details</Title>
      <ItemForm item={item} saving={save.isPending} onSave={(patch) => save.mutate(patch)} />
    </Stack>
    </SimpleGrid>
  );
}

function ItemForm({ item, saving, onSave }: { item: ItemDetail; saving: boolean; onSave: (patch: Record<string, unknown>) => void }) {
  const saved = formOf(item);
  const [form, setForm] = useState<Form>(saved);
  const facets = useFacets();
  const patch = changesOf(form, saved);
  const dirty = Object.keys(patch).length > 0;
  const nameMissing = form.name.trim() === '';
  useDirtyGuard(dirty);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v } as Form));
  const suggest = (list: keyof Facets) => names((facets.data?.[list] as Count[] | undefined));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (dirty && !nameMissing) onSave(patch);
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <TextInput label="Name" required value={form.name} onChange={(e) => set('name', e.currentTarget.value)} error={nameMissing ? 'A name is needed.' : undefined} />
        <Autocomplete label="Category" data={suggest('categories')} value={form.category} onChange={(v) => set('category', v)} />
        <TagsInput label="Colours" data={suggest('colours')} value={form.colours} onChange={(v) => set('colours', v)} />
        <TagsInput label="Occasions" data={suggest('occasions')} value={form.occasions} onChange={(v) => set('occasions', v)} />
        <TagsInput label="Fabrics" value={form.fabrics} onChange={(v) => set('fabrics', v)} />
        <TagsInput label="Tags" data={suggest('tags')} value={form.tags} onChange={(v) => set('tags', v)} />
        <Group grow>
          <TextInput label="Size" value={form.size} onChange={(e) => set('size', e.currentTarget.value)} />
          <TextInput label="Brand" value={form.brand} onChange={(e) => set('brand', e.currentTarget.value)} />
          <NumberInput label="Price" min={0} decimalScale={2} value={form.price} onChange={(v) => set('price', v)} />
        </Group>
        <Textarea label="Notes" autosize minRows={2} value={form.notes} onChange={(e) => set('notes', e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button type="submit" disabled={!dirty || nameMissing} loading={saving}>Save</Button>
        </Group>
      </Stack>
    </form>
  );
}

export function AddItemModal({ opened, onClose, onCreated }: { opened: boolean; onClose: () => void; onCreated: (id: number) => void }) {
  const facets = useFacets();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (body: { name: string; category?: string }) => api<WardrobeItem>('/wardrobe/items', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (item) => { setName(''); setCategory(''); setError(null); onCreated(item.id); },
    onError: (e) => setError(errorText(e)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    create.mutate(category.trim() ? { name: name.trim(), category: category.trim() } : { name: name.trim() });
  };
  return (
    <Modal opened={opened} onClose={onClose} title="Add an item">
      <form onSubmit={submit}>
        <Stack gap="sm">
          <TextInput label="Name" required autoFocus value={name} onChange={(e) => setName(e.currentTarget.value)} error={error ?? undefined} />
          <Autocomplete label="Category" data={names(facets.data?.categories)} value={category} onChange={setCategory} />
          <Text size="xs" c="dimmed">You can add a photo once the item is created.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={!name.trim()}>Add item</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
