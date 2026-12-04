import { BarChart } from '@mantine/charts';
import { Box, Button, ColorSwatch, Group, Text } from '@mantine/core';

interface Block { id: number; kind: string; title: string; start_at: string; end_at: string | null; status: string }

// One color per kind, shared by blocks and bars. Kinds are ranked by name; past the palette they repeat.
const PALETTE = ['blue', 'teal', 'orange', 'grape', 'red', 'lime', 'cyan', 'pink', 'yellow', 'indigo'];
const NONE = 'unknown';

// Positions are fractions of the hub-zone day, read from the wall clock (a DST day is off by an hour at most).
const clock = (iso: string, tz: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: tz });
const position = (iso: string, date: string, tz: string) => {
  const [d, t] = clock(iso, tz).split(' ');
  if (d !== date) return d < date ? 0 : 1;
  const [h, m] = t.split(':').map(Number);
  return (h * 60 + m) / 1440;
};

export function DayStrip({ date, tz, episodes, lines, total, onOpen }: { date: string; tz: string; episodes: Block[]; lines: { at: string; kind: string | null }[]; total: number; onOpen: (id: number) => void }) {
  const ends: number[] = [];
  const blocks = episodes.map((e) => {
    const a = position(e.start_at, date, tz);
    return { e, a, b: Math.max(e.end_at ? position(e.end_at, date, tz) : a, a + 0.008) };
  }).sort((x, y) => x.a - y.a).map((it) => {
    let lane = ends.findIndex((end) => end <= it.a);
    if (lane < 0) lane = ends.length;
    ends[lane] = it.b;
    return { ...it, lane };
  });
  const kinds = [...new Set([...episodes.map((e) => e.kind), ...lines.map((l) => l.kind ?? NONE)])].sort();
  const color = (kind: string) => (kind === NONE ? 'gray' : PALETTE[kinds.filter((k) => k !== NONE).indexOf(kind) % PALETTE.length]);
  // Series keys are indexes: a kind could otherwise collide with the "hour" key.
  const bins = Array.from({ length: 24 }, (_, i) => ({ hour: String(i).padStart(2, '0') }) as Record<string, string | number>);
  for (const l of lines) {
    const bin = bins[Number(clock(l.at, tz).slice(11, 13))], key = `k${kinds.indexOf(l.kind ?? NONE)}`;
    bin[key] = Number(bin[key] ?? 0) + 1;
  }
  const series = kinds.map((k, i) => ({ name: `k${i}`, label: k, color: `${color(k)}.6` }));
  return (
    <div role="group" aria-label={`24-hour timeline for ${date}`}>
      {!!blocks.length && (
        <Box pos="relative" h={ends.length * 28} mx={32}>
          {blocks.map(({ e, a, b, lane }) => (
            <Button key={e.id} size="compact-xs" variant={e.status === 'cancelled' ? 'default' : 'light'} color={color(e.kind)} title={`${e.title}, ${clock(e.start_at, tz).slice(11, 16)}`} aria-label={e.title}
              onClick={() => onOpen(e.id)} px={2} justify="flex-start" style={{ position: 'absolute', left: `${a * 100}%`, width: `${(b - a) * 100}%`, top: lane * 28, overflow: 'hidden' }}>
              {e.title}
            </Button>
          ))}
        </Box>
      )}
      <BarChart h={140} type="stacked" data={bins} dataKey="hour" series={series} yAxisProps={{ allowDecimals: false, width: 32 }} />
      <Group gap="sm" aria-label="Kind colors">
        {kinds.map((k) => <Group key={k} gap={4}><ColorSwatch size={10} color={`var(--mantine-color-${color(k)}-6)`} /><Text size="xs">{k}</Text></Group>)}
      </Group>
      {lines.length < total && <Text size="xs" c="dimmed">Hourly bars cover the first {lines.length} of {total} lines.</Text>}
    </div>
  );
}

export function SourceChart({ sources }: { sources: { label: string; count: number }[] }) {
  return <BarChart h={200} data={sources.map((s) => ({ source: s.label || 'unknown', Lines: s.count }))} dataKey="source" series={[{ name: 'Lines', color: 'brand.5' }]} yAxisProps={{ allowDecimals: false, width: 48 }} />;
}
