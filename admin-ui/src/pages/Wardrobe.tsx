import { Alert, Badge, Button, Card, Group, Select, SimpleGrid, Stack, Switch, Tabs, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconPlus, IconSearch } from '@tabler/icons-react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { errorText, options, Photo, useFacets, WardrobeItem } from './wardrobeShared';
import { AddItemModal, ItemDrawer } from './WardrobeItem';
import { OutfitsTab } from './WardrobeOutfits';
import { SuggestionsTab, usePendingCount } from './WardrobeSuggestions';
import { StatsFilter, StatsTab } from './WardrobeStats';

// The wardrobe: items with their photos, and outfits. /wardrobe/:id opens that item's drawer over whichever tab is showing.
const PAGE = 48;
const STATUSES = [{ value: 'active', label: 'Active' }, { value: 'retired', label: 'Retired' }];

export function Wardrobe() {
  const { id, oid } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const facets = useFacets();
  const waiting = usePendingCount().data?.pending ?? 0;
  const [tab, setTab] = useState<string | null>('stats');
  const [search, setSearch] = useState('');
  const [term] = useDebouncedValue(search, 250);
  const [category, setCategory] = useState<string | null>(null);
  const [colour, setColour] = useState<string | null>(null);
  const [occasion, setOccasion] = useState<string | null>(null);
  const [status, setStatus] = useState<string>('active');
  const [neverWorn, setNeverWorn] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  // ?new=1 (the command palette's Add wardrobe item) opens the add form.
  const [params, setParams] = useSearchParams();
  const adding = params.get('new') === '1';
  const setAdding = (on: boolean) => setParams(on ? { new: '1' } : {}, { replace: true });

  const qs = new URLSearchParams({ limit: String(PAGE), status });
  if (term.trim()) qs.set('q', term.trim());
  if (category) qs.set('category', category);
  if (colour) qs.set('colour', colour);
  if (occasion) qs.set('occasion', occasion);
  if (neverWorn) qs.set('never_worn', 'true');
  if (missing) qs.set('missing', missing);

  const items = useInfiniteQuery({
    queryKey: ['wardrobe', 'items', qs.toString()],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<{ items: WardrobeItem[]; total: number }>(`/wardrobe/items?${qs}&offset=${pageParam}`),
    getNextPageParam: (last, pages) => {
      const seen = pages.reduce((n, p) => n + p.items.length, 0);
      return seen < last.total ? seen : undefined;
    },
  });

  const all = items.data?.pages.flatMap((p) => p.items) ?? [];
  const total = items.data?.pages[0]?.total ?? 0;

  // From the Stats tab: open Items with exactly that filter.
  const showItems = (f: StatsFilter) => {
    setSearch(f.q ?? '');
    setCategory(f.category ?? null);
    setColour(f.colour ?? null);
    setOccasion(f.occasion ?? null);
    setMissing(f.missing ?? null);
    setNeverWorn(Boolean(f.neverWorn));
    setStatus('active');
    setTab('items');
  };

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={2}>Wardrobe</Title>
          <Text c="dimmed" size="sm">Clothes and outfits you own. Names and notes are shown as plain text.</Text>
        </div>
        <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>Add item</Button>
      </Group>

      <Tabs value={oid ? 'outfits' : tab} onChange={(v) => { setTab(v); if (oid) navigate('/wardrobe'); }}>
        <Tabs.List>
          <Tabs.Tab value="stats">Stats</Tabs.Tab>
          <Tabs.Tab value="items">Items</Tabs.Tab>
          <Tabs.Tab value="outfits">Outfits</Tabs.Tab>
          <Tabs.Tab value="suggestions" rightSection={waiting ? <Badge size="sm" circle={waiting < 10} color="yellow" variant="filled">{waiting}</Badge> : null}>Suggestions</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="stats" pt="md">
          <StatsTab onFilter={showItems} onOpenItem={(itemId) => navigate(`/wardrobe/${itemId}`)} onOpenOutfit={(outfitId) => navigate(`/wardrobe/outfit/${outfitId}`)} />
        </Tabs.Panel>

        <Tabs.Panel value="items" pt="md">
          <Stack gap="md">
            <Group align="flex-end" wrap="wrap">
              <TextInput label="Search" placeholder="Name, colour, brand, tags…" leftSection={<IconSearch size={16} />} value={search} onChange={(e) => setSearch(e.currentTarget.value)} w={240} />
              <Select label="Category" placeholder="All" clearable searchable data={options(facets.data?.categories)} value={category} onChange={setCategory} w={180} />
              <Select label="Colour" placeholder="All" clearable searchable data={options(facets.data?.colours)} value={colour} onChange={setColour} w={160} />
              <Select label="Occasion" placeholder="All" clearable searchable data={options(facets.data?.occasions)} value={occasion} onChange={setOccasion} w={160} />
              <Select label="Status" data={STATUSES} value={status} onChange={(v) => setStatus(v ?? 'active')} w={130} />
              <Select label="Needs details" placeholder="Any" clearable w={170} value={missing} onChange={setMissing}
                data={(['brand', 'size', 'price', 'fabrics'] as const).map((f) => ({ value: f, label: `No ${f === 'fabrics' ? 'fabric' : f}${facets.data?.missing ? ` (${facets.data.missing[f] ?? 0})` : ''}` }))} />
              <Switch label="Never worn" checked={neverWorn} onChange={(e) => setNeverWorn(e.currentTarget.checked)} mb={6} />
            </Group>

            {items.isError && <Alert color="red">{errorText(items.error)}</Alert>}
            <Text size="sm" c="dimmed">{items.isPending ? 'Loading…' : `${total} ${total === 1 ? 'item' : 'items'}`}</Text>

            <SimpleGrid cols={{ base: 2, xs: 3, sm: 4, md: 5, lg: 6 }} spacing="md">
              {all.map((item) => <ItemCard key={item.id} item={item} onOpen={() => navigate(`/wardrobe/${item.id}`)} />)}
            </SimpleGrid>
            {!items.isPending && !items.isError && all.length === 0 && <Text c="dimmed">No items match these filters.</Text>}

            {items.hasNextPage && (
              <Group justify="center">
                <Button variant="default" loading={items.isFetchingNextPage} onClick={() => items.fetchNextPage()}>Load more</Button>
              </Group>
            )}
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="suggestions" pt="md">
          <SuggestionsTab onOpenItem={(itemId) => navigate(`/wardrobe/${itemId}`)} onOpenOutfit={(outfitId) => navigate(`/wardrobe/outfit/${outfitId}`)} />
        </Tabs.Panel>

        <Tabs.Panel value="outfits" pt="md">
          <OutfitsTab onOpenItem={(itemId) => navigate(`/wardrobe/${itemId}`)} onOpenOutfit={(outfitId) => navigate(`/wardrobe/outfit/${outfitId}`)} routeId={oid ? Number(oid) : undefined} onRouteClose={() => navigate('/wardrobe')} />
        </Tabs.Panel>
      </Tabs>

      <AddItemModal
        opened={adding}
        onClose={() => setAdding(false)}
        onCreated={(newId) => {
          setAdding(false);
          qc.invalidateQueries({ queryKey: ['wardrobe'] });
          navigate(`/wardrobe/${newId}`);
        }}
      />
      {id && <ItemDrawer id={Number(id)} onClose={() => navigate('/wardrobe')} onOpenOutfit={(o) => navigate(`/wardrobe/outfit/${o}`)} />}
    </Stack>
  );
}

function ItemCard({ item, onOpen }: { item: WardrobeItem; onOpen: () => void }) {
  return (
    <UnstyledButton onClick={onOpen} style={{ display: 'block', textAlign: 'left', width: '100%' }}>
      <Card withBorder padding="xs" h="100%">
        <Photo name={item.photo} alt={item.name} h={150} />
        <Text fw={500} size="sm" mt="xs" lineClamp={1}>{item.name}</Text>
        <Text size="xs" c="dimmed">{item.category || 'No category'} · worn {item.worn_count}×</Text>
        <Group gap={4} mt={4}>
          {item.worn_count === 0 && <Badge size="xs" variant="light" color="yellow">Never worn</Badge>}
          {item.status === 'retired' && <Badge size="xs" variant="light" color="gray">Retired</Badge>}
        </Group>
      </Card>
    </UnstyledButton>
  );
}
