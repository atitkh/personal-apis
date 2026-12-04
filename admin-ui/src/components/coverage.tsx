import { ActionIcon, Button, Card, Group, SimpleGrid, Text } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { KeyboardEvent, useEffect, useRef, useState } from 'react';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const at = (day: string) => new Date(`${day}T00:00:00Z`);
export const today = () => new Date().toLocaleDateString('sv-SE');
export const addDays = (day: string, n: number) => { const d = at(day); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const addMonths = (month: string, n: number) => { const d = at(`${month}-01`); d.setUTCMonth(d.getUTCMonth() + n); return iso(d).slice(0, 7); };
const weekday = (day: string) => (at(day).getUTCDay() + 6) % 7; // Monday = 0
const daysIn = (month: string) => Number(addDays(`${addMonths(month, 1)}-01`, -1).slice(8));
const clamp = (month: string, day: number) => `${month}-${String(Math.min(day, daysIn(month))).padStart(2, '0')}`;

export function weekStart(week: string): string {
  const jan4 = `${week.slice(0, 4)}-01-04`;
  return addDays(jan4, (Number(week.slice(6)) - 1) * 7 - weekday(jan4));
}
export function addWeeks(week: string, n: number): string {
  const thursday = addDays(weekStart(week), n * 7 + 3);
  const year = thursday.slice(0, 4);
  const index = Math.floor((at(thursday).getTime() - at(`${year}-01-01`).getTime()) / (7 * 86400000)) + 1;
  return `${year}-W${String(index).padStart(2, '0')}`;
}

// Which days of a month have a daily digest. One tab stop: arrows move by day and week, Home/End to the
// ends of the week, PageUp/PageDown by month, Enter opens the day.
export function Coverage({ month, first, have, selected, onMonth, onPick }: { month: string; first: string | null; have: Set<string>; selected?: string; onMonth: (m: string) => void; onPick: (day: string) => void }) {
  const now = today();
  const min = first ? first.slice(0, 7) : now.slice(0, 7);
  const days = Array.from({ length: daysIn(month) }, (_, i) => clamp(month, i + 1));
  const [cursor, setCursor] = useState('');
  const stop = days.includes(cursor) ? cursor : selected && days.includes(selected) ? selected : days.includes(now) ? now : days[days.length - 1];
  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    const cell = grid.current?.querySelector<HTMLElement>(`[data-day="${stop}"]`);
    if (cell) { cell.focus(); moved.current = false; }
  });
  const status = (day: string) => (have.has(day) ? 'have' : day > now ? 'future' : day === now ? 'today' : !first || day < first ? 'before' : 'gap');
  const gaps = days.filter((d) => status(d) === 'gap').length;
  const counted = gaps + days.filter((d) => status(d) === 'have').length;
  const onKey = (e: KeyboardEvent) => {
    const day = (e.target as HTMLElement).dataset.day;
    if (!day) return;
    const m = day.slice(0, 7);
    const n = Number(day.slice(8));
    const to = ({
      ArrowRight: addDays(day, 1), ArrowLeft: addDays(day, -1), ArrowDown: addDays(day, 7), ArrowUp: addDays(day, -7),
      Home: addDays(day, -weekday(day)), End: addDays(day, 6 - weekday(day)),
      PageUp: clamp(addMonths(m, -1), n), PageDown: clamp(addMonths(m, 1), n),
    } as Record<string, string>)[e.key];
    if (!to) return;
    e.preventDefault();
    if (to.slice(0, 7) < min || to.slice(0, 7) > now.slice(0, 7)) return;
    moved.current = true;
    setCursor(to);
    if (to.slice(0, 7) !== month) onMonth(to.slice(0, 7));
  };
  return (
    <Card padding="sm" maw={360}>
      <Group justify="space-between" mb="xs">
        <ActionIcon variant="subtle" aria-label="Previous month" disabled={month <= min} onClick={() => onMonth(addMonths(month, -1))}><IconChevronLeft size={16} /></ActionIcon>
        <Text size="sm" fw={600} aria-live="polite">{at(`${month}-01`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })}</Text>
        <ActionIcon variant="subtle" aria-label="Next month" disabled={month >= now.slice(0, 7)} onClick={() => onMonth(addMonths(month, 1))}><IconChevronRight size={16} /></ActionIcon>
      </Group>
      <SimpleGrid cols={7} spacing={2} verticalSpacing={2} ref={grid} onKeyDown={onKey}>
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <Text key={d} size="xs" c="dimmed" ta="center">{d}</Text>)}
        {Array.from({ length: weekday(days[0]) }, (_, i) => <span key={i} />)}
        {days.map((d) => {
          const s = status(d);
          const word = s === 'have' ? 'digest' : s === 'gap' ? 'missing' : 'nothing expected';
          return (
            <Button key={d} data-day={d} size="compact-sm" px={0} tabIndex={d === stop ? 0 : -1} aria-label={`${d}: ${word}`} aria-disabled={s !== 'have'} aria-current={d === selected ? 'date' : undefined}
              variant={d === selected ? 'filled' : s === 'have' ? 'light' : s === 'gap' ? 'outline' : 'subtle'} color={s === 'have' ? undefined : s === 'gap' ? 'orange' : 'gray'}
              onFocus={() => setCursor(d)} onClick={() => { if (s === 'have') onPick(d); }}>{Number(d.slice(8))}</Button>
          );
        })}
      </SimpleGrid>
      <Text size="xs" c="dimmed" mt="xs">{counted ? `${counted - gaps} of ${counted} days have a digest. Outlined days are missing.` : 'No days to count in this month.'}</Text>
    </Card>
  );
}
