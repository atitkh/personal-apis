import { Anchor, Box, Card, Group, ScrollArea, SimpleGrid, Stack, Text } from '@mantine/core';
import { BarChart } from '@mantine/charts';
import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { SectionCard } from '../components/ui';
import { Change, Figure, Legend, none, Ranked, shortDate } from './StatsParts';

type Kind = 'work' | 'meeting' | 'class' | 'drive';
type Figures = Record<Kind, { minutes: number; count: number; days: number }>;
export interface LifeStats {
  days: number; count: Figures; previous: Figures | null; hours: { bucket: string; labels: string[]; series: { name: Kind; values: number[] }[] };
  glance: { day: string; minutes: Partial<Record<Kind, number>> }[]; heat: number[][]; places: { place: string; minutes: number }[];
}
export interface Costs { currencies: string[]; items: number; total_cents: Record<string, number>; months: { month: string; cents: Record<string, number> }[] }

const KINDS: [Kind, string, string][] = [['work', 'Work', 'brand.5'], ['meeting', 'Meetings', 'orange.5'], ['class', 'Class', 'grape.5'], ['drive', 'Driving', 'teal.6']];
const COLOR = Object.fromEntries(KINDS.map(([k, , c]) => [k, c])) as Record<Kind, string>;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const FULL_DAY = 12 * 60;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const hours = (m: number) => (m < 60 && m > 0 ? `${Math.round(m)} min` : `${m < 600 ? Math.round(m / 6) / 10 : Math.round(m / 60)} h`);
const month = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', year: '2-digit', timeZone: 'UTC' });
const clock = (h: number) => new Date(2027, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
const money = (cents: number, cur: string) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(cents / 100); } catch { return `${(cents / 100).toFixed(2)} ${cur}`; } };

// One small bar per day, weeks as columns
function Glance({ days }: { days: LifeStats['glance'] }) {
  const weeks = Math.ceil(days.length / 7);
  const every = weeks > 7 ? 2 : 1;
  return (
    <ScrollArea type="auto" offsetScrollbars="x">
      <Box style={{ display: 'grid', gridTemplateColumns: `34px repeat(${weeks}, minmax(40px, 1fr))`, gap: 5, alignItems: 'center' }}>
        <span />
        {Array.from({ length: weeks }, (_, w) => <Text key={w} size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>{w % every === 0 ? shortDate(days[w * 7].day) : ''}</Text>)}
        {WEEKDAYS.map((name, d) => (
          <Fragment key={name}>
            <Text size="xs" c="dimmed">{name}</Text>
            {Array.from({ length: weeks }, (_, w) => {
              const day = days[w * 7 + d];
              if (!day) return <span key={w} />;
              const parts = KINDS.filter(([k]) => day.minutes[k]).map(([k, label]) => ({ k, label, m: day.minutes[k]! }));
              const scale = Math.max(FULL_DAY, parts.reduce((s, p) => s + p.m, 0));
              const text = `${name}, ${shortDate(day.day)}: ${parts.length ? parts.map((p) => `${p.label} ${hours(p.m)}`).join(', ') : 'nothing tracked'}`;
              return (
                <Box key={w} h={21} title={text} aria-label={text} role="img" style={{ display: 'flex', gap: 1, overflow: 'hidden', borderRadius: 4, background: 'var(--mantine-color-default-hover)' }}>
                  {parts.map((p) => <Box key={p.k} bg={COLOR[p.k]} style={{ width: `${(p.m / scale) * 100}%`, minWidth: 2 }} />)}
                </Box>
              );
            })}
          </Fragment>
        ))}
      </Box>
    </ScrollArea>
  );
}

function Heat({ values }: { values: number[][] }) {
  const most = Math.max(1, ...values.flat());
  return (
    <Box style={{ display: 'grid', gridTemplateColumns: '34px repeat(24, minmax(0, 1fr))', gap: 3, alignItems: 'center' }}>
      {values.map((row, d) => (
        <Fragment key={WEEKDAYS[d]}>
          <Text size="xs" c="dimmed">{WEEKDAYS[d]}</Text>
          {row.map((m, h) => <Box key={h} h={22} title={`${WEEKDAYS[d]} ${clock(h)}: ${m ? hours(m) : 'nothing'}`} style={{ borderRadius: 4, background: m ? 'var(--mantine-color-brand-5)' : 'var(--mantine-color-default-hover)', opacity: m ? 0.2 + 0.8 * (m / most) : 1 }} />)}
        </Fragment>
      ))}
      <span />
      {Array.from({ length: 24 }, (_, h) => <Text key={h} size="xs" c="dimmed" style={{ whiteSpace: 'nowrap', width: 0 }}>{h % 6 === 0 ? clock(h) : ''}</Text>)}
    </Box>
  );
}

