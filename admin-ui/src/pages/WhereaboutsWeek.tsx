// One week on the map: places as bubbles by time spent, and its seven days as columns.
import { VisuallyHidden } from '@mantine/core';
import { IconArrowUp } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { placeLabels, radiusOf, type Bubble } from '../components/bubbles';
import { MapMarker, type ReadyMap } from '../components/MapMarker';
import { WAYS, type Mode } from '../components/moving';
import { NEW_SPOT, placeColour } from '../components/placeColours';
import { SpotQuestion } from '../components/SpotQuestion';
import { DateLine, dayAfter, HOUR, lasting, LoadError, miles, MINUTE, onDate, onPhone, roomFor, type Open, type Spot } from '../components/whereabouts';

interface Place {
  key: string; type: 'place' | 'airport' | 'unnamed'; place_id: number | null; name: string | null; place_kind: string | null; city: string | null;
  lat: number | null; lon: number | null; ms: number; visits: number; spot: Spot | null;
}
type Segment = { start_at: number; end_at: number } & (
  | { type: 'place' | 'airport' | 'unnamed'; key: string; name: string | null; place_kind: string | null }
  | { type: 'trip'; mode: Mode }
  | { type: 'unknown' }
);
interface WeekDay { date: string; tz: string; start_at: number; end_at: number; steps: number | null; segments: Segment[] }
interface Week { date: string; from: string; to: string; today: string; now: number; days: WeekDay[]; places: Place[]; totals: { steps: number | null; places: number; driven_m: number | null; driven_about: boolean } }
type OnMap = Place & { lat: number; lon: number };

