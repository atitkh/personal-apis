import { BarChart, DonutChart } from '@mantine/charts';
import { Alert, Badge, Box, Card, Grid, Group, Loader, RingProgress, SimpleGrid, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconCalendarStats, IconCoin, IconHanger, IconHourglassEmpty, IconPhoto, IconShirt } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { ReactNode } from 'react';
import { api } from '../api';
import { EmptyState, SectionCard, StatCard } from '../components/ui';
import { errorText, Photo } from './wardrobeShared';

// The wardrobe at a glance. Everything here is worked out from the items as they are: a new category, brand or tag
// shows up by itself, in the style that fits how many values it has. Clicking a value opens the Items tab filtered to it.

type Light = { id: number; name: string; category: string | null; photo: string | null; worn_count: number; last_worn_on: string | null };
type Value = { name: string; count: number };
type Breakdown = { field: string; label: string; distinct: number; values: Value[]; other_items: number };
type Insights = {
  totals: { active: number; retired: number; outfits: number; never_worn: number; with_photo: number; wears: number };
  breakdowns: Breakdown[];
  most_worn: Light[];
  never_worn_items: Light[];
  most_worn_outfits: { id: number; name: string | null; worn_count: number; last_worn_on: string | null }[];
  wears_by_month: { month: string; wears: number }[];
  gaps: { of: number; missing: Record<string, number> };
  spend: { priced_items: number; total: number; average: number | null; best_cost_per_wear: (Light & { price: number; cost_per_wear: number })[] };
};

export type StatsFilter = { category?: string; colour?: string; occasion?: string; q?: string; missing?: string; neverWorn?: boolean };

const FILTERABLE: Record<string, (v: string) => StatsFilter> = {
  category: (v) => ({ category: v }),
  colours: (v) => ({ colour: v }),
  occasions: (v) => ({ occasion: v }),
  tags: (v) => ({ q: v }),
};

const PALETTE = ['brand.6', 'teal.6', 'orange.5', 'grape.6', 'cyan.6', 'pink.5', 'lime.6', 'yellow.6'];
const cssVar = (c: string) => `var(--mantine-color-${c.replace('.', '-')})`;
const money = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);

// A colour name the browser knows ("navy", "off white" as "offwhite") becomes a real swatch; anything else stays neutral.
function swatch(name: string): string | null {
  const tries = [name, name.replace(/\s+/g, ''), name.split(/\s+/).pop() ?? ''];
  for (const t of tries) if (t && typeof CSS !== 'undefined' && CSS.supports('color', t)) return t;
  return null;
}

// A value that opens the Items tab filtered to it (plain text when the field has no filter).
function Pick({ onPick, children }: { onPick?: () => void; children: ReactNode }) {
  if (!onPick) return <>{children}</>;
  return <UnstyledButton onClick={onPick} className="wardrobe-pick" style={{ minWidth: 0, textAlign: 'left' }}>{children}</UnstyledButton>;
}

function RankBars({ values, onPick, color = 'brand' }: { values: Value[]; onPick?: (v: string) => void; color?: string }) {
  const top = values[0]?.count || 1;
  return (
    <Stack gap={10}>
      {values.map((v) => (
        <Box key={v.name}>
          <Group justify="space-between" gap="xs" wrap="nowrap" mb={4}>
            <Pick onPick={onPick ? () => onPick(v.name) : undefined}><Text size="sm" fw={500} truncate>{v.name}</Text></Pick>
            <Text size="sm" c="dimmed" fw={500}>{v.count}</Text>
          </Group>
          <Box h={6} style={{ borderRadius: 4, background: 'var(--mantine-color-default-border)', overflow: 'hidden' }}>
            <Box h={6} style={{ width: `${Math.max(4, (v.count / top) * 100)}%`, borderRadius: 4, background: `var(--mantine-color-${color}-6)` }} />
          </Box>
        </Box>
      ))}
    </Stack>
  );
}

function Chips({ values, onPick }: { values: Value[]; onPick?: (v: string) => void }) {
  const top = values[0]?.count || 1;
  return (
    <Group gap={8}>
      {values.map((v) => (
        <UnstyledButton key={v.name} onClick={onPick ? () => onPick(v.name) : undefined} disabled={!onPick}>
          <Badge variant="light" size={v.count >= top * 0.6 ? 'lg' : 'md'} radius="xl" tt="none" fw={500}
            rightSection={<Text span size="xs" c="dimmed" fw={600}>{v.count}</Text>}>
            {v.name}
          </Badge>
        </UnstyledButton>
      ))}
    </Group>
  );
}

