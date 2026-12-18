import { Badge, Button, Chip, Group, Select, Stack, Table, Text, UnstyledButton } from '@mantine/core';
import { IconArrowDown, IconArrowUp, IconSelector } from '@tabler/icons-react';
import { useMemo, useState } from 'react';

export interface Job { id: number; date: string; miles: number | null; category: string; shop: string | null; cost: number | null; parts?: string | null; notes?: string | null; actor: string }
type Key = 'date' | 'category' | 'miles' | 'cost';

const words = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n % 1 ? 2 : 0 });

// The service records as a table: sort by any column, narrow by kind and year, and see what the visible rows cost.
export function ServiceHistory({ rows, onEdit, onDelete }: { rows: Job[]; onEdit: (j: Job) => void; onDelete: (j: Job) => void }) {
  const [kind, setKind] = useState<string | null>(null);
  const [year, setYear] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: 'date', dir: -1 });
  const kinds = useMemo(() => [...new Set(rows.map((r) => r.category))].sort(), [rows]);
  const years = useMemo(() => [...new Set(rows.map((r) => r.date.slice(0, 4)))].sort().reverse(), [rows]);
  const shown = useMemo(() => {
    const keep = rows.filter((r) => (!kind || r.category === kind) && (!year || r.date.startsWith(year)));
    const at = (r: Job) => (sort.key === 'date' ? r.date : sort.key === 'category' ? r.category : sort.key === 'miles' ? r.miles : r.cost);
    // Rows without a value sort last in either direction.
    return keep.sort((a, b) => {
      const x = at(a), y = at(b);
      if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || b.date.localeCompare(a.date);
    });
  }, [rows, kind, year, sort]);
  const total = shown.reduce((n, r) => n + (r.cost ?? 0), 0);
  const perKind = useMemo(() => {
    const m = new Map<string, { n: number; cost: number }>();
    for (const r of shown) m.set(r.category, { n: (m.get(r.category)?.n ?? 0) + 1, cost: (m.get(r.category)?.cost ?? 0) + (r.cost ?? 0) });
    return [...m].sort((a, b) => b[1].cost - a[1].cost);
  }, [shown]);
  const head = (key: Key, label: string, right = false) => {
    const on = sort.key === key;
    const Icon = !on ? IconSelector : sort.dir === 1 ? IconArrowUp : IconArrowDown;
    return (
      <Table.Th key={key} ta={right ? 'right' : undefined} aria-sort={on ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
        <UnstyledButton onClick={() => setSort({ key, dir: on ? (sort.dir === 1 ? -1 : 1) : key === 'category' ? 1 : -1 })} fw={600} fz="sm">
          <Group gap={2} wrap="nowrap" justify={right ? 'flex-end' : undefined}>{label}<Icon size={14} opacity={on ? 1 : 0.4} /></Group>
        </UnstyledButton>
      </Table.Th>
    );
  };
  if (!rows.length) return <Text size="sm" c="dimmed">No service logged yet.</Text>;
  return (
    <Stack gap="sm">
      <Group gap="xs">
        <Chip.Group multiple={false} value={kind ?? ''} onChange={(v) => setKind(v === kind || !v ? null : (v as string))}>
          <Group gap={6}>{kinds.map((k) => <Chip key={k} value={k} size="xs" variant="light">{words(k)}</Chip>)}</Group>
        </Chip.Group>
        {years.length > 1 && <Select size="xs" w={100} placeholder="All years" aria-label="Year" clearable data={years} value={year} onChange={setYear} />}
      </Group>
      <Group gap="xs" align="baseline">
        <Text fw={700} size="lg" style={{ fontVariantNumeric: 'tabular-nums' }}>{money(total)}</Text>
        <Text size="sm" c="dimmed">{shown.length} of {rows.length} {rows.length === 1 ? 'record' : 'records'}</Text>
        {!kind && perKind.slice(0, 4).map(([k, v]) => <Badge key={k} variant="light" color="gray" tt="none">{words(k)} {money(v.cost)}</Badge>)}
      </Group>
      <Table.ScrollContainer minWidth={520}>
        <Table verticalSpacing={6} horizontalSpacing="sm" highlightOnHover>
          <Table.Thead><Table.Tr>{head('date', 'Date')}{head('category', 'Work')}{head('miles', 'Miles', true)}{head('cost', 'Cost', true)}<Table.Th /></Table.Tr></Table.Thead>
          <Table.Tbody>
            {shown.map((j) => (
              <Table.Tr key={j.id}>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>{j.date}</Table.Td>
                <Table.Td>
                  <Text size="sm" fw={500}>{words(j.category)}</Text>
                  {(j.shop || j.parts) && <Text size="xs" c="dimmed" lineClamp={1}>{[j.shop, j.parts].filter(Boolean).join(' · ')}</Text>}
                </Table.Td>
                <Table.Td ta="right" style={{ fontVariantNumeric: 'tabular-nums' }}>{j.miles != null ? j.miles.toLocaleString() : '-'}</Table.Td>
                <Table.Td ta="right" style={{ fontVariantNumeric: 'tabular-nums' }}>{j.cost != null ? money(j.cost) : '-'}</Table.Td>
                <Table.Td><Group gap={2} wrap="nowrap" justify="flex-end"><Button size="compact-xs" variant="subtle" onClick={() => onEdit(j)}>Edit</Button><Button size="compact-xs" variant="subtle" color="red" onClick={() => onDelete(j)}>Delete</Button></Group></Table.Td>
              </Table.Tr>
            ))}
            {!shown.length && <Table.Tr><Table.Td colSpan={5}><Text size="sm" c="dimmed" ta="center">Nothing matches.</Text></Table.Td></Table.Tr>}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Stack>
  );
}
