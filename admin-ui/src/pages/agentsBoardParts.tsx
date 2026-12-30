// What the Agents overview and the page of one agent are made of: the range at the top, lanes, days, time per project, kinds of work.
import { ActionIcon, Alert, Box, Button, Group, SegmentedControl, Text } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../components/ui';
import {
  actionWords, alone, changesOf, Day, dayWords, isLive, Kind, KINDS, Lane, NOT_MEASURED, Point, projectColour, ProjectTime, Range, rangeTitle, Span, SPANS, Stretch, time, titleOf, useRange,
} from './agentsBoard';
import { clock, HOUR, plural } from './healthDay';

export const tint = (colour: string, more: CSSProperties = {}) => ({ '--c': colour, ...more }) as CSSProperties;

export function RangeTitle({ range }: { range: Range }) {
  const { go } = useRange();
  return (
    <Group gap={4} wrap="wrap">
      <Text size="sm" c="dimmed" role="status">{rangeTitle(range)}</Text>
      <ActionIcon variant="subtle" color="gray" aria-label={`Previous ${range.span}`} onClick={() => go(range.span, range.previous)}><IconChevronLeft size={16} /></ActionIcon>
      <ActionIcon variant="subtle" color="gray" aria-label={`Next ${range.span}`} disabled={!range.next} onClick={() => go(range.span, range.next)}><IconChevronRight size={16} /></ActionIcon>
      {!isLive(range) && <Button size="compact-xs" variant="light" onClick={() => go(range.span, null)}>Back to today</Button>}
    </Group>
  );
}

export function SpanPicker({ range }: { range?: Range }) {
  const { span, date, go } = useRange();
  // Another span keeps the day that was opened, unless that is now
  const keep = range && isLive(range) ? null : date;
  return <SegmentedControl aria-label="Time span" value={span} onChange={(v) => go(v as Span, keep)} data={SPANS.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }))} />;
}

export function Problem({ error }: { error: Error }) {
  const { span, date, go } = useRange();
  return <Alert color="red">{error.message}{date && <Button ml="sm" size="compact-xs" variant="light" color="red" onClick={() => go(span, null)}>Back to today</Button>}</Alert>;
}

/* ---------- a day: lanes over its hours ---------- */

const share = (at: number, r: Range) => ((at - r.start) / (r.end - r.start)) * 100;
// Every third hour of the clock. Steps are real hours, so a day of 23 or 25 hours is right too
function hours(r: Range) {
  const found: { at: number; hour: number }[] = [];
  for (let at = r.start; at < r.end; at += HOUR) {
    const hour = Number(new Date(at).toLocaleString('en-US', { timeZone: r.tz, hour: 'numeric', hourCycle: 'h23' }));
    if (hour % 3 === 0 && found[found.length - 1]?.hour !== hour) found.push({ at, hour });
  }
  return found;
}

// Work in two projects at once lies in two rows of the lane
function inRows(stretches: Stretch[]) {
  const ends: number[] = [];
  const placed = [...stretches].sort((a, b) => a.start - b.start).map((s) => {
    let row = ends.findIndex((end) => end <= s.start);
    if (row < 0) row = ends.length;
    ends[row] = s.end;
    return { s, row };
  });
  return { placed, rows: Math.max(1, ends.length) };
}

// Marks closer together than the eye can tell are one; a change counts more than a read
function thinned<T extends { at: number }>(marks: T[], r: Range, better: (a: T, b: T) => boolean) {
  const by = new Map<number, T>();
  for (const m of marks) {
    const slot = Math.floor(share(m.at, r) * 1.6);
    const old = by.get(slot);
    if (!old || better(m, old)) by.set(slot, m);
  }
  return [...by.values()];
}

export function laneWords(name: string, x: { minutes: number | null; with_atit_minutes: number | null; changes: number }, lane: Lane, r: Range) {
  if (x.minutes === null) return `${name}: ${NOT_MEASURED}, ${changesOf(x.changes)}.`;
  if (!lane.stretches.length) return `${name}: no work.`;
  const most = new Map<string, number>();
  for (const s of lane.stretches) most.set(titleOf(s.project), (most.get(titleOf(s.project)) ?? 0) + s.end - s.start);
  const names = [...most].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n).join(', ');
  const from = Math.min(...lane.stretches.map((s) => s.start)), to = Math.max(...lane.stretches.map((s) => s.end));
  return `${name}: ${time(x.minutes)}, ${time(x.with_atit_minutes ?? 0)} with you, between ${clock(from, r.tz)} and ${clock(to, r.tz)}. ${names}.`;
}