function Swatches({ values, onPick }: { values: Value[]; onPick?: (v: string) => void }) {
  return (
    <Group gap="md">
      {values.map((v) => {
        const c = swatch(v.name);
        return (
          <Tooltip key={v.name} label={`${v.name} · ${v.count}`} withArrow>
            <UnstyledButton onClick={onPick ? () => onPick(v.name) : undefined} className="wardrobe-swatch" style={{ textAlign: 'center', width: 52 }}>
              <Box mx="auto" w={34} h={34} style={{ borderRadius: '50%', background: c ?? 'var(--mantine-color-default-hover)', border: '2px solid var(--mantine-color-default-border)', boxShadow: 'var(--mantine-shadow-xs)' }} />
              <Text size="xs" mt={4} lh={1.1} truncate>{v.name}</Text>
              <Text size="xs" c="dimmed" fw={600}>{v.count}</Text>
            </UnstyledButton>
          </Tooltip>
        );
      })}
    </Group>
  );
}

function Category({ b, onPick }: { b: Breakdown; onPick?: (v: string) => void }) {
  const total = b.values.reduce((n, v) => n + v.count, 0) + b.other_items;
  const top = b.values.slice(0, 7);
  const rest = total - top.reduce((n, v) => n + v.count, 0);
  const rows = [...top.map((v, i) => ({ ...v, color: PALETTE[i % PALETTE.length] })), ...(rest > 0 ? [{ name: 'Other', count: rest, color: 'gray.5' }] : [])];
  return (
    <Group gap="xl" justify="center" wrap="wrap" mih={220}>
      <DonutChart data={rows.map((r) => ({ name: r.name, value: r.count, color: r.color }))} size={190} thickness={26} paddingAngle={2}
        withTooltip tooltipDataSource="segment" chartLabel={`${total}`} />
      <Stack gap={6} style={{ minWidth: 150 }}>
        {rows.map((r) => (
          <Group key={r.name} gap={8} wrap="nowrap" justify="space-between">
            <Group gap={8} wrap="nowrap" style={{ minWidth: 0 }}>
              <Box w={10} h={10} style={{ borderRadius: 3, background: cssVar(r.color), flex: 'none' }} />
              <Pick onPick={onPick && r.name !== 'Other' ? () => onPick(r.name) : undefined}><Text size="sm" truncate>{r.name}</Text></Pick>
            </Group>
            <Text size="sm" c="dimmed" fw={500}>{r.count} <Text span size="xs">· {pct(r.count, total)}%</Text></Text>
          </Group>
        ))}
      </Stack>
    </Group>
  );
}

function ItemTile({ item, note, rank, onOpen }: { item: Light; note: string; rank?: number; onOpen: () => void }) {
  return (
    <UnstyledButton onClick={onOpen} className="wardrobe-tile" style={{ display: 'block', textAlign: 'left' }}>
      <Card padding={0} style={{ overflow: 'hidden', position: 'relative' }}>
        {rank != null && <Badge size="sm" variant="filled" circle style={{ position: 'absolute', top: 8, left: 8, zIndex: 1 }}>{rank}</Badge>}
        <Photo name={item.photo} alt={item.name} h={150} />
        <Box p="xs">
          <Text size="sm" fw={600} lineClamp={1}>{item.name}</Text>
          <Text size="xs" c="dimmed" lineClamp={1}>{note}</Text>
        </Box>
      </Card>
    </UnstyledButton>
  );
}

function Strip({ title, description, items, note, onOpenItem }: { title: string; description?: string; items: Light[]; note: (i: Light) => string; onOpenItem: (id: number) => void }) {
  if (items.length === 0) return null;
  return (
    <SectionCard title={title} description={description}>
      <SimpleGrid cols={{ base: 2, xs: 3, md: 4, lg: 6 }} spacing="sm">
        {items.map((i, n) => <ItemTile key={i.id} item={i} note={note(i)} rank={n + 1} onOpen={() => onOpenItem(i.id)} />)}
      </SimpleGrid>
    </SectionCard>
  );
}

