// A week, a month or all time on the map: where the time went, the roads by use with the usual time between places, and the squares explored.
import { VisuallyHidden } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { placeLabels } from '../components/bubbles';
import { MapMarker, type ReadyMap } from '../components/MapMarker';
import { WAYS, type Mode } from '../components/moving';
import { placeColour } from '../components/placeColours';
import { addExplored, addHeat, addRoads, type Box, type Road, type Row } from '../components/viewLayers';
import { DateLine, dayAfter, HOUR, lasting, LoadError, onDate, onPhone, roomFor } from '../components/whereabouts';

export type LongView = 'heat' | 'habits' | 'explored';
export type Range = 'week' | 'month' | 'all';
export const isLong = (v: string | null): v is LongView => v === 'heat' || v === 'habits' || v === 'explored';

interface Named { key: string; name: string | null; place_kind: string | null }
interface Place extends Named { lat: number; lon: number; ms: number }
interface Pair { key: string; from: Named; to: Named; n: number; ms: number; mode: Mode; hours: { hour: number; n: number; ms: number }[]; slowest: number | null }
interface Common {
  range: Range; date: string; from: string; to: string; today: string; /** The first day known. */ first: string | null;
  trips: { all: number; exact: number }; places: Place[]; bounds: Box | null;
}
interface Heat extends Common { cells: [number, number, number][] }
interface Habits extends Common { roads: Road[]; tags: { lon: number; lat: number; n: number }[]; pairs: Pair[] }
interface Explored extends Common { rows: Row[]; fresh: Box[]; counts: { squares: number; fresh: number } }
type Found = { view: 'heat'; data: Heat } | { view: 'habits'; data: Habits } | { view: 'explored'; data: Explored };

const ABOUT: Record<LongView, string> = { heat: 'where you spent your time', habits: 'the roads you use the most', explored: 'the map clears where you have been' };
const nameOf = (p: { name: string | null }) => p.name ?? 'New spot';
const hoursOf = (ms: number) => (ms < HOUR ? lasting(ms) : `${Math.round(ms / HOUR).toLocaleString()} h`);
const hourName = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;
const during = (range: Range) => (range === 'all' ? 'so far' : `this ${range}`);
const waysOf = ({ n, mode }: Pair) => {
  const noun = mode === 'train' || mode === 'bus' ? `${mode} ride` : mode === 'unknown' ? 'trip' : WAYS[mode].noun.toLowerCase();
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
};

/* ---------- the time shown ---------- */

