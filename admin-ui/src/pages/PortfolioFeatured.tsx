import { ActionIcon, Badge, Button, Card, Group, Image, Select, Stack, Text } from '@mantine/core';
import { IconArrowDown, IconArrowUp, IconStar, IconStarOff, IconX } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { toast } from '../components/records';
import { EmptyState } from '../components/ui';

interface Item { public_id: number | null; title: string; image: string | null; shown: boolean; featured: number | null }
const MAX = 12;
const VR = 3; // the VR atrium shows this many

const order = (items: Item[]) => items.filter((x) => x.featured).sort((a, b) => a.featured! - b.featured!);

function useSave() {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const save = async (ids: (number | null)[], done = 'Saved') => {
    setBusy(true);
    try { await api('/portfolio/featured', { method: 'PUT', body: JSON.stringify({ ids }) }); toast(done); } catch (e) { toast((e as Error).message, 'red'); }
    await client.invalidateQueries({ queryKey: ['portfolio'] });
    setBusy(false);
  };
  return { busy, save };
}

// In an entry's window: feature it (last in the order) or take it off.
export function FeatureButton({ x, items }: { x: Item; items: Item[] }) {
  const { busy, save } = useSave();
  const ids = order(items).map((i) => i.public_id);
  if (!x.shown && !x.featured) return null;
  return x.featured
    ? <Button mb="sm" size="xs" variant="light" color="yellow" leftSection={<IconStarOff size={14} />} loading={busy} onClick={() => save(ids.filter((id) => id !== x.public_id), 'No longer featured')}>Remove from featured</Button>
    : <Button mb="sm" size="xs" variant="default" leftSection={<IconStar size={14} />} loading={busy} disabled={ids.length >= MAX} onClick={() => save([...ids, x.public_id], 'Featured')}>Feature</Button>;
}

// The Featured tab: the order, and a picker to add one.
export function PortfolioFeatured({ items, thumbOf }: { items: Item[]; thumbOf: (address: string | null) => string | null }) {
  const { busy, save } = useSave();
  const list = order(items);
  const ids = list.map((x) => x.public_id);
  const move = (i: number, by: number) => { const next = [...ids]; [next[i], next[i + by]] = [next[i + by], next[i]]; save(next); };
  // Hidden ones are skipped on the website, so the atrium counts only the shown.
  const atrium = new Set(list.filter((x) => x.shown).slice(0, VR).map((x) => x.public_id));
  return (
    <Stack>
      <Text size="sm" c="dimmed">The first {VR} go in the entrance hall of the new VR gallery, once that is live. Up to {MAX} can be picked.</Text>
      <Select label="Add an entry" placeholder={ids.length >= MAX ? 'The list is full' : 'Search by title'} searchable disabled={busy || ids.length >= MAX} value={null} w={{ base: '100%', sm: 420 }}
        data={items.filter((x) => x.shown && !x.featured).map((x) => ({ value: String(x.public_id), label: x.title }))} onChange={(v) => { if (v) save([...ids, Number(v)], 'Featured'); }} />
      {!list.length && <Card><EmptyState icon={IconStar}>Nothing is featured yet.</EmptyState></Card>}
      {list.map((x, i) => {
        const src = thumbOf(x.image);
        return (
          <Card key={x.public_id} padding="xs">
            <Group wrap="nowrap" gap="sm">
              <Text fw={600} w={24} ta="center">{i + 1}</Text>
              {src && <div style={{ width: 64, height: 48, flexShrink: 0, borderRadius: 6, overflow: 'hidden' }}><Image src={src} alt="" w="100%" h="100%" fit="cover" /></div>}
              <div style={{ flex: 1, minWidth: 0 }}>
                <Text size="sm" fw={600} lineClamp={2}>{x.title}</Text>
                {!x.shown ? <Badge size="xs" variant="light" color="gray" tt="none">Hidden, so skipped</Badge> : atrium.has(x.public_id) && <Badge size="xs" variant="light" color="yellow" tt="none">VR entrance hall</Badge>}
              </div>
              <Group gap={4} wrap="nowrap">
                <ActionIcon variant="default" aria-label={`Move ${x.title} up`} disabled={busy || i === 0} onClick={() => move(i, -1)}><IconArrowUp size={16} /></ActionIcon>
                <ActionIcon variant="default" aria-label={`Move ${x.title} down`} disabled={busy || i === list.length - 1} onClick={() => move(i, 1)}><IconArrowDown size={16} /></ActionIcon>
                <ActionIcon variant="light" color="red" aria-label={`Remove ${x.title} from featured`} disabled={busy} onClick={() => save(ids.filter((id) => id !== x.public_id), 'No longer featured')}><IconX size={16} /></ActionIcon>
              </Group>
            </Group>
          </Card>
        );
      })}
    </Stack>
  );
}