// How complete the details are: one bar per field that some items still lack.
function Health({ d, onFilter }: { d: Insights; onFilter: (f: StatsFilter) => void }) {
  const t = d.totals;
  const missing = Object.entries(d.gaps.missing).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const photoPct = pct(t.with_photo, t.active);
  return (
    <SectionCard title="Wardrobe health" description="How complete your items are">
      <Group align="flex-start" gap="xl" wrap="wrap">
        <Stack align="center" gap={4}>
          <RingProgress size={120} thickness={12} roundCaps sections={[{ value: photoPct, color: 'teal' }]}
            label={<Stack gap={0} align="center"><Text fw={700} fz={20} lh={1}>{photoPct}%</Text><Text size="xs" c="dimmed">photos</Text></Stack>} />
        </Stack>
        <Stack gap={10} style={{ flex: 1, minWidth: 200 }}>
          {missing.length === 0 && <Text size="sm" c="dimmed">Every item has its details.</Text>}
          {missing.map(([field, n]) => {
            const filled = pct(d.gaps.of - n, d.gaps.of);
            return (
              <UnstyledButton key={field} onClick={() => onFilter({ missing: field })} className="wardrobe-pick">
                <Group justify="space-between" gap="xs" mb={4}>
                  <Text size="sm" fw={500} tt="capitalize">{field}</Text>
                  <Text size="xs" c="dimmed">{n} missing · {filled}% filled</Text>
                </Group>
                <Box h={6} style={{ borderRadius: 4, background: 'var(--mantine-color-default-border)', overflow: 'hidden' }}>
                  <Box h={6} style={{ width: `${filled}%`, borderRadius: 4, background: 'var(--mantine-color-orange-5)' }} />
                </Box>
              </UnstyledButton>
            );
          })}
        </Stack>
      </Group>
    </SectionCard>
  );
}

