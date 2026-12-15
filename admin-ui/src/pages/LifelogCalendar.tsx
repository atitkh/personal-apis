import { Box, Group, Text, UnstyledButton } from '@mantine/core';
import { useLayoutEffect, useRef } from 'react';

export interface CalDay { date: string; episodes: number; observations: number }

const DAY = 86400000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const utc = (d: string) => Date.parse(`${d}T12:00:00Z`);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// How far back the calendar reaches, whole weeks Monday to Sunday ending with the week of `today`.
export function calendarRange(today: string, weeks = 26): { from: string; to: string } {
  const t = utc(today);
  const mondayOffset = (new Date(t).getUTCDay() + 6) % 7;
  const start = t - mondayOffset * DAY - (weeks - 1) * 7 * DAY;
  return { from: iso(start), to: iso(start + weeks * 7 * DAY - DAY) };
}

// A day's weight: episodes count most, raw lines add a little, so a day with lines only still shows.
const level = (d?: CalDay) => {
  if (!d) return 0;
  const score = d.episodes * 3 + Math.min(d.observations, 100) / 10;
  return score <= 0 ? 0 : score < 3 ? 1 : score < 6 ? 2 : score < 10 ? 3 : 4;
};
const OPACITY = [0, 0.28, 0.5, 0.75, 1];

// Weeks as columns, Monday at the top; click a day to open it. Today and the picked day get an outline.
export function LifelogCalendar({ range, days, selected, today, onPick }: { range: { from: string; to: string }; days: CalDay[]; selected: string; today: string; onPick: (date: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const el = scroller.current; if (el) el.scrollLeft = el.scrollWidth; }, [days.length]);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const weeks: string[][] = [];
  for (let t = utc(range.from); t <= utc(range.to); t += 7 * DAY) weeks.push(Array.from({ length: 7 }, (_, i) => iso(t + i * DAY)));
  const total = days.reduce((n, d) => n + (d.episodes || d.observations ? 1 : 0), 0);
  return (
    <Box>
      <Group justify="space-between" mb={6}>
        <Text size="xs" c="dimmed">{total} {total === 1 ? 'day' : 'days'} with something in the last {weeks.length} weeks</Text>
        <Group gap={4} aria-hidden>
          <Text size="xs" c="dimmed">Less</Text>
          {OPACITY.map((o, i) => <Box key={i} w={12} h={12} style={{ borderRadius: 3, background: i ? `color-mix(in srgb, var(--mantine-primary-color-filled) ${o * 100}%, transparent)` : 'var(--mantine-color-default-border)' }} />)}
          <Text size="xs" c="dimmed">More</Text>
        </Group>
      </Group>
      <Box ref={scroller} style={{ overflowX: 'auto' }}>
        <Group gap={4} wrap="nowrap" align="flex-start" style={{ width: 'max-content' }} role="grid" aria-label="Lifelog calendar">
          {weeks.map((w, wi) => {
            const first = new Date(utc(w[0]));
            const month = first.getUTCMonth();
            const showMonth = first.getUTCDate() <= 7;
            return (
              <Box key={w[0]} role="row">
                <Text size="10px" c="dimmed" h={14} lh="14px" style={{ whiteSpace: 'nowrap' }}>{showMonth ? MONTHS[month] : ''}</Text>
                <Box style={{ display: 'grid', gridTemplateRows: 'repeat(7, 18px)', gap: 4 }}>
                  {w.map((date) => {
                    const d = byDate.get(date);
                    const l = level(d);
                    const future = date > today;
                    const label = `${date}: ${d?.episodes ?? 0} episodes, ${d?.observations ?? 0} raw lines`;
                    return (
                      <UnstyledButton key={date} role="gridcell" aria-label={label} title={label} aria-current={date === selected ? 'date' : undefined} disabled={future}
                        onClick={() => onPick(date)}
                        style={{
                          width: 18, height: 18, borderRadius: 4, opacity: future ? 0.25 : 1,
                          background: l ? `color-mix(in srgb, var(--mantine-primary-color-filled) ${OPACITY[l] * 100}%, transparent)` : 'var(--mantine-color-default-border)',
                          outline: date === selected ? '2px solid var(--mantine-color-text)' : date === today ? '1px solid var(--mantine-color-dimmed)' : 'none', outlineOffset: 1,
                        }} />
                    );
                  })}
                </Box>
              </Box>
            );
          })}
        </Group>
      </Box>
    </Box>
  );
}
