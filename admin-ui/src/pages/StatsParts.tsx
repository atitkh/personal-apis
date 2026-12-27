import { Box, Card, Group, Progress, Stack, Text } from '@mantine/core';
import type { ReactNode } from 'react';

// Small pieces the Stats tabs share.
export const num = (n?: number) => Math.round(Number(n || 0)).toLocaleString();
export const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const none = (text: string) => <Text size="sm" c="dimmed">{text}</Text>;

export function Figure({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return (
    <Card>
      <Text size="sm" c="dimmed" fw={500}>{label}</Text>
      <Text fz={28} fw={700} lh={1.3}>{value}</Text>
      {detail && <Text size="xs" c="dimmed">{detail}</Text>}
    </Card>
  );
}

// "▲ 65% from the 30 days before", or nothing to compare with.
export function Change({ now, before, days }: { now: number; before: number | undefined; days: string }) {
  if (before === undefined) return <>No earlier period to compare with</>;
  if (!before) return <>None in the {days} before</>;
  const p = Math.round(((now - before) / before) * 100);
  return <><Text span inherit c={p >= 0 ? 'teal' : 'orange'} fw={600}>{p >= 0 ? '▲' : '▼'} {Math.abs(p)}%</Text> from the {days} before</>;
}

export function Legend({ items }: { items: [string, string][] }) {
  return <Group gap="md">{items.map(([name, color]) => <Group key={name} gap={6} wrap="nowrap"><Box w={9} h={9} bg={color} style={{ borderRadius: 3 }} /><Text size="xs">{name}</Text></Group>)}</Group>;
}

export function Ranked({ items, color = 'brand.5' }: { items: { label: string; value: number }[]; color?: string }) {
  const most = Math.max(1, ...items.map((i) => i.value));
  return (
    <Stack gap={10}>
      {items.map((i) => (
        <Group key={i.label} gap="sm" wrap="nowrap">
          <Text size="sm" w="38%" truncate title={i.label}>{i.label}</Text>
          <Progress value={(i.value / most) * 100} color={color} size={9} style={{ flex: 1 }} aria-label={`${i.label}: ${num(i.value)}`} />
          <Text size="sm" w={40} ta="right">{num(i.value)}</Text>
        </Group>
      ))}
    </Stack>
  );
}