export function DayLane({ name, words, lane, range, now }: { name?: string; words: string; lane: Lane; range: Range; now: number }) {
  const { placed, rows } = inRows(lane.stretches);
  const at = (ms: number) => `${share(ms, range)}%`;
  const points = thinned<Point>(lane.points, range, (a, b) => a.change && !b.change);
  return (
    <div className="ab-lane" data-alone={name ? undefined : ''}>
      {name && <Text fw={600} size="sm" truncate aria-hidden="true">{name}</Text>}
      <div role="img" aria-label={words}>
        <div className="ab-track">
          {hours(range).slice(1).map((h) => <i key={h.at} style={{ left: at(h.at) }} />)}
          {placed.map(({ s, row }) => {
            const together = s.with_atit.reduce((n, w) => n + w.end - w.start, 0);
            const wide = s.end - s.start;
            return (
              <div key={`${s.start} ${s.project?.slug ?? ''}`} className="ab-stretch ab-striped" data-with={together > wide / 2 ? '' : undefined}
                title={`${titleOf(s.project)}, ${clock(s.start, range.tz)} to ${clock(s.end, range.tz)}${together >= wide ? ', with you' : together ? ', partly with you' : ', on its own'}`}
                style={tint(projectColour(s.project), { left: at(s.start), width: `${(wide / (range.end - range.start)) * 100}%`, top: `${(row / rows) * 100}%`, height: `${100 / rows}%` })}>
                {s.with_atit.map((w) => <b key={w.start} style={{ left: `${((w.start - s.start) / wide) * 100}%`, width: `${((w.end - w.start) / wide) * 100}%` }} />)}
                {rows < 3 && <span>{titleOf(s.project)}</span>}
              </div>
            );
          })}
          {points.map((p) => <div key={p.at} className="ab-point" data-change={p.change ? '' : undefined} title={`${clock(p.at, range.tz)}: ${actionWords(p)}`} style={tint(projectColour(p.project), { left: at(p.at) })} />)}
          {now > range.start && now < range.end && <div className="ab-now" style={{ left: at(now) }} />}
        </div>
        <div className="ab-wrote">{thinned(lane.wrote, range, () => false).map((w) => <i key={w.at} style={{ left: at(w.at) }} />)}</div>
      </div>
    </div>
  );
}

export function Hours({ range, named }: { range: Range; named?: boolean }) {
  return (
    <div className="ab-lane" data-alone={named ? undefined : ''} aria-hidden="true">
      {named && <span />}
      <div className="ab-hours">
        {hours(range).map((h) => <span key={h.at} data-minor={h.hour % 6 ? '' : undefined} style={{ left: `${share(h.at, range)}%` }}>{h.hour % 12 || 12} {h.hour < 12 ? 'am' : 'pm'}</span>)}
      </div>
    </div>
  );
}

export function LaneLegend({ span, points }: { span: Span; points: boolean }) {
  const colour = tint(span === 'day' ? 'var(--ab-0)' : 'var(--ab-none)');
  return (
    <div className="ab-legend">
      <span><i style={colour} />with you</span>
      <span><i data-striped style={colour} />on its own</span>
      {span === 'day' && <span><i data-dot />you wrote</span>}
      {points && (span === 'day' ? <span><i data-mark />single action</span> : <span><i data-dot style={{ background: 'var(--ab-none)' }} />changes, time not measured</span>)}
    </div>
  );
}

/* ---------- a week or a month: a column for each day ---------- */

export function dayTitle(d: Day) {
  const name = dayWords(d.date, { weekday: 'long', month: 'long', day: 'numeric' });
  if (d.minutes === null) return `${name}: ${d.changes ? `${changesOf(d.changes)}, ${NOT_MEASURED}` : 'nothing'}`;
  return d.minutes ? `${name}: ${time(d.minutes)}, ${time(d.with_atit_minutes ?? 0)} with you` : `${name}: no work`;
}