const nameOf = (p: { name: string | null }) => p.name ?? 'New spot';
const hoursOf = (ms: number) => (ms < HOUR ? lasting(ms) : `${Math.round(ms / HOUR)} h`);
const mondayOf = (date: string) => dayAfter(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
function datesOf(from: string, to: string) {
  const month: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric' };
  return `${onDate(from, month)} to ${onDate(to, from.slice(0, 7) === to.slice(0, 7) ? { day: 'numeric' } : month)}`;
}

/* ---------- areas: places within reach of one another ---------- */

const NEAR_KM = 100;
function km(a: OnMap, b: OnMap) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

interface Area { key: string; name: string; places: OnMap[]; ms: number; days: number }
function areasOf(places: OnMap[], days: WeekDay[]): Area[] {
  let groups: OnMap[][] = [];
  for (const p of places) {
    const near = groups.filter((g) => g.some((o) => km(o, p) <= NEAR_KM));
    groups = [...groups.filter((g) => !near.includes(g)), [...near.flat(), p]];
  }
  return groups.map((g) => {
    const list = [...g].sort((a, b) => b.ms - a.ms);
    const keys = new Set(list.map((p) => p.key));
    return {
      key: list[0].key, places: list, ms: list.reduce((n, p) => n + p.ms, 0),
      name: list.find((p) => p.city)?.city ?? nameOf(list[0]), // the city of an airport he used there says it best
      days: days.filter((d) => d.segments.some((s) => 'key' in s && keys.has(s.key))).length,
    };
  }).sort((a, b) => b.ms - a.ms);
}

/* ---------- the map ---------- */

const LARGEST = 1 / 12; // the radius, of the height of the map

function WeekOnMap({ on, week, picked, onPick }: { on: ReadyMap; week: Week; picked: string; onPick: (key: string) => void }) {
  const places = useMemo(() => week.places.filter((p): p is OnMap => p.lat !== null && p.lon !== null && p.ms > 0), [week]);
  const areas = useMemo(() => areasOf(places, week.days), [places, week]);
  const [moved, setMoved] = useState(0); // the names are placed again when the map has come to rest
  useEffect(() => {
    const again = () => setMoved((n) => n + 1);
    on.map.on('moveend', again);
    on.map.on('resize', again);
    return () => { on.map.off('moveend', again); on.map.off('resize', again); };
  }, [on]);

  const show = (area: Area, duration: number) => {
    const all = area.places.map((p): [number, number] => [p.lon, p.lat]);
    const bounds = all.reduce((b, p) => b.extend(p), new on.library.LngLatBounds(all[0], all[0]));
    const { clientHeight } = on.map.getContainer();
    const room = onPhone() ? { top: 110, bottom: clientHeight * 0.52 + 100, left: 60, right: 60 } : { top: 110, bottom: 130, left: 460, right: 130 };
    on.map.fitBounds(bounds, { padding: roomFor(on.map, room), maxZoom: 14, duration });
  };
  // Each week is shown once, where most of its time went; after that the map stays where it was moved to
  const shown = useRef('');
  useEffect(() => {
    if (shown.current === week.from || !areas.length) return;
    show(areas[0], 0);
    shown.current = week.from;
  }); // `show` is made anew each time, the line above stops it

  const bubbles = useMemo(() => {
    const most = Math.max(...places.map((p) => p.ms));
    const largest = on.map.getContainer().clientHeight * LARGEST;
    return places.map((place) => {
      const r = radiusOf(place.ms, most, largest);
      const { x, y } = on.map.project([place.lon, place.lat]);
      const size = Math.min(20, Math.max(12, r / 3.6));
      const [name, time] = [nameOf(place).length, hoursOf(place.ms).length];
      const bubble: Bubble = { x, y, r, inside: { w: Math.max(name * size * 0.6, time * 7), h: size * 1.25 + 17 }, beside: { w: Math.min(200, (name + time) * 7 + 34), h: 26 } };
      return { place, size, ...bubble };
    });
  }, [on, places, moved]);
  const labels = useMemo(() => placeLabels(bubbles), [bubbles]);

  const { away, middle } = useMemo(() => {
    const [bounds, centre] = [on.map.getBounds(), on.map.getCenter()];
    return { away: areas.filter((a) => !a.places.some((p) => bounds.contains([p.lon, p.lat]))), middle: centre };
  }, [on, areas, moved]);
  const towards = (p: OnMap) => (Math.atan2(((p.lon - middle.lng + 540) % 360) - 180, p.lat - middle.lat) * 180) / Math.PI;

  return (
    <>
      {bubbles.map(({ place: p, r }) => (
        <MapMarker key={p.key} on={on} at={[p.lon, p.lat]} level={r < 40 ? 3 : 2}>
          <div className="wa-bubble" data-off={(!!picked && picked !== p.key) || undefined} style={{ width: r * 2, height: r * 2, '--colour': placeColour(p) } as CSSProperties} onClick={() => onPick(p.key)} />
        </MapMarker>
      ))}
      {bubbles.map(({ place: p, size }, i) => {
        const { dx, dy, inside } = labels[i];
        return (
          <MapMarker key={`name-${p.key}`} on={on} at={[p.lon, p.lat]} level={4}>
            {/* No size of its own, or it would lie over the bubble and take its clicks */}
            <div className="wa-anchor">
              <div className="wa-name" data-inside={inside || undefined} style={{ left: dx, top: dy, '--colour': placeColour(p), '--size': `${size}px` } as CSSProperties} onClick={() => onPick(p.key)}>
                <b>{nameOf(p)}</b><span>{hoursOf(p.ms)}</span>
              </div>
            </div>
          </MapMarker>
        );
      })}
      {away.length > 0 && (
        <div className="wa-away">
          {away.map((a) => (
            <button key={a.key} type="button" className="wa-panel" onClick={() => show(a, 900)}>
              <IconArrowUp size={16} aria-hidden="true" style={{ transform: `rotate(${towards(a.places[0])}deg)` }} /><VisuallyHidden>Show </VisuallyHidden><span>{a.name}, {counted(a.days, 'day')}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/* ---------- the columns ---------- */

// The same as the column, in words
function dayInWords(day: WeekDay, future: boolean) {
  const title = onDate(day.date, { weekday: 'long', month: 'long', day: 'numeric' });
  if (future) return `${title}, not there yet`;
  const times = new Map<string, number>();
  for (const s of day.segments) {
    if (s.type === 'trip') continue;
    const name = s.type === 'unknown' ? 'nothing known' : nameOf(s);
    times.set(name, (times.get(name) ?? 0) + s.end_at - s.start_at);
  }
  return [title, ...[...times].map(([name, ms]) => `${name} ${hoursOf(ms)}`), ...(day.steps === null ? [] : [`${Math.round(day.steps).toLocaleString()} steps`])].join(', ');
}

const SCALE = ['12 am', '3 am', '6 am', '9 am', 'noon', '3 pm', '6 pm', '9 pm'];
const short = (steps: number) => (steps < 1000 ? String(Math.round(steps)) : `${(steps / 1000).toFixed(1)}k`);

function Column({ day, now, chosen, picked, onOpen }: { day: WeekDay; now: number; chosen: boolean; picked: string; onOpen: () => void }) {
  const long = day.end_at - day.start_at;
  const future = day.start_at > now;
  return (
    <button type="button" className="wa-day" data-chosen={chosen || undefined} disabled={future} aria-label={dayInWords(day, future)} onClick={onOpen}>
      <span className="wa-dim">{onDate(day.date, { weekday: 'narrow' })}</span>
      <b>{Number(day.date.slice(8))}</b>
      <span className="wa-column">
        {day.segments.map((s) => {
          const place = { top: `${((s.start_at - day.start_at) / long) * 100}%`, height: `${((s.end_at - s.start_at) / long) * 100}%` };
          if (s.type === 'unknown') return <i key={`gap-${s.start_at}`} data-unknown style={place} />;
          if (s.type === 'trip') return <i key={`trip-${s.start_at}`} data-trip style={{ ...place, backgroundColor: WAYS[s.mode].colour }} />;
          return <i key={`${s.key}-${s.start_at}`} data-off={(!!picked && picked !== s.key) || undefined} style={{ ...place, backgroundColor: placeColour(s) }} />;
        })}
      </span>
      <span className="wa-count">{day.steps !== null && short(day.steps)}</span>
    </button>
  );
}

function Totals({ week }: { week: Week }) {
  const { steps, places, driven_m, driven_about } = week.totals;
  if (!places && steps === null && driven_m === null) {
    return <div className="wa-totals wa-dim"><div>No location reached the hub this week. See <Link className="wa-link" to="/connections/overland">Overland under Connections</Link>.</div></div>;
  }
  return (
    <div className="wa-totals">
      {steps !== null && <div><b>{Math.round(steps).toLocaleString()}</b><span className="wa-dim">steps</span></div>}
      <div><b>{places}</b><span className="wa-dim">{places === 1 ? 'place' : 'places'}</span></div>
      {driven_m !== null && <div><b>{driven_about && 'about '}{miles(driven_m)}</b><span className="wa-dim">driven</span></div>}
    </div>
  );
}

/* ---------- all of it ---------- */

export function WhereaboutsWeek({ on, asked, onOpen }: { on: ReadyMap | null; asked: string; onOpen: Open }) {
  const found = useQuery({
    queryKey: ['whereabouts', 'week', asked],
    queryFn: () => api<Week>(`/locations/week${asked ? `?date=${asked}` : ''}`),
    refetchInterval: (q) => (q.state.data && q.state.data.to >= q.state.data.today ? MINUTE : false),
    placeholderData: (old) => old,
  });
  const week = found.data;
  const today = useRef('');
  if (week) today.current = week.today;
  const [picked, setPicked] = useState(''); // a place, to find its times in the columns
  const pick = (key: string) => setPicked((old) => (old === key ? '' : key));
  const chosen = week?.places.some((p) => p.key === picked) ? picked : '';

  // From the address, not from the answer: the dates are right while a week loads
  const date = asked || today.current;
  const [from, to] = date ? [mondayOf(date), dayAfter(mondayOf(date), 6)] : ['', ''];
  const current = !date || (from <= today.current && today.current <= to);
  const dates = date ? datesOf(from, to) : 'Loading';

  const spots = week?.places.filter((p) => p.spot) ?? [];
  const asking = spots.find((p) => p.key === chosen) ?? spots.find((p) => p.spot!.ask);
  const about = asking && [asking.spot!.near && `near ${asking.spot!.near}`, asking.spot!.time_of_day].filter(Boolean).join(', ');

  return (
    <>
      {on && week && <WeekOnMap on={on} week={week} picked={chosen} onPick={pick} />}
      {found.error && !week ? <LoadError what="week" error={found.error} again={() => found.refetch()} /> : (
        <section className="wa-panel wa-week" aria-label="The week" aria-busy={found.isPlaceholderData}>
          <header>
            <h1>{current ? 'This week' : dates}</h1>
            <DateLine text={current ? dates : from.slice(0, 4)} what="week" value={date} last={to} today={today.current} by={7} onOpen={(d) => onOpen(d, 'week')} />
          </header>
          {week && (
            <>
              <div className="wa-days" data-old={found.isPlaceholderData || undefined}>
                <div className="wa-scale wa-dim" aria-hidden="true"><div>{SCALE.map((h, i) => <span key={h} style={{ top: `${i * 12.5}%` }}>{h}</span>)}</div></div>
                {week.days.map((d) => <Column key={d.date} day={d} now={week.now} chosen={d.date === date} picked={chosen} onOpen={() => onOpen(d.date === week.today ? '' : d.date, 'day')} />)}
              </div>
              <Totals week={week} />
              <VisuallyHidden><ul>{week.places.map((p) => <li key={p.key}>{nameOf(p)}, {hoursOf(p.ms)}, {counted(p.visits, 'visit')}</li>)}</ul></VisuallyHidden>
            </>
          )}
        </section>
      )}
      {asking && (
        <section className="wa-panel wa-new" aria-label="New spot">
          <i style={{ background: NEW_SPOT }} />
          <div><b>New spot, {counted(asking.visits, 'visit')}</b><div className="wa-small wa-dim">{about || hoursOf(asking.ms)}</div></div>
          <SpotQuestion key={asking.key} spot={asking.spot!} ask={asking.spot!.ask} short={onPhone()} on={on} />
        </section>
      )}
    </>
  );
}
