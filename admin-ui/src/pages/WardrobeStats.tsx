import { BarChart } from '@mantine/charts';
import { Alert, Anchor, Card, Group, Loader, Progress, SimpleGrid, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { errorText, Photo } from './wardrobeShared';

// The wardrobe at a glance. Everything here is worked out from the items as they are: a new category, brand or tag
// shows up by itself. Clicking a value opens the Items tab with that filter.

type Light = { id: number; name: string; category: string | null; photo: string | null; worn_count: number; last_worn_on: string | null };
type Insights = {
  totals: { active: number; retired: number; outfits: number; never_worn: number; with_photo: number; wears: number };
  breakdowns: { field: string; label: string; distinct: number; values: { name: string; count: number }[]; other_items: number }[];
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

const money = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });

function Tile({ label, value, onClick }: { label: string; value: string | number; onClick?: () => void }) {
  const body = (
    <Card withBorder padding="sm">
      <Text size="xs" c="dimmed">{label}</Text>
      <Title order={3}>{value}</Title>
    </Card>
  );
  return onClick ? <UnstyledButton onClick={onClick} style={{ display: 'block', width: '100%' }}>{body}</UnstyledButton> : body;
}

function ItemStrip({ title, items, onOpenItem, note }: { title: string; items: Light[]; onOpenItem: (id: number) => void; note: (i: Light) => string }) {
  if (items.length === 0) return null;
  return (
    <Stack gap="xs">
      <Title order={5}>{title}</Title>
      <SimpleGrid cols={{ base: 2, xs: 3, md: 4 }} spacing="sm">
        {items.map((i) => (
          <UnstyledButton key={i.id} onClick={() => onOpenItem(i.id)} style={{ display: 'block', textAlign: 'left' }}>
            <Card withBorder padding="xs">
              <Photo name={i.photo} alt={i.name} h={110} />
              <Text size="sm" fw={500} lineClamp={1} mt={4}>{i.name}</Text>
              <Text size="xs" c="dimmed">{note(i)}</Text>
            </Card>
          </UnstyledButton>
        ))}
      </SimpleGrid>
    </Stack>
  );
}

export function StatsTab({ onFilter, onOpenItem }: { onFilter: (f: StatsFilter) => void; onOpenItem: (id: number) => void }) {
  const q = useQuery({ queryKey: ['wardrobe', 'insights'], queryFn: () => api<Insights>('/wardrobe/insights') });
  if (q.isPending) return <Group justify="center" p="xl"><Loader size="sm" /></Group>;
  if (q.isError) return <Alert color="red">{errorText(q.error)}</Alert>;
  const d = q.data;
  const t = d.totals;
  if (t.active === 0) return <Text c="dimmed">Nothing to show yet: add some items first.</Text>;

  const missing = Object.entries(d.gaps.missing).filter(([, n]) => n > 0);
  const anyMonth = d.wears_by_month.some((m) => m.wears > 0);

  return (
    <Stack gap="lg">
      <SimpleGrid cols={{ base: 2, xs: 3, md: 6 }} spacing="sm">
        <Tile label="Items" value={t.active} />
        <Tile label="Outfits" value={t.outfits} />
        <Tile label="Never worn" value={t.never_worn} onClick={t.never_worn ? () => onFilter({ neverWorn: true }) : undefined} />
        <Tile label="Wears logged" value={t.wears} />
        <Tile label="With photo" value={`${t.with_photo}/${t.active}`} />
        <Tile label="Retired" value={t.retired} />
      </SimpleGrid>

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        {d.breakdowns.map((b) => {
          const pick = FILTERABLE[b.field];
          const top = b.values[0]?.count || 1;
          return (
            <Card key={b.field} withBorder padding="md">
              <Group justify="space-between" mb="xs">
                <Title order={5}>{b.label}</Title>
                <Text size="xs" c="dimmed">{b.distinct} {b.distinct === 1 ? 'value' : 'values'}</Text>
              </Group>
              <Stack gap={6}>
                {b.values.map((v) => (
                  <div key={v.name}>
                    <Group justify="space-between" gap="xs">
                      {pick
                        ? <Anchor component="button" type="button" size="sm" onClick={() => onFilter(pick(v.name))}>{v.name}</Anchor>
                        : <Text size="sm">{v.name}</Text>}
                      <Text size="sm" c="dimmed">{v.count}</Text>
                    </Group>
                    <Progress value={(v.count / top) * 100} size="sm" />
                  </div>
                ))}
                {b.other_items > 0 && <Text size="xs" c="dimmed">…and {b.other_items} more item{b.other_items === 1 ? '' : 's'} with other values</Text>}
              </Stack>
            </Card>
          );
        })}
      </SimpleGrid>

      {anyMonth && (
        <Card withBorder padding="md">
          <Title order={5} mb="xs">Wears per month</Title>
          <BarChart h={180} data={d.wears_by_month} dataKey="month" series={[{ name: 'wears', color: 'blue.6' }]} tickLine="y" />
        </Card>
      )}

      <ItemStrip title="Most worn" items={d.most_worn} onOpenItem={onOpenItem} note={(i) => `${i.worn_count}× · last ${i.last_worn_on ?? '—'}`} />
      <ItemStrip title="Never worn (oldest first)" items={d.never_worn_items} onOpenItem={onOpenItem} note={(i) => i.category ?? 'No category'} />

      {d.most_worn_outfits.length > 0 && (
        <Stack gap={4}>
          <Title order={5}>Most worn outfits</Title>
          {d.most_worn_outfits.map((o) => <Text key={o.id} size="sm">{o.name || `Outfit ${o.id}`} <Text span c="dimmed">· {o.worn_count}× · last {o.last_worn_on ?? '—'}</Text></Text>)}
        </Stack>
      )}

      {missing.length > 0 && (
        <Card withBorder padding="md">
          <Title order={5} mb="xs">Missing details</Title>
          <Stack gap={6}>
            {missing.map(([field, n]) => (
              <div key={field}>
                <Group justify="space-between" gap="xs">
                  <Anchor component="button" type="button" size="sm" onClick={() => onFilter({ missing: field })}>{field}</Anchor>
                  <Text size="sm" c="dimmed">{n} of {d.gaps.of} items</Text>
                </Group>
                <Progress value={(n / d.gaps.of) * 100} size="sm" color="yellow" />
              </div>
            ))}
          </Stack>
        </Card>
      )}

      {d.spend.priced_items > 0 && (
        <Card withBorder padding="md">
          <Title order={5} mb="xs">Spend</Title>
          <Text size="sm">{money(d.spend.total)} across {d.spend.priced_items} priced item{d.spend.priced_items === 1 ? '' : 's'}{d.spend.average != null ? ` · average ${money(d.spend.average)}` : ''}.</Text>
          {d.spend.priced_items < t.active && <Text size="xs" c="dimmed">{t.active - d.spend.priced_items} items have no price, so these figures cover only part of the wardrobe.</Text>}
        </Card>
      )}
      {d.spend.best_cost_per_wear.length > 0 && (
        <ItemStrip title="Best cost per wear" items={d.spend.best_cost_per_wear} onOpenItem={onOpenItem} note={(i) => `${money((i as Light & { cost_per_wear: number }).cost_per_wear)} per wear`} />
      )}
    </Stack>
  );
}