export function Dates({ range, named, query }: { range: Range; named?: boolean; query: (span: Span, date: string) => string }) {
  return (
    <div className="ab-lane" data-alone={named ? undefined : ''}>
      {named && <span />}
      <div className="ab-days ab-dates" data-span={range.span}>
        {range.days.map(({ date }) => {
          const n = Number(date.slice(8));
          return (
            <Link key={date} to={query('day', date)} aria-label={`Open ${dayWords(date, { weekday: 'long', month: 'long', day: 'numeric' })}`} aria-current={date === range.today ? 'date' : undefined}
              data-minor={range.span === 'month' && n % 7 !== 1 ? '' : undefined}>{range.span === 'week' ? dayWords(date, { weekday: 'short' }) : n}</Link>
          );
        })}
      </div>
    </div>
  );
}

// The days of one agent in the overview; `most` is the longest day of all agents, so their bars can be compared
export function DaysLane({ name, colour, words, days, most, range }: { name: string; colour: string; words: string; days: Day[]; most: number; range: Range }) {
  return (
    <div className="ab-lane" style={{ '--agent': colour } as CSSProperties}>
      <Text fw={600} size="sm" truncate aria-hidden="true">{name}</Text>
      <div className="ab-days" data-span={range.span} role="img" aria-label={words} style={{ '--h': '64px' } as CSSProperties}>
        {days.map((d) => (
          <div key={d.date} className="ab-col" title={dayTitle(d)}>
            {d.minutes ? <>
              {alone(d) > 0 && <b className="ab-striped" style={tint('var(--ab-agent)', { height: `${(alone(d) / most) * 90}%` })} />}
              {(d.with_atit_minutes ?? 0) > 0 && <b style={tint('var(--ab-agent)', { height: `${((d.with_atit_minutes ?? 0) / most) * 90}%` })} />}
            </> : d.minutes === null && d.changes > 0 ? <>{range.span === 'week' && <span>{d.changes}</span>}<i /></> : <b data-empty />}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------- time per project, kinds of work ---------- */

export function ProjectBars({ projects }: { projects: ProjectTime[] }) {
  const most = Math.max(1, ...projects.map((p) => p.minutes ?? 0));
  if (!projects.length) return <EmptyState h={140}>No work in a project here.</EmptyState>;
  return (
    <ul className="ab-list">
      {projects.map((p) => (
        <li key={p.project?.slug ?? ''} className="ab-time-row">
          {p.project ? <Text component={Link} to={`/projects/${p.project.slug}`} size="sm" truncate c="inherit">{p.project.title}</Text> : <Text size="sm" truncate>{titleOf(null)}</Text>}
          <div className="ab-bar" aria-hidden="true">
            {p.minutes !== null && <>
              {(p.with_atit_minutes ?? 0) > 0 && <b style={tint(projectColour(p.project), { width: `${((p.with_atit_minutes ?? 0) / most) * 100}%` })} />}
              {alone(p) > 0 && <b className="ab-striped" style={tint(projectColour(p.project), { width: `${(alone(p) / most) * 100}%` })} />}
            </>}
          </div>
          <Text size="sm" c="dimmed" ta="right" title={p.minutes === null ? NOT_MEASURED : `${time(p.with_atit_minutes ?? 0)} with you, ${time(alone(p))} on its own`}>
            {p.minutes === null ? p.changes ? changesOf(p.changes) : `${plural(p.tasks_finished, 'task')} finished` : time(p.minutes)}
          </Text>
        </li>
      ))}
    </ul>
  );
}

export function KindsOfWork({ kinds }: { kinds: Kind[] | null }) {
  const all = (kinds ?? []).reduce((n, k) => n + k.minutes, 0);
  if (!kinds || !all) return <EmptyState h={140}>{kinds ? 'No measured work here.' : 'The time was not measured, so the kinds of work are not known.'}</EmptyState>;
  return (
    <Box>
      <div className="ab-strip" aria-hidden="true">{kinds.filter((k) => k.minutes > 0).map((k) => <b key={k.kind} style={tint(KINDS[k.kind][1], { flex: `${k.minutes} 1 0` })} />)}</div>
      <ul className="ab-list ab-kinds">
        {kinds.map((k) => (
          <li key={k.kind} className="ab-row" title={time(k.minutes)}>
            <span className="ab-swatch" style={tint(KINDS[k.kind][1])} /><Text span size="sm" style={{ flex: 1 }}>{KINDS[k.kind][0]}</Text>
            <Text span size="sm" fw={600}>{Math.round((k.minutes / all) * 100)}%</Text>
          </li>
        ))}
      </ul>
    </Box>
  );
}