export function StatsLife({ life, costs, days }: { life: (LifeStats & { skipped?: unknown; error?: string }) | undefined; costs: Costs | undefined; days: string }) {
  if (!life || life.skipped || life.error) return <Card>{none(life?.error ? `Could not work this out: ${life.error}` : 'The lifelog is turned off.')}</Card>;
  const { count: c, previous: b, hours: h } = life;
  const detail = (k: Kind, words: string) => (b ? <>{words}<br /><Change now={c[k].minutes} before={b[k].minutes} days={days} /></> : words);
  const busiest = life.heat.flatMap((row, d) => row.map((m, hour) => ({ m, d, hour }))).sort((p, q) => q.m - p.m)[0];
  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        <Figure label="Work" value={hours(c.work.minutes)} detail={detail('work', c.work.days ? `${hours(c.work.minutes / c.work.days)} on each of ${plural(c.work.days, 'day')}` : 'none tracked')} />
        <Figure label="Meetings" value={hours(c.meeting.minutes)} detail={detail('meeting', `${plural(c.meeting.count, 'meeting')} on the calendar`)} />
        <Figure label="Class" value={hours(c.class.minutes)} detail={detail('class', plural(c.class.count, 'session'))} />
        <Figure label="Driving" value={hours(c.drive.minutes)} detail={detail('drive', plural(c.drive.count, 'drive'))} />
      </SimpleGrid>
      <SimpleGrid cols={{ base: 1, lg: 2 }}>
        <SectionCard title={h.bucket === 'month' ? 'Hours by month' : 'Hours by week'} description="Work is the time around your messages and commits, without the breaks">
          <BarChart h={230} type="stacked" dataKey="label" tickLine="none" barProps={{ maxBarSize: 36 }} yAxisProps={{ width: 34 }} valueFormatter={(v) => `${v} h`}
            data={h.labels.map((l, i) => ({ label: h.bucket === 'month' ? month(l) : shortDate(l), ...Object.fromEntries(KINDS.map(([k, name]) => [name, Math.round((h.series.find((s) => s.name === k)?.values[i] ?? 0) / 6) / 10])) }))}
            series={KINDS.map(([, name, color]) => ({ name, color }))} />
          <Box mt="sm"><Legend items={KINDS.map(([, name, color]) => [name, color])} /></Box>
        </SectionCard>
        <SectionCard title="Each day at a glance" description="A full bar is 12 hours or more">
          <Glance days={life.glance} />
        </SectionCard>
        <SectionCard title="When you are active" description={busiest?.m ? `Most often ${WEEKDAYS[busiest.d]} around ${clock(busiest.hour)}, on the clock where you were` : 'On the clock where you were'}>
          <Heat values={life.heat} />
        </SectionCard>
        <SectionCard title="Where you spend time" description="Hours away from home, by place" action={<Anchor component={Link} to="/places" size="sm">Places</Anchor>}>
          {life.places.length ? <Ranked color="teal.6" items={life.places.map((p) => ({ label: p.place, value: Math.round(p.minutes / 60) }))} /> : none('No named places in this range.')}
        </SectionCard>
      </SimpleGrid>
      {costs && costs.currencies.length > 0 && (
        <SectionCard title="Recurring costs, next 12 months" h="auto" action={<Anchor component={Link} to="/deadlines" size="sm">Deadlines</Anchor>}
          description={`${costs.currencies.map((cur) => `${money(costs.total_cents[cur], cur)}, about ${money(costs.total_cents[cur] / 12, cur)} a month`).join(' + ')}, from ${plural(costs.items, 'item')}`}>
          {costs.currencies.map((cur) => (
            <BarChart key={cur} h={170} dataKey="month" tickLine="none" barProps={{ maxBarSize: 40, radius: [4, 4, 0, 0] }} yAxisProps={{ width: 56 }} valueFormatter={(v) => money(v * 100, cur)}
              data={costs.months.map((m) => ({ month: month(m.month), Cost: (m.cents[cur] || 0) / 100 }))} series={[{ name: 'Cost', color: 'brand.5' }]} />
          ))}
        </SectionCard>
      )}
    </Stack>
  );
}