export function StatsTab({ onFilter, onOpenItem, onOpenOutfit }: { onFilter: (f: StatsFilter) => void; onOpenItem: (id: number) => void; onOpenOutfit: (id: number) => void }) {
  const q = useQuery({ queryKey: ['wardrobe', 'insights'], queryFn: () => api<Insights>('/wardrobe/insights') });
  if (q.isPending) return <Group justify="center" p="xl"><Loader size="sm" /></Group>;
  if (q.isError) return <Alert color="red">{errorText(q.error)}</Alert>;
  const d = q.data;
  const t = d.totals;
  if (t.active === 0) return <EmptyState icon={IconShirt}>Nothing to show yet. Add some items and the numbers appear here.</EmptyState>;

  const by = (f: string) => d.breakdowns.find((b) => b.field === f);
  const pickOf = (f: string) => { const make = FILTERABLE[f]; return make ? (v: string) => onFilter(make(v)) : undefined; };
  const category = by('category');
  const colours = by('colours');
  const rest = d.breakdowns.filter((b) => b.field !== 'category' && b.field !== 'colours');
  // Few values or a long tail read better as chips; a handful of values as ranked bars.
  const isChips = (b: Breakdown) => b.field === 'tags' || b.distinct > 14 || b.distinct <= 2;
  const bars = rest.filter((b) => !isChips(b));
  const chips = rest.filter(isChips);
  const anyMonth = d.wears_by_month.some((m) => m.wears > 0);

  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }} spacing="md">
        <StatCard label="Items" value={t.active} detail={t.retired ? `${t.retired} retired` : 'all active'} icon={IconShirt} color="brand" />
        <StatCard label="Outfits" value={t.outfits} detail="saved combinations" icon={IconHanger} color="teal" />
        <StatCard label="Never worn" value={t.never_worn} detail={`${pct(t.never_worn, t.active)}% of your items`} icon={IconHourglassEmpty} color="orange"
          onClick={t.never_worn ? () => onFilter({ neverWorn: true }) : undefined} />
        <StatCard label="Wears logged" value={t.wears} detail={t.wears ? 'across items and outfits' : 'log one from an item'} icon={IconCalendarStats} color="grape" />
      </SimpleGrid>

      <Grid gutter="md">
        {category && (
          <Grid.Col span={{ base: 12, md: colours ? 7 : 12 }}>
            <SectionCard title="By category" description={`${category.distinct} categories`}>
              <Category b={category} onPick={pickOf('category')} />
            </SectionCard>
          </Grid.Col>
        )}
        {colours && (
          <Grid.Col span={{ base: 12, md: category ? 5 : 12 }}>
            <SectionCard title="Colours" description={`${colours.distinct} colours`}>
              <Swatches values={colours.values} onPick={pickOf('colours')} />
              {colours.other_items > 0 && <Text size="xs" c="dimmed" mt="sm">and {colours.other_items} more with other colours</Text>}
            </SectionCard>
          </Grid.Col>
        )}
      </Grid>

      {[bars, chips].map((group, g) => group.length > 0 && (
        <SimpleGrid key={g} cols={{ base: 1, md: 2 }} spacing="md">
          {group.map((b, i) => (
            <Box key={b.field} style={group.length % 2 === 1 && i === group.length - 1 ? { gridColumn: '1 / -1' } : undefined}>
              <SectionCard title={`${b.label}${b.label.endsWith('s') ? '' : 's'}`} description={`${b.distinct} ${b.distinct === 1 ? 'value' : 'different values'}`}>
                {g === 1
                  ? <Chips values={b.values} onPick={pickOf(b.field)} />
                  : <RankBars values={b.values} onPick={pickOf(b.field)} color={b.field === 'occasions' ? 'teal' : 'brand'} />}
                {b.other_items > 0 && <Text size="xs" c="dimmed" mt="sm">and {b.other_items} more item{b.other_items === 1 ? '' : 's'} with other values</Text>}
              </SectionCard>
            </Box>
          ))}
        </SimpleGrid>
      ))}

      <Grid gutter="md">
        <Grid.Col span={{ base: 12, md: 7 }}>
          <Health d={d} onFilter={onFilter} />
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 5 }}>
          <SectionCard title="Wear activity" description="Wears per month, last 12 months">
            {anyMonth
              ? <BarChart h={190} data={d.wears_by_month} dataKey="month" series={[{ name: 'wears', color: 'brand.6' }]} tickLine="y" withTooltip />
              : <EmptyState icon={IconCalendarStats} h={190}>No wears logged yet. Use "Wore it today" on an item or an outfit and this fills in.</EmptyState>}
          </SectionCard>
        </Grid.Col>
      </Grid>

      <Strip title="Most worn" description="By times worn" items={d.most_worn} onOpenItem={onOpenItem} note={(i) => `Worn ${i.worn_count}×${i.last_worn_on ? ` · last ${i.last_worn_on}` : ''}`} />
      <Strip title="Never worn" description="Oldest first: the ones to give a chance or let go" items={d.never_worn_items} onOpenItem={onOpenItem} note={(i) => i.category ?? 'No category'} />

      {d.most_worn_outfits.length > 0 && (
        <SectionCard title="Most worn outfits">
          <Stack gap={4}>
            {d.most_worn_outfits.map((o, n) => (
              <UnstyledButton key={o.id} onClick={() => onOpenOutfit(o.id)} className="wardrobe-row">
                <Group justify="space-between" wrap="nowrap">
                  <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
                    <Badge variant="light" circle>{n + 1}</Badge>
                    <Text size="sm" fw={500} truncate>{o.name || `Outfit ${o.id}`}</Text>
                  </Group>
                  <Text size="sm" c="dimmed">{o.worn_count}×{o.last_worn_on ? ` · ${o.last_worn_on}` : ''}</Text>
                </Group>
              </UnstyledButton>
            ))}
          </Stack>
        </SectionCard>
      )}

      {d.spend.priced_items > 0 && (
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="md">
          <StatCard label="Spend (priced items)" value={money(d.spend.total)} icon={IconCoin} color="yellow"
            detail={`${d.spend.priced_items} of ${t.active} items have a price`} />
          <StatCard label="Average price" value={d.spend.average != null ? money(d.spend.average) : '—'} icon={IconPhoto} color="cyan" detail="per priced item" />
        </SimpleGrid>
      )}
      <Strip title="Best cost per wear" description="Price divided by times worn" items={d.spend.best_cost_per_wear} onOpenItem={onOpenItem}
        note={(i) => `${money((i as Light & { cost_per_wear: number }).cost_per_wear)} per wear`} />
    </Stack>
  );
}