const mondayOf = (date: string) => dayAfter(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
// From the address, not from the answer: the title is right while it loads
function timeOf(range: Range, date: string) {
  if (range === 'week') { const from = mondayOf(date); return { from, to: dayAfter(from, 6) }; }
  const from = `${date.slice(0, 7)}-01`;
  return { from, to: dayAfter(`${dayAfter(from, 31).slice(0, 7)}-01`, -1) };
}
function titleOf(range: Range, date: string, today: string) {
  if (range === 'all') return 'All time';
  if (!date) return `This ${range}`;
  const { from, to } = timeOf(range, date);
  if (range === 'week') {
    if (from <= today && today <= to) return 'This week';
    return `${onDate(from, { month: 'short', day: 'numeric' })} to ${onDate(to, from.slice(0, 7) === to.slice(0, 7) ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}`;
  }
  return onDate(from, { month: 'long', ...(from.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
}

/* ---------- on the map ---------- */

const TAG_H = 28;
const PIN = 11;

function OnMap({ on, found, picked }: { on: ReadyMap; found: Found; picked: Pair | undefined }) {
  const { view, data } = found;
  useEffect(() => {
    if (found.view === 'heat') return addHeat(on.map, found.data.cells);
    if (found.view === 'habits') return addRoads(on.map, found.data.roads);
    return addExplored(on.map, found.data.rows, found.data.fresh);
  }, [on, view, data]); // `found` is made anew each time

  // Each time is shown once; after that the map stays where it was moved to
  const shown = useRef('');
  const which = `${data.range} ${data.from}`;
  useEffect(() => {
    if (shown.current === which || !data.bounds) return;
    shown.current = which;
    const [west, south, east, north] = data.bounds;
    const left = view === 'heat' ? 130 : 340;
    on.map.fitBounds([[west, south], [east, north]], { padding: roomFor(on.map, onPhone() ? { top: 160, bottom: view === 'heat' ? 100 : 230, left: 40, right: 40 } : { top: 120, bottom: 130, left, right: 130 }), maxZoom: 14, duration: 0 });
  }, [on, view, data, which]);

  const [moved, setMoved] = useState(0); // the names are placed again when the map has come to rest
  useEffect(() => {
    const again = () => setMoved((n) => n + 1);
    on.map.on('moveend', again);
    on.map.on('resize', again);
    return () => { on.map.off('moveend', again); on.map.off('resize', again); };
  }, [on]);

  const places = useMemo(() => data.places.slice(0, onPhone() ? 5 : 8), [data]);
  const { labels, tags } = useMemo(() => {
    const at = places.map((p) => {
      const { x, y } = on.map.project([p.lon, p.lat]);
      const wide = Math.min(200, (nameOf(p).length + (view === 'heat' ? hoursOf(p.ms).length : 0)) * 7 + 34);
      return { x, y, r: PIN, inside: { w: 999, h: 999 }, beside: { w: wide, h: TAG_H } };
    });
    // A number of trips gives way to a pin
    const free = found.view === 'habits' ? found.data.tags.filter((t) => { const p = on.map.project([t.lon, t.lat]); return at.every((b) => Math.hypot(b.x - p.x, b.y - p.y) > 44); }) : [];
    return { labels: placeLabels(at), tags: free };
  }, [on, view, data, places, moved]);

  return (
    <>
      {tags.map((t) => <MapMarker key={`${t.lon} ${t.lat}`} on={on} at={[t.lon, t.lat]} level={2}><div className="wa-times"><b>{t.n}×</b></div></MapMarker>)}
      {places.map((p, i) => (
        <MapMarker key={p.key} on={on} at={[p.lon, p.lat]} level={picked && (picked.from.key === p.key || picked.to.key === p.key) ? 5 : 3}>
          <div className="wa-anchor">
            {view !== 'heat' && <i className="wa-spot" style={{ background: placeColour(p) }} />}
            <div className="wa-name" data-plain style={{ left: labels[i].dx, top: labels[i].dy, '--colour': placeColour(p) } as CSSProperties}>
              <b>{nameOf(p)}</b>{view === 'heat' && <span>{hoursOf(p.ms)}</span>}
            </div>
          </div>
        </MapMarker>
      ))}
    </>
  );
}

/* ---------- the cards ---------- */

function Hours({ pair }: { pair: Pair }) {
  const { hours, slowest } = pair;
  if (slowest === null) return null;
  // Every hour from the first to the last, so that a free one shows as a gap
  const [first, last] = [hours[0].hour, hours[hours.length - 1].hour];
  const most = Math.max(...hours.map((h) => h.ms));
  const all = Array.from({ length: last - first + 1 }, (_, i) => hours.find((h) => h.hour === first + i));
  return (
    <>
      <div className="wa-hourly" role="img" aria-label={`Usual time by hour: ${hours.map((h) => `${hourName(h.hour)} ${lasting(h.ms)}`).join(', ')}`}>
        {all.map((h, i) => <i key={first + i} data-slow={h?.hour === slowest || undefined} title={h && `${hourName(h.hour)}: ${lasting(h.ms)}, ${h.n} trips`} style={{ height: h ? `${Math.max(8, (h.ms / most) * 100)}%` : 0 }} />)}
      </div>
      <div className="wa-between wa-small wa-dim" aria-hidden="true"><span>{hourName(first)}</span><span>slowest around {hourName(slowest)}</span><span>{hourName(last)}</span></div>
    </>
  );
}

function HabitsCard({ data, pair, onPick }: { data: Habits; pair: Pair | undefined; onPick: (key: string) => void }) {
  if (!pair) {
    return data.roads.length ? <section className="wa-panel wa-card wa-view-card" aria-label="Habits"><div className="wa-dim">The usual time between two places shows after three trips from one to the other.</div></section> : null;
  }
  const words = (p: Pair) => `${nameOf(p.from)} to ${nameOf(p.to)}`;
  return (
    <section className="wa-panel wa-card wa-view-card" aria-label="Usual time">
      {data.pairs.length > 1 ? (
        <select className="wa-field" aria-label="From one place to another" value={pair.key} onChange={(e) => onPick(e.currentTarget.value)}>
          {data.pairs.map((p) => <option key={p.key} value={p.key}>{words(p)}, {p.n}×</option>)}
        </select>
      ) : <div className="wa-dim">{words(pair)}</div>}
      <div className="wa-big">{lasting(pair.ms)}</div>
      <div className="wa-dim">usual time, {waysOf(pair)}</div>
      <Hours pair={pair} />
    </section>
  );
}

function ExploredCard({ data }: { data: Explored }) {
  const { squares, fresh } = data.counts;
  return (
    <section className="wa-panel wa-card wa-view-card" data-short aria-label="Explored">
      <div className="wa-big">{squares.toLocaleString()}</div>
      <div className="wa-dim">{squares === 1 ? 'square' : 'squares'} explored</div>
      {data.range !== 'all' && <div className="wa-fresh"><b>+{fresh.toLocaleString()}</b> <span className="wa-dim">new {data.from <= data.today && data.today <= data.to ? during(data.range) : `that ${data.range}`}</span></div>}
    </section>
  );
}

// What is missing and why, when the map alone would not say it
function missing({ view, data }: Found): string {
  if (!data.first) return 'No location reached the hub yet.';
  const [none, noRoutes] = [!data.places.length && !data.trips.all, data.trips.exact === 0];
  if (view === 'explored') {
    if (!data.counts.squares) return 'No exact position up to then, so nothing is explored yet.';
    return noRoutes ? 'Only the places themselves are open. The way between them needs exact routes, they come with Overland.' : '';
  }
  if (none) return `No location reached the hub in this ${data.range === 'all' ? 'time' : data.range}.`;
  if (view === 'heat') return noRoutes && data.trips.all ? 'Only the time at places is shown. The time on the way needs exact routes, they come with Overland.' : '';
  if (data.roads.length) return '';
  return data.trips.all ? 'Habits needs exact routes, they come with Overland. Until then there are no roads to show.' : 'There were no trips, so there are no roads to show.';
}

/* ---------- all of it ---------- */

export function WhereaboutsViews({ on, view, range, asked, onOpen }: { on: ReadyMap | null; view: LongView; range: Range; asked: string; onOpen: (date: string) => void }) {
  const query = `range=${range}${asked && range !== 'all' ? `&date=${asked}` : ''}`;
  const answer = useQuery({ queryKey: ['whereabouts', view, query], queryFn: () => api<Common>(`/locations/${view}?${query}`), placeholderData: (old) => old, staleTime: 60_000 });
  const data = answer.data;
  const found = data && ({ view, data } as Found);
  const today = useRef('');
  if (data) today.current = data.today;
  const [picked, setPicked] = useState('');
  const pairs = found?.view === 'habits' ? found.data.pairs : [];
  const pair = pairs.find((p) => p.key === picked) ?? pairs[0];

  const date = asked || today.current;
  const time = date && range !== 'all' ? timeOf(range, date) : null;
  const open = (to: string) => onOpen(to && today.current && to >= timeOf(range, today.current).from ? '' : to);
  const sentence = found && !answer.isPlaceholderData ? missing(found) : '';

  return (
    <>
      <div className="wa-shade" />
      {on && found && <OnMap on={on} found={found} picked={pair} />}
      <header className="wa-head" data-long aria-busy={answer.isPlaceholderData}>
        <h1>{titleOf(range, date, today.current)}</h1>
        {time
          ? <DateLine text={ABOUT[view]} what={range === 'week' ? 'week' : 'month'} value={date} from={time.from} last={time.to} today={today.current} by={1} onOpen={open} />
          : <div className="wa-date wa-dim"><span className="wa-pick">{ABOUT[view]}{data?.first && `, since ${onDate(data.first, { month: 'long', day: 'numeric', year: 'numeric' })}`}</span></div>}
      </header>
      {answer.error && !data && <LoadError what={view === 'explored' ? 'explored map' : view} error={answer.error} again={() => answer.refetch()} />}
      {!data && !answer.error && <div className="wa-panel wa-missing" role="status">Working it out</div>}
      {found?.view === 'habits' && <HabitsCard data={found.data} pair={pair} onPick={setPicked} />}
      {found?.view === 'explored' && found.data.counts.squares > 0 && <ExploredCard data={found.data} />}
      {sentence && <div className="wa-panel wa-missing" role="status">{sentence}{data && !data.trips.exact && (data.trips.all > 0 || !data.places.length) && <> The sources are in <Link className="wa-link" to="/settings/data">Settings, Personal data</Link>.</>}</div>}
      {data && <VisuallyHidden><ul>{data.places.map((p) => <li key={p.key}>{nameOf(p)}, {hoursOf(p.ms)}</li>)}</ul></VisuallyHidden>}
    </>
  );
}
